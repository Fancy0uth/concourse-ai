import { constants, createReadStream, existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, unlink, writeFile } from 'node:fs/promises';
import { join, relative, dirname, basename, isAbsolute, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { workspaceHome, lockHome } from './workspace-home.mjs';
import { holdRestoredOrders } from '../server/workspace/order-relay.mjs';
import { verifyStores } from '../server/workspace/store-identity.mjs';

const ensure = (ok, message) => {
  if (!ok) throw Object.assign(Error(message), { public: true });
};
const privateMode = { flag: 'wx', mode: 0o600 };
const create = (path) => mkdir(path, { mode: 0o700 });
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
async function hashFile(file) {
  const sum = createHash('sha256');
  for await (const bytes of createReadStream(file)) sum.update(bytes);
  return sum.digest('hex');
}
export async function fresh(source, destination) {
  const base = await realpath(source),
    out = join(await realpath(dirname(destination)), basename(destination));
  const to = relative(base, out);
  ensure(to === '..' || isAbsolute(to) || to.startsWith('..' + sep), '备份或恢复目标不能放在来源目录内。');
  ensure(!existsSync(out), '目标必须是新目录，不可覆盖。');
  return out;
}
async function assertCold(home) {
  for (const entry of ['cluster.json', 'pg-data/PG_VERSION', 'pg-data/global/pg_control', '.cluster-clean']) {
    ensure(
      existsSync(join(home, entry)) && (await lstat(join(home, entry))).isFile(),
      '请使用已正常停止的本机 M4 完整数据目录。'
    );
  }
  for (const entry of ['pg-data/postmaster.pid', '.incomplete', '.reset-on-open', 'livex-db.json']) {
    ensure(!existsSync(join(home, entry)), '数据仍在使用或目录尚未就绪。');
  }
  if (existsSync(join(home, '.workspace-service')))
    ensure(
      (await readFile(join(home, '.workspace-service'), 'utf8')).startsWith('stopped '),
      '请正常停止工作台后再备份。'
    );
  ensure(
    (await readFile(join(home, 'pg-data', 'PG_VERSION'), 'utf8')).trim() === '18',
    '仅支持相同平台的 PostgreSQL 18 本机集群。'
  );
}
// Only names enumerated from disk are ever opened. A manifest is never treated
// as a list of filesystem instructions, even on a failed verification.
export async function scan(home, dest, locked = false) {
  ensure((await lstat(home)).isDirectory(), '数据根目录不能是链接。');
  const dirs = [],
    files = [];
  async function walk(folder) {
    for (const name of (await readdir(join(home, folder))).sort()) {
      if (!folder && locked && ['.workspace-lock', '.contact-key'].includes(name)) continue;
      const path = folder ? folder + '/' + name : name;
      const st = await lstat(join(home, path));
      ensure(
        !st.isSymbolicLink() && (st.isFile() || st.isDirectory()),
        '请移除链接、外置表空间或特殊文件后再操作。'
      );
      if (st.isDirectory()) {
        dirs.push(path);
        if (dest) await create(join(dest, path));
        await walk(path);
      } else files.push({ path, bytes: st.size });
    }
  }
  await walk('');
  let cursor = 0;
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      while (cursor < files.length) {
        const item = files[cursor++];
        const source = join(home, item.path);
        item.sha256 = await hashFile(source);
        if (dest) {
          const target = join(dest, item.path);
          await copyFile(source, target, constants.COPYFILE_EXCL);
          ensure((await hashFile(target)) === item.sha256, '目标文件校验失败。');
        }
      }
    })
  );
  return { dirs, files };
}
function summary(info, checksum) {
  return {
    created: info.created,
    files: info.tree.files.length,
    bytes: info.tree.files.reduce((s, f) => s + f.bytes, 0),
    checksum,
  };
}
export async function backup(home, target) {
  ensure(!process.env.LIVEX_DATABASE_URL, '外部 PostgreSQL 必须单独备份并协调业务数据的一致性。');
  const out = await fresh(home, target);
  await assertCold(home);
  const unlock = await lockHome(home, 'backup');
  try {
    await assertCold(home);
    await create(out);
    const dest = join(out, 'payload');
    await create(dest);
    const tree = await scan(home, dest, true);
    await assertCold(home);
    const info = {
      format: 'livex-m4-local-1',
      platform: process.platform,
      arch: process.arch,
      created: new Date().toISOString(),
      tree,
    };
    const data = JSON.stringify(info);
    const checksum = sha256(data);
    await writeFile(join(out, 'manifest.json'), data, privateMode);
    await writeFile(join(out, 'manifest.sha256'), checksum, privateMode);
    return summary(info, checksum);
  } finally {
    await unlock();
  }
}
async function manifest(folder, expected) {
  for (const name of ['manifest.json', 'manifest.sha256'])
    ensure((await lstat(join(folder, name))).isFile(), '清单格式错误。');
  const data = await readFile(join(folder, 'manifest.json'), 'utf8');
  const checksum = sha256(data);
  ensure(
    checksum === (await readFile(join(folder, 'manifest.sha256'), 'utf8')) && (!expected || checksum === expected),
    '清单校验失败。'
  );
  const info = JSON.parse(data);
  ensure(
    info.format === 'livex-m4-local-1' && info.arch === process.arch && info.platform === process.platform,
    '备份版本或平台不匹配。'
  );
  const src = join(folder, 'payload');
  await assertCold(src);
  ensure(isDeepStrictEqual(info.tree, await scan(src)), '备份内容不完整或文件已被修改。');
  return { info, checksum, src };
}
export async function verify(folder, expected) {
  const { info, checksum } = await manifest(folder, expected);
  return summary(info, checksum);
}
export async function restore(folder, destination, expected) {
  ensure(!process.env.LIVEX_DATABASE_URL, '仅可还原本机集群。');
  const out = await fresh(folder, destination);
  const { info, checksum, src } = await manifest(folder, expected);
  await create(out);
  const marker = join(out, '.incomplete');
  await writeFile(marker, 'incomplete', privateMode);
  ensure(isDeepStrictEqual(info.tree, await scan(src, out)), '备份在还原过程中发生了变化。');
  await writeFile(join(out, '.reset-on-open'), checksum, privateMode);
  await unlink(marker);
  return summary(info, checksum);
}
export async function invalidateRestore(home, db, { external = false } = {}) {
  const marker = join(home, '.reset-on-open');
  if (!existsSync(marker)) return;
  // Old cookies, invites, visitor sessions and ambiguous deliveries must not
  // spring back to life just because the server was restored to an earlier state.
  const orgs = await db.orgs();
  verifyStores(home, orgs);
  for (const org of orgs) {
    await db.tx(org, null, async (q) => {
      await q.run('DELETE FROM logins WHERE org=$1', [org]);
      await q.run('UPDATE invitations SET revoked=true WHERE NOT revoked AND used_by IS NULL');
      if (external) {
        // A new environment must explicitly authorize deliveries and reopen its publications.
        await q.run(
          'UPDATE deployments SET generation=generation+1,previous=coalesce(version,previous),version=NULL'
        );
        await q.run("UPDATE connectors SET status='disabled',revision=revision+1,detail='已恢复，请重新授权。'");
      } else await q.run('UPDATE deployments SET generation=generation+1');
      await q.run("UPDATE threads SET status='closed',token_hash=NULL,assignee=NULL WHERE status<>'closed'");
      await q.run(`WITH paused AS (
        UPDATE jobs SET status='uncertain',issue='从备份恢复，需先核对外部记录。',lease=null,updated_at=now()
        WHERE status IN ('queued','processing') RETURNING case_id,action
      ) UPDATE cases SET status='attention',updated_at=now() WHERE id IN (SELECT case_id FROM paused WHERE action<>'sms')`);
      // A historic backup cannot prove that an opt-in is still valid.
      await q.run(
        "UPDATE leads SET status='expired',sealed=NULL,closed_at=now(),next_at=NULL,revision=revision+1 WHERE closed_at IS NULL"
      );
      await holdRestoredOrders(home, q);
      await q.audit('workspace.restore', org, { sessionsRevoked: true, external });
    });
  }
  await unlink(marker);
}
if (resolve(process.argv[1] || '.') === fileURLToPath(import.meta.url)) {
  try {
    const [action, source, destination, expected] = process.argv.slice(2);
    ensure(
      source && ['backup', 'restore', 'verify'].includes(action) && (action !== 'restore' || destination),
      '需要备份目录。恢复时还需指定全新目录，可选填原清单摘要。'
    );
    const data =
      action === 'backup'
        ? await backup(workspaceHome(), resolve(source))
        : action === 'verify'
          ? await verify(resolve(source), destination)
          : await restore(resolve(source), resolve(destination), expected);
    console.log(JSON.stringify(data));
  } catch (e) {
    console.error('[M4] 备份或恢复未完成。', e.public ? e.message : e.code || e.name);
    process.exitCode = 1;
  }
}
