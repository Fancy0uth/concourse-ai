import { importFixture } from './m4-lab-kit.mjs';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { project, runtime } from './runtime.mjs';
import { localDatabase, freePort } from './workspace-postgres.mjs';
import { studioClient } from './m4-test-kit.mjs';
import { endpointMap, guest } from './m4-lab-kit.mjs';

const root = await mkdtemp(join(tmpdir(), 'livex-m4-cli-'));
const scoped = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^LIVEX_/i.test(k)));
const servers = new Set();
const secrets = [];
const base = 'scripts/enterprise.mjs',
  snap = 'scripts/workspace-snapshot.mjs';
let cluster, standby;
const drill = process.argv.includes('--dr');
const externalMaintenance = 'scripts/external-snapshot.mjs';

async function config(dir) {
  const ports = new Set();
  while (ports.size < 2) ports.add(String(await freePort()));
  const [web, site] = ports;
  return {
    ...scoped,
    LIVEX_RUNTIME: runtime,
    LIVEX_WORKSPACE_HOME: join(root, dir),
    LIVEX_WORKSPACE_PORT: web,
    LIVEX_PARTNER_PORT: site,
    LIVEX_SIP_PORT: '0',
  };
}
const origin = (env) => 'http://127.0.0.1:' + env.LIVEX_WORKSPACE_PORT;
const url = (row) =>
  'postgresql://' + row.user + ':' + row.password + '@127.0.0.1:' + row.port + '/' + row.database;
function launch(env, args, temporary = false, input) {
  const child = spawn(process.execPath, args, {
    cwd: project,
    env,
    windowsHide: true,
    stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    timeout: temporary ? 100000 : undefined,
  });
  if (input) child.stdin.end(JSON.stringify(input));
  let output = '';
  for (const s of [child.stdout, child.stderr])
    s.on('data', (chunk) => {
      output += chunk.toString();
    });
  const closed = once(child, 'close').then(([code]) => {
    for (const s of secrets) assert(!output.includes(s), 'A private CLI parameter was logged');
    return { code, output };
  });
  return { env, child, closed, text: () => output };
}
async function cli(env, args, exit = 0, input) {
  const { code, output } = await launch(env, args, true, input).closed;
  assert.equal(code, exit, output.slice(-300));
  return output;
}
async function start(env) {
  const task = launch(env, [base]);
  servers.add(task);
  for (let i = 0; i < 550; i++) {
    assert.equal(task.child.exitCode, null, task.text().slice(-360));
    if (task.text().includes('[M4] 工作台 ')) {
      const res = await fetch(origin(env) + '/health', { signal: AbortSignal.timeout(2500) });
      assert.equal(res.status, 200);
      assert.equal((await res.json()).service, 'livex-m4');
      return task;
    }
    await wait(150);
  }
  throw Error('M4 did not start');
}
async function stop(task) {
  if (task.child.exitCode === null) await cli(task.env, [base, '--stop']);
  const { code, output } = await task.closed;
  servers.delete(task);
  assert.equal(code, 0, output.slice(-360));
  const home = task.env.LIVEX_WORKSPACE_HOME;
  assert.match(await readFile(join(home, '.workspace-service'), 'utf8'), /^stopped /);
  assert(!existsSync(join(home, '.workspace-lock')));
  assert(!existsSync(join(home, 'pg-data', 'postmaster.pid')));
  await assert.rejects(fetch(origin(task.env) + '/health', { signal: AbortSignal.timeout(1000) }));
}

