import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
import { lab, guest, endpointMap, eventually } from './m4-lab-kit.mjs';
import { ledgerPath } from './tryton-lab.mjs';

const f = await lab({ tryton: true });
const a = f.client(),
  b = f.client();
const stock = { sku: 'LX-ARC-INK', size: 'M', revision: 1 };
const lookup = (actor, item = stock) => actor.request('connectors/erp/lookup', item);
const terminal = async (action, count = 1) =>
  eventually(async () => {
    const list = (await a.request('integrations')).jobs.filter((j) => j.action === action);
    if (list.length !== count || list.some((j) => ['queued', 'processing'].includes(j.status))) return;
    for (const record of list) assert.equal(record.status, 'succeeded', record.issue);
    return list;
  }, 40);

function inspect(actor) {
  const db = new DatabaseSync(ledgerPath(f.home, actor.user.org), { readOnly: true });
  try {
    const records = db
      .prepare(
        `SELECT number,reference,state,comment,cast(total_amount_cache as text) AS total
      FROM sale_sale ORDER BY id`
      )
      .all();
    const movements = db
      .prepare(`SELECT quantity,origin,state FROM stock_move WHERE origin LIKE 'sale.line,%' ORDER BY id`)
      .all();
    return { records, movements };
  } finally {
    db.close();
  }
}

