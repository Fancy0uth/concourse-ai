import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { browserLab, navigate, has, click, btn, capture, noOverflow } from './m4-browser-kit.mjs';

await browserLab(async ({ page, f }) => {
  const a = f.client(),
    other = f.client();
  await a.request('trial', {});
  await other.request('trial', {});
  const staff = await f.member(a, 'employee');
  const manage = (op, rev, extra = {}) => ({
    currency: 'CNY',
    action: op,
    confirm: true,
    nonce: randomUUID(),
    revision: rev,
    ...extra,
  });
  await staff.request('subscription/enroll', { confirm: true });
  const intent = manage('pause', 1, { motive: 'frequency', reminder: true, reason: '联系 test@example.com' });
  await staff.request('subscription', { ...intent, motive: 'private' }, 400);
  await staff.request('subscription', { ...intent, action: 'cancel' }, 400);
  const [first, second] = await Promise.all([
    staff.request('subscription', intent),
    staff.request('subscription', intent),
  ]);
  assert.equal(first.id, second.id);
  assert.equal((await staff.request('subscription')).reminder.ready, false);
  await staff.request('subscription', { ...intent, motive: 'price' }, 409);
  for (const u of [a, other]) await u.request('subscription/reminder', { id: first.id }, 404);
  await f.db.tx(a.user.org, null, async (q) => {
    const row = await q.one('SELECT data FROM cases WHERE id=$1', [first.id]);
    assert(!row.data.reason.includes('test@example.com'));
    await q.run(
      `UPDATE cases SET result=jsonb_set(result,'{checkIn,due}',to_jsonb(now()-interval '1 day')) WHERE id=$1`,
      [first.id]
    );
  });
  const status = await staff.request('subscription');
  assert(status.reminder.ready);
  assert.equal(status.subscription.status, 'paused');
  assert.equal(status.subscription.monthly, 0);
  await staff.request('subscription', manage('resume', 2));
  assert(!(await staff.request('subscription')).reminder);
  assert.equal((await staff.request('subscription/reminder', { id: first.id })).state, 'closed');
  const elevated = await staff.request(
    'subscription',
    manage('discount', 3, { discount: 80, motive: 'price' })
  );
  assert.equal(elevated.status, 'pending');
  const canceled = await staff.request('subscription', manage('cancel', 3));
  assert.equal(canceled.result.monthly, 0);
  assert(!(await a.request('report')).retention.some((r) => r.discount));
  assert.deepEqual((await other.request('report')).retention, []);
  console.log(
    'Scoped consent, due date, no implicit charge, resumed reminder closed, replay, direct cancellation and pending discount excluded.'
  );
  const p = await page('retention-ui', 390, 844);
  const [name, value] = a.headers().cookie.split('=');
  await p.context().addCookies([{ name, value, url: f.origin, httpOnly: true }]);
  await p.goto(f.origin);
  await btn(p, '打开导航').waitFor();
  await navigate(p, 'subscription');
  await click(p, '启用个人试用订阅');
  await click(p, '取消订阅');
  await p.locator('dialog select').selectOption('price');
  await btn(p, '查看减免 20% 方案').waitFor();
  await noOverflow(p, 'subscription options');
  await capture(p, 'retention-offer');
  await p.locator('dialog select').selectOption('frequency');
  await click(p, '查看暂停方案');
  assert(!(await p.locator('dialog input[name=reminder]').isChecked()));
  await p.locator('dialog input[name=reminder]').check();
  await click(p, '确认暂停续订');
  await click(p, '关闭提醒');
  await btn(p, '关闭提醒').waitFor({ state: 'detached' });
  assert(!(await a.request('subscription')).reminder);
  await click(p, '恢复续订');
  await click(p, '确认恢复续订');
  await btn(p, '暂停续订').waitFor();
  await click(p, '取消订阅');
  await p.locator('dialog select').selectOption('price');
  await click(p, '确认取消订阅');
  await has(p, /订阅已取消/);
  const report = await a.request('report');
  assert.equal(report.retention.find((r) => r.motive === 'price').cancel, 1);
  assert.equal(report.retention.find((r) => r.motive === 'frequency').pause, 2);
  assert.equal(report.amounts.actions, 6);
  assert.equal(report.amounts.mrr, 0);
  assert(!JSON.stringify(report.retention).includes('test@example.com'));
  await p.setViewportSize({ width: 1440, height: 950 });
  await navigate(p, 'operations');
  await has(p, '订阅变更原因');
  await p.getByText('订阅变更原因').scrollIntoViewIfNeeded();
  await capture(p, 'retention-report');
  console.log(
    'Authenticated cancellation without forced explanation, optional offer, independent reminder, withdrawal and tenant-only confirmed analytics passed.'
  );
});
