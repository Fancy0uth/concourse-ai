import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lab, guest, endpointMap } from './m4-lab-kit.mjs';

const f = await lab();
try {
  const a = f.client();
  await a.request('trial', {});
  const demo = a.user.org;
  assert((await a.request('catalog')).inventory.length > 8);
  await a.request('organizations', { name: '北岸实验店' });
  const org = a.user.org;
  assert(!a.user.trial);
  assert.notEqual(org, demo);
  assert.deepEqual((await a.request('catalog')).inventory, []);
  assert(!(await a.request('studio')).deployments.some((d) => d.version));
  assert(!(await a.request('integrations')).connectors.some((c) => c.revision));
  await f.stop();
  await f.start();
  const catalog = await a.request('catalog');
  assert.equal(catalog.inventory.length, 0);
  assert.equal(catalog.profile.name, '北岸实验店');
  const { revision } = catalog.profile;
  const staff = await f.member(a, 'employee');
  const other = f.client();
  await other.request('trial', {});
  await staff.request('catalog/import', {}, 403);
  await staff.request('resources', null, 403);
  const r = await a.request('resources');
  assert.deepEqual(r.rooms, []);
  assert.deepEqual(r.appointments, []);
  assert(r.limits.every((m) => m.days === 0));
  const schedule = {
    rooms: ['青湾'],
    appointments: ['预约体验'],
    times: ['11:30'],
    days: [1, 2, 3, 4, 5, 6, 0],
    revision: 0,
  };
  await a.request('resources', { ...schedule, times: ['25:30'] }, 400);
  await a.request('resources', schedule);
  await a.request('resources', schedule, 409);
  const balance = { previous: 0, actor: staff.user.actor, days: 7, reason: '本年度测试额度' };
  await a.request('resources/leave', { ...balance, actor: other.user.actor }, 404);
  await a.request('resources/leave', balance);
  await a.request('resources/leave', balance, 409);
  const source =
    'sku,name,category,price,qty,size,aisle,highlight,barcode\r\nCOAT-SKY,海岸夹克,服装,239.90,3,M,一楼东,"可收纳,防风",6901234567892\r\nCOAT-SKY,海岸夹克,服装,239.90,0,L,一楼东,"可收纳,防风",6901234567892';
  const req = { source, store: '北岸集合店', revision, sample: false };
  const send = (data = {}, code = 200) => a.request('catalog/import', { ...req, ...data }, code);
  const verified = await send();
  assert.equal(verified.added, 1);
  assert.equal(verified.units, 3);
  assert.equal((await a.request('catalog')).inventory.length, 0);
  for (const wrong of [
    source.replace('0,L', '0,M'),
    source.replace('3,M', '-1,M'),
    source.replace('239.90,0', '249.90,0'),
    source.replace('COAT-SKY', '__proto__'),
    source.slice(0, -11) + '"',
  ])
    await send({ source: wrong }, 400);
  const confirmed = { confirm: true, preview: verified.preview };
  await send({ ...confirmed, source: source.replace('3,M', '4,M') }, 409);
  assert((await send(confirmed)).applied);
  assert((await send(confirmed)).replay);
  const item = (await a.request('catalog')).inventory[0];
  assert.equal(item.source, '门店文件导入');
  assert.equal(item.price, 239.9);
  assert.equal(item.highlight, '可收纳,防风');
  assert(!(await other.request('catalog')).inventory.some((i) => i.sku === item.sku));
  const profile = (await a.request('catalog')).profile;
  const refresh = await send({ revision: profile.revision });
  const data = JSON.stringify([
    { sku: 'JKT-FOX', name: '远山夹克', category: 'Apparel', price: 349, qty: 2, size: 'L', aisle: '二楼' },
  ]);
  const imported = await send({ source: data, revision: profile.revision });
  await send({ source: data, revision: profile.revision, confirm: true, preview: imported.preview });
  await send({ revision: profile.revision, confirm: true, preview: refresh.preview }, 409);
  await a.request('preview', { revision: 1, query: '海岸夹克' });
  const channels = ['kiosk', 'web', 'employee'];
  await a.request('publish', {
    revision: 1,
    channels,
    generations: Object.fromEntries(channels.map((k) => [k, 0])),
    note: '首发',
  });
  const employee = await staff.request('employee');
  assert.equal(employee.days, 7);
  assert.equal(employee.rooms.length, 7);
  assert(employee.rooms.every((x) => x.includes('青湾') && x.endsWith('11:30')));
  const routes = endpointMap(await a.request('studio'));
  const web = guest(f.origin, routes.web);
  await web.start();
  const ask = async (text) => (await web.ask(text)).messages.at(-1);
  assert.equal((await ask('比较夹克')).cards.length, 2);
  assert.match((await ask('海岸夹克 尺码 L')).body, /无货/);
  assert.match((await ask('海岸夹克 尺码 XL')).body, /规格/);
  const match = await ask('海岸夹克 尺码 M');
  assert.equal(match.cards[0].sku, item.sku);
  assert(match.cards[0].updated);
  await web.act('line', { sku: item.sku, size: 'M', qty: 1 });
  const { quote } = (await web.act('quote')).cart;
  assert.equal(quote.store, req.store);
  const before = guest(f.origin, routes.kiosk);
  await before.request('visit/start', { generation: routes.kiosk.generation });
  await before.request('visit/cart', { sku: item.sku, size: 'M', qty: 1 });
  const oldCode = await before.request('visit/buy-code', {});
  async function rename(store) {
    const change = { source: data, store, revision: (await a.request('catalog')).profile.revision };
    const { preview } = await send(change);
    await send({ ...change, preview, confirm: true });
  }
  await rename('分店自提点');
  await guest(f.origin, routes.kiosk).request('visit/buy', { code: oldCode.code }, 410);
  await web.act('confirm', { quoteId: quote.id, confirm: true }, 409);
  assert.equal((await a.request('billing')).orders.length, 0);
  await rename(req.store);
  await guest(f.origin, routes.kiosk).request('visit/buy', { code: oldCode.code }, 410);
  await web.act('confirm', { quoteId: quote.id, confirm: true }, 409);
  const refreshed = (await web.act('quote')).cart.quote;
  const accepted = await web.act('confirm', { quoteId: refreshed.id, confirm: true });
  assert.match(accepted.messages.at(-1).body, /北岸集合店/);
  assert.doesNotMatch(accepted.messages.at(-1).body, /T2/);
  const paid = accepted.cart.receipt;
  assert.equal(paid.store, req.store);
  assert.equal(paid.amount, 23990);
  await a.request('connectors/erp/bind', { binding: 'lab-erp', revision: 0 });
  assert.equal((await a.request('billing')).orders[0].available, 0);
  await a.request(
    'refunds',
    {
      currency: 'CNY',
      orderId: paid.id,
      amount: 500,
      nonce: randomUUID(),
      reason: '拒绝未同步订单',
      confirm: true,
    },
    409
  );
  const screen = guest(f.origin, routes.kiosk);
  await screen.request('visit/start', { generation: routes.kiosk.generation });
  const task = (await screen.request('visit/chat', { message: '海岸夹克 尺码 M 还有库存吗' })).session;
  assert.equal(task.activeProducts.length, 1);
  assert.equal(task.activeProducts[0].stockBySize.M, 2);
  await f.stop();
  await f.start();
  const result = await a.request('catalog');
  assert.equal(result.inventory.length, 2);
  assert.equal(result.inventory.find((i) => i.sku === item.sku).stockBySize.M, 2);
  assert.equal((await staff.request('employee')).days, 7);
  await a.request('switch', { org: demo });
  assert((await a.request('catalog')).inventory.length > 8);
  console.log(
    'Empty organization survives restart, CAS CSV/JSON import, member quotas, staff slots, actual catalog search/checkout, no later ERP refund, exact 2 products after restart.'
  );
} finally {
  await f.close();
}
