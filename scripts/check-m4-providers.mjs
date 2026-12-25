import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import Stripe from 'stripe';
import { registry } from '../server/workspace/adapters.mjs';
import { target } from '../server/workspace/connections.mjs';
import { lab, guest, endpointMap, eventually } from './m4-lab-kit.mjs';

// Validate the real provider-specific serialization and lifecycle without any
// access to a merchant, a cloud account, a production chat or a payment method.
const specs = {
  zendesk: { origin: 'https://lx-example.zendesk.com', agentEnv: 'LX_FIX_USER', actions: ['ticket'] },
  stripe: {
    origin: 'https://api.stripe.com',
    hookEnv: 'LX_FIX_STRIPE_HOOK',
    mode: 'sandbox',
    actions: ['refund'],
  },
  maps: { origin: 'https://restapi.amap.com', actions: ['lookup'] },
  shopify: { origin: 'https://lx-example.myshopify.com', apiVersion: '2026-10', actions: ['lookup'] },
  wecom: { origin: 'https://qyapi.weixin.qq.com', actions: ['reply'] },
  dingtalk: { origin: 'https://oapi.dingtalk.com', hookEnv: 'LX_FIX_DING_HOOK', actions: ['reply'] },
  feishu: { origin: 'https://open.feishu.cn', receiverEnv: 'LX_FIX_CHAT', actions: ['reply'] },
};
const opaque = () => randomUUID().replaceAll('-', '');
const vars = {
  LX_FIX_USER: 'operator@example.invalid',
  LX_FIX_CHAT: 'oc_' + opaque(),
  LX_FIX_DING_HOOK: 'SEC' + opaque(),
  LX_FIX_STRIPE_HOOK: 'whsec_' + opaque(),
};
const definitions = Object.entries(specs).map(([kind, spec]) => {
  const key = 'LX_FIX_' + kind.toUpperCase();
  vars[key] = (kind === 'stripe' ? 'sk_test_' : '') + opaque();
  return { driver: 'native', mode: 'production', id: 'fixture-' + kind, credentialEnv: key, kind, ...spec };
});
for (const [key, value] of Object.entries(vars)) process.env[key] = value;
const tickets = [],
  refunds = [],
  notices = [];
const failures = [];
let owner,
  bindings = [],
  wrongOrg = false,
  drop = false,
  badRefund = false;
