import { calendarSettings, bookCalendar, verifyCalendar } from './calendar.mjs';
import { RemoteFailure } from './remote-failure.mjs';
export { RemoteFailure };
import { botSettings, botNotice, notificationText, stripeRead, stripeRefund } from './providers.mjs';
import { directorySettings, directoryRead, openDirectory } from './directory-read.mjs';
import { merchantSettings, merchantRead } from './merchant-read.mjs';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { check, clean, Problem, str } from './base.mjs';
import { sign, namespace, unix, valid } from './signing.mjs';

export const directory = {
  gitea: ['Gitea 工单', ['ticket']],
  zendesk: ['Zendesk', ['ticket']],
  erp: ['ERP / POS', ['lookup', 'order', 'refund']],
  shopify: ['Shopify', ['lookup']],
  youzan: ['有赞', ['lookup']],
  stripe: ['Stripe', ['refund']],
  wechatpay: ['微信支付', ['lookup']],
  alipay: ['支付宝', ['lookup']],
  message: ['消息网关', ['reply']],
  feishu: ['飞书', ['reply']],
  wecom: ['企业微信', ['reply']],
  dingtalk: ['钉钉', ['reply']],
  crm: ['客户关系管理', ['lead', 'archive']],
  phone: ['电话与预约', ['book', 'sms']],
  maps: ['地图', ['lookup']],
  pms: ['酒店 PMS', ['lookup']],
  his: ['医院行政服务', ['lookup']],
};
const scope = (b) => directory[b.kind][1];
const placeholder = (kind, id, origin, secret, mode) => ({
  id,
  kind,
  origin,
  secret,
  mode,
  driver: 'gateway',
  actions: directory[kind][1],
  auto: false,
});

function fixedOrigin(value) {
  const parsed = new URL(value);
  check(
    parsed.protocol === 'https:' && parsed.origin === value && !parsed.username && !parsed.password,
    400,
    '外部连接器必须使用预先授权的 HTTPS 来源。'
  );
  return value;
}
function approved(spec) {
  const { kind, id, driver } = spec;
  check(Object.hasOwn(directory, kind) && /^[a-z][a-z0-9-]{2,36}$/.test(id), 400, '无效的连接器目录。');
  const origin = fixedOrigin(spec.origin);
  const secret = openDirectory(spec) ? undefined : process.env[spec.credentialEnv];
  check(
    openDirectory(spec) || (/^[A-Z][A-Z_0-9]+$/.test(spec.credentialEnv) && secret?.length >= 12),
    400,
    '连接器缺少服务端凭据。'
  );
  check(['sandbox', 'production'].includes(spec.mode), 400, '连接器环境必须明确。');
  check(['gateway', 'native'].includes(driver), 400, '未知的连接方式。');
  check(kind !== 'stripe' || driver === 'native', 400, 'Stripe 仅可使用原生测试连接。');
  check(kind !== 'phone' || spec.mode === 'sandbox', 400, '电话预约和短信仅支持沙盒。');
  const row = { ...placeholder(kind, id, origin, secret, spec.mode), driver };
  if (spec.hookEnv) {
    check(
      /^[A-Z][A-Z_0-9]+$/.test(spec.hookEnv) && process.env[spec.hookEnv]?.length >= 12,
      400,
      '缺少签名凭据。'
    );
    row.hook = process.env[spec.hookEnv];
  }
  check(
    Array.isArray(spec.actions) && spec.actions.length && spec.actions.every((a) => scope(row).includes(a)),
    400,
    '连接器授权范围不正确。'
  );
  row.actions = spec.actions;
  if (driver === 'native') {
    if (['wechatpay', 'alipay', 'youzan'].includes(kind)) merchantSettings(spec, row);
    else if (['his', 'pms'].includes(kind)) directorySettings(spec, row);
    else if (kind === 'phone') calendarSettings(spec, row);
    else if (kind === 'zendesk') {
      check(
        /^https:\/\/[a-z0-9-]+\.zendesk\.com$/.test(origin) && !!spec.agentEnv && !!process.env[spec.agentEnv]
      );
      row.account = process.env[spec.agentEnv];
    } else if (kind === 'shopify') {
      check(
        /^https:\/\/[a-z0-9-]+\.myshopify\.com$/.test(origin) &&
          /^20\d\d-(01|04|07|10)$/.test(spec.apiVersion)
      );
      row.apiVersion = spec.apiVersion;
    } else if (kind === 'stripe') {
      check(
        origin === 'https://api.stripe.com' &&
          spec.mode === 'sandbox' &&
          /^(sk|rk)_test_/.test(secret) &&
          row.hook?.startsWith('whsec_'),
        400,
        'Stripe 仅可配置测试密钥及其 Webhook 签名密钥。'
      );
    } else if (kind === 'gitea') {
      check(/^\/repos\/[\w.-]+\/[\w.-]+$/.test(spec.repository) && !spec.repository.includes('..'));
      row.repo = spec.repository;
    } else if (kind === 'maps') check(origin === 'https://restapi.amap.com');
    else if (kind === 'feishu') {
      check(origin === 'https://open.feishu.cn' && spec.receiverEnv && !!process.env[spec.receiverEnv]);
      row.receiver = process.env[spec.receiverEnv];
    } else if (['wecom', 'dingtalk'].includes(kind)) botSettings(row);
    else throw new Error('此系统需要配置经过授权的签名网关。');
  }
  return row;
}

