import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { appendFile, writeFile, copyFile, rename } from 'node:fs/promises';
import { verifyStores } from '../server/workspace/store-identity.mjs';
import { lab, guest, eventually, endpointMap } from './m4-lab-kit.mjs';
import { backup, restore, verify } from './workspace-snapshot.mjs';
import { lockHome } from './workspace-home.mjs';

const f = await lab({ issues: true, tryton: true });
const saved = join(f.root, 'snapshot'),
  dest = join(f.root, 'copy');
const a = f.client(),
  b = f.client();
const login = { login: 'backup-admin', password: randomUUID() + 'Test' };
async function totals(client) {
  const { inventory, tags } = await client.request('catalog');
  const report = await client.request('report');
  return {
    inventory: inventory.reduce((n, i) => n + Object.values(i.stockBySize).reduce((x, y) => x + y, 0), 0),
    orders: report.amounts.orders,
    paid: report.amounts.testPaid,
    tags: tags.length,
    members: (await client.request('members')).members.length,
    documents: (await client.request('knowledge')).documents.length,
    deliveries: (await client.request('integrations')).jobs.filter((r) => r.status === 'succeeded').length,
    sessions: report.service.sessions,
  };
}
try {
  await a.request('trial', {});
  await b.request('trial', {});
  await a.request('activate', { ...login, name: '恢复核对员' });
  await f.member(a, 'employee');
  const invite = await a.request('invites', { role: 'agent' });
  const endpoints = endpointMap(await a.request('studio'));
  const web = guest(f.origin, endpoints.web);
  await web.start();
  const shoe = (await web.ask('PUMA 跑鞋预算 1600 元')).messages.at(-1).cards[0];
  await web.act('line', { sku: shoe.sku, size: shoe.preferred, qty: 1 });
  const quote = (await web.act('quote', { coupon: false })).cart.quote;
  const receipt = (await web.act('confirm', { quoteId: quote.id, confirm: true })).cart.receipt;
  const support = guest(f.origin, endpoints.app);
  await support.start();
  await support.ask('摄像机无法配网');
  await support.act('model', { sku: 'WYZE-CAM-V4' });
  await support.act('ticket');
  const jobs = await eventually(async () => {
    const items = (await a.request('integrations')).jobs;
    for (const j of items)
      assert(!['uncertain', 'manual', 'failed'].includes(j.status), j.kind + ' ' + j.status + ' ' + j.issue);
    if (items.filter((i) => i.status === 'succeeded').length === 2) return items;
  }, 50);
  assert.match(jobs.find((row) => row.kind === 'erp').receipt.id, /^TRYTON-SO-/);
  // Snapshot after a second local checkout, before its PG outbox insert.
  // The unobserved external timeline after that snapshot is not safe to replay.
  await f.ctx().sales.close();
  const pending = guest(f.origin, endpoints.web);
  await pending.start();
  const second = (await pending.ask('比较太阳镜')).messages.at(-1).cards[0];
  await pending.act('line', { sku: second.sku, size: second.preferred, qty: 1 });
  const nextQuote = (await pending.act('quote', { coupon: false })).cart.quote;
  const unrelayed = (await pending.act('confirm', { quoteId: nextQuote.id, confirm: true })).cart.receipt;
  assert.equal((await a.request('integrations')).jobs.length, 2);
  await a.request('tags', { items: [{ sku: 'WYZE-CAM-V4', store: 'T2', title: '相机开箱', batch: 'C04' }] });
  await a.request('knowledge', { type: 'text', title: '时光隧道', content: '时光隧道的通行信号是雨后彩虹。' });
  const before = await totals(a);
  assert.equal(before.orders, 2);
  assert.equal(before.paid, receipt.amount + unrelayed.amount);
  assert.equal(before.members, 2);
  assert.equal((await totals(b)).orders, 0);
  await f.db.tx(a.user.org, null, (q) =>
    q.run(`INSERT INTO jobs(kind,action,revision,payload,nonce,status,next_at)
    VALUES('erp','order',1,'{}','recovery.pause','processing',now()+interval '1 hour')`)
  );
  await assert.rejects(backup(f.home, saved));
  const original = f.home;
  await f.stop();
  const unlock = await lockHome(original, 'drill');
  await assert.rejects(backup(original, saved), { code: 'WORKSPACE_BUSY' });
  await unlock();
  const start = performance.now();
  const info = await backup(original, saved);
  const backed = performance.now();
  assert.deepEqual(await verify(saved, info.checksum), info);
  await assert.rejects(restore(saved, original));
  await assert.rejects(restore(saved, dest, 'wrong checksum'));
  const at = performance.now();
  assert.deepEqual(await restore(saved, dest, info.checksum), info);
  const restored = performance.now();
  await f.start('copy');
  const running = performance.now();
  await a.request('studio', null, 401);
  await support.request('current', null, 410);
  await f
    .client()
    .request(
      'join',
      { invitation: invite.invitation, name: '已作废', login: 'obsolete', password: randomUUID() },
      410
    );
  await a.request('login', login);
  assert.equal((await f.db.orgs()).length, 2);
  const after = await totals(a);
  assert.deepEqual(after, before);
  assert.deepEqual((await a.request('billing')).orders.map((r) => r.id).sort(), [receipt.id, unrelayed.id].sort());
  assert.match((await a.request('knowledge/search', { query: '时光隧道通行信号' })).answer, /雨后彩虹/);
  const paused = (await a.request('integrations')).jobs.filter((r) => r.status === 'uncertain');
  assert.equal(paused.length, 2);
  const held = paused.find((job) => job.issue.includes('门店订单'));
  assert.equal(held.attempts, 0);
  await a.request('jobs/' + held.id + '/retry', {}, 409);
  await eventually(() => !f.ctx().stores.get(a.user.org).shop.db.prepare('SELECT 1 FROM erp_pending').get());
  for (const job of jobs) assert((await a.request('jobs/' + job.id + '/reconcile', {})).receipt.reconciledAt);
  // These are disposable, stopped source files in the isolated drill.
  const storeA = join(original, 'stores', a.user.org);
  const storeB = join(original, 'stores', b.user.org);
  const verifyBoth = () => verifyStores(original, [a.user.org, b.user.org]);
  verifyBoth();
  for (const name of ['livex-sandbox.sqlite', 'visits.json']) {
    const path = join(storeA, name);
    await rename(path, path + '.before');
    assert.throws(verifyBoth, { code: 'STORE_MISMATCH' });
    await copyFile(join(storeB, name), path);
    assert.throws(verifyBoth, { code: 'STORE_MISMATCH' });
    await copyFile(path + '.before', path);
    verifyBoth();
  }
  console.log('Both missing store components and both cross-tenant store substitutions rejected');
  await appendFile(join(saved, 'payload', 'partner-key'), 'corrupt');
  await assert.rejects(verify(saved, info.checksum), /备份内容不完整/);
  await assert.rejects(restore(saved, join(f.root, 'corrupt')), /备份内容不完整/);
  const report = {
    files: info.files,
    bytes: info.bytes,
    tenants: 2,
    before,
    after,
    held: paused.length,
    unrelayedSends: held.attempts,
    backupMs: Math.round(backed - start),
    restoreMs: Math.round(restored - at),
    readyMs: Math.round(running - at),
  };
  if (process.env.LIVEX_EVIDENCE)
    await writeFile(join(process.env.LIVEX_EVIDENCE, 'recovery.json'), JSON.stringify(report, null, 2));
  console.log('Recovery drill ' + JSON.stringify(report));
  console.log(
    'Cold backup, lock, safe target, corrupt rejection, accounting totals, stale staff, visitor and invite revocation, frozen in-flight delivery, Gitea and ERP readback passed'
  );
} finally {
  await f.close();
}
