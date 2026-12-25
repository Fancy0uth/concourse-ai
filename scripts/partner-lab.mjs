// Independent loopback retailer, messaging peer and second-origin shop page.
// Uses its own SQLite receipts. It cannot read the workspace database.
import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { join } from 'node:path';
import { once } from 'node:events';
import { valid, sign, namespace, unix } from '../server/workspace/signing.mjs';

const escape = (s) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
function page(base, key) {
  const embed = /^[\w-]{24}$/.test(key || '')
    ? `<script src="${escape(base)}/sdk/livex-widget.js" data-channel="${key}" data-search="lx-help" defer></script>`
    : '';
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>行旅生活馆 · 外站接入测试</title><style>
  *{box-sizing:border-box} body{margin:0;color:#182d30;background:#f5f1e8;font:16px/1.6 "Microsoft YaHei",sans-serif}
  header{border-bottom:1px solid #bec9be;padding:22px 7%;display:flex;gap:1em;align-items:center;justify-content:space-between}
  strong{font-size:21px}small{color:#465959}main{max-width:1250px;margin:7vh auto;padding:0 7% 60px;display:grid;grid-template-columns:1.02fr 1fr;align-items:center;gap:6%}
  .image{background:#de6339;overflow:hidden;aspect-ratio:1.1;display:grid;place-items:center;border-radius:4px}
  svg{width:96%;transform:rotate(-12deg)}h1{font-size:clamp(32px,4.5vw,68px);line-height:1.14;margin:24px 0;letter-spacing:-.04em}
  button,a{font:inherit;display:inline-block;text-decoration:none;background:#133638;color:#fff;padding:12px 20px;border:0;border-radius:5px;cursor:pointer}
  a{color:#153637;padding:12px;background:transparent}button:hover{background:#315351}
  @media(max-width:760px){main{grid-template-columns:1fr;margin:26px auto;gap:20px}.image{aspect-ratio:1.8}svg{width:66%}header{flex-wrap:wrap}}
  </style><header><strong>行旅生活馆</strong><small>独立来源站点 · 试用商品</small></header>
  <main><div class="image"><svg viewBox="0 0 500 340" role="img" aria-label="弧光墨黑太阳镜">
  <defs><linearGradient id="lens" x2=".3" y2="1"><stop stop-color="#0e2222"/><stop offset="1" stop-color="#674430"/></linearGradient></defs>
  <path fill="none" stroke="#1c2221" stroke-width="18" stroke-linecap="round" d="M42 142L294 59q36-8 48 10M445 142L158 58q-36-8-48 10"/>
  <g stroke="#101b1b" stroke-width="18" stroke-linejoin="round" fill="url(#lens)">
  <path d="M39 131Q15 256 96 265T211 227L230 142Q155 108 39 131ZM461 131Q485 256 404 265T289 227L270 142Q345 108 461 131Z"/>
  <path fill="none" d="M225 158Q250 143 275 158"/></g><path stroke="#f6ac7a" stroke-width="5" opacity=".5" fill="none" d="M58 158Q120 138 200 157M303 156Q360 139 437 154"/></svg></div>
  <div><small>旅行配件 / 太阳镜 / 弧光</small><h1>弧光<br>墨黑太阳镜</h1><p>镜框轻盈，方形轮廓。选择镜框尺寸，或联系右下方的在线顾问。</p>
  <h2>¥329</h2><button id="pay">前往结账</button><a href="?widget=${encodeURIComponent(key || '')}&amp;product=LX-ARC-INK">查看同款</a>
  <div id="lx-help"></div>\n  <p id="notice" role="status"></p><small>此页面仅演示外站接入。试用订单不会产生实际扣款。</small></div></main>
  <script>document.getElementById('pay').onclick=()=>{document.getElementById('notice').textContent='已进入试用结账页，客服可协助选择尺码。';window.dispatchEvent(new CustomEvent('livex:context',{detail:{type:'checkout'}}))}</script>
  ${embed}</html>`;
}

async function start({ home, port, base, master, failures = false }) {
  const db = new DatabaseSync(join(home, 'partner.sqlite'));
  db.exec(`PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS receipts(org TEXT,kind TEXT,id TEXT,contents TEXT NOT NULL,response TEXT NOT NULL,
    PRIMARY KEY(org,kind,id));
    CREATE TABLE IF NOT EXISTS attempts(org TEXT,id TEXT,n INTEGER,PRIMARY KEY(org,id));`);
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    if (req.get('host') !== '127.0.0.1:' + port) return res.sendStatus(421);
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    });
    next();
  });
  app.get('/', (req, res) =>
    res.type('html').send(page(base, typeof req.query.widget === 'string' ? req.query.widget : ''))
  );
  app.get('/guide', (_req, res) =>
    res
      .type('html')
      .send(
        '<!doctype html><html><title>试用资料</title><script>禁止索引脚本内容</script><main><h1>航站楼寄送</h1><p>机场快递打包点位于三层南侧橙色柜台。</p></main></html>'
      )
  );
  app.post('/gateway/:org/:kind', express.raw({ type: 'application/json', limit: '48kb' }), async (req, res) => {
    const { org, kind } = req.params,
      key = namespace(master, org);
    if (
      !Buffer.isBuffer(req.body) ||
      !valid(key, 'command/' + org + '/' + kind, req.get('x-lx-time'), req.body, req.get('x-lx-signature'))
    )
      return res.sendStatus(401);
    const ack = (data, status = 200) => {
      const response = JSON.stringify(data),
        time = unix();
      res.set({ 'X-LX-Time': time, 'X-LX-Signature': sign(key, 'receipt/' + org + '/' + kind, time, response) });
      res.status(status).type('json').send(response);
    };
    try {
      const { action, payload, id } = JSON.parse(req.body);
      if (!/^[\w:-]{1,110}$/.test(id)) return res.sendStatus(400);
      const capabilities = {
        erp: ['lookup', 'order', 'refund'],
        crm: ['lead', 'archive'],
        message: ['reply', 'simulate'],
        phone: ['book', 'sms'],
        pms: ['lookup'],
        his: ['lookup'],
        wechatpay: ['lookup'],
        alipay: ['lookup'],
        youzan: ['lookup'],
        wecom: ['reply'],
        feishu: ['reply'],
        dingtalk: ['reply'],
        maps: ['lookup'],
      };
      const actions = Object.hasOwn(capabilities, kind) ? capabilities[kind] : [];
      if (action === 'verify') return ack({ id, kind, org, actions, mode: 'sandbox' });
      if (action === 'read') {
        const row = db.prepare('SELECT response FROM receipts WHERE org=? AND kind=? AND id=?').get(org, kind, id);
        return row ? ack(JSON.parse(row.response)) : ack({ error: 'missing' }, 404);
      }
      if (!actions.includes(action)) return ack({ error: 'scope' }, 403);
      const count = db
        .prepare('INSERT INTO attempts VALUES(?,?,1) ON CONFLICT(org,id) DO UPDATE SET n=n+1 RETURNING n')
        .get(org, id).n;
      const old = db
        .prepare('SELECT contents,response FROM receipts WHERE org=? AND kind=? AND id=?')
        .get(org, kind, id);
      const fingerprint = createHash('sha256').update(JSON.stringify({ action, payload })).digest('hex');
      if (old)
        return old.contents === fingerprint ? ack(JSON.parse(old.response)) : ack({ error: 'conflict' }, 409);
      if (failures && ((payload.test === 'first' && count === 1) || payload.test === 'always'))
        return ack({
          org,
          id,
          kind,
          action,
          mode: 'sandbox',
          status: 'rejected',
          committed: false,
          retryable: true,
        });
      if (failures && payload.test === 'invalid') return ack({ ok: true });
      if (action === 'simulate') {
        if (!/^[\w-]{24}$/.test(payload.route)) return res.sendStatus(400);
        const path = '/hooks/messages/' + payload.route;
        const raw = JSON.stringify({ eventId: payload.eventId, contact: payload.contact, text: payload.text });
        const time = unix();
        const r = await fetch(base + path, {
          method: 'POST',
          redirect: 'error',
          headers: {
            'Content-Type': 'application/json',
            'X-LX-Time': time,
            'X-LX-Signature': sign(key, 'inbox/' + payload.route, time, raw),
          },
          body: raw,
          signal: AbortSignal.timeout(15000),
        });
        if (!r.ok) return ack({ error: 'message rejected' }, r.status);
        return ack({ id, org, kind, ...(await r.json()) });
      }
      const result = {
        org,
        id,
        kind,
        action,
        receipt: kind.toUpperCase() + '-' + randomUUID(),
        status: 'accepted',
        mode: 'sandbox',
      };
      if (action === 'lookup') {
        if (kind === 'erp') {
          const values = {
            'PUMA-VN3-42': { qty: 8, price: 88900 },
            'PUMA-DNE3-42': { qty: 2, price: 149900 },
            'LX-ARC-INK': { qty: 5, price: 32900 },
          };
          if (!Object.hasOwn(values, payload.sku)) return ack({ error: 'unknown' }, 404);
          Object.assign(result, values[payload.sku], { sku: payload.sku, size: payload.size, currency: 'CNY' });
        } else
          result.info = {
            maps: 'T2 · 南侧入口',
            pms: '试用酒店 · 前台在一层',
            his: '门诊行政服务台 · 一层北侧',
            wechatpay: '试用订单待核对',
            alipay: '试用订单待核对',
            youzan: '门店试用目录可用',
          }[kind];
      }
      if (['refund', 'order'].includes(action)) {
        if (
          !Number.isSafeInteger(payload.amount) ||
          payload.amount <= 0 ||
          payload.currency !== 'CNY' ||
          !payload.orderId
        )
          return ack({ error: 'amount' }, 422);
        Object.assign(result, { amount: payload.amount, currency: payload.currency, orderId: payload.orderId });
      }
      if (kind === 'crm')
        Object.assign(result, {
          reference: payload.reference,
          purpose: payload.purpose,
          active: action === 'lead',
        });
      if (action === 'reply') result.replyTo = payload.replyTo;
      if (action === 'book' || action === 'sms') result.reference = payload.reference;
      db.prepare('INSERT INTO receipts VALUES(?,?,?,?,?)').run(org, kind, id, fingerprint, JSON.stringify(result));
      if (failures && payload.test === 'lost' && count === 1) return res.destroy();
      if (failures && payload.test === 'http') return ack({ error: 'temporary' }, 503);
      if (failures && payload.test === 'wrong') return ack({ ...result, amount: 1 });
      return ack(result, 201);
    } catch {
      if (!res.headersSent) res.sendStatus(400);
    }
  });
  const server = app.listen(port, '127.0.0.1');
  await once(server, 'listening');
  process.send({ ready: true });
  const close = () => {
    server.close();
    server.closeAllConnections();
    db.close();
    process.exit(0);
  };
  process.once('disconnect', close);
  process.once('message', close);
}
process.once('message', (opts) => start(opts).catch(() => process.exit(1)));