export function registry({ partner, desk, erp, calendar, file }) {
  const config = file ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const entries = new Map();
  const calendarPaths = new Set();
  for (const [org, spec] of Object.entries(config)) {
    check(/^[\da-f-]{36}$/.test(org));
    const definitions = (spec.connectors || []).map(approved);
    check(
      new Set(definitions.map((d) => d.id)).size === definitions.length &&
        definitions.every((d) => !d.id.startsWith('lab-'))
    );
    for (const b of definitions.filter((item) => item.calendarPath)) {
      const key = (b.origin + b.calendarPath).toLowerCase();
      check(!calendarPaths.has(key), 400, '不同空间或绑定不能共用同一个预约日历。');
      calendarPaths.add(key);
    }
    const sources = (spec.sources || []).map((row) => {
      const url = new URL(row.url);
      check(
        url.protocol === 'https:' &&
          !url.username &&
          !url.password &&
          !url.search &&
          !url.hash &&
          /^[a-z0-9-]+$/.test(row.id)
      );
      return { id: row.id, label: clean(row.label, 80), url: url.href };
    });
    entries.set(org, { definitions, sources });
  }
  const bindings = (org) => {
    const list = [...(entries.get(org)?.definitions || [])];
    if (desk)
      list.push({
        id: 'lab-gitea',
        kind: 'gitea',
        driver: 'native',
        mode: 'local',
        auto: true,
        secret: desk.token,
        origin: desk.origin,
        repo: desk.repo(org),
        actions: ['ticket'],
        provision: () => desk.provision(org),
      });
    if (erp)
      list.push({
        id: 'lab-tryton',
        kind: 'erp',
        driver: 'native',
        mode: 'sandbox',
        auto: true,
        lab: true,
        actions: ['lookup', 'order', 'refund'],
        run: (data) => erp.run(org, data),
      });
    if (erp)
      list.push({
        id: 'lab-contacts',
        kind: 'crm',
        driver: 'native',
        mode: 'sandbox',
        auto: false,
        lab: true,
        actions: ['lead', 'archive'],
        run: (data) => erp.run(org, data),
      });
    if (calendar) {
      const notification =
        partner && placeholder('phone', 'lab-phone', partner.site, namespace(partner.master, org), 'sandbox');
      list.push({
        ...calendar.forTenant(org),
        id: 'lab-radicale',
        kind: 'phone',
        mode: 'sandbox',
        driver: 'native',
        lab: true,
        auto: true,
        actions: notification ? ['book', 'sms'] : ['book'],
        notification,
      });
    }
    if (partner) {
      for (const kind of [
        'erp',
        'crm',
        'message',
        'phone',
        'maps',
        'pms',
        'his',
        'wechatpay',
        'alipay',
        'youzan',
        'wecom',
        'feishu',
        'dingtalk',
      ]) {
        const row = placeholder(kind, 'lab-' + kind, partner.site, namespace(partner.master, org), 'sandbox');
        row.auto = kind === 'erp' ? !erp : kind === 'message' || (kind === 'phone' && !calendar);
        row.lab = true;
        list.push(row);
      }
    }
    return list;
  };
  return {
    bindings,
    sources: (org) => [
      ...(entries.get(org)?.sources || []),
      ...(partner ? [{ id: 'lab-guide', label: '演示商城 · 航站楼寄送', url: partner.site + '/guide' }] : []),
    ],
  };
}

