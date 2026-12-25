import express from 'express';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { project } from '../../scripts/runtime.mjs';
import { visualCatalog } from '../references.mjs';
import { installVisionAssets, installMedia } from '../media.mjs';
import { check, redact, route, limiter, pick, clean, uuid, str, digest, Problem } from './base.mjs';
import { valid } from './signing.mjs';
import { current, publicConfig } from './studio.mjs';
import { mediaFile, referenced } from './expert.mjs';
import { coverBytes } from './portraits.mjs';
import { changes } from './http.mjs';
import { remote } from './connections.mjs';
import { gateway } from './adapters.mjs';

const digital = ['web', 'app', 'widget'];
const token = /^[\w-]{24}$/;
const methods = ['GET', 'POST', 'OPTIONS'];
const visitorPaths =
  /^\/api\/(?:start|visual|lead|contact|config|portrait|answer\/kb-[a-f0-9-]{36}|current|action|events|service|visit\/[a-z-]+|media\/(?:status|close|ice|offer|translate|assets\/[A-Za-z_.]+))$/;
const sameVersion = async (q, lx) => {
  const release = await current(q, lx.channel, true);
  check(release.generation === lx.generation, 410, '渠道已换版。');
  return release;
};

export function channelRoutes(ctx) {
  const { app, origin, db, dialog, stores, services } = ctx;
  const traffic = limiter(120, 60000);
  const createLimit = limiter(180, 60000);
  const iceLimit = limiter(10, 60000);
  const router = express.Router({ caseSensitive: true, strict: true });
  app.get('/sdk/livex-widget.js', (_req, res) => {
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Cache-Control': 'public,max-age=60',
    });
    res.sendFile(join(project, 'server/workspace/widget.js'));
  });
  installVisionAssets(app);
  router.get(
    '/api/visual',
    route(async (req, res) => {
      const { org, channel } = req.lx;
      check(['app', 'web'].includes(channel), 403);
      traffic('visual:' + org + ':' + req.socket.remoteAddress);
      res.json(
        await db.tx(org, null, async (q) => {
          const release = await sameVersion(q, req.lx);
          check(
            release.config.tools.includes('catalog') && release.config.agents.includes('discovery'),
            403,
            '当前渠道未开放找货。'
          );
          const thread = await dialog.mine(q, release, req);
          check(thread.status === 'bot', 409, '请在智能体服务时查找商品。');
          const { shop, state } = stores.get(org);
          return visualCatalog(shop.db, state.inventory);
        })
      );
    })
  );
  router.post(
    '/api/contact',
    route(async (req, res) => {
      res.json(
        await db.tx(req.lx.org, null, async (q) => ctx.leads.intent(q, await sameVersion(q, req.lx), req))
      );
    })
  );
  router.post(
    '/api/lead',
    route(async (req, res) => {
      check(digital.includes(req.lx.channel), 403);
      res.json(
        await db.tx(req.lx.org, null, async (q) => ctx.leads.request(q, await sameVersion(q, req.lx), req))
      );
    })
  );
  router.get('/api/config', (req, res) => res.json(publicConfig(req.lx)));
  router.get(
    '/api/portrait',
    route(async (req, res) => {
      const bytes = await db.tx(req.lx.org, null, async (q) =>
        coverBytes(q, await sameVersion(q, req.lx), req.query.generation)
      );
      res.type('image/jpeg').end(bytes);
    })
  );
  router.post(
    '/api/start',
    route(async (req, res) => {
      const lx = req.lx;
      check(req.body.generation === lx.generation, 409, '当前页面版本已过期，请刷新。');
      const trigger = pick(req.body.trigger || 'manual', ['manual', 'checkout', 'repeat', 'cancel', 'open']);
      const result = await db.tx(lx.org, null, async (q) => {
        const release = await sameVersion(q, lx);
        const { row, secret } = await dialog.create(q, release, {
          trigger,
          origin: lx.channel === 'widget' ? req.get('Origin') : undefined,
        });
        return { secret, thread: await dialog.view(q, row) };
      });
      res.json(result);
    })
  );
  router.get(
    '/api/current',
    route(async (req, res) => {
      const lx = req.lx;
      res.json(
        await db.tx(lx.org, null, async (q) => {
          const release = await sameVersion(q, lx);
          const row = await dialog.mine(q, release, req);
          return dialog.view(q, row);
        })
      );
    })
  );
  router.post(
    '/api/action',
    route(async (req, res) => {
      const lx = req.lx;
      res.json(
        await db.tx(lx.org, null, async (q) => {
          const release = await sameVersion(q, lx);
          const row = await dialog.mine(q, release, req, true);
          await dialog.post(q, release, row, req.body);
          return dialog.view(q, row);
        })
      );
    })
  );
  router.get(
    '/api/events',
    route(async (req, res) => {
      const lx = req.lx;
      const read = () => db.tx(lx.org, null, async (q) => dialog.mine(q, await sameVersion(q, lx), req));
      const row = await read();
      changes(
        res,
        (send, end) => {
          const key = lx.org + ':thread.' + row.id;
          const onChange = () => send('refresh');
          const changed = (c) => {
            if (c === lx.channel) end();
          };
          db.events.on(key, onChange);
          db.events.on(lx.org + ':release', changed);
          return () => {
            db.events.off(key, onChange);
            db.events.off(lx.org + ':release', changed);
          };
        },
        { verify: read }
      );
    })
  );
  installMedia(router, {
    relay: ctx.relay,
    sanitize: redact,
    hasVisit: (req) => !!req.lx?.media,
    preferred: () => null,
  });

  async function handle(req, res, next) {
    if (!req.path.startsWith('/api/')) return next();
    check(
      token.test(req.params.key) && methods.includes(req.method) && visitorPaths.test(req.path),
      404,
      '没有此服务。'
    );
    const link = await db.resolve(req.params.key);
    check(link, 404, '没有找到发布入口。');
    const { org, channel } = link;
    const release = await db.tx(org, null, (q) => current(q, channel));
    const from = req.get('Origin');
    res.set({ 'Cache-Control': 'private,no-store' });
    res.vary('Origin');
    if (channel === 'widget') {
      check(from && release.config.origins.includes(from), 403, '当前网站未获得此挂件授权。');
      check(!req.path.includes('/media/'), 403, '挂件使用文字模式。');
      res.set({
        'Access-Control-Allow-Origin': from,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Max-Age': '60',
      });
      if (req.method === 'OPTIONS') return res.sendStatus(204);
    } else check(!from || from === origin, 403, '不允许跨来源操作。');
    const lx = (req.lx = { org, ...release, endpoint: req.params.key });
    if (['/api/config', '/api/portrait'].includes(req.path)) return router(req, res, next);
    if (req.method === 'POST')
      check(
        req.is('application/json') && req.body && typeof req.body === 'object' && !Array.isArray(req.body),
        415,
        '请发送 JSON 请求。'
      );
    const addr = org + ':' + req.socket.remoteAddress;
    if (
      ['/api/start', '/api/visit/start', '/api/visit/product', '/api/media/ice', '/api/media/offer'].includes(
        req.path
      )
    )
      createLimit(addr);
    if (req.path === '/api/media/ice' && req.method === 'POST')
      iceLimit(addr + ':' + digest(req.get('Authorization') || 'anon'));
    if (req.path === '/api/action') traffic(addr + ':' + digest(req.get('Authorization') || 'anon'));
    const stillAllowed = async () =>
      db.tx(org, null, async (q) => {
        const live = await sameVersion(q, lx);
        if (digital.includes(channel) && lx.media) {
          const v = await dialog.mine(q, live, req);
          return v.status !== 'closed';
        }
        return true;
      });
    lx.stillAllowed = stillAllowed;
    async function sendAnswer(visit) {
      const id = req.path.split('/').at(-1);
      const media = await db.tx(org, null, async (q) => {
        const live = await sameVersion(q, lx);
        if (digital.includes(channel)) {
          const row = await dialog.mine(q, live, req);
          check(row.status !== 'closed', 410, '会话已结束。');
          await referenced(q, row.id, id);
        } else {
          check(
            visit?.session.messages.some((m) => m.role === 'assistant' && m.ragHits?.[0]?.id === id),
            404,
            '没有该引用。'
          );
        }
        return mediaFile(q, id);
      });
      res.type(media.type).send(media.file);
    }
    if (req.path.startsWith('/api/answer/')) {
      check(req.method === 'GET', 405, '请使用 GET。');
      traffic('media:' + addr + ':' + digest(req.get('Authorization') || ''));
      if (digital.includes(channel)) return sendAnswer();
    }
    if (digital.includes(channel)) {
      if (req.path.startsWith('/api/media/') && req.method === 'POST') {
        const v = await db.tx(org, null, (q) => dialog.mine(q, release, req));
        check(v.status !== 'closed', 410, '此会话已结束。');
        lx.media = true;
      }
      return router(req, res, next);
    }
    check(['kiosk', 'qr'].includes(channel), 403, '此渠道需要受信系统或员工身份。');
    const t = stores.get(org);
    if (channel === 'qr' && req.get('Authorization')) {
      const item = t.visits.owned(req)?.product;
      check(
        item &&
          (await db.tx(org, null, (q) =>
            q.one('SELECT id FROM tags WHERE enabled AND id=$1 AND sku=$2', [item.id, item.sku])
          )),
        410,
        '包装码已停用或会话失效。'
      );
    }
    if (req.path.startsWith('/api/answer/')) return sendAnswer(t.visits.owned(req));
    if (req.path === '/api/service') {
      const visit = t.visits.owned(req);
      check(visit && channel === 'qr', 410, '请从有效的商品页面进入。');
      const result = await db.tx(org, null, async (q) =>
        services.physical(q, await sameVersion(q, lx), visit, req.method === 'POST' ? req.body : null)
      );
      return res.json(result);
    }
    return t.mount(req, res, next);
  }
  app.use('/p/:key', express.json({ limit: '1536kb' }), (req, res, next) =>
    handle(req, res, next).catch(next)
  );
}

