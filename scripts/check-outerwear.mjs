import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ledgerPath } from './tryton-lab.mjs';
import { browserLab, btn, click, has, capture, navigate, noOverflow } from './m4-browser-kit.mjs';
import { endpointMap, eventually, guest } from './m4-lab-kit.mjs';
import { syntheticCamera, mode, released, fittingBrowserArgs, verifyFittingDevice } from './camera-kit.mjs';
import { scanCode } from './scan-qr.mjs';
import { productMatches } from '../server/products.mjs';
import { resolveTasks } from '../server/visits.mjs';

const pose = await readFile(process.env.LIVEX_POSE_FIXTURE);
assert.equal(
  createHash('sha256').update(pose).digest('hex'),
  'c8a830ed683c0276d713dd5aeda28f415f10cd6291972084a40d0d8b934ed62b'
);
const report = { time: new Date().toISOString(), input: 'Local pose fixture in Chrome', shapes: [] };
const sku = 'LX-PUFFER-CITRUS';
await browserLab(
  async ({ page, f, faults }) => {
    const a = f.client();
    await a.request('trial', {});
    const { web, kiosk } = endpointMap(await a.request('studio'));
    const stock = async () => (await a.request('catalog')).inventory.find((i) => i.sku === sku).stockBySize.L;
    const before = await stock();
    const erpStock = async () =>
      (await a.request('connectors/erp/lookup', { sku, size: 'L', revision: 1 })).qty;
    assert.equal(await erpStock(), before);
    const digital = guest(f.origin, web);
    await digital.start();
    const last = (o) => o.messages.at(-1);
    const choices = last(await digital.ask('Show me your winter collection')).cards;
    assert.equal(choices.length, 4);
    assert.equal(new Set(choices.map((c) => c.sku.split('-')[1])).size, 4);
    const direct = last(await digital.ask('我想试穿莓红飞行夹克L码')).cards;
    assert.deepEqual(
      direct.map((i) => [i.sku, i.preferred]),
      [['LX-BOMBER-BERRY', 'L']]
    );
    const jersey = last(await digital.ask('还有哪些球衣')).cards;
    assert.equal(jersey.length, 2);
    assert(jersey.every((i) => i.sku.startsWith('LX-JERSEY-')));
    const empty = [
      { sku: 'TEST', category: 'Apparel', family: 'JERSEY', name: '试用球衣', stockBySize: { M: 2 } },
    ];
    assert.deepEqual(productMatches(empty, '夹克'), []);
    const session = { activeProducts: empty };
    assert.match(resolveTasks({ inventory: empty, venues: [] }, session, '夹克M码').reply, /没有匹配的外套/);
    assert.equal(session.activeProducts.length, 0);
    const k = await page('winter', 1366, 768);
    await syntheticCamera(k, pose.toString('base64'));
    k.context().on('request', (r) => {
      if (!r.url().startsWith(f.origin + '/') && !/^(blob|data):/.test(r.url()))
        faults.push('Unexpected camera destination');
    });
    await k.addInitScript(() => {
      // Test only the generated layer, never store or transmit camera frames.
      const draw = CanvasRenderingContext2D.prototype.drawImage;
      const mask = document.createElement('canvas'),
        tmp = mask.getContext('2d', { willReadFrequently: true });
      CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
        const out = draw.call(this, source, ...args);
        if (
          this.canvas.getAttribute('aria-label') !== '外套随动合成' ||
          !(source instanceof HTMLCanvasElement) ||
          !source.getContext('webgl2')
        )
          return out;
        const w = (mask.width = source.width),
          h = (mask.height = source.height);
        draw.call(tmp, source, 0, 0);
        const rgba = tmp.getImageData(0, 0, w, h).data;
        const frame = this.getImageData(0, 0, w, h).data;
        let sum = 0,
          count = 0,
          left = w,
          right = 0;
        for (let i = 0; i < rgba.length; i += 4) {
          if (rgba[i + 3] < 250 || rgba[i] - rgba[i + 2] < 65 || Math.abs(rgba[i] - frame[i]) > 3) continue;
          const x = (i >> 2) % w;
          count++;
          sum += x;
          left = Math.min(left, x);
          right = Math.max(right, x);
        }
        window.coatStats = { x: Math.round(sum / count), count, width: right - left };
        return out;
      };
    });
    await k.goto(f.origin + '/p/' + kiosk.token);
    const ask = k.getByPlaceholder(/输入目的地/);
    await ask.fill('给我看看冬装系列，试穿 M 码');
    await ask.press('Enter');
    const preview = k.getByLabel('外套立体预览');
    await preview.waitFor();
    const box = await preview.boundingBox();
    assert(box && box.y >= 0 && box.height >= 200 && box.y + box.height <= 768, JSON.stringify(box));
    report.initialPreview = box;
    await noOverflow(k, 'short desktop');
    await capture(k, 'coat-short');
    await k.setViewportSize({ width: 1440, height: 1080 });
    const style = k.getByLabel('试穿款式');
    const colors = k.getByRole('group', { name: '外套配色' });
    const cuts = k.getByRole('group', { name: '外套版型' });
    assert.equal(await cuts.getByRole('button').count(), 4);
    assert.equal(await k.getByLabel('球衣印号').count(), 0);
    const hash = async () =>
      createHash('sha256')
        .update(await preview.screenshot())
        .digest('hex');
    for (const [label, code, file] of [
      ['工装夹克', 'FIELD', 'coat-field'],
      ['飞行夹克', 'BOMBER', 'coat-bomber'],
      ['机车夹克', 'RIDER', 'coat-rider'],
      ['绗缝棉服', 'PUFFER', 'coat-puffer'],
    ]) {
      await click(cuts, label);
      await has(k, new RegExp(label + ' · M'));
      assert.equal(await colors.getByRole('button').count(), 3);
      assert((await style.inputValue()).startsWith('LX-' + code));
      const front = await hash();
      await capture(preview, file);
      await click(k, '查看背面');
      const rear = await hash();
      assert.notEqual(front, rear);
      await click(k, '查看正面');
      report.shapes.push({ code, front, rear });
    }
    assert.equal(new Set(report.shapes.map((s) => s.front)).size, 4);
    assert.equal(await k.evaluate(() => window.tracks.length), 0);
    await click(k, /^XS · 缺货/);
    assert(await btn(k, '带此款去选购').isDisabled());
    await click(k, '选色 柑橘橙');
    assert.equal(await style.inputValue(), sku);
    await click(k, /^L · 余/);
    await has(k, /绗缝棉服 · L/);
    await capture(preview, 'coat-orange');
    await preview.scrollIntoViewIfNeeded();
    await capture(k, 'coat-select');
    await noOverflow(k, 'coat preview');
    const consent = '同意并开启试穿相机';
    await click(k, consent);
    await has(k, /相机未授权/);
    await released(k);
    await k.setViewportSize({ width: 1366, height: 768 });
    await mode(k, 'pose');
    await click(k, consent);
    await has(k, '随动试穿中');
    await verifyFittingDevice(k, '外套随动合成');
    if (process.env.LIVEX_REQUIRE_LAYERS === '1')
      await k.locator('canvas[aria-label="外套随动合成"][data-surface="mesh"][data-occlusion="layers"]').waitFor();
    const frame = await k.getByLabel('外套随动合成').boundingBox();
    assert(frame && frame.y >= 0 && frame.y + frame.height <= 768, JSON.stringify(frame));
    const measure = () => k.evaluate(() => window.coatStats);
    report.pose = await measure();
    assert(report.pose.count > 1200 && report.pose.width > 195, JSON.stringify(report.pose));
    await mode(k, 'side');
    await eventually(async () => (await measure()).x < report.pose.x - 58);
    report.shifted = await measure();
    await mode(k, 'pair');
    await has(k, /检测到多人/);
    // Keep both people in view long enough to catch intermittent optical tracking.
    const stayedPaused = await k.getByLabel('外套随动合成').evaluate(async (canvas) => {
      const region = canvas.closest('section');
      const until = performance.now() + 1650;
      let checks = 0;
      while (performance.now() < until) {
        if (region.textContent.includes('随动试穿中') || region.textContent.includes('同意留影并倒计时'))
          return false;
        if (canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[3])
          return false;
        checks++;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return checks > 1;
    });
    assert(stayedPaused, 'Preview or capture resumed while two people remained in frame');
    report.multiPaused = stayedPaused;
    assert(!(await btn(k, '同意留影并倒计时 3 秒').isVisible()));
    await mode(k, 'empty');
    await has(k, /手腕和腰部完整入镜/);
    await mode(k, 'pose');
    await has(k, '随动试穿中');
    await click(k, '带此款去选购');
    await released(k);
    const selected = k.getByLabel('门店商品', { exact: true });
    await selected.waitFor();
    assert.equal(await selected.inputValue(), sku);
    assert.equal(await btn(k, /^L · 余/).getAttribute('aria-pressed'), 'true');
    await click(k, '加入购物车');
    await click(k, '生成购买码');
    const purchase = await scanCode(k, '订单购买二维码', '在新标签页确认订单');
    const phone = await page('winter-phone', 390, 844);
    await phone.goto(purchase);
    await click(phone, '复核价格和库存');
    await click(phone, '确认沙盒支付');
    await has(phone, '测试订单已完成');
    const receipt = phone.getByLabel('订单回执');
    assert.match(await receipt.innerText(), /云岭绗缝棉服.*柑橘橙.*L × 1/);
    await capture(receipt, 'coat-order');
    await noOverflow(phone, 'coat receipt');
    const compact = await page('coat-compact', 360, 800);
    await compact.goto(f.origin + '/p/' + kiosk.token);
    await click(compact, '虚拟试戴');
    await click(compact, '外套');
    await compact.getByLabel('外套立体预览').waitFor();
    await click(compact, '机车夹克');
    await click(compact, '选色 深青');
    await click(compact, /^XL · 余/);
    await noOverflow(compact, 'compact winter');
    const phoneCanvas = compact.getByLabel('外套立体预览');
    await phoneCanvas.scrollIntoViewIfNeeded();
    const face = await phoneCanvas.boundingBox();
    const zoom = await btn(compact, '缩小').boundingBox();
    const back = await btn(compact, '查看背面').boundingBox();
    assert(face.y >= zoom.y + zoom.height && face.y >= back.y + back.height);
    assert(zoom.x > back.x + back.width);
    report.compactPreview = face;
    await capture(compact, 'coat-compact');
    assert.equal(await compact.getByLabel('试穿款式').inputValue(), 'LX-RIDER-PETROL');
    await click(compact, '带此款去选购');
    assert.equal(await compact.getByLabel('门店商品', { exact: true }).inputValue(), 'LX-RIDER-PETROL');
    assert.equal(await btn(compact, /^XL · 余/).getAttribute('aria-pressed'), 'true');
    await noOverflow(compact, 'compact store winter');
    await compact.close();
    const after = await stock();
    assert.equal(after, before - 1);
    const sale = await eventually(async () => {
      const { jobs } = await a.request('integrations');
      const orders = jobs.filter((job) => job.action === 'order');
      assert(orders.length <= 1);
      const job = orders[0];
      if (job && !['queued', 'processing'].includes(job.status)) return job;
    }, 45);
    assert.equal(sale.status, 'succeeded', sale.issue);
    const { externalState, currency, amount, movements } = sale.receipt;
    assert.equal(externalState, 'confirmed');
    assert.equal(currency, 'CNY');
    assert.equal(amount, 59900);
    assert.equal(movements, 1);
    assert.equal(await erpStock(), after);
    const ledger = new DatabaseSync(ledgerPath(f.home, a.user.org), { readOnly: true });
    try {
      const lines = ledger
        .prepare('SELECT description, quantity FROM sale_line WHERE product IS NOT NULL')
        .all();
      assert.equal(lines.length, 1);
      assert.equal(lines[0].description, sku + '@L');
      assert.equal(Number(lines[0].quantity), 1);
    } finally {
      ledger.close();
    }
    report.order = {
      sku,
      size: 'L',
      before,
      after,
      sandbox: true,
      system: 'Tryton 7.8',
      externalState,
      currency,
      amount,
      movements,
    };
    console.log(
      'Winter collection, colour, stock, consent and moving sleeves',
      report.pose,
      report.shifted,
      report.order
    );
    // No silent change on an existing or empty team. Verify the opt-in
    // import both before and after explicit confirmation on another store.
    const b = f.client();
    await b.request('trial', {});
    await b.request('organizations', { name: '试穿演练店' });
    const admin = await page('coat-admin');
    const [name, value] = b.headers().cookie.split('=');
    await admin.context().addCookies([{ name, value, url: f.origin, httpOnly: true }]);
    await admin.goto(f.origin);
    await navigate(admin, 'catalog');
    await click(admin, '导入商品');
    await click(admin, '填入冬装试穿样例');
    assert(await admin.getByRole('checkbox', { name: /这是样例数据/ }).isChecked());
    await click(admin, '预览导入');
    await has(admin, /新增 12 款.*60 个规格/);
    assert.equal((await b.request('catalog')).inventory.length, 0);
    await click(admin, '确认导入');
    await eventually(async () => (await b.request('catalog')).inventory.length === 12);
    const imported = (await b.request('catalog')).inventory;
    assert(imported.every((i) => /样例/.test(i.source)));
    assert.equal(imported.find((i) => i.sku === sku).stockBySize.L, before);
    assert.equal(await stock(), after);
    report.imported = {
      products: imported.length,
      sizes: imported.reduce((n, i) => n + Object.keys(i.stockBySize).length, 0),
    };
    if (process.env.LIVEX_EVIDENCE)
      await writeFile(join(process.env.LIVEX_EVIDENCE, 'outerwear.json'), JSON.stringify(report, null, 2));
    console.log('Import preview, source label, approval, stock isolation passed');
  },
  { tryton: true, args: fittingBrowserArgs }
);
