import assert from 'node:assert/strict';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { browserLab, click, has, btn, capture, noOverflow } from './m4-browser-kit.mjs';
import { ledgerPath } from './tryton-lab.mjs';
import { endpointMap, eventually, guest } from './m4-lab-kit.mjs';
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
    const item = { sku: 'LX-JERSEY-BLUE', size: 'L', jersey: '07', qty: 1 };
    const stock = async () =>
      a.request('connectors/erp/lookup', { sku: item.sku, size: item.size, revision: 1 });
    assert.equal((await stock()).qty, 4);
    const s = guest(f.origin, kiosk);
    await s.request('visit/start', { generation: 1 });
    await s.request('visit/cart', { ...item, jersey: '123' }, 422);
    await s.request('visit/cart', { ...item, sku: 'LX-ARC-INK' }, 422);
    await s.request('visit/cart', item);
    await s.request('visit/cart', { ...item, jersey: '0' }, 409);
    const alternate = { ...item, separatePrints: true, jersey: '18' };
    await s.request('visit/cart', { ...alternate, qty: 4 }, 409);
    const two = await s.request('visit/cart', alternate);
    assert.deepEqual(
      two.lines.map((r) => [r.jersey, r.qty, r.available]),
      [
        ['07', 1, 3],
        ['18', 1, 3],
      ]
    );
    await s.request('visit/cart', { ...alternate, qty: 0 });
    await s.request('visit/cart', { ...item, size: 'XL' });
    await s.request('visit/cart', { ...alternate, size: 'XL' }, 409);
    const after = await s.request('visit/cart', { ...item, size: 'XL', qty: 0 });
    assert.equal(after.lines.length, 1);
    assert.equal(after.lines[0].jersey, '07');
    const transfer = await s.request('visit/buy-code', {});
    const p = guest(f.origin, kiosk);
    await p.request('visit/buy', { code: transfer.code });
    const old = (await p.request('visit/quote', {})).quote;
    assert.equal(old.lines[0].jersey, item.jersey);
    await p.request('visit/cart', { ...item, qty: 0 });
    await p.request('visit/cart', { ...item, jersey: '11' });
    await p.request('visit/confirm', { quoteId: old.id, outcome: 'approved', eventId: randomUUID() }, 409);
    console.log('Out-of-scope, malformed, conflicting number and changed quote rejected.');
    const k = await page('clothing', 1440, 1080);
    await syntheticCamera(k, pose.toString('base64'));
    if (process.env.LIVEX_REQUIRE_LAYERS === '1') {
      k.on('response', (r) => {
        if (r.url().endsWith('/assets/layers.tflite'))
          console.log('Layer asset', r.status(), r.headers()['content-length']);
      });
      k.on('requestfailed', (r) => {
        if (r.url().includes('/api/media/assets/'))
          console.log(
            'Layer request failed',
            new URL(r.url()).pathname.split('/').at(-1),
            r.failure()?.errorText
          );
      });
    }
    k.context().on('request', (r) => {
      if (!r.url().startsWith(f.origin + '/') && !/^(data|blob):/.test(r.url()))
        faults.push('Unexpected camera destination');
    });
    await k.goto(f.origin + '/p/' + kiosk.token);
    const select = async () => {
      await click(k, '门店选购');
      await k.getByLabel('门店商品', { exact: true }).selectOption(item.sku);
      await click(k, /^L · 余/);
      await k.getByLabel('球衣印号').fill(item.jersey);
    };
    await select();
    await click(k, '试穿上衣');
    const preview = k.getByLabel('上衣立体预览');
    await preview.waitFor();
    const texture = async () => {
      const ctx = createCanvas(420, 260).getContext('2d');
      ctx.drawImage(await loadImage(await preview.screenshot()), 0, 0, 420, 260);
      return ctx.getImageData(0, 0, 420, 260).data;
    };
    const diff = (a, b) => {
      let n = 0;
      for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) > 54) n++;
      return n;
    };
    await preview.scrollIntoViewIfNeeded();
    const front = await texture();
    await capture(preview, 'jersey-design');
    await k.getByLabel('球衣印号').fill('28');
    await has(k, /号码 28/);
    await k.waitForTimeout(180);
    const delta = diff(front, await texture());
    assert.ok(delta > 90, 'The number did not change in the 3D preview: ' + delta);
    await k.getByLabel('球衣印号').fill('07');
    await click(k, '查看背面');
    await btn(k, '查看正面').waitFor();
    const back = await texture();
    assert.ok(diff(front, back) > 750);
    await capture(preview, 'jersey-back');
    await preview.press('ArrowRight');
    assert.ok(diff(back, await texture()) > 240);
    assert.equal(await k.evaluate(() => window.tracks.length), 0);
    console.log('3D shirt number, front/back and keyboard rotation without camera. Changed pixels:', delta);
    await click(k, '同意并开启试穿相机');
    await has(k, /相机未授权/);
    await mode(k, 'pose');
    await click(k, '同意并开启试穿相机');
    await has(k, '随动试穿中');
    await verifyFittingDevice(k, '上衣随动合成');
    if (process.env.LIVEX_REQUIRE_LAYERS === '1')
      await k
        .locator('canvas[aria-label="上衣随动合成"][data-surface="mesh"][data-occlusion="layers"]')
        .waitFor()
        .catch(async (e) => {
          console.error('Compositor', await k.getByLabel('上衣随动合成').evaluate((c) => ({ ...c.dataset })));
          throw e;
        });
    const center = () =>
      k.evaluate(() => {
        const c = document.querySelector('canvas[aria-label="上衣随动合成"]');
        const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
        let n = 0,
          x = 0;
        for (let i = 0; i < data.length; i += 4)
          if (data[i] < 45 && data[i + 1] > 45 && data[i + 1] < 121 && data[i + 2] > 114) {
            x += (i >> 2) % c.width;
            n++;
          }
        return { n, x: x / n };
      });
    const before = await center();
    assert(before.n > 300);
    await mode(k, 'side');
    await eventually(async () => Math.abs((await center()).x - before.x) > 50);
    await mode(k, 'pose');
    await eventually(async () => Math.abs((await center()).x - before.x) < 15);
    const consent = '同意留影并倒计时 3 秒';
    await btn(k, consent).scrollIntoViewIfNeeded();
    await capture(k, 'jersey-live', { fullPage: true });
    await click(k, consent);
    // Stall the actual preview, leaving the capture track alive.
    const paused = await k.evaluate(() => {
      const feed = Array.from(document.querySelectorAll('video')).find(v =>
        v.srcObject?.getVideoTracks().some(track => window.tracks.includes(track)));
      if (!feed) return false;
      feed.pause();
      return true;
    });
    assert(paused);
    await has(k, '画面已暂停，正在重新定位…');
    const empty = () => k.getByLabel('上衣随动合成').evaluate(c => {
      const {data}=c.getContext('2d').getImageData(0,0,c.width,c.height);
      return !c.dataset.pose && !c.dataset.surface && !c.dataset.occlusion && !data.some(Boolean);
    });
    assert(await empty());
    assert(!(await btn(k, consent).isVisible()));
    await k.evaluate(() => Array.from(document.querySelectorAll('video')).find(v =>
      v.srcObject?.getVideoTracks().some(track => window.tracks.includes(track))).play());
    await has(k, '随动试穿中');
    await click(k, consent);
    // No pause event. The camera still reports a live track but
    // stops producing frames while the visitor is posing.
    await mode(k, 'frozen');
    await has(k, '画面已暂停，正在重新定位…');
    assert(await empty());
    assert(await k.evaluate(() => window.tracks.at(-1).readyState === 'live'));
    assert(!(await btn(k, consent).isVisible()));
    await mode(k, 'pose');
    await has(k, '随动试穿中');
    await click(k, consent);
    await mode(k, 'farPair');
    await has(k, /正对相机|检测到多人/);
    assert(!(await btn(k, consent).isVisible()));
    await mode(k, 'pose');
    await has(k, '随动试穿中');
    await click(k, consent);
    await mode(k, 'pair');
    await has(k, /检测到多人/);
    assert(!(await btn(k, '生成照片领取码').isVisible()));
    await mode(k, 'empty');
    await has(k, /正对相机/);
    await mode(k, 'pose');
    await has(k, '随动试穿中');
    await click(k, consent);
    await click(k, '取消拍摄');
    await btn(k, consent).waitFor();
    await click(k, consent);
    await btn(k, '生成照片领取码').waitFor();
    await released(k);
    await click(k, '生成照片领取码');
    const memory = await scanCode(k, '留影领取二维码', '在新标签页领取照片');
    const phone = await page('photo', 390, 844);
    await phone.goto(memory);
    await phone.getByAltText('我的旅途纪念卡').waitFor();
    await capture(phone, 'jersey-moment');
    await click(phone, '删除预览');
    await has(phone, /当前页面的照片已删除/);
    await phone.goto(memory);
    await has(phone, /照片已领取|失效/);
    console.log(
      'Real body landmark tracking, moving torso, paused video, stalled live track, two-person pause, shutter cancel, explicit encrypted photo, one-time QR and clearing passed.'
    );
    await select();
    await click(k, '加入购物车');
    await has(k, /印号 #07/);
    await k.getByLabel('球衣印号').fill('18');
    await click(k, '加入购物车');
    await has(k, /印号 #18/);
    await has(k, /¥478/);
    await click(k, '生成购买码');
    const url = await scanCode(k, '订单购买二维码', '在新标签页确认订单');
    const mobile = await page('receipt', 390, 844);
    await mobile.goto(url);
    await has(mobile, /印号 #07/);
    await has(mobile, /印号 #18/);
    await click(mobile, '复核价格和库存');
    await click(mobile, '确认沙盒支付');
    await has(mobile, '测试订单已完成');
    await has(mobile, /印号 #07/);
    await has(mobile, /印号 #18/);
    await has(mobile, /¥478/);
    await noOverflow(mobile, 'custom receipt');
    await capture(mobile, 'jersey-receipt');
    const sale = await eventually(async () => {
      const jobs = (await a.request('integrations')).jobs.filter((j) => j.action === 'order');
      if (jobs[0] && !['queued', 'processing'].includes(jobs[0].status)) return jobs[0];
    }, 45);
    assert.equal(sale.status, 'succeeded', sale.issue);
    assert.equal(sale.receipt.movements, 2);
    assert.equal((await stock()).qty, 2);
    const db = new DatabaseSync(ledgerPath(f.home, a.user.org), { readOnly: true });
    try {
      const lines = db.prepare('SELECT description,quantity FROM sale_line WHERE product IS NOT NULL').all();
      assert.deepEqual(lines.map((r) => r.description).sort(), [
        'LX-JERSEY-BLUE@L #07',
        'LX-JERSEY-BLUE@L #18',
      ]);
      assert(lines.every((r) => Number(r.quantity) === 1));
    } finally {
      db.close();
    }
    console.log('Confirmed receipt, independent Tryton sale lines #07, #18 and shared stock 4 to 2 passed.');
  },
  { tryton: true, args: fittingBrowserArgs }
);