const expect = (test, reason = '回执字段缺失或不匹配。', unsettled = false) => {
  if (!test) throw new RemoteFailure(reason, false, unsettled);
};
async function send(b, path, options = {}, ambiguous = false) {
  let response;
  try {
    response = await fetch(b.origin + path, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(9000),
    });
  } catch {
    throw new RemoteFailure('未收到外部响应。', !ambiguous, ambiguous);
  }
  if (!response.ok) {
    const status = response.status;
    await response.body?.cancel();
    if (status === 429 && b.readScope) {
      const raw = response.headers.get('retry-after') || '';
      const delay = /^\d+$/.test(raw) ? Number(raw) : Math.ceil((Date.parse(raw) - Date.now()) / 1000);
      const hint =
        Number.isSafeInteger(delay) && delay > 0 ? '至少 ' + delay + ' 秒后再试。' : '请稍后再试。';
      throw new RemoteFailure('外部只读接口限流（HTTP 429）。' + hint);
    }
    const reason = [401, 403].includes(status)
      ? '凭据或授权范围未通过验证。'
      : '外部返回 HTTP ' + status + '。';
    throw new RemoteFailure(
      reason,
      [408, 429, 500, 502, 503, 504].includes(status) && !ambiguous,
      ambiguous && (status >= 500 || [408, 409, 425, 429].includes(status))
    );
  }
  try {
    const parts = [];
    let n = 0;
    for await (const part of response.body) {
      n += part.length;
      if (n > 524288) throw new Error();
      parts.push(part);
    }
    const raw = Buffer.concat(parts);
    return { headers: response.headers, raw, data: JSON.parse(raw.toString('utf8')) };
  } catch {
    throw new RemoteFailure('外部响应格式无效。', false, ambiguous);
  }
}

export async function gateway(b, org, action, payload = {}, id = randomUUID()) {
  const writing = !['verify', 'lookup', 'read'].includes(action);
  const raw = JSON.stringify({ id, action, payload });
  const time = unix();
  const {
    headers,
    data,
    raw: bytes,
  } = await send(
    b,
    '/gateway/' + org + '/' + b.kind,
    {
      method: 'POST',
      body: raw,
      headers: {
        'Content-Type': 'application/json',
        'X-LX-Time': time,
        'Idempotency-Key': id,
        'X-LX-Signature': sign(b.secret, 'command/' + org + '/' + b.kind, time, raw),
      },
    },
    writing
  );
  expect(
    valid(
      b.secret,
      'receipt/' + org + '/' + b.kind,
      headers.get('x-lx-time'),
      bytes,
      headers.get('x-lx-signature')
    ),
    '未通过外部回执签名校验。',
    writing
  );
  expect(data?.org === org && data.id === id && data.kind === b.kind, '网关回执归属不符。', writing);
  // Retrying a write requires an authenticated, operation-specific refusal.
  // HTTP 5xx by itself says nothing about whether the peer committed.
  if (
    writing &&
    data.action === action &&
    data.mode === b.mode &&
    data.status === 'rejected' &&
    data.committed === false
  )
    throw new RemoteFailure('网关确认本次未写入。', data.retryable === true);
  return data;
}

