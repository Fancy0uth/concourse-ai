import { packageActions, preparePilotMetrics } from './demo-operations.mjs';
import { demoCovers } from './demo-covers.mjs';
import { productMatches, askedSize, coatQuery, unresolvedItem, measurementQuestion, severalSizes, askOneSize } from './products.mjs';
import { handoffRequested, inquiryOnly } from './contact-intent.mjs';
import { refreshSample, supportIntent } from './legacy-support.mjs';
import { createDefaultState } from './seed.mjs';
import { installBilling } from './billing.mjs';
import { createKnowledge, answerFromHit } from './knowledge.mjs';
import { createCommerce, canOffer, COUPON, MEMBER_CENTS, offerSummary } from './commerce.mjs';
import { installMedia, mediaCall } from './media.mjs';
import { incompleteWaypoint, t2GateHint } from './destinations.mjs';
import { installVisits, liveTask, resolveTasks, flightInquiry } from './visits.mjs';
import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.LIVEX_DATA_DIR || path.resolve(__dirname, '../data');
const DB_FILE = path.join(DATA_DIR, 'livex-db.json');
const PORT = Number(process.env.PORT || 3001);

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const app = express();
app.use((_req,res,next)=>{
  res.set('Content-Security-Policy',"connect-src 'self'; object-src 'none'; base-uri 'self'");
  next();
});
if (process.env.LIVEX_SHOWROOM === '1') {
  app.use((req, res, next) => {
    const host = '127.0.0.1:' + req.socket.localPort;
    const origin = req.get('Origin');
    if (req.get('Host') !== host || (origin && origin !== 'http://' + host)) return res.sendStatus(403);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'SAMEORIGIN');
    next();
  });
}
app.use('/sdk', cors());
app.use(express.json({ limit: '10mb' }));

// ---------- SSE Realtime Event Subscribers (Session Bridge & HITL Console) ----------

const sessionStreams = new Map(); // sessionId -> Set<res>
const globalStreams = new Set(); // HITL / Analytics live subscribers

function broadcastSession(sessionId, payload) {
  if (sessionId.startsWith('VIS-')) visits.notify(payload.session);
  const subs = sessionStreams.get(sessionId);
  if (subs) {
    const data = `data: ${JSON.stringify(payload)}\n\n`;
    for (const res of subs) {
      res.write(data);
    }
  }
  const globalData = `data: ${JSON.stringify({ type: 'session_update', sessionId, ...payload })}\n\n`;
  for (const res of globalStreams) {
    res.write(globalData);
  }
}

function broadcastGlobal(payload) {
  const data = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of globalStreams) {
    res.write(data);
  }
}

function loadState() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const raw = fs.readFileSync(DB_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      const defaults = createDefaultState();
      const record = value => value && typeof value === 'object' && !Array.isArray(value);
      if (!record(parsed)) throw Error('Expected a state object.');
      // Missing fields are allowed in older exports. Wrong container types are
      // never silently replaced with defaults, as that can orphan real records.
      for (const field of [...Object.keys(defaults), 'visits']) {
        if (!Object.hasOwn(parsed, field)) continue;
        const values = parsed[field];
        if (Array.isArray(defaults[field]) ? !Array.isArray(values) :
          (field === 'visits' || record(defaults[field])) && !record(values)) {
          throw Error('Invalid state field ' + field);
        }
      }
      const merged = { ...defaults, ...parsed };
      for (const field of ['analytics', 'avatarRuntime', 'guardrails', 'llmConfig']) {
        merged[field] = { ...defaults[field], ...parsed[field] };
      }
      // An old total mixes seeds with live activity. Preserve it separately
      // instead of guessing how many actions were genuine. Keep actual
      // redemption, billing and other nested state from the existing store.
      if (parsed.analytics?.counterOrigin !== 'measured') {
        merged.previousSampleCounters = parsed.analytics || {};
        Object.assign(merged.analytics, defaults.analytics);
      }
      // Remove only exact names from our historic boarding-pass example.
      // Keep operator-edited labels, coordinates and any unrelated venue intact.
      if (!merged.network?.custom) {
        const sample = defaults.venues.find(v => v.id === 'b12');
        for (const venue of merged.venues) {
          if (venue?.id !== 'b12') continue;
          if (venue.name === 'B12 登机口（飞往旧金山 UA858）') venue.name = sample.name;
          if (venue.enName === 'Gate B12 (Flight UA858 to SFO)') venue.enName = sample.enName;
        }
      }
      merged.knowledgeBase = refreshSample(merged.knowledgeBase, defaults.knowledgeBase);
      return merged;
    }
  } catch (err) {
    throw new Error('Existing database unreadable. Restore it before starting.', { cause: err });
  }
  const fresh = createDefaultState();
  saveState(fresh);
  return fresh;
}

let saveTimer = null;
function persist(target = state) {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(target, null, 2), 'utf-8');
  fs.renameSync(tmp, DB_FILE);
  clearTimeout(saveTimer);
}

function saveState(target = state) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { persist(target); } catch (err) { console.error('[Concourse DB] Persist failed:', err.message); }
  }, 150);
}

const state = loadState();
preparePilotMetrics(state);
for (const c of state.connectors) {
  if (c.status !== 'simulated') c.lastTested = '';
  c.status = 'simulated';
}
// Keep custom shelf labels. Only supersede the pre-M2 sample offer.
const sampleTag = state.qrCodes.find(q => q.id === 'qr-puma-tag' &&
  q.subtitle === '扫码查全店尺码库存、参数对比与首单立减 ¥100 会员券');
if (sampleTag) sampleTag.subtitle = offerSummary;
// Never serialize a model credential into the JSON containing visitor data.
// Legacy local keys can still be used for this process, then must be re-entered.
let modelKey = state.llmConfig.apiKey || '';
delete state.llmConfig.apiKey;
if (!modelKey) state.llmConfig.enabled = false;
const shop = createCommerce({ state, dataDir: DATA_DIR, persist, onChange: () => broadcastGlobal({ type: 'shop_update' }) });
// Mandatory protections are also reflected in the status returned to old clients.
Object.assign(state.guardrails, { piiRedaction: true, requireCitation: true });
const sanitize = applyPiiRedaction;
const knowledge = createKnowledge({ state, persist, sanitize, log: logEvent });
const covers = demoCovers({ state, persist, sanitize, notify: () => broadcastGlobal({ type: 'cover_update' }) });
// The standby screen has no visit token. Only invalidation hints are public.
app.get('/api/visit/cover-events', covers.subscribe);
const visits = installVisits(app, {
  state, persist, sanitize, knowledge, guard: checkBrandGuardrail,
  onChange: () => broadcastGlobal({ type: 'analytics_update', analytics: state.analytics }),
});

const packages = packageActions({state, persist, sanitize, notify: () => broadcastGlobal({ type: 'package_update' })});
app.post('/api/visit/product-feedback', packages.feedback);
shop.visits(app);
installMedia(app, {
  sanitize, hasVisit: visits.hasVisit, preferred: () => state.avatarRuntime.mediaEngine,
  publicMap: () => state.venues,
  publicCatalog: (req) => visits.owned(req)?.kind === 'screen' ? state.inventory : [],
});

// The legacy studio is a local demo. Public terminals use only /api/visit.
app.use('/api', (req, res, next) => {
  if (req.get('Authorization')?.startsWith('Bearer ')) return res.sendStatus(403);
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  if (process.env.LIVEX_PUBLIC_ONLY === '1' || !local) return res.sendStatus(403);
  if (/^\/sessions\/(?:VIS-|__proto__|constructor|prototype)/i.test(req.path) &&
      !(req.method === 'POST' && /^\/sessions\/VIS-[a-f0-9-]+\/(takeover|operator-reply)$/.test(req.path))) return res.sendStatus(410);
  if (req.path === '/chat') return cors()(req, res, next);
  next();
});

