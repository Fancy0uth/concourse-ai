// Shared production modules, fed exclusively with the public demo snapshot.
import { plan } from '../src/lib/publicRoute.mjs';
import { t2GateHint, incompleteWaypoint, directionRequest } from '../server/destinations.mjs';
import { visitorSize, severalSizes, productMatches, purchaseRefused } from '../server/products.mjs';
import { redact, fundsGuard } from '../server/workspace/privacy.mjs';
import { terms, rankPassages } from '../server/passage-search.mjs';

export const stops = ['b12', 'starbucks', 'medical', 'puma', 'lounge'];
export const initialTrip = Object.freeze({ target: 'b12', accessible: false, closed: false });
export function journey(trip, network) {
  if (!stops.includes(trip.target)) throw Error('Unknown destination');
  const prefs = { mode: trip.accessible ? 'accessible' : 'fast', closed: trip.closed ? ['main'] : [] };
  return plan(trip.target, prefs, network);
}

// A share is just instructions for recomputing a route. No chat, token, contact,
// basket, inventory or free-form text belongs in the QR code.
export function routeHash(trip, language) {
  if (!stops.includes(trip.target)) throw Error('Unknown destination');
  return '#r/' + trip.target + '/' + (trip.accessible ? '1' : '0') +
    (trip.closed ? '1' : '0') + '/' + (language === 'en' ? 'en' : 'zh');
}
export function parseRoute(hash) {
  const match = /^#r\/([a-z0-9]+)\/([01])([01])\/(en|zh)$/.exec(hash);
  if (!match || !stops.includes(match[1])) return null;
  return {
    trip: { target: match[1], accessible: match[2] === '1', closed: match[3] === '1' },
    language: match[4],
  };
}

const synonyms = [
  [/umbrella/i, '雨伞借还柜'],
  [/code|unlock|pass(word)?/i, '解锁口令'],
  [/lost\s*(?:and|&)?\s*found|lost (an? |my )?item/i, '失物招领'],
  [/luggage|baggage/i, '行李寄存'],
  [/until|hours|clos(e|ing)/i, '每天开放时间'],
  [/return (the |my |an )?umbrella/i, '次日晚上归还原柜'],
  [/寄包|存包|寄存|寄放/, '行李寄存'],
  [/丢了|丢失|遗失|失物/, '失物招领'],
  [/借伞|借把伞|伞柜|借一把伞/, '雨伞借还柜'],
  [/密码|口令/, '解锁口令'],
  [/还伞|归还/, '次日晚上归还原柜'],
  [/几点|关门|开放/, '每天开放时间'],
];
export function manualSearch(text, manual) {
  const query = [text, ...synonyms.filter(([r]) => r.test(text)).map(([, t]) => t)].join(' ');
  const doc = { id: 'example-manual', sourceType: 'pdf', title: manual.title };
  const corpus = manual.chunks.map((chunk, index) => ({
    chunk, index, doc, frequencies: terms(chunk.text), header: new Map(),
  }));
  return rankPassages({ query, corpus, visible: d => d === doc })[0];
}

