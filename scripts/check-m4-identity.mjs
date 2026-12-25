import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fixture } from './m4-test-kit.mjs';
import pg from 'pg';
import { database } from '../server/workspace/database.mjs';
import { postgresTarget } from '../server/workspace/postgres-url.mjs';
import { rights } from '../server/workspace/base.mjs';

let testCluster;
const app = await fixture({
  prepare: async ({ cluster }) => {
    testCluster = cluster;
  },
});
const password = randomUUID();
try {
  const a = app.client(),
    b = app.client();
  const signup = (client, login) =>
    client.request('register', { login, password, name: '管理 ' + login, workspace: '测试空间 ' + login });
  await signup(a, 'alice');
  await signup(b, 'brian');
  const ta = a.user.org,
    tb = b.user.org;
  assert.notEqual(ta, tb);
  const anon = app.client();
  await anon.request('studio', null, 401);
  await anon.request('login', { login: 'alice', password: randomUUID() }, 401);
  await a.request('switch', { org: tb }, 403);
  await a.request('draft', {}, 403, { 'x-livex-csrf': 'wrong' });
  await a.request('studio', null, 409, { 'x-livex-org': tb });
  await a.request('publish', {}, 403, { Origin: 'https://invalid.invalid' });
  const stored = await app.db.first('SELECT verifier FROM accounts WHERE id=$1', [a.user.actor]);
  assert.ok(stored.verifier.startsWith('argon2id-v1.') && !stored.verifier.includes(password));
  const rls = (org) => app.db.tx(org, null, (q) => q.all('SELECT tenant_id FROM studio'));
  for (const group of await Promise.all(Array.from({ length: 80 }, (_, i) => rls(i % 2 ? ta : tb))))
    assert.equal(group.length, 1);
  assert.deepEqual(await rls(ta), [{ tenant_id: ta }]);
  assert.deepEqual(await rls(tb), [{ tenant_id: tb }]);
  assert.deepEqual(await rls(null), []);
  await assert.rejects(
    app.db.tx(ta, null, (q) =>
      q.run("INSERT INTO audit(tenant_id,action,subject) VALUES($1,'foreign','denied')", [tb])
    ),
    (e) => e.code === '42501'
  );
  await assert.rejects(
    app.db.tx(ta, null, (q) => q.run("UPDATE audit SET subject='change'")),
    (e) => e.code === '42501'
  );
  console.log('RLS and immutability passed; 80 pooled reads, wrong scope/CSRF and invalid identity denied');

  const knowledge = {
    type: 'text',
    title: '运输说明',
    content: '货站接驳车的乘车口令为白鹭九号。',
    audience: 'public',
  };
  const docA = await a.request('knowledge', knowledge);
  await b.request('knowledge', { ...knowledge, content: '货站接驳车的乘车口令为海燕五号。' });
  const query = { query: '货站接驳车的乘车口令是什么？' };
  assert.match((await a.request('knowledge/search', query)).answer, /白鹭九号/);
  assert.match((await b.request('knowledge/search', query)).answer, /海燕五号/);
  await b.request('knowledge/' + docA.id + '/withdraw', {}, 404);
  await a.request('knowledge', {
    ...knowledge,
    content: '员工报销发票提交到森林小屋。',
    audience: 'internal',
    agent: 'hr',
  });
  const privateQuery = { query: '员工报销发票提交到哪里？' };
  assert.doesNotMatch((await a.request('knowledge/search', privateQuery)).answer || '', /森林小屋/);
  assert.match((await a.request('knowledge/search', { ...privateQuery, agent: 'hr' })).answer, /森林小屋/);
  const studio = await a.request('studio');
  const submit = {
    revision: 1,
    channels: ['web', 'widget'],
    generations: { web: 0, widget: 0 },
    note: '首次发布',
  };
  await a.request('publish', submit, 409);
  const preview = await a.request('preview', { ...query, revision: 1 });
  assert.match(preview.answer, /白鹭九号/);
  assert.deepEqual(studio.draft.origins, []);
  await a.request('publish', submit, 422);
  assert.equal((await a.request('studio')).history.length, 0);
  const draft = { ...studio.draft, origins: ['https://partner.example'] };
  const configured = await a.request('draft', { revision: 1, draft });
  submit.revision = configured.revision;
  await a.request('preview', { ...query, revision: submit.revision });
  await a.request('publish', { ...submit, generations: { web: 0, widget: 1 } }, 409);
  assert.equal((await a.request('studio')).history.length, 0);
  assert.equal((await a.request('publish', submit)).version, 1);
  await a.request('draft', { revision: 2, draft: { ...draft, name: '品牌 2' } });
  await a.request('draft', { revision: 2, draft }, 409);
  await a.request('preview', { ...query, revision: 3 });
  const second = await a.request('publish', {
    ...submit,
    revision: 3,
    channels: ['web'],
    generations: { web: 1 },
  });
  assert.equal(second.deployments.find((r) => r.channel === 'widget').version, 1);
  assert.equal(second.deployments.find((r) => r.channel === 'web').version, 2);
  assert.equal((await a.request('channels/web/rollback', { generation: 2 })).version, 1);
  assert.equal((await b.request('studio')).history.length, 0);
  console.log(
    'Tenant-scoped retrieval, private policy, atomic multi-channel rollout, stale draft, single-channel rollback passed'
  );

  const matrix = await a.request('members');
  assert.deepEqual(matrix.matrix, rights);
  const oldInvite = await a.request('invites', { role: 'agent' });
  await a.request('invites/' + oldInvite.id + '/revoke', {});
  await anon.request(
    'join',
    { invitation: oldInvite.invitation, login: 'unused', name: '试用员', password },
    410
  );
  const users = {};
  for (const role of Object.keys(rights)) {
    const { invitation } = await a.request('invites', { role });
    const c = app.client();
    const input = { invitation, login: 'team-' + role, name: '成员 ' + role, password };
    await c.request('join', input);
    assert.equal(c.user.role, role);
    assert.equal(c.user.org, ta);
    assert.deepEqual(c.user.permissions, rights[role]);
    users[role] = c;
    if (role === 'employee') await anon.request('join', { ...input, login: 'replay' }, 410);
    for (const [path, perm] of [
      ['members', 'manage'],
      ['studio', 'publish'],
      ['knowledge', 'knowledge'],
      ['audit', 'audit'],
    ])
      await c.request(path, null, rights[role].includes(perm) ? 200 : 403);
  }
  const cross = await b.request('invites', { role: 'employee' });
  const header = a.headers();
  await a.request('join', { useCurrent: true, invitation: cross.invitation });
  assert.equal(a.user.role, 'employee');
  await a.request('studio', null, 403);
  await a.request('members', null, 401, header);
  await a.request('switch', { org: ta });
  assert.equal(a.user.role, 'admin');

  const agent = users.agent;
  const stream = await fetch(app.origin + '/api/workspace/events', {
    headers: agent.headers(),
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(stream.status, 200);
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await reader.read()).value, /ready/);
  const edit = 'members/' + agent.user.actor;
  await b.request(edit, { version: 1, role: 'agent', enabled: false }, 404);
  await a.request(edit, { version: 1, role: 'ops', enabled: true });
  assert.match((await reader.read()).value, /revoked/);
  assert.equal((await reader.read()).done, true);
  await agent.request('studio', null, 401);
  await agent.request('login', { login: 'team-agent', password });
  assert.equal(agent.user.role, 'ops');
  await a.request(edit, { version: 1, role: 'agent', enabled: false }, 409);
  await a.request(edit, { version: 2, role: 'ops', enabled: false });
  await agent.request('studio', null, 401);
  await agent.request('login', { login: 'team-agent', password }, 403);
  await a.request('members/' + a.user.actor, { version: 1, role: 'employee', enabled: false }, 409);
  const audit = await a.request('audit');
  assert.ok(audit.rows.some((r) => r.action === 'member.update'));
  assert.ok(!JSON.stringify(audit).includes(cross.invitation));
  console.log(
    'Five role matrix, invite replay, membership switch, revocation of SSE + cookies and disabled account passed'
  );
  await a.request('knowledge/' + docA.id + '/withdraw', {});
  await app.stop();
  await app.start();
  assert.equal((await a.request('studio')).history.length, 2);
  assert.equal((await a.request('knowledge/search', query)).answer, null);
  assert.match((await b.request('knowledge/search', query)).answer, /海燕五号/);
  const trial = app.client();
  await trial.request('trial', {});
  assert.equal(trial.user.temporary, true);
  assert.equal((await trial.request('studio')).deployments.length, 8);
  await trial.request('activate', { login: 'my-trial', password, name: '体验员' });
  await trial.request('logout', {});
  await trial.request('login', { login: 'my-trial', password });
  assert.equal(trial.user.temporary, false);
  console.log('Restart, withdrawal, trial provisioning and account activation passed');
  const anotherDevice = app.client();
  await anotherDevice.request('login', { login: 'alice', password });
  await anotherDevice.request('switch', { org: tb });
  const stream2 = await fetch(app.origin + '/api/workspace/events', {
    headers: anotherDevice.headers(),
    signal: AbortSignal.timeout(12000),
  });
  const listener = stream2.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await listener.read()).value, /ready/);
  const original = a.headers(),
    newPassword = randomUUID();
  await a.request('password', { current: randomUUID(), password: newPassword }, 403);
  await a.request('password', { current: password, password }, 400);
  await a.request('password', { current: password, password: newPassword }, 403, { 'x-livex-csrf': 'stale' });
  await anotherDevice.request('studio', null, 403);
  await a.request('password', { current: password, password: newPassword });
  assert.match((await listener.read()).value, /revoked/);
  await anotherDevice.request('studio', null, 401);
  await a.request('studio', null, 401, original);
  await a.request('studio');
  await anotherDevice.request('login', { login: 'alice', password }, 401);
  await anotherDevice.request('login', { login: 'alice', password: newPassword });
  const rows = (await a.request('audit')).rows;
  assert.equal(rows.find((r) => r.action === 'identity.password').detail.revoked, 2);
  assert(!JSON.stringify(rows).includes(newPassword));
  console.log(
    'Password rotation rejected wrong proof and stale CSRF, renewed this device and revoked old sessions in both tenants'
  );
  // Dedicated, disposable fixture only. Each change must prevent a new runtime
  // pool from accepting requests even when row_security itself is still on.
  const owner = new pg.Client(testCluster.owner);
  await owner.connect();
  try {
    for (const [alter, revert] of [
      ['GRANT UPDATE ON lx.audit TO lx_console', 'REVOKE UPDATE ON lx.audit FROM lx_console'],
      ['CREATE POLICY second ON lx.studio FOR SELECT USING (true)', 'DROP POLICY second ON lx.studio'],
      [
        'ALTER POLICY org_only ON lx.cases WITH CHECK (true)',
        'ALTER POLICY org_only ON lx.cases WITH CHECK (tenant_id=lx.current_org())',
      ],
      ['ALTER ROLE lx_console CREATEDB', 'ALTER ROLE lx_console NOCREATEDB'],
    ]) {
      await owner.query(alter);
      await assert.rejects(database(testCluster.app), /行级隔离|隔离配置不完整/);
      await owner.query(revert);
    }
    await (await database(testCluster.app)).end();
  } finally {
    await owner.end();
  }
  const local = 'postgresql://service:fixture@127.0.0.1/db';
  const external = local.replace('127.0.0.1', 'db.invalid');
  assert.equal(postgresTarget(external + '?sslrootcert=authority.pem').tls, 'verify-full');
  for (const url of [
    external,
    external + '?sslmode=disable',
    local + '?host=host.invalid',
    local + '?sslmode=disable&sslmode=disable',
  ]) {
    assert.throws(() => postgresTarget(url));
  }
  console.log(
    'Startup rejected an extra RLS policy, a drifted write predicate, editable audit trail, an elevated role, and unverified remote DB parameters'
  );
} finally {
  await app.close();
}