function nowTimeStr() {
  return new Date().toTimeString().slice(0, 8);
}

function localEvent(channel, action, status) {
  return {
    id: 'ev-' + crypto.randomBytes(3).toString('hex'),
    time: nowTimeStr(),
    channel,
    action,
    status,
  };
}

function logEvent(channel, action, status) {
  state.analytics.recentEvents.unshift(localEvent(channel, action, status));
  if (state.analytics.recentEvents.length > 35) {
    state.analytics.recentEvents.pop();
  }
  saveState();
  broadcastGlobal({ type: 'analytics_update', analytics: state.analytics });
}

// ---------- Guardrails & PII Redaction ----------

function applyPiiRedaction(text) {
  const redactions = [];
  let sanitized = text.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

  // China 18-digit National ID
  sanitized = sanitized.replace(/\b[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b/g, (m) => {
    redactions.push({ type: 'CN_ID_CARD', originalLength: m.length });
    return '[已脱敏:ID_CARD]';
  });

  const hide = (type, label) => match => {
    redactions.push({ type, originalLength: match.length });
    return '[已脱敏:' + label + ']';
  };
  sanitized = sanitized
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, hide('EMAIL', 'EMAIL'))
    .replace(/(?<!\d)(?:\+?86[ .-]?)?1[3-9]\d[ .-]?\d{4}[ .-]?\d{4}(?!\d)|(?<!\d)(?:\+?1[ .-]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}(?!\d)/g, hide('PHONE', 'PHONE'))
    .replace(/(?<!\d)\d(?:[\s-]?\d){12,18}[Xx]?(?!\d)/g, hide('PAYMENT_CARD', 'CARD'));

  if (redactions.length > 0) {
    state.analytics.piiRedactions += redactions.length;
  }

  return { sanitized, redactions };
}

function checkBrandGuardrail(text) {
  if (!state.guardrails.brandSafety) return null;
  const refundMatch = text.match(/(?:退款|赔付|返现|refund)\s*[\$¥]?\s*(\d{3,6})/i);
  if (refundMatch && Number(refundMatch[1]) > state.guardrails.maxAutonomousRefundYuan) {
    return {
      blocked: true,
      reason: `触发资金权限护栏：单笔自主退款上限为 ¥${state.guardrails.maxAutonomousRefundYuan}，您申请的 ¥${refundMatch[1]} 需转人工主管审核。`,
    };
  }
  return null;
}

