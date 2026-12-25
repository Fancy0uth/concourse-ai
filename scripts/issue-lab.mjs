// Optional self-hosted issue tracker. Only used by the private loopback lab.
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { randomBytes, createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import { runtime } from './runtime.mjs';
import { freePort, waitUntil } from './workspace-postgres.mjs';

const bin = join(runtime, 'issues', 'gitea-1.27.3.exe');
const expected = '7766a720809b28d3a57d7226116c24d21565ff5a332fd3d0a0b8e97bab694211';
const user = 'field-desk';
const key = () => randomBytes(32).toString('hex');

export async function issueLab(home, cluster) {
  if (!cluster?.owner?.port || cluster.owner.host !== '127.0.0.1') throw Error('工单实验仅使用本机临时集群。');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(bin)) hash.update(chunk);
  if (hash.digest('hex') !== expected) throw Error('请重新校验本机工单程序。');
  const dir = join(home, 'desk');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const secrets = join(dir, 'private.json');
  const config = join(dir, 'app.ini');
  const local = await readFile(secrets, 'utf8')
    .then(JSON.parse)
    .catch((e) => {
      if (e.code !== 'ENOENT') throw e;
      return { database: key(), hmac: key(), internal: key(), jwt: key() };
    });
  if (!/^[a-f0-9]{64}$/.test(local.database)) throw Error('缺少工单数据库配置。');
  const save = () => writeFile(secrets, JSON.stringify(local), { mode: 0o600 });
  await save();
  const db = new pg.Client(cluster.owner);
  await db.connect();
  try {
    if (!(await db.query("SELECT 1 FROM pg_roles WHERE rolname='lx_issues'")).rowCount)
      await db.query(
        "CREATE ROLE lx_issues LOGIN PASSWORD '" +
          local.database +
          "' NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB"
      );
    if (!(await db.query("SELECT 1 FROM pg_database WHERE datname='lx_issues'")).rowCount)
      await db.query('CREATE DATABASE lx_issues OWNER lx_issues');
    await db.query('REVOKE CONNECT ON DATABASE lx_issues FROM public');
    await db.query('GRANT CONNECT ON DATABASE lx_issues TO lx_issues');
  } finally {
    await db.end();
  }
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const path = dir.replaceAll('\\', '/');
  await writeFile(
    config,
    `APP_NAME = T2 local helpdesk
RUN_MODE = prod
WORK_PATH = ${path}
[server]
DOMAIN = 127.0.0.1
HTTP_ADDR = 127.0.0.1
HTTP_PORT = ${port}
ROOT_URL = ${origin}/
DISABLE_SSH = true
OFFLINE_MODE = true
APP_DATA_PATH = ${path}/data
[database]
DB_TYPE = postgres
NAME = lx_issues
USER = lx_issues
PASSWD = ${local.database}
HOST = 127.0.0.1:${cluster.owner.port}
SSL_MODE = disable
[security]
INSTALL_LOCK = true
SECRET_KEY = ${local.hmac}
INTERNAL_TOKEN = ${local.internal}
[service]
DISABLE_REGISTRATION = true
REQUIRE_SIGNIN_VIEW = true
ENABLE_NOTIFY_MAIL = false
[oauth2]
JWT_SECRET = ${local.jwt}
[repository]
ROOT = ${path}/repos
DEFAULT_PRIVATE = private
[actions]
ENABLED = false
[mailer]
ENABLED = false
[cron]
ENABLED = false
[log]
MODE = file
ROOT_PATH = ${path}/logs
LEVEL = Warn
`,
    { mode: 0o600 }
  );
  const args = ['--work-path', dir, '--config', config];
  const opts = {
    cwd: dir,
    windowsHide: true,
    timeout: 75000,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      USERPROFILE: process.env.USERPROFILE,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      HOME: process.env.HOME,
      GITEA_WORK_DIR: dir,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'),
    },
  };
  async function cli(...cmd) {
    try {
      return (await promisify(execFile)(bin, [...cmd, ...args], opts)).stdout;
    } catch (e) {
      throw Error('Gitea ' + cmd.slice(0, 3).join(' ') + ' failed (' + e.code + '). See local desk/logs.');
    }
  }
  if (!local.auth) {
    await cli('migrate');
    const users = await cli('admin', 'user', 'list');
    if (!users.includes(user))
      await cli(
        'admin',
        'user',
        'create',
        '--username',
        user,
        '--email',
        'desk@livex.invalid',
        '--random-password',
        '--random-password-length',
        '40',
        '--must-change-password=false'
      );
    const value = (
      await cli(
        'admin',
        'user',
        'generate-access-token',
        '--username',
        user,
        '--token-name',
        'integration-' + key().slice(0, 8),
        '--scopes',
        'read:repository,write:issue,read:user',
        '--raw'
      )
    )
      .trim()
      .split(/\r?\n/)
      .at(-1);
    if (!/^[a-zA-Z0-9_=-]{30,120}$/.test(value)) throw Error('工单接口凭据创建失败。');
    local.auth = value;
    await save();
  }
  if (!local.provision) {
    const value = (
      await cli(
        'admin',
        'user',
        'generate-access-token',
        '--username',
        user,
        '--token-name',
        'setup-' + key().slice(0, 8),
        '--scopes',
        'write:user,write:repository',
        '--raw'
      )
    )
      .trim()
      .split(/\r?\n/)
      .at(-1);
    if (!/^[a-zA-Z0-9_=-]{30,120}$/.test(value)) throw Error('初始化私有库的专用凭据创建失败。');
    local.provision = value;
    await save();
  }
  const server = spawn(bin, ['web', ...args], { ...opts, timeout: 0, stdio: ['ignore', 'pipe', 'pipe'] });
  let startup = '';
  for (const s of [server.stdout, server.stderr])
    s.on('data', (data) => {
      startup = (startup + data).slice(-1200);
    });
  const done = once(server, 'exit');
  async function stop() {
    if (server.exitCode == null && server.signalCode == null) server.kill();
    await done;
  }
  const headers = { Authorization: 'token ' + local.auth, 'Content-Type': 'application/json' };
  const request = (path, body) =>
    fetch(origin + '/api/v1' + path, {
      redirect: 'error',
      method: body ? 'POST' : 'GET',
      headers:
        path === '/user/repos' && body ? { ...headers, Authorization: 'token ' + local.provision } : headers,
      signal: AbortSignal.timeout(5000),
      body: body ? JSON.stringify(body) : undefined,
    });
  try {
    await waitUntil(async () => {
      if (server.exitCode != null)
        throw Error('工单程序启动失败。' + startup.replace(/[a-zA-Z0-9_-]{28,}/g, '[redacted]'));
      return request('/version')
        .then((res) => res.ok)
        .catch(() => false);
    }, 35);
    const current = await request('/user');
    if (current.status !== 200 || (await current.json()).login !== user) throw Error('Gitea 账号未通过校验。');
  } catch (error) {
    await stop();
    throw error;
  }
  const repo = (org) => '/repos/' + user + '/ws-' + org;
  async function provision(org) {
    const r = await request(repo(org));
    if (r.status === 404) {
      const created = await request('/user/repos', { name: 'ws-' + org, private: true, auto_init: false });
      if (![201, 409].includes(created.status)) {
        const why = await created.json().catch(() => ({}));
        throw Error(
          'Gitea repository ' +
            created.status +
            ' ' +
            String(why.message || '')
              .slice(0, 180)
              .replace(/[a-zA-Z0-9_-]{28,}/g, '[redacted]')
        );
      }
      await created.arrayBuffer();
    } else await r.arrayBuffer();
    const check = await request(repo(org));
    if (!check.ok || !(await check.json()).private) throw Error('无法确认私有工单库。');
  }
  return { origin, token: local.auth, stop, repo, provision, request };
}
