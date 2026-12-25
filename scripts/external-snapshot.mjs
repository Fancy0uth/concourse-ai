/**
 * Coordinated cold backup for a dedicated external PostgreSQL 18 database.
 * Only restore trusted, independently verified archives into a fresh database.
 * The application role never invokes a dump or handles the maintenance secret.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { verifyStores } from '../server/workspace/store-identity.mjs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import pg from 'pg';
import { postgresOptions, postgresTarget } from '../server/workspace/postgres-url.mjs';
import { runtime } from './runtime.mjs';
import { lockHome } from './workspace-home.mjs';
import { fresh, scan } from './workspace-snapshot.mjs';

const sha = (value) => createHash('sha256').update(value).digest('hex');
const restricted = { mode: 0o600, flag: 'wx' };
const create = (dir) => mkdir(dir, { mode: 0o700 });
const guard = (ok, message) => {
  if (!ok) throw Object.assign(Error(message), { public: true });
};
const pgBin = process.env.LIVEX_PG_TOOLS || join(runtime, 'pg18-client');
const exe = (name) => join(pgBin, name + (process.platform === 'win32' ? '.exe' : ''));
const envKeys = /^(PATH|SystemRoot|WINDIR|TEMP|TMP|LANG|APPDATA|LOCALAPPDATA|USERPROFILE|HOME)$/i;

function target(url) {
  guard(url, '请单独设置 LIVEX_MAINTENANCE_URL。');
  const details = postgresTarget(url);
  guard(details.user !== 'lx_console', '请使用独立维护账号。');
  return details;
}

async function clientTool(name, t, args) {
  const dir = await mkdtemp(join(tmpdir(), 'lx-maint-'));
  const pass = join(dir, 'pgpass');
  const escape = (s) => s.replace(/[:\\]/g, (m) => '\\' + m);
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => envKeys.test(key))),
    PGPASSFILE: pass,
    PGUSER: t.user,
    PGHOST: t.host,
    PGPORT: t.port,
    PGDATABASE: t.db,
    PGSSLMODE: t.tls,
    PGCONNECT_TIMEOUT: '10',
    ...(t.root ? { PGSSLROOTCERT: t.root } : {}),
  };
  try {
    await writeFile(pass, [t.host, t.port, t.db, t.user, t.secret].map(escape).join(':') + '\n', restricted);
    const child = spawn(exe(name), ['--no-password', ...args], {
      env,
      cwd: dir,
      windowsHide: true,
      stdio: 'ignore',
      timeout: 3600000,
    });
    const [code] = await once(child, 'close');
    guard(code === 0, name + ' 未完成，请核对客户端版本、RLS 备份权限、数据库及目标目录。');
  } finally {
    if (existsSync(pass)) await unlink(pass);
    await rmdir(dir);
  }
}

async function exclusive(config, fn) {
  const t = target(config);
  guard(
    existsSync(exe('pg_dump')) && existsSync(exe('pg_restore')),
    '请安装 PostgreSQL 18 客户端并设置 LIVEX_PG_TOOLS。'
  );
  const client = new pg.Client({
    ...postgresOptions(t),
    application_name: 'livex_offline_maintenance',
    connectionTimeoutMillis: 10000,
  });
  let lost = false;
  client.on('error', () => {
    lost = true;
  });
  await client.connect();
  try {
    const one = async (sql, values) => (await client.query(sql, values)).rows[0];
    const flags = await one(`SELECT current_setting('server_version_num')::int AS major,
      pg_try_advisory_lock(hashtext('livex.workspace')) AS writer,
      pg_try_advisory_lock(hashtext('livex-workspace-migrate')) AS migration,
      (SELECT count(*) FROM pg_roles WHERE rolname='lx_console' AND NOT rolsuper AND NOT rolbypassrls) AS ready`);
    guard(
      flags.major >= 180000 && flags.major < 190000 && flags.ready === '1',
      '需要 PostgreSQL 18 和受限 lx_console 角色。'
    );
    guard(flags.writer && flags.migration, '请先停止工作台与迁移任务。');
    await client.query('SET row_security=off');
    const native = async (name, args) => {
      guard(!lost, '维护连接已断开。');
      await clientTool(name, t, args);
      guard(!lost, '维护连接已断开。');
      await one('SELECT 1');
    };
    return await fn(one, native);
  } finally {
    await client.end();
  }
}
async function snapshotCounts(one) {
  const tables = [
    'orgs',
    'members',
    'routes',
    'releases',
    'deployments',
    'documents',
    'threads',
    'messages',
    'cases',
    'jobs',
    'charges',
    'leads',
    'tags',
    'events',
    'audit',
  ];
  const fields = tables.map((t) => '(SELECT count(*) FROM lx.' + t + ') AS ' + t);
  const result = await one(`SELECT installation, (SELECT max(version) FROM lx.schema_version) AS version,
    ${fields.join(',')} FROM lx.schema_version WHERE version=1`);
  guard(result?.installation && result.version === 4, '需要匹配的 M4 数据库版本。');
  return result;
}
async function validateHome(home, installation) {
  const allowed = ['.external-installation', '.workspace-lock', '.workspace-service', 'stores'];
  guard(
    (await readdir(home)).every((v) => allowed.includes(v)),
    '维护目录应仅包含外部工作台的数据和标记文件。'
  );
  for (const k of ['.external-installation', '.workspace-service'])
    guard((await lstat(join(home, k))).isFile(), '目录缺少数据绑定或停机记录。');
  guard((await readFile(join(home, '.workspace-service'), 'utf8')).startsWith('stopped '), '请先正常停止工作台。');
  guard(
    (await readFile(join(home, '.external-installation'), 'utf8')) === installation,
    '数据库与本地门店目录不匹配。'
  );
}
const result = (info, checksum) => ({
  format: info.format,
  created: info.created,
  counts: info.counts,
  files: info.tree.files.length,
  bytes: info.tree.files.reduce((n, f) => n + f.bytes, 0),
  checksum,
});
export async function backupExternal(url, home, destination) {
  const out = await fresh(home, destination);
  const release = await lockHome(home, 'external-backup');
  try {
    return await exclusive(url, async (one, native) => {
      const counts = await snapshotCounts(one);
      await validateHome(home, counts.installation);
      const { tenants } = await one('SELECT ARRAY(SELECT id FROM lx.orgs) AS tenants');
      verifyStores(home, tenants);
      await create(out);
      const payload = join(out, 'payload'),
        store = join(payload, 'workspace');
      await create(payload);
      await create(store);
      await native('pg_dump', [
        '--format=custom',
        '--schema=lx',
        '--strict-names',
        '--exclude-table-data=lx.logins',
        '--exclude-table-data=lx.invitations',
        '--file',
        join(payload, 'lx.dump'),
      ]);
      await scan(home, store, true);
      verifyStores(store, tenants);
      guard(isDeepStrictEqual(counts, await snapshotCounts(one)), '备份期间数据库发生变化。');
      await validateHome(home, counts.installation);
      const info = {
        format: 'livex-m4-external-1',
        created: new Date().toISOString(),
        counts,
        tree: await scan(payload),
      };
      const data = JSON.stringify(info),
        checksum = sha(data);
      await writeFile(join(out, 'manifest.json'), data, restricted);
      await writeFile(join(out, 'manifest.sha256'), checksum, restricted);
      return result(info, checksum);
    });
  } finally {
    await release();
  }
}
async function inspect(folder, expected) {
  guard(/^[a-f0-9]{64}$/.test(expected || ''), '需要在备份时单独保存的 SHA-256 摘要。');
  for (const k of ['manifest.json', 'manifest.sha256'])
    guard((await lstat(join(folder, k))).isFile(), '需要完整的备份清单。');
  const data = await readFile(join(folder, 'manifest.json'), 'utf8');
  guard(
    sha(data) === expected && (await readFile(join(folder, 'manifest.sha256'), 'utf8')) === expected,
    '备份清单摘要不匹配。'
  );
  const info = JSON.parse(data),
    payload = join(folder, 'payload');
  guard(
    info.format === 'livex-m4-external-1' && isDeepStrictEqual(await scan(payload), info.tree),
    '备份文件不完整或有修改。'
  );
  await validateHome(join(payload, 'workspace'), info.counts.installation);
  return { info, payload };
}
export async function verifyExternal(folder, expected) {
  const { info } = await inspect(folder, expected);
  return result(info, expected);
}
export async function restoreExternal(url, folder, destination, expected) {
  const out = await fresh(folder, destination);
  const { info, payload } = await inspect(folder, expected);
  return exclusive(url, async (one, native) => {
    const used = await one(`SELECT 1 WHERE EXISTS(SELECT 1 FROM pg_namespace
      WHERE nspname !~ '^pg_' AND nspname NOT IN ('public','information_schema')) OR
      EXISTS(SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace) OR
      EXISTS(SELECT 1 FROM pg_proc WHERE pronamespace='public'::regnamespace)`);
    guard(!used, '目标必须是全新专用空库，不能覆盖既有数据。');
    await create(out);
    const marker = join(out, '.incomplete');
    await writeFile(marker, 'restoring', restricted);
    const source = join(payload, 'workspace');
    const copied = await scan(source, out);
    guard(isDeepStrictEqual(copied, await scan(source)), '还原期间文件发生变化。');
    await inspect(folder, expected);
    await native('pg_restore', [
      '--single-transaction',
      '--exit-on-error',
      '--no-owner',
      '--dbname',
      target(url).db,
      join(payload, 'lx.dump'),
    ]);
    guard(
      isDeepStrictEqual(info.counts, await snapshotCounts(one)),
      '还原前后业务表统计不一致，请隔离目标并复查。'
    );
    await writeFile(join(out, '.reset-on-open'), expected, restricted);
    await unlink(marker);
    return result(info, expected);
  });
}

if (resolve(process.argv[1] || '.') === fileURLToPath(import.meta.url)) {
  try {
    const [action, source, dest, hash] = process.argv.slice(2);
    guard(
      source && ['backup', 'verify', 'restore'].includes(action),
      '请指定 backup、verify 或 restore 及备份目录。'
    );
    const url = process.env.LIVEX_MAINTENANCE_URL;
    if (action === 'backup') guard(process.env.LIVEX_WORKSPACE_HOME, '请明确指定 LIVEX_WORKSPACE_HOME。');
    if (action === 'restore') guard(dest, '还原需要一个不存在的新目录。');
    const info =
      action === 'backup'
        ? await backupExternal(url, resolve(process.env.LIVEX_WORKSPACE_HOME), resolve(source))
        : action === 'verify'
          ? await verifyExternal(resolve(source), dest)
          : await restoreExternal(url, resolve(source), resolve(dest), hash);
    console.log(JSON.stringify(info));
  } catch (e) {
    console.error('[M4] 独立数据库维护失败。', e.public || e.status ? e.message : e.code || e.name);
    process.exitCode = 1;
  }
}
