import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { browserLab, navigate, click, has, capture, noOverflow } from './m4-browser-kit.mjs';
import { registry } from '../server/workspace/adapters.mjs';

const publicTest = process.argv.includes('--public');
const stamp = new Date().toISOString();
const report = { time: stamp, publicTest, checks: [] };
const hotelAlias = 'BAY-HOTEL',
  siteAlias = 'BAY-FACILITY';
let client = randomUUID(),
  access = randomUUID(),
  hotel = randomUUID(),
  site = 'atrium-r4',
  mode = 'normal',
  bindings = [],
  owner;
let origin,
  calls = 0,
  server;
const smartRoot = 'https://r4.smarthealthit.org';
const hotelRoot = 'https://api.mews-demo.com';
// Never load an operator's credentials for this test. The separate public opt-in
// only reads hotel configuration and the public test server's facility directory.
async function publicExamples() {
  const request = async (url, options = {}) => {
    const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (!response.ok)
      throw Error(
        'Public test service HTTP ' +
          response.status +
          (response.status === 429 ? ' Retry after ' + (response.headers.get('retry-after') || 'later') : '')
      );

    return response;
  };
  const doc = await (await request('https://docs.mews.com/connector-api/guidelines/environments.md')).text();
  const examples = doc.slice(doc.indexOf('API tokens (Gross'), doc.indexOf('API tokens (Net'));
  const sample = (key) =>
    examples.match(new RegExp('\\*\\*' + key + '\\*\\*[^A-Za-z\\n]*([a-zA-Z0-9-]{40,160})'))?.[1];
  client = sample('ClientToken');
  access = sample('AccessToken');
  if (!client || !access) throw Error('Check Mews public demo API guide.');
  const meta = await request(hotelRoot + '/api/connector/v1/configuration/get', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ClientToken: client,
      AccessToken: access,
      Client: 'Concourse workspace 1.0',
    }),
  });
  const entry = (await meta.json())?.Enterprise;
  hotel = entry?.Id;
  assert(hotel && entry.TimeZoneIdentifier && entry.DefaultLanguageCode);
  // The vendor shares this demo among developers. Separate enrollment from
  // the independent application read, even when the first call was successful.
  console.log('Public hotel enrolled. Respecting a 65 s interval before a second read.');
  await delay(65000);
  const list = await request(smartRoot + '/Location?status=active&_count=3&_elements=id,name,status,mode', {
    headers: { Accept: 'application/fhir+json' },
  });
  const place = (await list.json()).entry
    ?.map((v) => v.resource)
    .find(
      (v) =>
        v?.resourceType === 'Location' &&
        v.status === 'active' &&
        v.name &&
        (!v.mode || v.mode === 'instance') &&
        /^[A-Za-z0-9.-]{1,64}$/.test(v.id)
    );
  assert(place);
  site = place.id;
  return { pms: entry.TimeZoneIdentifier, his: place.name };
}
async function localExamples() {
  server = createServer(async (req, res) => {
    calls++;
    const respond = (value) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(value));
    };
    if (mode === 'redirect') {
      res.writeHead(302, { Location: '/other' });
      res.end();
      return;
    }
    if (mode === 'busy') {
      res.writeHead(429, { 'Retry-After': '30' });
      res.end('{}');
      return;
    }
    if (mode === 'denied') {
      res.writeHead(403);
      res.end();
      return;
    }
    if (req.method === 'POST' && req.url === '/api/connector/v1/configuration/get') {
      let raw = '';
      for await (const part of req) raw += part;
      const input = JSON.parse(raw);
      if (
        input.AccessToken === access &&
        input.ClientToken === client &&
        input.EnterpriseId === hotel &&
        Object.keys(input).length === 4 &&
        input.Client
      ) {
        return respond({
          Enterprise: {
            Id: mode === 'wrong' ? randomUUID() : hotel,
            Name: '海湾测试酒店',
            DefaultLanguageCode: 'zh-CN',
            TimeZoneIdentifier: 'Asia/Shanghai',
            Currencies: mode === 'invalid' ? [] : [{ IsDefault: true, IsEnabled: true, Currency: 'CNY' }],
            Email: 'private@example.invalid',
          },
        });
      }
    }
    if (
      req.method === 'GET' &&
      req.url === '/api/r4/Location/' + site + '?_elements=id,name,status,mode' &&
      req.headers.authorization === 'Bearer ' + access &&
      req.headers.accept === 'application/fhir+json'
    )
      return respond({
        resourceType: mode === 'type' ? 'OperationOutcome' : 'Location',
        id: mode === 'wrong' ? 'different' : site,
        name: '一楼服务大厅',
        mode: mode === 'kind' ? 'kind' : 'instance',
        status: mode === 'invalid' ? 'unknown' : mode === 'paused' ? 'suspended' : 'active',
        ...(mode === 'modified' ? { modifierExtension: [{}] } : {}),
        telecom: [{ value: 'private@example.invalid' }],
      });
    res.writeHead(400);
    res.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  return { pms: 'Asia/Shanghai', his: '一楼服务大厅' };
}