export function messageChannel({ app, api, authorize, db, connections, dialog }) {
  const limit = limiter(120, 60000);
  app.post(
    '/hooks/messages/:key',
    express.raw({ type: 'application/json', limit: '16kb' }),
    route(async (req, res) => {
      const key = req.params.key;
      check(token.test(key) && Buffer.isBuffer(req.body), 400);
      const route = await db.resolve(key);
      check(route?.channel === 'message', 404, '不是消息入口。');
      limit(route.org + ':' + req.socket.remoteAddress);
      const data = await db.tx(route.org, null, async (q) => {
        const b = await connections.active(q, 'message', 'reply');
        check(
          valid(
            b.hook || b.secret,
            'inbox/' + key,
            req.get('x-lx-time'),
            req.body,
            req.get('x-lx-signature')
          ),
          401,
          '签名验证失败。'
        );
        let envelope;
        try {
          envelope = JSON.parse(req.body.toString('utf8'));
        } catch {
          throw new Problem(400, '消息格式错误。');
        }
        const release = await current(q, 'message', true);
        const id = str(envelope?.eventId, 100);
        const contact = str(envelope?.contact, 128);
        check(
          /^[a-zA-Z][\w-]{5,99}$/.test(id) && redact(id).sanitized === id,
          400,
          '事件编号须使用不含个人信息的外部标识。'
        );
        const peer = digest(q.org + ':inbox:' + contact);
        const text = clean(envelope.text, 1000);
        const mark = digest(JSON.stringify([peer, text]));
        const added = await q.run(
          "INSERT INTO callbacks(kind,remote_id) VALUES('message',$1) ON CONFLICT DO NOTHING",
          [id]
        );
        if (!added) {
          const old = await q.one("SELECT result FROM callbacks WHERE kind='message' AND remote_id=$1", [id]);
          check(old.result.mark === mark, 409, '同一事件内容不同。');
          return { ...old.result.reply, replay: true };
        }
        const row = await dialog.findPeer(q, release, peer, b.revision);
        row.state.replyTo = id;
        await dialog.post(q, release, row, { action: 'ask', args: { text }, nonce: randomUUID() });
        const reply = { received: true, thread: row.id, status: row.status };
        await q.run("UPDATE callbacks SET result=$2 WHERE kind='message' AND remote_id=$1", [
          id,
          { mark, reply },
        ]);
        return reply;
      });
      res.json(data);
    })
  );
  api.post(
    '/simulate',
    authorize('integrate', async (q, u, req) => {
      const b = await connections.active(q, 'message', 'reply');
      check(b.lab && b.mode === 'sandbox', 403, '只允许本机消息演练。');
      const published = await current(q, 'message');
      const route = await q.one("SELECT token FROM routes WHERE channel='message' AND org=$1", [u.org]);
      // Synthetic UUIDs can contain long runs of digits across hyphens. Use
      // a stable opaque alias for those, keeping accepted event IDs replayable.
      const original = 'event-' + uuid(req.body.nonce);
      const eventId =
        redact(original).sanitized === original
          ? original
          : 'demo-' + digest(q.org + ':' + original).replace(/\d/g, (n) => 'ghijklmnop'[Number(n)]);
      const payload = {
        route: route.token,
        contact: 'peer-' + u.actor,
        eventId,
        text: clean(req.body.text, 1000),
      };
      const result = await remote(() => gateway(b, q.org, 'simulate', payload));
      check(result.received === true, 502, '消息未送达。');
      await q.audit('message.test', eventId, { version: published.version });
      return { thread: uuid(result.thread), replay: !!result.replay };
    })
  );
}
