// Private local PostgreSQL cluster. No system service, PATH change or trust authentication.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import pg from 'pg';
import { project } from './runtime.mjs';

export async function freePort() {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

const bin =
  process.env.LIVEX_PG_BIN || join(project, 'node_modules', '@embedded-postgres', 'windows-x64', 'native', 'bin');
const exe = (name) => join(bin, name + (process.platform === 'win32' ? '.exe' : ''));
function run(name, args) {
  return new Promise((resolve, reject) => {
    // Windows postgres inherits handles from pg_ctl. Never hold a Node pipe
    // open on a long-lived database server. pg_ctl -w waits for readiness.
    const starting = name === 'pg_ctl' && args.at(-1) === 'start';
    const p = spawn(exe(name), args, {
      windowsHide: true,
      stdio: starting ? 'ignore' : ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        LANG: 'C',
        LC_ALL: 'C',
        USERPROFILE: process.env.USERPROFILE,
        HOME: process.env.HOME,
      },
    });
    let log = starting ? 'See postgres.log in the selected workspace.' : '';
    for (const stream of [p.stdout, p.stderr])
      stream?.on('data', (data) => {
        log = (log + data).slice(-1400);
      });
    p.once('error', reject);
    p.once('close', (code) => (code === 0 ? resolve(log) : reject(Error(name + ' exit ' + code + ': ' + log))));
  });
}

export async function localDatabase(home) {
  if (!existsSync(exe('pg_ctl')))
    throw Error('需要 PostgreSQL 18 的 bin 目录。请安装可选依赖或设置 LIVEX_PG_BIN。');
  await mkdir(home, { recursive: true, mode: 0o700 });
  const data = join(home, 'pg-data');
  const local = join(home, 'cluster.json');
  const stopped = join(home, '.cluster-clean');
  const log = join(home, 'postgres.log');
  const fresh = !existsSync(local);
  if (fresh) {
    if (
      ['stores', '.workspace-service', '.cluster-clean', '.reset-on-open'].some((k) => existsSync(join(home, k)))
    )
      throw Error('现有工作空间的本机集群资料不完整，请恢复整套备份。');
    if (existsSync(join(data, 'PG_VERSION'))) throw Error('现有数据缺失 cluster.json，请还原整套目录。');
    const secret = () => randomBytes(36).toString('hex');
    await writeFile(local, JSON.stringify({ owner: secret(), runtime: secret() }), { mode: 0o600, flag: 'wx' });
  }
  const keys = JSON.parse(await readFile(local, 'utf8'));
  if (![keys.runtime, keys.owner].every((s) => /^[a-f0-9]{72}$/.test(s))) throw Error('本地数据库配置损坏。');
  if (!existsSync(join(data, 'PG_VERSION'))) {
    if (!fresh) throw Error('本机数据库缺失，请恢复整套备份。');
    const pw = join(home, '.init-' + randomBytes(15).toString('hex'));
    await writeFile(pw, keys.owner + '\n', { mode: 0o600, flag: 'wx' });
    try {
      await run('initdb', [
        '-D',
        data,
        '-U',
        'lx_owner',
        '--auth=scram-sha-256',
        '--pwfile=' + pw,
        '--encoding=UTF8',
        '--locale=C',
        '--no-instructions',
      ]);
    } finally {
      await unlink(pw);
    }
  }
  const port = await freePort();
  const base = { host: '127.0.0.1', port, database: 'postgres', connectionTimeoutMillis: 7000 };
  const owner = { ...base, user: 'lx_owner', password: keys.owner };
  const app = { ...base, user: 'lx_console', password: keys.runtime };
  if (existsSync(stopped)) await unlink(stopped);
  await run('pg_ctl', [
    '-D',
    data,
    '-s',
    '-w',
    '-t',
    '40',
    '-l',
    log,
    '-o',
    '-h 127.0.0.1 -p ' +
      port +
      ' -c max_connections=60 -c log_min_error_statement=panic -c log_parameter_max_length_on_error=0',
    'start',
  ]);
  let stopping;
  const stop = () =>
    (stopping ??= run('pg_ctl', ['-D', data, '-s', '-w', '-m', 'fast', '-t', '40', 'stop']).then(() =>
      writeFile(stopped, new Date().toISOString(), { mode: 0o600 })
    ));
  try {
    const conn = new pg.Client(owner);
    await conn.connect();
    try {
      const { rowCount } = await conn.query("SELECT 1 FROM pg_roles WHERE rolname='lx_console'");
      if (!rowCount)
        await conn.query(
          `CREATE ROLE lx_console LOGIN PASSWORD '${keys.runtime}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`
        );
      await conn.query('ALTER ROLE lx_console SET search_path = lx, pg_catalog');
    } finally {
      await conn.end();
    }
    return { app, owner, stop, port, data };
  } catch (error) {
    await stop();
    throw error;
  }
}

export async function waitUntil(check, seconds = 10) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    if (await check()) return;
    await wait(200);
  }
  throw Error('启动检查超时。');
}
