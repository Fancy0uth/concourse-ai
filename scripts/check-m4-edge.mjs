import { importFixture } from './m4-lab-kit.mjs';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile, rm, mkdir, copyFile } from 'node:fs/promises';
import pg from 'pg';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localDatabase, freePort } from './workspace-postgres.mjs';
import { partnerProcess } from './partner-process.mjs';
import { studioClient } from './m4-test-kit.mjs';
import { endpointMap, guest, eventually } from './m4-lab-kit.mjs';
import { namespace, sign, unix } from '../server/workspace/signing.mjs';
import { dial } from '../server/workspace/phone/caller.mjs';
import { migrate } from '../server/workspace/database.mjs';
import { postgresTarget, postgresOptions } from '../server/workspace/postgres-url.mjs';
import { token } from '../server/workspace/base.mjs';

const ip = '127.0.0.1';

// Never change the machine trust store. Only the child doing this test trusts
// this one ephemeral loopback certificate. No certificate is kept as evidence.
async function isolate() {
  const dir = await mkdtemp(join(tmpdir(), 'livex-m4-https-'));
  try {
    const git = join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'usr', 'bin', 'openssl.exe');
    const ssl =
      process.env.LIVEX_OPENSSL || (process.platform === 'win32' && existsSync(git) ? git : 'openssl');
    execFileSync(
      ssl,
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=IP:127.0.0.1',
        '-keyout',
        'test.key',
        '-out',
        'test.crt',
      ],
      { cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !/^LIVEX_/i.test(key) || /^LIVEX_(?:RUNTIME|PG_BIN|EVIDENCE)$/i.test(key)
      )
    );
    env.NODE_EXTRA_CA_CERTS = join(dir, 'test.crt');
    env.NODE_TLS_REJECT_UNAUTHORIZED = '1';
    const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--run'], {
      stdio: 'inherit',
      windowsHide: true,
      env,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, 'Managed HTTPS integration failed.');
  } finally {
    if (dir.startsWith(join(tmpdir(), 'livex-m4-https-')))
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

// Terminate HTTPS on a separate port and preserve the public Host header for
// the app. The partner has its own internal Host allowlist and separate process.
async function edge(tls, port, remap = false) {
  const server = createServer(tls, (req, res) => {
    const headers = { ...req.headers, connection: 'close' };
    if (remap) headers.host = ip + ':' + port;
    const upstream = request({ host: ip, port, method: req.method, path: req.url, headers }, (reply) => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    res.once('close', () => upstream.destroy());
    upstream.once('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });
  server.listen(0, ip);
  await once(server, 'listening');
  return {
    url: 'https://' + ip + ':' + server.address().port,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

async function exercise() {
  const cert = process.env.NODE_EXTRA_CA_CERTS;
  const dir = join(cert, '..');
  const tls = { cert: await readFile(cert), key: await readFile(join(dir, 'test.key')) };
  const home = join(dir, 'app'),
    provider = join(dir, 'partner');
  await mkdir(home);
  await mkdir(provider);
  const cluster = await localDatabase(join(dir, 'separate-db'));
  let app, counter, partner, server, call;
  try {
    const { user, password, port, database } = cluster.app;
    const db =
      'postgresql://' +
      user +
      ':' +
      password +
      '@' +
      ip +
      ':' +
      port +
      '/' +
      database +
      '?sslmode=verify-full&sslrootcert=' +
      encodeURIComponent(cert);
    // This cluster lives inside the private test directory. Do not change the
    // system service, any real application cluster, or the machine trust store.
    assert(cluster.data.startsWith(dir));
    await copyFile(cert, join(cluster.data, 'server.crt'));
    await copyFile(join(dir, 'test.key'), join(cluster.data, 'server.key'));
    const owner = new pg.Client(cluster.owner);
    await owner.connect();
    try {
      await owner.query('ALTER SYSTEM SET ssl=on');
      await owner.query('SELECT pg_reload_conf()');
      await eventually(async () => (await owner.query('SHOW ssl')).rows[0].ssl === 'on');
    } finally {
      await owner.end();
    }
    const client = new pg.Client(postgresOptions(postgresTarget(db)));
    await client.connect();
    try {
      const transport = (await client.query('SELECT ssl,version FROM pg_stat_ssl WHERE pid=pg_backend_pid()'))
        .rows[0];
      assert.equal(transport.ssl, true);
      console.log(
        'Dedicated PostgreSQL connection negotiated',
        transport.version,
        'with explicit CA and verify-full'
      );
    } finally {
      await client.end();
    }
    await migrate(cluster.owner);
    const web = await freePort();
    app = await edge(tls, web);
    const origin = app.url;
    partner = await partnerProcess({ home: provider, origin });
    counter = await edge(tls, Number(new URL(partner.site).port), true);
    const file = join(dir, 'bindings.json');
    Object.assign(process.env, {
      LIVEX_DATABASE_URL: db,
      LIVEX_WORKSPACE_HOME: home,
      LIVEX_WORKSPACE_PORT: String(web),
      LIVEX_WORKSPACE_ORIGIN: origin,
      LIVEX_ALLOW_SIGNUP: '0',
      LIVEX_SIP_LOOPBACK: '1',
      LIVEX_SIP_PORT: '0',
      LIVEX_CONNECTORS_FILE: file,
    });
    const tenant = (login, name) => {
      const body = { workspace: name, login, name, password: 'Test-' + token() };
      const output = execFileSync(process.execPath, ['scripts/provision.mjs'], {
        windowsHide: true,
        input: JSON.stringify(body),
        encoding: 'utf8',
      });
      return { body, org: JSON.parse(output.trim().split('\n').at(-1)).org };
    };
    const a = tenant('tls-east', '东区接待'),
      b = tenant('tls-west', '西区接待');
    const auth = (process.env.LX_EDGE_GATEWAY = namespace(partner.master, a.org));
    const hook = (process.env.LX_EDGE_HOOK = token());
    const spec = { message: ['reply'], phone: ['book', 'sms'], erp: ['lookup', 'order', 'refund'] };
    const connectors = Object.entries(spec).map(([kind, actions]) => ({
      id: 'secure-' + kind,
      kind,
      actions,
      driver: 'gateway',
      origin: counter.url,
      credentialEnv: 'LX_EDGE_GATEWAY',
      mode: 'sandbox',
      ...(kind === 'message' ? { hookEnv: 'LX_EDGE_HOOK' } : {}),
    }));
    await writeFile(
      file,
      JSON.stringify({
        [a.org]: { connectors, sources: [{ id: 'guide', label: '寄送说明', url: counter.url + '/guide' }] },
      })
    );
    const { startWorkspace } = await import('./enterprise.mjs');
    server = await startWorkspace();
    const { sipPort } = server;
    assert.ok(Number.isInteger(sipPort) && sipPort >= 1024);
    const actor = studioClient(origin),
      other = studioClient(origin);
    await actor.request('trial', {}, 403);
    await actor.request('login', a.body);
    await other.request('login', b.body);
    assert.equal(actor.user.org, a.org);
    assert.equal(other.user.org, b.org);
    assert.match(actor.headers().cookie, /^__Host-lx_staff=/);
    const secure = await fetch(origin + '/api/workspace/login', {
      method: 'POST',
      body: JSON.stringify(a.body),
      headers: { 'Content-Type': 'application/json', 'X-LiveX-Client': 'studio', Origin: origin },
    });
    assert.equal(secure.status, 200);
    for (const attr of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/'])
      assert(secure.headers.get('set-cookie').includes(attr));
    await actor.request('studio', null, 403, { Origin: counter.url });
    const direct = await fetch('http://' + ip + ':' + web + '/health');
    assert.equal(direct.status, 421);
    assert(!(await other.request('integrations')).connectors.some((c) => c.options.length));
    await other.request('connectors/message/bind', { binding: 'secure-message', revision: 0 }, 404);
    await importFixture(actor);
    await actor.request('resources', {
      revision: 0,
      rooms: [],
      appointments: ['展厅咨询'],
      times: ['10:00'],
      days: [0, 1, 2, 3, 4, 5, 6],
      sample: true,
    });
    const start = await actor.request('studio');
    assert.deepEqual(start.transport, { phone: null, message: null, sip: true });
    const { revision } = await actor.request('draft', {
      revision: start.revision,
      draft: { ...start.draft, origins: [counter.url] },
    });
    await actor.request('knowledge', { type: 'url', title: '寄送说明', source: 'guide' });
    await other.request('knowledge', { type: 'url', title: '寄送说明', source: 'guide' }, 403);
    await actor.request('preview', { revision, query: '机场快递打包点在哪里' });
    const channels = start.deployments.map((d) => d.channel);
    await actor.request('publish', {
      revision,
      channels,
      generations: Object.fromEntries(channels.map((k) => [k, 0])),
      note: '八渠道内测',
    });
    const published = await actor.request('studio');
    const routes = endpointMap(published);
    assert.equal(published.deployments.filter((r) => r.version).length, 8);
    assert.equal(published.transport.message, null);
    assert.equal((await actor.request('phone')).enabled, false);
    await assert.rejects(dial({ port: sipPort }, routes.phone.token), /480/);
    for (const c of connectors) {
      const bound = await actor.request('connectors/' + c.kind + '/bind', { binding: c.id, revision: 0 });
      assert.equal(bound.status, 'authorized');
    }
    const status = (await actor.request('studio')).transport;
    assert.deepEqual(status, { phone: 'sandbox', message: 'sandbox', sip: true });
    const available = await actor.request('integrations');
    for (const key of [auth, hook, db, a.body.password]) assert(!JSON.stringify(available).includes(key));
    await actor.request('simulate', { text: '不应发送', nonce: randomUUID() }, 403);
    console.log(
      'Managed HTTPS, Host, secure session, closed enrollment, 2 orgs, scoped registry, 8 releases, SIP before authorization and secret isolation passed'
    );
    const w = guest(origin, routes.widget, { from: counter.url });
    await w.start();
    assert.match((await w.ask('机场快递打包点在哪里')).messages.at(-1).body, /橙色柜台/);
    await guest(origin, routes.widget, { from: origin }).request('config', null, 403);
    const incoming = async (secret, expected = 200) => {
      const raw = JSON.stringify({
        eventId: 'inbound-abcdef',
        contact: 'peer-test-01',
        text: '机场快递打包点在哪里',
      });
      const time = unix();
      const result = await fetch(origin + '/hooks/messages/' + routes.message.token, {
        method: 'POST',
        body: raw,
        headers: {
          'Content-Type': 'application/json',
          'X-LX-Time': time,
          'X-LX-Signature': sign(secret, 'inbox/' + routes.message.token, time, raw),
        },
      });
      assert.equal(result.status, expected);
      return result.json();
    };
    await incoming(auth, 401);
    const message = await incoming(hook);
    assert.equal((await incoming(hook)).replay, true);
    const done = async () =>
      (await actor.request('integrations')).jobs.filter((j) => j.status === 'succeeded');
    await eventually(async () => (await done()).length === 1);
    await other.request('threads/' + message.thread, null, 404);
    const path = 'threads/' + message.thread + '/';
    await actor.request(path + 'claim', {});
    await actor.request(path + 'reply', { text: '柜台可以办理寄送。', nonce: randomUUID() });
    await eventually(async () => (await done()).filter((j) => j.kind === 'message').length === 2);
    const product = await actor.request('connectors/erp/lookup', {
      sku: 'PUMA-VN3-42',
      size: '42',
      revision: 1,
    });
    assert.equal(product.qty, 8);
    assert.equal(product.price, 88900);
    const shopper = guest(origin, routes.web);
    await shopper.start();
    const shoe = (await shopper.ask('PUMA 跑鞋预算 1600 元')).messages.at(-1).cards[0];
    await shopper.act('line', { sku: shoe.sku, size: shoe.preferred, qty: 1 });
    const quote = (await shopper.act('quote', { coupon: false })).cart.quote;
    const order = (await shopper.act('confirm', { quoteId: quote.id, confirm: true })).cart.receipt;
    const confirmed = await eventually(async () => (await done()).find((j) => j.action === 'order'));
    assert.equal(confirmed.receipt.orderId, order.id);
    assert.equal(confirmed.receipt.amount, order.amount);
    assert.equal(confirmed.receipt.currency, 'CNY');
    console.log(
      'Two HTTPS origins, authorized URL, widget Q&A, inbound secret separation, callback replay, operator response, ERP lookup and order confirmed'
    );
    call = await dial({ port: sipPort }, routes.phone.token);
    const detail = () => actor.request('threads/' + call.thread);
    await call.digit(1);
    await eventually(async () => (await detail()).messages.some((m) => m.body.includes('可预约')));
    await call.digit(2);
    const appointment = await eventually(async () =>
      (await detail()).cases.find((c) => c.kind === 'appointment' && c.notification)
    );
    assert.match(appointment.external, /^PHONE-/);
    assert.match(appointment.notification, /^PHONE-/);
    const jobs = await done();
    assert.deepEqual(jobs.map((j) => j.action).sort(), ['book', 'order', 'reply', 'reply', 'sms']);
    for (const j of jobs)
      assert((await actor.request('jobs/' + j.id + '/reconcile', {})).receipt.reconciledAt);
    for (const kind of ['phone', 'message'])
      await actor.request('connectors/' + kind + '/disable', { revision: 1 });
    assert.deepEqual((await actor.request('studio')).transport, { message: null, phone: null, sip: true });
    await incoming(hook, 409);
    await assert.rejects(dial({ port: sipPort }, routes.phone.token), /480/);
    console.log(
      'SIP real UDP via explicit enablement, signed booking and SMS, all 5 receipts read back, disabled routes rejected. All endpoints loopback sandbox.'
    );
  } finally {
    await call?.end();
    await server?.stop();
    app?.close();
    counter?.close();
    await partner?.stop();
    await cluster.stop();
  }
}
if (process.argv.includes('--run')) await exercise();
else await isolate();
