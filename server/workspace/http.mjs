import express from 'express';
import { listPage } from './pages.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { project } from '../../scripts/runtime.mjs';
import { installIdentity } from './auth.mjs';
import { installStudio, initStudio } from './studio.mjs';
import { workspaceKnowledge } from './knowledge.mjs';
import { route, Problem } from './base.mjs';

export function changes(res, subscribe, { until, verify, initial = 'ready' } = {}) {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'private,no-store',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  const write = (name) => {
    if (!res.destroyed && !res.writableEnded) res.write('data: ' + name + '\n\n');
  };
  const end = () => {
    write('revoked');
    res.end();
  };
  const unsubscribe = subscribe(write, end);
  write(initial);
  const clock = setInterval(async () => {
    try {
      if (verify && !(await verify())) return end();
      if (!res.writableEnded) res.write(': heartbeat\n\n');
    } catch {
      end();
    }
  }, 10000);
  const timeout = until ? setTimeout(end, Math.max(0, +new Date(until) - Date.now())) : undefined;
  res.once('close', () => {
    clearTimeout(timeout);
    clearInterval(clock);
    unsubscribe();
  });
}

export function workspaceHttp({
  db,
  origin,
  site,
  sandbox = false,
  selector,
  interpreter,
  relay,
  oidc,
  allowSignup = false,
  sources = () => [],
  bindings = () => [],
  install,
}) {
  const app = express();
  const api = express.Router();
  const knowledge = workspaceKnowledge({ sources });
  app.disable('x-powered-by');
  const { host } = new URL(origin);
  app.use((req, res, next) => {
    if (req.get('Host') !== host) return res.sendStatus(421);
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()',
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; media-src 'self' blob:; worker-src 'self' blob:; connect-src 'self'; frame-ancestors 'self'; object-src 'none'; base-uri 'none'; form-action 'self'",
    });
    next();
  });
  app.get(
    '/health',
    route(async (_req, res) => {
      await db.first('SELECT 1');
      res.set('Cache-Control', 'no-store').json({ ok: true, service: 'livex-m4' });
    })
  );
  app.use('/api/workspace', express.json({ limit: '2mb' }), api);
  const identity = installIdentity(api, {
    db,
    origin,
    allowSignup,
    oidc,
    sandbox,
    seed: async (q, org) => {
      await initStudio(q, org, { site, prepare: knowledge.prepare, bindings });
      modules?.prepareStore?.(q.org, org);
    },
  });
  const { authorize } = identity;
  const context = {
    db,
    origin,
    site,
    sandbox,
    selector,
    interpreter,
    relay,
    knowledge,
    api,
    app,
    bindings,
    ...identity,
  };
  const modules = install?.(context);
  const stopExpiry = installStudio(api, {
    ...context,
    channelStatus: modules?.channelStatus,
    changed: (org, channel) => modules?.changed?.(org, channel),
  });
  knowledge.install(api, identity);

  api.get(
    '/events',
    route(async (req, res) => {
      const u = await identity.identity(req);
      const prefix = u.org + ':';
      changes(
        res,
        (send, end) => {
          const invalidate = (key) => {
            if (key === u.digest) end();
          };
          const refresh = () => send('refresh');
          const allowed = ['admin', 'ops', 'agent', 'auditor'].includes(u.role);
          if (allowed) db.events.on(prefix + 'admin', refresh);
          db.events.on(prefix + 'logout', invalidate);
          db.events.on(prefix + 'staff.' + u.actor, refresh);
          return () => {
            db.events.off(prefix + 'admin', refresh);
            db.events.off(prefix + 'logout', invalidate);
            db.events.off(prefix + 'staff.' + u.actor, refresh);
          };
        },
        { until: u.expires, verify: () => db.first(identity.joined, [u.digest]) }
      );
    })
  );
  api.get(
    '/audit',
    authorize('audit', (q, _u, req) =>
      listPage(
        q,
        req,
        'rows',
        `SELECT a.id,a.action,a.subject,a.detail,a.created_at,coalesce(u.display_name,'系统') AS author
      FROM audit a LEFT JOIN accounts u ON a.actor=u.id ORDER BY a.id DESC`,
        [],
        200
      )
    )
  );

  const dist = join(project, 'dist');
  const html = existsSync(join(dist, 'index.html'))
    ? readFileSync(join(dist, 'index.html'), 'utf8').replace(
        '<head>',
        '<head><meta name="livex-workspace" content="m4">'
      )
    : null;
  app.use('/api', (_req, res) => res.status(404).json({ error: '未知接口' }));
  app.use('/assets', express.static(join(dist, 'assets'), { immutable: true, maxAge: '1y' }));
  app.get(/^\/[a-z0-9._-]+\.(?:webp|png|jpg|svg|ico)$/i, express.static(dist, { index: false }));
  app.get(['/', '/index.html', '/p/:key', '/desk', '/employee'], (_req, res) => {
    if (!html) return res.status(503).send('请运行 npm run build。');
    res.set('Cache-Control', 'no-store').type('html').send(html);
  });
  app.all('*', (_req, res) => res.status(404).json({ error: '没有此入口。' }));
  app.use((err, _req, res, _next) => {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (err instanceof Problem) return res.status(err.status).json({ error: err.message });
    if (err.status === 413) return res.status(413).json({ error: '文档过大或超出本次输入上限。' });
    if (
      err.status === 400 ||
      err instanceof URIError ||
      ['22P02', '22003', '22007', '22021', '22001'].includes(err.code)
    )
      return res.status(400).json({ error: '参数或内容格式不正确。' });
    if (['23505', '40001', '40P01'].includes(err.code))
      return res.status(409).json({ error: '操作重复或版本发生变化，请刷新后确认。' });
    // No request body, path, SQL, parameters or credentials in diagnostic output.
    console.error(
      '[M4]',
      err.code || err.name,
      err.stack
        ?.split('\n')
        .find((l) => l.includes('file:///'))
        ?.trim()
        .slice(-155)
    );
    res.status(500).json({ error: '操作未确认，请检查系统状态后刷新。' });
  });
  return {
    app,
    context,
    listen: (server) => modules?.listen?.(server),
    close: async () => {
      identity.close();
      await stopExpiry();
      await modules?.close?.();
    },
  };
}
