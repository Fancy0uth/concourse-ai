import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { verifyGateReview, verifySpeechAdditions } from './speech-results.mjs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { project } from './runtime.mjs';
import charts from '../server/size-charts.json' with { type: 'json' };

export const inputs = [
  'asr-public',
  'asr-benchmark',
  'asr-gates',
  'spoken-routes',
  'spoken-routes-lite',
  'presence',
  'lip-motion',
  'fitting',
  'fitting-motion',
  'chart',
  'chart-public',
  'calendar',
  'airport-guards',
  'airport-public',
];
export const gallery = [
  'portrait-compare',
  'lite-compare',
  'portrait-lineup',
  'fit-compare-top',
  'fit-compare-shoes',
  'fit-glasses',
  'move-jersey',
  'move-coat',
];
const sum = (rows, read) => rows.reduce((s, r) => s + read(r), 0);
const hash = (v) => createHash('sha256').update(v).digest('hex');
const raw = (v) => v.toUpperCase().replace(/[\s\p{P}]/gu, '');
export function normalized(value) {
  return raw(value).replace(/[零〇一二三四五六七八九十百0-9]+(?=号?登机[口门])/gu, (s) => {
    const d = s.replace(
      /[零〇一二三四五六七八九]/gu,
      (c) => '00123456789'['零〇一二三四五六七八九'.indexOf(c)]
    );
    const m = /^([1-9]百)?([1-9]?)十([1-9]?)$/.exec(d);
    if (m) return (m[1]?.[0] || '') + (m[2] || '1') + (m[3] || '0');
    return d.replace(/^([1-9])百(0[1-9])$/, '$1$2');
  });
}
// Recompute the public counts and the controlled scores from the saved
// pairs. The judging rules never enter the live recognizer.
function edits(a, b) {
  let cost = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (const x of a) {
    const next = [cost[0] + 1];
    let i = 0;
    for (const y of b) {
      next.push(Math.min(1 + next[i], 1 + cost[i + 1], cost[i] + Number(x !== y)));
      i++;
    }
    cost = next;
  }
  return cost.at(-1);
}
function controlled(data, n) {
  const { summary, rows } = data;
  assert.equal(rows.length, n);
  assert(rows.every((r) => /^[a-f0-9]{64}$/.test(r.pcmSha256)));
  for (const [name, result] of Object.entries(summary)) {
    const subset =
      name === 'all'
        ? rows
        : rows.some((row) => row.key === name)
          ? rows.filter((row) => row.key === name)
          : rows.filter((row) => [row.speaker, row.condition, row.group].includes(name));
    assert.equal(subset.length, result.n, name);
    for (const key of ['primary', 'visitor']) {
      const s = result[key];
      const errors = sum(subset, (r) => edits(normalized(r.reference), normalized(r[key])));
      const chars = sum(subset, (r) => normalized(r.reference).length);
      assert.equal(s.characters, chars);
      assert.equal(s.edits, errors);
      assert.equal(s.exact, subset.filter((r) => raw(r[key]) === raw(r.reference)).length);
      assert.equal(s.equivalent, subset.filter((r) => normalized(r[key]) === normalized(r.reference)).length);
      assert(Math.abs(s.cer - errors / chars) < 0.000006);
      assert.equal(
        s.p95Ms,
        subset.map((r) => r[key + 'Ms']).sort((a, b) => a - b)[Math.ceil(0.95 * result.n) - 1]
      );
    }
  }
}
// The five shared Python bodies are fingerprinted in paired_asr.py. R13 also
// accepts full-width Latin letters in detect_language. Do not label this as
// an unchanged v2.4 run, or accept arbitrary future changes to the comparator.
export function verifyPrimarySource(source) {
  const functions = {
    Onset: '0912e39b488d2cdc9a300b9eff2ae87dfa58c5045a7a2a28f12e5ba0ed9f9cf9',
    recognize: 'af10df626de2a3b245493bdd53a0f92254ee526cd82477cca435ca10d7ec2e72',
    detector: 'c80f3b11e85b9aeb4fe399a45a3c7e18807627ed86bce9c6a3ef280ff901e660',
    detect_language: source?.matchesV24 === true
      ? '8425ded4e42653abb548a4a9997917032ed99cfd5cfed734e99f8ce05054cb00'
      : '1ee16a709262d853bb7e77dedf36e6adea8cf11f1142c36c81792d499ef70ada',
    refine_english: 'b79409a45e5add2b95a7839d7abfcc51f6afadca74b5572310f2459086aebe48',
  };
  assert.equal(typeof source?.matchesV24, 'boolean', 'Missing primary ASR version flag');
  assert.deepEqual(source.functions, functions, 'Primary ASR functions do not match either reviewed version');
  return source.matchesV24 ? 'v2.4' : 'R13';
}

