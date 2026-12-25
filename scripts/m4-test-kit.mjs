import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { freePort, localDatabase } from './workspace-postgres.mjs';
import { database, migrate } from '../server/workspace/database.mjs';
import { workspaceHttp } from '../server/workspace/http.mjs';
import { invalidateRestore } from './workspace-snapshot.mjs';

export async function fixture(options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'livex-m4-'));
  let home = join(root, 'workspace');
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  let cluster, db, http, server;
  async function start(folder = 'workspace') {
    assert(/^[a-zA-Z0-9_-]+$/.test(folder));
    home = join(root, folder);
    cluster = await localDatabase(home);
    await migrate(cluster.owner);
    db = await database(cluster.app);
    await invalidateRestore(home, db);
    const { testScripts, ...deps } = (await options.prepare?.({ db, cluster, home, origin, root })) ?? {};
    http = workspaceHttp({
      db,
      origin,
      site: 'http://127.0.0.1:35555',
      sandbox: true,
      allowSignup: true,
      ...deps,
    });
    // Worklet scripts are lab fixtures, never served from a published app.
    server = createServer(
      testScripts
        ? (req, res) => {
            const script = req.method === 'GET' && testScripts.get(req.url);
            if (!script) return http.app(req, res);
            res
              .writeHead(200, {
                'Content-Type': 'text/javascript; charset=utf-8',
                'Cache-Control': 'no-store',
              })
              .end(script);
          }
        : http.app
    );
    await http.listen(server);
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
  }
  async function stop() {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    }
    try {
      await http?.close();
      await options.afterStop?.();
    } finally {
      await db?.end();
      await cluster?.stop();
    }
    cluster = db = http = server = undefined;
  }
  async function close() {
    await stop();
    if (!process.env.LIVEX_KEEP_FIXTURE && root.startsWith(join(tmpdir(), 'livex-m4-')))
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
  try {
    await start();
  } catch (e) {
    await close();
    throw e;
  }
  return {
    origin,
    get home() {
      return home;
    },
    root,
    get db() {
      return db;
    },
    get http() {
      return http;
    },
    start,
    stop,
    close,
    client: () => studioClient(origin),
  };
}
export function studioClient(origin) {
  let cookie = '',
    user;
  function headers(body) {
    return {
      ...(cookie ? { cookie } : {}),
      'x-livex-client': 'studio',
      ...(user ? { 'x-livex-org': user.org, 'x-livex-csrf': user.csrf } : {}),
      ...(body
        ? { 'content-type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' }
        : {}),
    };
  }
  async function request(path, body, expected = 200, extra = {}) {
    const res = await fetch(origin + '/api/workspace/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { ...headers(body), ...extra },
      redirect: 'error',
      body: Buffer.isBuffer(body) ? body : body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(90000),
    });
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    assert.equal(res.status, expected, path.split('?')[0] + ' ' + res.status + ' ' + (data.error || ''));
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    if (res.ok && Object.hasOwn(data, 'user')) user = data.user;
    return data;
  }
  return {
    get user() {
      return user;
    },
    headers,
    request,
  };
}
