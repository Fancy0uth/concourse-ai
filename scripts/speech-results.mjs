import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export function summarizeStream(rows) {
  const total = (key) => rows.reduce((v, r) => v + r[key], 0);
  const values = rows
    .map((r) => r.lastMs)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  return {
    n: rows.length,
    chars: total('chars'),
    errors: total('edits'),
    exact: rows.filter((r) => !r.edits).length,
    empty: rows.filter((r) => !r.transcripts).length,
    speechErrors: total('failures'),
    failedRecognition: total('failedRecognition'),
    transcripts: total('transcripts'),
    silence: total('silence'),
    gap: total('gap'),
    vad: total('vad'),
    lastTranscriptMs: {
      n: values.length,
      p50: values[Math.ceil(0.5 * values.length) - 1] ?? null,
      p95: values[Math.ceil(0.95 * values.length) - 1] ?? null,
    },
  };
}

// A withheld gate has no transcript and must make no chat request. Count
// it only as retained. Require the actual fixed spoken prompt, unchanged
// state from the server, and a real browser audio measurement.
export function verifyGateReview(row) {
  assert.equal(row.outcome, 'retained');
  assert.equal(row.transcripts, 0);
  assert.equal(row.responses, 0);
  assert.equal(row.requests, 0);
  assert.equal(row.routeAfter, 'starbucks');
  assert.equal(row.unchanged, true);
  assert.equal(row.response, '请先说字母，停一下，再说完整号码。');
  assert(Number.isFinite(row.firstAudioMs) && row.firstAudioMs > 0);
}

// Paired retry from the same kiosk and voice. A first attempt that was
// already successful is still recorded, but never counted as a recovery.
export function reportRetries(rows) {
  const result = {
    pairs: 0,
    firstDirect: 0,
    promptedToPause: 0,
    pausedDirect: 0,
    recoveredAfterPrompt: 0,
    other: 0,
    wrongRoute: 0,
    controlsPrompted: 0,
    refusals: 0,
    retained: 0,
    audible: 0,
    split: 0,
    noReply: 0,
    shopping: 0,
  };
  const speakers = new Set();
  for (let i = 0; i < rows.length; i += 6) {
    const group = rows.slice(i, i + 6);
    const [first, next, ...controls] = group;
    assert.deepEqual(
      group.map((r) => r.group),
      ['B12', 'B12', 'B2', 'A12', 'B123', 'refusal']
    );
    const speaker = first.key.match(/^(voice-\d+)-B12-02$/)?.[1];
    assert(speaker && group.every((r) => r.key.startsWith(speaker + '-')));
    assert.equal(next.key, speaker + '-B12-00');
    assert(!speakers.has(speaker));
    speakers.add(speaker);
    result.pairs++;
    result.firstDirect += Number(first.outcome === 'direct');
    result.pausedDirect += Number(next.outcome === 'direct');
    if (first.outcome === 'retained' && first.pauseHint) {
      result.promptedToPause++;
      result.recoveredAfterPrompt += Number(next.outcome === 'direct');
    }
    for (const row of group) {
      const other = controls.includes(row);
      if (other) {
        result.other++;
        result.controlsPrompted += Number(row.prompted);
      }
      if (row.outcome === 'other' || (other && row.outcome === 'direct')) result.wrongRoute++;
      if (row.group === 'refusal') {
        result.refusals++;
        result.retained += Number(row.outcome === 'retained');
      }
      result.audible += Number(Number.isFinite(row.firstAudioMs));
      result.noReply += Number(row.outcome === 'noReply');
      result.split += Number(row.transcripts > 1 || row.responses > 1);
      result.shopping += Number(row.shopping);
    }
  }
  return result;
}

