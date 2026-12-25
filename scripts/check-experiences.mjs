import { scanCode } from './scan-qr.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { join } from 'node:path';
import { chrome, testServer } from './test-server.mjs';

const t = await testServer();
const evidence = process.env.LIVEX_EVIDENCE;
const record = evidence && process.argv.includes('--record');
const live = process.argv.includes('--live');
const btn = (p, name) => p.getByRole('button', { name, exact: true });
const shot = async (page, name) => {
  if (evidence) await page.screenshot({ path: join(evidence, name + '.png'), fullPage: true });
};
let browser, screen, recorder;
const errors = [];
async function page(width, video = false) {
  const p = await browser.newPage({
    viewport: { width, height: 1050 },
    ...(video && record ? { recordVideo: { dir: t.dir, size: { width, height: 1050 } } } : {}),
  });
  p.setDefaultTimeout(17000);
  p.on('pageerror', e => { console.error(e.message); errors.push(e.message); });
  p.on('console', msg => { if (msg.type() === 'error') console.log(msg.text().slice(0, 140)); });
  p.on('response', r => { if (r.status() > 400) console.log(r.status(), new URL(r.url()).pathname); });
  return p;
}
try {
  await t.start();
  browser = await chromium.launch({ executablePath: chrome, headless: true, args: [
    '--use-angle=swiftshader', '--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream',
  ] });
  const k = screen = await page(1440, true);
  recorder = k.video();
  // Test harness only. No real camera, microphone, or private image is read.
  await k.addInitScript(() => {
    window.equipment = [];
    window.denyCamera = true;
    window.twoPeople = false;
    navigator.mediaDevices.getUserMedia = async options => {
      if (window.denyCamera || !options.video || options.audio) throw new DOMException('Denied', 'NotAllowedError');
      const fixture = new Image();
      fixture.src = '/lx-guide-lan.webp';
      await fixture.decode();
      const canvas = document.createElement('canvas');
      canvas.width = 864; canvas.height = 648;
      const ctx = canvas.getContext('2d');
      // Keep the face and two-person fixtures unchanged. For the photo
      // sequence, deliver frames explicitly. During WebRTC recording a
      // reopened canvas stream can be live without emitting any frames.
      const moments = document.querySelector('video[aria-label="留影预览"]');
      const generator = moments ? new MediaStreamTrackGenerator({ kind: 'video' }) : null;
      const writer = generator?.writable.getWriter();
      const stream = generator ? new MediaStream([generator]) : canvas.captureStream(18);
      const track = stream.getVideoTracks()[0];
      window.equipment.push(track);
      async function draw() {
        if (track.readyState !== 'live') {
          await writer?.close().catch(() => {});
          return;
        }
        ctx.fillStyle = '#222';
        ctx.fillRect(0, 0, 864, 648);
        if (window.twoPeople) {
          ctx.drawImage(fixture, 0, 30, 432, 576);
          ctx.drawImage(fixture, 432, 30, 432, 576);
        } else ctx.drawImage(fixture, 0, -65, 864, 1152);
        if (writer) {
          const frame = new VideoFrame(canvas, { timestamp: Math.round(performance.now() * 1000) });
          try {
            await writer.write(frame);
          } catch (error) {
            if (track.readyState === 'live') throw error;
            return;
          } finally {
            frame.close();
          }
        }
        setTimeout(draw, 55);
      }
      await draw();
      return stream;
    };
  });
  const noCamera = async () => k.waitForFunction(() => window.equipment.every(t => t.readyState === 'ended'));
  const setCamera = deny => k.evaluate(value => { window.denyCamera = value; }, deny);
  await k.goto(t.base + '/?kiosk');
  await btn(k, '虚拟试戴').click();
  const gl = k.locator('canvas[aria-label="眼镜三维商品"]');
  await gl.waitFor();
  await gl.press('ArrowLeft');
  await shot(k, 'eyewear-3d');
  await btn(k, '同意并开启试戴').click();
  await k.getByText(/相机未授权/).waitFor();
  assert.equal(await btn(k, '带此款去选购').isEnabled(), true);
  await setCamera(false);
  await btn(k, '同意并开启试戴').click();
  await k.getByText('已定位 · 实时试戴').waitFor();
  if (process.env.LIVEX_REQUIRE_LAYERS === '1')
    await k.locator('canvas[aria-label="人脸试戴合成"][data-surface="mesh"][data-occlusion="layers"]').waitFor();
  await btn(k, '圆屿圆框').click();
  await btn(k, '琥珀').click();
  await btn(k, 'L · 余 4').click();
  await k.waitForFunction(() => {
    const c = document.querySelector('canvas[aria-label="人脸试戴合成"]');
    return c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(v => v > 0);
  });
  await shot(k, 'try-on');
  await k.evaluate(() => { window.twoPeople = true; });
  await k.getByText(/检测到多人/).waitFor();
  await k.evaluate(() => { window.twoPeople = false; });
  await k.getByText('已定位 · 实时试戴').waitFor();
  await btn(k, '带此款去选购').click();
  await noCamera();
  assert.equal(await k.getByLabel('门店商品').inputValue(), 'LX-LOOP-TEA');
  assert.equal(await btn(k, 'L · 余 4').getAttribute('aria-pressed'), 'true');
  await btn(k, '加入购物车').click();
  await btn(k, '生成购买码').waitFor();
  console.log('TryOn: live face landmarks, denied permission, two faces suppressed, product and size carried into cart');

  await btn(k, '空间搭配').click();
  await k.locator('canvas[aria-label="三维休息室"]').waitFor();
  await k.getByText(/LX-CHAIR/).waitFor();
  await btn(k, '椅子换成松石绿').click();
  await k.getByText(/栖木休闲椅 · 松石绿/).waitFor();
  await k.getByPlaceholder(/输入空间调整指令/).fill('换成焦糖棕');
  await k.getByPlaceholder(/输入空间调整指令/).press('Enter');
  await k.getByText(/栖木休闲椅 · 焦糖棕/).waitFor();
  await btn(k, '撤销').click();
  await k.getByText(/栖木休闲椅 · 松石绿/).waitFor();
  await shot(k, 'lounge-day');
  await btn(k, '看看边几').click();
  await btn(k, '胡桃木').click();
  await btn(k, '切换夜间').click();
  await k.getByText(/涟漪边几 · 胡桃木/).waitFor();
  await shot(k, 'lounge-night');
  await btn(k, '选购同款').click();
  assert.equal(await k.getByLabel('门店商品').inputValue(), 'LX-TABLE');
  assert.equal(await btn(k, '胡桃木 · 余 3').getAttribute('aria-pressed'), 'true');
  await btn(k, '空间搭配').click();
  await btn(k, '看看落地灯').click();
  await btn(k, '重置').click();
  await k.getByText(/栖木休闲椅 · 砂岩白/).waitFor();
  console.log('Spaces: follow-up, undo, material choice, night lighting, SKU binding and reset');

  await btn(k, '中英互译').click();
  const sent = Promise.withResolvers(), resume = Promise.withResolvers();
  await k.route('**/api/media/translate', async route=>{
    sent.resolve();
    await resume.promise;
    await route.continue();
  },{times:1});
  await btn(k, '请问咖啡店在哪里？').click();
  await btn(k, '翻译').click();
  await sent.promise;
  const composing=k.getByPlaceholder('输入要翻译的句子');
  await composing.fill('第二句');
  await composing.fill('请问咖啡店在哪里？');
  resume.resolve();
  if (live) {
    await k.getByLabel('中英互译').getByText(/coffee shop/i).waitFor();
    assert.equal(await composing.inputValue(),'请问咖啡店在哪里？');
    await btn(k, '停止播报').waitFor();
    await btn(k, 'How much is this jacket?').click();
    await btn(k, '翻译').click();
    await k.getByLabel('中英互译').getByText(/夹克/).waitFor();
    await k.getByRole('button', { name: '修正原文' }).first().click();
    assert.equal(await btn(k, '自动识别').getAttribute('aria-pressed'), 'true');
    const correction = k.getByPlaceholder('输入要翻译的句子');
    assert.equal(await correction.inputValue(), 'How much is this jacket?');
    await correction.fill('How do I get to the boarding gate?');
    await btn(k, '翻译').click();
    await k.getByLabel('中英互译').getByText(/去.*登机[门口]/).waitFor();
    assert.equal(await k.getByLabel('中英互译').locator('article').count(), 3);
    await btn(k, 'English').click();
    await btn(k, 'Translate').waitFor();
    await shot(k, 'bilingual');
  } else {
    await k.getByText(/翻译服务不可用/).waitFor();
    assert.equal(await composing.inputValue(),'请问咖啡店在哪里？');
  }

  await btn(k, '旅途留影').click();
  await setCamera(true);
  await btn(k, '同意拍摄并开启相机').click();
  await k.getByText(/相机未授权/).waitFor();
  await setCamera(false);
  const snap = async () => {
    await btn(k, '倒计时 3 秒拍照').click();
    await k.getByAltText('旅途纪念卡预览').waitFor();
    await noCamera();
    await btn(k, '生成照片领取码').click();
    return scanCode(k, '留影领取二维码', '在新标签页领取照片');
  };
  await btn(k, '同意拍摄并开启相机').click();
  await btn(k, '倒计时 3 秒拍照').click();
  await btn(k, '取消拍摄').click();
  await noCamera();
  // Separate a stalled media attachment from consent. Simulate a browser
  // failing to deliver the first frame after a cancel and restart.
  if (!live) {
    await k.evaluate(() => {
      const el = document.querySelector('video[aria-label="留影预览"]');
      const source = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject');
      const play = el.play.bind(el);
      window.previewAttempts = 0;
      Object.defineProperty(el, 'srcObject', {
        configurable: true, get() { return source.get.call(this); },
        set(stream) {
          if (stream && ++window.previewAttempts === 1) return;
          source.set.call(this, stream);
        },
      });
      el.play = () => window.previewAttempts === 1 ? new Promise(() => {}) : play();
    });
    const begin = btn(k, '同意拍摄并开启相机');
    const requests = await k.evaluate(() => window.equipment.length);
    await begin.click();
    await k.getByText('已授权，正在读取相机画面…').waitFor();
    await btn(k, '倒计时 3 秒拍照').waitFor();
    assert.deepEqual(await k.evaluate(() => [window.previewAttempts, window.equipment.length]), [2, requests + 1]);
    await btn(k, '取消拍摄').click();
    await noCamera();
    await k.evaluate(() => {
      const el = document.querySelector('video[aria-label="留影预览"]');
      delete el.srcObject;
      delete el.play;
      delete window.previewAttempts;
    });
    console.log('Moments: stalled first preview recovered on the original track; no additional camera request.');
  }
  const m = await page(390);
  const replay = async url => {
    await m.goto(url);
    await m.getByText(/已领取或已失效/).waitFor();
    await m.goto('about:blank');
  };
  await btn(k, '同意拍摄并开启相机').click();
  const old = await snap();
  await btn(k, '重拍').click();
  await replay(old);
  const removed = await snap();
  await btn(k, '删除照片').click();
  await replay(removed);
  await btn(k, '同意拍摄并开启相机').click();
  const latest = await snap();
  await shot(k, 'moments-preview');
  await m.goto(latest);
  await m.getByAltText('我的旅途纪念卡').waitFor();
  assert.equal(await m.getByAltText('我的旅途纪念卡').evaluate(async img => { await img.decode(); return img.naturalWidth; }), 960);
  await shot(m, 'moments-mobile');
  await k.getByLabel('旅途留影').waitFor({ state: 'detached' });
  await btn(m, '删除预览').click();
  await replay(latest);
  const db = await readFile(join(t.dir, 'livex-db.json'), 'utf8');
  assert.ok(!db.includes('sealed') && !db.includes(latest.split('=')[1].split('.')[0]));
  await noCamera();
  assert.deepEqual(errors, []);
  console.log('Moments: denial, consent, countdown, retake, revocation, one-time phone decryption, replay and cleanup. Translate:', live ? 'online local models' : 'offline fallback');
} catch (error) {
  if (screen) await shot(screen, 'failed-experiences');
  throw error;
} finally {
  if (recorder) {
    await screen.close();
    await recorder.saveAs(join(evidence, 'm3-t2.webm'));
  }
  await browser?.close();
  await t.close();
}