function getOrCreateSession(sessionId, channel = 'physical-kiosk') {
  const id = sessionId || 'LX-' + crypto.randomUUID();
  if (!Object.hasOwn(state.sessions, id)) {
    state.sessions[id] = {
      id,
      channel,
      language: 'zh-CN',
      activeRouteId: null,
      activeProducts: [],
      handoffActive: false,
      humanTakeover: false,
      customerLabel: channel === 'phone-agent' ? `本机模拟来电 ${id.slice(-8)}` : `访客 ${id.slice(-8)}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [],
    };
  }
  return state.sessions[id];
}

// ---------- Optional Live LLM Call (Qwen / DeepSeek / OpenAI) ----------

async function tryExternalLLM({ userText, language, ragHits, channel, agentRole, systemHint }) {
  if (!state.llmConfig.enabled || !modelKey) return null;
  try {
    const ragContext = ragHits.map((r) => `[${r.title}]: ${r.content}`).join('\n');
    const langMap = {
      'zh-CN': 'Simplified Chinese',
      'en-US': 'English',
      'ja-JP': 'Japanese',
      'es-ES': 'Spanish',
    };
    const resp = await fetch(`${state.llmConfig.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8500),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${modelKey}`,
      },
      body: JSON.stringify({
        model: state.llmConfig.model,
        temperature: 0.35,
        max_tokens: 300,
        messages: [
          {
            role: 'system',
            content: `You are Concourse AI Host (role: ${agentRole || 'concierge'}, channel: ${channel}). Reply concisely in ${langMap[language] || 'Simplified Chinese'} (2-3 spoken-friendly sentences). ${systemHint || ''}\n\nVerified Knowledge Base:\n${ragContext || 'None'}`,
          },
          { role: 'user', content: userText },
        ],
      }),
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    return data.choices?.[0]?.message?.content?.trim() || null;
  } catch {
    return null;
  }
}

function localizeText(language, map) {
  return map[language] || map['zh-CN'];
}

// ---------- 6-Agent + Physical AI + QR Connect Orchestration Pipeline ----------

async function runAgentPipeline({
  sessionId,
  message,
  channel,
  agentRole,
  language = 'zh-CN',
  visionContext,
  skuScope,
}) {
  const startedAt = Date.now();
  const session = getOrCreateSession(sessionId, channel);
  session.language = language;

  const { sanitized, redactions } = sanitize(message);

  const userMsg = {
    id: 'm-' + crypto.randomBytes(3).toString('hex'),
    role: 'user',
    text: sanitized,
    originalRedacted: redactions.length > 0,
    redactions,
    channel,
    timestamp: nowTimeStr(),
  };

  // If a human operator has taken over this session in HITL Console, don't auto-reply with AI
  if (session.humanTakeover) {
    session.messages.push(userMsg);
    session.updatedAt = new Date().toISOString();
    saveState();
    broadcastSession(session.id, { session });
    return { sessionId: session.id, userMessage: userMsg, assistantMessage: null, session };
  }

  const guardrailBlock = checkBrandGuardrail(sanitized);
  const support = supportIntent(sanitized, skuScope);
  const localSupport = channel !== 'phone-agent' && agentRole !== 'phone' && agentRole !== 'hr' && !visionContext;
  const ticketRequest = localSupport && support.inquiry;
  const troubleshoot = localSupport && support.needsGuide && !liveTask(sanitized);
  const ragHits = guardrailBlock || ticketRequest || visionContext || liveTask(sanitized) || support.conflict
    ? [] : await knowledge.search(sanitized, { sku: support.sku });
  if (session.humanTakeover) {
    session.messages.push(userMsg);
    saveState();
    broadcastSession(session.id, { session });
    return { sessionId: session.id, userMessage: userMsg, assistantMessage: null, session };
  }
  const q = sanitized.toLowerCase();

  const toolCalls = [];
  let reply = '';
  let uiPayload = null;

  // Local workflow branches perform no awaits after these increments.
  const previousAnalytics = { ...state.analytics };
  let localWrite;
  // Update analytics counters
  state.analytics.totalInteractions += 1;
  if (channel === 'physical-kiosk') state.analytics.physicalKioskInteractions += 1;
  else if (channel === 'qr-connect') state.analytics.qrConnectInteractions += 1;
  else if (channel === 'phone-agent') state.analytics.phoneInteractions += 1;
  else if (agentRole === 'hr') state.analytics.hrInteractions += 1;
  else state.analytics.digitalInteractions += 1;

  // The legacy entry owns a local queue. It has no enterprise or carrier credentials.
  const localTicket = (topic, priority = 'normal') => {
    const ticket = {
      id: 'LOCAL-' + crypto.randomUUID().slice(0, 12),
      subject: '[' + topic + '] ' + sanitized.slice(0, 46), channel, status: 'open',
      priority, resolvedBy: '本机待处理',
      createdAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
    };
    localWrite = { field: 'tickets', value: ticket, event: localEvent('Local demo', topic + ' · ' + ticket.id, 'Pending') };
    toolCalls.push({
      tool: 'local_ticket_create',
      input: { priority, topic },
      output: { ticketId: ticket.id, status: 'open', external: false },
      durationMs: Date.now() - startedAt,
    });
    return ticket;
  };

  if (guardrailBlock && support.refused) {
    reply = '资金操作受限。本次咨询未建单、未退款，也未向外部提交审批。';
  }
  else if (guardrailBlock) {
    const ticket = localTicket('资金护栏拦截', 'high');
    uiPayload = { type: 'ticket', ticket };
    reply = `${guardrailBlock.reason} 已创建本机待处理工单 **${ticket.id}**。未退款，也未向外部提交审批。`;
  }
  else if (ticketRequest) {
    if (support.create) {
      const ticket = localTicket('售后', 'high');
      uiPayload = { type: 'ticket', ticket };
      reply = localizeText(language, {
        'zh-CN': `已创建本机售后工单 **${ticket.id}**，可在本机工单列表查看。未提交外部客服系统。`,
        'en-US': `Local support ticket **${ticket.id}** created. It was not sent to an external service.`,
        'ja-JP': `ローカルのサポート依頼 **${ticket.id}** を作成しました。外部には送信していません。`,
        'es-ES': `Solicitud local **${ticket.id}** creada. No se envió a un servicio externo.`,
      });
    } else {
      reply = localizeText(language, {
        'zh-CN': '本次没有建单或退款。如需本机跟进，请明确说“创建工单”。',
        'en-US': 'No ticket or refund was issued. Say “create a support ticket” for a local follow-up.',
        'ja-JP': '依頼の登録や返金は行っていません。ローカルで記録する場合は「create a support ticket」と入力してください。',
        'es-ES': 'No se creó una solicitud ni se hizo un reembolso. Escribe “create a support ticket” para registrarla localmente.',
      });
    }
  }
  else if (ragHits[0]?.page && !/(取消订阅|退订|cancel subscription|订阅折扣)/i.test(q)) {
    const hit = ragHits[0];
    reply = answerFromHit(hit);
    toolCalls.push({
      tool: 'pdf_search', input: { query: sanitized, sku: support.sku || 'ALL' },
      output: { document: hit.id, page: hit.page, method: hit.method }, durationMs: Date.now() - startedAt,
    });
  }

  // An explicit device issue takes precedence over the word "camera"
  // in a catalog query. Never synthesize repair instructions for missing manuals.
  else if (troubleshoot) {
    const hit = ragHits[0];
    toolCalls.push({
      tool: 'rag_knowledge_search',
      input: { query: sanitized, skuScope: support.sku || 'ALL' },
      output: { hits: ragHits.map(r => r.title) },
      durationMs: Date.now() - startedAt,
    });
    if (hit?.id === 'kb-wyze-cam') {
      const caption = localizeText(language, {
        'zh-CN': '根据本地样例《' + hit.title + '》\n',
        'en-US': 'Local sample guide in Chinese · ' + hit.title + '\n',
        'ja-JP': '中国語のサンプル資料 · ' + hit.title + '\n',
        'es-ES': 'Guía de muestra en chino · ' + hit.title + '\n',
      }).trim();
      uiPayload = { type: 'troubleshoot', caption, steps: hit.content.split('\n').filter(Boolean) };
      reply = caption + '\n' + hit.content;
    } else {
      reply = hit ? answerFromHit(hit) : localizeText(language, {
        'zh-CN': '没有找到与此型号和故障匹配的已发布手册。请核对完整型号和故障现象，或说“创建工单”请求本机跟进。',
        'en-US': 'No published guide matched the model and issue. Please confirm both or ask to create a local support ticket.',
        'ja-JP': '該当する公開資料がありません。機種名と症状をご確認ください。',
        'es-ES': 'No hay una guía que coincida. Confirma el modelo y el problema.',
      });
    }
    logEvent(channel === 'qr-connect' ? 'QR Connect · Support' : 'Digital AI · Support',
      hit ? 'Cited manual' : 'No matching manual', hit ? 'Answered' : 'Needs details');
  }

  // 1. Vision Context Trigger (Kiosk Camera)
  else if (visionContext) {
    const product = visionContext.includes('PUMA') ? 'PUMA 跑鞋' : 'Wyze 摄像机';
    const task = resolveTasks(state, session, product);
    toolCalls.push({
      tool: 'sample_product_selection',
      input: { product }, output: { source: 'local-sandbox', matched: session.activeProducts.length },
      durationMs: Date.now() - startedAt,
    });
    uiPayload = { type: 'inventory', items: session.activeProducts };
    reply = localizeText(language, {
      'zh-CN': '样例选品 · 本地库存沙盒', 'en-US': 'Sample selection · Local inventory sandbox',
      'ja-JP': 'デモ商品 · テスト在庫', 'es-ES': 'Producto de ejemplo · Inventario de prueba',
    }) + '\n' + task.reply;
    logEvent('Physical AI · Sample', product, 'Selected');
  }

  // 2. Human Capital Agent (Internal HR / IT / Approvals)
  else if (
    agentRole === 'hr' ||
    /(年假|请假|休假|报销|差旅|vpn|权限|审批|薪资|hr|leave|expense|it ticket)/i.test(q)
  ) {
    const isLeave = /(年假|请假|休假|leave)/i.test(q);
    const isExpense = /(报销|差旅|发票|expense)/i.test(q);
    const category = isLeave ? '年假' : isExpense ? '差旅报销' : 'IT 服务';
    const requested = /发起|创建|帮我建|开通|提交|申请|请假|建单|apply|submit|create/i.test(q)
      && !inquiryOnly(q);
    const draft = requested ? {
      id: 'HR-' + crypto.randomUUID().slice(0, 12),
      employee: '演示员工',
      type: category+'草稿',
      channel: '本机演示',
      status: 'pending',
      approver: '未送审',
      createdAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
    } : null;
    if (draft) {
      localWrite = { field: 'hrRequests', value: draft, event: localEvent('Local demo · HR', category, 'Draft') };
      uiPayload = { type: 'hr_workflow', request: draft };
    }
    toolCalls.push({
      tool: draft ? 'local_employee_draft' : 'local_employee_example',
      input: { category },
      output: { requestId: draft?.id, status: draft ? 'draft' : 'example', external: false },
      durationMs: Date.now() - startedAt,
    });
    const policy = isLeave ? '样例员工的年假余额为 8 天。' : isExpense
      ? '样例差旅标准为一线城市住宿每晚不超过 ¥650，餐补每天 ¥120。' : '此演示可记录 IT 服务需求。';
    reply = policy + (draft ? `已保存本机草稿 **${draft.id}**。未送审、付款或开通权限。` : '查询不会创建申请。') +
      '请登录企业工作台的员工自助办理。';
    if (!draft) logEvent('Local demo · HR', category, 'Example');
  }

  else if (channel === 'phone-agent' || agentRole === 'phone') {
    const declined = inquiryOnly(q);
    const transfer = handoffRequested(q);
    const booking = !declined && /预约|安排.*演示|book|schedule/i.test(q);
    if (transfer || booking) {
      const ticket = localTicket(transfer ? '电话回访请求' : '预约意向');
      if (transfer) {
        uiPayload = { type: 'ticket', ticket };
        reply = localizeText(language, {
          'zh-CN': `转接演示已记录本机请求 **${ticket.id}**。当前没有接通外线或人工坐席。`,
          'en-US': `Local transfer request **${ticket.id}** saved. No operator or phone line was connected.`,
          'ja-JP': `デモ用の転送依頼 **${ticket.id}** を保存しました。担当者には接続していません。`,
          'es-ES': `Solicitud de traslado local **${ticket.id}** guardada. No se conectó a un operador.`,
        });
      } else {
        uiPayload = { type: 'phone_booking', ticket,
          booking: { slot: '待确认', summary: sanitized, smsConfirmed: false } };
        reply = localizeText(language, {
          'zh-CN': `已将预约意向记入本机工单 **${ticket.id}**。未锁定时段，也未发送短信。可在企业工作台的电话联调中核对测试排班和预约回执。`,
          'en-US': `Local booking request **${ticket.id}** saved. No slot reserved or SMS sent.`,
          'ja-JP': `デモ用の予約希望 **${ticket.id}** を保存しました。日時は未確定で、SMS は送信していません。`,
          'es-ES': `Solicitud local **${ticket.id}** guardada. No se reservó una hora ni se envió un SMS.`,
        });
      }
    } else {
      reply = localizeText(language, {
        'zh-CN': '这是本机电话演示。可以记录预约意向或回访请求。当前没有接通外线。',
        'en-US': 'This is a local phone demo. You can save a booking or callback request here.',
        'ja-JP': 'デモ用の電話画面です。予約希望や折り返し依頼をローカルに記録できます。',
        'es-ES': 'Esta demostración local puede registrar una solicitud de cita o de llamada.',
      });
      logEvent('Local demo · Phone', 'Inquiry', 'Preview');
    }
  }

  else if (measurementQuestion(sanitized)) {
    const task = resolveTasks(state, session, sanitized, typeof skuScope === 'string' && skuScope !== 'ALL' ? skuScope : undefined);
    uiPayload = { type: 'tasks', venue: task.venue, items: task.inventory ? session.activeProducts : [] };
    reply = task.reply || '请提供完整的商品名称或编号和尺码。';
  }

  else if (agentRole !== 'retention' && !/(订阅|退订|subscription)/i.test(q) && (
    agentRole === 'sales' ||
    /(下单|加购|购买|优惠码|优惠券|会员权益|会员优惠|折扣|首单|立减|太贵了值吗|checkout|buy now|coupon|cart)/i.test(q)
  )) {
    const matched = productMatches(state.inventory, sanitized);
    const items = matched.length || coatQuery(q) ? matched.slice(0, 4) :
      state.inventory.filter((i) => i.sku.startsWith(/(wyze|摄像|camera)/i.test(q) ? 'WYZE' : 'PUMA'));
    const eligible = items.length > 0 && items.every(item => canOffer(Math.round(item.price * 100), state.guardrails));
    const offer = { promoCode: eligible ? COUPON : undefined, discountYuan: eligible ? MEMBER_CENTS / 100 : 0, preview: true };
    toolCalls.push({
      tool: 'commerce_sales_conversion_offer',
      input: { skus: items.map((i) => i.sku) },
      output: offer,
      durationMs: Date.now() - startedAt,
    });
    uiPayload = { type: 'sales_offer', ...offer, items };
    reply = localizeText(language, {
      'zh-CN': '工作台加购仅供试算。' + (eligible ? offerSummary : '当前按原价预览，优惠资格以手机结算复核为准。'),
      'en-US': 'Preview only. The T2 test checkout on your phone verifies membership consent and coupon eligibility.',
      'ja-JP': '試算のみです。会員登録への同意とクーポンの適用条件はスマートフォンの T2 テスト決済で確認します。',
      'es-ES': 'Solo una estimación. La caja de prueba T2 en el móvil verifica tu consentimiento y el cupón.',
    });
    if (!items.length) reply = '本店没有匹配的商品，无法试算。请确认款色和型号。';
    logEvent('Digital AI · Sales', 'Previewed T2 cart', 'Preview');
  }

  else if (channel === 'physical-kiosk' && /b12/i.test(q) && /puma|库存|stock/i.test(q)) {
    const task = resolveTasks(state, session, sanitized);
    uiPayload = { type: 'tasks', venue: task.venue, items: session.activeProducts };
    reply = task.reply;
  }

  // Share the route graph and ambiguous-destination checks with the kiosk.
  else if (session.confirmTarget || flightInquiry(q) || incompleteWaypoint(q) || ['exact','unlabelled'].includes(t2GateHint(q)) || /(b12|登机[口门]|gate|flight|星巴克|starbucks|咖啡|coffee|休息室|lounge|vip|医疗|急救|medical|怎么走|导航|在哪|where|directions|wayfinding|去\s*puma|轮椅|电梯|无障碍)/i.test(q)) {
    const task = resolveTasks(state, session, sanitized);
    const venue = task.venue;
    reply = task.reply || localizeText(language, {
      'zh-CN': '暂未找到该目的地。可查询 B12、星巴克、PUMA、贵宾休息室或医疗站。',
      'en-US': 'Which destination? I can guide you to Gate B12, Starbucks, PUMA, the lounge or the medical station.',
      'ja-JP': '目的地を確認してください。B12、スターバックス、PUMA、ラウンジ、救護所を検索できます。',
      'es-ES': '¿Cuál es tu destino? Puedo guiarte a B12, Starbucks, PUMA, la sala VIP o el puesto médico.',
    });
    uiPayload = { type: task.inventory ? 'tasks' : 'wayfinding', venue: venue || undefined,
      ...(task.inventory && { items: session.activeProducts }) };
    if (venue) {
      toolCalls.push({
        tool: 't2_wayfinding',
        input: { origin: 'kiosk', destination: venue.id },
        output: { destinationName: venue.name, distanceMeters: venue.distanceMeters,
          walkMinutes: venue.walkMinutes, unavailable: !!venue.unavailable },
        durationMs: Date.now() - startedAt,
      });
      logEvent('Physical AI · Wayfinding', venue.name, venue.unavailable ? 'Unavailable' : 'Local route');
    }
  }

  // 6. QR Mobile Handoff
  else if (/(发到手机|手机上看|二维码|扫码|带走|handoff|qr|send to phone)/i.test(q)) {
    reply = '请从大屏的手机接力入口生成一次性二维码。';
  }

  // 7. Retention / ChurnControl + Stripe/WeChat Pay Tool
  else if (
    agentRole === 'retention' ||
    /(取消|退订|太贵|不想用|扣费|账单|订阅|cancel|unsubscribe|expensive|churn|stripe|pause)/i.test(q)
  ) {
    toolCalls.push({
      tool: 'sandbox_subscription_inspect',
      input: { customerId: state.subscription.customerId },
      output: {
        plan: state.subscription.planName,
        monthlyPrice: state.subscription.monthlyPrice,
        status: state.subscription.status,
      },
      durationMs: Date.now() - startedAt,
    });
    toolCalls.push({
      tool: 'churn_control_offer_engine',
      input: { reasonDetected: 'price_or_low_usage', maxDiscountPct: state.guardrails.maxAutonomousDiscountPct },
      output: {
        offers: [
          { action: 'discount_50', label: '未来 3 个月享 5 折（$24.5/月）', savings: '$73.5' },
          { action: 'pause_30d', label: '免费暂停订阅 30 天（保留全部云录像）', savings: '$49' },
        ],
      },
      durationMs: Date.now() - startedAt,
    });
    uiPayload = { type: 'retention_offer', subscription: state.subscription };
    reply = localizeText(language, {
      'zh-CN': `当前为测试订阅 **${state.subscription.planName}**（$${state.subscription.monthlyPrice}/月）。可在本地订阅沙盒测试**未来 3 个月 5 折** 或 **免费暂停 30 天**，也可继续取消。`,
      'en-US': `I completely understand wanting to save costs. In this local sandbox you can try **50% off for 3 months ($24.5/mo)** or **pause your plan for 30 days at $0** while keeping all saved recordings.`,
      'ja-JP': `ご負担を減らせるよう、テスト環境で**3ヶ月間50%オフ**または**30日間の無料一時停止**を今すぐ適用できます。`,
      'es-ES': `Puedo aplicarte en el entorno de pruebas un **50% de descuento por 3 meses** o **pausar tu plan 30 días gratis** sin perder tus grabaciones.`,
    });
    logEvent('Digital AI · Retention', 'Local subscription offer preview', 'Retention Active');
  }

  // 8. Discovery / Inventory / Comparison
  else if (
    agentRole === 'discovery' || coatQuery(q) ||
    /(puma|跑鞋|尺码|42|有货|库存|推荐|对比|比较|价格|camera|摄像|compare|stock|shoe|price)/i.test(q)
  ) {
    const hits = productMatches(state.inventory, sanitized);
    const requested = askedSize(q);
    const multiple = severalSizes(q);
    const clarify = multiple || unresolvedItem(sanitized, hits);
    const previous = !clarify && requested && !hits.length && !coatQuery(q) && session.activeProducts?.length
      ? state.inventory.filter(item => session.activeProducts.some(last => last.sku === item.sku)) : [];
    const items = clarify ? [] : (hits.length ? hits : previous).slice(0, 4);
    if (!clarify) session.activeProducts = items;
    const size = requested || (items[0]?.sku.startsWith('PUMA-') ? '42' : null);
    const variant = item => size || Object.keys(item.stockBySize).find(s => item.stockBySize[s] > 0) ||
      Object.keys(item.stockBySize)[0];
    if (!clarify) session.selectedSize = size;
    toolCalls.push({
      tool: 'sandbox_inventory_query',
      input: { category: items[0]?.category || null, storeId: 'T2', size },
      output: { matchedSkus: items.map(i => i.sku), inStockCount: items.filter(i => i.stockBySize[variant(i)] > 0).length },
      durationMs: Date.now() - startedAt,
    });
    uiPayload = { type: 'inventory', items };
    reply = localizeText(language, {
      'zh-CN': 'T2 门店 · 本地库存沙盒', 'en-US': 'T2 · Local inventory sandbox',
      'ja-JP': 'T2 · テスト在庫', 'es-ES': 'T2 · Inventario de prueba',
    }) + '\n' + items.map(item => {
      const option = variant(item);
      const count = item.stockBySize[option];
      const availability = language === 'zh-CN' ? (count == null ? '暂无该规格' : count ? '余 ' + count : '无货')
        : (count == null ? 'N/A' : String(count));
      return '**' + item.name + '** · ¥' + item.price + ' · ' + option + ' · ' + availability + ' · ' + item.aisle +
        (language === 'zh-CN' ? '，' + item.highlight : '');
    }).join('\n');
    if (multiple) reply = askOneSize(language);
    else if (!items.length) reply += localizeText(language, {
      'zh-CN':'没有找到匹配的商品。请提供款式、型号或品类。',
      'en-US':'No matching items. Please specify a model or category.',
      'ja-JP':'該当する商品がありません。品番や種類を教えてください。',
      'es-ES':'No hay coincidencias. Indica un modelo o una categoría.',
    });
    logEvent(channel === 'physical-kiosk' ? 'Physical AI · Retail' : 'Digital AI · Discovery', 'Local inventory & comparison', 'Sandbox');
  }

  // 10. Dynamic RAG Hit (including uploaded docs & custom Studio policies!)
  else if (ragHits.length > 0) {
    toolCalls.push({
      tool: 'rag_knowledge_search',
      input: { query: sanitized, topK: 3 },
      output: { hits: ragHits.map((r) => ({ title: r.title, confidence: r.confidence })) },
      durationMs: Date.now() - startedAt,
    });
    const top = ragHits[0];
    reply = localizeText(language, {
      'zh-CN': `根据知识库「**${top.title}**」：${top.content}`,
      'en-US': `From verified knowledge base ("**${top.title}**"): ${top.content}`,
      'ja-JP': `ナレッジベース「**${top.title}**」より：${top.content}`,
      'es-ES': `Según nuestra base de conocimiento ("**${top.title}**"): ${top.content}`,
    });
    logEvent('RAG Knowledge Engine', `Cited KB: ${top.title}`, 'Answered');
  }

  // 11. Unmatched -> Record Knowledge Gap + Helpful Guidance
  else {
    const existingGap = state.knowledgeGaps.find((g) => g.query === sanitized && g.channel === channel);
    if (existingGap) {
      existingGap.count += 1;
    } else if (sanitized.length >= 4) {
      state.knowledgeGaps.unshift({
        id: 'gap-' + crypto.randomUUID(),
        query: sanitized,
        count: 1,
        channel,
      });
      if (state.knowledgeGaps.length > 10) state.knowledgeGaps.pop();
    }
    reply = localizeText(language, {
      'zh-CN': '我还没找到能回答这个问题的资料。可以补充商品型号或地点，也可以问我 **B12 登机口怎么走**、**PUMA 42 码有货吗**，或查询已发布的手册。',
      'en-US': 'I could not find a verified answer. Try adding the model or location, asking for Gate B12, checking PUMA size 42 stock, or asking about a published manual.',
      'ja-JP': 'こんにちは、Concourse AIホストです！B12ゲート案内、PUMA在庫確認、サブスク解約防止、有給申請などをお試しください。',
      'es-ES': 'Hola, soy tu anfitrión Concourse AI. Pídeme ruta a B12, inventario PUMA, retención de suscripción o solicitud de vacaciones.',
    });
    logEvent('Knowledge Gap Tracker', `Logged uncovered query for Studio`, 'Gap Logged');
  }

  // Optional Real LLM Override
  const grounded = guardrailBlock || ticketRequest || uiPayload || toolCalls.length || channel === 'phone-agent' ||
    agentRole === 'phone' || ragHits.some(hit => hit.page);
  const llmReply = grounded ? null : await tryExternalLLM({
    userText: sanitized,
    language,
    ragHits,
    channel,
    agentRole,
    systemHint: 'Do not claim to have performed any action. No business tools are connected.',
  });
  if (session.humanTakeover) {
    session.messages.push(userMsg);
    saveState();
    broadcastSession(session.id, { session });
    return { sessionId: session.id, userMessage: userMsg, assistantMessage: null, session };
  }
  if (llmReply) reply = sanitize(llmReply).sanitized;


  const latencyMs = Date.now() - startedAt;
  state.analytics.avgLatencyMs = state.analytics.avgLatencyMs ? Math.round(state.analytics.avgLatencyMs * 0.8 + latencyMs * 0.2) : latencyMs;

  const assistantMsg = {
    id: 'm-' + crypto.randomBytes(3).toString('hex'),
    role: 'assistant',
    text: reply,
    ragHits,
    toolCalls,
    uiPayload,
    latencyMs,
    usedExternalLLM: Boolean(llmReply),
    timestamp: nowTimeStr(),
  };

  const updatedAt = new Date().toISOString();
  if (localWrite) {
    // Commit the local item, audit entry and chat acknowledgment together.
    const { field, value, event } = localWrite;
    const records = [value, ...state[field]];
    const recentEvents = [event, ...state.analytics.recentEvents].slice(0, 35);
    const messages = [...session.messages, userMsg, assistantMsg];
    try {
      persist({
        ...state, [field]: records, analytics: { ...state.analytics, recentEvents },
        sessions: { ...state.sessions, [session.id]: { ...session, messages, updatedAt } },
      });
    } catch {
      Object.assign(state.analytics, previousAnalytics);
      throw Object.assign(new Error('Local write failed'), { status: 503 });
    }
    state[field] = records;
    state.analytics.recentEvents = recentEvents;
    Object.assign(session, { messages, updatedAt });
    broadcastGlobal({ type: 'analytics_update', analytics: state.analytics });
  } else {
    session.messages.push(userMsg, assistantMsg);
    session.updatedAt = updatedAt;
    saveState();
  }
  broadcastSession(session.id, { session });

  return {
    sessionId: session.id,
    userMessage: userMsg,
    assistantMessage: assistantMsg,
    session,
  };
}

// ---------- Standalone Embeddable JS Widget SDK (/sdk/livex-widget.js) ----------

app.get('/sdk/livex-widget.js', (req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.send(`(function(){
  if (window.__LIVEX_WIDGET_LOADED__) return;
  window.__LIVEX_WIDGET_LOADED__ = true;
  var script = document.currentScript;
  var tenant = (script && script.getAttribute('data-tenant')) || 'demo-store';
  var accent = (script && script.getAttribute('data-accent')) || '#0B5FFF';
  if (!/^#[a-f0-9]{6}$/i.test(accent)) accent = '#0B5FFF';
  var endpoint = new URL((script && (script.getAttribute('data-origin') || script.src)) || location.href, location.href);
  if (endpoint.protocol !== 'https:' && endpoint.protocol !== 'http:') return;
  var apiOrigin = endpoint.origin;
  var sessionId = 'WGT-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), function(n){return n.toString(16).padStart(2,'0');}).join('');
  var open = false, pending = false;

  var wrap = document.createElement('div');
  wrap.id = 'livex-widget-root';
  wrap.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483000;font-family:Inter,Noto Sans SC,system-ui,sans-serif;';
  document.body.appendChild(wrap);

  var panel = document.createElement('div');
  panel.style.cssText = 'display:none;width:360px;max-width:calc(100vw - 32px);height:520px;max-height:calc(100dvh - 96px);background:#fff;border:1px solid #e2e8f0;border-radius:20px;box-shadow:0 24px 60px rgba(16,20,24,0.22);overflow:hidden;flex-direction:column;margin-bottom:12px;';
  panel.innerHTML =
    '<div style="background:#05070A;color:#fff;padding:12px 14px;display:flex;align-items:center;justify-content:space-between;">' +
      '<div style="display:flex;align-items:center;gap:10px;">' +
        '<img src="' + apiOrigin + '/lx-guide-lan.webp" style="width:36px;height:36px;border-radius:50%;object-fit:cover;object-position:top;border:2px solid #38bdf8;" />' +
        '<div><div style="font-size:13px;font-weight:700;">Concourse 文字助手</div><div id="lx-demo-name" style="font-size:11px;color:#94a3b8;"></div></div>' +
      '</div>' +
      '<button aria-label="关闭文字助手" id="lx-close-btn" style="background:rgba(255,255,255,0.12);border:none;color:#fff;width:28px;height:28px;border-radius:8px;cursor:pointer;">✕</button>' +
    '</div>' +
    '<div id="lx-avatar-bar" style="position:relative;height:min(132px,19dvh);background:#05070A;overflow:hidden;">' +
      '<img src="' + apiOrigin + '/lx-guide-lan.webp" style="width:100%;height:100%;object-fit:cover;object-position:50% 18%;" />' +
      '<div style="position:absolute;left:10px;bottom:8px;background:rgba(5,7,10,0.78);color:#e2e8f0;font-size:11px;padding:3px 8px;border-radius:999px;">静态封面 · 本机文字演示</div>' +
    '</div>' +
    '<div id="lx-messages" role="log" aria-label="对话记录" style="flex:1;min-height:64px;overflow-y:auto;padding:12px;background:#f8fafc;display:flex;flex-direction:column;gap:8px;font-size:12px;line-height:1.5;">' +
      '<div style="background:#fff;border:1px solid #e2e8f0;color:#1e293b;padding:9px 12px;border-radius:14px;max-width:88%;">你好！我是通过一行 &lt;script&gt; 嵌入到当前网站的 Concourse AI 助手，试试问我 PUMA 42 码库存、退订优惠或售后排障！</div>' +
    '</div>' +
    '<form id="lx-form" style="display:flex;gap:8px;padding:10px;border-top:1px solid #e2e8f0;background:#fff;">' +
      '<input id="lx-input" maxlength="2000" aria-label="问题" placeholder="输入问题，请勿提供私人信息" style="min-width:0;flex:1;border:1px solid #cbd5e1;border-radius:10px;padding:8px 10px;font-size:12px;outline:none;" />' +
      '<button type="submit" style="background:' + accent + ';color:#fff;border:none;border-radius:10px;padding:0 14px;font-size:12px;font-weight:600;cursor:pointer;">发送</button>' +
    '</form>';
  panel.querySelector('#lx-demo-name').textContent = '演示标签 · ' + tenant;
  wrap.appendChild(panel);

  var fab = document.createElement('button');
  fab.style.cssText = 'float:right;display:flex;align-items:center;gap:8px;background:#101418;color:#fff;border:none;border-radius:999px;padding:10px 16px;font-size:13px;font-weight:600;box-shadow:0 12px 30px rgba(16,20,24,0.28);cursor:pointer;';
  fab.innerHTML = '<span style="width:8px;height:8px;border-radius:50%;background:#34d399;display:inline-block;"></span><span>Concourse AI 顾问</span>';
  wrap.appendChild(fab);

  var seen = new Set(), feed;
  function consume(session) {
    if (!session || session.id !== sessionId) return;
    session.messages.forEach(function(message) {
      if (seen.has(message.id)) return;
      seen.add(message.id);
      appendMsg(message.role, message.text);
    });
  }
  function stopFeed() {
    if (feed) feed.close();
    feed = undefined;
  }
  function follow() {
    if (!open || feed || !seen.size || apiOrigin !== location.origin || !window.EventSource) return;
    var current = new EventSource('/api/sessions/' + encodeURIComponent(sessionId) + '/stream');
    feed = current;
    current.onmessage = function(event) {
      if (feed === current) consume(JSON.parse(event.data).session);
    };
  }
  window.addEventListener('pagehide',stopFeed);
  window.addEventListener('pageshow',follow);
  function setOpen(next) {
    open = next;
    fab.setAttribute('aria-expanded',String(open));
    panel.style.display = open ? 'flex' : 'none';
    if (open) follow();
    else stopFeed();
  }
  fab.onclick = function(){ setOpen(!open); };
  panel.querySelector('#lx-close-btn').onclick = function(){ setOpen(false); };

  function appendMsg(role, text) {
    var box = panel.querySelector('#lx-messages');
    var el = document.createElement('div');
    el.style.cssText = role === 'user'
      ? 'align-self:flex-end;background:' + accent + ';color:#fff;padding:8px 12px;border-radius:14px;max-width:86%;'
      : 'align-self:flex-start;background:#fff;border:1px solid #e2e8f0;color:#1e293b;padding:9px 12px;border-radius:14px;max-width:88%;';
    el.style.whiteSpace = 'pre-wrap';
    el.style.overflowWrap = 'anywhere';
    el.textContent = text.replace(/\\*\\*/g, '');
    box.appendChild(el);
    box.scrollTop = box.scrollHeight;
  }

  window.LiveXWidget = {
    open: function(proactivePrompt){
      setOpen(true);
      if (proactivePrompt) send(proactivePrompt);
    }
  };

  var inp = panel.querySelector('#lx-input');
  var submit = panel.querySelector('#lx-form button');
  var problem = document.createElement('div');
  problem.style.cssText = 'color:#9f1239;font-size:12px;background:#fff1f2;padding:7px 10px;';
  problem.setAttribute('role','alert');
  problem.hidden = true;
  panel.insertBefore(problem,panel.querySelector('#lx-form'));
  async function send(text, draft) {
    if (pending || !text) return;
    pending = true;
    problem.hidden = true;
    submit.disabled = true;
    submit.textContent = '发送中';
    try {
      var r = await fetch(apiOrigin + '/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sessionId, message: text, channel: 'digital-web', language: 'zh-CN' })
      });
      if (!r.ok) throw Error('Request refused');
      var data = await r.json();
      if (!data.userMessage) throw Error('Missing acknowledgment');
      consume(data.session);
      follow();
      if (draft !== undefined && inp.value === draft) inp.value = '';
    } catch {
      problem.textContent = '未收到确认。请先核对本机记录，再决定是否重试。';
      problem.hidden = false;
    } finally {
      pending = false;
      submit.disabled = false;
      submit.textContent = '发送';
    }
  }

  panel.querySelector('#lx-form').onsubmit = function(e){
    e.preventDefault();
    send(inp.value.trim(), inp.value);
  };
})();`);
});

// Same-origin sample storefront using the real <script src="/sdk/livex-widget.js">
app.get('/demo-host-site.html', (_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <title>示例客户官网 — 一行代码接入 Concourse Widget SDK</title>
  <style>
    body{margin:0;font-family:Inter,Noto Sans SC,system-ui,sans-serif;background:#f8fafc;color:#0f172a;}
    header{background:#fff;border-bottom:1px solid #e2e8f0;padding:16px 32px;display:flex;justify-content:space-between;align-items:center;}
    main{max-width:960px;margin:40px auto;padding:0 24px;}
    .hero{background:#101418;color:#fff;padding:40px;border-radius:24px;}
    .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:16px;margin-top:24px;}
    .card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:20px;}
    .btn{display:inline-block;margin-top:12px;background:#0B5FFF;color:#fff;border:none;border-radius:10px;padding:10px 16px;font-size:13px;font-weight:600;cursor:pointer;}
    .btn-outline{background:#fff;color:#b91c1c;border:1px solid #fecaca;}
    code{overflow-wrap:anywhere;background:#1e293b;color:#7dd3fc;padding:3px 7px;border-radius:6px;font-size:12px;}
    @media(max-width:540px){header{flex-wrap:wrap;gap:6px;padding:16px}main{margin:20px auto;padding:0 16px}.hero{padding:22px}}
  </style>
</head>
<body>
  <header>
    <strong>AeroGear · 样例门店</strong>
    <span style="font-size:12px;color:#64748b;">同源嵌入 · 本机联调</span>
  </header>
  <main>
    <div class="hero">
      <div style="font-size:12px;color:#38bdf8;font-weight:600;">LIVEX · WIDGET DEMO</div>
      <h1 style="margin:10px 0 8px;font-size:28px;">体验门店文字助手</h1>
      <p style="color:#cbd5e1;font-size:14px;line-height:1.6;">右下角的文字助手通过 <code>&lt;script src="/sdk/livex-widget.js"&gt;&lt;/script&gt;</code> 加载。使用下方按钮发送示例问题。跨站发布、行为触发和实时视频请到企业工作台体验。</p>
      <div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:16px;">
        <button class="btn" onclick="window.LiveXWidget && window.LiveXWidget.open('帮我对比一下 PUMA Velocity Nitro 3 和碳板竞速版，42码有货吗？')">比较跑鞋并查 42 码库存</button>
        <button class="btn btn-outline" onclick="window.LiveXWidget && window.LiveXWidget.open('每月 49 美元太贵了，我要取消订阅')">查看订阅沙盒选项</button>
      </div>
    </div>
    <div class="grid">
      <div class="card">
        <h3>PUMA Velocity Nitro 3</h3>
        <p style="font-size:13px;color:#475569;">全天缓震慢跑鞋 · ¥899</p>
        <button class="btn" onclick="window.LiveXWidget && window.LiveXWidget.open('我想下单 PUMA Velocity Nitro 3，有没有优惠码？')">咨询测试优惠</button>
      </div>
      <div class="card">
        <h3>Wyze Cam v4 智能摄像机</h3>
        <p style="font-size:13px;color:#475569;">2.5K 彩色夜视 · ¥259</p>
        <button class="btn" onclick="window.LiveXWidget && window.LiveXWidget.open('Wyze Cam v4 连不上 Wi-Fi 怎么办？')">问 AI 快速排障</button>
      </div>
    </div>
  </main>
  <script src="/sdk/livex-widget.js" data-tenant="aerogear-cn" data-accent="#0B5FFF"></script>
</body>
</html>`);
});

