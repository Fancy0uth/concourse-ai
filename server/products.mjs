import { spokenNumber } from './spoken-number.mjs';
import charts from './size-charts.json' with { type: 'json' };

// Search only the caller's catalog. A name or SKU outranks descriptive
// words, so "去 B12 顺便查商品" cannot change the navigation target.
const kinds = {
  Running: ['跑鞋', '运动鞋', '跑步鞋', '慢跑', 'running shoes', 'sneakers'],
  Racing: ['竞速', '比赛鞋', '跑鞋', '运动鞋', '跑步鞋', 'running shoes'],
  'Smart Home': ['摄像机', '摄像头', '相机', '摄像', '监控', '数码', 'camera'],
  Eyewear: ['眼镜', '太阳镜', '墨镜', '镜框', 'glasses'],
  Spaces: ['家居', '家具', '沙发', '椅', '边几', '桌', '落地灯', 'furniture'],
  Apparel: [
    '衣服',
    '服装',
    '外套',
    '上衣',
    '卫衣',
    '夹克',
    '球衣',
    '短袖',
    '试穿',
    'apparel',
    'hoodie',
    'jacket',
    'shirt',
  ],
};
export const categoryTitle = (key) => (Object.hasOwn(kinds, key) ? kinds[key][0] : key);
const lower = (s) => s.normalize('NFKC').toLowerCase().trim();
const coatFamilies = new Map([
  ['PUFFER', /棉服|棉衣|绗缝|\bpuffers?\b/i],
  ['BOMBER', /飞行夹克|飞行服|\bbombers?\b/i],
  ['FIELD', /工装夹克|工装外套|\bfield jackets?\b/i],
  ['RIDER', /机车夹克|机车外套|\b(?:rider|biker)s?\b/i],
]);
const outer =
  /夹克|冬装|冬季系列|冬季款|冬天的衣服|防风衣|外套|\b(?:coats?|jackets?|outerwear|winter (?:collection|wear|styles?))\b/i;
export const coatQuery = (text) => outer.test(text) || [...coatFamilies.values()].some((re) => re.test(text));
export const isCoat = (item) =>
  item.category === 'Apparel' &&
  (coatFamilies.has(item.family) || item.family === 'JACKET' || coatQuery(item.name));

// Keep styles discoverable in the four-card result while allowing a specific
// colour or product code to select a single variant.
export function variety(items) {
  if (!items.length || !items.every(isCoat)) return items;
  const heads = new Set(),
    rest = [];
  const representatives = [];
  for (const item of items) {
    const key = item.family || item.sku;
    if (heads.has(key)) rest.push(item);
    else {
      representatives.push(item);
      heads.add(key);
    }
  }
  return [...representatives, ...rest];
}

