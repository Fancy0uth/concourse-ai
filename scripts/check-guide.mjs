// Record only this headless, isolated kiosk tab and its test audio streams.
// This replay is for inspection. The benchmark runs without a screencast.
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { mkdir, readFile } from 'node:fs/promises';
import { setup, startCapture } from './record-tab.mjs';
import { chromium } from 'playwright';
import { chrome, runPython, runtime, testServer } from './test-server.mjs';

const evidence = process.env.LIVEX_EVIDENCE;
if (!evidence) throw Error('请先设置 LIVEX_EVIDENCE，录制会保存在独立证据目录中。');
const app = await testServer();
const voice = process.env.LIVEX_TEST_VOICE || join(app.dir, 'voice');
let browser;

try {
  await mkdir(evidence, { recursive: true });
  if (!process.env.LIVEX_TEST_VOICE) await runPython([resolve('scripts/make-speech.py'), voice], runtime);
  await app.start();
  const { item } = await app.api('kb/pdf?title=' + encodeURIComponent('T2 旅客服务手册') + '&venue=T2',
    await readFile('docs/samples/T2-guide.pdf'), { type: 'application/pdf' });
  assert.equal(item.index, 'hybrid');
  assert.deepEqual(item.ocrPages, [4]);
  browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, permissions: [] });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(22000);
  await page.addInitScript(setup);
  await page.route(/\/virtual-voice\/(cafe|manual)\.wav$/, r => r.fulfill({
    path: join(voice, new URL(r.request().url()).pathname.split('/').at(-1)), contentType: 'audio/wav',
  }));
  await page.goto(app.base + '/?kiosk');
  const button = name => page.getByRole('button', { name, exact: true });
  await button('语音提问').waitFor();
  await button('手册 · 宠物托运').waitFor();
  const {start,turns,finish} = await startCapture(page,app.dir);
  await page.waitForTimeout(950);
  await button('语音提问').click();
  await page.waitForTimeout(1000);
  await button('同意并开启麦克风').click();
  await button('关闭麦克风').waitFor();
  await page.getByTestId('rtc-stats').getByText(/已解码/).waitFor();
  const ask = async (name, answer) => {
    await page.waitForTimeout(800);
    const at = Date.now() - start;
    if (name === 'scan') await button('手册 · 宠物托运').click();
    else await page.evaluate(name => window.capture.say(name), name);
    const response = page.getByText(answer).first();
    await response.waitFor();
    await button('停止播报').waitFor();
    const playing = Date.now() - start;
    const text = await response.innerText();
    await button('停止播报').waitFor({ state: 'detached' });
    const end = Date.now() - start;
    console.log(name, text.replaceAll('\n', ' '), 'voice', end - playing, 'ms');
    turns.push({ name, at, playing, end, text });
  };
  await ask('manual', /蓝鲸七号[\s\S]*第 2 页/);
  await ask('scan', /东区四号厅[\s\S]*第 4 页.*扫描识别/);
  await ask('cafe', /星巴克[\s\S]*从大屏出发/);
  await button('关闭麦克风').click();
  await page.waitForTimeout(800);
  await button('结束并清屏').click();
  await button('连接数字人').waitFor();
  await page.waitForTimeout(700);
  await finish();
  assert.deepEqual(errors, []);
  await browser.close();
  browser = null;
  await runPython(['scripts/record-guide.py', app.dir, resolve(evidence)]);
} finally {
  await browser?.close();
  await app.close();
}