try {
  const local = await config('local');
  const stopped = await cli(local, [base, '--stop']);
  assert.match(stopped, /没有运行/);
  const first = await start(local);
  assert.match(first.text(), /Gitea/);
  assert.match(first.text(), /Tryton 7.8/);
  const client = studioClient(origin(local));
  const credentials = { login: 'm4-cli', password: 'Fixture-' + randomUUID() };
  secrets.push(credentials.password);
  await client.request('trial', {});
  await client.request('activate', { ...credentials, name: '本机测试' });
  const before = await client.request('studio');
  assert.equal(before.deployments.filter((d) => d.version).length, 8);
  const destination = join(root, 'backup');
  await cli(local, [snap, 'backup', destination], 1);
  assert(!existsSync(destination));
  assert.match(await cli(local, [base], 1), /WORKSPACE_BUSY/);
  assert.equal((await client.request('studio')).revision, 1);
  await stop(first);

  const index = JSON.parse((await cli(local, [snap, 'backup', destination])).trim().split('\n').at(-1));
  assert.equal(index.checksum.length, 64);
  await cli(local, [snap, 'verify', destination, '0'.repeat(64)], 1);
  await cli(local, [snap, 'verify', destination, index.checksum]);
  const recovered = { ...local, LIVEX_WORKSPACE_HOME: join(root, 'restored') };
  await cli(local, [snap, 'restore', destination, recovered.LIVEX_WORKSPACE_HOME, index.checksum]);
  const reopened = await start(recovered);
  await client.request('studio', null, 401);
  await client.request('login', credentials);
  const after = await client.request('studio');
  assert(after.deployments.every((d) => d.generation === 2));
  await stop(reopened);
  for (const [which, marker, text] of [
    ['missing-keys', '.cluster-clean', 'stopped'],
    ['missing-pg', 'cluster.json', JSON.stringify({ owner: '1'.repeat(72), runtime: '2'.repeat(72) })],
  ]) {
    const broken = join(root, which);
    await mkdir(broken);
    await writeFile(join(broken, marker), text);
    await assert.rejects(localDatabase(broken), /不完整|缺失/);
    assert(!existsSync(join(broken, 'pg-data')));
  }
  console.log(
    'CLI local: real process start/health, lock refusal, hot backup denied, stopped cleanly, backup + verify + checksum + restore, fresh login + 8 new generations passed'
  );

  cluster = await localDatabase(join(root, 'separate-pg'));
  const service = {
    ...(await config('application')),
    LIVEX_DATABASE_URL: url(cluster.app),
    LIVEX_ALLOW_SIGNUP: '0',
  };
  secrets.push(cluster.app.password, cluster.owner.password);
  const migration = { ...scoped, LIVEX_RUNTIME: runtime, LIVEX_MIGRATION_URL: url(cluster.owner) };
  await cli(migration, [base, '--migrate']);
  await cli(migration, [base, '--migrate']);
  await cli({ ...service, LIVEX_DATABASE_URL: url(cluster.owner) }, [base], 1);
  const profile = { ...credentials, name: '独立测试', workspace: '集成检查' };
  const provision = ['scripts/provision.mjs'];
  const created = JSON.parse((await cli(service, provision, 0, profile)).trim().split('\n').at(-1));
  assert.equal(created.role, 'admin');
  await cli(service, provision, 1, profile);
  await cli(service, provision, 0, { ...profile, login: 'second-client', workspace: '第二空间' });
  const external = await start(service);
  assert.match(external.text(), /外部数据库/);
  const actor = studioClient(origin(service));
  await actor.request('trial', {}, 403);
  await actor.request('register', profile, 403);
  await actor.request('login', credentials);
  assert.equal(actor.user.org, created.org);
  await cli(service, provision, 1, { ...profile, login: 'cannot-create-while-live' });
  console.log(
    'Offline provision: two organizations, no open enrollment, duplicate login rejected, live-server provisioning blocked'
  );
  const existing = await actor.request('studio');
  assert.equal(existing.portraits.length, 1);
  assert.equal(existing.draft.portrait, 'lx-mark');
  assert(!existing.deployments.some((d) => d.version));
  assert.deepEqual(existing.transport, { phone: null, message: null, sip: false });
  assert.equal((await actor.request('phone')).listener, false);
  assert(!(await actor.request('integrations')).connectors.some((c) => c.options.length));
  await actor.request('preview', { revision: 1, query: '服务信息' });
  await actor.request('publish', {
    revision: 1,
    generations: { web: 0 },
    channels: ['web'],
    note: '首次上线',
  });
  const twin = { ...(await config('second')), LIVEX_DATABASE_URL: url(cluster.app) };
  assert.match(await cli(twin, [base], 1), /已有运行中的工作台/);
  await cli(service, [snap, 'backup', join(root, 'external-unsafe')], 1);
  await stop(external);
  assert.match(await cli(twin, [base], 1), /WORKSPACE_MISMATCH/);
  const { LIVEX_DATABASE_URL, ...notLocal } = service;
  await cli(notLocal, [base], 1);
  const returned = await start({ ...service, LIVEX_ALLOW_SIGNUP: '0' });
  await actor.request(
    'register',
    { ...credentials, login: 'blocked', name: '测试', workspace: '阻止注册' },
    403
  );
  await actor.request('login', credentials);
  assert.equal((await actor.request('studio')).deployments.find((d) => d.channel === 'web').version, 1);
  if (drill) {
    const cutover = performance.now();
    const oldURL = url(cluster.owner);
    const src = {
      ...scoped,
      LIVEX_RUNTIME: runtime,
      LIVEX_WORKSPACE_HOME: service.LIVEX_WORKSPACE_HOME,
      LIVEX_MAINTENANCE_URL: oldURL,
    };
    const doc = await actor.request('knowledge', {
      type: 'text',
      title: '归还站点',
      content: '青鸟服务车的归还点为橙色车站。',
    });
    const invitation = await actor.request('invites', { role: 'employee' });
    await importFixture(actor);
    const route = endpointMap(await actor.request('studio')).web;
    const w = guest(origin(service), route);
    await w.start();
    const answer = await w.ask('青鸟服务车的归还点在哪里？');
    assert.equal(answer.messages.at(-1).reference?.id, doc.id);
    const shoe = (await w.ask('比较跑鞋')).messages.at(-1).cards[0];
    await w.act('line', { sku: shoe.sku, size: shoe.preferred, qty: 1 });
    const quote = (await w.act('quote', { coupon: false })).cart.quote;
    const receipt = (await w.act('confirm', { quoteId: quote.id, confirm: true })).cart.receipt;
    await actor.request('tags', { items: [{ sku: shoe.sku, title: '货架测试', batch: 'P01', store: 'T2' }] });
    const amounts = (await actor.request('report')).amounts;
    const archive = join(root, 'independent-snapshot');
    await cli(src, [externalMaintenance, 'backup', archive], 1);
    assert(!existsSync(archive));
    await stop(returned);
    const from = performance.now();
    const snapshot = JSON.parse(
      (await cli(src, [externalMaintenance, 'backup', archive])).trim().split('\n').at(-1)
    );
    const done = performance.now();
    const { checksum, counts } = snapshot;
    assert.equal(counts.threads, '1');
    assert.equal(counts.tags, '1');
    assert.equal(counts.orgs, '2');
    await cli(scoped, [externalMaintenance, 'verify', archive, checksum]);
    await cli(scoped, [externalMaintenance, 'verify', archive, '1'.repeat(64)], 1);
    await cli(src, [externalMaintenance, 'restore', archive, join(root, 'in-use'), checksum], 1);
    assert(!existsSync(join(root, 'in-use')));
    standby = await localDatabase(join(root, 'standby'));
    const target = { ...scoped, LIVEX_RUNTIME: runtime, LIVEX_MAINTENANCE_URL: url(standby.owner) };
    secrets.push(standby.owner.password, standby.app.password);
    const data = join(root, 'standby-files');
    await cli(target, [externalMaintenance, 'restore', archive, service.LIVEX_WORKSPACE_HOME, checksum], 1);
    const restoring = performance.now();
    const verified = JSON.parse(
      (await cli(target, [externalMaintenance, 'restore', archive, data, checksum])).trim().split('\n').at(-1)
    );
    const restored = performance.now();
    assert.deepEqual(verified, snapshot);
    const cut = {
      ...service,
      LIVEX_WORKSPACE_HOME: data,
      LIVEX_DATABASE_URL: url(standby.app),
      LIVEX_ALLOW_SIGNUP: '0',
    };
    const restarted = await start(cut);
    const ready = performance.now();
    await actor.request('studio', null, 401);
    await w.request('current', null, 410);
    await studioClient(origin(cut)).request(
      'join',
      { invitation: invitation.invitation, name: '旧邀约', login: 'old-invite', password: randomUUID() },
      410
    );
    await actor.request('login', credentials);
    const paused = await actor.request('studio');
    assert(paused.deployments.every((row) => !row.version));
    assert.equal((await actor.request('billing')).orders[0].id, receipt.id);
    assert.deepEqual((await actor.request('report')).amounts, amounts);
    assert.equal((await actor.request('catalog')).tags[0].batch, 'P01');
    const web = endpointMap(paused).web;
    await actor.request('channels/web/rollback', { generation: web.generation });
    const after = endpointMap(await actor.request('studio')).web;
    assert(after.generation > route.generation);
    assert.equal(after.version, route.version);
    await w.request('current', null, 410);
    const next = guest(origin(cut), after);
    await next.start();
    assert.match((await next.ask('青鸟服务车的归还点在哪里？')).messages.at(-1).body, /橙色车站/);
    await stop(restarted);
    await appendFile(join(archive, 'payload', 'lx.dump'), 'corrupt');
    await cli(scoped, [externalMaintenance, 'verify', archive, checksum], 1);
    const report = {
      database: 'PostgreSQL 18',
      files: snapshot.files,
      bytes: snapshot.bytes,
      counts,
      orders: amounts.orders,
      testPaid: amounts.testPaid,
      oldSessionsRejected: true,
      offlineAtFirstStart: Number(counts.deployments),
      backupMs: Math.round(done - from),
      restoreMs: Math.round(restored - restoring),
      readyMs: Math.round(ready - restoring),
      exerciseMs: Math.round(performance.now() - cutover),
    };
    console.log('External recovery drill ' + JSON.stringify(report));
    if (process.env.LIVEX_EVIDENCE)
      await writeFile(join(process.env.LIVEX_EVIDENCE, 'external-dr.json'), JSON.stringify(report, null, 2));
    console.log(
      'Dedicated PG18 source and second cluster: hot source, occupied DB, occupied files, invalid checksum and corrupt archive denied. Stale invite, login and visit blocked; explicit republish, SQL + store and history passed'
    );
  } else await stop(returned);
  console.log(
    'CLI managed independently: repeatable migration, separate restricted runtime role, no demo provision, public signup closed, concurrent writer + wrong store refused and versions persist'
  );
} finally {
  for (const task of servers) await stop(task).catch(() => {});
  await cluster?.stop();
  await standby?.stop();
  if (!servers.size && root.startsWith(join(tmpdir(), 'livex-m4-cli-')) && !process.env.LIVEX_KEEP_FIXTURE)
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 450 });
}
