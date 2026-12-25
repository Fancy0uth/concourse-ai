// Work only inside our own temporary pilot. No application data or credentials.
import assert from 'node:assert/strict';
import { join, basename, dirname, resolve } from 'node:path';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { catalogStore } from '../server/catalog.mjs';
import { createDefaultState } from '../server/seed.mjs';
import { pilotApparel } from './pilot-apparel.mjs';

const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'livex-pilot-upgrade-'));
const dir = join(root, 'pilot-data');
const file = join(dir, 'livex-sandbox.sqlite');
const marker = join(dir, '.local-demo');
const stateFile = join(dir, 'livex-db.json');
const stopped = 'stopped ' + randomUUID();
function open(fn) {
  const db = new DatabaseSync(file);
  try { return fn(db); } finally { db.close(); }
}
try {
  mkdirSync(dir);
  const seed = createDefaultState();
  writeFileSync(marker, stopped);
  writeFileSync(stateFile, JSON.stringify(seed));
  const fresh = catalogStore(dir, seed);
  const inventory = fresh.readCatalog();
  fresh.db.close();
  assert.equal(pilotApparel(root, true).status, 'present');
  assert.equal(inventory.length, 27);
  // Model the stock table as it was before apparel was introduced.
  open(db => {
    for (const item of inventory.filter(p => p.category === 'Apparel')) {
      for (const table of ['inventory_log', 'stock', 'products']) {
        db.prepare('DELETE FROM ' + table + ' WHERE sku=?').run(item.sku);
      }
    }
    db.exec('UPDATE catalog_meta SET expected=13');
    for (const [sku, badge] of [['WYZE-CAM-V4', '扫码即用'], ['WYZE-CAM-PAN3', '宠物看护首选']]) {
      db.prepare("UPDATE products SET info=json_set(info,'$.badge',?) WHERE sku=?").run(badge, sku);
    }
    db.exec('UPDATE catalog_meta SET revision=1');
  });
  const old = readFileSync(file);
  const before = readFileSync(stateFile);
  assert.equal(pilotApparel(root).status, 'eligible');
  assert(readFileSync(file).equals(old));
  writeFileSync(marker, 'running ' + randomUUID());
  assert.throws(() => pilotApparel(root, true), /停止/);
  writeFileSync(marker, stopped);
  for (const sql of [
    'UPDATE catalog_meta SET revision=2',
    "UPDATE stock SET qty=42 WHERE sku='LX-CHAIR'",
    "INSERT INTO catalog_imports VALUES('i','a',1,'x')",
    "INSERT INTO orders(id,quote,owner,receipt) VALUES('o','q','guest','{}')",
    "UPDATE products SET price=1",
    "DELETE FROM inventory_log WHERE rowid=1",
    "UPDATE catalog_meta SET name='独立门店'",
    'UPDATE catalog_meta SET expected=99',
    "CREATE TRIGGER reject_sleeves BEFORE INSERT ON products WHEN NEW.sku='LX-PUFFER-SEA' BEGIN SELECT RAISE(ABORT,'mid-write'); END",
    "CREATE TRIGGER change_stock AFTER INSERT ON products BEGIN UPDATE stock SET qty=0 WHERE sku='LX-CHAIR'; END",
  ]) {
    writeFileSync(file, old);
    open(db => db.exec(sql));
    const snapshot = readFileSync(file);
    assert.throws(() => pilotApparel(root, true));
    assert(readFileSync(file).equals(snapshot), 'Rollback changed file for ' + sql);
    assert(readFileSync(stateFile).equals(before));
  }
  writeFileSync(file, old);
  const result = pilotApparel(root, true);
  assert.equal(result.status, 'upgraded');
  assert.equal(result.added, 14);
  assert(readFileSync(join(result.backup, 'livex-sandbox.sqlite')).equals(old));
  assert(readFileSync(join(result.backup, 'livex-db.json')).equals(before));
  const upgraded = readFileSync(file);
  assert.equal(pilotApparel(root, true).added, 0);
  assert(readFileSync(file).equals(upgraded));
  const check = catalogStore(dir, seed);
  try {
    assert.equal(check.profile().revision, 2);
    assert.equal(check.profile().locationVersion, 1);
    assert.equal(check.profile().count, inventory.length);
    const items = check.readCatalog();
    assert.equal(items.length, inventory.length);
    for (const item of inventory) {
      const saved = items.find(x => x.sku === item.sku);
      assert.equal(saved.price, item.price);
      assert.equal(saved.version, item.version);
      assert.deepEqual(saved.stockBySize, item.stockBySize);
    }
  } finally { check.db.close(); }
  writeFileSync(file, readFileSync(join(result.backup, 'livex-sandbox.sqlite')));
  assert.equal(pilotApparel(root).status, 'eligible');
  console.log('Isolated T2 migration passed. 13 → 27, stock, preserved rows, 10 denials or rollbacks, stopped marker, replay and backup restore.');
} finally {
  const owned = realpathSync(root);
  assert.equal(dirname(owned), realpathSync.native(tmpdir()));
  assert.equal(basename(owned), basename(resolve(root)));
  assert.match(basename(owned), /^livex-pilot-upgrade-[a-z0-9]{6}$/i);
  rmSync(owned, { recursive: true, force: true });
}
