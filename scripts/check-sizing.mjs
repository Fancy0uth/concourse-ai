import { join } from 'node:path';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { browserLab, navigate, click, has, capture, noOverflow } from './m4-browser-kit.mjs';
import { endpointMap, eventually, guest } from './m4-lab-kit.mjs';
import { syntheticCamera, mode, released, fittingBrowserArgs, verifyFittingDevice } from './camera-kit.mjs';
import { addPublishedDimensions, parseMeasurements, readMeasurements } from '../server/workspace/size-tables.mjs';
import charts from '../server/size-charts.json' with { type: 'json' };
import { resolveTasks } from '../server/visits.mjs';

const published = process.argv.includes('--public');
const example =
  'PRODUCT MEASUREMENTS S M L XL 2XL 3XL 4XL 5XL Chest Width 18 20 22 24 26 28 30 32 Body Length at Back 28 29 30 31 32 33 34 35';
assert.deepEqual(parseMeasurements('5000', [example]).M, { widthMm: 508, lengthMm: 736.6 });
for (const bad of [
  example.replace('XL ', 'XX '),
  example.replace('30 32', '30'),
  example.replace('28 29', '28 69'),
])
  assert.throws(() => parseMeasurements('5000', [bad]));
await assert.rejects(readMeasurements('https://example.invalid/'));
await assert.rejects(readMeasurements(['5000']));
await assert.rejects(readMeasurements('constructor'));
for (const [id, labels] of [
  ['JST56', 'XS S M L XL 2XL 3XL 4XL'],
  ['JST70', 'XS S M L XL 2XL 3XL 4XL 5XL 6XL'],
]) {
  const count = labels.split(' ').length;
  const sequence = (n) => Array.from({ length: count }, (_, i) => n + i).join(' ');
  const sleeveName = id === 'JST56' ? 'Sleev e Length f rom Center Back' : 'Sleev e Length';
  const document = [
    'Measure from center of neck.', 'PRODUCT MEASUREMENTS', labels, 'Chest Width', sequence(20),
    'Body Length at Back', sequence(25), sleeveName, sequence(34).replace('36 ', '36 3/8 '), 'Jacket', id,
  ].join(' ');
  const sizes = parseMeasurements(id, [document]);
  assert.equal(Object.keys(sizes).length, count);
  assert.deepEqual(sizes.M, { widthMm: 558.8, lengthMm: 685.8, centerBackSleeveMm: 923.93 });
  for (const error of [
    document.replace(sleeveName, 'Shoulder'),
    document.replace('3/8', '9/8'),
    document.replace('3/8', '1/0'),
    document.replace('center of neck', 'wrist'),
    document.replace(id, 'JST00'),
    document.replace('XS S M', 'XS M S'),
    document.replace('34 35', '34'),
  ]) assert.throws(() => parseMeasurements(id, [error]));
}
// No external request in this section. A changed file with the correct
// media type and length must fail without poisoning the public cache.
const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async () =>
    new Response(new Uint8Array(24925), {
      headers: { 'content-type': 'application/pdf' },
    });
  await assert.rejects(readMeasurements('5000'), /版本或列值/);
} finally {
  globalThis.fetch = originalFetch;
}
if (process.argv.includes('--tables-only')) {
  console.log('Apparel measurements, fractional inches, missing columns and rejected sources passed');
  // Run the same swatch and cuff checks as the page without a microphone,
  // server or browser. Only the in-memory 2D canvases are supplied by Skia.
  const { createCanvas, Path2D } = await import('@napi-rs/canvas');
  const { build } = await import('vite');
  const test = await build({
    configFile: false, publicDir: false, logLevel: 'error',
    build: {
      target: 'es2022', write: false, minify: false,
      lib: { entry: 'src/lib/sizeCharts.ts', formats: ['es'] },
    },
  });
  const client = (Array.isArray(test) ? test[0] : test).output.find(x => x.type === 'chunk' && x.isEntry);
  const { checkedCharts } = await import('data:text/javascript;base64,' + Buffer.from(client.code).toString('base64'));
  const clothing = id => ({
    info: { category: 'Apparel', family: charts[id].jacket ? 'JACKET' : 'TEE' },
    sizes: new Map([['S', 0], ['XL', 0]]),
  });
  let connections = 0;
  try {
    globalThis.fetch = async () => { connections++; throw Error('Unexpected network request'); };
    const style = () => new Map([['JST56-demo', clothing('JST56')]]);
    const junk = Buffer.alloc(charts.JST56.bytes);
    for (const bad of [null, [], {}, [''], ['**'], [junk.toString('base64')], ['A'.repeat(40000)]])
      await assert.rejects(addPublishedDimensions(style(), bad), e => e.status === 400);
    await assert.rejects(checkedCharts([]), /原始 PDF/);
    await assert.rejects(checkedCharts([new File([junk], 'JST56.pdf')]), /不一致/);
    const folder = process.argv.find(arg => arg.startsWith('--local-dir='))?.slice('--local-dir='.length);
    if (folder) {
      const files = [], items = new Map();
      for (const id of Object.keys(charts)) {
        let raw;
        try { raw = await readFile(join(folder, id + '.pdf')); }
        catch (e) { if (e.code === 'ENOENT') continue; throw e; }
        files.push(new File([raw], 'renamed.pdf', { type: 'application/pdf' }));
        items.set(id + '-demo', clothing(id));
      }
      assert(files.length, 'Use the manufacturer style number as filename, for example JST56.pdf');
      const local = await checkedCharts(files.reverse());
      await assert.rejects(checkedCharts([files[0], files[0]]), /一次/);
      await assert.rejects(addPublishedDimensions(items, local.slice(1)), e => e.status === 400);
      const altered = Buffer.from(local[0], 'base64');
      altered[100] ^= 1;
      await assert.rejects(addPublishedDimensions(items, [altered.toString('base64'), ...local.slice(1)]),
        e => e.status === 400);
      const refs = await addPublishedDimensions(items, local);
      for (const ref of refs) {
        assert.equal(ref.input, 'file');
        assert.equal(ref.sha256, charts[ref.id].sha256);
        const entry = items.get(ref.id + '-demo');
        assert.equal(entry.info.baseSize, 'M');
        assert.deepEqual(Object.keys(entry.info.dimensions).sort(), ['M', 'S', 'XL']);
        assert.equal(entry.sizes.has('M'), false);
        assert.equal(!!entry.info.dimensions.M.centerBackSleeveMm, !!charts[ref.id].jacket);
        const sku = ref.id + '-demo';
        const item = { ...entry.info, name: '门店样衣', sku, stockBySize: Object.fromEntries(entry.sizes) };
        const state = { inventory: [item], emptyStore: true, venues: [] };
        const session = { language: 'zh-CN' };
        for (const size of ['S', 'XL']) {
          const answer = resolveTasks(state, session, sku + ' ' + size + ' 码的成衣尺寸是多少？');
          assert.equal(session.selectedSize, size);
          assert(answer.reply.includes('SanMar · ' + ref.id));
          for (const mm of Object.values(item.dimensions[size])) assert(answer.reply.includes(mm + ' 毫米'));
          assert.doesNotMatch(answer.reply, /https?:|¥|库存/);
        }
        const reference = resolveTasks(state, session, sku + ' M 码胸宽');
        assert.match(reference.reply, /暂无该规格/);
        assert.doesNotMatch(reference.reply, /毫米|¥|SanMar/);
      }
      console.log('Verified local originals', refs.map(r => r.id), 'network requests', connections);
    }
    assert.equal(connections, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
  const built = await build({
    configFile: false, publicDir: false, logLevel: 'error',
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      target: 'es2022', write: false, minify: false,
      lib: { entry: 'scripts/fitting-probe.ts', formats: ['es'] },
    },
  });
  const entry = (Array.isArray(built) ? built[0] : built).output.find(x => x.type === 'chunk' && x.isEntry);
  const probe = await import('data:text/javascript;base64,' + Buffer.from(entry.code).toString('base64'));
  const old = globalThis.document;
  const path = globalThis.Path2D;
  try {
    globalThis.Path2D = Path2D;
    globalThis.document = { createElement(tag) {
      assert.equal(tag, 'canvas');
      return createCanvas(1, 1);
    }};
    console.log('Seams and measured sleeves', probe.checkLining(), probe.sleeveGeometry());
  } finally {
    if (path) globalThis.Path2D = path;
    else delete globalThis.Path2D;
    if (old) globalThis.document = old;
    else delete globalThis.document;
  }
  process.exit(0);
}
const source = await readFile(process.env.LIVEX_POSE_FIXTURE);
assert.equal(
  createHash('sha256').update(source).digest('hex'),
  'c8a830ed683c0276d713dd5aeda28f415f10cd6291972084a40d0d8b934ed62b'
);
const sku = published ? 'BC3001-BLUE' : 'LX-CHART-BLUE';
const item = {
  sku,
  name: '短袖上衣 · 尺寸测试',
  family: 'TEE',
  category: 'Apparel',
  tint: '#1952b5',
  aisle: '试衣区',
  price: 183,
  qty: 2,
};
const s = { ...item, size: 'S' },
  m = { ...item, size: 'M' },
  l = { ...item, size: 'L' };
const local = [
  { ...s, widthMm: 454, lengthMm: 680, baseSize: 'M' },
  { ...m, widthMm: 510, lengthMm: 700, baseSize: 'M' },
  { ...l, widthMm: 571, lengthMm: 720, baseSize: 'M' },
];
const other = [
  { sku: 'LX-GLASSES-CHART', name: '测试圆框', category: 'Eyewear', family: 'LOOP', size: 'M', widthMm: 135 },
  { sku: 'LX-GLASSES-CHART', name: '测试圆框', category: 'Eyewear', family: 'LOOP', size: 'L', widthMm: 149 },
  { sku: 'LX-RUNNER-CHART', name: '测试鞋', category: 'Running', size: '39', lengthMm: 251 },
  { sku: 'LX-RUNNER-CHART', name: '测试鞋', category: 'Running', size: '42', lengthMm: 279 },
].map((row) => ({ ...row, price: 123, qty: 1, aisle: '临时测试货架' }));
const selected = published ? [s, m, l, { ...m, sku: '5000', name: '短袖上衣 · 对照' }] : local;
const draft = [...selected, ...other];
const label = published ? '公开' : '门店';
const prefix = published ? 'chart-public' : 'chart';
const proof = {
  source: published ? 'public PDF + temporary store rows' : 'temporary store rows',
  sample: true,
};
await browserLab(
  async ({ page, f, faults }) => {
    const a = f.client(),
      b = f.client();
    await a.request('trial', {});
    await b.request('trial', {});
    const op = await f.member(a, 'auditor');
    const profile = (await a.request('catalog')).profile;
    const payload = (rows, more = {}) => ({
      source: JSON.stringify(rows),
      sample: true,
      revision: profile.revision,
      store: profile.name,
      ...more,
    });
    const importItems = (rows, status = 200, opts = {}) =>
      a.request('catalog/import', payload(rows, opts), status);
    await op.request('catalog/import', payload(draft, { publicSpecs: published }), 403);
    for (const bad of [
      [{ ...s, widthMm: 400 }],
      [local[0], m],
      [{ ...local[0], widthMm: '300 cm' }],
      [{ ...local[0], lengthMm: 23 }],
      [{ ...local[0], baseSize: '4XL' }],
      [{ ...other[0], lengthMm: 247 }],
      [{ ...other[2], widthMm: 205 }],
      [{ ...local[0], category: 'General' }],
      [{ ...local[1], centerBackSleeveMm: 900 }],
      [{ ...local[1], family: 'JACKET', centerBackSleeveMm: 0 }],
      [{ ...local[1], family: 'JACKET', centerBackSleeveMm: 900 }, { ...local[0], family: 'JACKET' }],
    ])
      await importItems(bad, 400);
    await importItems([{ ...m, sku: 'NON-SUPPLIER' }], 400, { publicSpecs: true });
    await importItems([{ ...local[1], sku: 'BC3001' }], 400, { publicSpecs: true });
    await importItems([{ ...s, sku: 'JST56-BLUE' }], 400, { publicSpecs: true });
    const jackets = [s, l].map((row) => ({ ...row, family: 'JACKET', sku: 'JST70-NAVY' }));
    const manual = await importItems(jackets.map((row, i) => ({
      ...row, widthMm: 570 + i * 50, lengthMm: 680 + i * 40, centerBackSleeveMm: 901 + i * 30,
    })));
    assert.equal(manual.summary[0].dimensions.L.centerBackSleeveMm, 931);
    if (published) {
      const outer = await importItems(
        [...jackets, ...jackets.map(row => ({ ...row, sku: 'JST56_BLUE' }))], 200, { publicSpecs: true }
      );
      const sleeve = (sku) => outer.summary.find(row => row.sku === sku).dimensions.M.centerBackSleeveMm;
      assert.equal(sleeve('JST56_BLUE'), 933.45);
      assert.equal(sleeve('JST70-NAVY'), 923.93);
      assert.equal(outer.units, 8);
      await importItems([{ ...jackets[0], size: '7XL' }], 400, { publicSpecs: true });
    }
    const csv =
      'sku,name,category,price,size,qty,aisle,widthMm,lengthMm,baseSize,dimensionSource\nTOP-X,示意,服装,20,M,3,A,520,767,M,门店规格\nTOP-X,示意,服装,20,L,4,A,539,790,M,门店规格';
    const csvReview = await a.request('catalog/import', { ...payload([]), source: csv });
    assert.equal(csvReview.measured, 1);
    assert.equal(csvReview.summary[0].dimensions.L.widthMm, 539);
    const opts = { publicSpecs: published };
    const review = await importItems(draft, 200, opts);
    const chart = review.summary[0];
    assert.equal(review.rows, draft.length);
    assert.equal(review.measured, published ? 4 : 3);
    assert.equal(chart.dimensions.M.widthMm, published ? 508 : 510);
    assert.equal(chart.dimensions.L.lengthMm, published ? 762 : 720);
    assert.equal(chart.baseSize, 'M');
    if (published) {
      assert.equal(review.sources.length, 2);
      const first = await readMeasurements('BC3001');
      assert.equal(first.dimensions.XS.widthMm, 419.1);
      assert.equal(first.dimensions['3XL'].lengthMm, 838.2);
      assert.equal(review.summary.find((x) => x.sku === '5000').dimensions.M.widthMm, 508);
      await importItems([{ ...m, size: 'XXS' }], 400, opts);
      await importItems(draft, 409, { publicSpecs: false, confirm: true, preview: review.preview });
    }
    await importItems([{ ...selected[0], qty: 3 }, ...draft.slice(1)], 409, {
      ...opts,
      confirm: true,
      preview: review.preview,
    });
    const admin = await page('spec-admin');
    const [name, value] = a.headers().cookie.split('=');
    await admin.context().addCookies([{ name, value, url: f.origin, httpOnly: true }]);
    await admin.goto(f.origin);
    await navigate(admin, 'catalog');
    await click(admin, '导入商品');
    await admin.getByLabel('导入内容').fill(JSON.stringify(draft));
    await admin.getByRole('checkbox', { name: /这是样例数据/ }).check();
    if (published) {
      await admin.locator('summary').filter({ hasText: '试穿尺码表' }).click();
      await admin.getByRole('checkbox', { name: /公开 PDF 补充/ }).check();
    }
    await click(admin, '预览导入');
    await has(admin, /款采用商品尺寸表/);
    await admin.locator('summary').filter({ hasText: '核对尺寸' }).first().click();
    await has(admin, published ? /M 码 · 宽 508/ : /M 码 · 宽 510/);
    const hasItem = async (u) => (await u.request('catalog')).inventory.find((x) => x.sku === sku);
    assert(!(await hasItem(a)));
    await noOverflow(admin, 'dimensions preview');
    await capture(admin, prefix + '-review');
    await click(admin, '确认导入');
    await eventually(() => hasItem(a));
    const actual = await hasItem(a);
    assert(!(await hasItem(b)));
    assert.deepEqual(actual.dimensions, chart.dimensions);
    assert.equal(actual.price, 183);
    assert.deepEqual(actual.stockBySize, { S: 2, M: 2, L: 2 });
    const current = (await a.request('catalog')).profile;
    assert.equal((await importItems([s, m, l], 200, { revision: current.revision })).removedCharts, 1);
    if (published) assert.equal(actual.dimensionReference.sha256, review.sources[0].sha256);
    console.log(label + '尺寸预览、授权确认、库存不变、按款导入和隔离验证通过');
    const kiosk = endpointMap(await a.request('studio')).kiosk;
    const k = await page('sizing', 1440, 1080);
    // Quantify the rendered garment, not similarly coloured sky or sea in
    // the camera fixture. Test-only counters, no source pixels persisted.
    await k.addInitScript(() => {
      const draw = CanvasRenderingContext2D.prototype.drawImage;
      const tmp = document.createElement('canvas'),
        buf = tmp.getContext('2d', { willReadFrequently: true });
      window.sizeFrames = [];
      CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
        const result = draw.call(this, source, ...args);
        if (
          !(source instanceof HTMLCanvasElement) ||
          this.canvas.getAttribute('aria-label') !== '上衣随动合成' ||
          !source.getContext('webgl2')
        )
          return result;
        const w = (tmp.width = source.width),
          h = (tmp.height = source.height);
        draw.call(buf, source, 0, 0);
        const layer = buf.getImageData(0, 0, w, h).data,
          screen = this.getImageData(0, 0, w, h).data;
        let area = 0;
        for (let j = 0; j < layer.length; j += 4) {
          if (
            layer[j + 3] > 250 &&
            Math.abs(screen[j] - layer[j]) < 6 &&
            Math.abs(screen[j + 2] - layer[j + 2]) < 6
          )
            area++;
        }
        window.sizeFrames.push(area);
        return result;
      };
    });
    await syntheticCamera(k, source.toString('base64'));
    k.context().on('request', (r) => {
      if (!r.url().startsWith(f.origin + '/') && !/^(data|blob):/.test(r.url()))
        faults.push('off-device request');
    });
    await k.goto(f.origin + '/p/' + kiosk.token);
    await click(k, '门店选购');
    await k.getByLabel('门店商品', { exact: true }).selectOption(sku);
    const summary = k.getByText('按尺码对照尺寸与库存', { exact: true });
    await summary.click();
    const grid = k.getByLabel('商品尺寸与可用库存');
    await grid.waitFor();
    const rows = grid.getByRole('listitem');
    assert.equal(await rows.count(), 3);
    assert.match(await rows.first().innerText(), published ? /平铺胸宽 45\.72 厘米/ : /平铺胸宽 45\.4 厘米/);
    assert.match(await rows.last().innerText(), published ? /平铺胸宽 55\.88 厘米/ : /平铺胸宽 57\.1 厘米/);
    if (published) assert.match(await grid.innerText(), /SanMar · BC3001 公开规格/);
    for (const row of await rows.all()) assert.match(await row.innerText(), /库存 2/);
    await noOverflow(k, 'compare garment sizes and quantities');
    await summary.click();
    await click(k, /^S · 余/);
    await click(k, '试穿上衣');
    await has(k, published ? /平铺胸宽 45\.72 厘米/ : /平铺胸宽 45\.4 厘米/);
    if (published) await has(k, /SanMar · BC3001 公开规格/);
    const preview = k.getByLabel('上衣立体预览');
    await preview.waitFor();
    assert.equal(await k.evaluate(() => window.tracks.length), 0);
    await mode(k, 'pose');
    await click(k, '同意并开启试穿相机');
    const screen = k.locator('canvas[aria-label="上衣随动合成"][data-surface="mesh"]');
    await screen.waitFor({ timeout: 24000 });
    proof.devices = await verifyFittingDevice(k, '上衣随动合成');
    const measure = async () => {
      await k.evaluate(() => {
        window.sizeFrames = [];
      });
      await k.waitForFunction(() => window.sizeFrames.length >= 7, undefined, { timeout: 18000 });
      const frames = await k.evaluate(() => window.sizeFrames.slice(-5));
      return frames.sort((a, b) => a - b)[2];
    };
    const slim = await measure();
    assert(slim > 1600, slim + ' visible pixels');
    await capture(screen, prefix + '-s');
    await click(k, /^L · 余/);
    await has(k, published ? /平铺胸宽 55\.88 厘米/ : /平铺胸宽 57\.1 厘米/);
    const large = await measure();
    assert(large > slim * 1.12, JSON.stringify({ slim, large }));
    await capture(screen, prefix + '-l');
    await click(k, '停止试穿');
    await released(k);
    await noOverflow(k, 'measured-size try on');
    Object.assign(proof, {
      matched: review.measured,
      rows: review.rows,
      charts: review.sources,
      sizeM: actual.dimensions.M,
      sizeL: actual.dimensions.L,
      renderedPixels: [slim, large],
      priceAndStockUnchanged: true,
      previewRequired: true,
      isolated: true,
      release: true,
    });
    if (published) {
      // Exercise the live catalog and published kiosk, not just a table
      // preview. The two temporary shops must never acquire each other's SKUs.
      const ids = ['JST56', 'JST70'];
      const items = ids.flatMap((id, i) => charts[id].sizes.split(' ').map(size => ({
        ...item, sku: id, name: i ? '连帽防风外套' : '轻便运动外套', family: 'JACKET', size,
      })));
      const shop = (await b.request('catalog')).profile;
      const body = {
        source: JSON.stringify(items), sample: true, publicSpecs: true,
        revision: shop.revision, store: shop.name,
      };
      const plan = await b.request('catalog/import', body);
      assert.equal(plan.rows, 18);
      assert.equal(plan.sources.length, 2);
      assert(!(await b.request('catalog')).inventory.some(x => ids.includes(x.sku)));
      await b.request('catalog/import', { ...body, confirm: true, preview: plan.preview });
      const catalog = (await b.request('catalog')).inventory;
      const channel = endpointMap(await b.request('studio')).kiosk;
      const screen = guest(f.origin, channel);
      await screen.request('visit/start', { generation: channel.generation });
      const verified = [];
      for (const id of ids) {
        const match = catalog.find(x => x.sku === id);
        const source = plan.sources.find(r => r.id === id);
        assert(source && source.input !== 'file' && source.sha256 === charts[id].sha256);
        assert.equal(match.dimensionReference.sha256, source.sha256);
        assert.deepEqual(match.dimensions, plan.summary.find(x => x.sku === id).dimensions);
        assert.equal(match.price, item.price);
        for (const size of charts[id].sizes.split(' ')) {
          const value = match.dimensions[size];
          assert.equal(Object.keys(value).length, 3);
          assert.equal(match.stockBySize[size], item.qty);
          const { session } = await screen.request('visit/chat', {
            message: id + ' ' + size + ' 码的成衣尺寸是多少？', language: 'zh-CN',
          });
          const reply = session.messages.at(-1).text;
          assert.equal(session.activeProducts[0]?.sku, id);
          assert.equal(session.selectedSize, size);
          assert(reply.includes('SanMar · ' + id));
          for (const mm of [value.widthMm, value.lengthMm, value.centerBackSleeveMm])
            assert(Number.isFinite(mm) && reply.includes(mm + ' 毫米'), id + ' ' + size);
          assert.doesNotMatch(reply, /https?:|¥|库存/);
          verified.push({ id, size, ...value });
        }
      }
      await screen.request('visit/end', {}, 204);
      assert(!(await a.request('catalog')).inventory.some(x => ids.includes(x.sku)));
      assert(!(await hasItem(b)));
      assert.equal(verified.length, 18);
      proof.outerwear = { verified, sources: plan.sources, isolated: true, sampleStock: true };
      console.log('SanMar public original PDFs to 18 grades, 54 values, 2 isolated shops and visitor answers passed');
    }
    console.log('Measurement table to live 3D view', slim, large);
    if (process.env.LIVEX_EVIDENCE) {
      await mkdir(process.env.LIVEX_EVIDENCE, { recursive: true });
      await writeFile(
        join(process.env.LIVEX_EVIDENCE, prefix + '.json'),
        JSON.stringify(proof, null, 2) + '\n'
      );
    }
  },
  { args: fittingBrowserArgs }
);