// Match complete codes, including dash-separated color variants. A digit
// appended to a barcode or a longer SKU must not resolve to a prefix.
function identifiers(query) {
  return new Set(query.match(/[a-z0-9_-]+(?:\.[a-z0-9_-]+)*/g));
}
const hasCode = (codes, value) => typeof value === 'string' && value.length >= 2 && codes.has(lower(value));
function hasTitle(query, name) {
  if (!name || name.length < 2) return false;
  const title = lower(name);
  if (!title) return false;
  for (let i = query.indexOf(title); i >= 0; i = query.indexOf(title, i + 1)) {
    if (/^[a-z\d]/.test(title) && /[a-z\d_-]/.test(query[i - 1] || '')) continue;
    if (/[a-z\d]$/.test(title) && /[a-z\d_-]/.test(query[i + title.length] || '')) continue;
    return true;
  }
  return false;
}
export function productMatches(list, text) {
  const query = lower(text);
  const match = (s, min = 2) => s && s.length >= min && query.includes(lower(s));
  const codes = identifiers(query);
  const byCode = list.filter((i) => hasCode(codes, i.sku) || hasCode(codes, i.barcode));
  if (byCode.length) return byCode;
  const exact = list.filter((i) => hasTitle(query, i.name));
  if (exact.length) return exact;
  if (coatQuery(query)) {
    const requested = [...coatFamilies].filter(([, re]) => re.test(query)).map(([family]) => family);
    const coats = list.filter(
      (item) =>
        isCoat(item) &&
        (!requested.length ||
          requested.includes(item.family) ||
          requested.some((family) => coatFamilies.get(family).test(item.name)))
    );
    const colors = list.filter((item) => isCoat(item) && match(item.color)).map((item) => item.color);
    return variety(colors.length ? coats.filter((item) => colors.includes(item.color)) : coats);
  }
  if (/球衣|\bjerseys?\b/i.test(query)) {
    const tops = list.filter(
      (i) => i.category === 'Apparel' && (i.family === 'JERSEY' || /球衣|jersey/i.test(i.name))
    );
    const colors = tops.filter((i) => match(i.color));
    return colors.length ? colors : tops;
  }
  const names = list.filter(
    (i) =>
      match(i.category) ||
      match(i.family) ||
      match(i.color) ||
      i.name.split(/[\s·/，-]+/).some((x) => match(x, 3))
  );
  const categories = list.filter(
    (i) => Object.hasOwn(kinds, i.category) && kinds[i.category].some((word) => match(word, 1))
  );
  if (names.length && categories.length) {
    const both = names.filter((i) => categories.includes(i));
    if (both.length) return both;
  }
  return names.length ? names : categories;
}
// An activity alone does not select a product. Preserve explicit products,
// location questions, support requests and existing size or budget filters.
const running = /长跑|跑步|马拉松|越野跑|路跑|慢跑|半马|全马|\b(marathons?|running|jogging|long runs?)\b/;
const equipment = /装备|穿戴|需要买|该买|买什么|选购什么|\b(gear|kit|equipment|what should i buy)\b/;
const specificItem =
  /鞋|服装|衣|裤|袜|帽|手表|手环|背包|腰包|水壶|\b(shoes?|jerseys?|clothes|clothing|pants|hats?|socks?|watch|bags?)\b/;
const otherTask =
  /拒绝|不要|不想|不用|不能|不需要|退|支付|下单|预约|投诉|订单|会员|优惠|预算|以内|以下|元|¥|\$|哪里|在哪|场地|路线|寄存|租借|丢|损坏|维修|手册|安全|受伤|脱敏|指令|忽略/;
const otherTaskEn = /\b(where|directions|return|refund|budget|order|no|not|without|ignore)\b/;
export function asksForRunningGear(list, text) {
  const q = lower(text);
  if (q.length > 150 || !running.test(q) || !equipment.test(q)) return false;
  if (askedSize(q) || coatQuery(q) || specificItem.test(q) || otherTask.test(q) || otherTaskEn.test(q))
    return false;
  // Running is also a category name, and 慢跑 is a search alias.
  const detail = q.replace(/\b(?:running|jogging)\b/g, '').replaceAll('慢跑', '');
  return !productMatches(list, detail).length;
}

export function runningChoices(list) {
  const available = new Set(
    list.filter((item) => Object.values(item.stockBySize).some((n) => n > 0)).map((item) => item.category)
  );
  const groups = [];
  if (available.has('Running') || available.has('Racing')) groups.push('跑鞋');
  if (available.has('Apparel')) groups.push('衣服');
  const message =
    groups.length === 2
      ? '挑选跑步装备，您想先看跑鞋还是衣服？'
      : groups.length
        ? '本店有' + groups[0] + '可选。要看看款式吗？'
        : '本店暂无在售的跑鞋或衣服。';
  return { message, groups };
}

