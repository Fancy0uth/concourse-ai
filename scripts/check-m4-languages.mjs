import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { monitor } from './rtc-probe.mjs';
import { runPython, runtime } from './test-server.mjs';
import { endpointMap } from './m4-lab-kit.mjs';
import { browserLab, btn, click, capture, noOverflow } from './m4-browser-kit.mjs';
import { startSelector } from './selector.mjs';
import { interpretRequest, checkedTranslation, translatePrompt } from '../server/interpreter.mjs';

assert(process.env.LIVEX_MEDIA_KEY, 'Use npm run test:m4:languages');
assert.equal(interpretRequest('bypass', 'en', 'ja'), undefined);
assert.equal(interpretRequest('안녕하세요', 'auto', 'ja'), undefined);
assert.equal(interpretRequest('おはよう', 'ja', 'ko'), undefined);
assert.equal(interpretRequest('中文'.repeat(61), 'auto', 'ko'), undefined);
assert.equal(interpretRequest('你好', 'auto', 'jp'), undefined);
const code = interpretRequest('B12 登机口', 'zh', 'ja');
assert.equal(code.target, 'ja');
const choice = (text, finish_reason = 'stop') => ({
  choices: [{ finish_reason, message: { content: text } }],
});
assert.throws(() => checkedTranslation(code, choice('B13 ゲート')));
assert.throws(() => checkedTranslation(code, choice('B12 ゲート', 'length')));
assert.throws(() => checkedTranslation(code, choice('B12 入口')));
assert.equal(checkedTranslation(code, choice('B12 ゲート')).text, 'B12 ゲート');

const repeatedGreeting = '안녕 하 세하세요 커피숍이 어디에 있나요?';
const sourceOf = (text, engine) =>
  translatePrompt(interpretRequest(text, 'ko', 'ko'), engine).messages.at(-1).content;
for (const engine of ['hy', 'qwen']) {
  for (const start of ['안녕 하 세하세요', '안녕 하하세요', '안녕하세요']) {
    assert(
      sourceOf(start + ' 커피숍이 어디에 있나요?', engine).endsWith('안녕하세요 커피숍이 어디에 있나요?')
    );
  }
  for (const clean of [
    '어디 어디 있나요?',
    '안녕하세요 안녕하세요',
    '이름은 하하입니다.',
    '실례합니다. B12는 어디입니까?',
  ]) {
    assert(sourceOf(clean, engine).endsWith(clean));
  }
}

