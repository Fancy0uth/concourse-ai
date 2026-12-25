import { monitor } from './rtc-probe.mjs';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { chrome, runPython, testServer, runtime } from './test-server.mjs';

const app = await testServer();
const evidence = process.env.LIVEX_EVIDENCE;
const voice = process.env.LIVEX_TEST_VOICE || join(app.dir, 'voice');
const samples = [];
const errors = [];
const loops = process.argv.includes('--bench') ? 4 : 1;
let browser;

try {
  if (evidence) await mkdir(evidence, { recursive: true });
  if (!process.env.LIVEX_TEST_VOICE) await runPython([resolve('scripts/make-speech.py'), voice], runtime);
  await app.start();
  const status = await app.api('media/status');
  assert.ok(status.video && status.translation && status.embeddings);
  await app.api('kb/pdf?title=' + encodeURIComponent('旅客手册') + '&venue=T2',
    await readFile(resolve('docs/samples/T2-guide.pdf')), { type: 'application/pdf' });
  browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1020 } });
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(12500);
  await page.addInitScript(monitor);
  await page.route(/\/fixture\/[a-z-]+\.wav$/, r =>
    r.fulfill({ path: join(voice, new URL(r.request().url()).pathname.split('/').at(-1)), contentType: 'audio/wav' }));
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(app.base + '/?kiosk');
  const engine = process.argv.includes('--lam') ? 'lam_audio' : status.engines[0].id;
  if (status.engines.length > 1) await page.getByLabel('实时引擎').selectOption(engine);
  await button('语音提问').click();
  await button('同意并开启麦克风').click();
  await page.getByTestId('rtc-stats').waitFor();
  await button('关闭麦克风').waitFor();
  const constraints = await page.evaluate(() => window.probe.constraints);
  assert.ok(constraints.echoCancellation && constraints.noiseSuppression && constraints.autoGainControl);
  await page.evaluate(() => window.probe.say('silence'));
  await page.waitForTimeout(3550);
  assert.equal(await page.evaluate(() => window.probe.sent.filter(m => m.type === 'speak').length), 0, 'Noise only');
  const initial = await page.getByTestId('rtc-stats').innerText();
  console.log('First connection', initial);
  const scenarios = [
    ['cafe', /星巴克|咖啡/], ['lounge', /休息室/], ['gate', /B12/], ['stock', /余 \d|有货/], ['manual', /蓝鲸七号/],
  ];
  // A prompt from the microphone can be audible without a submitted
  // utterance. Track the write boundary separately from the speaker turn.
  let chats = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname.endsWith('/api/visit/chat')) chats++;
  });
  const task = page.getByLabel('当前任务', { exact: true });
  async function ask(name, pattern, translate = false) {
    const previous = name === 'gate' ? await task.innerText() : null;
    const writes = chats;
    const times = await page.evaluate(name => window.probe.say(name), name);
    await page.waitForFunction(({ start, measure }) => {
      const p = window.probe;
      const answer = p.sent.find(m => m.type === 'speak' && m.at > start);
      const playing = answer && p.events.find(m => m.type === 'playing' && m.turn === answer.turn);
      return playing && p.volumes.some(t => t >= playing.at - 5) && (!measure || !!p.pose(answer.turn));
    }, { start: times.start, measure: loops > 1 });
    const row = await page.evaluate(({ start, onset, end }) => {
      const p = window.probe;
      const request = p.sent.find(m => m.type === 'speak' && m.at > start);
      const turn = p.events.filter(m => m.at > start && m.at <= request.at);
      const transcripts = turn.filter(m => m.type === 'transcript');
      const gate = turn.find(m => m.type === 'error' && m.reason === 'gate');
      if (gate && transcripts.length) throw Error('Disputed gate also produced a transcript');
      const asr = gate || transcripts[0];
      if (!asr) throw Error('No recognition event before playback');
      const playing = p.events.find(m => m.type === 'playing' && m.turn === request.turn);
      const audible = p.volumes.find(t => t >= playing.at - 5);
      const pose = p.pose(request.turn);
      const interrupted = p.events.find(m => m.type === 'interrupted' && m.reason === 'vad' && m.at >= start && m.at < request.at);
      const mute = p.mutes.find(m => m.muted && m.at >= start && m.at < request.at);
      return {
        transcript: gate ? null : asr.text, lang: gate ? null : asr.language,
        ...(gate ? { held: true, transcripts: transcripts.length } : {}),
        spoken: request.text, asrMs: Math.round(asr.at - end),
        recognition: asr.timing,
        logicMs: Math.round(request.at - asr.at), synthesisMs: playing.firstPacketMs,
        playbackMs: Math.round(audible - playing.at), firstAudioMs: Math.round(audible - end),
        firstPoseMs: pose && Math.round(pose.at - end), skippedFrames: pose?.skip,
        bargeMs: interrupted && mute ? Math.round(mute.at - onset) : null,
      };
    }, times);
    // The generic help text also names B12. Verify the route actually on
    // screen and whether the visitor can confirm the inferred code.
    if (row.held) assert.equal(name, 'gate', 'A different task was interrupted by a gate prompt');
    let clarified = false;
    if (name === 'gate') {
      const current = page.getByLabel('当前任务', { exact: true }).locator('strong').first();
      const active = await current.innerText();
      const confirm = await button('确认去 B12').isVisible();
      if (row.held) {
        assert.match(active, /休息室/);
        assert.equal(await task.innerText(), previous);
        assert(!confirm);
        assert.equal(chats, writes);
        assert.equal(row.recognition?.acoustic, 'gate_review');
        assert.equal(row.spoken, '请先说字母，停一下，再说完整号码。');
        assert(row.firstAudioMs > 0);
        row.gateOutcome = 'held';
        clarified = true;
      } else if (/B12/.test(active)) {
        assert.match(row.spoken, /B12.*165\s*(?:米|m)/);
        assert(!confirm);
        row.gateOutcome = 'routed';
      } else {
        assert.match(active, /休息室/);
        assert.match(row.spoken, confirm ? /请确认，您说的是|Do you mean/i : /请确认目的地|Which destination/i);
        row.gateOutcome = confirm ? 'confirm' : 'repeat';
        clarified = true;
      }
    }
    // Report mismatches separately from transport success. A topic word such
    // as "gate" alone does not prove the original direction was preserved.
    if (translate) {
      const checks = {
        cafe: ['zh', /咖啡店.*哪里/, /where.*(?:coffee|cafe)/i],
        'en-price': ['en', /how much.*jacket/i, /(?:夹克|外套).*多少/],
        'en-gate': ['en', /get to (?:the )?boarding gate/i, /(?:去|到达|前往|到).*登机[门口闸]/],
      };
      const [lang, input, output] = checks[name.replace(/-noise$/, '')];
      assert.equal(row.lang, lang);
      row.translationCheck = { matchesInput: input.test(row.transcript), matchesOutput: output.test(row.spoken) };
      if (!row.translationCheck.matchesInput || !row.translationCheck.matchesOutput) {
        console.warn('Review translation', name, row.transcript, row.spoken);
      }
    }
    console.log(name, row.transcript, '→', row.spoken.slice(0, 32).replaceAll('\n', ' '),
      'ASR / logic / TTS+pose / playback / total / barge / display', row.asrMs, row.logicMs, row.synthesisMs, row.playbackMs, row.firstAudioMs, row.bargeMs, row.firstPoseMs);
    if (!row.held) assert.match(row.spoken, pattern);
    if (name === 'manual') await page.getByText(/来源《旅客手册》.*第 2 页/).first().waitFor();
    if (translate) {
      const latest = page.locator('section[aria-label="中英互译"] article').first();
      assert.match(await latest.innerText(), pattern);
      assert.equal(await latest.locator('p').first().getAttribute('lang'), row.lang);
    }
    if (evidence && ['manual', 'en-price'].includes(name)) {
      await page.screenshot({ path: join(evidence, 'speech-' + engine + '-' + name + '.png') });
    }
    await page.waitForTimeout(440);
    if (row.held) {
      // Check again after first sound. A delayed transcript or chat must
      // not be credited as a successful hold.
      row.transcripts = await page.evaluate(start =>
        window.probe.events.filter(e => e.type === 'transcript' && e.at > start).length, times.start);
      row.requests = chats - writes;
      row.unchanged = await task.innerText() === previous;
      assert.equal(row.transcripts, 0);
      assert.equal(row.requests, 0);
      assert(row.unchanged);
    }
    samples.push({ name, translate, clarified, ...row });
  }
  for (let i = 0; i < loops; i++) for (const [name, pattern] of scenarios) await ask(name, pattern);
  await ask('cafe-noise', /星巴克|咖啡/);
  await ask('lounge-noise', /休息室/);
  await ask('stock-noise', /余 \d|有货/);
  await button('停止播报').click();
  await button('中英互译').click();
  await ask('cafe', /cafe|coffee/i, true);
  await ask('en-price', /夹克|外套/, true);
  await ask('en-gate', /登机[门口]|登机闸/, true);
  await ask('en-gate-noise', /登机[门口]|登机闸/, true);
  const receiver = await page.evaluate(async () => {
    const data = [...(await window.probe.pc.getStats()).values()].filter(r => r.type === 'inbound-rtp');
    return data.map(({ kind, framesPerSecond, framesDecoded, framesDropped, packetsLost, packetsReceived, jitter, jitterBufferDelay, jitterBufferEmittedCount }) =>
      ({ kind, framesPerSecond, framesDecoded, framesDropped, packetsLost, packetsReceived, jitter, averageBufferMs: Math.round(jitterBufferDelay / jitterBufferEmittedCount * 1000) }));
  });
  // Correction is an explicit edit, separate from automatic speech recognition.
  const panel = page.locator('section[aria-label="中英互译"]');
  await panel.getByRole('button', { name: '修正原文' }).first().click();
  await page.getByRole('button',{name:/^语音提问/}).waitFor();
  const editor = panel.getByPlaceholder('输入要翻译的句子');
  assert.equal(await editor.inputValue(), samples.at(-1).transcript);
  await editor.fill('How do I get to the boarding gate?');
  await button('翻译').click();
  await panel.locator('article').first().getByText('How do I get to the boarding gate?', { exact: true }).waitFor();
  assert.match(await panel.locator('article').first().innerText(), /去.*登机[门口]/);
  await button('结束并清屏').click();
  await page.waitForFunction(() => window.probe.pc.connectionState === 'closed');
  assert.deepEqual(errors, []);
  const distribution = values => {
    values.sort((a, b) => a - b);
    const get = p => values[Math.max(0, Math.ceil(values.length * p) - 1)];
    return { n: values.length, p50: get(.5), p95: get(.95), max: values.at(-1) };
  };
  const results = {
    engine, initial, receiver,
    clarifications: samples.filter(s => s.clarified).length,
    translationReview: samples.filter(s => s.translationCheck &&
      (!s.translationCheck.matchesInput || !s.translationCheck.matchesOutput)).map(s => s.name),
    clean: distribution(samples.filter(s => !s.translate && !s.name.endsWith('-noise')).map(s => s.firstAudioMs)),
    all: distribution(samples.map(s => s.firstAudioMs)),
    visible: distribution(samples.flatMap(s => s.firstPoseMs != null ? [s.firstPoseMs] : [])),
    interruption: distribution(samples.flatMap(s => s.bargeMs != null ? [s.bargeMs] : [])),
  };
  console.log(JSON.stringify(results));
  assert.ok(results.interruption.n >= 3);
  if (loops > 1) {
    assert.equal(results.visible.n, samples.length);
    assert.ok(samples.every(row => row.firstPoseMs > 0));
  }
  if (evidence) await writeFile(join(evidence, 'voice-' + engine + '.json'), JSON.stringify({ ...results, samples }, null, 2));
} catch (error) {
  const page = browser?.contexts()[0]?.pages()[0];
  if (page) {
    console.error(await page.evaluate(() => window.probe.events.slice(-6)));
    if (evidence) await page.screenshot({ path: join(evidence, 'failed-conversation.png'), fullPage: true });
  }
  throw error;
} finally {
  await browser?.close();
  await app.close();
}
