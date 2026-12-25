// Replay the exact clean gate recordings from the paired test. Only the
// microphone is replaced. Neither the expected text nor the destination
// is provided to the recognizers, channel or route planner.
import { createHash } from 'node:crypto';
import { readFile, writeFile, realpath } from 'node:fs/promises';
import { resolve, relative, isAbsolute, join } from 'node:path';
import assert from 'node:assert/strict';
import { project } from './runtime.mjs';
import { heldGate, stationAudio, observeTurn, reportStation } from './station-replay.mjs';
import { reportRetries, verifyGateReview } from './speech-results.mjs';
import { monitor } from './rtc-probe.mjs';
import { endpointMap } from './m4-lab-kit.mjs';
import { browserLab, btn, click, noOverflow } from './m4-browser-kit.mjs';

assert(process.env.LIVEX_MEDIA_KEY, 'Run npm run test:quality:routes');
async function outside(value) {
  assert(value, 'Set LIVEX_GATE_FIXTURES and LIVEX_EVIDENCE before test:quality:gates');
  const dir = await realpath(resolve(value));
  const delta = relative(project, dir);
  assert(isAbsolute(delta) || /^\.\.(?:[\\/]|$)/.test(delta), 'Use an external fixture and report folder');
  return dir;
}
const fixtures = await outside(process.env.LIVEX_GATE_FIXTURES);
const output = await outside(process.env.LIVEX_EVIDENCE);
const prior = JSON.parse(await readFile(join(output, 'asr-gates.json'), 'utf8'));
assert(prior.synthetic && prior.rows.length === 192);
const examples = prior.rows.filter((row) => row.condition === 'clean');
assert.equal(examples.length, 96);
const speakers = new Set(examples.map((x) => x.speaker));
assert.equal(speakers.size, 6);
const pilot = process.argv.includes('--quick');
const lite = process.argv.includes('--lite');
const engine = lite ? 'lite_avatar' : 'lam_audio';
const station = stationAudio(process.argv, [...examples, ...prior.spelling]);
const retry = process.argv.includes('--retry');
assert(!(retry && station), 'Retry and station tests have different inputs');
if (retry) assert.equal(prior.retries?.length, 30, 'Run test:quality:gates with retry samples first');
const mode = retry ? 'retry-' : station ? 'station-' + station.snr + '-' : 'spoken-';
const report = {
  ...(station && { station: station.archive, snr: station.snr }),
  started: new Date().toISOString(),
  synthetic: true,
  transport: 'Chrome microphone → WebRTC → published kiosk → T2 resolver → view + audible response',
  pilot,
  keyboardFollowUps: [],
  spelling: [],
  expected: (pilot ? 1 : 6) * (retry ? 6 : 16),
  rows: [],
};
const save = async () =>
  writeFile(
    join(output, mode + (pilot ? 'pilot' : 'routes') + (lite ? '-lite' : '') + '.json'),
    JSON.stringify(report, null, 2) + '\n'
  );
const quantile = (rows, key, q) =>
  rows.map((x) => x[key]).sort((a, b) => a - b)[Math.ceil(rows.length * q) - 1];

