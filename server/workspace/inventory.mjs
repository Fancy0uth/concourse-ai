import { addPublishedDimensions } from './size-tables.mjs';
import { isDeepStrictEqual } from 'node:util';
import { check, clean, digest, integer, Problem, redact, str } from './base.mjs';
import { rowsOf } from './sheets.mjs';

const columns = [
  'sku',
  'name',
  'category',
  'price',
  'size',
  'qty',
  'aisle',
  'highlight',
  'family',
  'color',
  'tint',
  'barcode',
  'finish',
  'widthMm',
  'lengthMm',
  'baseSize',
  'dimensionSource',
  'centerBackSleeveMm',
];
const code = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const sizeCode = /^[\p{L}\p{N}][\p{L}\p{N} _/+.-]{0,31}$/u;
const titles = {
  跑鞋: 'Running',
  竞速: 'Racing',
  数码: 'Smart Home',
  家居: 'Spaces',
  眼镜: 'Eyewear',
  服装: 'Apparel',
  其他: 'General',
};
const supplied = (v) => v != null && v !== '';
function dimensionRow(row, info) {
  const { widthMm, lengthMm, centerBackSleeveMm, baseSize, dimensionSource } = row;
  if (![widthMm, lengthMm, centerBackSleeveMm, baseSize, dimensionSource].some(supplied)) return;
  const garment = info.category === 'Apparel',
    eyewear = info.category === 'Eyewear';
  const runner = ['Running', 'Racing'].includes(info.category);
  check(garment || eyewear || runner, 400, '只为服装、眼镜和跑鞋填写商品尺寸。');
  if (supplied(centerBackSleeveMm)) {
    check(
      garment && ['JACKET', 'PUFFER', 'FIELD', 'RIDER', 'BOMBER'].includes(info.family),
      400, '后领中心至袖口长度仅适用于长袖外套，请核对商品系列。'
    );
  }
  check(
    supplied(widthMm) === (garment || eyewear) && supplied(lengthMm) === (garment || runner),
    400,
    garment
      ? '服装需同时填写平铺胸宽和衣长（毫米）。'
      : eyewear
        ? '眼镜只填镜框总宽（毫米）。'
        : '跑鞋只填鞋底全长（毫米）。'
  );
  const mm = (n, low, high) => {
    check(
      ['string', 'number'].includes(typeof n) &&
        /^\d{1,4}(?:\.\d{1,2})?$/.test(String(n)) &&
        +n >= low &&
        +n <= high,
      400,
      '请以毫米填写商品尺寸，保留至多两位小数，并核对范围。'
    );
    return Number(n);
  };
  if (supplied(baseSize)) {
    const key = str(String(baseSize), 32);
    check(sizeCode.test(key), 400, '请填写有效基准尺码。');
    info.baseSize = key;
  }
  if (supplied(dimensionSource)) info.dimensionSource = clean(dimensionSource, 64);
  return {
    ...(garment && { widthMm: mm(widthMm, 150, 1400), lengthMm: mm(lengthMm, 220, 1900) }),
    ...(supplied(centerBackSleeveMm) && { centerBackSleeveMm: mm(centerBackSleeveMm, 250, 1600) }),
    ...(eyewear && { widthMm: mm(widthMm, 60, 230) }),
    ...(runner && { lengthMm: mm(lengthMm, 85, 480) }),
  };
}

