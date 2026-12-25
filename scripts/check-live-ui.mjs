import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { chrome, runPython, testServer } from './test-server.mjs';

const app = await testServer();
const evidence = process.env.LIVEX_EVIDENCE;
let browser;
const errors = [];
try {
  if (evidence) await mkdir(evidence, { recursive: true });
  await runPython(['scripts/make-fixtures.py', app.dir]);
  await app.start();
  const status = await app.api('media/status');
  assert.equal(status.video, true, 'Run with scripts/with-media.mjs');
  browser = await chromium.launch({ executablePath: chrome, headless: true, args: [
    '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required',
  ] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } });
  // Only the test browser can suppress a presented frame or drop its own channel.
  // Audio, the server, the offer and the subsequent reconnection stay real.
  await page.addInitScript(() => {
    const render = HTMLVideoElement.prototype.requestVideoFrameCallback;
    HTMLVideoElement.prototype.requestVideoFrameCallback = function (callback) {
      if (window.simulateVideoStall) return 0;
      return render.call(this, callback);
    };
    const create = RTCPeerConnection.prototype.createDataChannel;
    RTCPeerConnection.prototype.createDataChannel = function (...args) {
      return window.liveChannel = create.apply(this, args);
    };
  });
  page.setDefaultTimeout(15000);
  page.on('pageerror', e => { errors.push(e.message); console.log('pageerror', e.message); });
  page.on('response', r => { if (r.status() >= 400) console.log(r.status(), new URL(r.url()).pathname); });
  const shot = async name => {
    if (evidence) await page.screenshot({ path: join(evidence, name + '.png'), fullPage: true });
  };
  const ask = '雨伞借还柜的解锁口令是什么？';
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(app.base);
  await button('Agent Studio 中台').click();
  await page.getByLabel('上传知识文件').setInputFiles(join(app.dir, 'manual.pdf'));
  await page.getByText(/已发布《manual》/).waitFor();
  await page.getByPlaceholder(/以 T2 访客/).fill(ask);
  await button('试问').click();
  await page.getByText('manual · 第 2 页', { exact: false }).first().waitFor();
  assert.match(await page.locator('blockquote').first().innerText(), /蓝鲸七号/);
  await shot('studio-pdf');
  await page.goto(app.base + '/?kiosk');
  await button('手册 · 借伞口令').waitFor();
  await button('连接数字人').click();
  await page.getByTestId('rtc-stats').waitFor();
  await page.getByTestId('rtc-stats').getByText(/已解码/).waitFor();
  await page.waitForFunction(() => document.querySelector('video[aria-label="实时数字人"]').videoWidth === 480);
  await button('手册 · 借伞口令').click();
  await page.getByText(/来源《manual》/).first().waitFor();
  await button('停止播报').waitFor();
  await shot('live-pdf');
  console.log('Decoded', await page.getByTestId('rtc-stats').innerText());
  await button('停止播报').click();
  await button('语音提问').click();
  await button('继续打字').click();
  await button('语音提问').click();
  await page.context().grantPermissions(['microphone']);
  await button('同意并开启麦克风').click();
  await button('关闭麦克风').click();
  await button('断开媒体').click();
  await button('连接数字人').waitFor();
  await button('仅接通语音').click();
  await page.getByText('WebRTC · 仅语音').first().waitFor();
  assert.equal(await page.getByTestId('rtc-stats').count(), 0);
  await page.getByPlaceholder(/输入目的地/).fill(ask);
  await button('发送').click();
  await button('停止播报').waitFor();
  await button('断开媒体').click();
  await page.route('**/api/media/offer', route => route.abort());
  await button('连接数字人').click();
  await button('重试实时连接').waitFor();
  await page.getByText('B12 路线 + 42 码库存').click();
  await page.getByLabel('当前任务').getByText('余 3', { exact: true }).waitFor();
  await page.unroute('**/api/media/offer');
  await page.evaluate(() => { window.simulateVideoStall = true; });
  await button('重试实时连接').click();
  await page.getByText(/视频未收到新帧/).first().waitFor();
  await page.getByText('WebRTC · 仅语音').first().waitFor();
  await page.getByPlaceholder(/输入目的地/).fill(ask);
  await button('发送').click();
  await button('停止播报').waitFor();
  await shot('audio-fallback');
  await page.evaluate(() => { window.simulateVideoStall = false; window.liveChannel.close(); });
  await page.getByText(/媒体连接已中断/).first().waitFor();
  await page.getByLabel('当前任务').getByText('余 3', { exact: true }).waitFor();
  await shot('text-fallback');
  await button('重试实时连接').click();
  await page.getByTestId('rtc-stats').waitFor();
  await page.getByLabel('当前任务').getByText('余 3', { exact: true }).waitFor();
  console.log('Passed video stall → audio answer → channel loss → text with task retained → video reconnect');
  await button('结束并清屏').click();
  assert.equal(await page.getByTestId('rtc-stats').count(), 0);
  await page.goto(app.base);
  await button('国产开源形象中心').click();
  if (status.engines.length > 1) await page.getByLabel('实时引擎').selectOption('lam_audio');
  await button('试播').click();
  await button('停止播报').waitFor();
  if (status.engines.length > 1) await page.getByText('LAM · WebRTC').first().waitFor();
  await page.waitForTimeout(550);
  await shot('avatar-studio');
  if (status.engines.length > 1) {
    await button('设为默认实时引擎').click();
    await page.getByText(/LAM 已设为默认/).waitFor();
    assert.equal((await app.api('media/status')).engine, 'LAM');
    await app.api('avatars/select', { mediaEngine: 'unsupported' }, { status: 400 });
  }
  await button('Digital AI 6大智能体').click();
  await page.getByPlaceholder(/输入问题/).fill(ask);
  await page.getByPlaceholder(/输入问题/).press('Enter');
  await page.getByText(/来源《manual》/).first().waitFor();
  await button('停止播报').waitFor();
  await button('语音与视频').click();
  await button('纯文字模式').waitFor();
  await page.goto('about:blank');
  await app.stop();
  await app.start();
  if (status.engines.length > 1) {
    assert.equal((await app.api('media/status')).engine, 'LAM');
    await page.goto(app.base + '/?kiosk');
    await button('手册 · 借伞口令').waitFor();
    await page.waitForFunction(() => document.querySelector('select[aria-label="实时引擎"]')?.value === 'lam_audio');
  }
  assert.equal((await app.api('kb/search', { query: ask })).hits[0].page, 2);
  await page.goto(app.base);
  await button('Agent Studio 中台').click();
  await button('撤回 manual').click();
  await button('确认撤回').click();
  await button('撤回 manual').waitFor({ state: 'detached' });
  await page.goto(app.base + '/?kiosk');
  await button('B12 路线 + 42 码库存').waitFor();
  assert.equal(await button('手册 · 借伞口令').count(), 0);
  assert.deepEqual(errors, []);
  console.log('Passed Studio PDF → kiosk quote + video + speech → mic consent → failure + retry → studio preview → digital agent → withdrawal.');
} catch (error) {
  const page = browser?.contexts()[0]?.pages()[0];
  if (page && evidence) await page.screenshot({ path: join(evidence, 'failed-live.png'), fullPage: true });
  throw error;
} finally {
  await browser?.close();
  await app.close();
}