// ---------- Core REST & SSE API Routes ----------

app.get('/api/bootstrap', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    venues: state.venues,
    inventory: state.inventory,
    knowledgeBase: knowledge.list(),
    publicQuestions: knowledge.publicQuestions(),
    qrCodes: state.qrCodes,
    avatars: covers.listing(),
    avatarRuntime: state.avatarRuntime,
    connectors: state.connectors,
    subscription: state.subscription,
    cart: state.cart,
    tickets: state.tickets,
    hrRequests: state.hrRequests,
    knowledgeGaps: state.knowledgeGaps,
    analytics: state.analytics,
    guardrails: state.guardrails,
    activeSessions: [...visits.active(), ...Object.values(state.sessions)]
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
      .slice(0, 12),
    llmConfig: {
      enabled: state.llmConfig.enabled,
      baseUrl: state.llmConfig.baseUrl,
      model: state.llmConfig.model,
      hasKey: Boolean(modelKey),
    },
  });
});

// SSE Stream for Realtime Kiosk <-> Mobile Sync
app.get('/api/sessions/:id/stream', (req, res) => {
  const sessionId = req.params.id;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  if (!sessionStreams.has(sessionId)) {
    sessionStreams.set(sessionId, new Set());
  }
  sessionStreams.get(sessionId).add(res);

  const session = getOrCreateSession(sessionId, 'mobile-handoff');
  res.write(`data: ${JSON.stringify({ session })}\n\n`);

  req.on('close', () => {
    const clients = sessionStreams.get(sessionId);
    clients?.delete(res);
    if (clients && !clients.size) sessionStreams.delete(sessionId);
  });
});

