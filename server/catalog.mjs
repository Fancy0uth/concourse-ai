import coats from './coats.json' with { type: 'json' };
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const store = 'T2 · 旅客生活馆';
const colors = [['INK', '墨黑', '#202732'], ['TEA', '琥珀', '#955930'], ['SEA', '雾蓝', '#446d88']];
const frames = [
  ['ARC', '弧光', 329, '方框 · 适合宽脸型，轻量板材'],
  ['LOOP', '圆屿', 269, '圆框 · 适合窄脸型，细边设计'],
].flatMap(([family, label, price, highlight]) => colors.map(([id, color, tint]) => ({
  sku: 'LX-' + family + '-' + id, name: label + '太阳镜 · ' + color,
  category: 'Eyewear', family, color, tint, price, currency: '¥', aisle: 'A5 区 · 眼镜台',
  stockBySize: { S: 2, M: 6, L: 4 }, highlight, rating: 0, badge: '可试戴',
})));
const furniture = [
  ['CHAIR', '栖木休闲椅', 1299, '可拆洗布面，白橡木扶手', { '砂岩白': 3, '松石绿': 4, '焦糖棕': 2 }],
  ['LAMP', '月升落地灯', 459, '织物灯罩，暖白光', { '暖白': 5, '深灰': 1 }],
  ['TABLE', '涟漪边几', 629, '双层圆几，可收纳书刊', { '橡木': 4, '胡桃木': 3 }],
].map(([id, name, price, highlight, stockBySize]) => ({
  sku: 'LX-' + id, name, category: 'Spaces', price, currency: '¥', aisle: 'C1 区 · 家居馆',
  stockBySize, highlight, rating: 0, badge: '空间同款',
}));

const jerseys = [['BLUE','靛蓝','#1255AE'],['RED','枣红','#AE2540']].map(([id,color,tint])=>({
  sku:'LX-JERSEY-'+id,name:'北岸训练球衣 · '+color,category:'Apparel',family:'JERSEY',color,tint,price:239,
  currency:'¥',aisle:'D2 区 · 运动馆',stockBySize:{S:2,M:5,L:4,XL:1},
  highlight:'单人试穿与双位数字印号预览 · 试用商品',rating:0,badge:'可试穿',
}));
// Also feeds the optional local ERP when its empty demo database is built.
export const openingCatalog = inventory => [...inventory, ...frames, ...furniture, ...jerseys,
  ...coats.map(item => ({...item, currency: '¥', rating: 0, badge: '可试穿'}))];

export function fault(message, status = 400) {
  const err = Error(message);
  err.status = status;
  err.expose = true;
  throw err;
}

export const handler = fn => (req, res, next) => {
  try { res.json(fn(req, res.locals)); }
  catch (err) {
    if (err.expose) res.status(err.status).json({ error: err.message });
    else next(err);
  }
};