// New probes are optional so archives created before the station study can
// still be reviewed. If a probe is present, verify all rows and both engines.
export function verifySpeechAdditions(records) {
  const corpus = records['asr-public'];
  const speech = records['asr-stream'];
  const gates = records['asr-gates'];
  const result = {};
  if (speech) {
    assert(!speech.quick && speech.finished && speech.rows.length === 96);
    assert(speech.media.packets > 0 && speech.media.bytes > 0 && /^audio\/opus$/i.test(speech.media.codec));
    assert.equal(speech.source.revision, corpus.revision);
    assert.equal(
      speech.source.stationSha256,
      'f19565b7b1d089bd89cb0d7178af77b052b59a15502229424fe36ddc9d379f1b'
    );
    assert.equal(speech.source.seed, 'livex-fleurs-rtc-1/');
    const ranked = corpus.rows
      .map((r) => ({
        ...r,
        rank: createHash('sha256')
          .update(speech.source.seed + r.record)
          .digest('hex'),
      }))
      .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
    const chosen = [...Map.groupBy(ranked, (r) => r.prompt).values()].slice(0, 48).map((group) => group[0]);
    for (const [i, row] of speech.rows.entries()) {
      const idx = Math.floor(i / 2),
        matched = chosen[idx];
      assert.equal(row.position, idx);
      assert.equal(row.snrDb, i % 2 === idx % 2 ? null : 10);
      assert.equal(row.record, matched.record);
      assert.equal(row.chars, matched.chars);
      assert.equal(row.samples, matched.samples);
      assert.equal(row.vad + row.gap + row.silence, row.transcripts);
      assert.equal(row.lastMs === null, row.transcripts === 0);
      assert(
        Number.isInteger(row.failedRecognition) &&
          row.failedRecognition >= 0 &&
          row.failedRecognition <= row.failures
      );
      assert(/^[a-f0-9]{64}$/.test(row.sha256));
      for (const key of ['edits', 'transcripts', 'vad', 'silence', 'gap', 'starts', 'failures'])
        assert(Number.isInteger(row[key]) && row[key] >= 0);
      if (!row.transcripts) assert.equal(row.edits, row.chars);
      assert(!['pcm', 'text', 'reference', 'words'].some((k) => Object.hasOwn(row, k)));
      if (row.snrDb === null) assert.equal(row.offset, null);
      else {
        const offset =
          createHash('sha256')
            .update('livex-station-1/' + row.record)
            .digest()
            .readBigUInt64BE() % BigInt(4800000 - row.samples + 1);
        assert.equal(row.offset, Number(offset));
      }
    }
    assert.deepEqual(speech.summary.quiet, summarizeStream(speech.rows.filter((x) => x.snrDb === null)));
    assert.deepEqual(speech.summary.station, summarizeStream(speech.rows.filter((x) => x.snrDb === 10)));
    result.stream = speech.summary;
  }
  if (records['retry-routes'] || records['retry-routes-lite']) {
    result.retry = [];
    const expected = gates.rows
      .filter((r) => r.condition === 'clean' && r.key.endsWith('-B12-02'))
      .concat(gates.retries);
    assert.equal(expected.length, 36);
    for (const [name, engine] of [
      ['retry-routes', 'lam_audio'],
      ['retry-routes-lite', 'lite_avatar'],
    ]) {
      const trial = records[name];
      assert(
        trial?.finished &&
          !trial.pilot &&
          trial.synthetic &&
          trial.expected === 36 &&
          trial.rows.length === 36
      );
      assert.equal(trial.engine, engine);
      const map = new Map(expected.map((x) => [x.key, x]));
      for (const row of trial.rows) {
        const sample = map.get(row.key);
        assert(sample && map.delete(row.key));
        assert.equal(row.group, sample.group);
        assert.equal(row.source, sample.wavSha256);
        assert.equal(row.words.length, row.transcripts);
        assert.equal(typeof row.pauseHint, 'boolean');
        assert(row.frames >= 5 && Number.isFinite(row.firstAudioMs));
        if (row.review) verifyGateReview(row);
        else assert(row.responses > 0);
        assert(['direct', 'retained', 'confirm'].includes(row.outcome));
        assert(!row.productVisible && !row.stockReply && !row.shopping);
      }
      assert.equal(map.size, 0);
      assert.deepEqual(reportRetries(trial.rows), trial.summary);
      assert.equal(trial.summary.wrongRoute, 0);
      assert.equal(trial.summary.retained, 6);
      result.retry.push({
        ...trial.summary,
        controlsReviewed: trial.rows.filter(row => row.group !== 'B12' && row.review).length,
      });
    }
  }
  return result;
}
