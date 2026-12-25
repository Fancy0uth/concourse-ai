import { createPrivateKey, createPublicKey, randomUUID, randomBytes, sign, verify } from 'node:crypto';
import { check, str, digest, integer, Problem } from './base.mjs';

const endpoints = {
  wechatpay: 'https://api.mch.weixin.qq.com',
  alipay: 'https://openapi.alipay.com',
  youzan: 'https://open.youzanyun.com',
};
const safe = (v, pattern, max = 64) => {
  const s = str(v, max);
  check(pattern.test(s), 400, '请核对商户的授权映射。');
  return s;
};
const number = (v) => safe(v, /^\d{1,36}$/);
const ref = (v) => safe(v, /^[A-Z][A-Z0-9_-]{1,46}$/);
const decimal = (v) => {
  if (typeof v !== 'string' || !/^\d{1,10}(\.\d{1,2})?$/.test(v)) return -1;
  const [major, fraction = ''] = v.split('.');
  return Number(major) * 100 + Number(fraction.padEnd(2, '0'));
};
const ensure = (ok, reason = '商户回查与授权记录不一致。') => check(ok, 502, reason);

export function merchantSettings(spec, row) {
  check(
    spec.mode === 'production' && row.origin === endpoints[row.kind],
    400,
    '原生只读连接仅接受对应厂商正式域名。'
  );
  const inventory = row.kind === 'youzan';
  const entries = spec.references;
  check(
    Array.isArray(entries) && entries.length && entries.length <= 5000,
    400,
    '请登记允许查询的业务编号。'
  );
  const routes = entries.map((item) => {
    const reference = ref(item?.reference);
    if (inventory)
      return {
        reference,
        itemNo: safe(item.itemNo, /^[a-zA-Z0-9_-]{1,64}$/),
        itemId: number(item.itemId),
        skuId: number(item.skuId),
      };
    check(item.currency === 'CNY', 400, '只支持人民币交易核对。');
    return {
      reference,
      order: safe(item.order, /^[A-Za-z0-9_-]{6,32}$/),
      trade: number(item.trade),
      amount: integer(item.amount, 1, 1e9),
    };
  });
  for (const field of inventory ? ['reference', 'skuId'] : ['reference', 'order', 'trade'])
    check(
      new Set(routes.map((r) => (inventory && field === 'skuId' ? r.itemId + ':' + r.skuId : r[field])))
        .size === routes.length,
      400,
      '业务编号或映射重复。'
    );
  row.refs = new Map(routes.map((r) => [r.reference, r]));
  if (!inventory) {
    const wx = row.kind === 'wechatpay';
    row.app = wx ? safe(spec.appId, /^wx[\da-zA-Z]{14,30}$/) : safe(spec.appId, /^\d{16}$/);
    if (wx) {
      row.merchant = number(spec.merchantId);
      row.serial = safe(spec.serial, /^[A-F0-9]{8,64}$/);
      row.platform = safe(spec.platformSerial, /^(PUB_KEY_ID_\d{8,48}|[A-F0-9]{8,64})$/);
    }
    try {
      const pem = process.env[safe(spec.platformKeyEnv, /^[A-Z][A-Z0-9_]+$/)];
      check(/^-----BEGIN PUBLIC KEY-----/.test(pem || ''));
      row.signer = createPrivateKey(row.secret);
      row.verifier = createPublicKey(pem);
      for (const key of [row.signer, row.verifier])
        check(key.asymmetricKeyType === 'rsa' && key.asymmetricKeyDetails.modulusLength >= 2048);
      check(!createPublicKey(row.signer).equals(row.verifier));
      delete row.secret;
    } catch {
      throw new Problem(400, '请核对商户私钥和平台公钥的服务端引用。');
    }
  }
  // Routing changes invalidate the binding. Neither purchase identifiers
  // nor merchant credentials are returned to callers or logged.
  row.readScope = digest(JSON.stringify([row.app, row.merchant, row.platform, routes]));
}
function matchSignature(binding, response) {
  const { raw, headers } = response;
  const wx = binding.kind === 'wechatpay';
  const value = (suffix) => headers.get(binding.kind + '-' + suffix);
  const timestamp = value('timestamp'),
    nonce = value('nonce'),
    signature = value('signature');
  const millis = Number(timestamp) * (wx ? 1000 : 1);
  ensure(
    /^\d+$/.test(timestamp || '') && Number.isSafeInteger(millis) && Math.abs(Date.now() - millis) < 300000,
    '回查响应已过期或缺少时间戳。'
  );
  if (wx) ensure(value('serial') === binding.platform, '微信支付平台公钥编号不符。');
  ensure(
    nonce &&
      nonce.length <= 128 &&
      signature &&
      signature.length <= 2048 &&
      /^[a-zA-Z0-9+/]+={0,2}$/.test(signature),
    '商户回查缺少完整签名。'
  );
  const signed = Buffer.concat([Buffer.from(timestamp + '\n' + nonce + '\n'), raw, Buffer.from('\n')]);
  ensure(
    verify('RSA-SHA256', signed, binding.verifier, Buffer.from(signature, 'base64')),
    '平台回查签名未通过。'
  );
}
const wxStates = {
  SUCCESS: '支付成功',
  REFUND: '转入退款',
  NOTPAY: '未支付',
  CLOSED: '已关闭',
  REVOKED: '已撤销',
  USERPAYING: '支付中',
  PAYERROR: '支付失败',
};
const aliStates = {
  WAIT_BUYER_PAY: '等待付款',
  TRADE_CLOSED: '已关闭',
  TRADE_SUCCESS: '交易成功',
  TRADE_FINISHED: '交易结束',
};
async function payment(b, record, send) {
  const wx = b.kind === 'wechatpay';
  const path = wx
    ? '/v3/pay/transactions/out-trade-no/' + record.order + '?mchid=' + b.merchant
    : '/v3/alipay/trade/query';
  const method = wx ? 'GET' : 'POST';
  const nonce = wx ? randomBytes(16).toString('hex') : randomUUID();
  const timestamp = wx ? Math.floor(Date.now() / 1000) : Date.now();
  const body = wx ? '' : JSON.stringify({ out_trade_no: record.order, trade_no: record.trade });
  const auth = wx ? null : 'app_id=' + b.app + ',nonce=' + nonce + ',timestamp=' + timestamp;
  const parts = wx ? [method, path, timestamp, nonce, body] : [auth, method, path, body];
  const signature = sign('RSA-SHA256', Buffer.from(parts.join('\n') + '\n'), b.signer).toString('base64');
  const authorization = wx
    ? `WECHATPAY2-SHA256-RSA2048 mchid="${b.merchant}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${b.serial}",signature="${signature}"`
    : 'ALIPAY-SHA256withRSA ' + auth + ',sign=' + signature;
  const response = await send(b, path, {
    method,
    headers: {
      Accept: 'application/json',
      Authorization: authorization,
      ...(wx
        ? { 'Wechatpay-Serial': b.platform }
        : { 'Content-Type': 'application/json', 'alipay-request-id': randomUUID() }),
    },
    ...(!wx ? { body } : {}),
  });
  matchSignature(b, response);
  const data = response.data;
  ensure(
    data && data.out_trade_no === record.order && (wx ? data.transaction_id : data.trade_no) === record.trade
  );
  if (wx) ensure(data.mchid === b.merchant && data.appid === b.app && data.amount?.currency === 'CNY');
  else
    ensure(
      [data.pay_currency, data.trans_currency, data.settle_currency].every((x) => x == null || x === 'CNY') &&
        (!data.app_id || data.app_id === b.app)
    );
  const amount = wx ? data.amount.total : decimal(data.total_amount);
  ensure(amount === record.amount, '回查金额不符，未更新任何账务。');
  const states = wx ? wxStates : aliStates;
  const status = wx ? data.trade_state : data.trade_status;
  ensure(typeof status === 'string' && Object.hasOwn(states, status), '交易状态尚未识别。');
  return {
    status,
    amount,
    currency: 'CNY',
    info: states[status] + ' · ¥' + (amount / 100).toFixed(2) + ' · 平台签名及原单匹配，仅供核对。',
  };
}
async function inventory(b, record, send) {
  const path = '/api/youzan.skus.custom.get/3.0.0?access_token=' + encodeURIComponent(b.secret);
  const { data: r } = await send(b, path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel: '1', item_id: record.itemId, item_no: record.itemNo }),
  });
  ensure(
    r?.success === true && r.code === 200 && r.request_id && Array.isArray(r.data?.skus),
    '有赞未返回有效授权数据。'
  );
  const results = r.data.skus.filter(
    (i) =>
      i.item_no === record.itemNo && String(i.item_id) === record.itemId && String(i.sku_id) === record.skuId
  );
  ensure(results.length === 1, '未找到唯一匹配的有赞规格。');
  const { quantity, price } = results[0],
    cents = decimal(price);
  ensure(Number.isSafeInteger(quantity) && quantity >= 0 && cents >= 0, '有赞库存或价格格式不正确。');
  return {
    qty: quantity,
    price: cents,
    currency: 'CNY',
    info: '有赞规格 · 库存 ' + quantity + ' · ¥' + (cents / 100).toFixed(2) + ' · 仅供核对。',
  };
}
export async function merchantRead(b, reference, send) {
  const record = b.refs.get(ref(reference));
  check(record, 404, '没有已登记的查询编号。');
  const snapshot = await (b.kind === 'youzan' ? inventory(b, record, send) : payment(b, record, send));
  const at = new Date().toISOString();
  const receipt = 'CHK-' + digest(JSON.stringify([b.readScope, record.reference, snapshot, at])).slice(0, 20);
  return { ...snapshot, verifiedAt: at, receipt };
}