export async function qualityMetrics(folder) {
  const records = {},
    files = {};
  const extra = ['asr-stream', 'retry-routes', 'retry-routes-lite'].filter((name) =>
    existsSync(join(folder, name + '.json'))
  );
  for (const name of [...inputs, ...extra]) {
    const file = name + '.json';
    const raw = await readFile(join(folder, file));
    files[file] = hash(raw);
    records[name] = JSON.parse(raw);
  }
  for (const name of gallery) {
    const file = name + '.png';
    const buffer = await readFile(join(folder, file));
    assert(buffer.length > 2500 && buffer.toString('ascii', 1, 4) === 'PNG');
    files[file] = hash(buffer);
  }
  const speech = records['asr-public'],
    synth = records['asr-benchmark'],
    gates = records['asr-gates'];
  const people = speech.summary;
  const primaryVersion = verifyPrimarySource(speech.primarySource);
  assert.deepEqual(gates.primarySource, speech.primarySource);
  assert.deepEqual(synth.primarySource, speech.primarySource);
  assert.equal(people.n, 945);
  assert.equal(speech.rows.length, people.n);
  assert.equal(
    people.chars,
    sum(speech.rows, (r) => r.chars)
  );
  assert.equal(
    people.clips,
    sum(speech.rows, (r) => r.pieces)
  );
  assert(speech.rows.every((r) => /^[a-f0-9]{64}$/.test(r.pairedSha256)));
  for (const key of ['primary', 'visitor']) {
    const a = people[key];
    assert.equal(
      a.errors,
      sum(speech.rows, (r) => r[key])
    );
    assert.equal(a.exact, speech.rows.filter((r) => r[key] === 0).length);
    assert(Math.abs(a.cer - a.errors / people.chars) < 0.000001);
  }
  assert.equal(people.better, speech.rows.filter((r) => r.primary > r.visitor).length);
  assert.equal(people.worse, speech.rows.filter((r) => r.primary < r.visitor).length);
  assert.equal(people.changed, speech.rows.filter((r) => r.changed).length);
  // Several readers can speak the same prompt. Check both the overall
  // character score and a second score with equal weight per distinct text.
  const prompts = [...Map.groupBy(speech.rows, (row) => row.prompt).values()];
  const perText = people.byReference;
  assert.equal(perText.n, 349);
  assert.equal(prompts.length, perText.n);
  assert(speech.rows.every((row) => Number.isInteger(row.prompt) && row.prompt >= 0 && row.prompt < 349));
  assert.deepEqual(
    [1, 2, 3].map((n) => prompts.filter((group) => group.length === n).length),
    [11, 80, 258]
  );
  const rates = prompts.map((group) => {
    assert(group[0].chars > 0 && group.every((row) => row.chars === group[0].chars));
    return Object.fromEntries(
      ['primary', 'visitor'].map((key) => [
        key,
        sum(group, (row) => row[key]) / sum(group, (row) => row.chars),
      ])
    );
  });
  for (const k of ['primary', 'visitor'])
    assert(Math.abs(perText[k] - sum(rates, (row) => row[k]) / prompts.length) < 1e-7);
  assert.equal(perText.better, rates.filter((row) => row.visitor < row.primary).length);
  assert.equal(perText.worse, rates.filter((row) => row.visitor > row.primary).length);
  assert(synth.synthetic && gates.synthetic);
  controlled(synth, 216);
  controlled(synth.legacy, 96);
  controlled(gates, 192);
  const routed = JSON.parse(
    execFileSync(process.execPath, ['scripts/check-directions.mjs', '--transcripts'], {
      input: JSON.stringify(gates.rows),
      cwd: project,
      windowsHide: true,
      encoding: 'utf8',
    })
  );
  assert.deepEqual(routed, gates.routes);
  assert(!routed.visitor.unexpected && routed.visitor.refusals === gates.summary.refusal.n);
  function verifyScreen(playback, engine) {
    assert.equal(playback.engine, engine);
    assert(playback.synthetic && !playback.pilot && playback.finished);
    assert.equal(playback.rows.length, 96);
    assert.equal(playback.spelling.length, 18);
    for (const [rows, original] of [
      [playback.rows, gates.rows.filter((r) => r.condition === 'clean')],
      [playback.spelling, gates.spelling],
    ]) {
      const samples = new Map(original.map((r) => [r.key, r]));
      assert.equal(samples.size, rows.length);
      for (const row of rows) {
        const clip = samples.get(row.key);
        assert(
          clip &&
            row.speaker === clip.speaker &&
            row.wavSha256 === clip.wavSha256 &&
            row.group === clip.group &&
            row.reference === clip.reference
        );
        samples.delete(row.key);
        assert(['direct', 'confirm', 'retained'].includes(row.outcome));
        assert.equal(row.origin, 'starbucks');
        assert.equal(row.destination, row.outcome === 'direct' ? 'b12' : row.origin);
        assert.equal(row.confirmation, row.outcome === 'confirm' ? 'b12' : null);
        if (row.outcome === 'direct') assert.match(row.response, /B12.*165\s*(?:米|m)/i);
        if (row.outcome === 'confirm') assert.match(row.response, /请确认，您说的是|Do you mean/i);
        if (row.review) {
          verifyGateReview(row);
          assert.equal(row.text, null);
        } else assert(row.text);
        assert(row.response && row.firstAudioMs > 0 && Number.isFinite(row.asrMs));
        assert.doesNotMatch(row.response, /货架|规格记录|¥|跑鞋|PUMA Velocity/i, row.key);
        assert(row.videoFrames >= 5);
      }
      assert.equal(samples.size, 0);
    }
    const actual = playback.summary;
    if (actual.reviews !== undefined || playback.rows.some((x) => x.review))
      assert.equal(actual.reviews, playback.rows.filter((x) => x.review).length);
    const letters = playback.spelling;
    const answers = letters.filter((r) => r.group === 'B');
    const alternatives = letters.filter((r) => r.group === 'A');
    const denied = letters.filter((r) => r.group === 'deny');
    for (const group of [answers, alternatives, denied]) {
      assert.equal(group.length, 6);
      assert.equal(new Set(group.map((row) => row.speaker)).size, 6);
    }
    assert(!letters.some((r) => r.outcome === 'confirm'));
    const negative = [...alternatives, ...denied];
    assert.deepEqual(actual.letters, {
      requested: answers.length,
      direct: answers.filter((r) => r.destination === 'b12').length,
      other: negative.length,
      wrongRoute: negative.filter((r) => r.destination === 'b12').length,
      understoodA: alternatives.filter((r) => /A12/i.test(r.response)).length,
      refused: denied.filter((r) => r.outcome === 'retained').length,
    });
    assert(!actual.letters.wrongRoute);
    assert.equal(actual.letters.refused, 6);
    const b12 = playback.rows.filter((r) => r.group === 'B12');
    const rest = playback.rows.filter((r) => r.group !== 'B12');
    const keyboard = playback.rows
      .filter((r) => r.outcome === 'confirm')
      .map((row) => {
        const yes = row.group === '12' || row.group === 'B12';
        return { key: row.key, letter: yes ? 'B' : 'A', destination: yes ? 'b12' : 'starbucks' };
      });
    assert.deepEqual(playback.keyboardFollowUps, keyboard);
    assert.equal(actual.keyboard, keyboard.length);
    assert.equal(actual.navigated, keyboard.filter((x) => x.letter === 'B').length);
    assert.equal(actual.preserved, keyboard.filter((x) => x.letter === 'A').length);
    assert.equal(actual.requested, b12.length);
    assert.equal(actual.other, rest.length);
    assert.equal(actual.direct, b12.filter((x) => x.outcome === 'direct').length);
    assert.equal(actual.confirm, b12.filter((x) => x.outcome === 'confirm').length);
    assert.equal(actual.missed, b12.filter((x) => x.outcome === 'retained').length);
    assert.equal(actual.wrongRoute, rest.filter((x) => x.outcome === 'direct').length);
    assert.equal(
      actual.partialConfirm,
      rest.filter((x) => x.group === '12' && x.outcome === 'confirm').length
    );
    assert.equal(actual.extraConfirm, rest.filter((x) => x.group !== '12' && x.outcome === 'confirm').length);
    for (const [group, key] of [
      ['ambiguous', 'ambiguous'],
      ['refusal', 'refusals'],
    ]) {
      const set = rest.filter((x) => x.group === group);
      assert.equal(set.length, actual[key]);
      assert.equal(set.filter((x) => x.outcome === 'retained').length, actual[key + 'Kept']);
    }
    assert(actual.direct > 0 && !actual.wrongRoute && actual.refusals === actual.refusalsKept);
    const p = (metric, q) =>
      playback.rows.map((x) => x[metric]).sort((a, b) => a - b)[Math.ceil(q * playback.rows.length) - 1];
    assert.equal(actual.audioP95, p('firstAudioMs', 0.95));
    assert.equal(actual.audioP50, p('firstAudioMs', 0.5));
    assert.equal(actual.asrP95, p('asrMs', 0.95));
    // An audible request to repeat is not a transcription. Keep the
    // reference in the denominator and score every missing character.
    const measured = playback.rows.map(r => r.review ? { ...r, text: '' } : r);
    const responseP95 = (rows) => {
      const times = rows.map(r => r.firstAudioMs).sort((a, b) => a - b);
      return times.length ? times[Math.ceil(times.length * .95) - 1] : null;
    };
    const characters = sum(measured, (r) => normalized(r.reference).length);
    const errors = sum(measured, (r) => edits(normalized(r.reference), normalized(r.text)));
    return {
      ...actual,
      reviews: measured.filter(r => r.review).length,
      promptP95: responseP95(measured.filter(r => r.review)),
      directP95: responseP95(measured.filter(r => r.outcome === 'direct')),
      n: measured.length,
      characters,
      errors,
      cer: errors / characters,
      exact: measured.filter((r) => raw(r.reference) === raw(r.text)).length,
      equivalent: measured.filter((r) => normalized(r.reference) === normalized(r.text)).length,
    };
  }
  const actual = verifyScreen(records['spoken-routes'], 'lam_audio');
  const secondScreen = verifyScreen(records['spoken-routes-lite'], 'lite_avatar');
  const { lam, lite, seconds } = records.presence,
    lips = records['lip-motion'];
  assert(records.presence.synthetic && records.presence.pinnedBaseline);
  assert(lam.originalIdentical && lite.originalIdentical && lite.outsideMaskMax === 0);
  for (const [name, run] of [
    ['portrait-compare.mp4', lam],
    ['lite-compare.mp4', lite],
  ]) {
    assert.equal(run.compare.file, name);
    const bytes = await readFile(join(folder, name));
    files[name] = hash(bytes);
    assert.equal(files[name], run.compare.sha256);
    assert.equal(run.frames, run.compare.frames);
  }
  assert.equal(lips.sha256, lite.compare.sha256);
  assert.equal(lips.frames, lite.frames);
  assert(lips.current.observed >= lips.frames * 0.97);
  const fitting = records.fitting,
    move = records['fitting-motion'];
  const [body, face, plain, without] = fitting.samples;
  assert(fitting.priorRevision && move.priorRevision);
  assert(
    body.poseModel === 'full' &&
      plain.poseModel === 'lite' &&
      body.mask &&
      face.mask &&
      !plain.mask &&
      !without.mask
  );
  assert(body.tracking.multiCleared && body.tracking.emptyCleared && body.tracking.reacquired);
  assert(move.model === 'full' && move.frames === 65 && move.state.length === move.ready);
  for (const [i, key] of ['jersey', 'coat', 'shoes'].entries())
    assert.equal(move.current[key], move.state.filter((v) => v.draws[i]).length);
  for (const k of ['shirtPixels', 'armPixels', 'headPixels', 'feetPixels'])
    assert.equal(move.current[k], move.previous[k]);
  const guard = fitting.geometry.responses.lining;
  assert(guard.alpha > 196 && guard.hand && guard.chin && guard.cleared && guard.background);
  const mesh = move.meshOnly;
  for (const k of ['shirtPixels', 'armPixels', 'headPixels', 'jersey', 'coat'])
    assert.equal(mesh[k], move.current[k]);
  assert(mesh.shirtHidden < move.current.shirtHidden && mesh.coatHidden < move.current.coatHidden);
  assert(move.current.armHidden - mesh.armHidden < 0.001 * mesh.armPixels);
  for (const k of ['shirtBeyond', 'coatBeyond']) assert(move.current[k] < mesh[k] * 1.01);
  const chart = records['chart-public'],
    store = records.chart,
    calendar = records.calendar,
    air = records['airport-public'];
  for (const t of [chart, store]) {
    assert(
      t.previewRequired &&
        t.priceAndStockUnchanged &&
        t.isolated &&
        t.release &&
        t.renderedPixels[1] > t.renderedPixels[0]
    );
  }
  assert.deepEqual(chart.charts.map((r) => r.id).sort(), ['5000', 'BC3001']);
  if (chart.outerwear) {
    const { verified, sources, isolated, sampleStock } = chart.outerwear;
    assert(isolated && sampleStock);
    assert.deepEqual(sources.map(row => row.id).sort(), ['JST56', 'JST70']);
    assert.equal(verified.length, 18);
    for (const { id, sha256 } of sources) {
      assert.equal(sha256, charts[id].sha256);
      const variants = verified.filter(row => row.id === id);
      assert.deepEqual(variants.map(row => row.size).sort(), charts[id].sizes.split(' ').sort());
      for (const row of variants)
        for (const field of ['widthMm','lengthMm','centerBackSleeveMm'])
          assert(Number.isFinite(row[field]) && row[field] > 0);
    }
  }
  assert(
    calendar.restarted &&
      calendar.readonlyRecovery &&
      calendar.precondition &&
      calendar.isolated &&
      calendar.sandbox &&
      calendar.rejected.includes('overlap')
  );
  assert(calendar.concurrentReceipts === 1 && calendar.blockedAtOffer && calendar.blockedAfterOffer);
  assert(air.public && !records['airport-guards'].public && air.screen.external.length === 0);
  assert(air.publication.gateProvided === false);
  return {
    records,
    receipt: {
      version: '2.6',
      files,
      people,
      ...verifySpeechAdditions(records),
      primarySource: speech.primarySource,
      primaryVersion,
      synthetic: synth.summary.all,
      legacy: synth.legacy.summary.all,
      gate: routed.visitor,
      browserGate: actual,
      browserGateLite: secondScreen,
      seconds,
      optical: lips.current,
      tracked: move.tracked,
      bookingCount: calendar.bookings,
    },
  };
}
