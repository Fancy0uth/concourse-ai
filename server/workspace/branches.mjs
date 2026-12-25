import express from 'express';
import { check, clean, digest, integer, limiter, route, str, uuid } from './base.mjs';
import { rowsOf } from './sheets.mjs';
import { valid } from './signing.mjs';
import { isLab } from './connections.mjs';

// A branch publishes a full, read-only availability snapshot. Never combine
// branch and home stock or use branch rows to fulfill a local quote.
const identity = (item) =>
  digest(JSON.stringify([item.sku, item.name, item.category, item.family, item.color, item.barcode]));
const branchCode = (value) => {
  const id = str(value, 32).toUpperCase();
  check(
    /^[A-Z][A-Z0-9_-]{1,31}$/.test(id) && clean(id, 32) === id,
    400,
    '分店代码应以字母开头，仅使用字母、数字、下划线或短横线。'
  );
  return id;
};
function summary(row) {
  const { code, name, location, ttl, observed, revision, enabled, allowFeed, sample, source, total } = row;
  const expires = new Date(Date.parse(observed) + ttl * 60000).toISOString();
  return {
    code,
    name,
    location,
    ttl,
    observed,
    expires,
    revision,
    enabled: !!enabled,
    allowFeed: !!allowFeed,
    sample: !!sample,
    source,
    total,
    stale: Date.parse(expires) <= Date.now(),
  };
}
function parse(raw, items) {
  const seen = new Set();
  return rowsOf(raw, ['sku', 'size', 'qty', 'aisle'], 4000).map((row, i) => {
    const sku = str(row.sku, 64),
      size = str(String(row.size ?? ''), 32),
      key = JSON.stringify([sku, size]);
    const item = items.get(sku);
    const prefix = '第 ' + (i + 1) + ' 条，';
    check(
      item && Object.hasOwn(item.stockBySize, size),
      400,
      prefix + '请先在本店目录建立对应的商品和规格。'
    );
    check(!seen.has(key), 400, prefix + '同一商品规格不能重复。');
    check(/^\d{1,6}$/.test(String(row.qty)), 400, prefix + '库存必须是非负整数。');
    seen.add(key);
    return {
      sku,
      size,
      qty: integer(Number(row.qty), 0, 100000),
      aisle: clean(row.aisle, 60),
      signature: identity(item),
    };
  });
}
export function branchStore(shop, state) {
  const { db, tx } = shop;
  db.exec(`CREATE TABLE IF NOT EXISTS branches(
    code TEXT PRIMARY KEY,name TEXT NOT NULL,location TEXT NOT NULL,ttl INTEGER NOT NULL,observed TEXT NOT NULL,
    revision INTEGER NOT NULL,enabled INTEGER NOT NULL,allowFeed INTEGER NOT NULL,sample INTEGER NOT NULL,
    source TEXT NOT NULL,total INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS branch_stock(
      branch TEXT NOT NULL REFERENCES branches(code), sku TEXT NOT NULL REFERENCES products(sku),
      size TEXT NOT NULL,qty INTEGER NOT NULL,aisle TEXT NOT NULL,signature TEXT NOT NULL,PRIMARY KEY(branch,sku,size));
    CREATE INDEX IF NOT EXISTS branch_sku ON branch_stock(sku,size);
    CREATE TABLE IF NOT EXISTS branch_events(id TEXT PRIMARY KEY, mark TEXT NOT NULL,receipt TEXT NOT NULL);`);
  const current = db.prepare('SELECT * FROM branches WHERE code=?');
  const all = () => db.prepare('SELECT * FROM branches ORDER BY name,code').all().map(summary);
  function lookup(sku, size) {
    const item = state.inventory.find((i) => i.sku === sku);
    check(
      item && typeof size === 'string' && Object.hasOwn(item.stockBySize, size),
      404,
      '此款式或规格不在当前目录。'
    );
    const rows = db
      .prepare(
        `SELECT b.*,s.qty,s.aisle,s.signature FROM branches b
        LEFT JOIN branch_stock s ON s.branch=b.code AND s.sku=? AND s.size=?
        WHERE b.enabled=1 ORDER BY b.name,b.code`
      )
      .all(sku, size);
    const signature = identity(item);
    return rows.map((row) => {
      const { name, code, location, observed, expires, source, stale } = summary(row);
      const status = stale
        ? 'stale'
        : row.signature === null
          ? 'unknown'
          : row.signature !== signature
            ? 'changed'
            : row.qty
              ? 'available'
              : 'empty';
      return {
        code,
        name,
        location,
        observed,
        expires,
        source,
        status,
        ...(['available', 'empty'].includes(status) ? { qty: row.qty, aisle: row.aisle } : {}),
      };
    });
  }
  function apply({ body, org, actor, feed }) {
    const code = branchCode(body.code);
    const revision = integer(body.revision, 0, 1e9);
    const old = current.get(code);
    const confirm = !!feed || body.confirm === true;
    const mark = feed
      ? feed.mark
      : digest(
          JSON.stringify([
            org,
            actor,
            code,
            revision,
            body.base,
            body.name,
            body.location,
            body.ttl,
            body.observed,
            body.sample,
            body.allowFeed,
            body.source,
          ])
        );
    const key = feed ? 'feed:' + uuid(body.event) : 'file:' + mark;
    if (confirm) {
      check(feed || body.preview === mark, 409, '文件或配置有变，请重新预览。');
      const done = db.prepare('SELECT * FROM branch_events WHERE id=?').get(key);
      if (done) {
        check(done.mark === mark, 409, '同一事件编号包含不同内容。');
        return { ...JSON.parse(done.receipt), replay: true };
      }
    }
    check((old?.revision || 0) === revision, 409, '分店库存有更新，请重新载入。');
    check(old || all().length < 32, 409, '每空间最多保留 32 家分店。');
    check(feed || body.base === shop.profile().revision, 409, '本店目录已更新，请刷新并重新预览。');
    check(!feed || (old?.enabled && old.allowFeed), 403, '未为此分店启用网关同步。');
    const meta = feed ? summary(old) : body;
    const name = clean(meta.name, 42),
      location = clean(meta.location, 100),
      ttl = integer(meta.ttl, 5, 10080);
    const allowFeed = meta.allowFeed === true,
      sample = meta.sample === true;
    check(
      name !== shop.profile().name && !all().some((x) => x.code !== code && x.name === name),
      409,
      '分店名称与已有门店重复。'
    );
    const when = Date.parse(str(body.observed, 40));
    check(
      /(Z|[+-]\d\d:\d\d)$/.test(body.observed) && Number.isFinite(when) && when <= Date.now() + 30000,
      400,
      '核对时间需要带时区，不能在未来。'
    );
    check(!old || when >= Date.parse(old.observed), 409, '此快照早于现有库存，已拦截。');
    const observed = new Date(when).toISOString();
    const source = feed ? (feed.sandbox ? 'ERP 沙盒推送' : 'ERP 网关推送') : '分店文件导入';
    const rows = parse(body.source, new Map(state.inventory.map((item) => [item.sku, item])));
    const receipt = {
      code,
      revision: revision + 1,
      total: rows.length,
      units: rows.reduce((s, row) => s + row.qty, 0),
      observed,
      source: source + (sample ? ' · 样例' : ''),
    };
    if (!confirm)
      return {
        ...receipt,
        previous: old?.total || 0,
        preview: mark,
        stale: when + ttl * 60000 <= Date.now(),
        rows: rows.slice(0, 8).map(({ sku, size, qty, aisle }) => ({ sku, size, qty, aisle })),
      };
    // The idempotence receipt and all rows commit together, including on a
    // crash between the SQLite write and the administrative audit record.
    tx(() => {
      db.prepare(
        `INSERT INTO branches VALUES(?,?,?,?,?,?,1,?,?,?,?)
        ON CONFLICT(code) DO UPDATE SET name=excluded.name,location=excluded.location,ttl=excluded.ttl,
        observed=excluded.observed,revision=excluded.revision,enabled=1,allowFeed=excluded.allowFeed,
        sample=excluded.sample,source=excluded.source,total=excluded.total`
      ).run(
        code,
        name,
        location,
        ttl,
        observed,
        revision + 1,
        Number(allowFeed),
        Number(sample),
        receipt.source,
        rows.length
      );
      db.prepare('DELETE FROM branch_stock WHERE branch=?').run(code);
      const add = db.prepare('INSERT INTO branch_stock VALUES(?,?,?,?,?,?)');
      for (const r of rows) add.run(code, r.sku, r.size, r.qty, r.aisle, r.signature);
      db.prepare('INSERT INTO branch_events VALUES(?,?,?)').run(key, mark, JSON.stringify(receipt));
    });
    return receipt;
  }
  function disable(body) {
    const code = branchCode(body.code);
    const result = db
      .prepare(
        'UPDATE branches SET enabled=0,allowFeed=0,revision=revision+1 WHERE code=? AND revision=? AND enabled=1'
      )
      .run(code, integer(body.revision, 1, 1e9));
    check(result.changes === 1, 409, '分店已变更，请刷新。');
    return { code, revision: body.revision + 1 };
  }
  return { all, apply, disable, lookup };
}

