import { parsePdf } from '../knowledge.mjs';
import { check, digest, Problem } from './base.mjs';
import known from '../size-charts.json' with { type: 'json' };

// Operator opt-in, public documents only. No SKU, price, inventory, client
// metadata, credentials or caller-provided URLs are sent to these hosts.
const changed = '公开尺码表的版本或列值已变化，请先核对来源，或改用门店文件中的尺寸。';
const cache = new Map();
const pending = new Map();

function parseRow(value, labels) {
  // Reviewed tables use inches. Round once to hundredths of a millimetre.
  const tokens = value
    .replace(/(\d)\s+(\d+\/\d+)/g, '$1+$2')
    .trim()
    .split(/\s+/);
  check(tokens.length === labels.length, 502, changed);
  return tokens.map((token) => {
    const m = /^(\d{2})(?:\+(\d+)\/(\d+))?$/.exec(token);
    check(m, 502, changed);
    const num = Number(m[2] || 0), den = Number(m[3] || 1);
    check(!m[2] || (num > 0 && num < den && [2, 4, 8, 16].includes(den)), 502, changed);
    const units = Number(m[1]) * den + num;
    check(units >= 12 * den && units <= 50 * den, 502, changed);
    return Math.round((units * 2540) / den) / 100;
  });
}

export function parseMeasurements(id, pages) {
  check(typeof id === 'string' && Object.hasOwn(known, id) &&
    Array.isArray(pages) && pages.length === 1 && typeof pages[0] === 'string', 502, changed);
  const text = pages[0].replace(/\s+/g, ' ').trim();
  const { sizes, jacket } = known[id];
  const table = /PRODUCT MEASUREMENTS (.+)$/i.exec(text)?.[1];
  check(table?.startsWith(sizes + ' '), 502, changed);
  const body = table.slice(sizes.length + 1);
  check(/^(?:Chest Width|Body Length at Back) /i.test(body), 502, changed);
  const labels = sizes.split(' ');
  const chest = /Chest Width ([0-9/ ]+)/i.exec(body);
  const height = /Body Length at Back ([0-9/ ]+)/i.exec(body);
  check(chest && height, 502, changed);
  const widths = parseRow(chest[1], labels),
    lengths = parseRow(height[1], labels);
  let sleeves;
  if (jacket) {
    // The PDF text layer splits "Sleeve" and "from". Both styles measure
    // from centre back neck, across the shoulder and down to the cuff.
    const sleeve = /Sleev\s*e Length (?:f\s*rom Center Back )?([0-9/ ]+)/i.exec(body);
    check(sleeve && text.endsWith(' ' + id) && /center (?:back neck|of neck)/i.test(text), 502, changed);
    sleeves = parseRow(sleeve[1], labels);
  }
  return Object.fromEntries(labels.map((key, i) => [key, {
    widthMm: widths[i], lengthMm: lengths[i], ...(sleeves && { centerBackSleeveMm: sleeves[i] }),
  }]));
}

const sourceUrl = id => 'https://www.storessimple.com/SanMar/measurements/' + id + '_productmeasurement.pdf';

async function verifiedTable(id, raw, local = false) {
  const { bytes, sha256 } = known[id];
  check(raw.length === bytes && digest(raw) === sha256, local ? 400 : 502, changed);
  const { pages, ocrPages } = await parsePdf(raw);
  check(!ocrPages?.length, 502, changed);
  const dimensions = parseMeasurements(id, pages);
  const source = { id, sha256, url: sourceUrl(id), readAt: new Date().toISOString() };
  if (local) source.input = 'file';
  return { dimensions, source };
}