// SSE Stream for HITL Live Console & Analytics
app.get('/api/events/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  globalStreams.add(res);
  req.on('close', () => {
    globalStreams.delete(res);
  });
});

app.post('/api/chat', async (req, res, next) => {
  const { sessionId, message, channel, agentRole, language, visionContext, skuScope } = req.body || {};
  if ((message != null && (typeof message !== 'string' || message.length > 2000)) ||
      (visionContext != null && (typeof visionContext !== 'string' || visionContext.length > 120))) return res.sendStatus(400);
  if (!message && !visionContext) {
    return res.status(400).json({ error: 'message or visionContext is required' });
  }
  if (sessionId && (typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId) ||
      sessionId.startsWith('VIS-') || sessionId in Object.prototype)) return res.sendStatus(400);
  const result = await runAgentPipeline({
    sessionId,
    message: message || `[视觉感知触发: ${visionContext}]`,
    channel: channel || 'physical-kiosk',
    agentRole,
    language: language || 'zh-CN',
    visionContext,
    skuScope,
  }).catch(next);
  if (result) res.json(result);
});

app.get('/api/sessions/:id', (req, res) => {
  const session = getOrCreateSession(req.params.id, 'mobile-handoff');
  res.json({ session, venues: state.venues, inventory: state.inventory });
});