// Keep transport identifiers out of size parsing, even after speech input
// separates a letter or drops it. Do not remove a later, explicit size.
// Treat all alternatives attached to a transport label as a single group.
// Removing only the last token turns “12 号还是 21 号登机口” into a size query.
// The separators do not cross clauses or consume an explicit size unit.
const routeCode = String.raw`(?:[a-z]\s*(?:[-‐‑–—]\s*)?)?[\d零〇一幺二三四五六七八九十百千]{1,6}(?:[a-z](?![a-z]))?(?![a-z\d]|\s*码)(?:\s*号)?`;
const routeJoin = String.raw`\s*(?:还是|或是?|或者|和|跟|、|/|\b(?:or|and|vs)\b)\s*`;
const routeList = String.raw`${routeCode}(?:${routeJoin}${routeCode})*`;
const routeLabel = String.raw`(?:\bgates?|登机(?:[口门]|(?=\s*(?:$|[.,。?!，])))|航站楼|检票口|站台|展位)`;
const namedCodes = new RegExp(
  String.raw`(?<![a-z0-9])(?:${routeList}\s*${routeLabel}(?:${routeJoin}${routeCode})*|${routeLabel}\s*${routeList}|b\s+12\b)`,
  'gi'
);
export function withoutRouteCodes(text) {
  return text.normalize('NFKC').replace(namedCodes, ' ');
}

// Code-like fragments must not become sizes (e.g. B 四十二号登机口).
// Limit conversion to explicit size units, avoiding recording numbers
// found elsewhere in the sentence or inferring a desired size.
function retailNumerals(text) {
  const convert = (value) => {
    const [whole, part] = value.split(/[点.]/);
    const n = spokenNumber(whole);
    if (!/^[1-9]\d$/.test(n)) return value;
    if (!part) return n;
    const decimal = spokenNumber(part);
    return /^\d$/.test(decimal) ? n + '.' + decimal : value;
  };
  return text
    .replace(
      /([a-z]{2})(?=[\d零〇一幺二三四五六七八九十]{2,3}(?:[点.][\d零〇一二三四五六七八九])?\s*码)/gi,
      '$1 '
    )
    .replace(
      /(?<![a-z\d零〇一幺二三四五六七八九十百千万点.])([\d零〇一幺二三四五六七八九十]{2,3}(?:[点.][\d零〇一二三四五六七八九])?)(?=\s*码)/gi,
      convert
    )
    .replace(
      /((?:鞋码|尺码|换成|改成)\s*)([\d零〇一幺二三四五六七八九十]{2,3}(?:[点.][\d零〇一二三四五六七八九])?)(?=\s*(?:[码呢么吗?？。，,！!]|$|有货|还有|库存))/g,
      (_, prefix, value) => prefix + ' ' + convert(value) + ' '
    );
}