// The browser sends only the verified bytes, never the operator's path.
// Re-check every file against the approved list before starting a PDF worker.
function localTables(files, ids) {
  check(Array.isArray(files) && files.length === ids.size && files.length <= Object.keys(known).length,
    400, '请为目录中每个匹配款号选择一份原始 PDF。');
  const result = new Map();
  const limit = 4 * Math.ceil(Math.max(...Object.values(known).map(item => item.bytes)) / 3);
  for (const b64 of files) {
    check(typeof b64 === 'string' && b64.length > 0 && b64.length <= limit, 400, '规格文件格式或大小不符。');
    const raw = Buffer.from(b64, 'base64');
    check(raw.toString('base64') === b64, 400, '规格文件编码不正确。');
    const hash = digest(raw);
    const id = [...ids].find(key => raw.length === known[key].bytes && hash === known[key].sha256);
    check(id, 400, '规格文件与目录款号或已核验的版本不符。');
    check(!result.has(id), 400, '同一款号的规格文件只需选择一次。');
    result.set(id, raw);
  }
  return result;
}

async function lookup(id) {
  const { bytes } = known[id];
  const url = sourceUrl(id);
  try {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(9000) });
    if (
      response.status !== 200 ||
      !/^application\/pdf(?:;|$)/i.test(response.headers.get('content-type') || '')
    ) {
      await response.body?.cancel();
      throw new Problem(502, changed);
    }
    const parts = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      check(size <= bytes, 502, changed);
      parts.push(chunk);
    }
    return await verifiedTable(id, Buffer.concat(parts));
  } catch (e) {
    if (e instanceof Problem) throw e;
    throw new Problem(502, '未能读取公开规格，未更改目录。请稍后重试或填写已核对的尺寸。');
  }
}

export async function readMeasurements(id) {
  check(typeof id === 'string' && Object.hasOwn(known, id), 400, '未知的公开款号。');
  const current = cache.get(id);
  if (current && current.until > Date.now()) return current.table;
  if (!pending.has(id)) {
    const task = lookup(id)
      .then((table) => {
        cache.set(id, { until: Date.now() + 6 * 3600000, table });
        return table;
      })
      .finally(() => pending.delete(id));
    pending.set(id, task);
  }
  return pending.get(id);
}

// Resolve every candidate before writing the merchant catalog. Reject
// partial charts, conflicting values, unsupported cuts and missing matches.
export async function addPublishedDimensions(items, localFiles) {
  const matches = [];
  for (const [sku, entry] of items) {
    const id = sku.split(/[-_]/, 1)[0];
    if (!Object.hasOwn(known, id)) continue;
    const { jacket } = known[id];
    check(
      entry.info.category === 'Apparel' &&
        (jacket ? entry.info.family === 'JACKET' : !entry.info.family || ['TEE', 'JERSEY'].includes(entry.info.family)),
      400,
      jacket ? '该款号只可用于服装类 JACKET 外套。' : '公开规格只可用于相应的短袖上衣。'
    );
    check(!entry.info.dimensions, 400, '同款商品已填尺寸，请选择一种来源。');
    matches.push({ entry, id });
  }
  check(matches.length, 400, '目录中未找到 BC3001、5000、JST56 或 JST70 款号。');
  const sources = [];
  const ids = new Set(matches.map(m => m.id));
  // Local mode cannot read or populate the network cache, even on failure.
  const local = localFiles === undefined ? undefined : localTables(localFiles, ids);
  for (const id of ids) {
    const { dimensions, source } = local
      ? await verifiedTable(id, local.get(id), true)
      : await readMeasurements(id);
    sources.push(source);
    for (const { entry } of matches.filter((m) => m.id === id)) {
      const keys = [...entry.sizes.keys()];
      check(
        keys.every((k) => Object.hasOwn(dimensions, k)),
        400,
        '该公开规格表未包含全部尺码。请核对尺码名称。'
      );
      // Preserve an M reference even when that size is not sold. No stock
      // for that reference is invented and no item is added to the shop.
      entry.info.dimensions = Object.fromEntries([...new Set(['M', ...keys])].map((k) => [k, dimensions[k]]));
      entry.info.baseSize = 'M';
      entry.info.dimensionSource = 'SanMar · ' + id + (local ? ' 本地核验原表' : ' 公开规格');
      entry.info.dimensionReference = source;
    }
  }
  return sources;
}