app.post('/api/sessions/:id/handoff', (_req, res) => res.sendStatus(410));

function operatorSession(id) {
  if (id.startsWith('VIS-')) return visits.active().find(s => s.id === id);
  if (Object.hasOwn(state.sessions, id)) return state.sessions[id];
}

function commitOperator(res, session, message, takeover = session.humanTakeover) {
  const previous = { messages: session.messages, updatedAt: session.updatedAt, humanTakeover: session.humanTakeover };
  session.messages = [...session.messages, message];
  session.updatedAt = new Date().toISOString();
  session.humanTakeover = takeover;
  try { persist(); }
  catch {
    Object.assign(session, previous);
    return res.status(503).json({ error: '本机记录未保存，请检查存储后重试。' });
  }
  broadcastSession(session.id, { session });
  res.json({ session, message });
}

app.post('/api/sessions/:id/takeover', (req, res) => {
  const { enabled } = req.body || {};
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: '请确认接管状态。' });
  const session = operatorSession(req.params.id);
  if (!session) return res.sendStatus(410);
  if (Boolean(session.humanTakeover) === enabled) return res.json({session});
  return commitOperator(res, session, {
    id: 'm-' + crypto.randomUUID(), role: 'assistant',
    text: enabled ? '【人工坐席已接入】本机坐席已接管，自动回复已暂停。'
      : '【已恢复 AI 托管】Concourse AI 助手已重新接管对话。',
    timestamp: nowTimeStr(),
  }, enabled);
});