const peer = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    const path = url.pathname;
    const send = (obj) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    const data = raw && req.headers['content-type'] === 'application/json' ? JSON.parse(raw) : null;
    if (path.startsWith('/api/v2/')) {
      assert.equal(
        req.headers.authorization,
        'Basic ' + Buffer.from(vars.LX_FIX_USER + '/token:' + vars.LX_FIX_ZENDESK).toString('base64')
      );
      if (path === '/api/v2/users/me.json') return send({ user: { id: 100 } });
      if (path === '/api/v2/tickets.json') {
        assert.equal(req.method, 'POST');
        assert.equal(data.ticket.comment.public, false);
        assert(!data.ticket.comment.body.includes('13910001111'));
        const ticket = { ...data.ticket, id: 101 + tickets.length, status: 'new' };
        tickets.push(ticket);
        if (drop) {
          req.socket.destroy();
          return;
        }
        return send({ ticket });
      }
      const number = Number(path.match(/tickets\/(\d+)\.json/)[1]);
      return send({ ticket: tickets.find((t) => t.id === number) });
    }
    if (path.startsWith('/v1/')) {
      assert.equal(req.headers.authorization, 'Bearer ' + vars.LX_FIX_STRIPE);
      if (path === '/v1/balance') return send({ livemode: false });
      if (path.startsWith('/v1/payment_intents/')) return send(charge(wrongOrg ? randomUUID() : owner));
      if (path === '/v1/refunds' && req.method === 'POST') {
        const params = new URLSearchParams(raw);
        assert.equal(params.get('payment_intent'), charge().id);
        const key = params.get('metadata[lx_job]');
        assert.equal(key, req.headers['idempotency-key']);
        assert(!refunds.some((r) => r.metadata.lx_job === key));
        const refund = {
          id: 're_' + opaque(),
          currency: 'cny',
          amount: Number(params.get('amount')),
          payment_intent: charge().id,
          metadata: { lx_job: key },
          status: 'succeeded',
        };
        refunds.push(refund);
        if (drop) {
          req.socket.destroy();
          return;
        }
        return send(refund);
      }
      if (path === '/v1/refunds') {
        assert.equal(url.searchParams.get('payment_intent'), charge().id);
        return send({ data: refunds, has_more: false });
      }
      const refund = refunds.find((r) => r.id === path.split('/').at(-1));
      return send(badRefund ? { ...refund, amount: 1 } : refund);
    }
    if (path.startsWith('/admin/api/')) {
      assert.equal(path, '/admin/api/2026-10/graphql.json');
      assert.equal(req.headers['x-shopify-access-token'], vars.LX_FIX_SHOPIFY);
      if (!data.variables) return send({ data: { shop: { id: 'gid://shopify/Shop/1' } } });
      assert.equal(data.variables.q, 'sku:LX-ARC-INK');
      return send({
        data: {
          productVariants: {
            nodes: [
              { sku: 'OTHER' },
              { sku: 'LX-ARC-INK', inventoryQuantity: 15, id: 'gid://shopify/ProductVariant/17' },
            ],
          },
        },
      });
    }
    if (path === '/v3/place/text') {
      assert.equal(url.searchParams.get('key'), vars.LX_FIX_MAPS);
      return send({ status: '1', pois: [{ name: '航站楼', id: 'POI-4', address: '咨询 13910001111' }] });
    }
    let text, kind;
    if (path === '/cgi-bin/webhook/send') {
      kind = 'wecom';
      text = data.text.content;
      assert.equal(url.searchParams.get('key'), vars.LX_FIX_WECOM);
    } else if (path === '/robot/send') {
      kind = 'dingtalk';
      text = data.text.content;
      assert.equal(url.searchParams.get('access_token'), vars.LX_FIX_DINGTALK);
      const timestamp = url.searchParams.get('timestamp');
      assert(Math.abs(Date.now() - Number(timestamp)) < 30000);
      assert.equal(
        url.searchParams.get('sign'),
        createHmac('sha256', vars.LX_FIX_DING_HOOK)
          .update(timestamp + '\n' + vars.LX_FIX_DING_HOOK)
          .digest('base64')
      );
    } else {
      assert.equal(req.headers.authorization, 'Bearer ' + vars.LX_FIX_FEISHU);
      if (path === '/open-apis/bot/v3/info') return send({ code: 0 });
      assert.equal(path, '/open-apis/im/v1/messages');
      assert.equal(url.searchParams.get('receive_id_type'), 'chat_id');
      assert.equal(data.receive_id, vars.LX_FIX_CHAT);
      assert.match(data.uuid, /^[\da-f-]{36}$/);
      kind = 'feishu';
      text = JSON.parse(data.content).text;
    }
    assert.match(text, /^Concourse 服务工单 [\da-f-]{36} 请在客服工作台核对。$/);
    notices.push(kind);
    return send(
      kind === 'feishu' ? { code: 0, data: { message_id: 'om_' + opaque() } } : { errcode: 0, errmsg: 'ok' }
    );
  } catch (e) {
    failures.push(e);
    res.writeHead(400);
    res.end();
  }
});
const charge = (org = owner) => ({
  object: 'payment_intent',
  id: 'pi_M4test',
  livemode: false,
  status: 'succeeded',
  currency: 'cny',
  amount_received: 10900,
  metadata: { lx_org: org },
});
peer.listen(0, '127.0.0.1');
await once(peer, 'listening');
const loopback = 'http://127.0.0.1:' + peer.address().port;
const f = await lab({
  prepare: async ({ partner }) => {
    const base = registry({ partner });
    return { bindings: (org) => [...base.bindings(org), ...(org === owner ? bindings : [])] };
  },
}).catch((e) => {
  peer.close();
  throw e;
});
try {
  const a = f.client(),
    b = f.client();
  await a.request('trial', {});
  await b.request('trial', {});
  owner = a.user.org;
  const op = await f.member(a, 'agent'),
    staff = await f.member(a, 'employee');
  const file = join(f.root, 'fixture.json');
  const stage = async (connectors) => {
    await writeFile(file, JSON.stringify({ [owner]: { connectors } }));
    return registry({ file }).bindings(owner);
  };
  for (const patch of [
    { origin: loopback },
    { origin: 'https://other.invalid' },
    { mode: 'production' },
    { driver: 'gateway' },
  ]) {
    await assert.rejects(stage([{ ...definitions.find((x) => x.kind === 'stripe'), ...patch }]));
  }
  bindings = (await stage(definitions)).map((b) => ({ ...b, origin: loopback }));
  const bot = bindings.find((b) => b.kind === 'wecom');
  assert.notEqual(target(bot), target({ ...bot, secret: opaque() }));
  const other = await b.request('integrations');
  assert(!JSON.stringify(other).includes('fixture-'));
  const job = async (id) =>
    eventually(async () => {
      const j = (await a.request('integrations')).jobs.find((row) => row.id === id);
      return j && !['queued', 'processing'].includes(j.status) && j;
    });
  for (const { kind, id, mode } of bindings) {
    const path = 'connectors/' + kind + '/bind';
    if (mode === 'production') await a.request(path, { revision: 0, binding: id }, 400);
    await op.request(path, { revision: 0, binding: id, confirm: true }, 403);
    const result = await a.request(path, { revision: 0, binding: id, confirm: true });
    assert.equal(result.status, ['wecom', 'dingtalk'].includes(kind) ? 'declared' : 'authenticated');
  }
  const shop = await a.request('connectors/shopify/lookup', { sku: 'LX-ARC-INK', revision: 1 });
  assert.equal(shop.qty, 15);
  const poi = await a.request('connectors/maps/lookup', { query: '航站楼', revision: 1 });
  assert(!poi.info.includes('13910001111'));
  console.log(
    'Native contracts, loopback only: 7 vendor configs, binding confirmation, Shopify SKU match, AMap redaction and target rotation passed'
  );

  async function ticket() {
    const visit = guest(f.origin, endpointMap(await a.request('studio')).web);
    await visit.start();
    await visit.ask('摄像机无法配网 13910001111');
    await visit.act('model', { sku: 'WYZE-CAM-V4' });
    await visit.act('ticket');
    const item = (await op.request('tickets')).tickets.find((t) => t.unsent);
    assert.equal(item.status, 'manual');
    return item;
  }
  const one = await ticket();
  assert.equal(tickets.length, 0);
  const forward = 'tickets/' + one.id + '/forward';
  const ack = { mode: 'production', revision: 1, kind: 'zendesk', confirm: true };
  await staff.request(forward, ack, 403);
  await b.request(forward, ack, 404);
  await op.request(forward, { ...ack, confirm: false }, 400);
  await op.request(forward, { ...ack, revision: 2 }, 409);
  const send = await op.request(forward, ack);
  await op.request(forward, ack, 409);
  const verified = await job(send.job);
  assert.equal(verified.receipt?.id, '101', verified.issue);
  assert.equal(verified.receipt.externalState, 'new');
  tickets[0].status = 'solved';
  await staff.request('tickets/' + one.id + '/refresh', {}, 403);
  await b.request('tickets/' + one.id + '/refresh', {}, 404);
  assert.equal((await op.request('tickets/' + one.id + '/refresh', {})).externalState, 'solved');
  tickets[0].status = 'open';
  assert((await a.request('jobs/' + send.job + '/reconcile', {})).receipt.reconciledAt);
  const synced = (await op.request('tickets')).tickets.find((t) => t.id === one.id);
  assert.equal(synced.result.receipt.externalState, 'open');
  assert.equal(synced.status, 'done');
  assert.equal(tickets.length, 1);
  const next = await ticket();
  drop = true;
  const missing = await op.request('tickets/' + next.id + '/forward', ack);
  const ambiguous = await job(missing.job);
  assert.equal(ambiguous.status, 'uncertain');
  drop = false;
  await a.request('jobs/' + missing.job + '/retry', {}, 409);
  await a.request('jobs/' + missing.job + '/reconcile', { externalNumber: 101 }, 502);
  await a.request('jobs/' + missing.job + '/reconcile', { externalNumber: 102 });
  assert.equal(tickets.length, 2);
  console.log(
    'Zendesk contract: unsent until confirmed by operator, private ticket, ambiguous POST held, wrong number rejected, correct number recovered without resending'
  );

  // Force one transaction abort *after* the provider accepted the send.
  // A renewed delivery would duplicate the notification.
  const transaction = f.db.tx;
  let rolledBack = 0;
  f.db.tx = (org, actor, fn) =>
    transaction(org, actor, (q) =>
      fn({
        ...q,
        run: async (sql, params) => {
          const changed = await q.run(sql, params);
          if (
            !rolledBack &&
            sql.includes('UPDATE jobs SET status=$2,receipt') &&
            params?.[2]?.status === 'acknowledged'
          ) {
            rolledBack++;
            throw Object.assign(Error('aborted receipt write in fixture'), { code: '40P01' });
          }
          return changed;
        },
      })
    );
  for (const kind of ['feishu', 'dingtalk', 'wecom']) {
    const path = 'connectors/' + kind + '/notify/ticket';
    const input = {
      confirm: true,
      revision: 1,
      mode: 'production',
      ticket: one.id,
      text: 'do not forward',
      receiver: 'arbitrary',
    };
    await a.request(path, { ...input, confirm: false }, 400);
    await op.request(path, input, 403);
    const [sent, ...duplicates] = await Promise.all(Array.from({ length: 12 }, () => a.request(path, input)));
    assert(duplicates.every((v) => v.id === sent.id));
    const receipt = (await job(sent.id)).receipt;
    assert.equal(receipt?.status, kind === 'feishu' ? 'accepted' : 'acknowledged');
    assert.equal(!!receipt.localId, kind !== 'feishu');
  }
  f.db.tx = transaction;
  assert.equal(rolledBack, 1);
  assert.equal(notices.length, 3);
  console.log(
    'Feishu, signed DingTalk and WeCom: fixed recipients, no visitor text, 36 concurrent requests, 3 notifications, response codes separate from message IDs'
  );

  const payload = JSON.stringify({
    id: 'evt_M4test',
    type: 'payment_intent.succeeded',
    livemode: false,
    data: { object: charge() },
  });
  const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret: vars.LX_FIX_STRIPE_HOOK });
  const res = await fetch(f.origin + '/hooks/stripe/' + owner, {
    method: 'POST',
    body: payload,
    headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signature },
  });
  assert.equal(res.status, 200);
  async function refund(amount) {
    const req = {
      orderId: charge().id,
      currency: 'CNY',
      amount,
      confirm: true,
      reason: '经核验测试支付',
      nonce: randomUUID(),
    };
    const result = await a.request('refunds', req);
    assert.equal((await a.request('refunds', req)).id, result.id);
    return job((await a.request('integrations')).jobs.find((j) => j.case_id === result.id).id);
  }
  wrongOrg = true;
  const denied = await refund(1500);
  assert.equal(denied.status, 'failed');
  assert.equal(refunds.length, 0);
  wrongOrg = false;
  await a.request('jobs/' + denied.id + '/retry', {});
  const recovered = await job(denied.id);
  assert.equal(recovered.status, 'succeeded', recovered.issue);
  badRefund = true;
  await a.request('jobs/' + denied.id + '/reconcile', {}, 502);
  badRefund = false;
  await a.request('jobs/' + denied.id + '/reconcile', {});
  drop = true;
  const held = await refund(2200);
  drop = false;
  assert.equal(held.status, 'uncertain');
  assert.equal((await a.request('report')).amounts.stripeRefunds, 1500);
  await a.request('jobs/' + held.id + '/retry', {}, 409);
  assert.equal((await a.request('jobs/' + held.id + '/reconcile', {})).receipt.id, refunds[1].id);
  assert.equal(refunds.length, 2);
  assert.equal((await a.request('billing')).orders.find((o) => o.id === charge().id).available, 7200);
  const { amounts } = await a.request('report');
  assert.equal(amounts.stripeReceived, 10900);
  assert.equal(amounts.stripeRefunds, 3700);
  assert.equal(amounts.actual, null);
  assert.equal(amounts.testPaid, 0);
  assert.equal(amounts.refunds, 0);
  const visible = JSON.stringify([
    await a.request('integrations'),
    await op.request('tickets'),
    await a.request('billing'),
  ]);
  for (const v of Object.values(vars)) assert(!visible.includes(v));
  if (failures.length) throw failures[0];
  console.log(
    'Stripe loopback: signed SDK webhook, tenant proof, test refund, idempotency, mismatched amount, lost ACK recovered by metadata. No external traffic or real funds.'
  );
} finally {
  peer.close();
  await f.close();
  for (const key of Object.keys(vars)) delete process.env[key];
}