function auth(b) {
  if (b.kind === 'gitea') return { Authorization: 'token ' + b.secret };
  if (b.kind === 'zendesk')
    return { Authorization: 'Basic ' + Buffer.from(b.account + '/token:' + b.secret).toString('base64') };
  if (b.kind === 'shopify') return { 'X-Shopify-Access-Token': b.secret };
  return { Authorization: 'Bearer ' + b.secret };
}
async function native(b, path, body, ambiguous = false) {
  const headers = auth(b);
  if (body) headers['Content-Type'] = 'application/json';
  return (
    await send(
      b,
      path,
      { headers, method: body ? 'POST' : 'GET', body: body && JSON.stringify(body) },
      ambiguous
    )
  ).data;
}
async function shopify(b, query, variables) {
  const r = await native(b, '/admin/api/' + b.apiVersion + '/graphql.json', { query, variables });
  expect(!r.errors?.length && r.data, 'Shopify 未授权该查询。');
  return r.data;
}

export async function verify(b, org) {
  if (b.driver === 'gateway') {
    const r = await gateway(b, org, 'verify');
    expect(
      r.mode === b.mode && Array.isArray(r.actions) && b.actions.every((key) => r.actions.includes(key)),
      '网关环境或授权范围不符。'
    );
    return { status: 'authorized', detail: '签名已验证，网关已返回授权操作范围。' };
  }
  switch (b.kind) {
    case 'phone':
      await verifyCalendar(b);
      if (b.notification) await verify(b.notification, org);
      return {
        status: 'authenticated',
        detail:
          'CalDAV 日历已认证并核对近期忙闲。' +
          (b.notification ? '测试短信使用本机签名网关。' : '未启用短信。'),
      };
    case 'pms':
    case 'his':
      return {
        status: 'declared',
        detail: '已检查设施目录的配置与编号范围。实际连通性请以管理员只读核对为准。',
      };
    case 'youzan':
    case 'wechatpay':
    case 'alipay':
      return {
        status: 'declared',
        detail: '已检查服务端配置和查询范围。请使用授权编号读取一笔并核对结果。此操作不记账。',
      };
    case 'crm': {
      const r = await b.run({ op: 'verify' });
      expect(r.company && r.currency === 'CNY');
      return { status: 'authorized', detail: 'Tryton 7.8 已核对当前团队账套。仅同步匿名线索编号与意向。' };
    }
    case 'erp': {
      const r = await b.run({ op: 'verify' });
      expect(r.company && r.currency === 'CNY' && r.products > 0);
      return {
        status: 'authorized',
        detail: 'Tryton 7.8 已核对本空间的公司、人民币账套及 ' + r.products + ' 个商品规格。',
      };
    }
    case 'gitea': {
      if (b.provision) await b.provision();
      const repo = await native(b, '/api/v1' + b.repo);
      expect(repo.private && repo.has_issues && repo.permissions?.push, '需要可写、已开启工单的私有库。');
      return { status: 'authorized', detail: '已核对私有库、写权限与工单功能。' };
    }
    case 'wecom':
    case 'dingtalk':
      return {
        status: 'declared',
        detail: '已核对官方域名和配置格式。群机器人凭据需在明确授权的消息投递后核验。',
      };
    case 'zendesk':
      expect((await native(b, '/api/v2/users/me.json')).user?.id);
      break;
    case 'stripe':
      expect((await native(b, '/v1/balance')).livemode === false);
      break;
    case 'shopify':
      expect((await shopify(b, '{shop{id} productVariants(first:1){nodes{sku}}}')).shop?.id);
      break;
    case 'maps':
      await lookup(b, org, { query: '首都机场' });
      break;
    case 'feishu':
      expect((await native(b, '/open-apis/bot/v3/info')).code === 0);
      break;
    default:
      throw new RemoteFailure('尚未支持凭据校验。');
  }
  return { status: 'authenticated', detail: '读取身份或测试资源成功，写入权限需由业务回执确认。' };
}