app.post('/api/sessions/:id/operator-reply', (req, res) => {
  const { text, requestId } = req.body || {};
  if (typeof text !== 'string' || !text.trim() || text.length > 2000 ||
      (requestId !== undefined && (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId))))
    return res.status(400).json({ error: '请输入 1 至 2000 个字符。' });
  const session = operatorSession(req.params.id);
  if (!session) return res.sendStatus(410);
  if (!session.humanTakeover) return res.status(409).json({ error: '请先接管这个会话。' });
  const id = 'operator-' + (requestId || crypto.randomUUID());
  const content = '【人工坐席】' + sanitize(text.trim()).sanitized;
  const prior = session.messages.find(m => m.id === id);
  if (prior) {
    if (prior.text !== content) return res.status(409).json({ error: '回复内容已更改，请核对刚才的记录。' });
    return res.json({ session, message: prior });
  }
  return commitOperator(res, session, { id, role: 'assistant', text: content, timestamp: nowTimeStr() });
});

app.post('/api/cart/add', (req, res) => {
  const { sku, promoCode } = req.body || {};
  if (promoCode && promoCode !== COUPON) return res.status(400).json({ error: '优惠已变更，请重新询价' });
  const item = state.inventory.find((i) => i.sku === sku);
  if (!item) return res.status(404).json({ error: 'SKU not found' });
  if (promoCode && !canOffer(Math.round(item.price * 100), state.guardrails)) return res.status(403).json({ error: '折扣超过自主审批额度' });
  const finalPrice = item.price - (promoCode ? MEMBER_CENTS / 100 : 0);
  state.cart.unshift({
    id: 'ord-' + crypto.randomBytes(2).toString('hex'),
    sku: item.sku,
    name: item.name,
    originalPrice: item.price,
    finalPrice,
    promoCode: promoCode || null,
    addedAt: nowTimeStr(),
  });
  saveState();
  logEvent('Digital AI · Sales', `Added item to cart`, 'Cart Only');
  res.json({ cart: state.cart, analytics: state.analytics });
});