function parse(raw, sample) {
  const source = sample ? '手动导入 · 样例' : '门店文件导入';
  const items = new Map();
  const data = rowsOf(raw, columns);
  for (const [index, r] of data.entries()) {
    try {
      const sku = str(r.sku, 64),
        size = str(String(r.size ?? ''), 32);
      check(
        code.test(sku) && redact(sku).sanitized === sku && !['ALL', 'INTERNAL_HR'].includes(sku),
        400,
        '请填写有效的商品编号。'
      );
      check(
        sizeCode.test(size) && !['constructor', 'prototype', 'toString'].includes(size),
        400,
        '规格格式不正确。'
      );
      check(
        /^\d{1,7}(\.\d{1,2})?$/.test(String(r.price)) && /^\d{1,6}$/.test(String(r.qty)),
        400,
        '单价用元，最多两位小数。数量必须是非负整数。'
      );
      const price = integer(Math.round(Number(r.price) * 100), 100, 100000000),
        qty = integer(Number(r.qty), 0, 100000);
      const { name, category, aisle, highlight } = r;
      const info = {
        sku,
        name: clean(name, 80),
        category: Object.hasOwn(titles, category) ? titles[category] : clean(category, 32),
        currency: '¥',
        aisle: clean(aisle, 80),
        highlight: highlight ? clean(highlight, 180) : '',
        rating: 0,
        badge: '',
        source,
      };
      if (r.family) info.family = clean(r.family, 40);
      if (r.color) info.color = clean(r.color, 26);
      if (r.tint) {
        check(/^#[\da-f]{6}$/i.test(r.tint), 400, '颜色值应为六位十六进制色号。');
        info.tint = r.tint;
      }
      if (r.barcode) {
        check(
          typeof r.barcode === 'string' && /^[0-9]{8,14}$/.test(r.barcode),
          400,
          '条码请保留为 8 至 14 位数字文本。'
        );
        info.barcode = r.barcode;
      }
      const dimension = dimensionRow(r, info);
      const entry = items.get(sku) || {
        info,
        price,
        sizes: new Map(),
        finishes: new Map(),
        dimensions: new Map(),
      };
      if (dimension) entry.dimensions.set(size, dimension);
      check(
        isDeepStrictEqual(info, entry.info) && entry.price === price,
        400,
        '同一 SKU 的价格与商品属性需一致。'
      );
      check(!entry.sizes.has(size) && entry.sizes.size < 64, 400, '同一规格重复或超过 64 种规格。');
      if (r.finish !== undefined && r.finish !== '') {
        check(
          info.category === 'Spaces' && ['CHAIR', 'TABLE', 'LAMP'].includes(info.family),
          400,
          '材质色号需搭配家居类别和 CHAIR、TABLE 或 LAMP。'
        );
        check(
          typeof r.finish === 'string' && /^#[\da-f]{6}$/i.test(r.finish),
          400,
          '材质色号需为六位十六进制。'
        );
        entry.finishes.set(size, r.finish);
      }
      entry.sizes.set(size, qty);
      items.set(sku, entry);
    } catch (e) {
      if (e instanceof Problem) throw new Problem(e.status, '第 ' + (index + 1) + ' 条数据，' + e.message);
      throw e;
    }
  }
  for (const entry of items.values()) {
    if (entry.dimensions.size) {
      const { info, dimensions, sizes } = entry;
      check(dimensions.size === sizes.size, 400, '同款商品每种尺码都需填写尺寸。');
      const sleeves = [...dimensions.values()].filter((d) => d.centerBackSleeveMm !== undefined);
      check(!sleeves.length || sleeves.length === sizes.size, 400, '同款外套需为全部尺码填写后领中心至袖口长度，或全部留空。');
      if (!info.baseSize) {
        const preferred = ['Running', 'Racing'].includes(info.category) ? '42' : 'M';
        const ordered = [...dimensions].sort(
          (a, b) =>
            (a[1].widthMm || a[1].lengthMm) - (b[1].widthMm || b[1].lengthMm) || a[0].localeCompare(b[0])
        );
        info.baseSize = dimensions.has(preferred) ? preferred : ordered[Math.floor(ordered.length / 2)][0];
      }
      check(dimensions.has(info.baseSize), 400, '基准尺码必须在同款商品的尺寸表中。');
      info.dimensions = Object.fromEntries(dimensions);
    }
    if (entry.finishes.size) {
      check(entry.finishes.size === entry.sizes.size, 400, '请为同一家具的每种规格填写材质色号。');
      entry.info.finishes = Object.fromEntries(entry.finishes);
    }
  }
  return { items, rows: data.length };
}

export function inventoryRoutes(api, authorize, get) {
  api.post(
    '/catalog/import',
    authorize('catalog', async (q, u, req) => {
      const { source, store, sample, revision, confirm, preview } = req.body;
      const label = clean(store, 42);
      const { items, rows } = parse(source, sample === true);
      const attach = req.body.publicSpecs === true;
      const local = req.body.localSpecs;
      check(!attach || local === undefined, 400, '请只选择联网或本地一种规格来源。');
      const sources = attach || local !== undefined ? await addPublishedDimensions(items, local) : [];
      const fingerprints = sources.map((s) => (s.input === 'file' ? 'file:' : '') + s.sha256).sort();
      const t = get(q.org);
      const { shop } = t;
      const db = shop.db;
      // Preview is tied to text, account, tenant and the pre-edit catalogue.
      const key = digest(
        JSON.stringify([q.org, u.actor, revision, label, source, sample === true, ...fingerprints])
      );
      if (confirm === true) {
        check(preview === key, 409, '文件或门店已改变，请重新预览。');
        const imported = db
          .prepare('SELECT total FROM catalog_imports WHERE id=? AND actor=?')
          .get(key, u.actor);
        if (imported) return { applied: true, replay: true, total: imported.total };
      }
      check(shop.profile().revision === revision, 409, '库存或订单已更新，请刷新预览。');
      const current = new Map(t.state.inventory.map((i) => [i.sku, i]));
      const barcodes = new Set(),
        skus = new Set();
      let measured = 0,
        removedCharts = 0;
      let added = 0,
        units = 0;
      const summary = [];
      for (const [sku, item] of current)
        if (!items.has(sku)) {
          skus.add(sku.toUpperCase());
          if (item.barcode) barcodes.add(item.barcode);
        }
      for (const [sku, { info, price, sizes }] of items) {
        const old = current.get(sku);
        check(!skus.has(sku.toUpperCase()), 409, 'SKU 与其他款式仅大小写不同。');
        check(!info.barcode || !barcodes.has(info.barcode), 409, '条码与其他商品重复。');
        skus.add(sku.toUpperCase());
        if (info.barcode) barcodes.add(info.barcode);
        if (info.dimensions) measured++;
        else if (old?.dimensions) removedCharts++;
        if (!old) added++;
        if (old) {
          check(
            Object.keys(old.stockBySize).every((size) => sizes.has(size)),
            409,
            '请补齐 ' + sku + ' 的原有规格。下架规格填写数量 0。'
          );
          check(old.category === info.category, 409, '现有商品不能更换品类，请使用新 SKU。');
        }
        const qty = [...sizes.values()].reduce((sum, n) => sum + n, 0);
        units += qty;
        if (summary.length < 12)
          summary.push({
            sku,
            name: info.name,
            price,
            qty,
            update: !!old,
            ...(info.dimensions && {
              dimensions: info.dimensions,
              baseSize: info.baseSize,
              dimensionSource: info.dimensionSource,
            }),
          });
      }
      const result = {
        preview: key,
        rows,
        units,
        total: items.size,
        added,
        summary,
        store: label,
        measured,
        removedCharts,
        sources,
      };
      if (confirm !== true) return result;
      const now = new Date().toISOString();
      shop.tx(() => {
        const upsert = db.prepare(`INSERT INTO products VALUES(?,?,?,1,?)
        ON CONFLICT(sku) DO UPDATE SET info=excluded.info,price=excluded.price,version=version+1,updated=excluded.updated`);
        const stock = db.prepare(
          'INSERT INTO stock VALUES(?,?,?) ON CONFLICT(sku,size) DO UPDATE SET qty=excluded.qty'
        );
        const log = db.prepare('INSERT INTO inventory_log VALUES(?,?,?,?,?,?,?)');
        for (const [sku, { info, price, sizes }] of items) {
          upsert.run(sku, JSON.stringify(info), price, now);
          for (const [size, qty] of sizes) {
            stock.run(sku, size, qty);
            const delta = qty - (current.get(sku)?.stockBySize[size] || 0);
            log.run(digest(JSON.stringify([key, sku, size])), sku, size, delta, price, 'import:' + key, now);
          }
        }
        db.prepare(
          'UPDATE catalog_meta SET name=?,revision=revision+1,expected=(SELECT count(*) FROM products),updated=? WHERE id=1'
        ).run(label, now);
        db.prepare('INSERT INTO catalog_imports VALUES(?,?,?,?)').run(key, u.actor, items.size, now);
      });
      shop.sync();
      await q.audit('catalog.import', key, {
        rows,
        units,
        added,
        total: items.size,
        sample: sample === true,
        measured,
        removedCharts,
        fingerprints,
      });
      q.notify('admin');
      return { ...result, applied: true };
    })
  );
}
