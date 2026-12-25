// Boot the same sandbox as npm run m4, without any optional connector applications.
// Requires local PostgreSQL tools (bundled on Windows x64) and a browser.
import { configureWorkspace } from '../scripts/start-workspace.mjs';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { chromium } from 'playwright';

async function pickPort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}
const temporary = await realpath(tmpdir());
const base = await mkdtemp(join(temporary, 'concourse-workspace-'));
const port = await pickPort();
let partner = await pickPort();
while (partner === port) partner = await pickPort();
Object.assign(process.env, {LIVEX_CONNECTORS_FILE:'ignore-this-test-path', LIVEX_WORKSPACE_ORIGIN:'https://example.invalid'});
configureWorkspace(base,port,partner);
assert.equal(process.env.LIVEX_AIRPORT_DATA,'0');
for (const option of ['LIVEX_DATABASE_URL','LIVEX_CONNECTORS_FILE','LIVEX_MEDIA_KEY','LIVEX_WORKSPACE_ORIGIN'])
  assert(!process.env[option]);
let service, browser;
try {
  const { startWorkspace } = await import('../scripts/enterprise.mjs');
  service = await startWorkspace();
  assert.equal(service.origin, 'http://127.0.0.1:' + port);
  browser = await chromium.launch({channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true});
  const page = await browser.newPage({viewport: {width: 1440, height: 930}});
  const network = [];
  page.on('request', r => {
    if (/^https?:/.test(r.url()) && new URL(r.url()).hostname !== '127.0.0.1') network.push(r.resourceType());
  });
  await page.goto(service.origin);
  const click = name => page.getByRole('button', { name, exact: true }).first().click();
  const ready = () => page.getByText('8 / 8 已发布', { exact: false }).first().waitFor();
  await click('创建试用空间');
  await ready();
  await page.reload();
  await ready();
  await click('编辑配置');
  await page.getByLabel('对外名称').fill('航站服务向导');
  await click('保存并预览');
  await click('选择渠道发布');
  await click('全选渠道');
  await page.locator('dialog textarea').fill('验证全渠道发布');
  await click('确认发布到 8 个渠道');
  await page.getByText('已发布到所选渠道。', {exact:false}).first().waitFor();
  await click('返回渠道');
  await page.getByText('线上 v2', {exact:false}).first().waitFor();
  assert.equal(network.length, 0);
  console.log('Workspace passed: clean sandbox, PostgreSQL, trial creation, eight channels, reload, preview and v2 publish.');
} finally {
  await browser?.close();
  await service?.stop();
  if (dirname(base) === temporary && await realpath(base) === base)
    await rm(base, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
}