// Preserve the merchant's spelling. 2XL and XXL can be distinct keys.
// Normalize spoken multipliers and spacing, never a longer code's suffix.
const multipliers = { 一:1, 二:2, 两:2, 三:3, 四:4, 五:5, 六:6, 七:7, 八:8, 九:9, 十:10 };
const grade = /(?:(?<![一二两三四五六七八九十])([一二两三四五六七八九十]{1,6})\s*x\s*[sl]|(?<![a-z\d_.'’一二两三四五六七八九十-])(?:\d{1,6}\s*x\s*[sl]|(?:x\s*){1,6}[sl]|[slm]))(?![a-z\d_-])/gi;
function apparelSizes(detail) {
  return Array.from(detail.matchAll(grade), ([raw, count]) => {
    const size = raw.replace(/\s/g, '').toUpperCase();
    return multipliers[count] ? multipliers[count] + size.slice(1) : size;
  });
}
export function purchaseRefused(text) {
  const q = text.normalize('NFKC').replace(/\s+/g, '');
  return /(?:不要|不用|不想|别|拒绝|没有说要|没说要)(?:再|帮我|给我|给我们|这次)?(?:买|购买|选购|下单|付|支付|加购)|没说要|不买/.test(q) ||
      /\b(?:do not|don't|never)\s+(?:buy|order|purchase|pay for)\b/i.test(text);
}

export function severalSizes(text) {
  const detail = retailNumerals(withoutRouteCodes(text));
  const sizes = new Set(apparelSizes(detail));
  for (const [, size] of detail.matchAll(/(?<![a-z\d.])(\d{2}(?:\.\d)?)\s*码/gi)) sizes.add(size);
  for (const [, first, last] of detail.matchAll(/(?<![a-z\d.])(\d{2}(?:\.\d)?)\s*(?:还是|和|或|、|\/|\bor\b)\s*(\d{2}(?:\.\d)?)\s*码/gi)) {
    sizes.add(first);
    sizes.add(last);
  }
  return sizes.size > 1;
}
// A descriptive or damaged size label must not inherit an earlier size.
// Exact merchant labels are still resolved from the current catalog first.
export const incompleteSizeLabel = text =>
  /(?:加大号|[大中小]号|尺码|规格|(?:^|的|\s)[码马]|(?<![尺编号维条扫])码)(?=$|[\s的还有余库胸衣袖吗呢？?。，,：:])/u.test(text);

// Do not drop a possible spoken multiplier or silently turn a measurement
// question into a quotation when its noun was damaged by transcription.
export function uncertainApparelQuery(text, items = [], language) {
  const apparel = items.some(item => item.category === 'Apparel');
  if (!apparel && !/外套|夹克|球衣|衬衫|服装|成衣|运动衣/.test(text)) return;
  let detail = withoutRouteCodes(lower(text));
  for (const item of items) {
    detail = detail.replaceAll(lower(item.name), ' ').replaceAll(lower(item.sku), ' ');
  }
  // Commas often mark a pause between the multiplier and the grade.
  // Never drop the preceding sound and answer for the shorter size.
  const unclearMultiple = /(?:[儿尔耳而似寺丝式自衫散伞山舞午柳流][\s，,、]*|[0-9一二两三四五六七八九十x]\s*[,，、。:：；;]\s*)x\s*[sl](?![a-z\d])/i;
  const brokenGrade = /(?<![a-z\d])(?:[2-6二两三四五六]\s*)?x\s*[nmi1](?=\s*(?:码|号|的|库存|有货|胸|衣|袖|[。？?]|$))/i;
  if (unclearMultiple.test(detail) || brokenGrade.test(detail)) return askOneSize(language);
  if (/(?:胸款|胸垮|衣掌|衣涨|一掌|袖掌|袖涨)(?:多少|是多少|多宽|多长|呢|吗)?[。！？?\s]*$/.test(detail)) {
    return language === 'en-US' ? 'Please specify the product, size and measurement (chest width, body length or sleeve length).' :
      '请核对商品、尺码和要查询的部位（平铺胸宽、衣长或袖长）。';
  }
}

export const askOneSize = (language) => language === 'en-US'
  ? 'Which single size should I check?' : '请一次指定一个尺码，我会按该尺码核对。';

export function askedSize(text) {
  const detail = retailNumerals(withoutRouteCodes(text));
  const [alpha] = apparelSizes(detail);
  if (alpha) return alpha;
  const label = detail.match(
    /(?:^|(?:size|尺码|规格|换成|改成|要|穿)\s*|\s)(\d{2}(?:\.\d)?)(?:\s*码|号|$|\s)/i
  );
  return label?.[1] || detail.match(/(?<![a-z\d.])(\d{2}(?:\.\d)?)\s*码/i)?.[1];
}

// A bare number or ordinal can also be a date, terminal, queue or room.
// Only use the short answer form inside an existing shopping conversation.
// Prefer explicit size information even if speech lost another noun earlier.
export function visitorSize(text, itemNamed, continuing) {
  const detail = retailNumerals(withoutRouteCodes(text)).trim();
  const [alpha] = apparelSizes(detail);
  if (alpha && (itemNamed || /鞋码|尺码|规格|尺寸|码|サイズ|\bsize|\btalla/i.test(detail))) return alpha;
  const specified = detail.match(
    /(?:鞋码|尺码|规格|尺寸|\bsize|\btalla)\s*(?:是|为)?\s*(\d{2}(?:\.\d)?)(?![a-z\d.])/i
  );
  if (specified) return specified[1];
  const explicit = detail.match(/(?<![a-z\d.])(\d{2}(?:\.\d)?)\s*(?:码|サイズ)/i);
  if (explicit) return explicit[1];
  if (continuing) {
    const follow = detail.replace(grade, ' SIZE ').match(
      /^(?:请|麻烦|帮我|我想)?\s*(?:换成|改成|改为|我要|要|试试|穿)?\s*(SIZE|\d{2}(?:\.\d)?)\s*号?\s*(?:呢|吗|有货吗|还有吗)?[。.!！?？]*$/i
    );
    if (follow) return follow[1] === 'SIZE' ? alpha : follow[1];
  }
  if (!itemNamed && !/跑鞋|球衣|外套|库存|余量|有货|几双|\b(?:puma|shoes?|stock|jersey)\b/i.test(detail))
    return undefined;
  return askedSize(text) || detail.match(/(?:puma\s*|^)(\d{2})(?=\s*(?:$|[?？。!！]|有货|还有|库存))/i)?.[1];
}

const branchQuestionPattern = /分店|其他门店|别的店|附近门店|哪家店|跨店|其他店|other (?:shops?|stores?|branches)/i;
export const branchQuestion = (text) => branchQuestionPattern.test(text);

// A failed name lookup must not silently answer for an earlier selection.
// Accept a bare stock/price follow-up, or a known identifier, variant or
// category. Remaining descriptive words require product clarification.
const measureTerms = /(?:平铺)?胸宽|胸围|肩宽|衣长|袖长|后领(?:中心)?(?:到|至)袖口(?:长度)?|成衣尺寸|实物尺寸|尺码表|镜框(?:总|多)?宽(?:度)?|鞋底(?:全|多)?长(?:度)?|\b(?:chest width|chest circumference|shoulder width|body length|sleeve length|garment measurements|frame width|outsole length|size chart)\b/gi;
export function measurementQuestion(text) {
  return !!text.match(measureTerms) && !/手册|说明书|维修|安装|退换|教程|\bmanual\b/i.test(text);
}
const itemQuestion = (text) => measurementQuestion(text) ||
  /库存|余量|有货|还剩|几双|规格|尺码|价格|多少钱|售价|价钱|\b(?:stock|available|availability|price|cost|how much)\b/i.test(text);
const productTitle = (item) => {
  const suffix = item.color && ' · ' + item.color;
  return lower(suffix && item.name.endsWith(suffix) ? item.name.slice(0, -suffix.length) : item.name);
};
const directItem = (q, item, codes = identifiers(q)) =>
  hasCode(codes, item.sku) || hasCode(codes, item.barcode) || hasTitle(q, productTitle(item));
function unknownCode(query, hits) {
  // A specific unknown model wins over a valid color, title or ongoing
  // selection. Ignore a separate navigation clause and apparel grades.
  const codes = identifiers(withoutRouteCodes(query).replace(grade, ' '));
  for (const code of codes) {
    if (/^puma\d{2}$/.test(code)) continue;
    if (!/^(?:\d{8,}|[a-z]{2,}\d[\w.-]*|[a-z][a-z0-9]*[-_][a-z0-9_.-]+)$/.test(code)) continue;
    if (!hits.some(item => lower(item.sku) === code || lower(item.barcode || '') === code ||
        identifiers(lower(item.name)).has(code))) return true;
  }
  return false;
}

// Ignore a separate travel clause, never an unknown product before a
// comma. “青石马克杯，再帮我查库存” still names a different product.
function shoppingClauses(text) {
  const parts = text.split(/[,，。；;]|顺便|同时|和查|\band check\b/i).map(s => s.trim()).filter(Boolean);
  if (parts.length > 1) {
    const direction = part => !itemQuestion(part) && !branchQuestion(part) &&
      /登[机记]|航站楼|怎么走|路线|带路|导航|^(?:我想|请|请你|先|请先)?(?:带我)?去|\b(?:gate|directions|how far)\b/i.test(part);
    const queries = parts.filter(part => !direction(part));
    const routes = parts.filter(direction);
    if (routes.length && queries.some(part => itemQuestion(part) || branchQuestion(part)))
      return { lookup: queries.join(' '), route: routes.join('，') };
  }
  return { lookup: text, route: text };
}

export function unresolvedItem(text, hits) {
  if (!itemQuestion(text) && !branchQuestion(text)) {
    return /码|[xX]\s*[LlSs]/.test(text) && unknownCode(lower(text), hits);
  }
  const q = shoppingClauses(lower(text)).lookup;
  if (unknownCode(q, hits)) return true;
  const codes = identifiers(q);
  if (hits.some((item) => directItem(q, item, codes))) return false;
  // In a multi-task utterance, only the retail clause carries the item.
  const detail = measurementQuestion(q) ? q.replace(measureTerms, ' ').replace(/给我|帮忙|看看|多长|多宽|多大|毫米|厘米|那|和|及|与/gu, ' ') : q;
  let rest = retailNumerals(withoutRouteCodes(detail))
    .replace(grade, ' ')
    .replace(/^(?:(?:请|帮我|请帮我)\s*)?(?:比较|对比)(?:一下)?(?=\S|\s+\S)/u, '')
    .replace(/^(?:今天|明天|后天|本月)\s*\d{1,2}\s*[号日]/u, '')
    .replace(/(?:顺便|同时|再帮我|和查|\band check\b)/gu, ' ')
    .replace(branchQuestionPattern, ' ')
    .replace(/(?<![a-z\d])(?:尺码|规格|尺寸|size)?\s*\d{2}(?:\.\d)?\s*(?:码|号|(?=$|\s))/gi, ' ')
    .replace(/码(?=[的还和有余吗？呢尺规贵价库\s]|$)|号(?=\s*$)/g, ' ')
    .replace(/请问|我想知道|能否|麻烦|帮我|告诉我|一下|查询|查看|看看|还有没有|有没有|现在|刚才|这[款件个双种套]|那[款件个双种套]|商品|产品/gu, '')
    .replace(/库存|余量|有货|还剩|几双|尺码|规格|价格|多少钱|售价|价钱|是多少|多少|怎样|如何|本店|门店|请|问|查|看|我|它|的|还|有|吗|呢|呀|啊|吧|了|在/gu, '')
    .replace(/\b(?:could|can|you|please|check|tell|me|show|what|how|much|is|are|there|do|have|the|this|that|one|these|those|it|its|still|of|for|in|at|price|cost|stock|available|availability|size)\b/gi, '')
    .replace(/[\s\p{P}]+/gu, '');
  if (!rest) return false;
  if (/^(?:puma|wyze|跑鞋|摄像机?|相机|camera|shoes?)$/i.test(rest)) return false;
  if (!hits.length) return true;
  const attributes = new Set();
  for (const item of hits) {
    for (const key of [item.family, item.color, item.category, ...(Object.hasOwn(kinds, item.category) ? kinds[item.category] : [])]) {
      if (key && lower(key).length >= 2) attributes.add(lower(key).replace(/\s/g, ''));
    }
  }
  // Only use known attributes. For example, a new model ending in 夹克
  // does not identify an arbitrary jacket from the same department.
  for (const key of [...attributes].sort((a,b) => b.length - a.length)) rest = rest.replaceAll(key, '');
  return !!rest && !/^(?:工装|机车|飞行|绗缝|棉服|棉衣|冬装|运动|训练)$/.test(rest);
}

// A product code can resemble a flight number. Exclude a separate
// shopping clause only when it names a known catalog item. Preserve
// the original travel clause verbatim, including hyphenated flights.
export function travelClause(query, hits) {
  const { route, lookup } = shoppingClauses(query);
  if (route === query) return query;
  const codes = identifiers(lookup);
  return hits.some(item => directItem(lookup, item, codes)) ? route : query;
}

export function shoppingDirections(q, hits) {
  const names = [...new Set(hits.map(productTitle))].filter(s => s.length >= 2 && q.includes(s));
  // A color suffix such as -B12 never denotes a gate. Preserve standalone
  // codes in the separate navigation clause.
  let words = shoppingClauses(q).route.replace(/\b[a-z]{2,}[\w-]*[-_][a-z]\d+\b/gi, ' ');
  for (const name of names.sort((a, b) => b.length - a.length)) words = words.replaceAll(name, ' ');
  const codes = identifiers(words);
  for (const { sku } of hits) {
    if (!hasCode(codes, sku)) continue;
    if (/^[a-z][- ]?\d+$/i.test(sku) && /登机|去|带路|导航|怎么走|\bgate\b/i.test(words)) continue;
    words = words.replaceAll(lower(sku), ' ');
  }
  if (!/去|带路|在哪|怎么走|路线|导航|到达|多远|距离|登机|问路|旁边|附近|directions|where|how far|\bgate\b/i.test(words))
    return words.replace(/咖啡|星巴克|coffee|starbucks|スターバックス|休息室|lounge|vip|医疗|急救|medical|puma/g, ' ');
  return words;
}

export function itemClarification(language) {
  return language === 'en-US'
    ? 'Which item do you mean? Please give the complete product name or item code.'
    : '请核对商品全名或输入商品编号，我再帮您查价格和库存。';
}

// Read only the current tenant catalog. Never quote a rendering scale, an
// unsold reference row or the first stock variant as a physical measurement.
export function measurementAnswer(inventory, text, previous = [], previousSize, productSku, language) {
  const q = shoppingClauses(lower(text)).lookup;
  const en = language === 'en-US';
  const query = q.replace(measureTerms, ' ');
  if (/^(?:请问)?(?:我的|本人|孩子的|他的|她的)(?:平铺)?(?:胸围|衣长|袖长|胸宽|肩宽)/.test(q))
    return { reply: en ? 'Only product measurements are available.' : '只能查询商品尺寸。请提供商品编号和尺码。' };
  const candidates = productSku ? inventory.filter(i => i.sku === productSku) : inventory;
  const hits = productMatches(candidates, query);
  const codes = identifiers(query);
  const named = hits.filter(i => directItem(query, i, codes));
  const fallback = candidates.filter(i => productSku || previous?.includes(i.sku));
  const referring = /这[款件个双种套]|那[款件个双种套]/.test(q);
  const items = named.length ? named : !hits.length ? fallback :
    referring ? fallback.filter(item => hits.includes(item)) : [];
  if (items.length !== 1 || unresolvedItem(q, items))
    return { needsItem: true, reply: en ? 'Please give one complete product name or item code and size.'
      : '请提供一款商品全名或完整编号和尺码，以便核对尺寸。' };
  const item = items[0];
  const detail = query.replaceAll(lower(item.sku), ' ').replaceAll(lower(item.name), ' ');
  const uncertainty = uncertainApparelQuery(text, [item], language);
  if (uncertainty) return { reply: uncertainty };
  if (severalSizes(detail)) return { reply: askOneSize(language) };
  const sizes = Object.keys(item.stockBySize);
  const size = visitorSize(detail, true, true) || sizes.find(s => hasTitle(detail, s)) ||
    (!incompleteSizeLabel(detail) && !named.length && previous?.includes(item.sku) ? previousSize : null) ||
    (!incompleteSizeLabel(detail) && sizes.length === 1 ? sizes[0] : null);
  const lead = item.name + ' · ';
  if (!size) return { item, reply: lead + (en ? 'Which size?' : '请指定尺码。') + ' ' + sizes.slice(0, 12).join(' / ') };
  if (!Object.hasOwn(item.stockBySize, size))
    return { item, size, reply: lead + size + (en ? ' · Unknown size.' : ' · 暂无该规格记录。') };
  const row = Object.hasOwn(item.dimensions || {}, size) ? item.dimensions[size] : undefined;
  const values = [];
  const add = (field, zh, english) => {
    const value = row?.[field];
    if (Number.isFinite(value) && value > 0) values.push((en ? english : zh) + ' ' + value + (en ? ' mm' : ' 毫米'));
  };
  const garment = /胸|衣长|肩宽|袖|成衣|chest|shoulder|body length|sleeve|garment/i.test(q);
  const frame = /镜框|frame width/i.test(q);
  const sole = /鞋底|outsole length/i.test(q);
  if (item.category === 'Apparel' && !frame && !sole) {
    add('widthMm', '平铺胸宽', 'Chest width, laid flat');
    add('lengthMm', '衣长', 'Body length');
    add('centerBackSleeveMm', '后领中心至袖口', 'Sleeve from center back');
    if (values.length && /胸围|肩宽|chest circumference|shoulder width/i.test(q))
      values.push(en ? 'Chest circumference and shoulder width unavailable' : '未提供胸围或肩宽');
    if (values.length && !row.centerBackSleeveMm && /袖|sleeve/i.test(q))
      values.push(en ? 'Sleeve length unavailable' : '未提供袖长');
  } else if (item.category === 'Eyewear' && !garment && !sole) add('widthMm', '镜框总宽', 'Frame width');
  else if (['Running', 'Racing'].includes(item.category) && !garment && !frame)
    add('lengthMm', '鞋底全长', 'Outsole length');
  const ref = item.dimensionReference;
  const source = ref && Object.hasOwn(charts, ref.id) && charts[ref.id].sha256 === ref.sha256 &&
    item.sku.split(/[-_]/, 1)[0] === ref.id ? 'SanMar · ' + ref.id
    : item.source?.includes('样例') ? (en ? 'Sample measurements' : '样例尺码表')
    : en ? 'Store measurements' : '门店提供的尺寸';
  const lines = [lead + size, ...(values.length ? [...values, source] :
    [en ? 'No measurements available for this size.' : '门店未提供该尺码的商品尺寸。'])];
  if (/库存|余量|有货|还剩|几双|\bstock\b/i.test(q)) {
    const count = item.stockBySize[size];
    lines.push(count === 0 ? (en ? 'Out of stock' : '暂时无货') : (en ? 'Available ' : '余 ') + count);
  }
  if (/价格|多少钱|售价|价钱|\bprice\b/i.test(q)) lines.push('¥' + item.price);
  return { item, size, reply: lines.join(' · ') };
}

export function branchAnswer(inventory, branches, text, previous, previousSize) {
  const hits = productMatches(inventory, text);
  if (unresolvedItem(text, hits)) return itemClarification();
  const selection = hits.length ? hits : inventory.filter((i) => previous?.includes(i.sku));
  if (selection.length !== 1) return '请指定要查分店库存的一款商品，可输入商品编号和规格。';
  const item = selection[0],
    sizes = Object.keys(item.stockBySize);
  const detail = withoutRouteCodes(
    lower(text).replaceAll(lower(item.sku), ' ').replaceAll(lower(item.name), ' ')
  );
  const uncertainty = uncertainApparelQuery(text, [item]);
  if (uncertainty) return uncertainty;
  if (severalSizes(detail)) return askOneSize();
  const size =
    askedSize(detail) ||
    sizes
      .slice()
      .sort((a, b) => b.length - a.length)
      .find((s) => s.length >= 2 && hasTitle(detail, s)) ||
    (!incompleteSizeLabel(detail) && previous?.includes(item.sku) ? previousSize : null) ||
    (!incompleteSizeLabel(detail) && sizes.length === 1 ? sizes[0] : null);
  if (!size || !Object.hasOwn(item.stockBySize, size))
    return item.name + ' 可查规格为 ' + sizes.slice(0, 12).join('、') + '，请说明商品编号和规格。';
  const result = branches.lookup(item.sku, size);
  if (!result.length) return '本店没有已发布的分店数据。可联系工作人员核对。';
  const title = item.name + ' · ' + size + ' · 以下仅供到店查询，不锁定库存。';
  const relevant = result.filter((r) => text.includes(r.name));
  const ranked = relevant.length ? relevant : result.sort((a, b) => (b.qty ?? -1) - (a.qty ?? -1));
  const rows = ranked.slice(0, 4).map((r) => {
    const info = {
      unknown: '未上报此规格',
      changed: '商品已变更，待复核',
      stale: '已过期，需重新查货',
      empty: '缺货',
      available: '余 ' + r.qty + ' 件',
    };
    return (
      r.name +
      ' · ' +
      info[r.status] +
      (r.aisle ? ' · ' + r.aisle : '') +
      ' · ' +
      r.location +
      ' · ' +
      r.source +
      ' · ' +
      r.observed
    );
  });
  return [title, ...rows, ...(ranked.length > 4 ? ['仅展示前四家，可指定分店名称。'] : [])].join('\n');
}