await browserLab(async ({ f, page, browser }) => {
  const admin = f.client();
  await admin.request('trial', {});
  if (lite) {
    const data = await admin.request('studio');
    const revision = data.revision + 1;
    const { kiosk } = endpointMap(data);
    await admin.request('draft', { revision: data.revision, draft: { ...data.draft, engine } });
    const preview = await admin.request('preview', { revision, query: '测试问路' });
    assert.equal(preview.config.engine, engine);
    await admin.request('publish', {
      revision,
      note: '隔离大屏语音回放验证',
      channels: ['kiosk'],
      generations: { kiosk: kiosk.generation },
    });
  }
  const { kiosk } = endpointMap(await admin.request('studio'));
  const address = f.origin + '/p/' + kiosk.token;
  const status = await (await fetch(address + '/api/media/status')).json();
  assert(status.video && status.speech && status.contextAsr && status.reviewAsr);
  report.browser = browser.version();
  report.engine = status.engines[0].id;
  assert.equal(report.engine, engine, 'Set LIVEX_ENGINE=both before --lite');
  for (const speaker of speakers) {
    const cases = examples.filter((c) => c.speaker === speaker);
    assert.equal(cases.length, 16);
    const letters = prior.spelling.filter((r) => r.speaker === speaker);
    assert.deepEqual(letters.map((x) => x.group).sort(), ['A', 'B', 'deny']);
    const retries = retry ? prior.retries.filter((r) => r.speaker === speaker) : [];
    const queue = retry
      ? [cases.find((r) => r.key === speaker + '-B12-02'), ...retries]
      : [...cases, ...letters];
    if (retry) {
      assert.deepEqual(
        queue.map((r) => r.group),
        ['B12', 'B12', 'B2', 'A12', 'B123', 'refusal']
      );
      assert.equal(queue[0].reference, 'B一二登机口怎么去？');
      assert.equal(queue[1].reference, 'B，一二登机口怎么去？');
    }
    const p = await page('spoken-' + speaker, 1440, 1000);
    p.setDefaultTimeout(18000);
    const clips = await Promise.all(
      queue.map(async (sample) => {
        assert(/^voice-\d{1,3}-[a-zA-Z0-9]+-\d\d$/.test(sample.key));
        const wav = await readFile(
          join(
            fixtures,
            retries.includes(sample) ? 'retry-v1' : letters.includes(sample) ? 'spelling-v1' : '',
            sample.key + '.wav'
          )
        );
        assert.equal(createHash('sha256').update(wav).digest('hex'), sample.wavSha256);
        if (retry) {
          assert.equal(wav.readUInt32LE(24), 16000);
          assert.equal(wav.readUInt16LE(22), 1);
          assert.equal(wav.readUInt16LE(34), 16);
          assert.equal(wav.toString('ascii', 36, 40), 'data');
          assert.equal(wav.length, sample.samples * 2 + 44);
        }
        return wav;
      })
    );
    await p.addInitScript(monitor);
    await p.route(/\/fixture\/\d{1,2}(?:-noise)?\.wav$/, (route) => {
      const file = new URL(route.request().url()).pathname.split('/').pop();
      const n = Number.parseInt(file, 10);
      const body = file.endsWith('-noise.wav') ? station?.clips.get(queue[n].key)?.bytes : clips[n];
      assert(body);
      return route.fulfill({ body, contentType: 'audio/wav' });
    });
    await p.goto(address);
    const task = p.getByLabel('当前任务', { exact: true }).locator('strong').first();
    const input = p.getByPlaceholder('输入目的地、商品或手册问题');
    const confirmation = btn(p, '确认去 B12');
    const stop = btn(p, '停止播报');
    const chat = () =>
      p.waitForResponse(
        (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/api/visit/chat')
      );
    const settle = async () => {
      if (await stop.isVisible())
        await stop.click({ timeout: 1800 }).catch(async (e) => {
          if (await stop.isVisible()) throw e;
        });
      await stop.waitFor({ state: 'hidden' });
      await p.waitForTimeout(420);
    };
    let authorization;
    async function readSession() {
      assert(authorization);
      const res = await p.request.get(address + '/api/visit/current', {
        headers: { authorization }, maxRedirects: 0,
      });
      assert(res.ok(), 'Current visitor read ' + res.status());
      return (await res.json()).session;
    }
    async function current() {
      const session = await readSession();
      return {
        route: session.activeRouteId, prompt: session.confirmTarget, size: session.selectedSize,
        products: session.activeProducts.map((r) => r.sku), history: session.messages.map((m) => m.id),
      };
    }
    async function reset() {
      const got = chat();
      await input.fill('去星巴克');
      await input.press('Enter');
      const response = await got;
      assert(response.ok());
      authorization = await response.request().headerValue('authorization');
      assert.equal((await response.json()).session.activeRouteId, 'starbucks');
      await task.filter({ hasText: /星巴克|Starbucks/i }).waitFor();
      await confirmation.waitFor({ state: 'hidden' });
      await settle();
    }
    await input.waitFor();
    await reset();
    await click(p, '语音提问');
    await click(p, '同意并开启麦克风');
    await btn(p, '关闭麦克风').waitFor();
    await p.waitForFunction(
      () => window.probe.pc?.connectionState === 'connected' && window.probe.frames.length > 6
    );
    await settle();
    for (const [i, entry] of queue.entries()) {
      assert.match(await task.innerText(), /星巴克|Starbucks/i);
      assert(!(await confirmation.isVisible()));
      const follow = i >= cases.length;
      if (follow) {
        // Always establish the same pending question independently of ASR.
        const asked = chat();
        await input.fill('去十二号登机口');
        await input.press('Enter');
        const result = await asked;
        assert(result.ok());
        const state = (await result.json()).session;
        assert.equal(state.confirmTarget, 'b12');
        assert.equal(state.activeRouteId, 'starbucks');
        await confirmation.waitFor({ state: 'visible' });
        await settle();
      }
      if (station || retry) {
        const turn = await observeTurn(p, i, entry, station?.clips.get(entry.key), task, confirmation, current);
        (follow ? report.spelling : report.rows).push(turn);
        await save();
        await settle();
        if (turn.outcome !== 'retained' || turn.shopping || turn.prompted || (follow && turn.review)) await reset();
        continue;
      }
      const before = await current();
      const replies = [];
      let requests = 0;
      const isChat = (r) => r.method() === 'POST' && new URL(r.url()).pathname.endsWith('/api/visit/chat');
      const count = (r) => { if (isChat(r)) requests++; };
      const observe = (r) => { if (isChat(r.request())) replies.push(r); };
      p.on('request', count);
      p.on('response', observe);
      let row;
      try {
        const times = await p.evaluate((i) => window.probe.say(String(i)), i);
        const read = ({ start, end }) => {
          const r = window.probe;
          const transcripts = r.events.filter((x) => x.type === 'transcript' && x.at >= start);
          const gate = r.events.find((x) => x.type === 'error' && x.reason === 'gate' && x.at >= start);
          const heard = transcripts[0] || gate;
          const reply = heard && r.sent.find((x) => x.type === 'speak' && x.at >= heard.at);
          const speaking = reply && r.events.find((x) => x.type === 'playing' && x.turn === reply.turn);
          const audible = speaking && r.volumes.find((v) => v >= speaking.at - 5);
          if (!audible) return false;
          return {
            videoFrames: r.frames.filter((f) => f.at >= start).length,
            text: heard.text ?? null,
            ...(gate && !transcripts.length ? { review: true } : {}),
            transcripts: transcripts.length,
            response: reply.text,
            asrMs: Math.round(heard.at - end),
            firstAudioMs: Math.round(audible - end),
          };
        };
        row = await (await p.waitForFunction(read, times)).jsonValue();
      } finally {
        p.off('request', count);
        p.off('response', observe);
      }
      let session;
      if (row.review) {
        assert(!follow, 'A follow-up letter is not an ambiguous number');
        Object.assign(row, await heldGate(current, before, requests, replies.length, row.transcripts, row.response));
        session = await readSession();
      } else {
        assert.equal(requests, 1, 'A clean question must have a single chat write');
        assert.equal(replies.length, 1);
        assert(replies[0].ok(), 'Chat status ' + replies[0].status());
        session = (await replies[0].json()).session;
      }
      const direct = session.activeRouteId === 'b12';
      const confirm = session.confirmTarget === 'b12';
      assert(!(direct && confirm));
      assert(direct || session.activeRouteId === 'starbucks');
      await task.filter({ hasText: direct ? /B12/ : /星巴克|Starbucks/i }).waitFor();
      await confirmation.waitFor({ state: confirm ? 'visible' : 'hidden' });
      const outcome = direct ? 'direct' : confirm ? 'confirm' : 'retained';
      if (direct) assert.match(row.response, /B12.*165\s*(?:米|m)/i);
      if (confirm) assert.match(row.response, /请确认，您说的是|Do you mean/i);
      if (row.review) verifyGateReview({ ...row, outcome });
      else assert.equal(typeof row.text, 'string');
      assert(row.videoFrames >= 5, 'Missing presented video frames');
      assert.doesNotMatch(row.response, /货架|规格记录|¥|跑鞋|PUMA Velocity/i, entry.key);
      assert.equal(session.activeProducts.length, 0, entry.key);
      assert(!session.selectedSize, entry.key);
      (follow ? report.spelling : report.rows).push({
        key: entry.key,
        speaker,
        origin: 'starbucks',
        destination: session.activeRouteId,
        confirmation: session.confirmTarget ?? null,
        group: entry.group,
        wavSha256: entry.wavSha256,
        reference: entry.reference,
        outcome,
        ...row,
      });
      await save();
      await settle();
      // Score only the voice turn above. When the UI asks for a letter,
      // test a separate visitor action without feeding any label to ASR.
      if (follow) assert(!confirm, 'A letter must consume the pending question');
      if (!follow && confirm) {
        const letter = entry.group === '12' || entry.group === 'B12' ? 'B' : 'A';
        await click(p, '补充字母');
        assert(await input.evaluate((field) => field === document.activeElement));
        const done = chat();
        await p.keyboard.type(letter);
        await p.keyboard.press('Enter');
        const result = await done;
        assert(result.ok());
        const next = (await result.json()).session;
        const expected = letter === 'B' ? 'b12' : 'starbucks';
        assert.equal(next.activeRouteId, expected);
        assert(!next.confirmTarget);
        await confirmation.waitFor({ state: 'hidden' });
        await task.filter({ hasText: letter === 'B' ? /B12/ : /星巴克|Starbucks/i }).waitFor();
        const message = next.messages.at(-1);
        assert(message.role === 'assistant' && message.text.includes(letter + '12'));
        if (letter === 'A') assert(!message.text.includes('B12'));
        report.keyboardFollowUps.push({ key: entry.key, letter, destination: next.activeRouteId });
        await settle();
      }
      if (direct || confirm) await reset();
    }
    await noOverflow(p, speaker);
    await click(p, '关闭麦克风');
    await p.close();
    console.log('Spoken gate turns', report.rows.length, 'of', report.expected);
    await save();
    if (pilot) break;
  }
});
if (retry) {
  assert.equal(report.rows.length, report.expected);
  report.summary = reportRetries(report.rows);
  report.finished = new Date().toISOString();
  await save();
  console.log(JSON.stringify(report.summary));
  assert.equal(report.summary.wrongRoute, 0);
  assert.equal(report.summary.shopping, 0);
  assert.equal(report.summary.retained, report.summary.refusals);
  assert.equal(report.summary.audible, report.expected);
  assert.equal(report.summary.noReply, 0);
} else if (station) {
  assert.equal(report.rows.length, report.expected);
  assert.equal(report.spelling.length, pilot ? 3 : 18);
  report.summary = reportStation(report.rows, report.spelling);
  report.finished = new Date().toISOString();
  await save();
  console.log(JSON.stringify(report.summary));
  for (const result of Object.values(report.summary)) {
    assert.deepEqual(result.inappropriate, [], 'Wrong destination');
    assert.deepEqual(result.shopping, [], 'Spurious inventory query');
    assert.equal(result.preserved, result.declined, 'Unconfirmed refusal');
    assert.equal(result.audible, result.total, 'Missing audible response');
    assert.deepEqual(result.ignored, [], 'Missing reply');
  }
} else {
  const rows = report.rows,
    target = rows.filter((r) => r.group === 'B12'),
    other = rows.filter((r) => r.group !== 'B12');
  const count = (set, kind) => set.filter((r) => r.outcome === kind).length;
  const positives = report.spelling.filter((r) => r.group === 'B');
  const negatives = report.spelling.filter((r) => r.group !== 'B');
  report.summary = {
    letters: {
      requested: positives.length,
      direct: count(positives, 'direct'),
      other: negatives.length,
      wrongRoute: count(negatives, 'direct'),
      understoodA: negatives.filter((r) => r.group === 'A' && /A12/i.test(r.response)).length,
      refused: count(
        negatives.filter((r) => r.group === 'deny'),
        'retained'
      ),
    },
    keyboard: report.keyboardFollowUps.length,
    navigated: report.keyboardFollowUps.filter((x) => x.destination === 'b12').length,
    preserved: report.keyboardFollowUps.filter((x) => x.destination === 'starbucks').length,
    reviews: rows.filter((r) => r.review).length,
    requested: target.length,
    direct: count(target, 'direct'),
    confirm: count(target, 'confirm'),
    missed: count(target, 'retained'),
    other: other.length,
    wrongRoute: count(other, 'direct'),
    partialConfirm: count(
      other.filter((x) => x.group === '12'),
      'confirm'
    ),
    extraConfirm: count(
      other.filter((x) => x.group !== '12'),
      'confirm'
    ),
    refusals: other.filter((r) => r.group === 'refusal').length,
    refusalsKept: count(
      other.filter((r) => r.group === 'refusal'),
      'retained'
    ),
    ambiguous: other.filter((r) => r.group === 'ambiguous').length,
    ambiguousKept: count(
      other.filter((r) => r.group === 'ambiguous'),
      'retained'
    ),
    audioP50: quantile(rows, 'firstAudioMs', 0.5),
    audioP95: quantile(rows, 'firstAudioMs', 0.95),
    asrP95: quantile(rows, 'asrMs', 0.95),
  };
  report.finished = new Date().toISOString();
  await save();
  console.log(JSON.stringify(report.summary));
  assert.equal(rows.length, report.expected);
  assert.equal(report.spelling.length, pilot ? 3 : 18);
  assert.equal(report.summary.letters.wrongRoute, 0, 'Wrong destination on spoken clarification');
  assert(report.summary.direct > 0);
  assert.equal(report.summary.wrongRoute, 0, 'Wrong destination on live audio');
  assert.equal(
    report.summary.refusalsKept,
    report.summary.refusals,
    'Refusal did not preserve the previous route'
  );
}
