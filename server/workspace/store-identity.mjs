import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { uuid } from './base.mjs';
import { catalogStore } from '../catalog.mjs';
import { createDefaultState } from '../seed.mjs';

function requireStore(ok) {
  if (!ok)
    throw Object.assign(Error('门店数据与工作空间不匹配，请从同一组备份恢复。'), { code: 'STORE_MISMATCH' });
}

function location(home, org) {
  const stores = join(home, 'stores'),
    root = join(stores, uuid(org));
  return { stores, root, json: join(root, 'visits.json'), sql: join(root, 'livex-sandbox.sqlite') };
}

// Only the creation of a new organization may seed a store. The PG transaction
// cannot commit until both files are complete. An aborted transaction can leave
// an unreferenced directory, never a second initialization of a live inventory.
export function createStore(home, org, { trial = false, name = '门店' } = {}) {
  const { stores, root, json } = location(home, org);
  mkdirSync(stores, { recursive: true, mode: 0o700 });
  requireStore(lstatSync(stores).isDirectory());
  mkdirSync(root, { mode: 0o700 });
  const { db, tx } = catalogStore(
    root,
    trial ? createDefaultState() : { inventory: [], emptyStore: true, storeName: name }
  );
  try {
    tx(() => {
      db.exec(
        'CREATE TABLE lx_scope (singleton INTEGER PRIMARY KEY CHECK(singleton=1), tenant TEXT NOT NULL)'
      );
      db.prepare('INSERT INTO lx_scope VALUES(1,?)').run(org);
    });
  } finally {
    db.close();
  }
  writeFileSync(json, JSON.stringify({ org, trial, visits: {}, scans: {}, analytics: {} }), {
    flag: 'wx',
    mode: 0o600,
  });
}

// Check both files before opening a writable store, draining its order queue
// or importing a pending order from a snapshot into a tenant's PG transaction.
export function readStore(home, org, inspect) {
  const { stores, root, json, sql } = location(home, org);
  const stat = (p) => lstatSync(p, { throwIfNoEntry: false });
  requireStore(
    stat(stores)?.isDirectory() && stat(root)?.isDirectory() && stat(json)?.isFile() && stat(sql)?.isFile()
  );
  const local = JSON.parse(readFileSync(json, 'utf8'));
  requireStore(
    local?.org === org &&
      [local.visits, local.analytics, local.scans].every(
        (v) => v && typeof v === 'object' && !Array.isArray(v)
      )
  );
  const db = new DatabaseSync(sql, { readOnly: true });
  try {
    requireStore(
      db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='lx_scope'").get() &&
        db.prepare('SELECT tenant FROM lx_scope WHERE singleton=1').get()?.tenant === org &&
        (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='catalog_meta'").get()
          ? db
              .prepare('SELECT 1 FROM catalog_meta WHERE id=1 AND expected=(SELECT count(*) FROM products)')
              .get()
          : db.prepare('SELECT 1 FROM products LIMIT 1').get())
    );
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='branches'").get()) {
      requireStore(
        db
          .prepare(
            `SELECT COUNT(*) n FROM branches b WHERE
        b.total<>(SELECT COUNT(*) FROM branch_stock s WHERE s.branch=b.code)`
          )
          .get().n === 0
      );
      requireStore(!db.prepare('PRAGMA foreign_key_check').get());
    }
    return inspect ? inspect(db) : local;
  } finally {
    db.close();
  }
}

export function verifyStores(home, orgs) {
  for (const org of orgs)
    readStore(home, org, (db) =>
      requireStore(db.prepare('PRAGMA quick_check(1)').get().quick_check === 'ok')
    );
}
