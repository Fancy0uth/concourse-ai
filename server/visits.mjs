import { directionRequest, customGateHint, incompleteWaypoint, t2GateHint, t2Places } from './destinations.mjs';
import { asksForRunningGear, runningChoices, productMatches, coatQuery, visitorSize,
  measurementQuestion, measurementAnswer, severalSizes, askOneSize, incompleteSizeLabel, uncertainApparelQuery,
  travelClause, purchaseRefused,
  branchQuestion, branchAnswer, unresolvedItem, itemClarification, shoppingDirections } from './products.mjs';
import { airport, airportOpen, airportQuery, airportIntent } from './airport.mjs';
import { GUIDE_SKU } from './demo-operations.mjs';
import { guidance } from './workspace/guidance.mjs';
import { answerFromHit } from './knowledge.mjs';
import { supportIntent } from './legacy-support.mjs';
import { offerSummary } from './commerce.mjs';
import { revokeMedia } from './media.mjs';
import { graph, nearbyDistance, relevantLocation, updateRoute, validPreferences } from './wayfinding.mjs';
import { randomBytes, createHash, randomUUID } from 'node:crypto';

const token = () => randomBytes(32).toString('base64url');
const digest = key => createHash('sha256').update(key).digest('hex');
const IDLE = 45_000;
const MAX_CODE_AGE = 30 * 60_000;
const MOBILE_AGE = 24 * 60 * 60_000;

const stockQuestion = /库存|余量|有货|还剩|几双|尺码|\d{2}\s*码|in stock|stock|size\s*\d|在庫/i;
const priceQuestion = /价格|多少钱|售价|价钱|price|how much/i;
const membershipQuestion = /会员(?:.*(?:优惠|折扣)|权益|券)|入会|首单|优惠券|满减|member.*(?:coupon|discount)|welcome30/i;
function policyTopic(text) {
  const q = text.normalize('NFKC').replace(/\s+/g, '');
  if (!/怎么|如何|能否|可否|可以吗|方式|流程|规则|政策|教程|支持|什么|多久|失败|为什么|期限|条件|几天/.test(q)) return;
  if (/退货|退款|退换|换货/.test(q)) return /退货|退款|退换|换货/;
  if (/付款|支付/.test(q)) return /付款|支付/;
  if (/订单|下单/.test(q)) return /订单|下单/;
}

// Negative requests and transaction commands must never fall through
// to the product-name matcher. Questions about policy remain searchable.
function salesNotice(text, language) {
  const q = text.normalize('NFKC').replace(/\s+/g, '');
  const en = language === 'en-US';
  if (purchaseRefused(text))
    return en ? 'Your selection is unchanged. No purchase was submitted.' : '已保留原来的选择，没有提交购买请求。';
  if (/^(?:请|麻烦|我要|帮我|请帮我|确认|现在)*(?:支付|付款|退掉|退货|换货|退换|退款|取消.{0,18}订单)/.test(q) &&
      !policyTopic(q))
    return en ? 'No order or payment changed. Check the order on your phone or contact staff.'
      : '这里没有提交订单或付款变更，请在手机上核对订单或联系工作人员。';
}

// A sample boarding-pass SKU carries no current flight assignment. Public
// historical queries have their own scoped path before the local resolver.
export function flightInquiry(text) {
  const q = text.normalize('NFKC');
  if (/\bua[\s-]*858\b/i.test(q)) return true;
  const gate = /登机[口门]|\bgate\b/i.test(q);
  const flight = /航班|\bflight(?:s|\s*\d+)\b/i.test(q);
  const number = /(?<![a-z0-9])(?:[a-z]{2,3}|[0-9][a-z])[\s-]*\d{1,4}[a-z]?(?![a-z0-9])/i.test(q);
  if (gate && (number || /香港|赤鱲角|hong kong|\bhkg\b|我的登机[口门]|my gate/i.test(q))) return true;
  return flight && (gate || number || /实时|今天|明天|起飞|离港|何时|几点|航站楼|today|tomorrow|departure|status/i.test(q));
}

export function liveTask(text) {
  const known = /咖啡|星巴克|休息室|医疗|急救|登机[口门]|coffee|starbucks|lounge|gate|medical|puma|ua858/i.test(text)
    || t2GateHint(text.normalize('NFKC').toLowerCase()) === 'exact';
  const direction = directionRequest(text);
  return measurementQuestion(text) || flightInquiry(text) || direction.stepFree || (known && direction.declined) || (known && /在哪|哪儿|我想去|去|路线|导航|怎么走|多远|多少米|几米|远吗|附近|旁边|周边|周围|directions|where|how far|nearby|how do i get|轮椅|电梯|无障碍/i.test(text)) ||
    (stockQuestion.test(text) && /跑鞋|puma|wyze|相机|摄像|shoe|\d{2}\s*码/i.test(text)) ||
    (priceQuestion.test(text) && /跑鞋|puma|wyze|摄像|shoe/i.test(text));
}

const confirmedGate = (text) => /^(?:是的?|对的?|没错|确认|好的?|yes|correct)[。.!！]?$/i.test(text.normalize("NFKC").trim());

