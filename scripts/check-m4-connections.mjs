import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import Stripe from 'stripe';
import { fixture } from './m4-test-kit.mjs';
import { partnerProcess } from './partner-process.mjs';
import { issueLab } from './issue-lab.mjs';
import { connections } from '../server/workspace/connections.mjs';
import { outbox } from '../server/workspace/outbox.mjs';
import { registry } from '../server/workspace/adapters.mjs';
import { tenantStores } from '../server/workspace/stores.mjs';
import { createStore } from '../server/workspace/store-identity.mjs';
import { token } from '../server/workspace/base.mjs';

let partner, desk, queue, peers, stripeOrg;
const hook = 'whsec_' + token(),
  secret = 'sk_test_' + token();
const payments = createServer((req, res) => {
  assert.equal(req.headers.authorization, 'Bearer ' + secret);
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ livemode: false }));
});
payments.listen(0, '127.0.0.1');
await once(payments, 'listening');
const stripe = {
  kind: 'stripe',
  id: 'test-stripe',
  driver: 'native',
  mode: 'sandbox',
  actions: ['refund'],
  origin: 'http://127.0.0.1:' + payments.address().port,
  hook,
  secret,
};
const f = await fixture({
  prepare: async ({ home, origin, cluster }) => {
    partner = await partnerProcess({ home, origin, failures: true });
    desk = await issueLab(home, cluster);
    const rules = registry({ partner, desk });
    return {
      site: partner.site,
      bindings: (org) => [...rules.bindings(org), ...(org === stripeOrg ? [stripe] : [])],
      install(ctx) {
        const stores = tenantStores({ ...ctx, home });
        stores.install(ctx.api, ctx.authorize);
        peers = connections({ ...ctx, stores });
        queue = outbox({ ...ctx, connections: peers, delay: 75 });
        return {
          prepareStore: (org, details) => createStore(home, org, details),
          close: async () => {
            await queue.close();
            stores.close();
          },
        };
      },
    };
  },
  afterStop: async () => {
    await partner?.stop();
    await desk?.stop();
  },
}).catch((e) => {
  payments.close();
  throw e;
});
try {
  const a = f.client(),
    b = f.client();
  await a.request('trial', {});
  await b.request('trial', {});
  const org = a.user.org;
  stripeOrg = org;
  const test = await a.request('integrations');
  assert.equal(test.connectors.length, 17);
  assert(!JSON.stringify(test).includes(desk.token));
  assert(!JSON.stringify(test).includes(partner.master));
  assert(!JSON.stringify(test).includes(secret));
  for (const kind of ['erp', 'phone', 'message', 'gitea']) {
    const r = await a.request('connectors/' + kind + '/verify', { revision: 1 });
    assert.equal(r.status, 'authorized', kind + ':' + r.detail);
  }
  for (const kind of ['pms', 'his', 'maps', 'alipay', 'wechatpay', 'youzan', 'feishu', 'dingtalk', 'wecom']) {
    const row = await a.request('connectors/' + kind + '/bind', { binding: 'lab-' + kind, revision: 0 });
    assert.equal(row.status, 'authorized');
    if (['dingtalk', 'wecom', 'feishu'].includes(kind)) {
      const id = randomUUID();
      const job = await a.request('connectors/' + kind + '/exercise/send', {
        text: '试发 13910001111',
        nonce: id,
      });
      const again = await a.request('connectors/' + kind + '/exercise/send', {
        text: '试发 13910001111',
        nonce: id,
      });
      assert.equal(job.id, again.id);
      await a.request('connectors/' + kind + '/exercise/send', { text: '另一个动作', nonce: id }, 409);
      assert.equal((await done(job.id)).status, 'succeeded');
    } else {
      const hit = await a.request('connectors/' + kind + '/lookup', {
        revision: 1,
        query: 'T2',
        sku: 'LX-ARC-INK',
      });
      assert.match(hit.receipt, new RegExp('^' + kind.toUpperCase()));
    }
  }
  await b.request('connectors/stripe/bind', { binding: stripe.id, revision: 0 }, 404);
  await a.request('connectors/erp/bind', { binding: 'https://demo.invalid/', revision: 1 }, 404);
  console.log(
    'Connector directory: private Gitea and 12 distinct signed lab scopes passed, scoped credentials hidden'
  );
  const sku = 'LX-ARC-INK';
  const stock = (await a.request('catalog')).inventory.find((r) => r.sku === sku);
  const input = { sku, size: 'M', revision: 1 };
  const found = await a.request('connectors/erp/lookup', input);
  assert.equal(found.qty, 5);
  const changes = { ...input, qty: 5, price: 32900, version: stock.version, confirm: true };
  await a.request('connectors/erp/import', { ...changes, price: 800 }, 409);
  await a.request('connectors/erp/import', changes);
  await a.request('connectors/erp/import', changes, 409);
  assert.equal((await a.request('catalog')).inventory.find((r) => r.sku === sku).stockBySize.M, 5);
  assert.equal((await b.request('catalog')).inventory.find((r) => r.sku === sku).stockBySize.M, 6);
  console.log('ERP signed lookup, local CAS import and tenant-separated catalogue passed');

  async function done(id) {
    const end = Date.now() + 20000;
    do {
      const job = (await a.request('integrations')).jobs.find((j) => j.id === id);
      if (!['processing', 'queued'].includes(job.status)) return job;
      await wait(95);
    } while (Date.now() < end);
    throw Error('job timeout');
  }
  async function insert(kind, action, payload) {
    return f.db.tx(org, null, async (q) =>
      queue.enqueue(q, await peers.active(q, kind, action), action, payload, randomUUID())
    );
  }
  const ticket = await insert('gitea', 'ticket', {
    subject: 'M4 多租户支持',
    body: '引用：航站楼手册，已脱敏',
  });
  const real = await done(ticket.id);
  assert.equal(real.status, 'succeeded', real.issue);
  assert.equal(real.receipt.status, 'verified');
  const copy = await (await desk.request(desk.repo(org) + '/issues/' + real.receipt.id)).json();
  assert.equal(copy.title, '[LX-' + ticket.id + '] M4 多租户支持');
  assert.equal(String(copy.id), real.receipt.remoteId);
  await b.request('jobs/' + ticket.id + '/reconcile', {}, 404);
  assert((await a.request('jobs/' + ticket.id + '/reconcile', {})).receipt.reconciledAt);
  console.log(
    'Gitea ' +
      (await (await desk.request('/version')).json()).version +
      ': private issue #' +
      real.receipt.id +
      ', external readback and reconciliation passed'
  );
  const ledger = new DatabaseSync(join(f.home, 'partner.sqlite'), { readOnly: true });
  const attempts = (id) => ledger.prepare('SELECT n FROM attempts WHERE org=? AND id=?').get(org, id)?.n || 0;
  const writes = (id) =>
    ledger.prepare('SELECT COUNT(*) AS n FROM receipts WHERE org=? AND id=?').get(org, id).n;
  for (const test of ['first', 'lost', 'always', 'invalid', 'http', 'wrong']) {
    const job = await insert('erp', 'order', {
      test,
      currency: 'CNY',
      amount: 32900,
      orderId: 'LX-' + randomUUID(),
    });
    const result = await done(job.id);
    if (test === 'first') {
      assert.equal(result.status, 'succeeded');
      assert.equal(result.attempts, 2);
      assert.equal(attempts(job.id), 2);
      assert.equal(writes(job.id), 1);
      assert((await a.request('jobs/' + job.id + '/reconcile', {})).receipt.reconciledAt);
      await a.request('jobs/' + job.id + '/retry', {}, 409);
    } else if (test === 'always') {
      assert.equal(result.status, 'failed');
      assert.equal(result.attempts, 3);
      await a.request('jobs/' + job.id + '/retry', {});
      assert.equal((await done(job.id)).status, 'failed');
      await a.request('jobs/' + job.id + '/manual', { reason: '运营核对外部订单' });
      assert.equal((await done(job.id)).status, 'manual');
    } else {
      assert.equal(result.status, 'uncertain', test);
      assert.equal(result.attempts, 1);
      await a.request('jobs/' + job.id + '/retry', {}, 409);
      await a.request('jobs/' + job.id + '/reconcile', {}, test === 'invalid' ? 502 : 200);
      assert.equal((await done(job.id)).status, test === 'invalid' ? 'uncertain' : 'succeeded');
      // Restart with a stale lease. Both found and missing receipts must
      // stay read-only, including an unsuccessful reconciliation read.
      await f.db.tx(org, null, (q) =>
        q.run("UPDATE jobs SET status='processing',receipt=null,next_at=now() WHERE id=$1", [job.id])
      );
      queue.wake(org);
      const recovered = await done(job.id);
      assert.equal(recovered.status, test === 'invalid' ? 'uncertain' : 'succeeded');
      if (test !== 'invalid') assert(recovered.receipt.reconciledAt);
      assert.equal(attempts(job.id), 1, test);
      assert.equal(writes(job.id), test === 'invalid' ? 0 : 1);
    }
  }
  ledger.close();
  const blocked = await f.db.tx(org, null, async (q) => {
    const row = await queue.enqueue(
      q,
      await peers.active(q, 'message', 'reply'),
      'reply',
      { text: '不能发出', replyTo: 'demo' },
      randomUUID()
    );
    await q.run("UPDATE connectors SET revision=revision+1,status='disabled' WHERE kind='message'");
    return row;
  });
  assert.equal((await done(blocked.id)).status, 'failed');
  console.log(
    'Retries, lost response, invalid 2xx, terminal failure, operator escalation and revoked binding passed'
  );

  const linked = await a.request('connectors/stripe/bind', { binding: stripe.id, revision: 0 });
  assert.equal(linked.status, 'authenticated');
  const base = {
    id: 'evt_fixture',
    type: 'payment_intent.succeeded',
    livemode: false,
    data: {
      object: {
        object: 'payment_intent',
        id: 'pi_abc',
        livemode: false,
        status: 'succeeded',
        currency: 'cny',
        amount_received: 7500,
        metadata: { lx_org: org },
      },
    },
  };
  async function push(event, status = 200, tamper = false) {
    const payload = JSON.stringify(event);
    const signature = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: tamper ? 'different' : hook,
    });
    const res = await fetch(f.origin + '/hooks/stripe/' + org, {
      method: 'POST',
      body: payload,
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signature },
    });
    assert.equal(res.status, status);
    return res.json();
  }
  await push(base, 401, true);
  for (const patch of [{ livemode: true }, { currency: 'usd' }, { metadata: { lx_org: b.user.org } }])
    await push({ ...base, data: { object: { ...base.data.object, ...patch } } }, 400);
  assert.equal((await push(base)).replay, false);
  assert.equal((await push(base)).replay, true);
  assert.equal((await push({ ...base, id: 'evt_other' })).replay, true);
  await push({ ...base, data: { object: { ...base.data.object, amount_received: 8600 } } }, 409);
  assert.equal(
    await f.db.tx(org, null, async (q) => (await q.one('SELECT count(*) AS n FROM charges')).n),
    '1'
  );
  assert.equal(
    await f.db.tx(b.user.org, null, async (q) => (await q.one('SELECT count(*) AS n FROM charges')).n),
    '0'
  );
  console.log(
    'Stripe SDK webhook fixture: duplicate event and intent, signature, environment, currency, tenant and amount rejected as required (no live payment)'
  );
} finally {
  payments.close();
  await f.close();
}
