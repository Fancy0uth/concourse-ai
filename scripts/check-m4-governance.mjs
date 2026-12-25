import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { lab, guest, endpointMap, eventually } from './m4-lab-kit.mjs';

const f = await lab({ issues: true });
const date = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const confirm = { confirm: true, currency: 'CNY', reason: '服务计划有变' };
const approve = { decision: 'approve', reason: '核对完成' };
const reject = { decision: 'reject', reason: '请补充材料' };
const review = (id) => 'reviews/' + id;
try {
  const a = f.client(),
    b = f.client();
  await a.request('trial', {});
  await b.request('trial', {});
  const ops = await f.member(a, 'ops'),
    staff = await f.member(a, 'employee'),
    lead = await f.member(a, 'admin');
  const operator = await f.member(a, 'agent'),
    auditor = await f.member(a, 'auditor');
  const m = endpointMap(await a.request('studio'));
  const web = guest(f.origin, m.web);
  await web.start();
  const publicQuestion = await web.ask('员工报销');
  assert(!JSON.stringify(publicQuestion).includes('报销需上传'));
  assert.match((await staff.request('employee/ask', { question: '员工报销' })).answer, /报销需上传/);
  assert((await staff.request('employee/ask', { question: '所有人的年假' })).blocked);
  await staff.request('employee/ask', { question: '年假', actor: ops.user.actor }, 403);
  await auditor.request('employee', null, 403);
  await staff.request('reviews', null, 403);
  await ops.request('reviews', null, 403);
  await operator.request('billing', null, 403);
  const hr = await staff.request('employee');
  assert.equal(hr.days, 10);
  const leave = {
    kind: 'leave',
    days: 3,
    start: date(2),
    note: '休假：请拨打 13855550000',
    nonce: randomUUID(),
  };
  const { id } = await staff.request('employee/apply', leave);
  assert.equal((await staff.request('employee/apply', leave)).id, id);
  await staff.request('employee/apply', { ...leave, days: 4 }, 409);
  await b.request(review(id), approve, 404);
  await a.request(review(id), approve);
  await a.request(review(id), approve, 409);
  assert.equal((await staff.request('employee')).days, 7);
  assert.equal((await operator.request('employee')).days, 10);
  const overlap = await staff.request('employee/apply', { ...leave, nonce: randomUUID() });
  await a.request(review(overlap.id), approve, 409);
  assert.equal((await staff.request('employee')).days, 7);
  assert.equal((await a.request(review(overlap.id), reject)).status, 'draft');
  const exp = await staff.request('employee/apply', {
    kind: 'expense',
    amount: 3900,
    currency: 'CNY',
    note: '出差',
    reference: 'EXP-A',
    nonce: randomUUID(),
  });
  assert.equal((await a.request(review(exp.id), reject)).status, 'draft');
  const privateCases = (await staff.request('employee')).recent;
  assert.equal(privateCases.filter((r) => r.status === 'draft').length, 2);
  const revised = {
    kind: 'expense',
    draft: exp.id,
    amount: 4200,
    currency: 'CNY',
    note: '出差，补充行程',
    reference: 'EXP-A',
    nonce: randomUUID(),
  };
  await ops.request('employee/apply', revised, 409);
  await staff.request('employee/apply', { ...revised, draft: overlap.id }, 409);
  const newExpense = await staff.request('employee/apply', revised);
  assert.equal((await staff.request('employee/apply', revised)).id, newExpense.id);
  await staff.request('employee/apply', { ...revised, nonce: randomUUID() }, 409);
  assert.equal((await staff.request('employee')).recent.find((r) => r.id === exp.id).status, 'superseded');
  await a.request(review(newExpense.id), approve);
  assert(!JSON.stringify(privateCases).includes('13855550000'));
  assert.equal((await ops.request('employee')).recent.length, 0);
  const room = { slot: hr.rooms[0], kind: 'room', note: '周例会', nonce: randomUUID() };
  await staff.request('employee/apply', room);
  await ops.request('employee/apply', { ...room, nonce: randomUUID() }, 409);
  assert(!(await ops.request('employee')).rooms.includes(room.slot));
  const it = await staff.request('employee/apply', {
    kind: 'it',
    note: '内部资料绝不外发：海棠 517',
    nonce: randomUUID(),
  });
  const ticket = await eventually(async () =>
    (await staff.request('employee')).recent.find((r) => r.id === it.id && r.status === 'done')
  );
  const issue = await (
    await f.desk().request(f.desk().repo(a.user.org) + '/issues/' + ticket.result.receipt.id)
  ).json();
  assert(!issue.body.includes('海棠'));
  assert(!(await operator.request('tickets')).tickets.some((r) => r.id === it.id));
  assert(!JSON.stringify(await auditor.request('audit')).includes('海棠'));
  console.log(
    'Employee: identity-bound quota, scoped handbook, rejected draft, room conflict, overlap rollback, private IT reference, RBAC passed'
  );

  const mine = await staff.request('subscription/enroll', { confirm: true });
  assert.equal(mine.subscription.revision, 1);
  const rate = { ...confirm, action: 'discount', discount: 30, revision: 1, nonce: randomUUID() };
  await staff.request('subscription', { ...rate, confirm: false }, 400);
  await staff.request('subscription', { ...rate, currency: 'USD' }, 400);
  const repeats = await Promise.all([
    staff.request('subscription', rate),
    staff.request('subscription', rate),
    staff.request('subscription', rate),
  ]);
  assert.equal(new Set(repeats.map((r) => r.id)).size, 1);
  await staff.request('subscription', { ...rate, revision: 2, nonce: randomUUID() }, 409);
  const metrics = (await auditor.request('report')).amounts;
  assert.equal(metrics.discountCost, 2970);
  assert.equal(metrics.retained, 6930);
  assert.equal(metrics.mrr, 6930);
  assert.equal(metrics.actual, null);
  assert.equal(metrics.actions, 1);
  for (const [i, action] of ['pause', 'resume', 'downgrade', 'cancel'].entries()) {
    await staff.request('subscription', { ...confirm, action, revision: i + 2, nonce: randomUUID() });
  }
  assert.equal((await a.request('report')).amounts.retained, 0);
  const from = await a.request('subscription/enroll', { confirm: true });
  const elevated = { ...rate, discount: 55, revision: from.subscription.revision, nonce: randomUUID() };
  const pending = await a.request('subscription', elevated);
  assert.equal(pending.status, 'pending');
  await a.request(review(pending.id), approve, 403);
  assert.equal((await a.request('subscription')).subscription.discount, 0);
  assert.equal((await lead.request(review(pending.id), approve)).status, 'done');
  assert.equal((await a.request('subscription')).subscription.discount, 55);
  await ops.request('subscription/enroll', { confirm: true });
  const request = await ops.request('subscription', { ...elevated, nonce: randomUUID() });
  await ops.request('subscription', { ...confirm, action: 'cancel', revision: 1, nonce: randomUUID() });
  await a.request(review(request.id), approve, 409);
  assert.equal((await ops.request('subscription')).subscription.status, 'canceled');
  console.log(
    'Retention: verified actor, 3 concurrent identical actions counted once, pause/resume/downgrade, second approver, cancel pending offer passed'
  );

  const item = (await web.ask('比较太阳镜')).messages.at(-1).cards.find((c) => c.type === 'product');
  await web.act('line', { sku: item.sku, size: item.preferred, qty: 2 });
  const { quote } = (await web.act('quote')).cart;
  const order = (await web.act('confirm', { confirm: true, quoteId: quote.id })).cart.receipt;
  const refund = { ...confirm, amount: 20000, orderId: order.id, nonce: randomUUID() };
  await eventually(async () =>
    (await a.request('billing')).orders.find((o) => o.id === order.id && o.verified)
  );
  const proof = await f.db.tx(a.user.org, null, (q) =>
    q.one("SELECT id,receipt,revision FROM jobs WHERE kind='erp' AND nonce=$1", ['order:' + order.id])
  );
  for (const [revision, receipt, status] of [
    [proof.revision + 1, proof.receipt, 'succeeded'],
    [proof.revision, { ...proof.receipt, amount: 1 }, 'succeeded'],
    [proof.revision, { ...proof.receipt, orderId: 'LX-0000000000000000' }, 'succeeded'],
    [proof.revision, proof.receipt, 'uncertain'],
  ]) {
    await f.db.tx(a.user.org, null, (q) =>
      q.run('UPDATE jobs SET revision=$2,receipt=$3,status=$4 WHERE id=$1', [
        proof.id,
        revision,
        receipt,
        status,
      ])
    );
    assert.equal((await a.request('billing')).orders.find((o) => o.id === order.id).available, 0);
    await a.request('refunds', { ...refund, nonce: randomUUID() }, 409);
  }
  await f.db.tx(a.user.org, null, (q) =>
    q.run("UPDATE jobs SET revision=$2,receipt=$3,status='succeeded' WHERE id=$1", [
      proof.id,
      proof.revision,
      proof.receipt,
    ])
  );
  await staff.request('refunds', refund, 403);
  await b.request('refunds', refund, 404);
  await ops.request('refunds', { ...refund, currency: 'USD' }, 400);
  await ops.request('refunds', { ...refund, amount: order.amount + 1 }, 409);
  const pair = await Promise.all([ops.request('refunds', refund), ops.request('refunds', refund)]);
  assert.equal(pair[0].id, pair[1].id);
  await ops.request('refunds', { ...refund, amount: 400 }, 409);
  const low = await eventually(async () =>
    (await ops.request('billing')).recent.find((r) => r.id === pair[0].id && r.status === 'done')
  );
  assert.match(low.result.receipt.id, /^ERP-/);
  const high = await ops.request('refunds', { ...refund, nonce: randomUUID(), amount: 21000 });
  assert.equal(high.status, 'pending');
  assert.equal(
    (await ops.request('billing')).orders.find((r) => r.id === order.id).available,
    order.amount - 41000
  );
  assert.equal((await a.request('integrations')).jobs.filter((r) => r.action === 'refund').length, 1);
  await a.request(review(high.id), reject);
  const premium = await a.request('refunds', {
    ...refund,
    nonce: randomUUID(),
    amount: order.amount - 20000,
  });
  await a.request(review(premium.id), approve, 403);
  await ops.request(review(premium.id), approve, 403);
  await ops.request('refunds', { ...refund, nonce: randomUUID(), amount: 1 }, 409);
  await lead.request(review(premium.id), approve);
  await lead.request(review(premium.id), approve, 409);
  await eventually(async () => (await a.request('report')).amounts.refunds === order.amount);
  assert.equal((await a.request('integrations')).jobs.filter((j) => j.action === 'refund').length, 2);
  const aggregated = (await auditor.request('report')).amounts;
  assert.equal(aggregated.actual, null);
  assert(aggregated.balanced);
  assert.equal((await b.request('report')).amounts.actions, 0);
  console.log(
    'Refund: 200 CNY boundary, duplicated event, currency mismatch, cross-tenant ownership, reservation ceiling, no self-approval and 2 remote receipts passed'
  );
} finally {
  await f.close();
}