try {
  const expected = await (publicTest ? publicExamples : localExamples)();
  const common = { driver: 'native', actions: ['lookup'], mode: 'sandbox' };
  const pms = {
    ...common,
    id: 'fixture-hotel',
    kind: 'pms',
    service: 'mews',
    origin: hotelRoot,
    clientEnv: 'LX_DIRECTORY_TEST_CLIENT',
    credentialEnv: 'LX_DIRECTORY_TEST_KEY',
    portfolio: !publicTest,
    references: [{ reference: hotelAlias, enterpriseId: hotel }],
  };
  const his = {
    ...common,
    id: 'fixture-facility',
    kind: 'his',
    service: 'fhir-r4',
    ...(publicTest
      ? { origin: smartRoot, publicTest: true }
      : { origin: 'https://test.example.org', basePath: '/api/r4', credentialEnv: 'LX_DIRECTORY_TEST_KEY' }),
    references: [{ reference: siteAlias, locationId: site }],
  };
  await browserLab(
    async ({ f, page }) => {
      const a = f.client(),
        b = f.client();
      await a.request('trial', {});
      await b.request('trial', {});
      owner = a.user.org;
      const ops = await f.member(a, 'ops');
      const stage = async (connectors) => {
        const file = join(f.root, 'directory.json');
        await writeFile(file, JSON.stringify({ [owner]: { connectors } }));
        process.env.LX_DIRECTORY_TEST_CLIENT = client;
        process.env.LX_DIRECTORY_TEST_KEY = access;
        try {
          return registry({ file })
            .bindings(owner)
            .map((b) => (publicTest ? b : { ...b, origin }));
        } finally {
          delete process.env.LX_DIRECTORY_TEST_CLIENT;
          delete process.env.LX_DIRECTORY_TEST_KEY;
        }
      };
      const bad = [
        { ...pms, origin: 'https://example.org' },
        { ...pms, mode: 'production' },
        { ...pms, references: [] },
        { ...his, basePath: '/Patient' },
        { ...his, basePath: '/r4/../' },
        { ...his, references: [{ reference: siteAlias, locationId: '../' }] },
        { ...his, references: [...his.references, ...his.references] },
        { ...his, origin: smartRoot, publicTest: true, credentialEnv: 'LX_DIRECTORY_TEST_KEY' },
        { ...his, origin: smartRoot, publicTest: true, mode: 'production' },
        { ...his, publicTest: true, origin: 'https://test.example.org' },
      ];
      for (const spec of bad) await assert.rejects(stage([spec]));
      bindings = await stage([pms, his]);
      for (const { kind, id } of bindings) {
        const path = 'connectors/' + kind + '/';
        const setup = { revision: 0, binding: id };
        await b.request(path + 'bind', setup, 404);
        await ops.request(path + 'bind', setup, 403);
        const before = calls;
        assert.equal((await a.request(path + 'bind', setup)).status, 'declared');
        const input = { revision: 1, confirm: true, query: kind === 'pms' ? hotelAlias : siteAlias };
        await ops.request(path + 'lookup', input, 403);
        await a.request(path + 'lookup', { ...input, confirm: false }, 400);
        await a.request(path + 'lookup', { ...input, query: 'NOT-ALLOWED' }, 404);
        await a.request(path + 'import', input, 400);
        assert.equal(calls, before);
        mode = 'normal';
        const reply = await a.request(path + 'lookup', input);
        assert.match(reply.receipt, /^DIR-[0-9a-f]{20}$/);
        assert(reply.info.includes(expected[kind]));
        const summary = await a.request('integrations');
        const read = summary.connectors.find((c) => c.kind === kind).lastRead;
        assert.equal(read.receipt, reply.receipt);
        assert.equal(read.at, reply.verifiedAt);
        const raw = JSON.stringify([reply, summary]);
        for (const item of [client, access, hotel, site, 'private@example.invalid'])
          assert(!raw.includes(item));
        report.checks.push({
          provider: kind === 'his' ? 'SMART FHIR R4 Location' : 'Mews configuration',
          status: reply.status,
          receipt: reply.receipt,
          verifiedAt: reply.verifiedAt,
          matched: true,
        });
        if (!publicTest) {
          mode = 'busy';
          const beforeBusy = calls;
          assert.match((await a.request(path + 'lookup', input, 502)).error, /429.*30 秒/);
          assert.equal(calls, beforeBusy + 1);
          for (mode of [
            'wrong',
            'invalid',
            'redirect',
            'denied',
            ...(kind === 'his' ? ['type', 'kind', 'modified'] : []),
          ])
            await a.request(path + 'lookup', input, 502);
          if (kind === 'his') {
            mode = 'paused';
            assert.equal((await a.request(path + 'lookup', input)).status, 'suspended');
          }
        }
      }
      if (!publicTest) {
        mode = 'normal';
        const admin = await page('facility', 1340, 920);
        const [name, value] = a.headers().cookie.split('=');
        await admin.context().addCookies([{ name, value, url: f.origin, httpOnly: true }]);
        await admin.goto(f.origin);
        await navigate(admin, 'integrations');
        await click(admin, /医院行政服务/);
        await admin.getByPlaceholder('请输入管理员登记的内部编号').fill(siteAlias);
        await admin.getByLabel(/确认按已登记编号/).check();
        await click(admin, '查询外部系统');
        await has(admin, /一楼服务大厅/);
        await capture(admin, 'directory');
        await admin.setViewportSize({ width: 390, height: 844 });
        await noOverflow(admin, 'facility');
        await admin.close();
      }
      const audit = await f.db.tx(owner, null, (q) =>
        q.all("SELECT * FROM audit WHERE action='connector.lookup' AND subject IN ('pms','his')")
      );
      assert(audit.length >= 2);
      for (const value of [client, access, hotel, site, siteAlias, hotelAlias, expected.pms, expected.his])
        assert(!JSON.stringify(audit).includes(value));
      bindings = await stage([
        { ...pms, references: [{ reference: hotelAlias, enterpriseId: randomUUID() }] },
        his,
      ]);
      await a.request('connectors/pms/lookup', { query: hotelAlias, confirm: true, revision: 1 }, 409);
      await a.request('connectors/his/disable', { revision: 1 });
      await a.request('connectors/his/lookup', { query: siteAlias, confirm: true, revision: 2 }, 409);
      assert.equal((await a.request('billing')).orders.length, 0);
      assert(!(await a.request('integrations')).connectors.some((c) => c.lastRead));
    },
    {
      prepare: async ({ partner }) => {
        const base = registry({ partner });
        return { bindings: (org) => [...base.bindings(org), ...(org === owner ? bindings : [])] };
      },
    }
  );
  if (process.env.LIVEX_EVIDENCE)
    await writeFile(
      join(process.env.LIVEX_EVIDENCE, publicTest ? 'directory-public.json' : 'directory.json'),
      JSON.stringify(report, null, 2)
    );
  console.log(
    publicTest ? 'Public demo endpoints' : 'Loopback protocol fixtures',
    'Mews configuration + FHIR Location, administrator approval, ID match, scope revocation, limited audit and zero orders passed.'
  );
} finally {
  server?.close();
  delete process.env.LX_DIRECTORY_TEST_CLIENT;
  delete process.env.LX_DIRECTORY_TEST_KEY;
}