try {
  await a.request('trial', {});
  await b.request('trial', {});
  const lead = await f.member(a, 'admin'),
    staff = await f.member(a, 'employee');
  await staff.request('connectors/erp/lookup', stock, 403);
  const start = performance.now();
  const [verified, unrelated] = await Promise.all([
    a.request('connectors/erp/verify', { revision: 1 }),
    lookup(b),
  ]);
  assert.match(verified.detail, /Tryton 7.8/);
  assert.equal(unrelated.qty, 5);
  const t = performance.now();
  const initial = await lookup(a);
  const lookupTime = Math.round(performance.now() - t);
  assert.deepEqual(initial, { ...unrelated });
  const item = (await a.request('catalog')).inventory.find((i) => i.sku === stock.sku);
  const change = { ...initial, ...stock, version: item.version, confirm: true };
  await a.request('connectors/erp/import', change);
  await a.request('connectors/erp/import', change, 409);
  await a.request('connectors/erp/lookup', { ...stock, sku: 'UNKNOWN' }, 502);
  assert.equal((await a.request('catalog')).inventory.find((i) => i.sku === stock.sku).stockBySize.M, 5);
  assert.equal((await b.request('catalog')).inventory.find((i) => i.sku === stock.sku).stockBySize.M, 6);
  console.log(
    'Tryton 7.8: scoped company + CNY + stock, confirmed import, stale revision, unknown SKU and staff denial passed. Cold lookup ms',
    lookupTime
  );

  const web = guest(f.origin, endpointMap(await a.request('studio')).web);
  await web.start();
  await web.ask('比较墨黑太阳镜');
  await web.act('line', { sku: stock.sku, size: 'M', qty: 1 });
  await web.act('line', { sku: 'LX-LOOP-INK', size: 'S', qty: 1 });
  await web.act('member', { consent: true });
  const quote = (await web.act('quote', { coupon: true })).cart.quote;
  assert.equal(quote.amount, 56800);
  const nonce = randomUUID();
  const pay = () => web.act('confirm', { quoteId: quote.id, confirm: true }, 200, nonce);
  const paid = await Promise.all([pay(), pay()]);
  const ref = paid[0].cart.receipt.id;
  assert.equal(ref, paid[1].cart.receipt.id);
  const [sale] = await terminal('order');
  assert.equal(sale.receipt.externalState, 'confirmed');
  assert.equal(sale.receipt.amount, 56800);
  assert.equal(sale.receipt.movements, 2);
  const read = 'jobs/' + sale.id + '/reconcile';
  await b.request(read, {}, 404);
  const record = await f.db.tx(a.user.org, null, (q) => q.one('SELECT * FROM jobs WHERE id=$1', [sale.id]));
  const again = { op: 'post', id: sale.id, action: 'order', payload: record.payload };
  assert.equal((await f.erp().run(a.user.org, again)).id, sale.receipt.id);
  await assert.rejects(
    f.erp().run(a.user.org, { ...again, payload: { ...record.payload, amount: 777 } }),
    /不一致/
  );
  await assert.rejects(f.erp().run(a.user.org, { ...again, id: randomUUID() }), /已有销售单/);
  await assert.rejects(f.erp().run(b.user.org, { ...again, op: 'read' }), /未查到/);
  // Simulate a crash after remote commit but before receipt persistence.
  await f.db.tx(a.user.org, null, (q) =>
    q.run("UPDATE jobs SET status='uncertain',receipt=null WHERE id=$1", [sale.id])
  );
  await a.request('jobs/' + sale.id + '/retry', {}, 409);
  assert.equal((await a.request('billing')).orders.find((o) => o.id === ref).available, 0);
  const restored = await a.request(read, {});
  assert.equal(restored.receipt.id, sale.receipt.id);
  assert(restored.receipt.reconciledAt);
  assert.equal((await lookup(a)).qty, 4);
  assert.equal((await lookup(b)).qty, 5);
  assert.equal(inspect(a).records.length, 1);
  assert.equal(inspect(b).records.length, 0);
  console.log(
    'Tryton 7.8: 2 lines, CNY 598 - 30 = 568 confirmed, 2 real stock moves, same-job replay and receipt recovery with zero duplicate sales passed'
  );

  const refund = {
    orderId: ref,
    amount: 20000,
    confirm: true,
    reason: '试用订单冲减',
    currency: 'CNY',
    nonce: randomUUID(),
  };
  const first = await Promise.all([a.request('refunds', refund), a.request('refunds', refund)]);
  assert.equal(first[0].id, first[1].id);
  await terminal('refund');
  const second = await a.request('refunds', { ...refund, amount: 36800, nonce: randomUUID() });
  assert.equal(second.status, 'pending');
  const approve = { decision: 'approve', reason: '已复核试用单据' };
  await a.request('reviews/' + second.id, approve, 403);
  await lead.request('reviews/' + second.id, approve);
  const credits = await terminal('refund', 2);
  for (const row of credits) {
    const { receipt } = await a.request('jobs/' + row.id + '/reconcile', {});
    assert.equal(receipt.movements, 0);
    assert.equal(receipt.orderId, ref);
    assert(receipt.reconciledAt);
  }
  await a.request('refunds', { ...refund, amount: 1, nonce: randomUUID() }, 409);
  await assert.rejects(
    f.erp().run(a.user.org, {
      op: 'post',
      action: 'refund',
      id: randomUUID(),
      payload: { orderId: ref, amount: 1, currency: 'CNY' },
    }),
    /余额不足/
  );
  const { records, movements } = inspect(a);
  assert.deepEqual(
    records.map((r) => r.total),
    ['568.00', '-200.00', '-368.00']
  );
  assert.equal(new Set(records.map((r) => r.comment)).size, 3);
  assert(records.every((r) => r.state === 'confirmed' && r.reference === ref));
  assert.equal(movements.length, 2);
  assert(movements.every((m) => m.state === 'done' && m.quantity === 1));
  assert.equal((await lookup(a)).qty, 4);
  console.log(
    'Tryton ledger',
    JSON.stringify({
      system: 'Tryton 7.8',
      sales: records.map((r) => ({ number: r.number, total: r.total, state: r.state })),
      stockMoves: movements.length,
      tenantA: 4,
      tenantB: 5,
      lookupMs: lookupTime,
      elapsedMs: Math.round(performance.now() - start),
    })
  );
} finally {
  await f.close();
}
