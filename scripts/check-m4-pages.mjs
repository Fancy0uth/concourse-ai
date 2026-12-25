import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { browserLab, click, has, capture, navigate, btn, noOverflow } from './m4-browser-kit.mjs';
import { endpointMap, guest, eventually } from './m4-lab-kit.mjs';

await browserLab(async ({ f, page }) => {
  const a = f.client(),
    b = f.client();
  await a.request('trial', {});
  await b.request('trial', {});
  const profile = { login: 'queue-check', password: randomUUID(), name: '历史记录验证' };
  await a.request('activate', profile);
  const employee = await f.member(a, 'employee');
  await f.db.tx(a.user.org, a.user.actor, async (q) => {
    // Same timestamps to exercise the tie breakers. All history rows are inert.
    await q.run(`INSERT INTO jobs(kind,action,revision,payload,nonce,status,created_at)
      SELECT 'message','reply',1,'{}','old-'||i,CASE WHEN i=1 THEN 'uncertain' ELSE 'succeeded' END,
      CASE WHEN i=1 THEN now()-interval '6 months' ELSE now() END FROM generate_series(1,105) i`);
    await q.run(`INSERT INTO cases(kind,subject,nonce,status)
      SELECT 'ticket','东区报修 '||i,'svc-'||i,'manual' FROM generate_series(1,106) i`);
    await q.run(
      `INSERT INTO cases(kind,subject,nonce,author,status,data)
      SELECT 'expense','试用报销 '||i,'claim-'||i,$1,CASE WHEN i=1 THEN 'pending' ELSE 'done' END,
        '{"amount":100}' FROM generate_series(1,102) i`,
      [employee.user.actor]
    );
    await q.run(`INSERT INTO threads(channel,agent,version,generation,status,expires_at)
      SELECT 'web','sales',1,1,'closed',now()-interval '1 hour' FROM generate_series(1,152) i`);
    await q.run(`INSERT INTO audit(action,subject) SELECT 'test.scope','日志 '||i FROM generate_series(1,208) i`);
    await q.run(`INSERT INTO charges(kind,payment,amount,currency,binding)
      SELECT 'stripe','pi_fixture'||i,1000,'CNY','fake' FROM generate_series(1,52) i`);
  });
  for (const [path, key, count] of [
    ['integrations', 'jobs', 105],
    ['tickets', 'tickets', 106],
    ['threads', 'rows', 152],
    ['reviews', 'rows', 102],
    ['billing', 'orders', 52],
    ['audit', 'rows'],
  ]) {
    const first = await a.request(path);
    const next = await a.request(path + '?page=2');
    assert.deepEqual(first.page, { number: 1, more: true });
    assert.deepEqual(next.page, { number: 2, more: false });
    const ids = [...first[key], ...next[key]].map((item) => item.id);
    assert.equal(new Set(ids).size, ids.length);
    if (count) assert.equal(ids.length, count);
    assert.equal((await b.request(path + '?page=2'))[key].length, 0);
    await employee.request(path + '?page=2', null, 403);
    await a.request(path + '?page=-1', null, 400);
    await a.request(path + '?page=1&page=2', null, 400);
  }
  const attention = await a.request('integrations?queue=attention');
  assert.equal(attention.jobs.length, 1);
  assert.equal(attention.jobs[0].status, 'uncertain');
  assert.equal((await a.request('reviews?queue=pending')).rows.length, 1);
  await a.request('integrations?queue=unknown', null, 400);
  console.log(
    'Six histories paged with tied timestamps, malformed offsets denied, oldest uncertain receipt still visible, second tenant + employee denied'
  );
  const m = endpointMap(await a.request('studio'));
  const first = guest(f.origin, m.web),
    second = guest(f.origin, m.app);
  const target = await first.start();
  await first.act('handoff');
  const p = await page('pages', 1380, 850);
  await p.goto(f.origin);
  await p.fill('input[name=login]', profile.login);
  await p.fill('input[name=password]', profile.password);
  await click(p, '登录');
  await has(p, '8 / 8 已发布');
  await navigate(p, 'inbox');
  await p.getByLabel('筛选会话').selectOption('waiting');
  await p.locator('.lx-session-list button').first().click();
  await click(p, '接管会话');
  await p.getByLabel('人工回复').fill('只发给第一位访客');
  await second.start();
  await second.act('handoff');
  const other = await second.request('current');
  await p
    .locator('.lx-session-list button')
    .filter({ hasText: other.id.slice(0, 8).toUpperCase() })
    .waitFor();
  assert.equal(await p.getByLabel('人工回复').inputValue(), '只发给第一位访客');
  await click(p, '发送回复');
  await eventually(async () => (await first.request('current')).messages.at(-1).body === '只发给第一位访客');
  assert(!(await second.request('current')).messages.some((m) => m.body === '只发给第一位访客'));
  assert.deepEqual(
    (await a.request('threads?queue=mine')).rows.map((t) => t.id),
    [target.id]
  );
  assert.deepEqual(
    (await a.request('threads?queue=waiting')).rows.map((t) => t.id),
    [other.id]
  );
  await navigate(p, 'integrations');
  await click(p, /任务与回执/);
  await click(p, '下一页');
  await has(p, '第 2 页');
  await p.getByLabel('投递队列').selectOption('attention');
  await btn(p, '查看任务').waitFor();
  assert.equal(await btn(p, '查看任务').count(), 1);
  await capture(p, 'follow-up');
  await p.setViewportSize({ width: 375, height: 812 });
  await noOverflow(p, 'queue');
  console.log(
    'Browser: incoming waitlist changed during a human draft, reply stayed with original visitor. Cross-page attention filter passed'
  );
});
