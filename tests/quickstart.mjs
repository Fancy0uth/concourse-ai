import { fork } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { rm, realpath, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { project } from '../scripts/runtime.mjs';

const profile = 'check-' + randomUUID();
const dir = join(project, '.runtime', 'showrooms', profile);
const command = new URL('../scripts/start-local.mjs', import.meta.url);
let base;
let child;
function launch() {
  return fork(command, [], {
    cwd: project, env: { ...process.env, CONCOURSE_PROFILE: profile, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true,
  });
}
async function start() {
  child = launch();
  let log = '';
  child.stderr.on('data', (data) => { log += data; });
  const route = await Promise.race([
    once(child, 'message', { signal: AbortSignal.timeout(60_000) }).then(([r]) => r),
    once(child, 'exit').then(() => { throw Error(log.slice(-450)); }),
  ]);
  assert(route.ready && /^http:\/\/127\.0\.0\.1:\d+$/.test(route.base));
  base = route.base;
}
async function stop() {
  if (child?.exitCode !== null || !child.connected) return;
  const exit = once(child, 'exit', { signal: AbortSignal.timeout(10_000) });
  child.send('stop');
  const [code] = await exit;
  assert.equal(code, 0);
}
async function api(path, body, key, status = 200) {
  const r = await fetch(base + '/api/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    signal: AbortSignal.timeout(12_000),
    headers: { 'content-type': 'application/json', ...(key && { authorization: 'Bearer ' + key }) },
    body: JSON.stringify(body),
  });
  const payload = await r.text();
  assert.equal(r.status, status, path + ' returned ' + r.status);
  return r.ok && payload ? JSON.parse(payload) : null;
}
const chat = async (key, message) => (await api('visit/chat', { message }, key)).session;
try {
  await start();
  const secondary = launch();
  let error = '';
  secondary.stderr.on('data', (d) => { error += d; });
  try {
    const [status] = await once(secondary, 'exit', { signal: AbortSignal.timeout(15_000) });
    assert.notEqual(status, 0);
    assert.match(error, /演示目录/);
  } finally {
    if (secondary.exitCode === null) secondary.kill();
  }
  const page = await fetch(base + '/?kiosk');
  assert.match(await page.text(), /Concourse AI/);
  const blocked = await fetch(base + '/api/bootstrap', { headers: { origin: 'https://example.invalid' } });
  assert.equal(blocked.status, 403);
  await blocked.text();
  await api('bogus', undefined, null, 404);
  const docs = async () => (await api('bootstrap')).knowledgeBase.filter(d => d.id === 'kb-quickstart-t2');
  const manual = await docs();
  assert.equal(manual.length, 1);
  assert.equal(manual[0].pageCount, 4);
  assert.equal(manual[0].index, 'keyword');
  assert.deepEqual(manual[0].ocrPages, []);
  assert.equal((await api('media/status')).video, false);
  const { secret } = await api('visit/start', {});
  const answered = await chat(secret, '雨伞借还柜的解锁口令是什么');
  assert.match(answered.messages.at(-1).text, /蓝鲸七号[\s\S]*第 2 页/);
  const route = await chat(secret, 'B12 登机口怎么走，顺便查 PUMA 42 码');
  assert.equal(route.activeRouteId, 'b12');
  assert.equal(route.navigation.distanceMeters, 165);
  assert.deepEqual(route.activeProducts.map(x => x.stockBySize['42']), [3, 1]);
  assert.equal((await chat(secret, '去星巴克')).activeRouteId, 'starbucks');
  for (const message of ['不要去 B12', 'B12 还是 B13', '12 号登机口']) {
    assert.equal((await chat(secret, message)).activeRouteId, 'starbucks', message);
  }
  const { code } = await api('visit/issue', {}, secret);
  const mobile = await api('visit/claim', { code });
  assert.equal(mobile.session.activeRouteId, 'starbucks');
  await api('visit/claim', { code }, null, 410);
  await api('visit/current', undefined, secret, 410);
  await api('bootstrap', undefined, mobile.secret, 403);
  await stop();
  const saved = JSON.parse(await readFile(join(dir, 'livex-db.json'), 'utf8'));
  assert(!JSON.stringify(saved).includes(mobile.secret));
  await start();
  assert.equal((await docs()).length, 1);
  const resumed = await api('visit/current', undefined, mobile.secret);
  assert.equal(resumed.session.activeRouteId, 'starbucks');
  await api('visit/end', {}, mobile.secret, 204);
  await api('visit/current', undefined, mobile.secret, 410);
  console.log('Quickstart passed: local-only launch, profile lock, PDF, route, stock, refusals, one-use handoff and restart.');
} finally {
  try { await stop(); } finally {
    if (child?.exitCode === null) child.kill();
    if (await realpath(dir).catch(() => '') === dir && /^check-[0-9a-f-]{36}$/.test(profile))
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