export function branchRoutes({ db, api, app, authorize, connections, stores }) {
  const local = (q) => stores.get(q.org).branches;
  const audit = async (q, result, type) => {
    await q.audit('branches.' + type, result.code, result);
    q.notify('admin');
    return result;
  };
  api.post(
    '/catalog/branches',
    authorize('catalog', async (q, u, { body }) => {
      const result = local(q).apply({ body, org: q.org, actor: u.actor });
      if (result.preview) return result;
      return audit(q, result, 'publish');
    })
  );
  api.post(
    '/catalog/branches/disable',
    authorize('catalog', (q, _u, { body }) => audit(q, local(q).disable(body), 'disable'))
  );
  const limit = limiter(90, 60000);
  app.post(
    '/hooks/branches/:org',
    express.raw({ type: 'application/json', limit: '1300kb' }),
    route(async (req, res) => {
      const org = uuid(req.params.org);
      limit(org + ':' + req.socket.remoteAddress);
      const receipt = await db.tx(org, null, async (q) => {
        const binding = await connections.active(q, 'erp', 'lookup');
        const secret = isLab(binding) ? binding.secret : binding.hook;
        check(
          binding.driver === 'gateway' &&
            secret &&
            Buffer.isBuffer(req.body) &&
            valid(secret, 'branches/' + org, req.get('x-lx-time'), req.body, req.get('x-lx-signature')),
          401,
          '分店数据源未通过授权。'
        );
        let body;
        try {
          body = JSON.parse(req.body.toString('utf8'));
        } catch {
          check(false, 400, '分店事件格式有误。');
        }
        check(
          body?.binding === binding.revision && body.mode === binding.mode,
          409,
          'ERP 已换绑或环境不符。'
        );
        return audit(
          q,
          local(q).apply({
            body,
            org,
            feed: { mark: digest(req.body), sandbox: isLab(binding) || binding.mode !== 'production' },
          }),
          'feed'
        );
      });
      res.json(receipt);
    })
  );
}