// A bare letter can complete only the preceding missing-letter question.
// Never turn a homophone, a longer code or a negative reply into consent.
const gateLetter = (text) => /^(?:(?:是\s*)?字母\s*(?:是\s*)?|是\s*|(?:the\s+)?letter\s+(?:is\s+)?|it(?:'s| is)\s+)?([a-z])[。.！!]?$/i
  .exec(text.normalize('NFKC').trim())?.[1].toUpperCase();

// An unclear spelling answer consumes the pending confirmation as well.
// No phonetic guess, acceptance of a negative or second catalog query.
function gateReply(text) {
  const q = text.normalize('NFKC').trim();
  const letter = gateLetter(q);
  if (letter || confirmedGate(q)) return { confirmed: !letter || letter === 'B', letter };
  if (/^(?:(?:不(?:是|对|要|去)?|否|取消|别去)(?:\s*字母\s*(?:[a-z]|[\u4e00-\u9fff]{1,3})?)?|no(?:,? (?:not )?(?:letter )?[a-z])?)[。.!！]?$/i.test(q))
    return { declined: true };
  if (/^(?:(?:是\s*)?字母\s*(?:[\u4e00-\u9fff]{1,3}|[a-z]\s*(?:还是|或|或者|和)\s*[a-z])|(?:the\s+)?letter\s+[a-z ]{1,8}|[a-z]{1,2})[。.!！?？]?$/i.test(q))
    return { unclear: true };
}

function clarifyGate(language) {
  return language === 'en-US'
    ? 'I missed the letter. Say the letter, pause, then say the full number. You can also type the gate.'
    : '没听清字母。已保留当前路线。请先说字母，停一下，再说完整号码，也可以输入完整门号。';
}

// A model mentioned in a troubleshooting question is a document scope,
// not a shopping action. Never use the first item in a category as a model.
function manualRequest(text, matches) {
  const intent = supportIntent(text);
  if (!intent.needsGuide || intent.inquiry || stockQuestion.test(text) || priceQuestion.test(text)) return;
  if (intent.conflict) return {};
  if (!matches.length && !intent.sku) return;
  const q = text.normalize('NFKC').toLowerCase();
  const tokens = new Set(q.match(/[a-z0-9]+(?:[-_./][a-z0-9]+)*/g));
  const exact = matches.filter(item => item.sku && tokens.has(item.sku.toLowerCase()));
  if (!exact.length && intent.sku && q.includes(intent.sku.toLowerCase())) return {};
  if (exact.length > 1 || (exact.length && intent.sku && intent.sku !== exact[0].sku)) return {};
  if (intent.sku && new Set(q.match(/\bv\d+\b/g)).size > 1) return {};
  return { sku: exact[0]?.sku || matches.find(item => item.sku === intent.sku)?.sku };
}

export function resolveTasks(state, session, text, productSku, catalog = true) {
  const q = text.normalize('NFKC').toLowerCase().trim();
  const notice = catalog && salesNotice(text, session.language);
  if (notice) {
    delete session.confirmTarget;
    return { reply: notice, venue: null, inventory: false };
  }
  if (catalog && policyTopic(text)) {
    delete session.confirmTarget;
    return { venue: null, inventory: false };
  }
  // Do not parse the SKU in a separate inventory question as a flight.
  // An explicit flight topic, UA858, or a flight code near the gate keeps
  // the public airport check even when another clause names a product.
  const retail = catalog && (stockQuestion.test(q) || priceQuestion.test(q) || measurementQuestion(q));
  const flightText = retail && !/航班|\bflight|\bua[\s-]*858\b/i.test(q) && flightInquiry(q)
    ? travelClause(q, productMatches(state.inventory, q)) : q;
  if (!state.network?.custom && flightInquiry(flightText)) {
    delete session.confirmTarget;
    return {
      reply: session.language === 'en-US'
        ? 'This T2 map is a demo. Check the airline or airport display for current flight and gate information.'
        : 'T2 为示例路网。当前航班、登机口和变更请核对机场显示屏或航司通知。',
      venue: null, inventory: false,
    };
  }
  const follow = !state.network?.custom && session.confirmTarget === 'b12' ? gateReply(q) : undefined;
  delete session.confirmTarget;
  if (follow?.unclear || follow?.declined) {
    const en = session.language === 'en-US';
    const reply = follow.declined
      ? (en ? 'Your current route is unchanged.' : '已保留当前任务，没有开启新路线。')
      : clarifyGate(session.language);
    return { reply, venue: null, inventory: false };
  }
  const { confirmed, letter } = follow || {};
  if (follow) catalog = false; // “字母 M” is not a request for size M.
  const matched=!catalog ? [] : productSku ? state.inventory.filter(i=>i.sku===productSku) : productMatches(state.inventory,text);
  const size = catalog ? visitorSize(text, matched.length > 0, !!session.activeProducts?.length) : undefined;
  const measuring = catalog && measurementQuestion(q);
  const lookup = catalog && retail;
  // "This jacket" is singular. A category with several matches cannot
  // identify a design, even if the previous turn mentioned a different SKU.
  // Keep the previous selection until the visitor specifies the item.
  const refersToOne = lookup && !productSku && !measuring &&
    /[这那](?:一)?[款件个双种套副条]|\b(?:this|that)\b/i.test(q);
  const ambiguous = refersToOne && (matched.length || session.activeProducts?.length || 0) !== 1;
  const clarifyItem = catalog && (ambiguous || (productSku && !matched.length) || unresolvedItem(text, matched) || (!productSku &&
    lookup && !matched.length && !size && !session.activeProducts?.length &&
    !/puma|wyze|跑鞋|shoe|摄像|相机|camera|外套|夹克/i.test(q)));
  const missingCoat = !clarifyItem && catalog && !productSku && coatQuery(q) && !matched.length;
  const previous=!clarifyItem && !missingCoat && catalog && !productSku && !matched.length && (size || lookup) ?
    state.inventory.filter(i=>session.activeProducts?.some(p=>p.sku===i.sku)):[];
  const selection=matched.length?matched:previous;
  const product = !catalog || missingCoat || clarifyItem ? null : productSku || (selection.length?selection[0].sku:null) || (state.emptyStore ? null : /wyze|摄像|相机|camera/.test(q) ? 'WYZE'
    : (size || /跑鞋|shoe/.test(q) || (lookup && /puma/.test(q))) ? 'PUMA' : null);
  // 咖啡壶 is not a request for the coffee shop. Keep the independent
  // navigation clause in requests like “去 B12，顺便查咖啡壶的库存”.
  const places = lookup ? shoppingDirections(q, matched) : q;
  const hint = state.network?.custom ? customGateHint(places) : t2GateHint(places);
  const gate = /登机口|登机门|\bgate(?:\b|\d)/.test(places);
  const cafe = /咖啡|星巴克|coffee|starbucks|スターバックス/.test(places);
  const lounge = /休息室|lounge|vip/.test(places);
  const medical = /医疗|急救|medical/.test(places);
  const puma = /puma/.test(places) && /去|带路|在哪|怎么走|旗舰|directions|where/.test(places);
  // Do not interpret an inventory query as a second destination.
  const { choice, nearby } = state.network?.custom ? {} :
    t2Places(places, hint, puma && !size && !lookup);
  const target = cafe ? 'starbucks'
    : confirmed || hint === 'exact' ? 'b12'
    : lounge ? 'lounge' : medical ? 'medical'
    : !gate && puma ? 'puma' : null;
  const specific=relevantLocation(state.network, lookup ? places : text);
  let routeTarget = state.network?.custom ? specific.target : (nearby?.from ?? target);
  const { declined, stepFree } = directionRequest(places);
  const hold = declined || choice || (nearby && !nearby.navigate) || hint === 'conflict' || hint === 'damaged' || hint === 'unlabelled' || !!specific.ambiguous;
  if (hold) routeTarget = null;
  if (!hold && (stepFree || /无障碍|轮椅|wheelchair|accessible|电梯|elevator|lift\b|最快路线/.test(places))) {
    const mode = stepFree ? 'accessible' : /最快路线/.test(q) ? 'fast' : /无障碍|轮椅|wheelchair|accessible/.test(q) ? 'accessible' : 'lift';
    session.preferences = { mode, closed: session.preferences?.closed || [] };
    if (!gate && !specific.ambiguous) routeTarget = routeTarget || session.activeRouteId;
  }
  const venue = updateRoute(state, session, routeTarget);
  if (venue) delete session.routeChange;
  const answers = [];
  if (declined) {
    answers.push(session.language === 'en-US' ? 'No new route was started.' : '已保留当前任务，没有开启新路线。');
  } else if (letter && letter !== 'B') {
    answers.push(session.language === 'en-US'
      ? 'Gate ' + letter + '12 is outside this demo map. Please check the airport display.'
      : '示例路网未收录 ' + letter + '12 登机口。已保留当前任务，请核对机场显示屏。');
  } else if (choice) {
    answers.push(session.language === 'en-US' ? 'Which destination? Please say one place or gate code.' :
      '请确认目的地。听到了多个地点，请只说一个地点或完整门号。');
  } else if(specific.ambiguous) {
    answers.push('请选择目的地。'+state.venues.filter(v=>specific.ambiguous.includes(v.id)).map(v=>v.name+' · '+v.zone).join('，'));
  } else if (venue?.unavailable) {
    answers.push('目前没有符合条件的可通行路线，请向现场服务台确认。');
  } else if (venue) {
    const distance = venue.distanceMeters + ' m';
    answers.push({
      'en-US': venue.enName + ' · ' + distance + ', about ' + venue.walkMinutes + ' min from the kiosk.',
      'es-ES': venue.enName + ' · ' + distance + ', a ' + venue.walkMinutes + ' min del quiosco.',
      'ja-JP': venue.enName + ' · ' + distance + '、端末から徒歩約 ' + venue.walkMinutes + ' 分。',
    }[session.language] || venue.name + ' · ' + venue.zone + '，从大屏出发 ' + venue.distanceMeters + ' 米，约 ' + venue.walkMinutes + ' 分钟。');
    if (state.network?.custom) {
      if(venue.steps.some(s=>s.kind==='lift'))answers.push('请按路线乘电梯。');
      if(venue.steps.some(s=>s.kind==='stairs'))answers.push('路线包含楼梯，可切换无障碍。');
      for(const info of specific.items || []){
        const time=info.time ? new Date(info.time).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+' 北京时间':'';
        answers.push([info.name,time,info.status,info.kind==='queue'?'预计等候 '+info.minutes+' 分钟':''].filter(Boolean).join(' · '));
      }
    } else {
    if (venue.steps.some(s => s.kind === 'lift')) answers.push(session.language === 'en-US' ? 'Use the elevator.' : '请乘无障碍电梯上楼。');
    if (venue.steps.some(s => s.kind === 'stairs')) answers.push(session.language === 'en-US' ? 'Use the stairs.' : '途经南侧楼梯，可切换无障碍路线。');
    }
  } else if (hint === 'damaged') {
    answers.push(session.language === 'en-US' ? 'Please check the full gate code. The route has not changed.' :
      '门号中有不明确的字，请核对完整门号。路线未变。');
  } else if (hint === 'conflict') {
    answers.push(session.language === 'en-US' ? 'I heard different gate numbers. Please repeat one full gate code.' :
      '听到多个门号，请只说一个登机口的完整字母和号码。');
  } else if(state.network?.custom) {
    if(/航班|登机口|导航|怎么走|去哪|路线|排队|日程|展位|gate\b|directions/.test(q)){
      const labels=state.venues.filter(v=>v.type!=='origin').slice(0,6).map(v=>v.name);
      answers.push(labels.length?'未匹配到当前场馆的目的地或有效动态，请确认名称。可查询 '+labels.join('、'):'场馆暂未发布路网，请联系现场服务人员。');
    }
  } else if (nearby) {
    answers.push(nearbyDistance(state, session, nearby, stepFree));
  } else if (hint === 'unlabelled') {
    answers.push(session.language === 'en-US' ? 'I heard two numbers. Please repeat one destination or product name.' :
      '听到多个数字，请再说一遍要查询的地点或商品全名。');
  } else if (hint === 'confirm') {
    session.confirmTarget = 'b12';
    answers.push(session.language === 'en-US' ? 'Do you mean Gate B12? Say the letter, pause, then say the full number. You can also type the letter.' :
      '请确认，您说的是 B12 登机口吗？请先说字母，停一下，再说完整号码。也可以输入字母。');
  } else if (gate || (hint === 'other' && /导航|怎么走/.test(q))) {
    answers.push(session.language === 'en-US' ? 'Which destination? Say the gate letter, pause briefly, then say the full number. You can also type the code.' :
      '请确认目的地。先说登机口的字母，停一下，再说完整号码。也可以直接输入门号。');
  } else if (incompleteWaypoint(q)) {
    answers.push(session.language === 'en-US' ? 'Please repeat or type the full destination. For a gate, include its letter and number.' :
      '没听清具体地点，请重说或输入目的地全名。如果是登机口，请带上字母和号码。');
  } else if (/导航|怎么走/.test(q)) {
    answers.push(session.language === 'en-US' ? 'Which destination? I can guide you to Gate B12, Starbucks, PUMA, the lounge or the medical station.' :
      '请确认目的地，目前可查询 B12 登机口、星巴克、PUMA 店、休息室和医疗站。');
  }
  if (venue && nearby) answers.push(nearbyDistance(state, session, nearby, stepFree));
  const uncertainty = catalog && uncertainApparelQuery(text, [...matched, ...(session.activeProducts || [])], session.language);
  if (uncertainty) return { reply: [...answers, uncertainty].join('\n'), venue, inventory: false };
  if (measuring) {
    const result = measurementAnswer(state.inventory, text, session.activeProducts?.map(p => p.sku),
      session.selectedSize, productSku, session.language);
    if (result.item) {
      session.activeProducts = [result.item];
      session.selectedSize = result.size || null;
    }
    return { reply: [...answers, result.reply].join('\n'), venue, inventory: !!result.item,
      ...(result.needsItem && { needsItem: true }) };
  }
  if (catalog && (lookup || matched.length || (size && session.activeProducts?.length)) && severalSizes(q))
    return { reply: [...answers, askOneSize(session.language)].join('\n'), venue, inventory: false };
  if (catalog && (lookup || matched.length) && !clarifyItem && selection.length === 1 && !size &&
      incompleteSizeLabel(q)) {
    const item = selection[0];
    session.activeProducts = [item];
    session.selectedSize = null;
    return { reply: [...answers, item.name + ' · ' + askOneSize(session.language) +
      ' ' + Object.keys(item.stockBySize).slice(0, 12).join(' / ')].join('\n'), venue, inventory: true };
  }
  if (clarifyItem) answers.push(itemClarification(session.language));
  if (missingCoat) {
    session.activeProducts = [];
    session.selectedSize = null;
    answers.push('本店没有匹配的外套款色记录，请核对款式或咨询门店。');
  }
  if (product) {
    const items=selection.length ? selection.slice(0,4) : state.inventory.filter(i => i.sku.startsWith(product+'-')).slice(0,4);
    session.activeProducts = items;
    session.selectedSize = size || (previous.length ? session.selectedSize : null) || (!state.emptyStore && product.startsWith('PUMA')?'42':null);
    if (!items.length) answers.push('未查到该商品，请确认型号。');
    for (const item of items) {
      const sizes = Object.keys(item.stockBySize);
      // Multi-size clothing has no implied first variant. Quote only a
      // catalog price, with no stock claim until a size has been supplied.
      if (!session.selectedSize && sizes.length > 1 && item.category === 'Apparel') {
        const ask = session.language === 'en-US' ? 'Choose a size to check stock' : '请指定尺码查询库存';
        answers.push(item.name + ' · ¥' + item.price + ' · ' + item.aisle + ' · ' + ask + ' (' + sizes.slice(0, 12).join(' / ') + ')');
        continue;
      }
      const option = session.selectedSize || sizes[0];
      const count = item.stockBySize[option];
      const labels = {
        'en-US': ['Unknown size', 'Out of stock', 'Available'],
        'es-ES': ['Talla desconocida', 'Agotado', 'Disponible'],
        'ja-JP': ['サイズ不明', '在庫なし', '在庫'],
      }[session.language];
      if (labels) {
        const status = count == null ? labels[0] : count === 0 ? labels[1] : labels[2] + ' ' + count;
        answers.push(item.name + ' · ¥' + item.price + ' · ' + option + ' · ' + status + ' · ' + item.aisle);
        continue;
      }
      const status = count == null ? '暂无该规格记录' : count === 0 ? '暂时无货' : '余 ' + count;
      answers.push(item.name + ' ' + option + (session.selectedSize ? ' 码' : '') + '：' + status + '，' + item.aisle + '，¥' + item.price + '。');
    }
  }
  return { reply: answers.join('\n'), venue, inventory: !!product, ...(clarifyItem && { needsItem: true }) };
}

function message(role, text) {
  return { id: randomUUID(), role, text, timestamp: new Date().toTimeString().slice(0, 8) };
}

function gearPrompt(inventory) {
  const { message: text, groups } = runningChoices(inventory);
  const reply = message('assistant', text);
  if (groups.length) {
    reply.prompt = 'running';
    reply.options = groups.map(label => ({ label: '查看' + label, question: '查询' + label + '库存' }));
  }
  return reply;
}

// A new schedule or queue estimate alone must not announce a detour.
function itinerary(nav) {
  if (!nav) return '';
  return JSON.stringify([!!nav.unavailable, nav.distanceMeters, nav.walkMinutes, nav.steps]);
}

export function installVisits(app, { state, persist, sanitize, knowledge, guard, onChange, branches, now = Date.now }) {
  const visits = state.visits ??= {};
  const metrics = state.analytics;
  metrics.claimedVisits ??= 0;
  metrics.issuedVisits ??= 0;
  metrics.continuedVisits ??= 0;
  const streams = new Map();
  // Only ciphertext lives here. The browser-generated key stays in the QR fragment.
  const moments = new Map();
  function discardMoment(key) {
    moments.get(key)?.bytes.fill(0);
    moments.delete(key);
  }
  const expired = v => v.expiresAt <= now();
  const screens = () => Object.values(visits).filter(v => v.kind === 'screen' && !expired(v));
  function broadcast(key, session) {
    for (const res of streams.get(key) || []) {
      res.write('data: ' + JSON.stringify({ session }) + '\n\n');
      if (!session) res.end();
    }
    if (!session) streams.delete(key);
  }
  function remove(key) {
    discardMoment(key);
    revokeMedia(key);
    delete visits[key];
    broadcast(key, null);
  }
  function sweep() {
    let dirty = false;
    for (const [key, photo] of moments) {
      if (!visits[key] || photo.until <= now()) discardMoment(key);
    }
    for (const [key, v] of Object.entries(visits)) {
      if (expired(v)) { remove(key); dirty = true; }
    }
    if (dirty) {
      try { persist(); } catch (err) { console.error('Visit cleanup persistence failed', err.message); }
      onChange();
    }
  }
  const timer = setInterval(sweep, 1000);
  timer.unref();
  const sameRelease = (req, v) => !req.lx || (v?.channel === req.lx.channel && v.generation === req.lx.generation);
  function owned(req) {
    const secret = req.get('Authorization')?.match(/^Bearer ([\w-]{43})$/)?.[1];
    const v = secret && visits[digest(secret)];
    return v && !expired(v) && sameRelease(req,v) ? v : null;
  }

  function create(kind, req) {
    const secret = token();
    const visit = {
      ...(req.lx && { channel:req.lx.channel, generation:req.lx.generation }),
      kind, expiresAt: now() + (kind === 'screen' ? IDLE : MOBILE_AGE),
      session: {
        id: 'VIS-' + randomUUID(), channel: kind === 'screen' ? 'physical-kiosk' : kind === 'product' ? 'qr-connect' : 'mobile-handoff',
        language: 'zh-CN', activeRouteId: null, activeProducts: [], handoffActive: false,
        ...(state.network?.revision && { mapRevision: state.network.revision }),
        messages: [], updatedAt: new Date(now()).toISOString(),
      },
    };
    visits[digest(secret)] = visit;
    return { visit, secret };
  }
  const respond = (res, v, secret, task) =>
    res.json({ secret, session: v.session, venues: state.venues, product: v.product, ...(task && { task }) });
  const gone = res => res.status(410).json({ error: '该入口已失效，请在大屏重新生成二维码。' });
  app.use('/api/visit', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method === 'POST' && !req.is('application/json')) return res.sendStatus(415);
    next();
  });
  app.get('/api/visit/display', (req, res) => {
    if (req.lxDisplay) return res.json(req.lxDisplay);
    const a = state.avatars.find(a => a.id === state.avatarRuntime.activeAvatarId) || state.avatars[0];
    res.json({ venues: state.venues, avatar: a, engine: a.engine, publicQuestions: knowledge.publicQuestions() });
  });
  app.get('/api/visit/network', (req, res) => {
    const network = state.network ? {...state.network,notices:state.network.notices.filter(i=>Date.parse(i.expires)>now())} : graph;
    return res.json({ ...network, ...(airportOpen(req) && { hkTravel: true }) });
  });
  // This is the entire in-memory fallback, independent of the visitor or
  // the knowledge index. No live notices, credentials, stock or user messages.
  app.get('/api/visit/field-guide',(req,res)=>{
    if(req.lx&&req.lx.channel!=='kiosk')return res.sendStatus(403);
    const {name,revision,sample,floors,edges,nodes}=state.network||graph;
    res.json({
      generation:req.lx?.generation||0,
      network:{name,revision,sample:sample??!state.network,floors,edges,nodes},
      destinations:state.venues.filter(v=>v.id!=='kiosk'&&nodes.some(n=>n.id===v.id))
        .map(({id,name})=>({id,name})),
      tips:req.lx?req.lx.config.fieldAnswers||[]:[
        {question:'如何使用离线路线？',answer:'选择一个目的地，按最近一次同步的路线查阅。请以现场标识为准。'},
        {question:'手机接力还能使用吗？',answer:'离线时不能生成新码。恢复连接后重新选择任务。'},
      ],
    });
  });
  app.post('/api/visit/start', (req, res) => {
    const { visit, secret } = create('screen', req);
    respond(res, visit, secret);
  });
  app.post('/api/visit/moment-claim', (req, res) => {
    const code = req.body?.code;
    if (typeof code !== 'string' || code.length !== 43) return gone(res);
    const hash = digest(code);
    const entry = [...moments.entries()].find(([, photo]) => photo.hash === hash);
    if (!entry) return gone(res);
    const [key, photo] = entry;
    if (!sameRelease(req, visits[key])) return gone(res);
    if (photo.until <= now() || !visits[key] || expired(visits[key])) {
      discardMoment(key);
      return gone(res);
    }
    const sealed = Buffer.from(photo.bytes);
    remove(key);
    persist();
    onChange();
    res.type('application/octet-stream').send(sealed);
  });
  app.post('/api/visit/product', (req, res) => {
    const item = req.lx ? req.lxTag : state.qrCodes.find(a => a.id === req.body?.assetId && !a.disabled);
    if (!item) return res.status(404).json({ error: '该商品码不存在或已停用。' });
    const { visit, secret } = create('product', req);
    const { id, sku, title, batch, subtitle } = item;
    const boarding = !req.lx && id === 'qr-boarding-pass' && sku === GUIDE_SKU && batch === 'TERMINAL-T2';
    visit.product = { id, sku, title, batch, subtitle, ...(boarding ? { guide: true } : {}) };
    if (!req.lx || req.lx.config.tools.includes('catalog'))
      visit.session.activeProducts = state.inventory.filter(i => i.sku === sku);
    if (boarding) {
      const route = resolveTasks(state, visit.session, 'B12 怎么走');
      visit.session.messages.push(message('assistant', 'T2 测试路线，登机口以现场公告为准。' + route.reply));
    } else visit.session.messages.push(message('assistant', '已打开 ' + title + '。' +
      (req.lx ? '请先核对型号 ' + sku + '、批次 ' + batch + ' 和包装内配件。' : '') + '可询问使用指引或常见问题。'));
    const counter = req.lxScans || item;
    const key = req.lxScans ? id : 'scans';
    const before = counter[key];
    counter[key] = (before || 0) + 1;
    try { persist(); } catch {
      if (before === undefined) delete counter[key]; else counter[key] = before;
      delete visits[digest(secret)];
      return res.status(503).json({error:'本次访问未能保存，请重新扫码。'});
    }
    onChange();
    respond(res, visit, secret);
  });
  app.post(['/api/visit/claim', '/api/visit/buy'], (req, res) => {
    const purchase = req.path.endsWith('/buy');
    const code = req.body?.code;
    if (typeof code !== 'string' || code.length !== 43) return gone(res);
    const hash = digest(code);
    const match = Object.entries(visits).find(([, v]) => v.kind === 'screen' && (purchase ? v.purchaseHash : v.codeHash) === hash);
    if (!match || !sameRelease(req, match[1]) || expired(match[1]) || (purchase ? match[1].purchaseUntil : match[1].codeUntil) <= now()) return gone(res);
    const [screenKey, screen] = match;
    if (purchase && (!screen.purchaseLocation || screen.purchaseLocation !== state.locationVersion)) return gone(res);
    const { visit, secret } = create('phone', req);
    // Only transfer the selected tasks. The public terminal never holds the phone credential.
    const { activeRouteId, activeProducts, selectedSize, language } = screen.session;
    if (purchase) {
      visit.cart = structuredClone(screen.cart);
      visit.purchaseSource = 'kiosk';
      visit.session.purchase = true;
      visit.session.messages.push(message('assistant', '请在手机复核规格、数量和金额。测试订单不会实际扣款。'));
    } else {
      Object.assign(visit.session, { activeRouteId, activeProducts, selectedSize, language });
      visit.session.preferences = screen.session.preferences;
      if (activeRouteId) updateRoute(state, visit.session, activeRouteId);
      visit.session.messages.push(message('assistant', '已接收大屏任务。可以继续问路、改尺码，或查看附近的咖啡店。'));
      // Rebuild a pending choice from current stock. Never copy the screen transcript.
      if (screen.session.messages.at(-1)?.prompt === 'running' &&
          (!req.lx || req.lx.config.tools.includes('catalog'))) {
        visit.session.messages.push(gearPrompt(state.inventory));
      }
    }
    delete visits[screenKey];
    if (!purchase) { metrics.claimedVisits++; metrics.qrHandoffs++; }
    // Synchronous commit keeps simultaneous redemptions in one order on this single-process demo.
    try { persist(); } catch (err) {
      delete visits[digest(secret)];
      visits[screenKey] = screen;
      if (!purchase) { metrics.claimedVisits--; metrics.qrHandoffs--; }
      throw err;
    }
    remove(screenKey);
    onChange();
    respond(res, visit, secret);
  });
  app.use('/api/visit', (req, res, next) => {
    const secret = req.get('Authorization')?.match(/^Bearer ([\w-]{43})$/)?.[1];
    const key = secret && digest(secret);
    const v = key && visits[key];
    if (req.method === 'POST' && req.path === '/moment-delete' && key) {
      // The phone can finish claiming while the old screen is unmounting.
      if (typeof req.body?.code === 'string' && moments.get(key)?.hash === digest(req.body.code)) discardMoment(key);
      return res.sendStatus(204);
    }
    if (!v || !sameRelease(req, v) || expired(v)) return gone(res);
    res.locals.visit = v;
    res.locals.key = key;
    next();
  });
  app.get('/api/visit/current', (_req, res) => respond(res, res.locals.visit));
  const travelEnabled = (req, v) => airportOpen(req) &&
    ['screen','phone'].includes(v.kind) && !v.product && !v.purchaseSource && !v.session.humanTakeover;
  app.post('/api/visit/airport', async (req, res, next) => {
    const { visit: v, key } = res.locals;
    if (!travelEnabled(req,v)) return res.status(403).json({ error:'此会话未开放香港机场查询。' });
    const query = airportQuery(req.body);
    if (!query) return res.status(400).json({ error: '请选择公开数据类型，航班号如 CX123。' });
    if (v.kind === 'screen') v.expiresAt = now() + IDLE;
    try {
      const result = await airport.lookup(query).catch(() => null);
      if ((req.lx && !(await req.lx.stillAllowed())) || visits[key] !== v || expired(v) || !travelEnabled(req,v))
        return gone(res);
      if (!result) return res.status(503).json({ error:'暂时没有有效的公开记录，请以现场公告为准。' });
      return res.json(result);
    } catch (err) { return next(err); }
  });
  app.post('/api/visit/moment', (req, res) => {
    const { visit, key } = res.locals;
    if (visit.kind !== 'screen' || req.body?.consent !== true) return res.sendStatus(403);
    const { sealed } = req.body;
    if (typeof sealed !== 'string' || sealed.length < 96 || sealed.length > 1400000 ||
        !/^[a-zA-Z0-9+/]+=*$/.test(sealed)) return res.sendStatus(400);
    if (!moments.has(key) && moments.size >= 16) return res.sendStatus(429);
    discardMoment(key);
    const code = token();
    const until = now() + 45000;
    moments.set(key, { bytes: Buffer.from(sealed, 'base64'), hash: digest(code), until });
    visit.expiresAt = until;
    res.json({ code, until });
  });
  app.post('/api/visit/route', (req, res) => {
    const { visit, key } = res.locals;
    const { target, mode, closed } = req.body || {};
    if (!validPreferences({ mode, closed },state.network||graph) || !state.venues.some(v => v.id === target && v.type !== 'origin')) {
      return res.status(400).json({ error: '无效的目的地或通行条件。' });
    }
    visit.session.preferences = { mode, closed: [...new Set(closed)] };
    delete visit.session.confirmTarget;
    updateRoute(state, visit.session, target);
    visit.session.routeChange = 'preference';
    if (visit.kind === 'screen') visit.expiresAt = now() + IDLE;
    visit.session.updatedAt = new Date(now()).toISOString();
    persist();
    broadcast(key, visit.session);
    respond(res, visit);
  });
  app.get('/api/visit/stream', (_req, res) => {
    const { key, visit } = res.locals;
    res.type('text/event-stream');
    res.flushHeaders();
    if (!streams.has(key)) streams.set(key, new Set());
    streams.get(key).add(res);
    res.write('data: ' + JSON.stringify({ session: visit.session }) + '\n\n');
    res.on('close', () => {
      const subscribers = streams.get(key);
      subscribers?.delete(res);
      if (!subscribers?.size) streams.delete(key);
    });
  });
  app.post('/api/visit/end', (_req, res) => {
    remove(res.locals.key);
    persist();
    onChange();
    res.sendStatus(204);
  });
  app.post('/api/visit/touch', (_req, res) => {
    const v = res.locals.visit;
    if (v.kind !== 'screen') return res.sendStatus(403);
    v.expiresAt = now() + IDLE;
    res.sendStatus(204);
  });
  app.post('/api/visit/issue', (_req, res) => {
    const v = res.locals.visit;
    if (v.kind !== 'screen') return res.sendStatus(403);
    const code = token();
    if (!v.codeHash) metrics.issuedVisits++;
    v.codeHash = digest(code);
    v.codeUntil = now() + MAX_CODE_AGE;
    v.expiresAt = now() + IDLE;
    persist();
    onChange();
    res.json({ code });
  });
  const pending = new WeakSet();
  app.post('/api/visit/chat', async (req, res, next) => {
    const { visit: v, key } = res.locals;
    const s = v.session;
    if (typeof req.body?.message !== 'string' || !req.body.message.trim() || req.body.message.length > 2000) return res.sendStatus(400);
    if (['zh-CN', 'en-US', 'ja-JP', 'es-ES'].includes(req.body.language)) s.language = req.body.language;
    const { sanitized, redactions } = sanitize(req.body.message.trim());
    if (v.kind === 'screen') v.expiresAt = now() + IDLE;
    if (pending.has(v)) return res.status(409).json({ error: '上一条问题正在处理，请稍后重试。' });
    pending.add(v);
    const blocked = guard(sanitized);
    // A yes or a letter is bound only to the immediately preceding gate question.
    // Replies handled by the catalog, agent, or safety policy consume it too.
    const waitingForGate = !state.network?.custom && s.confirmTarget === 'b12';
    if (blocked || s.humanTakeover || !gateReply(sanitized)) delete s.confirmTarget;
    const catalog = !req.lx || req.lx.config.tools.includes('catalog');
    const checkout = catalog && (!req.lx || req.lx.config.tools.includes('checkout'));
    const notice = catalog && salesNotice(sanitized, s.language);
    const policy = catalog && policyTopic(sanitized);
    const membership = membershipQuestion.test(sanitized);
    const offer = checkout && membership;
    const measuring = measurementQuestion(sanitized);
    const denied = !catalog && (measuring || coatQuery(sanitized) || branchQuestion(sanitized) ||
      stockQuestion.test(sanitized) || priceQuestion.test(sanitized));
    const productQuery = catalog && v.product && (measuring || stockQuestion.test(sanitized) || priceQuestion.test(sanitized)) &&
      state.inventory.some(i => i.sku === v.product.sku);
    const point=relevantLocation(state.network,sanitized);
    const otherStore=catalog&&!!branches&&branchQuestion(sanitized);
    const venueGuide = !req.lx && v.product?.guide === true;
    const matches = catalog && (!v.product || venueGuide) ? productMatches(state.inventory, sanitized) : [];
    const direct = point.target || point.ambiguous || liveTask(sanitized);
    const manual = !v.product && catalog && !direct && !otherStore && !s.confirmTarget
      ? manualRequest(sanitized, matches) : undefined;
    const taskFirst = !!s.confirmTarget || otherStore || productQuery || ((!v.product || venueGuide) &&
      (direct || (!manual && catalog && (coatQuery(sanitized) || matches.length > 0 ||
        unresolvedItem(sanitized, matches)))));
    const gear = catalog && !notice && !blocked && !membership && !otherStore && !s.humanTakeover &&
      !v.product && !s.confirmTarget && !point.target && !point.ambiguous && !liveTask(sanitized) &&
      asksForRunningGear(state.inventory, sanitized);
    const travel = !blocked && !notice && !policy && !gear && !membership && !denied && !otherStore &&
      travelEnabled(req,v) && airportIntent(sanitized);
    let hits = [],suggestion,travelReply;
    try {
      if (policy && !blocked && !notice && !s.humanTakeover) {
        // A policy question must not select stock, guess a prior item or
        // assert terms from another manual. With no exact scope, search
        // only published, generally applicable documents.
        const exact = matches.filter(item => [item.sku, item.name, item.barcode].some(value =>
          value && sanitized.toLowerCase().includes(String(value).toLowerCase())));
        const sku = v.product && !venueGuide ? v.product.sku : exact.length === 1 ? exact[0].sku : undefined;
        const found = await knowledge.search(sanitized, { sku }, req);
        hits = found.filter(hit => policy.test(hit.quote || hit.content || ''));
        if (req.lx && !(await req.lx.stillAllowed())) return gone(res);
      } else if (travel) {
        travelReply = await airport.answer(travel);
        if (req.lx && !(await req.lx.stillAllowed())) return gone(res);
      } else if (!s.humanTakeover && !blocked && !notice && !gear && !taskFirst && !membership && !denied && (!manual || manual.sku)) {
        const sku = manual?.sku || v.product?.sku || s.activeProducts[0]?.sku;
        hits = await knowledge.search(sanitized, { sku }, req);
        if(!hits.length&&!manual&&!v.product&&!s.confirmTarget&&knowledge.suggest){
          suggestion=await knowledge.suggest(sanitized,req);
          if(req.lx&&!(await req.lx.stillAllowed()))return gone(res);
        }
      }
    } catch (err) { return next(err); }
    finally { pending.delete(v); }
    if (visits[key] !== v || expired(v)) return gone(res);
    if (v.kind === 'phone' && !v.purchaseSource && !v.continued) { v.continued = true; metrics.continuedVisits++; }
    s.updatedAt = new Date(now()).toISOString();
    s.messages.push({ ...message('user', sanitized), originalRedacted: !!redactions.length });
    let task;
    if (gear && !policy) s.messages.push(gearPrompt(state.inventory));
    else if (!s.humanTakeover) {
      let reply;
      let citations = [];
      if (blocked) reply = blocked.reason;
      else if (notice) {
        delete s.confirmTarget;
        reply = notice;
        task = { routed: false, inventory: false, needsItem: false };
      }
      else if (policy) {
        delete s.confirmTarget;
        if (hits.length) { reply = answerFromHit(hits[0]); citations = hits; }
        else reply = s.language === 'en-US' ? 'No matching store policy is available. Please ask a staff member.'
          : '没有找到对应的公开规则，请联系门店确认。';
      }
      else if (denied) reply='此入口未开放商品目录，请联系门店查询。';
      else if (membership && !checkout) reply='此入口未开放入会或结算。';
      else if (travelReply) {
        delete s.confirmTarget;
        reply = travelReply;
      }
      else if (otherStore) {
        const inventory = v.product && !venueGuide ? state.inventory.filter(i => i.sku === v.product.sku) : state.inventory;
        reply = branchAnswer(inventory, branches, sanitized, s.activeProducts.map(i => i.sku), s.selectedSize);
      }
      else if (productQuery) {
        reply = resolveTasks(state, s, sanitized, v.product.sku).reply;
        if (offer) reply += '\n' + offerSummary;
      }
      else if (offer && !taskFirst) reply = offerSummary;
      else if (manual) {
        if (hits.length) {
          reply = answerFromHit(hits[0]);
          citations = hits;
        } else if (!manual.sku) {
          reply = s.language === 'en-US' ? 'Please give one complete model number.' : '请提供一个完整的商品型号，以便查找对应手册。';
        } else {
          reply = s.language === 'en-US' ? 'No matching guide was found for this model.' : '该型号没有匹配的手册内容，请联系门店。';
        }
      }
      else if (v.product && !venueGuide) {
        const hit = hits[0];
        const manual = knowledge.legacyManual(v.product.sku, sanitized);
        if (hit) {
          reply = answerFromHit(hit); citations = [hit];
          if(req.lx) {
            const offered = guidance(hit,v.product.sku);
            if(offered.length) s.guidance=offered;
          }
        }
        else reply = manual ? manual.title + ' · ' + sanitize(manual.content).sanitized.slice(0, 500) : '该型号没有匹配的手册内容，请联系门店。';
      } else {
        const tasks = !s.confirmTarget && hits[0]?.page && !taskFirst
          ? {} : resolveTasks(state, s, sanitized, undefined, catalog);
        if ('inventory' in tasks) task = {
          routed: !!tasks.venue, inventory: tasks.inventory, needsItem: !!tasks.needsItem,
        };
        if (tasks.reply) reply = tasks.reply + (offer ? '\n' + offerSummary : '');
        else if (hits.length) { reply = answerFromHit(hits[0]); citations = hits; }
        else if(suggestion)reply=suggestion.text;
        // Only offer a retry when a short reply did not match another
        // task or a document. The old confirmation stays consumed.
        else if (waitingForGate && /^[\p{L} ]{1,6}[。.!！]?$/u.test(sanitized)) reply = clarifyGate(s.language);
        else if(state.network?.custom)reply='暂未匹配到可用资料。请说明目的地、商品名称或型号。';
        else reply = s.language === 'en-US' ? 'Please ask about Gate B12, the coffee shop or a product size.' :
          '暂未找到匹配资料。可以查询 T2 路线、门店库存或已发布的手册。';
      }
      s.messages.push({ ...message('assistant', reply), ragHits: citations,
        ...(suggestion&&suggestion.text===reply?{suggestion}:{}) });
    }
    metrics.totalInteractions++;
    if (v.kind === 'screen') metrics.physicalKioskInteractions++;
    else if (v.kind === 'product') metrics.qrConnectInteractions++;
    else metrics.digitalInteractions++;
    persist();
    // Let the originating client request speech before observers redraw maps.
    respond(res, v, undefined, task);
    broadcast(key, s);
    onChange();
  });
  return {
    owned,
    hasVisit: (req) => !!owned(req),
    close() { clearInterval(timer); },
    refreshNetwork() {
      for(const [key,v] of Object.entries(visits)){
        if(v.kind==='product'||expired(v))continue;
        const s=v.session;
        if(s.preferences)s.preferences.closed=s.preferences.closed.filter(id=>state.network.edges.some(e=>e.id===id));
        if (s.activeRouteId) {
          const before = itinerary(s.navigation);
          if (!updateRoute(state, s, s.activeRouteId)) {
            s.activeRouteId = null;
            delete s.navigation;
            s.routeChange = 'withdrawn';
          } else if (itinerary(s.navigation) !== before) {
            s.routeChange = 'network';
          }
        }
        s.mapRevision=state.network.revision;
        broadcast(key,s);
      }
    },
    revokeTag(id) {
      let dirty = false;
      for(const [key,v] of Object.entries(visits)){
        if(v.channel==='qr' && v.product?.id===id){remove(key);dirty=true;}
      }
      if(dirty)persist();
    },
    revoke(channel, generation) {
      let dirty = false;
      for (const [key, v] of Object.entries(visits)) {
        if (v.channel===channel && v.generation !== generation) { remove(key); dirty = true; }
      }
      if (dirty) persist();
    },
    active: () => screens().map(v => v.session),
    notify(session) {
      const entry = Object.entries(visits).find(([, v]) => v.kind === 'screen' && v.session === session);
      if (entry) broadcast(entry[0], session);
    },
  };
}