export async function lookup(b, org, payload) {
  expect(b.actions.includes('lookup'), '此连接没有查询授权。');
  if (b.driver === 'native' && ['his', 'pms'].includes(b.kind))
    return directoryRead(b, org, payload.query, send);
  if (b.driver === 'native' && b.readScope) return merchantRead(b, payload.query, send);
  if (b.driver === 'gateway') {
    const r = await gateway(b, org, 'lookup', payload);
    expect(r.receipt && r.action === 'lookup' && r.mode === b.mode);
    if (b.kind === 'erp') {
      expect(
        r.sku === payload.sku &&
          r.size === payload.size &&
          Number.isSafeInteger(r.qty) &&
          r.qty >= 0 &&
          r.qty <= 100000 &&
          Number.isSafeInteger(r.price) &&
          r.price >= 100 &&
          r.price <= 100000000 &&
          r.currency === 'CNY'
      );
      return {
        sku: r.sku,
        size: r.size,
        qty: r.qty,
        price: r.price,
        currency: 'CNY',
        receipt: str(r.receipt, 120),
      };
    }
    return { info: clean(r.info, 350), receipt: str(r.receipt, 120) };
  }
  if (b.kind === 'erp') {
    const r = await b.run({ op: 'lookup', payload });
    expect(
      r.sku === payload.sku &&
        r.size === payload.size &&
        r.currency === 'CNY' &&
        Number.isSafeInteger(r.qty) &&
        r.qty >= 0 &&
        Number.isSafeInteger(r.price) &&
        r.price > 0 &&
        r.receipt
    );
    return r;
  }
  if (b.kind === 'shopify') {
    expect(/^[\w.-]{1,64}$/.test(payload.sku));
    const data = await shopify(
      b,
      'query Stock($q:String!){productVariants(first:10,query:$q){nodes{id sku title price inventoryQuantity}}}',
      { q: 'sku:' + payload.sku }
    );
    const item = data.productVariants.nodes.find((i) => i.sku === payload.sku);
    expect(item && Number.isInteger(item.inventoryQuantity), '没有可读的指定 SKU。');
    return {
      receipt: item.id,
      sku: item.sku,
      qty: item.inventoryQuantity,
      info: '可售数量 ' + item.inventoryQuantity,
    };
  }
  if (b.kind === 'maps') {
    const qs = new URLSearchParams({
      key: b.secret,
      keywords: payload.query,
      offset: '3',
      page: '1',
      extensions: 'base',
    });
    const { data } = await send(b, '/v3/place/text?' + qs);
    expect(data.status === '1' && data.pois?.[0]?.id, '未找到地点或地图授权未通过。');
    return { receipt: data.pois[0].id, info: clean(data.pois[0].name + ' ' + data.pois[0].address, 350) };
  }
  throw new RemoteFailure('该连接不支持直接查询。');
}

export const canRecover = (b) =>
  b?.driver === 'gateway' || ['gitea', 'erp', 'crm', 'stripe', 'zendesk', 'phone'].includes(b?.kind);

// Keep the provider's workflow separate from internal resolution. Neither
// comments nor arbitrary custom fields belong in a customer-visible receipt.
function ticketState(kind, item) {
  const state = kind === 'gitea' ? item.state : item.status;
  const values =
    kind === 'gitea' ? ['open', 'closed'] : ['new', 'open', 'pending', 'hold', 'solved', 'closed'];
  return { provider: kind, externalState: values.includes(state) ? state : 'unknown' };
}