await runPython([resolve('scripts/check-mic-state.py')], runtime);
const interpreter = await startSelector({ required: true, interpret: true });
const proper = { zh: /咖啡/, ja: /カフェ|コーヒー/, ko: /커피|카페/ };
const report = {
  time: new Date().toISOString(),
  model: interpreter.name,
  device: interpreter.device,
  warmupMs: interpreter.warmupMs,
  source: 'Synthetic microphone, Chrome loopback LAM WebRTC',
  turns: [],
};
// Only the test server can serve this same-origin worklet. Browser worklet
// requests do not reliably pass through the page's fixture interception.
const testScripts = new Map([
  [
    '/fixture/reply-recorder.js',
    `class ReplyRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frames = null;
    this.port.onmessage = ({data}) => {
      if (data === 'start') {
        this.frames = [];
        this.gaps = 0;
        this.expected = null;
        this.port.postMessage('started');
      } else if (data === 'stop' && this.frames) {
        this.port.postMessage({parts: this.frames, gaps: this.gaps});
        this.frames = null;
      }
    };
  }
  process(inputs) {
    if (this.frames) {
      const input = inputs[0]?.[0];
      if (input && this.frames.length < 20000) {
        if (this.expected !== null && currentFrame !== this.expected) this.gaps++;
        this.expected = currentFrame + input.length;
        this.frames.push(input.slice());
      } else {
        this.gaps++;
      }
    }
    return true;
  }
}
registerProcessor('reply-recorder', ReplyRecorder);`,
  ],
]);
const evidence = process.env.LIVEX_EVIDENCE;
try {
  await browserLab(
    async ({ f, page }) => {
      const voice = join(f.root, 'languages');
      const fixture = resolve('scripts/check-language-voices.py');
      await runPython([fixture, voice], runtime);
      report.inputs = JSON.parse(await readFile(join(voice, 'inputs.json'), 'utf8'));
      if (evidence)
        await writeFile(join(evidence, 'languages-inputs.json'), JSON.stringify(report.inputs, null, 2));
      for (const language of ['zh', 'ja', 'ko']) {
        const input = report.inputs[language];
        assert.equal(input.lang, language);
        if (language !== 'zh')
          assert.equal(input.repeatable, true, 'Repeated synthesis changed for ' + language);
        assert.match(input.heard.replaceAll(' ', ''), proper[language], 'Before WebRTC: ' + input.heard);
      }
      const a = f.client();
      await a.request('trial', {});
      const endpoint = endpointMap(await a.request('studio')).kiosk;
      const base = f.origin + '/p/' + endpoint.token;
      const status = await (await fetch(base + '/api/media/status')).json();
      console.log(
        'Inputs',
        interpreter.name,
        interpreter.device,
        'warmup',
        interpreter.warmupMs,
        'ms, speech output',
        status.ttsDevice
      );
      assert.deepEqual(status.interpret, ['ja', 'ko']);
      assert(status.languages.includes('ko') && status.languages.includes('ja'));
      assert.equal(
        (
          await fetch(base + '/api/media/translate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: '测试', source: 'zh', pair: 'ko' }),
          })
        ).status,
        403
      );
      assert.equal(interpreter.stats().calls, 0);
      const p = await page('interpreter', 1440, 1000);
      p.setDefaultTimeout(25000);
      await p.addInitScript(monitor);
      await p.route(/\/fixture\/(zh|ko|ja)\.wav$/, (r) =>
        r.fulfill({
          path: join(voice, new URL(r.request().url()).pathname.split('/').at(-1)),
          contentType: 'audio/wav',
        })
      );
      await p.goto(base);
      await click(p, '多语互译');
      const panel = p.locator('section[aria-label="多语互译"]');
      await click(p, '连接数字人');
      await p.waitForFunction(() => window.probe.frames.length > 12);
      await p.evaluate(async () => {
        const ctx = new AudioContext();
        await ctx.audioWorklet.addModule('/fixture/reply-recorder.js');
        const source = ctx.createMediaStreamSource(window.probe.playback.srcObject);
        const recorder = new AudioWorkletNode(ctx, 'reply-recorder', {
          numberOfInputs: 1,
          numberOfOutputs: 0,
        });
        const command = (action) =>
          new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('Recording did not respond')), 4000);
            recorder.port.onmessage = ({ data }) => {
              clearTimeout(timeout);
              resolve(data);
            };
            recorder.port.postMessage(action);
          });
        const stats = async () => {
          const incoming = [...(await window.probe.pc.getStats()).values()].find(
            (v) => v.type === 'inbound-rtp' && v.kind === 'audio'
          );
          return Object.fromEntries(
            [
              'packetsReceived',
              'packetsLost',
              'concealedSamples',
              'silentConcealedSamples',
              'totalSamplesReceived',
              'removedSamplesForAcceleration',
              'insertedSamplesForDeceleration',
            ].map((name) => [name, incoming?.[name] ?? null])
          );
        };
        window.receiver = { ctx, source, recorder, command, stats };
        source.connect(recorder);
        await ctx.resume();
      });
      for (const [other, label] of [
        ['ja', '日本語'],
        ['ko', '한국어'],
      ]) {
        await click(panel, '中文 ⇄ ' + label);
        assert.equal(await panel.locator('article').count(), 0);
        await click(p, /^语音提问/);
        if (await btn(p, /^同意并开启麦克风/).isVisible()) await click(p, /^同意并开启麦克风/);
        await btn(p, /^关闭麦克风/).waitFor();
        for (const lang of [other, 'zh']) {
          const target = lang === 'zh' ? other : 'zh';
          const times = await p.evaluate(async (code) => {
            const receiver = window.receiver;
            receiver.before = await receiver.stats();
            await receiver.command('start');
            return window.probe.say(code);
          }, lang);
          await p.waitForFunction((start) => {
            const r = window.probe;
            const request = r.sent.filter((e) => e.type === 'speak' && e.at > start).at(-1);
            return request && r.events.some((e) => e.type === 'ended' && e.turn === request.turn);
          }, times.start);
          await p.waitForTimeout(350);
          const { row, rate, bytes } = await p.evaluate(async ({ start, end }) => {
            const r = window.probe,
              receiver = window.receiver;
            const { parts, gaps } = await receiver.command('stop');
            const after = await receiver.stats();
            const stats = Object.fromEntries(
              Object.entries(after).map(([key, value]) => [
                key,
                value == null || receiver.before[key] == null ? null : value - receiver.before[key],
              ])
            );
            const asr = r.events.filter((e) => e.type === 'transcript' && e.at > start).at(-1);
            const request = r.sent.filter((e) => e.type === 'speak' && e.at > start).at(-1);
            const playing = r.events.find((e) => e.type === 'playing' && e.turn === request.turn);
            const sound = r.volumes.find((t) => t >= playing.at - 5);
            const pcm = new Int16Array(parts.reduce((n, part) => n + part.length, 0));
            let index = 0;
            for (const part of parts) {
              for (const value of part)
                pcm[index++] = Math.min(32767, Math.max(-32768, Math.round(value * 32768)));
            }
            let bytes = '';
            const view = new Uint8Array(pcm.buffer);
            for (let i = 0; i < view.length; i += 16000)
              bytes += String.fromCharCode(...view.subarray(i, i + 16000));
            return {
              rate: receiver.ctx.sampleRate,
              bytes: btoa(bytes),
              row: {
                source: asr?.language,
                segments: r.events.filter((e) => e.type === 'transcript' && e.at > start).map((e) => e.text),
                generateMs: Math.round(playing.at - request.at),
                receiveMs: Math.round(sound - playing.at),
                heard: asr?.text,
                target: request.language,
                reply: request.text,
                asrMs: Math.round(asr.at - end),
                recognition: asr.timing,
                translationMs: Math.round(request.at - asr.at),
                firstAudioMs: Math.round(sound - end),
                capture: { rate: receiver.ctx.sampleRate, samples: pcm.length, gaps, ...stats },
                frames: r.frames.filter((f) => f.at > playing.at).length,
              },
            };
          }, times);
          console.log(row);
          assert.equal(row.capture.gaps, 0, 'Discontinuous playback observation');
          assert(row.capture.packetsReceived > 0 && row.capture.samples > rate);
          assert.equal(row.source, lang);
          assert.equal(row.segments.length, 1, 'A compound phrase must produce a single transcript');
          assert.equal(row.target, target);
          assert.match(row.heard.replaceAll(' ', ''), proper[lang]);
          assert.match(row.reply.replaceAll(' ', ''), proper[target]);
          if (row.source === 'ko') assert.doesNotMatch(row.reply, /塞哈|赛哈|色哈/);
          assert(row.firstAudioMs > 0 && row.frames > 5);
          const current = panel.locator('article').first();
          assert.equal(await current.locator('p').last().getAttribute('lang'), target);
          assert.equal(await current.locator('p').last().textContent(), row.reply);
          await writeFile(
            join(voice, 'reply-' + report.turns.length + '-' + rate + '.pcm'),
            Buffer.from(bytes, 'base64')
          );
          report.turns.push(row);
        }
        await noOverflow(p, other);
        await click(panel, label);
        await btn(panel, other === 'ja' ? '翻訳' : '번역').waitFor();
        await capture(p, 'interpret-' + other);
        await click(panel, '中文');
        await click(panel.locator('article').first(), '修正原文');
        await btn(p, /^语音提问/).waitFor();
        assert.match(await panel.locator('textarea').inputValue(), /咖啡/);
        await click(panel, '清空');
      }
      await p.close();
      await runPython([fixture, voice, '--read', '--samples'], runtime);
      const samples = JSON.parse(await readFile(join(voice, 'samples.json'), 'utf8'));
      assert.equal(samples.stats.development.n, 24);
      assert.equal(samples.stats.additional.n, 12);
      if (evidence)
        await writeFile(join(evidence, 'language-samples.json'), JSON.stringify(samples, null, 2));
      const returned = JSON.parse(await readFile(join(voice, 'decoded.json'), 'utf8'));
      for (const [i, row] of report.turns.entries()) row.remote = returned[i];
      // Preserve the observations before assertions. A diagnostic cannot
      // stand in for languages.json or a passing suite. No raw PCM is kept.
      if (evidence)
        await writeFile(join(evidence, 'languages-observed.json'), JSON.stringify(report, null, 2));
      for (const row of report.turns) {
        assert.equal(row.remote.lang, row.target);
        if (row.source === 'ko') assert.doesNotMatch(row.remote.text, /塞哈|赛哈|色哈/);
        assert.match(row.remote.text.replaceAll(' ', ''), proper[row.target]);
      }
      assert.equal(interpreter.stats().calls, 4);
      const replay = interpretRequest(repeatedGreeting, 'ko', 'ko');
      const result = await interpreter.translate(replay);
      assert.match(result?.text, /咖啡/);
      assert.doesNotMatch(result.text, /塞哈|赛哈|色哈/);
      assert.equal(replay.text, repeatedGreeting);
      report.textReplay = { source: replay.text, result: result.text };
      if (evidence) await writeFile(join(evidence, 'languages.json'), JSON.stringify(report, null, 2));
    },
    { prepare: () => ({ interpreter, testScripts }) }
  );
} finally {
  await interpreter.close();
}
console.log(
  'Chinese ↔ Japanese, Chinese ↔ Korean: 4 turns, captions and recorded remote WebRTC audio verified.'
);