const sensitive = /[\w.+-]+@[\w.-]+\.\w+|(?:\d[\s()-]*){7,}|证件号|护照号|(?:api[_ -]?key|password|token)\s*[:=]|https?:\/\//i;
const storePath = /(?:门店|旗舰店|商店|店铺|去|带路|路线|导航|怎么走|在哪|where|directions?|walk|take me to|go to|to the store)/i;
const places = [
  ['starbucks', /星巴克|咖啡|coffee|cafe|café|starbucks/i],
  ['medical', /医疗|医护|急救|医务|medical|first aid|clinic/i],
  ['lounge', /贵宾|休息室|lounge|vip/i],
];
const manualTopics = /寄存|寄放|存包|寄包|行李|雨伞|借伞|伞柜|借把伞|还伞|归还|失物|招领|丢了|遗失|丢失|baggage|luggage|umbrella|lost/i;
const flight = /航班|登机时间|起飞|航司|\bflight\b|\b[a-z]{2}[ -]?\d{2,4}\b/i;
export function interpret(raw, trip, { catalog, manual }) {
  const text = raw.normalize('NFKC').trim().slice(0, 240);
  const keep = reason => ({ kind: reason, trip });
  if (!text) return keep('help');
  if (raw.length > 240) return keep('privacy');
  if (sensitive.test(text) || redact(text).redactions.length) return keep('privacy');
  if (flight.test(text)) return keep('flight');
  const request = directionRequest(text);
  if (request.declined || purchaseRefused(text) || /(?:不[用必想要]|别)(?:帮我)?查|(?:do not|don't) (?:check|look up)/i.test(text)) return keep('refused');
  if (fundsGuard(text) || /付款|结账|下单|支付|charge my|checkout|pay (for|now)|place (an |my )?order/i.test(text))
    return keep('payment');
  if (/宠物|托运|pet (counter|transport|check)/i.test(text)) return keep('scan');
  if (manualTopics.test(text)) {
    const hit = manualSearch(text, manual);
    return hit ? { kind: 'manual', trip, citation: { page: hit.page, quote: hit.quote } } : keep('help');
  }

  const hint = t2GateHint(text);
  if (hint === 'conflict' || hint === 'unlabelled') return keep('conflict');
  if (hint === 'other') return keep('unknown');
  if (hint === 'confirm' || hint === 'damaged' || incompleteWaypoint(text) ||
    (!hint && /登机口|\bgate\b/i.test(text))) return keep('missing');
  const ids = places.filter(([, pattern]) => pattern.test(text)).map(([id]) => id);
  if (hint === 'exact') ids.push('b12');
  if (severalSizes(text) || /\bsize\s+\d+\s+(?:or|and)\s+\d+/i.test(text)) return keep('manySizes');

  let matches = productMatches(catalog, text);
  const size = visitorSize(text, matches.length > 0, false);
  const explicitStore = /运动(?:门|商)?店|门店|店铺|旗舰店|sports?\s+(?:store|shop)|puma\s+(?:store|shop)/i.test(text);
  const askingStore = explicitStore || /puma/i.test(text);
  const stockRequest = !!size || /库存|有货|剩几|尺码|存货|stock|available|sizes?/i.test(text);
  if (askingStore && (explicitStore || storePath.test(text)) && !stockRequest &&
    (explicitStore || !ids.length || /去\s*puma|to puma/i.test(text))) {
    ids.push('puma');
    matches = [];
  }
  if (ids.length > 1) return keep('conflict');
  if (size && /^\d/.test(size) && !matches.length && /码|\bsize/i.test(text)) {
    matches = catalog.filter(item => ['Running', 'Racing'].includes(item.category));
  }
  if (!ids.length && !matches.length && !request.stepFree) return keep('help');
  const next = {
    ...trip, target: ids[0] || trip.target,
    accessible: request.stepFree || trip.accessible,
  };
  return {
    kind: matches.length ? 'stock' : 'route',
    trip: next, routeRequested: ids.length > 0 || request.stepFree,
    products: matches.map(p => p.sku), size,
  };
}

// The static site has one in-memory store per tab. Quotes are immutable and
// revision checked; a replay or an edited price must not consume inventory.
export function openStore(items) {
  return { catalog: items, receipts: [], revision: 0 };
}
export function quote(store, sku, size, quantity, print = '') {
  const item = store.catalog.find(row => row.sku === sku);
  if (!item || typeof size !== 'string' || typeof print !== 'string' ||
    !Object.hasOwn(item.stockBySize, size) || !Number.isInteger(quantity) ||
    quantity < 1 || quantity > 5 || item.stockBySize[size] < quantity ||
    (print && (item.family !== 'JERSEY' || !/^\d{1,2}$/.test(print)))) return null;
  return Object.freeze({ revision: store.revision, sku, size, print, quantity, total: item.price * quantity });
}
export function settle(store, order) {
  if (!order || typeof order.print !== 'string' || order.revision !== store.revision) return store;
  const { sku, size, quantity, print } = order;
  const checked = quote(store, sku, size, quantity, print);
  if (!checked || checked.total !== order.total) return store;
  const catalog = store.catalog.map(row => row.sku !== sku ? row : {
    ...row, stockBySize: { ...row.stockBySize, [size]: row.stockBySize[size] - quantity },
  });
  const receipt = { ...checked, id: 'T2-' + String(store.revision + 1).padStart(3, '0') };
  return { catalog, revision: store.revision + 1, receipts: [receipt, ...store.receipts] };
}