export async function dispatch(b, org, job) {
  const { action, payload: p, id } = job;
  expect(!job.recoverOnly || canRecover(b), '该平台需按单号人工核对。');
  expect(b.actions.includes(action), '已撤销该操作权限。');
  if (b.driver === 'gateway') {
    const r = job.recoverOnly ? await gateway(b, org, 'read', {}, id) : await gateway(b, org, action, p, id);
    const accepted = (match) => expect(match, '网关回执不匹配，请先只读核对。', true);
    accepted(
      r.action === action &&
        r.mode === b.mode &&
        r.status === 'accepted' &&
        typeof r.receipt === 'string' &&
        /^[\w.:-]{1,120}$/.test(r.receipt)
    );
    if (['refund', 'order'].includes(action))
      accepted(r.orderId === p.orderId && r.amount === p.amount && r.currency === p.currency);
    if (b.kind === 'crm')
      accepted(r.reference === p.reference && r.purpose === p.purpose && r.active === (action === 'lead'));
    if (action === 'reply') accepted(r.replyTo === p.replyTo);
    if (['book', 'sms'].includes(action)) accepted(r.reference === p.reference);
    const accounting = ['refund', 'order'].includes(action)
      ? { orderId: p.orderId, amount: p.amount, currency: p.currency }
      : {};
    return { id: r.receipt, mode: b.mode, action, status: 'accepted', ...accounting };
  }
  if (b.kind === 'phone') {
    expect(b.mode === 'sandbox' && b.calendarPath);
    if (action === 'sms') {
      expect(b.notification?.driver === 'gateway' && b.lab && b.notification.mode === 'sandbox');
      return dispatch(b.notification, org, job);
    }
    expect(action === 'book');
    return bookCalendar(b, p, job.recoverOnly);
  }
  if (b.kind === 'crm') {
    expect(b.mode === 'sandbox' && ['lead', 'archive'].includes(action));
    const r = await b.run({ op: job.recoverOnly ? 'read' : 'post', action, id, payload: p }).catch(() => {
      throw new RemoteFailure('需核对客户档案是否已写入。', false, true);
    });
    expect(
      /^TRYTON-PARTY-\d+$/.test(r.id) &&
        r.reference === p.reference &&
        r.purpose === p.purpose &&
        r.job === id &&
        r.action === action &&
        r.active === (action === 'lead'),
      '客户档案回读不一致。',
      true
    );
    return { ...r, mode: b.mode, status: 'verified' };
  }
  if (b.kind === 'erp') {
    expect(b.mode === 'sandbox' && ['order', 'refund'].includes(action));
    const r = await b.run({ op: job.recoverOnly ? 'read' : 'post', action, id, payload: p }).catch(() => {
      throw new RemoteFailure('未确认 ERP 单据，请先只读核对。', false, true);
    });
    expect(
      /^TRYTON-SO-[\w.-]+$/.test(r.id) &&
        r.externalState === 'confirmed' &&
        r.job === id &&
        r.action === action &&
        r.orderId === p.orderId &&
        r.amount === p.amount &&
        r.currency === p.currency,
      'ERP 单据已提交，需核实回执。',
      true
    );
    return { ...r, mode: b.mode, status: 'verified' };
  }
  if (b.kind === 'gitea') {
    if (!job.recoverOnly) await b.provision?.();
    const path = '/api/v1' + b.repo + '/issues';
    const marker = 'LX-' + id;
    const title = '[' + marker + '] ' + clean(p.subject, 150);
    let issue;
    if (job.attempts > 1 || job.recoverOnly) {
      const items = await native(b, path + '?state=all&type=issues&limit=50&q=' + encodeURIComponent(marker));
      issue = items.find((i) => i.title === title);
      if (!issue && job.recoverOnly) throw new RemoteFailure('未查到历史工单，请人工核对。', false, true);
    }
    if (!issue) issue = await native(b, path, { title, body: clean(p.body, 1800) }, true);
    expect(
      Number.isSafeInteger(issue.number) && issue.number > 0 && issue.title === title,
      '外部工单编号无效。',
      true
    );
    const verified = await native(b, path + '/' + issue.number).catch(() => {
      throw new RemoteFailure('工单已发送，等待回读确认。', false, true);
    });
    expect(
      verified.id === issue.id && verified.title === title && verified.number === issue.number,
      '工单回读不一致。',
      true
    );
    return {
      id: String(verified.number),
      remoteId: String(verified.id),
      mode: b.mode,
      action,
      status: 'verified',
      ...ticketState(b.kind, verified),
    };
  }
  if (b.kind === 'zendesk') {
    let key;
    if (job.recoverOnly) {
      expect(
        Number.isSafeInteger(job.externalNumber) && job.externalNumber > 0,
        '请填入 Zendesk 后台的工单编号。'
      );
      key = job.externalNumber;
    } else {
      const data = await native(
        b,
        '/api/v2/tickets.json',
        {
          ticket: {
            subject: clean(p.subject, 150),
            comment: { body: clean(p.body, 1800), public: false },
            external_id: id,
          },
        },
        true
      );
      key = data.ticket?.id;
      expect(Number.isSafeInteger(key) && key > 0, '未确认外部工单。', true);
    }
    const read = await native(b, '/api/v2/tickets/' + key + '.json').catch(() => {
      throw new RemoteFailure('工单需要人工回读。', false, true);
    });
    expect(read.ticket?.external_id === id && read.ticket.id === key, '回读的外部标识不匹配。', true);
    return { id: String(key), mode: b.mode, action, status: 'verified', ...ticketState(b.kind, read.ticket) };
  }
  if (b.kind === 'stripe') return stripeRefund(b, org, job, { native, expect, auth, send });
  if (['wecom', 'dingtalk'].includes(b.kind)) return botNotice(b, job, send, expect);
  if (b.kind === 'feishu') {
    const r = await native(
      b,
      '/open-apis/im/v1/messages?receive_id_type=chat_id',
      {
        receive_id: b.receiver,
        msg_type: 'text',
        content: JSON.stringify({ text: notificationText(job) }),
        uuid: id,
      },
      true
    );
    expect(r.code === 0 && r.data?.message_id, '飞书未确认消息。', true);
    return { id: r.data.message_id, mode: b.mode, action, status: 'accepted' };
  }
  throw new RemoteFailure('尚无执行适配器。');
}

export async function reconcile(b, org, job) {
  const key = job.receipt?.id;
  let progress;
  expect(key, '没有可核对的回执。');
  if (b.driver === 'gateway' || ['erp', 'crm', 'phone'].includes(b.kind)) {
    const r = await dispatch(b, org, { ...job, recoverOnly: true });
    expect(r.id === key);
  } else if (b.kind === 'gitea') {
    const row = await native(b, '/api/v1' + b.repo + '/issues/' + encodeURIComponent(key));
    expect(
      String(row.id) === job.receipt.remoteId &&
        String(row.number) === key &&
        row.title.startsWith('[LX-' + job.id + '] ')
    );
    progress = ticketState(b.kind, row);
  } else if (b.kind === 'zendesk') {
    const row = await native(b, '/api/v2/tickets/' + encodeURIComponent(key) + '.json');
    expect(row.ticket?.external_id === job.id && String(row.ticket.id) === key);
    progress = ticketState(b.kind, row.ticket);
  } else if (b.kind === 'stripe') {
    await stripeRead(b, job, key, { native, expect });
  } else throw new Problem(409, '此渠道只返回投递编号，需在服务商后台复查。');
  return { ...job.receipt, ...progress, reconciledAt: new Date().toISOString() };
}
