import assert from 'node:assert/strict';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import {
  QRCodeReader,
  RGBLuminanceSource,
  BinaryBitmap,
  HybridBinarizer,
  DecodeHintType,
} from '@zxing/library';
import { lab, guest, endpointMap, eventually } from './m4-lab-kit.mjs';
import { randomUUID } from 'node:crypto';

async function readCode(bytes, format) {
  const scale = 3;
  const cv = createCanvas(600 * scale, 850 * scale);
  const context = cv.getContext('2d');
  context.fillStyle = 'white';
  context.fillRect(0, 0, cv.width, cv.height);
  if (format === 'svg') {
    const svg = bytes
      .toString('utf8')
      .replace('width="600" height="210"', 'width="1800" height="630" viewBox="0 0 600 210"');
    context.drawImage(await loadImage(Buffer.from(svg)), 0, 0);
  } else {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true, isEvalSupported: false });
    const doc = await task.promise;
    const page = await doc.getPage(1);
    await page.render({ canvasContext: context, viewport: page.getViewport({ scale }) }).promise;
    await task.destroy();
  }
  const { data, width, height } = context.getImageData(23 * scale, 18 * scale, 148 * scale, 148 * scale);
  const lum = Uint8ClampedArray.from({ length: width * height }, (_, i) => data[i * 4]);
  const bmp = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(lum, width, height)));
  // Rendered, square, front-on crops have a known orientation and a full quiet zone.
  return new QRCodeReader().decode(bmp, new Map([[DecodeHintType.PURE_BARCODE, true]])).getText();
}
const f = await lab();
try {
  const a = f.client(),
    b = f.client();
  await a.request('trial', {});
  await b.request('trial', {});
  const pair = endpointMap(await a.request('studio')),
    other = endpointMap(await b.request('studio'));
  const make = (name, secret) => guest(f.origin, pair[name], { secret });
  const item = { sku: 'WYZE-CAM-V4', store: 'T2', title: '相机开箱' };
  const { tags } = await a.request('tags', {
    items: [
      { ...item, batch: 'A19' },
      { ...item, batch: 'A20' },
    ],
  });
  await a.request(
    'tags',
    {
      items: [
        { ...item, batch: 'A21' },
        { ...item, batch: 'A20' },
      ],
    },
    409
  );
  const entries = (await a.request('catalog')).tags;
  assert.equal(entries.length, 2);
  const target = entries.find((r) => r.id === tags[0].id);
  for (const format of ['pdf', 'svg']) {
    const input = { ids: [target.id], format };
    const out = await a.request('tags/export', input);
    const url = await readCode(out, format);
    assert.equal(url, target.url);
    assert.equal(new URL(url).pathname, '/p/' + pair.qr.token);
    assert.equal(new URL(url).searchParams.get('product'), target.id);
    await b.request('tags/export', input, 409);
  }
  console.log(
    'Rendered PDF and SVG tags independently decoded from pixels, scoped URLs exact, duplicate batch transaction rolled back'
  );
  const c = make('qr'),
    otherVisitor = make('qr');
  const asset = { assetId: target.id, generation: 1 };
  await c.request('visit/product', { ...asset, generation: 0 }, 409);
  await guest(f.origin, other.qr).request('visit/product', asset, 404);
  await make('kiosk').request('visit/product', asset, 403);
  await make('qr').request('visit/start', {}, 403);
  const state = f.ctx().stores.get(a.user.org);
  const before = Object.keys(state.state.visits).length;
  // Inject a serialization failure before the atomic file replacement.
  state.scans.writeFailure = 1n;
  try {
    await c.request('visit/product', asset, 503);
  } finally {
    delete state.scans.writeFailure;
  }
  assert.equal(Object.keys(state.state.visits).length, before);
  assert.equal(state.scans[target.id], undefined);
  const product = await c.request('visit/product', asset);
  assert.equal(product.product.batch, 'A19');
  assert.match(product.session.messages.at(-1).text, /WYZE-CAM-V4/);
  await c.request('visit/current');
  await otherVisitor.request('visit/product', { assetId: tags[1].id, generation: 1 });
  const step = await c.request('visit/chat', { message: '摄像机无法配网' });
  assert.match(step.session.messages.at(-1).text, /WYZE-CAM-V4/);
  assert.equal((await otherVisitor.request('visit/current')).session.messages.length, 1);
  const warranty = { action: 'warranty', consent: true, serial: 'W-CAMERA-152835' };
  await c.request('service', { ...warranty, consent: false }, 403);
  const registered = await c.request('service', warranty);
  const repeat = await c.request('service', warranty);
  assert.equal(repeat.cases[0].id, registered.cases[0].id);
  assert(!JSON.stringify(registered).includes(warranty.serial));
  await otherVisitor.request('service', warranty, 409);
  assert.deepEqual((await otherVisitor.request('service')).cases, []);
  assert.equal(step.session.guidance.length, 2);
  await c.request('visit/chat', { message: '今天的天气如何' });
  await c.request('service', { action: 'ticket', note: '问题', steps: ['not-a-step'] }, 409);
  await otherVisitor.request(
    'service',
    { action: 'ticket', note: '问题', steps: [step.session.guidance[0].id] },
    409
  );
  const cases = await c.request('service', {
    action: 'ticket',
    note: '仍然无法连接',
    steps: [step.session.guidance[1].id],
  });
  assert.equal(cases.cases.length, 2);
  const held = (await a.request('tickets')).tickets[0];
  assert.equal(held.data.sku, item.sku);
  assert.match(held.data.body, /A19/);
  assert.deepEqual(held.data.steps, ['检查供电线是否接好']);
  assert(!JSON.stringify(held).includes(warranty.serial));
  await a.request('tickets/' + held.id + '/resolve', { reason: '已处理' });
  assert.equal((await c.request('service')).cases.find((r) => r.kind === 'ticket').status, 'resolved');
  assert.equal((await a.request('catalog')).tags.find((i) => i.id === target.id).scans, 1);
  await b.request('tags/' + target.id + '/status', { enabled: false }, 404);
  await a.request('tags/' + target.id + '/status', { enabled: false });
  await c.request('service', null, 410);
  await c.request('visit/chat', { message: '继续排障' }, 410);
  await c.request('visit/current', null, 410);
  await make('qr').request('visit/product', asset, 404);
  await a.request('tags/export', { ids: [target.id], format: 'svg' }, 409);
  console.log(
    'QR first views, refresh, manual scope, session isolation, warranty consent/dedup, support context, ticket resolution and disable passed'
  );
  const kiosk = make('kiosk');
  const display = await kiosk.request('visit/display');
  assert(display.device);
  assert.equal(display.generation, 1);
  await kiosk.request('visit/start', {}, 409);
  await kiosk.request('visit/start', { generation: 0 }, 409);
  const started = await kiosk.request('visit/start', { generation: display.generation });
  assert(started.secret);
  await make('qr', kiosk.key).request('visit/current', null, 410);
  await guest(f.origin, other.kiosk, { secret: kiosk.key }).request('visit/current', null, 410);
  const live = (await kiosk.request('visit/chat', { message: 'B12 登机口怎么走，顺便查 PUMA 42 码' }))
    .session;
  assert.equal(live.activeRouteId, 'b12');
  assert.equal(live.activeProducts.length, 2);
  for (const message of ['你，1二登机口怎么走？', '一十二登机口怎么走', '登机口 12']) {
    const partial = (await kiosk.request('visit/chat', { message })).session;
    assert.equal(partial.confirmTarget, 'b12', message);
    assert.equal(partial.selectedSize, '42', message);
  }
  for (const message of ['一百一十二登机口', 'A 12登机口']) {
    const unknown = (await kiosk.request('visit/chat', { message })).session;
    assert(!unknown.confirmTarget, message);
    assert.equal(unknown.selectedSize, '42', message);
  }
  const clarify = (await kiosk.request('visit/chat', { message: '12登机口怎么走？' })).session;
  assert.match(clarify.messages.at(-1).text, /请确认/);
  assert.doesNotMatch(clarify.messages.at(-1).text, /暂无该规格|PUMA Velocity/);
  assert.equal(clarify.selectedSize, '42');
  assert.equal((await kiosk.request('visit/chat', { message: '是的' })).session.activeRouteId, 'b12');
  const first = await kiosk.request('visit/issue', {});
  const second = await kiosk.request('visit/issue', {});
  assert.equal((await a.request('report')).physical.issued, 1);
  const handoff = make('kiosk');
  await handoff.request('visit/claim', first, 410);
  await guest(f.origin, other.kiosk).request('visit/claim', second, 410);
  await make('qr').request('visit/claim', second, 403);
  const mobile = await handoff.request('visit/claim', second);
  assert.equal(mobile.session.activeRouteId, 'b12');
  await kiosk.request('visit/current', null, 410);
  await make('kiosk').request('visit/claim', second, 410);
  await handoff.request('visit/chat', { message: '咖啡店' });
  const report = await a.request('report');
  assert.equal(report.physical.claimed, 1);
  assert.equal(report.physical.continued, 1);
  assert.equal(report.physical.ratio, 1);
  assert.equal(report.physical.tags, 2);
  assert.equal((await b.request('report')).physical.issued, 0);
  const sku = live.activeProducts[0].sku;
  await handoff.request('visit/cart', { sku, size: '42', qty: 1 });
  const { quote } = await handoff.request('visit/quote', {});
  const pay = { quoteId: quote.id, eventId: randomUUID(), outcome: 'approved' };
  const paid = await handoff.request('visit/confirm', pay);
  const job = await eventually(async () =>
    (await a.request('integrations')).jobs.find((j) => j.action === 'order' && j.status === 'succeeded')
  );
  assert.equal((await handoff.request('visit/confirm', pay)).receipt.id, paid.receipt.id);
  assert.equal((await a.request('report')).rows.find((r) => r.channel === 'kiosk').paid, 1);
  // Simulate a process dying after the PG commit but before deleting the local relay row.
  f.ctx()
    .stores.get(a.user.org)
    .shop.db.prepare('INSERT INTO erp_pending VALUES(?,?)')
    .run(paid.receipt.id, job.revision);
  // Pause the relay, then check out through a different channel. The second
  // order must survive even though no PG task can be created until restart.
  await f.ctx().sales.close();
  const selected = (await otherVisitor.request('visit/shop')).catalog.find((i) => i.sku === item.sku);
  const size = Object.keys(selected.stockBySize).find((s) => selected.stockBySize[s] > 0);
  await otherVisitor.request('visit/cart', { sku: item.sku, size, qty: 1 });
  const qrQuote = (await otherVisitor.request('visit/quote', {})).quote;
  await otherVisitor.request('visit/confirm', {
    quoteId: qrQuote.id,
    eventId: randomUUID(),
    outcome: 'approved',
  });
  assert.equal((await a.request('integrations')).jobs.filter((j) => j.action === 'order').length, 1);
  await f.stop();
  await f.start();
  const local = f.ctx().stores.get(a.user.org).shop.db;
  await eventually(() => !local.prepare('SELECT 1 FROM erp_pending').get());
  await eventually(
    async () =>
      (await a.request('integrations')).jobs.filter((j) => j.action === 'order' && j.status === 'succeeded')
        .length === 2
  );
  assert.equal((await a.request('integrations')).jobs.filter((j) => j.action === 'order').length, 2);
  assert.equal((await a.request('report')).rows.find((r) => r.channel === 'qr').paid, 1);
  assert((await a.request('jobs/' + job.id + '/reconcile', {})).receipt.reconciledAt);
  console.log(
    'Handoff and QR checkout, durable SQLite → PostgreSQL → ERP, restart on both sides of the PG commit, one receipt per order passed'
  );
  assert.equal((await handoff.request('visit/current')).session.activeProducts.length, 2);
  assert.equal((await a.request('report')).physical.claimed, 1);
  const fresh = await a.request('studio');
  const revision = fresh.revision + 1;
  await a.request('draft', { revision: fresh.revision, draft: { ...fresh.draft, tools: ['catalog'] } });
  await a.request('preview', { revision, query: '查询库存' });
  await a.request('publish', { revision, channels: ['kiosk'], generations: { kiosk: 1 }, note: '只读目录' });
  const reopened = make('kiosk');
  await reopened.request('visit/start', { generation: 1 }, 409);
  await reopened.request('visit/start', { generation: 2 });
  const catalogue = (await reopened.request('visit/shop')).catalog;
  assert(catalogue.some((i) => i.category === 'Eyewear' && i.source.includes('样例') && i.updatedAt));
  assert(catalogue.some((i) => i.category === 'Spaces'));
  for (const op of ['cart', 'confirm', 'buy', 'quote', 'buy-code', 'member'])
    await reopened.request('visit/' + op, {}, 403);
  const benefits = await reopened.request('visit/chat', { message: '有会员优惠吗' });
  assert.match(benefits.session.messages.at(-1).text, /未开放/);
  await a.request('draft', { revision, draft: { ...fresh.draft, tools: ['ticket'] } });
  await a.request('preview', { revision: revision + 1, query: '使用指引' });
  await a.request('publish', {
    revision: revision + 1,
    channels: ['kiosk', 'qr'],
    generations: { kiosk: 2, qr: 1 },
    note: '只开放售后',
  });
  const limited = make('kiosk'),
    label = make('qr');
  await limited.request('visit/start', { generation: 3 });
  assert(!(await limited.request('visit/display')).prompts.some((p) => p.text.includes('库存')));
  const pack = await label.request('visit/product', { assetId: tags[1].id, generation: 2 });
  assert.equal(pack.session.activeProducts.length, 0);
  assert.equal((await label.request('visit/chat', { message: '摄像机无法配网' })).session.guidance.length, 2);
  for (const visitor of [limited, label]) {
    await visitor.request('visit/shop', null, 403);
    await visitor.request('visit/visual', null, 403);
    for (const message of ['PUMA 42码库存', '其他门店还有货吗', '摄像机价格', '会员优惠']) {
      const state = (await visitor.request('visit/chat', { message })).session;
      assert.match(state.messages.at(-1).text, /未开放/);
      assert.equal(state.activeProducts.length, 0);
    }
  }
  await a.request('channels/kiosk/offline', { generation: 3 });
  await handoff.request('visit/current', null, 410);
  console.log(
    'Kiosk, cross-tenant handoff denial, exact 1/1 ratio, continuation, real server restart and publication revocation passed'
  );
} finally {
  await f.close();
}
