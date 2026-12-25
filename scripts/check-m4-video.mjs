// Record the published web page only, with an injected synthetic microphone.
// Staff actions go through the same authorized API used by the console.
// Benchmarking is a separate command because screen capture changes latency.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { runPython, runtime } from './test-server.mjs';
import { browserLab, btn, click, has } from './m4-browser-kit.mjs';
import { endpointMap } from './m4-lab-kit.mjs';
import { setup, startCapture } from './record-tab.mjs';

const evidence = process.env.LIVEX_EVIDENCE;
assert(evidence && process.env.LIVEX_MEDIA_KEY, '请先指定 LIVEX_EVIDENCE，使用 npm run record:m4 录制。');
await mkdir(evidence, { recursive: true });
await browserLab(async ({ f, page }) => {
  const voice = process.env.LIVEX_TEST_VOICE || join(f.root, 'voice');
  if (!process.env.LIVEX_TEST_VOICE) await runPython([resolve('scripts/make-speech.py'), voice], runtime);
  const agent = f.client();
  await agent.request('trial', {});
  const web = endpointMap(await agent.request('studio')).web;
  const p = await page('published-video', 1440, 900);
  p.setDefaultTimeout(30000);
  await p.addInitScript(setup);
  await p.route(/\/virtual-voice\/manual\.wav$/, (route) =>
    route.fulfill({ path: join(voice, 'manual.wav'), contentType: 'audio/wav' })
  );
  await p.goto(f.origin + '/p/' + web.token);
  await btn(p, '视频').waitFor();
  await p.evaluate(() => document.fonts.ready);
  const { start, turns, finish } = await startCapture(p, f.root, { workspace: true });
  const now = () => Date.now() - start;
  const spoken = async (name, answer, act, hasVoice = false) => {
    await p.waitForTimeout(650);
    const at = now();
    await act();
    const response = p.getByText(answer).first();
    await response.waitFor();
    await btn(p, '打断').waitFor();
    const playing = now(),
      text = await response.innerText();
    await btn(p, '打断').waitFor({ state: 'detached' });
    const end = now();
    turns.push({ name, spoken: hasVoice, at, playing, end, text });
    console.log(name, playing, end, text.replaceAll('\n', ' '));
  };
  await spoken('welcome', /您好.*查询|您好.*查手册/, () => click(p, '视频'));
  await p.waitForFunction(() => {
    const v = document.querySelector('video');
    return v?.videoWidth === 480 && v.videoHeight === 620 && v.getVideoPlaybackQuality().totalVideoFrames > 10;
  });
  await click(p, '打开麦克风');
  await btn(p, '关闭麦克风').waitFor();
  await spoken('manual', /蓝鲸七号/, () => p.evaluate(() => window.capture.say('manual')), true);
  await has(p, /第 2 页/);
  await has(p, /混合检索/);
  await click(p, '关闭麦克风');
  await spoken('handoff', /已请求人工协助/, () => click(p, '转人工'));
  await has(p, '等待坐席');
  const { rows } = await agent.request('threads?queue=waiting');
  assert.equal(rows.length, 1);
  const path = 'threads/' + rows[0].id + '/';
  const claimed = await agent.request(path + 'claim', {});
  assert.equal(claimed.status, 'human');
  await has(p, '人工接管');
  const question = '我想记下来，手册里要看哪一页？';
  const input = p.getByLabel('发送消息');
  await input.fill(question);
  await p.waitForTimeout(900);
  await click(p, '发送');
  await has(p, question);
  const state = await agent.request('threads/' + rows[0].id);
  assert.equal(state.messages.at(-1).sender, 'visitor');
  const answer = '请翻到旅客服务手册第二页，借伞口令是蓝鲸七号。';
  await spoken('staff', /请翻到旅客服务手册/, () =>
    agent.request(path + 'reply', { text: answer, nonce: randomUUID() })
  );
  await has(p, '人工坐席');
  await p.waitForTimeout(900);
  await click(p, '确认已解决');
  await click(p, '5 星');
  await has(p, '感谢评价');
  await p.waitForTimeout(1400);
  await finish();
  await p.close();
  const closed = await agent.request('threads/' + rows[0].id);
  assert.equal(closed.status, 'closed');
  assert.equal(closed.rating, 5);
  await runPython(['scripts/record-guide.py', f.root, resolve(evidence)]);
  const report = JSON.parse(await readFile(join(evidence, 'm4-conversation.json'), 'utf8'));
  assert.equal(report.turns.length, 4);
  assert(report.turns.every((t) => t.outputRms > 0.002));
  console.log(
    'Published channel: actual video, PDF p2 answer, staff takeover via SSE, reply, closed thread and rating recorded.'
  );
});
