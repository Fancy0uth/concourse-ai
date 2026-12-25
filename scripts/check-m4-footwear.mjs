import assert from 'node:assert/strict';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { browserLab, click, has, btn, capture, noOverflow } from './m4-browser-kit.mjs';
import { endpointMap, eventually } from './m4-lab-kit.mjs';
import { syntheticCamera, mode, released, fittingBrowserArgs, verifyFittingDevice } from './camera-kit.mjs';
import { scanCode } from './scan-qr.mjs';

if (!process.env.LIVEX_POSE_FIXTURE)
  throw Error(
    'Set LIVEX_POSE_FIXTURE to a local copy of https://storage.googleapis.com/mediapipe-assets/pose.jpg'
  );
const pose = await readFile(process.env.LIVEX_POSE_FIXTURE);
assert.equal(
  createHash('sha256').update(pose).digest('hex'),
  'c8a830ed683c0276d713dd5aeda28f415f10cd6291972084a40d0d8b934ed62b'
);

await browserLab(
  async ({ page, f, faults }) => {
    const a = f.client();
    await a.request('trial', {});
    const { kiosk } = endpointMap(await a.request('studio'));
    const k = await page('footwear', 1440, 1080);
    await syntheticCamera(k, pose.toString('base64'));
    await k.addInitScript(() => {
      // Read the synthetic shoe layer at the time it is composited. Only
      // aggregate counts and centroids are retained, never pose coordinates.
      const draw = CanvasRenderingContext2D.prototype.drawImage;
      const mask = document.createElement('canvas'),
        scratch = mask.getContext('2d', { willReadFrequently: true });
      CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
        const out = draw.call(this, source, ...args);
        if (
          !(source instanceof HTMLCanvasElement) ||
          this.canvas.getAttribute('aria-label') !== '跑鞋随动合成' ||
          !source.getContext('webgl2')
        )
          return out;
        const w = (mask.width = source.width),
          h = (mask.height = source.height);
        draw.call(scratch, source, 0, 0);
        const rgb = scratch.getImageData(0, 0, w, h).data;
        const composite = this.getImageData(0, 0, w, h).data;
        const columns = new Uint32Array(w);
        for (let j = 0; j < rgb.length; j += 4)
          if (
            rgb[j + 3] > 250 &&
            rgb[j] > 125 &&
            rgb[j] - rgb[j + 2] > 65 &&
            Math.abs(rgb[j] - composite[j]) < 4 &&
            Math.abs(rgb[j + 2] - composite[j + 2]) < 4
          )
            columns[(j >> 2) % w]++;
        const left = columns.findIndex((n) => n > 0),
          right = columns.findLastIndex((n) => n > 0);
        const split = (left + right) / 2;
        const feet = [
          { n: 0, sum: 0 },
          { n: 0, sum: 0 },
        ];
        columns.forEach((n, x) => {
          const part = feet[x < split ? 0 : 1];
          part.n += n;
          part.sum += x * n;
        });
        window.shoeStats = feet.map((f) => ({ count: f.n, x: Math.round(f.sum / (f.n || 1)) }));
        return out;
      };
    });
    k.context().on('request', (r) => {
      if (!r.url().startsWith(f.origin + '/') && !/^(data|blob):/.test(r.url()))
        faults.push('Unexpected camera destination');
    });
    await k.goto(f.origin + '/p/' + kiosk.token);
    await click(k, '虚拟试戴');
    await click(k, '跑鞋');
    const preview = k.getByLabel('跑鞋立体预览');
    const style = k.getByLabel('试穿款式');
    const race = 'PUMA-DNE3-42';
    const everyday = 'PUMA-VN3-42';
    async function sample() {
      const ctx = createCanvas(420, 260).getContext('2d');
      ctx.drawImage(await loadImage(await preview.screenshot()), 0, 0, 420, 260);
      const pixels = ctx.getImageData(0, 0, 420, 260).data;
      let red = 0,
        blue = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] - pixels[i + 2] > 60) red++;
        if (pixels[i + 2] - pixels[i] > 60) blue++;
      }
      return { red, blue };
    }
    await preview.waitFor();
    await style.selectOption(everyday);
    await has(k, /日常型/);
    const calm = await sample();
    assert(calm.blue > 2100, JSON.stringify(calm));
    await capture(preview, 'shoe-everyday');
    await click(k, /^44 · 缺货/);
    assert(await btn(k, '带此款去选购').isDisabled());
    await style.selectOption(race);
    await has(k, /竞速型/);
    await click(k, /^42 · 余/);
    const fast = await sample();
    assert(fast.red > 2100, JSON.stringify(fast));
    await capture(preview, 'shoe-race');
    await preview.press('ArrowRight');
    assert.notEqual((await sample()).red, fast.red);
    assert.equal(await k.evaluate(() => window.tracks.length), 0);
    console.log('Distinct 3D shoes, rotation and out-of-stock variant', calm, fast);
    const consent = '同意并开启试穿相机';
    await click(k, consent);
    await has(k, /相机未授权/);
    await mode(k, 'pose');
    await click(k, consent);
    await has(k, '随动试穿中');
    await verifyFittingDevice(k, '跑鞋随动合成', true);
    if (process.env.LIVEX_REQUIRE_LAYERS === '1')
      await k.locator('canvas[aria-label="跑鞋随动合成"][data-surface="mesh"]').waitFor();
    const frame = () => k.evaluate(() => window.shoeStats);
    const before = await frame();
    console.log('Visible shoe pixels', before);
    assert(before.every((p) => p.count > 25));
    await mode(k, 'side');
    await eventually(async () =>
      (await frame()).every((p, i) => p.count > 25 && p.x < before[i].x - 55)
    ).catch(async (err) => {
      console.log('Latest overlay', await frame());
      throw err;
    });
    const shifted = await frame();
    console.log('Moved shoes', shifted);
    await mode(k, 'pair');
    await has(k, /检测到多人/);
    assert(!(await btn(k, '同意留影并倒计时 3 秒').isVisible()));
    await mode(k, 'empty');
    await has(k, /脚跟和脚尖完整入镜/);
    await mode(k, 'pose');
    await has(k, '随动试穿中');
    await click(k, '带此款去选购');
    await released(k);
    const sku = k.getByLabel('门店商品', { exact: true });
    await sku.waitFor();
    assert.equal(await sku.inputValue(), race);
    assert.equal(await btn(k, /^42 · 余/).getAttribute('aria-pressed'), 'true');
    await click(k, '加入购物车');
    await click(k, '生成购买码');
    const claim = await scanCode(k, '订单购买二维码', '在新标签页确认订单');
    const phone = await page('foot-mobile', 375, 850);
    await phone.goto(claim);
    await click(phone, '复核价格和库存');
    await click(phone, '确认沙盒支付');
    await has(phone, '测试订单已完成');
    const receipt = phone.getByLabel('订单回执');
    assert.match(await receipt.innerText(), /Deviate.*42 × 1/);
    await noOverflow(phone, 'footwear purchase');
    await k.goto(f.origin + '/p/' + kiosk.token);
    await click(k, '虚拟试戴');
    await click(k, '上衣');
    await k.getByLabel('球衣印号').fill('06');
    await click(k, '带此款去选购');
    assert.equal(await k.getByLabel('球衣印号').inputValue(), '06');
    console.log(
      'Two feet, moving pose, denied access, multi-person suppression, isolated order, camera release, apparel number handoff passed.'
    );
  },
  { args: fittingBrowserArgs }
);