export function catalogStore(dataDir, state) {
  const db = new DatabaseSync(join(dataDir, 'livex-sandbox.sqlite'));
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000; PRAGMA synchronous = FULL;');
  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  db.exec(
    'CREATE TABLE IF NOT EXISTS products (sku TEXT PRIMARY KEY, info TEXT NOT NULL, price INTEGER NOT NULL CHECK(price > 0), version INTEGER NOT NULL, updated TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS stock (sku TEXT, size TEXT, qty INTEGER NOT NULL CHECK(qty >= 0), PRIMARY KEY(sku,size), FOREIGN KEY(sku) REFERENCES products(sku));' +
    'CREATE TABLE IF NOT EXISTS inventory_log (id TEXT PRIMARY KEY, sku TEXT, size TEXT, delta INTEGER, price INTEGER, reason TEXT, created TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS members (id TEXT PRIMARY KEY, credential TEXT UNIQUE, joined INTEGER, expires INTEGER, consumed TEXT, revoked INTEGER);' +
    'CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, quote TEXT UNIQUE NOT NULL, owner TEXT NOT NULL, receipt TEXT NOT NULL, amount INTEGER, discount INTEGER, channel TEXT, created TEXT);' +
    'CREATE TABLE IF NOT EXISTS payments (id TEXT PRIMARY KEY, quote TEXT, owner TEXT, status TEXT, amount INTEGER, currency TEXT, order_id TEXT UNIQUE, created TEXT, FOREIGN KEY(order_id) REFERENCES orders(id));' +
    'CREATE TABLE IF NOT EXISTS attribution (order_id TEXT PRIMARY KEY, channel TEXT, store TEXT, created TEXT, FOREIGN KEY(order_id) REFERENCES orders(id));'
  );
  db.exec(`CREATE TABLE IF NOT EXISTS catalog_meta (
    id INTEGER PRIMARY KEY CHECK(id=1), name TEXT NOT NULL, revision INTEGER NOT NULL,
    expected INTEGER NOT NULL, updated TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS stock_updates ON inventory_log(sku,size);
    CREATE TABLE IF NOT EXISTS visual_refs(
      sku TEXT PRIMARY KEY REFERENCES products(sku),revision INTEGER NOT NULL,signature TEXT NOT NULL,
      model TEXT NOT NULL,vectors TEXT NOT NULL,author TEXT NOT NULL,proof TEXT NOT NULL,updated TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS catalog_imports(
      id TEXT PRIMARY KEY, actor TEXT NOT NULL, total INTEGER NOT NULL, created TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS product_revision AFTER UPDATE ON products BEGIN
      UPDATE catalog_meta SET revision=revision+1,updated=NEW.updated WHERE id=1;
    END;`);
  // A rename changes the pickup identity even if a later edit restores the same label.
  // Normal stock changes must not invalidate an unrelated buyer's pickup reference.
  if (!db.prepare('PRAGMA table_info(catalog_meta)').all().some(c => c.name === 'location_version')) {
    db.exec('ALTER TABLE catalog_meta ADD COLUMN location_version INTEGER NOT NULL DEFAULT 1');
  }
  db.exec(`CREATE TRIGGER IF NOT EXISTS location_revision AFTER UPDATE OF name ON catalog_meta
    WHEN NEW.name<>OLD.name BEGIN
      UPDATE catalog_meta SET location_version=location_version+1 WHERE id=NEW.id;
    END;`);
  const profile=()=>db.prepare('SELECT name,revision,location_version AS locationVersion,expected AS count,updated FROM catalog_meta WHERE id=1').get();
  const now = () => new Date().toISOString();
  const updateLog = db.prepare('INSERT INTO inventory_log VALUES(?,?,?,?,?,?,?)');
  tx(() => {
    if (profile()) return;
    const existing = db.prepare('SELECT COUNT(*) AS n FROM products').get().n;
    const initial = state.emptyStore || existing ? [] : openingCatalog(state.inventory);
    for (const item of initial) {
      const { price, stockBySize, updatedAt, version, ...info } = item;
      if (typeof item.sku !== 'string' || !stockBySize || !(price > 0)) continue;
      const inserted = db.prepare('INSERT OR IGNORE INTO products VALUES(?,?,?,?,?)')
        .run(item.sku, JSON.stringify(info), Math.round(price * 100), 1, now());
      if (!inserted.changes) continue;
      for (const [size, qty] of Object.entries(stockBySize)) {
        if (!Number.isSafeInteger(qty) || qty < 0) continue;
        db.prepare('INSERT INTO stock VALUES(?,?,?)').run(item.sku, size, qty);
        updateLog.run(randomUUID(), item.sku, size, qty, Math.round(price * 100), 'opening', now());
      }
    }
    db.prepare('INSERT INTO catalog_meta(id,name,revision,expected,updated) VALUES(1,?,1,(SELECT count(*) FROM products),?)')
      .run(state.storeName || (state.emptyStore ? '待配置门店' : store), now());
  });

  function readCatalog() {
    const records = db.prepare('SELECT * FROM products ORDER BY rowid').all();
    const sizes = db.prepare(`SELECT size,qty,(SELECT created FROM inventory_log
      WHERE sku=s.sku AND size=s.size ORDER BY rowid DESC LIMIT 1) AS moment FROM stock s WHERE sku=? ORDER BY rowid`);
    return records.map(row => {
      const info = JSON.parse(row.info);
      const options=sizes.all(row.sku);
      if (/^仅剩 \d/.test(info.badge)) info.badge = '竞速碳板';
      // Display corrections for the unmodified built-in labels only.
      if (!info.source && info.category === 'Smart Home') {
        if (row.sku === 'WYZE-CAM-V4' && info.badge === '扫码即用') info.badge = '手机远程看家';
        if (row.sku === 'WYZE-CAM-PAN3' && info.badge === '宠物看护首选') info.badge = '家庭与宠物看护';
      }
      return {
        source:'T2 样例目录', ...info, price: row.price / 100,
        updatedAt: row.updated, version: row.version,
        stockBySize: Object.fromEntries(options.map(s => [s.size, s.qty])),
        stockTimes: Object.fromEntries(options.map(s => [s.size, s.moment || row.updated])),
      };
    });
  }

  function sync() {
    state.locationVersion = profile().locationVersion;
    state.inventory = readCatalog();
    for (const v of Object.values(state.visits || {})) {
      const session = v.session;
      if (session?.activeProducts?.length) session.activeProducts = session.activeProducts.map(p =>
        state.inventory.find(i => i.sku === p.sku) || p);
    }
    return state.inventory;
  }

  function update({ sku, size, qty, price, version, source }) {
    if (![sku, size].every(s => typeof s === 'string' && s.length > 0 && s.length <= 100)
      || !Number.isSafeInteger(qty) || qty < 0 || qty > 100000 || !Number.isSafeInteger(price)
      || price < 100 || price > 100000000 || !Number.isSafeInteger(version)) fault('请检查规格、库存和单价。');
    const row = db.prepare('SELECT p.info,p.version, s.qty FROM products p JOIN stock s ON p.sku=s.sku WHERE p.sku=? AND s.size=?').get(sku, size);
    if (!row) fault('找不到指定规格。', 404);
    if (version !== row.version) fault('商品已有更新，请刷新后再修改。', 409);
    const info = JSON.parse(row.info);
    info.stockSources = {...info.stockSources, [size]: source || (info.source ? '门店手工更新' : '样例手工更新')};
    db.prepare('UPDATE products SET price=?, info=?, version=version+1, updated=? WHERE sku=?').run(price, JSON.stringify(info), now(), sku);
    db.prepare('UPDATE stock SET qty=? WHERE sku=? AND size=?').run(qty, sku, size);
    updateLog.run(randomUUID(), sku, size, qty - row.qty, price, 'adjustment', now());
  }

  function take(line, order) {
    const result = db.prepare('UPDATE stock SET qty=qty-? WHERE sku=? AND size=? AND qty>=?')
      .run(line.qty, line.sku, line.size, line.qty);
    if (result.changes !== 1) fault('库存不足，请重新选择。', 409);
    db.prepare('UPDATE products SET version=version+1, updated=? WHERE sku=?').run(now(), line.sku);
    updateLog.run(randomUUID(), line.sku, line.size, -line.qty, line.price, order, now());
  }
  sync();
  return { db, tx, update, sync, take, readCatalog, profile };
}
