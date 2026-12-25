import { createHmac } from 'node:crypto';
import { check, redact, uuid } from './base.mjs';

// Fixed-destination webhooks do not have a read-only "test my key" endpoint.
// A successful HTTP status alone is not a message acknowledgement.
export function botSettings(row) {
  const { kind, origin, mode, secret, hook } = row;
  check(mode === 'production', 400, '企业群机器人需按实际投递环境登记。');
  if (kind === 'wecom') {
    check(origin === 'https://qyapi.weixin.qq.com' && /^[\w-]{12,128}$/.test(secret));
  } else {
    check(
      kind === 'dingtalk' &&
        origin === 'https://oapi.dingtalk.com' &&
        /^[\w-]{12,128}$/.test(secret) &&
        /^SEC\w{12,150}$/.test(hook || '')
    );
  }
}
// Only the operator-confirmed, revision-bound notice uses the server's case
// reference. A random UUID can contain a digit run that looks like a card.
// Render the template from the structured ID; never interpolate visitor text.
export const ticketNotice = id => 'Concourse 服务工单 ' + uuid(id) + ' 请在客服工作台核对。';
export function notificationText({ nonce, actor, action, revision, payload }) {
  if (!nonce?.startsWith('notice:')) return redact(payload.text).sanitized;
  const reference = uuid(payload.replyTo);
  check(actor && action === 'reply' && nonce === 'notice:' + revision + ':' + reference,
    409, '工单通知与投递记录不一致。');
  return ticketNotice(reference);
}

export async function botNotice(b, job, send, expect) {
  const { id } = job;
  let url;
  if (b.kind === 'wecom') {
    url = '/cgi-bin/webhook/send?' + new URLSearchParams({ key: b.secret });
  } else {
    const timestamp = Date.now().toString();
    const sign = createHmac('sha256', b.hook)
      .update(timestamp + '\n' + b.hook)
      .digest('base64');
    url = '/robot/send?' + new URLSearchParams({ access_token: b.secret, timestamp, sign });
  }
  const text = notificationText(job);
  expect(Buffer.byteLength(text) <= 1800, '消息长度超过机器人上限。');
  const { data } = await send(
    b,
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ msgtype: 'text', text: { content: text } }),
    },
    true
  );
  expect(Number.isInteger(data?.errcode), '未收到机器人业务状态，需在目标群核对。', true);
  expect(data.errcode === 0, '群机器人拒绝了该消息。');
  return { id, mode: b.mode, action: 'reply', status: 'acknowledged', localId: true, responseCode: 0 };
}

function validRefund(data, job, expect) {
  const { id, payload: p } = job;
  expect(
    data?.payment_intent === p.orderId &&
      data.amount === p.amount &&
      data.currency === 'cny' &&
      data.metadata?.lx_job === id &&
      /^re_[A-Za-z0-9]+$/.test(data.id),
    '支付来源、金额或退款任务号不匹配。',
    true
  );
  expect(data.status === 'succeeded', '退款请求已发出，等待平台核对。', true);
}

export async function stripeRead(b, job, key, { native, expect }) {
  expect(b.mode === 'sandbox' && /^re_[A-Za-z0-9]+$/.test(key));
  const row = await native(b, '/v1/refunds/' + key);
  expect(row.id === key, '平台退款编号不一致。', true);
  validRefund(row, job, expect);
  return { id: key, mode: b.mode, action: 'refund', status: 'verified' };
}

export async function stripeRefund(b, org, job, io) {
  const { id, payload: p } = job;
  const { native, expect, auth, send } = io;
  expect(
    b.mode === 'sandbox' &&
      /^pi_[A-Za-z0-9]+$/.test(p.orderId) &&
      p.currency === 'CNY' &&
      Number.isSafeInteger(p.amount) &&
      p.amount > 0
  );
  const payment = await native(b, '/v1/payment_intents/' + p.orderId);
  expect(
    payment.id === p.orderId &&
      payment.livemode === false &&
      payment.status === 'succeeded' &&
      payment.currency === 'cny' &&
      payment.metadata?.lx_org === org &&
      payment.amount_received >= p.amount,
    '支付来源、状态或币种未核实。'
  );
  let key;
  if (job.recoverOnly) {
    // Never re-create a refund merely because a request lost its ACK.
    const list = await native(
      b,
      '/v1/refunds?' + new URLSearchParams({ payment_intent: p.orderId, limit: '100' })
    );
    const rows = list.data?.filter((r) => r.metadata?.lx_job === id);
    expect(rows?.length === 1 && !list.has_more, '未找到唯一退款记录，请在平台人工核对。', true);
    key = rows[0].id;
  } else {
    const { data } = await send(
      b,
      '/v1/refunds',
      {
        method: 'POST',
        headers: { ...auth(b), 'Idempotency-Key': id, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          payment_intent: p.orderId,
          amount: String(p.amount),
          'metadata[lx_job]': id,
        }),
      },
      true
    );
    validRefund(data, job, expect);
    key = data.id;
  }
  return stripeRead(b, job, key, io).catch(() => expect(false, '退款单暂未完成回读，请先对账。', true));
}
