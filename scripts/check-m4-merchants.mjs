import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { generateKeyPairSync, sign, verify, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { browserLab, navigate, has, click } from './m4-browser-kit.mjs';
import { registry } from '../server/workspace/adapters.mjs';

const keys = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const merchant = keys(),
  platform = keys();
const serial = 'PUB_KEY_ID_000000000001';
const order = 'EXAMPLE_DEMO_00001',
  trade = '202610000123456789',
  amount = 12999;
const mc = '2000000012',
  appId = 'wx5555000011112222',
  aliId = '2026012345678999';
const reference = 'BAY-ORDER-A';
const references = [{ reference, order, trade, amount, currency: 'CNY' }];
const youzan = { itemNo: 'BAYM01', itemId: '42165473', skuId: '72311', reference: 'BAY-BLUE' };
const dictionary = {
  wechatpay: {
    origin: 'https://api.mch.weixin.qq.com',
    appId,
    merchantId: mc,
    serial: '0123456789ABCDEF',
    platformSerial: serial,
    references,
  },
  alipay: { origin: 'https://openapi.alipay.com', appId: aliId, references },
  youzan: { origin: 'https://open.youzanyun.com', references: [youzan] },
};
const list = Object.entries(dictionary).map(([kind, config]) => ({
  kind,
  driver: 'native',
  id: 'merchant-' + kind,
  mode: 'production',
  actions: ['lookup'],
  platformKeyEnv: 'LX_MERCHANT_PUBLIC',
  credentialEnv: kind === 'youzan' ? 'LX_MERCHANT_TOKEN' : 'LX_MERCHANT_PRIVATE',
  ...config,
}));
const vars = {
  LX_MERCHANT_PUBLIC: platform.publicKey.export({ format: 'pem', type: 'spki' }),
  LX_MERCHANT_PRIVATE: merchant.privateKey.export({ format: 'pem', type: 'pkcs8' }),
  LX_MERCHANT_TOKEN: randomUUID(),
};
Object.assign(process.env, vars);
const prior = new Set(),
  errors = [],
  counts = [];
let scenario = 'normal';
const server = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const b of req) chunks.push(b);
    const raw = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url, 'http://localhost');
    const wx = url.pathname.startsWith('/v3/pay/');
    const kind = wx ? 'wechatpay' : url.pathname === '/v3/alipay/trade/query' ? 'alipay' : 'youzan';
    counts.push(kind);
    res.setHeader('Content-Type', 'application/json');
    if (kind === 'youzan') {
      assert.equal(req.method, 'POST');
      assert.equal(url.pathname, '/api/youzan.skus.custom.get/3.0.0');
      assert(url.searchParams.get('access_token') === vars.LX_MERCHANT_TOKEN);
      assert.deepEqual(JSON.parse(raw), { channel: '1', item_id: youzan.itemId, item_no: youzan.itemNo });
      const row = {
        item_id: Number(youzan.itemId),
        sku_id: 72311,
        item_no: youzan.itemNo,
        price: '200.09',
        quantity: 7,
      };
      const skus = [{ ...row, sku_id: 12345, quantity: 60 }, row];
      if (scenario === 'duplicates') skus.push(row);
      if (scenario === 'negative') row.quantity = -1;
      if (scenario === 'changed') row.sku_id = 72111;
      res.end(JSON.stringify({ success: true, code: 200, data: { skus }, request_id: randomUUID() }));
      return;
    }
    const auth = req.headers.authorization;
    let bytes, signature, body;
    if (wx) {
      assert.equal(req.method, 'GET');
      assert.equal(req.url, '/v3/pay/transactions/out-trade-no/' + order + '?mchid=' + mc);
      const h =
        /^WECHATPAY2-SHA256-RSA2048 mchid="(\d+)",nonce_str="([a-f0-9]+)",timestamp="(\d+)",serial_no="(\w+)",signature="([^"]+)"$/.exec(
          auth
        );
      assert(h && h[1] === mc && h[4] === dictionary.wechatpay.serial);
      assert.equal(req.headers['wechatpay-serial'], serial);
      bytes = ['GET', req.url, h[3], h[2], '', ''].join('\n');
      signature = h[5];
      body = {
        appid: appId,
        mchid: mc,
        out_trade_no: order,
        transaction_id: trade,
        trade_state: 'SUCCESS',
        amount: { total: amount, currency: 'CNY' },
        payer: { openid: 'private-id' },
      };
      if (scenario === 'account') body.mchid = '2000000099';
    } else {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/v3/alipay/trade/query');
      const h = /^ALIPAY-SHA256withRSA (app_id=(\d+),nonce=[\da-f-]+,timestamp=\d+),sign=(.+)$/.exec(auth);
      assert(h && h[2] === aliId && req.headers['alipay-request-id']);
      assert.deepEqual(JSON.parse(raw), { out_trade_no: order, trade_no: trade });
      bytes = [h[1], 'POST', req.url, raw, ''].join('\n');
      signature = h[3];
      body = {
        out_trade_no: order,
        trade_no: trade,
        total_amount: '129.99',
        trade_status: 'TRADE_SUCCESS',
        buyer_user_id: 'private-id',
      };
      if (scenario === 'account') body.app_id = '2026111198761234';
    }
    assert(verify('RSA-SHA256', Buffer.from(bytes), merchant.publicKey, Buffer.from(signature, 'base64')));
    assert(!prior.has(signature));
    prior.add(signature);
    if (scenario === 'currency') {
      if (wx) body.amount.currency = 'USD';
      else body.pay_currency = 'USD';
    }
    if (scenario === 'amount') {
      if (wx) body.amount.total++;
      else body.total_amount = '129.999';
    }
    if (scenario === 'order') body.out_trade_no = 'EXAMPLE_OTHER_ORDER';
    if (scenario === 'trade') body[wx ? 'transaction_id' : 'trade_no'] = '111111111';
    if (scenario === 'unknown') body[wx ? 'trade_state' : 'trade_status'] = 'MISSING';
    const time = Date.now() - (scenario === 'old' ? 420000 : 0);
    const ts = wx ? Math.floor(time / 1000) : time;
    const nonce = randomUUID();
    const data = JSON.stringify(body);
    const sig = sign('RSA-SHA256', Buffer.from([ts, nonce, data, ''].join('\n')), platform.privateKey);
    res.setHeader(kind + '-timestamp', String(ts));
    res.setHeader(kind + '-nonce', nonce);
    if (wx) res.setHeader('Wechatpay-Serial', scenario === 'rotated' ? 'SOME_OTHER_ID' : serial);
    if (scenario !== 'missing') res.setHeader(kind + '-signature', sig.toString('base64'));
    res.end(scenario === 'modified' ? data + ' ' : data);
  } catch (e) {
    errors.push(e.message.slice(0, 44));
    res.writeHead(500);
    res.end('{}');
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const loop = 'http://127.0.0.1:' + server.address().port;
let owner,
  bindings = [];
try {
  await browserLab(
    async ({ f, page }) => {
      const a = f.client(),
        b = f.client();
      await a.request('trial', {});
      await b.request('trial', {});
      owner = a.user.org;
      const ops = await f.member(a, 'ops');
      const file = join(f.root, 'merchants.json');
      const stage = async (connectors) => {
        await writeFile(file, JSON.stringify({ [owner]: { connectors } }));
        return registry({ file }).bindings(owner);
      };
      for (const patch of [
        { mode: 'sandbox' },
        { origin: 'https://example.org' },
        { actions: ['refund'] },
        { references: [...references, ...references] },
        { platformKeyEnv: 'LX_MERCHANT_PRIVATE' },
        { references: [{ ...references[0], currency: 'USD' }] },
      ])
        await assert.rejects(stage([{ ...list[0], ...patch }]));
      // Only the isolated test fixture overrides the transport destination.
      bindings = (await stage(list)).map((b) => ({ ...b, origin: loop }));
      for (const { id, kind } of bindings) {
        const action = 'connectors/' + kind;
        await b.request(action + '/bind', { revision: 0, binding: id, confirm: true }, 404);
        await a.request(action + '/bind', { revision: 0, binding: id }, 400);
        const before = counts.length;
        assert.equal(
          (await a.request(action + '/bind', { revision: 0, binding: id, confirm: true })).status,
          'declared'
        );
        const input = { query: kind === 'youzan' ? youzan.reference : reference, revision: 1, confirm: true };
        await a.request(action + '/lookup', { ...input, confirm: false }, 400);
        await a.request(action + '/lookup', { ...input, query: 'UNREGISTERED' }, 404);
        if (kind !== 'youzan') await ops.request(action + '/lookup', input, 403);
        await a.request(action + '/import', input, 400);
        assert.equal(counts.length, before);
        const run = (code = 200) => a.request(action + '/lookup', input, code);
        scenario = 'normal';
        const result = await run();
        assert.match(result.receipt, /^CHK-[\da-f]{20}$/);
        const raw = JSON.stringify([result, await a.request('integrations')]);
        for (const value of [
          'private-id',
          vars.LX_MERCHANT_TOKEN,
          trade,
          order,
          appId,
          aliId,
          'BEGIN PRIVATE KEY',
        ])
          assert(!raw.includes(value));
        if (kind === 'youzan') {
          assert.equal(result.qty, 7);
          assert.equal(result.price, 20009);
          for (scenario of ['duplicates', 'negative', 'changed']) await run(502);
        } else {
          assert.equal(result.amount, amount);
          assert.equal(result.currency, 'CNY');
          for (scenario of [
            'missing',
            'modified',
            'account',
            'old',
            'amount',
            'currency',
            'order',
            'trade',
            'unknown',
            ...(kind === 'wechatpay' ? ['rotated'] : []),
          ])
            await run(502);
        }
      }
      assert.deepEqual(errors, []);
      assert.equal((await a.request('billing')).orders.length, 0);
      scenario = 'normal';
      const admin = await page('reconciliation');
      const [name, value] = a.headers().cookie.split('=');
      await admin.context().addCookies([{ name, value, url: f.origin, httpOnly: true }]);
      await admin.goto(f.origin);
      await navigate(admin, 'integrations');
      await click(admin, /支付宝/);
      await admin.getByPlaceholder('请输入管理员登记的内部编号').fill(reference);
      await admin.getByLabel(/确认向正式商户/).check();
      await click(admin, '查询外部系统');
      await has(admin, /平台签名及原单匹配/);
      assert(!String(await admin.locator('body').innerText()).includes(trade));
      await admin.close();
      const changed = list.map((l) => (l.kind !== 'wechatpay' ? l : { ...l, merchantId: '2000000134' }));
      bindings = (await stage(changed)).map((b) => ({ ...b, origin: loop }));
      await a.request('connectors/wechatpay/lookup', { revision: 1, query: reference, confirm: true }, 409);
      console.log(
        'Local provider contracts only: WeChat Pay v3, Alipay v3 and Youzan. ' +
          counts.length +
          ' loopback queries. Signed/raw response and account/order/amount/TTL mismatches denied, admin scope, duplicate SKU, UI, no contact data and zero ledger writes.'
      );
    },
    {
      prepare: async ({ partner }) => {
        const base = registry({ partner });
        return { bindings: (org) => [...base.bindings(org), ...(org === owner ? bindings : [])] };
      },
    }
  );
} finally {
  server.close();
  for (const k of Object.keys(vars)) delete process.env[k];
}
