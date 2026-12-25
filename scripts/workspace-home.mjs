import { readFile, writeFile, unlink, mkdir, lstat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { runtime } from './runtime.mjs';

export const workspaceHome = () =>
  resolve(
    process.env.LIVEX_WORKSPACE_HOME || join(runtime, process.env.LIVEX_DATABASE_URL ? 'workspace' : 'm4-demo')
  );

// Pair an external PostgreSQL database with its corresponding inventory
// and visit files. Never silently initialize a second set of local stores.
export async function bindExternalHome(home, db) {
  const { installation } = await db.first('SELECT installation FROM schema_version WHERE version=1');
  const marker = join(home, '.external-installation');
  if (!installation) throw Error('请执行数据库迁移。');
  if (existsSync(marker)) {
    if (!(await lstat(marker)).isFile() || (await readFile(marker, 'utf8')) !== installation)
      throw Object.assign(Error('外部数据库与本地库存目录不匹配。'), { code: 'DATABASE_MISMATCH' });
  } else {
    if ((await db.orgs()).length || existsSync(join(home, 'stores')))
      throw Object.assign(Error('缺少该数据库的原工作目录。'), { code: 'WORKSPACE_MISMATCH' });
    await writeFile(marker, installation, { flag: 'wx', mode: 0o600 });
  }
}

// A single process owns the filesystem stores for the lifetime of a workspace.
// A leftover lock after a crash is deliberately not stolen.
export async function lockHome(home, operation) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  if (!(await lstat(home)).isDirectory() || existsSync(join(home, '.incomplete')))
    throw Error('工作空间目录不可用或尚未完成恢复。');
  const tag = JSON.stringify({ pid: process.pid, id: randomUUID(), operation });
  const name = join(home, '.workspace-lock');
  try {
    await writeFile(name, tag, { mode: 0o600, flag: 'wx' });
  } catch (e) {
    if (e.code === 'EEXIST')
      throw Object.assign(Error('工作目录已锁定，请核对运行进程和恢复状态。'), { code: 'WORKSPACE_BUSY' });
    throw e;
  }
  let released = false;
  return async () => {
    if (released) return;
    if ((await readFile(name, 'utf8')) !== tag) throw Error('工作目录锁已改变。');
    await unlink(name);
    released = true;
  };
}
