import { WebSocketServer, WebSocket } from 'ws';
import { fileURLToPath } from 'node:url';
import { check, clean, can, digest, token, limiter } from '../base.mjs';
import { current } from '../studio.mjs';
import { mediaCall } from '../../media.mjs';
import { telephoneServer } from './sip.mjs';
import { dial } from './caller.mjs';

// Same-origin microphone / speaker for the independent loopback SIP caller.
// The one-use authorization is sent in the first frame, never in the URL.
export function studioPhone(ctx, { port = 0 } = {}) {
  const { origin, db, api, authorize, joined, connections } = ctx;
  let sip,
    wss,
    server,
    closing = false;
  const active = new Map(),
    passes = new Map();
  const rate = limiter(18, 60000);
  ctx.app.get('/sdk/phone-uplink.js', (_req, res) =>
    res.sendFile(fileURLToPath(new URL('./mic.js', import.meta.url)))
  );
  const prune = setInterval(() => {
    for (const [key, item] of passes) if (item.until < Date.now()) passes.delete(key);
  }, 15000);
  prune.unref();
  const route = (q) => q.one("SELECT token FROM routes WHERE org=$1 AND channel='phone'", [q.org]);
  const available = (b) =>
    !!(
      b?.mode === 'sandbox' &&
      (b.driver === 'gateway' || (b.driver === 'native' && !!b.calendarPath)) &&
      sip &&
      !closing
    );
  api.get(
    '/phone',
    authorize('integrate', async (q) => {
      const b = await connections.active(q, 'phone', 'book', { optional: true });
      const enabled = available(b);
      const live = await q.one(`SELECT d.version,r.config FROM deployments d LEFT JOIN releases r
      ON r.tenant_id=d.tenant_id AND r.version=d.version WHERE d.channel='phone'`);
      const { token: key } = await route(q);
      const status = await mediaCall('status', {}, 1800).catch(() => ({}));
      return {
        enabled: enabled && !!live.version,
        calendar: enabled && !!b.calendarPath,
        localCalendar: enabled && !!b.calendarPath && !!b.lab,
        sms: enabled && b.actions.includes('sms'),
        version: live.version,
        listener: !!sip,
        speech:
          !!status.speech &&
          !!live.config &&
          live.config.engine !== 'text' &&
          (live.config.voice === 'auto' || status.voiceIds?.includes(live.config.voice) === true),
        uri: enabled ? 'sip:' + key + '@127.0.0.1:' + sip.port : undefined,
      };
    })
  );
  api.post(
    '/phone/pass',
    authorize('integrate', async (q, u) => {
      rate(u.actor);
      const b = await connections.active(q, 'phone', 'book');
      check(available(b), 409, '请启用本机 SIP 接入并授权电话预约沙盒。');
      const release = await current(q, 'phone', true);
      const pass = token();
      const link = await route(q);
      q.after(() =>
        passes.set(digest(pass), {
          key: link.token,
          org: q.org,
          user: u.digest,
          until: Date.now() + 30000,
          generation: release.generation,
          voice: release.config.voice !== 'mute' && release.config.engine !== 'text',
        })
      );
      return { pass };
    })
  );

  function upgrade(req, socket, head) {
    const o = new URL(origin);
    if (
      req.url !== '/api/workspace/phone-live' ||
      req.headers.host !== o.host ||
      req.headers.origin !== origin ||
      wss.clients.size > 10 ||
      closing
    ) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  }
  function bind(ws) {
    let opened = false,
      call,
      auth,
      clock,
      pending = false;
    let traffic = 0,
      last = Date.now();
    const send = (data) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
    };
    const expired = setTimeout(() => ws.close(1008), 10000);
    const revoke = (key) => {
      if (key === auth?.user) ws.close(1008);
    };
    const stop = () => {
      if (auth) db.events.off(auth.org + ':logout', revoke);
      if (call) {
        active.delete(call.call);
        void call.end();
      }
      clearTimeout(expired);
      clearInterval(clock);
    };
    ws.once('close', stop);
    ws.on('error', stop);
    ws.on('message', async (data, binary) => {
      try {
        if (Date.now() - last > 1000) {
          last = Date.now();
          traffic = 0;
        }
        check(++traffic <= 90, 429);
        if (!opened) {
          check(!binary && !pending, 401);
          pending = true;
          const key = digest(JSON.parse(data.toString()).pass);
          auth = passes.get(key);
          passes.delete(key);
          check(auth && auth.until > Date.now(), 401);
          const valid = async () => {
            const u = await db.first(joined, [auth.user]);
            return u && can(u.role, 'integrate') && u.org === auth.org && !closing;
          };
          db.events.on(auth.org + ':logout', revoke);
          check(await valid(), 401);
          const same = await db.tx(auth.org, null, (q) => current(q, 'phone'));
          check(same.generation === auth.generation, 410);
          call = await dial(sip, auth.key);
          if (ws.readyState !== WebSocket.OPEN || !(await valid())) {
            stop();
            return;
          }
          active.set(call.call, send);
          clearTimeout(expired);
          call.events.on('pcm', (chunk) => {
            if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 65536) ws.send(chunk);
          });
          call.events.once('close', () => ws.close());
          opened = true;
          pending = false;
          clock = setInterval(async () => {
            if (!(await valid().catch(() => false))) ws.close(1008);
          }, 8000);
          send({ type: 'connected', thread: call.thread });
          return;
        }
        if (binary) {
          check(auth.voice && data.length === 320, 400);
          call.audio(data);
          return;
        }
        const cmd = JSON.parse(data.toString());
        if (cmd.type === 'hangup') return ws.close();
        if (pending) return;
        pending = true;
        if (cmd.type === 'digit') {
          check(Number.isInteger(cmd.value) && cmd.value >= 0 && cmd.value <= 6);
          await call.digit(cmd.value);
        } else if (cmd.type === 'speak') {
          check(auth.voice, 403);
          await call.say(clean(cmd.text, 90)).catch(() => send({ type: 'keypad' }));
        } else check(false);
        pending = false;
      } catch {
        send({ type: 'error' });
        ws.close(1008);
      }
    });
  }
  return {
    available,
    async listen(http) {
      sip = await telephoneServer(ctx, {
        port,
        onEvent: (e) => active.get(e.call)?.({ type: e.type, status: e.status }),
      });
      wss = new WebSocketServer({ noServer: true, maxPayload: 2048, perMessageDeflate: false });
      wss.on('connection', bind);
      server = http;
      server.on('upgrade', upgrade);
      return sip.port;
    },
    async close() {
      closing = true;
      clearInterval(prune);
      passes.clear();
      server?.off('upgrade', upgrade);
      for (const ws of wss?.clients || []) ws.terminate();
      wss?.close();
      await sip?.close();
    },
  };
}
