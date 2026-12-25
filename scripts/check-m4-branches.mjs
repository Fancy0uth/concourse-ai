import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { browserLab, click, capture, navigate, has, noOverflow } from './m4-browser-kit.mjs';
import { guest, endpointMap } from './m4-lab-kit.mjs';
import { namespace, sign, unix } from '../server/workspace/signing.mjs';
await browserLab(async ({ f, page }) => {
  const a = f.client(),
    b = f.client();
  await a.request('trial', {});
  await b.request('trial', {});
  const member = await f.member(a, 'agent');
  const { profile, inventory } = await a.request('catalog');
  const sku = 'PUMA-VN3-42',
    name = '云岸广场店';
  const source = 'sku,size,qty,aisle\n' + sku + ',44,9,北翼 A2\n' + sku + ',42,0,北翼 B3';
  const input = {
    name,
    code: 'NORTH',
    ttl: 60,
    observed: new Date().toISOString(),
    location: '北街 3 号',
    sample: true,
    allowFeed: true,
    base: profile.revision,
    source,
    revision: 0,
  };
  const path = 'catalog/branches';
  await member.request(path, input, 403);
  const submit = (obj, code = 200) => a.request(path, obj, code);
  const test = (over, status = 400) => submit({ ...input, ...over }, status);
  await test({ source: source + '\n' + sku + ',42,1,北翼 C' });
  await test({ source: source.replace(',44,', ',60,') });
  await test({ source: source.replace(',44,9', ',44,-5') });
  await test({ observed: new Date(Date.now() + 300000).toISOString() });
  const prepare = async (obj) => ({ ...obj, preview: (await submit(obj)).preview, confirm: true });
  const pending = await prepare(input);
  await submit({ ...pending, source: source.replace(',9,', ',6,') }, 409);
  await b.request(path, pending, 409);
  const original = inventory.find((i) => i.sku === sku);
  const result = await a.request('catalog/stock', {
    sku,
    size: '41',
    qty: 2,
    price: 89900,
    version: original.version,
    reason: '重新盘点',
  });
  const changed = result.inventory.find((i) => i.sku === sku);
  assert.equal(changed.stockTimes['42'], original.stockTimes['42']);
  assert(changed.stockTimes['41'] > original.stockTimes['41']);
  await submit(pending, 409);
  const ops = await page('branches-admin', 1280, 980);
  const [key, value] = a.headers().cookie.split('=');
  await ops.context().addCookies([{ name: key, value, url: f.origin, httpOnly: true }]);
  await ops.goto(f.origin);
  await navigate(ops, 'catalog');
  await click(ops, '分店查货');
  await click(ops, '新增分店');
  for (const [field, v] of [
    ['分店代码', 'NORTH'],
    ['分店名称', name],
    ['公开地址', input.location],
    ['全量分店快照', source],
  ]) {
    await ops.getByLabel(field, { exact: true }).fill(v);
  }
  await ops.getByLabel(/样例门店/).check();
  await ops.getByLabel(/允许当前已授权/).check();
  await click(ops, '预览分店库存');
  await has(ops, /发布 2 个规格，共 9 件/);
  await capture(ops, 'branch-preview');
  await click(ops, '确认发布分店');
  await has(ops, /云岸广场店 · NORTH/);
  const { profile: fresh } = await a.request('catalog');
  const stale = await prepare({
    ...input,
    code: 'EAST',
    name: '东街演示店',
    base: fresh.revision,
    observed: new Date(Date.now() - 7200000).toISOString(),
  });
  const committed = await submit(stale);
  assert.equal(committed.revision, 1);
  assert((await submit(stale)).replay);
  const ep = endpointMap(await a.request('studio'));
  const screen = guest(f.origin, ep.kiosk);
  const ask = (d, size, code = 200) => d.request('visit/branches', { sku, size }, code);
  await ask(screen, '44', 410);
  await screen.request('visit/start', { generation: ep.kiosk.generation });
  const get = async (size) => (await ask(screen, size)).stores;
  const find = (rows, code = 'NORTH') => rows.find((r) => r.code === code);
  const check = await get('44');
  assert.equal(find(check).qty, 9);
  assert.equal(find(check, 'EAST').status, 'stale');
  assert(!('qty' in find(check, 'EAST')));
  assert.equal(find(await get('42')).status, 'empty');
  assert.equal(find(await get('40')).status, 'unknown');
  await ask(screen, '49', 404);
  assert((await screen.request('visit/shop')).hasBranches);
  const q = sku + ' 44码 其他门店';
  assert.match(
    (await screen.request('visit/chat', { message: q })).session.messages.at(-1).text,
    /云岸广场店 · 余 9 件/
  );
  const web = guest(f.origin, ep.web);
  await web.start();
  assert.match((await web.ask(sku + ' 其他门店')).messages.at(-1).body, /可查规格/);
  assert.match((await web.ask(q)).messages.at(-1).body, /云岸广场店 · 余 9 件/);
  const other = guest(f.origin, endpointMap(await b.request('studio')).kiosk);
  await other.request('visit/start', { generation: 1 });
  assert.deepEqual((await ask(other, '44')).stores, []);
  const phone = guest(f.origin, ep.kiosk);
  await phone.request('visit/claim', await screen.request('visit/issue', {}));
  assert.equal(find((await ask(phone, '44')).stores).qty, 9);
  await ask(screen, '44', 410);
  await phone.request('visit/cart', { sku, size: '44', qty: 1 }, 409);

  const org = a.user.org,
    secret = namespace(f.partner().master, org);
  const feed = async (body, expected = 200, credential = secret) => {
    const time = unix(),
      bytes = JSON.stringify(body);
    const res = await fetch(f.origin + '/hooks/branches/' + org, {
      method: 'POST',
      body: bytes,
      headers: {
        'Content-Type': 'application/json',
        'X-LX-Time': time,
        'X-LX-Signature': sign(credential, 'branches/' + org, time, bytes),
      },
    });
    const result = await res.json();
    assert.equal(res.status, expected, JSON.stringify(result));
    return result;
  };
  const batch = {
    code: 'NORTH',
    event: randomUUID(),
    binding: 1,
    mode: 'sandbox',
    observed: new Date().toISOString(),
    revision: 1,
    source: source.replace(',9,', ',6,'),
  };
  await feed(batch, 401, namespace(f.partner().master, b.user.org));
  await feed({ ...batch, mode: 'production' }, 409);
  assert.equal((await feed(batch)).revision, 2);
  assert((await feed(batch)).replay);
  await feed({ ...batch, source }, 409);
  await feed({ ...batch, revision: 2, event: randomUUID(), observed: input.observed }, 409);
  const k = await page('branch-screen', 1440, 1140);
  await k.goto(f.origin + '/p/' + ep.kiosk.token);
  await click(k, '门店选购');
  await k.getByLabel('门店商品').selectOption(sku);
  await click(k, '44 · 缺货');
  await click(k, '查询其他门店');
  await has(k, name);
  await has(k, '库存已过期');
  await has(k, '余 6 件');
  await k.getByText(name, { exact: true }).scrollIntoViewIfNeeded();
  await capture(k, 'branch-screen');
  await noOverflow(k, 'branch-screen');
  await k.close();
  await ops.setViewportSize({ width: 390, height: 844 });
  await has(ops, /云岸广场店 · NORTH · v2/);
  await noOverflow(ops, 'branch-admin');
  await capture(ops, 'branch-mobile');
  await ops.close();
  await f.stop();
  await f.start();
  const rows = (await a.request('catalog')).branches;
  assert.equal(rows.length, 2);
  assert.equal(find(rows).revision, 2);
  assert((await feed(batch)).replay);
  await a.request(path + '/disable', { code: 'NORTH', revision: 1 }, 409);
  await a.request(path + '/disable', { code: 'NORTH', revision: 2 });
  await feed({ ...batch, event: randomUUID(), revision: 3 }, 403);
  const again = guest(f.origin, ep.kiosk);
  await again.request('visit/start', { generation: 1 });
  assert(!find((await ask(again, '44')).stores));
  console.log(
    'Branches: role, revision, per-size timestamp, UI CSV, TTL, missing/empty, isolation, kiosk handoff, web, home-only checkout, signed feed, replay, restart, disable passed.'
  );
});
