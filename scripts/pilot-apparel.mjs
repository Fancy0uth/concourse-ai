// Optional maintenance for the original 13-product localhost pilot only.
// No server route, login, general data path, or enterprise store uses this.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createDefaultState } from '../server/seed.mjs';
import { openingCatalog, store } from '../server/catalog.mjs';
import { runtime } from './runtime.mjs';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const all = openingCatalog(createDefaultState().inventory);
const clothing = all.filter((p) => p.category === 'Apparel');
const original = all.filter((p) => !clothing.includes(p));
const oldBadges = new Map([['WYZE-CAM-V4', '扫码即用'], ['WYZE-CAM-PAN3', '宠物看护首选']]);
function ensure(ok, message = '目录不是未修改的 T2 旧样例。已取消升级。') {
  if (!ok) throw Error(message);
}

function verify(db) {
  const profile = db.prepare('SELECT * FROM catalog_meta WHERE id=1').get();
  ensure(original.length === 13 && clothing.length === 14 && profile?.name === store);
  const count = db.prepare('SELECT count(*) AS n FROM products').get().n;
  ensure(count === profile.expected && profile.location_version === 1);
  if (count === all.length && clothing.every(({ sku }) => db.prepare('SELECT 1 FROM products WHERE sku=?').get(sku))) {
    return { status: 'present', count, added: 0 };
  }
  ensure(count === original.length && profile.revision === 1);
  for (const table of ['orders', 'payments', 'attribution', 'members', 'catalog_imports', 'visual_refs']) {
    ensure(!db.prepare('SELECT 1 FROM ' + table + ' LIMIT 1').get());
  }
  const product = db.prepare('SELECT * FROM products WHERE sku=?');
  const stock = db.prepare('SELECT size,qty FROM stock WHERE sku=?');
  const movements = db.prepare('SELECT * FROM inventory_log WHERE sku=? AND size=?');
  let rows = 0;
  for (const template of original) {
    const { stockBySize, price, version, updatedAt, ...info } = template;
    const p = product.get(template.sku);
    ensure(p?.version === 1 && p.price === Math.round(price * 100));
    const actual = JSON.parse(p.info);
    if (oldBadges.has(p.sku) && actual.badge === oldBadges.get(p.sku)) actual.badge = info.badge;
    ensure(isDeepStrictEqual(actual, info));
    const options = stock.all(p.sku);
    ensure(isDeepStrictEqual(Object.fromEntries(options.map(o => [o.size, o.qty])), stockBySize));
    for (const o of options) {
      const entries = movements.all(p.sku, o.size);
      ensure(entries.length === 1 && entries[0].reason === 'opening' &&
        entries[0].price === p.price && entries[0].delta === o.qty);
      rows++;
    }
  }
  ensure(db.prepare('SELECT count(*) AS n FROM inventory_log').get().n === rows);
  ensure(db.prepare('SELECT count(*) AS n FROM stock').get().n === rows);
  return { status: 'eligible', count, added: 0, available: clothing.length };
}

function plainFile(p) {
  ensure(lstatSync(p).isFile() && realpathSync.native(p) === resolve(p), '仅支持本机普通文件。');
  return readFileSync(p);
}

export function pilotApparel(root, apply = false) {
  const dir = resolve(root, 'pilot-data');
  const file = join(dir, 'livex-sandbox.sqlite');
  const state = join(dir, 'livex-db.json');
  const stopped = () => {
    ensure(/^stopped [a-f0-9-]{36}$/.test(plainFile(join(dir, '.local-demo')).toString().trim()),
      '请先正常停止 3111 试用服务。');
    ensure(!['-wal', '-shm', '-journal'].some((s) => existsSync(file + s)), '数据库仍在写入或需要恢复。');
  };
  stopped();
  const bytes = plainFile(file), json = plainFile(state);
  ensure(!JSON.parse(json.toString('utf8').replace(/^\uFEFF/, '')).emptyStore && typeof apply === 'boolean');
  const db = new DatabaseSync(file, { readOnly: !apply });
  let transaction = false;
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON;');
    ensure(db.prepare('PRAGMA journal_mode').get().journal_mode === 'delete');
    db.exec(apply ? 'BEGIN IMMEDIATE' : 'BEGIN');
    transaction = true;
    stopped();
    ensure(plainFile(file).equals(bytes) && plainFile(state).equals(json));
    const plan = verify(db);
    if (!apply || plan.status === 'present') return plan;

    // Never let a legacy trigger rewrite an existing product or its ledger.
    const savedRows = ['products', 'stock', 'inventory_log'].map((table) => {
      const read = db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid');
      return { read, before: read.all() };
    });
    const id = randomUUID();
    const backup = join(dir, '..', 'pilot-apparel-' + id);
    mkdirSync(backup);
    const archive = {};
    for (const [name, data] of [['livex-db.json', json], ['livex-sandbox.sqlite', bytes]]) {
      const destination = join(backup, name);
      writeFileSync(destination, data, { flag: 'wx' });
      ensure(plainFile(destination).equals(data));
      archive[name] = digest(data);
    }
    writeFileSync(join(backup, 'checksums.json'), JSON.stringify(archive, null, 2) + '\n', { flag: 'wx' });
    stopped();
    const product = db.prepare('INSERT INTO products(sku,info,price,version,updated) VALUES(?,?,?,1,?)');
    const stock = db.prepare('INSERT INTO stock(sku,size,qty) VALUES(?,?,?)');
    const movement = db.prepare('INSERT INTO inventory_log(id,sku,size,delta,price,reason,created) VALUES(?,?,?,?,?,?,?)');
    const now = new Date().toISOString();
    let units = 0;
    for (const item of clothing) {
      const { stockBySize, price, updatedAt, version, ...info } = item;
      const cents = Math.round(price * 100);
      ensure(Number.isSafeInteger(cents) && cents > 0 && Object.keys(stockBySize).length > 0);
      product.run(item.sku, JSON.stringify(info), cents, now);
      for (const [size, qty] of Object.entries(stockBySize)) {
        ensure(Number.isSafeInteger(qty) && qty >= 0);
        stock.run(item.sku, size, qty);
        movement.run(randomUUID(), item.sku, size, qty, cents, 'opening', now);
        units += qty;
      }
    }
    ensure(db.prepare('UPDATE catalog_meta SET expected=?, revision=revision+1, updated=? WHERE id=1 AND revision=1')
      .run(all.length, now).changes === 1);
    ensure(verify(db).status === 'present');
    for (const { read, before } of savedRows) ensure(isDeepStrictEqual(read.all().slice(0, before.length), before));
    ensure(/^stopped [a-f0-9-]{36}$/.test(plainFile(join(dir, '.local-demo')).toString().trim()));
    ensure(!db.prepare('PRAGMA foreign_key_check').get() && db.prepare('PRAGMA quick_check').get().quick_check === 'ok');
    ensure(plainFile(state).equals(json));
    db.exec('COMMIT');
    transaction = false;
    return { status: 'upgraded', count: all.length, added: clothing.length, units, backup, archive };
  } finally {
    if (transaction) db.exec('ROLLBACK');
    db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  ensure(args.length === 1 && ['--check', '--apply'].includes(args[0]),
    '使用 --check 检查旧试用目录，使用 --apply 备份并追加服装。');
  console.log(JSON.stringify(pilotApparel(runtime, args[0] === '--apply'), null, 2));
}