installBilling(app, { db: shop.db, state, persist, log: logEvent });
knowledge.install(app);
shop.studio(app);

app.post('/api/qrcodes', packages.create);

// Local still images and the actual media engine have separate lifecycles.
app.post('/api/avatars/select', async (req, res, next) => {
  const { mediaEngine } = req.body || {};
  if (mediaEngine !== undefined) {
    if (!['lite_avatar', 'lam_audio'].includes(mediaEngine)) return res.sendStatus(400);
    const status = await mediaCall('status', {}, 2000).catch(() => null);
    if (!status?.engines?.some(e => e.id === mediaEngine)) {
      return res.status(409).json({ error: '引擎暂不可用，请检查本机模型。' });
    }
    const previous = state.avatarRuntime.mediaEngine;
    state.avatarRuntime.mediaEngine = mediaEngine;
    try { persist(); } catch (e) { state.avatarRuntime.mediaEngine = previous; return next(e); }
    logEvent('Avatar Studio', 'WebRTC · ' + mediaEngine, 'Default updated');
    return res.json({ avatarRuntime: state.avatarRuntime, avatars: covers.listing() });
  }
  return covers.select(req, res);
});
app.post('/api/avatars/custom', covers.create);
app.post('/api/avatars/:id/revoke', covers.revoke);
app.post('/api/avatars/test-bridge', covers.probe);

// Connectors Ping Test
app.post('/api/connectors/:id/test', (req, res) => {
  const conn = state.connectors.find((c) => c.id === req.params.id);
  if (!conn) return res.status(404).json({ error: 'Connector not found' });
  conn.status = 'simulated';
  conn.lastTested = new Date().toISOString().slice(0, 16).replace('T', ' ');
  saveState();
  logEvent('Integrations Hub', '模拟测试 ' + conn.name, '未请求外部服务');
  res.json({ connector: conn, connectors: state.connectors, simulated:true, verified:false });
});

app.post('/api/settings', (req, res) => {
  const { guardrails, llmConfig } = req.body || {};
  if (llmConfig) {
    const endpoint = llmConfig.baseUrl || state.llmConfig.baseUrl;
    const normalized = URL.parse(endpoint);
    if (!normalized || normalized.username || normalized.password || normalized.search || normalized.hash ||
        (normalized.protocol !== 'https:' && !(normalized.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(normalized.hostname)))) {
      return res.status(400).json({ error: '模型地址需要使用 HTTPS 或本机回环地址，且不得包含密钥。' });
    }
    if (endpoint !== state.llmConfig.baseUrl) modelKey = '';
    if (typeof llmConfig.apiKey === 'string') modelKey = llmConfig.apiKey.trim();
    state.llmConfig = {
      enabled: Boolean(llmConfig.enabled && modelKey),
      baseUrl: endpoint, model: llmConfig.model || state.llmConfig.model,
    };
  }
  if (guardrails) state.guardrails = { ...state.guardrails, ...guardrails, piiRedaction: true, requireCitation: true };
  saveState();
  res.json({
    guardrails: state.guardrails,
    llmConfig: {
      enabled: state.llmConfig.enabled,
      baseUrl: state.llmConfig.baseUrl,
      model: state.llmConfig.model,
      hasKey: Boolean(modelKey),
    },
  });
});

app.use('/api', (_req, res) => res.status(404).json({ error: '未知接口' }));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.status === 503) return res.status(503).json({ error: '本机记录未保存，请检查存储后再试。' });
  const code = err.status === 413 ? 413 : err.status === 400 ? 400 : 500;
  res.status(code).json({ error: code === 413 ? '上传内容超限。PDF 不超过 15 MB。' : '无法处理本次请求。' });
});

// Serve production build if present
const distDir = path.resolve(__dirname, '../dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const host = process.env.LIVEX_HOST || '127.0.0.1';
export const server = app.listen(PORT, host, () => {
  if (process.env.LIVEX_SHOWROOM !== '1') console.log(`[Concourse] running at http://${host}:${server.address().port} (DB: ${DB_FILE})`);
});
