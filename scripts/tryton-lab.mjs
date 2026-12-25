import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, constants } from 'node:fs';
import { mkdir, readFile, writeFile, copyFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { runtime } from './runtime.mjs';
import { createDefaultState } from '../server/seed.mjs';
import { openingCatalog } from '../server/catalog.mjs';
import { RemoteFailure } from '../server/workspace/adapters.mjs';

export const envDir = join(runtime, 'tryton-venv');
export const interpreter = join(envDir, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const worker = fileURLToPath(new URL('./tryton-agent.py', import.meta.url));
const opening = openingCatalog(createDefaultState().inventory).flatMap((item) =>
  Object.entries(item.stockBySize).map(([size, qty]) => ({
    sku: item.sku,
    name: item.name,
    price: Math.round(item.price * 100),
    size,
    // The independent store starts with a deliberate one-unit discrepancy for import testing.
    qty: item.sku === 'LX-ARC-INK' && size === 'M' ? 5 : qty,
  }))
);
const digest = (data) => createHash('sha256').update(data).digest('hex');
const schema = digest(JSON.stringify([1, '7.8', opening])).slice(0, 16);
const template = join(runtime, 'tryton-template', schema);
const file = (dir) => join(dir, 'counter.sqlite');
const errors = {
  path: 'ERP 数据路径不一致。',
  scope: 'ERP 与当前组织不匹配。',
  setup: 'ERP 未初始化。',
  stock: 'ERP 库存不足，请核对规格与库存。',
  price: 'ERP 价格或优惠已变更，请核对原订单。',
  balance: 'ERP 未确认原销售单，或可冲减余额不足。',
  duplicate: '同一订单已有销售单，请人工复核。',
  product: 'ERP 未匹配该商品规格。',
  missing: 'ERP 未查到原始销售记录。',
  inconsistent: 'ERP 单据内容、金额或库存流转不一致。',
};

function command(dir, body, { diagnose = false } = {}) {
  return new Promise((resolve, reject) => {
    const env = Object.fromEntries(
      ['SYSTEMROOT', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'LANG']
        .filter((k) => process.env[k])
        .map((k) => [k, process.env[k]])
    );
    const child = spawn(
      interpreter,
      ['-I', '-X', 'utf8', '-u', worker, dir, ...(diagnose ? ['--diagnose'] : [])],
      {
        env,
        cwd: dir,
        windowsHide: true,
        stdio: ['pipe', 'pipe', diagnose ? 'inherit' : 'ignore'],
        timeout: body.op === 'seed' ? 180000 : 25000,
      }
    );
    const failed = () =>
      reject(new RemoteFailure('ERP 进程未返回有效结果，请核对运行环境。', body.op !== 'seed'));
    let text = '';
    child.once('error', failed);
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (s) => {
      text += s;
      if (text.length > 16384) child.kill();
    });
    child.once('close', (code) => {
      if (code !== 0) return failed();
      try {
        const response = JSON.parse(text);
        if (response.ok === true) return resolve(response.result);
        const detail = errors[response.code];
        reject(new RemoteFailure(detail || 'ERP 内部操作未确认，请核对服务。', !detail));
      } catch {
        failed();
      }
    });
    child.stdin.end(JSON.stringify(body));
  });
}

async function inspect() {
  const value = JSON.parse(await readFile(join(template, 'verified.json'), 'utf8'));
  if (
    value.schema !== schema ||
    value.digest !== digest(await readFile(file(template))) ||
    value.products !== opening.length
  ) {
    throw Error('Tryton 模板完整性校验失败，请重新配置本机 ERP 环境。');
  }
  return value;
}
export async function createTemplate() {
  if (existsSync(template)) return inspect();
  const dir = template + '.' + randomUUID();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const seeded = await command(dir, { op: 'seed', opening }, { diagnose: true });
  const db = new DatabaseSync(file(dir));
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    if (
      db.prepare('PRAGMA quick_check').get().quick_check !== 'ok' ||
      db.prepare('SELECT count(*) AS n FROM sale_sale').get().n !== 0
    )
      throw Error('初始 ERP 数据库校验失败。');
  } finally {
    db.close();
  }
  await writeFile(
    join(dir, 'verified.json'),
    JSON.stringify({ ...seeded, schema, digest: digest(await readFile(file(dir))) }),
    { mode: 0o600 }
  );
  await rename(dir, template);
  return inspect();
}
export const hasTryton = () => existsSync(interpreter) && existsSync(join(template, 'verified.json'));
export const ledgerPath = (home, org) => file(join(home, 'tryton', org));

export async function trytonLab(home) {
  if (!existsSync(interpreter)) throw Error('本机没有安装 Tryton，请执行 npm run setup:m4。');
  if (!hasTryton()) throw Error('当前目录缺少 Tryton 样例账套模板，请执行 npm run setup:m4:tryton。');
  const verified = await inspect();
  const tasks = new Map();
  const root = join(home, 'tryton');
  const waiters = [];
  let slots = 2,
    stopping = false;
  async function perform(org, data) {
    const dir = join(root, org);
    if (!existsSync(dir)) {
      if (data.op === 'read') throw new RemoteFailure('没有可供核对的 ERP 账套。');
      const tmp = dir + '.' + randomUUID();
      await mkdir(tmp, { recursive: true, mode: 0o700 });
      await copyFile(file(template), file(tmp), constants.COPYFILE_EXCL);
      if (digest(await readFile(file(tmp))) !== verified.digest) throw Error('ERP template changed');
      await command(tmp, { org, op: 'claim' });
      await rename(tmp, dir);
    }
    if (!(await stat(file(dir))).isFile()) throw Error('Missing ERP ledger');
    const value = await command(dir, { ...data, org });
    // Re-open from a separate process after commit, just like a later reconciliation.
    if (data.op === 'post') return command(dir, { ...data, org, op: 'read' });
    return value;
  }
  function run(org, data) {
    if (stopping || !/^[a-f\d-]{36}$/.test(org)) throw new RemoteFailure('ERP 环境不可用。');
    const previous = tasks.get(org) || Promise.resolve();
    const request = previous
      .catch(() => {})
      .then(async () => {
        if (!slots) await new Promise((resolve) => waiters.push(resolve));
        else slots--;
        try {
          return await perform(org, data);
        } finally {
          if (waiters.length) waiters.shift()();
          else slots++;
        }
      })
      .finally(() => {
        if (tasks.get(org) === request) tasks.delete(org);
      });
    tasks.set(org, request);
    return request;
  }
  return {
    run,
    async stop() {
      stopping = true;
      await Promise.allSettled(tasks.values());
    },
  };
}

if (process.argv.includes('--prepare-tryton')) {
  if (!existsSync(interpreter)) throw Error('请先执行 npm run setup:m4 安装本机集成依赖。');
  const result = await createTemplate();
  console.log(
    '[M4] Tryton 7.8 ready / ' + result.products + ' variants / ' + result.movements + ' opening stock moves'
  );
}
