import { randomUUID } from 'node:crypto';

export const GUIDE_SKU = 'T2-GUIDE';
function updateSampleGuide(tag) {
  // Keep the public asset id and measured counters. A modified shelf,
  // batch, title or SKU is not the original fixture and stays untouched.
  if (
    tag?.id === 'qr-boarding-pass' &&
    tag.sku === 'UA858-B12' &&
    tag.batch === 'TERMINAL-T2' &&
    tag.title === '登机牌 / 航站楼立牌 QR Connect'
  ) {
    tag.sku = GUIDE_SKU;
  }
}

const fail = (res, status, message) => res.status(status).json({ error: message });
const saveError = (res) => fail(res, 503, '本机记录未保存，请检查存储后重试。');

// Counts in old demo exports include pre-populated scans. There is no
// trustworthy way to infer how many were real by subtracting a constant.
export function preparePilotMetrics(state) {
  for (const visit of Object.values(state.visits || {})) {
    if (visit?.kind === 'product' && visit.product?.guide) updateSampleGuide(visit.product);
  }
  for (const tag of state.qrCodes) {
    updateSampleGuide(tag);
    if (tag.scanOrigin !== 'measured') {
      (state.previousPackageMetrics ??= []).push({
        id: tag.id,
        scans: tag.scans,
        selfResolvedRate: tag.selfResolvedRate,
      });
      for (const v of Object.values(state.visits || {})) {
        if (v.kind === 'product' && v.product?.id === tag.id) v.session.previousPackage = true;
      }
      tag.scans = 0;
      tag.outcomes = { resolved: 0, assistance: 0 };
      tag.scanOrigin = 'measured';
    }
    delete tag.selfResolvedRate;
    if (
      tag.id === 'qr-wyze-box' &&
      tag.subtitle === '开箱扫码直连配网与 2 分钟排障助手（自动绑定 SKU 说明书）'
    )
      tag.subtitle = '打开型号对应的手册，了解应用配网与排障步骤';
    if (tag.id === 'qr-boarding-pass' && tag.subtitle === '扫码获取登机口实时步行路线、排队时长与贵宾室指引')
      tag.subtitle = '演示航站楼的登机口与服务设施指引，实际情况请核对现场公告';
  }
  // Preserve the exact built-in fixtures outside current metrics. A user's
  // own item with an edited question or subject is left alone.
  for (const ticket of state.tickets) {
    if (
      (ticket.id === 'ZD-4081' && ticket.subject === 'Wyze Cam v4 夜间红外切换异常咨询') ||
      (ticket.id === 'ZD-4082' && ticket.subject === '企业批量采购 12 台门禁摄像头发票开具')
    )
      ticket.sample = true;
  }
  for (const entry of state.hrRequests) {
    if (entry.id === 'HR-2041' && entry.employee === '张明（产品研发部）') entry.sample = true;
  }
  state.knowledgeGaps = state.knowledgeGaps.filter((g) => {
    if (
      (g.id === 'gap-1' && g.query === '宠物托运箱在 T2 哪个柜台办理？') ||
      (g.id === 'gap-2' && g.query === '支持开具增值税专票并合并多笔订单吗？')
    ) {
      (state.previousSampleGaps ??= []).push(g);
      return false;
    }
    return true;
  });
}

export function packageActions({ state, persist, notify, sanitize }) {
  const text = (value, max) => {
    if (typeof value !== 'string' || value.length > max) return '';
    return sanitize(value.trim()).sanitized;
  };
  function create(req, res) {
    const data = req.body || {};
    const sku = text(data.sku, 80).toUpperCase(),
      title = text(data.title, 120);
    const batch = text(data.batch, 80);
    if (!sku || !title || !batch) return fail(res, 400, '请填写 SKU、批次与标题，并检查字段长度。');
    const item = {
      id: 'qr-' + randomUUID(),
      sku,
      batch,
      title,
      subtitle: text(data.subtitle, 250) || '可查询对应型号的已发布资料',
      badge: text(data.badge, 40) || '自定义实物码',
      starterPrompt: text(data.starterPrompt, 500) || '请介绍 ' + sku + ' 的使用指引与常见排障。',
      scans: 0,
      scanOrigin: 'measured',
      outcomes: { resolved: 0, assistance: 0 },
    };
    const qrCodes = [item, ...state.qrCodes];
    try {
      persist({ ...state, qrCodes });
    } catch {
      return saveError(res);
    }
    state.qrCodes = qrCodes;
    notify();
    res.json({ item, qrCodes });
  }

  // Mounted only in the pilot, after installVisits has authenticated the
  // bearer and resolved the current visit. The caller cannot pick a tag.
  function feedback(req, res) {
    const { visit: v } = res.locals;
    if (v?.kind !== 'product' || !v.product || v.session.previousPackage)
      return fail(res, 403, '请重新打开包装码提交反馈。');
    const tag = state.qrCodes.find((a) => a.id === v.product.id && !a.disabled);
    if (!tag) return fail(res, 410, '包装码当前不可用。');
    const { outcome, replyId } = req.body || {};
    const s = v.session;
    if (!['resolved', 'assistance'].includes(outcome) || typeof replyId !== 'string')
      return fail(res, 400, '请明确选择解决结果。');
    if (s.productOutcome) {
      if (s.productOutcome.outcome !== outcome || s.productOutcome.replyId !== replyId)
        return fail(res, 409, '本次访问已经提交反馈，请刷新查看记录。');
      return res.json(s.productOutcome);
    }
    const last = s.messages.at(-1),
      question = s.messages.at(-2);
    if (!last || last.role !== 'assistant' || question?.role !== 'user' || last.id !== replyId)
      return fail(res, 409, '请先提问，并针对最新回复提交反馈。');
    const ticket =
      outcome === 'assistance'
        ? {
            id: 'LOCAL-' + randomUUID().slice(0, 12),
            status: 'open',
            priority: 'normal',
            channel: 'QR Connect',
            subject:
              '[' + tag.sku + ' / ' + tag.batch + '] ' + sanitize(question.text).sanitized.slice(0, 80),
            createdAt: new Date().toISOString(),
            resolvedBy: '本机待处理',
          }
        : null;
    const record = { outcome, replyId, ...(ticket ? { ticketId: ticket.id } : {}) };
    const previous = tag.outcomes;
    tag.outcomes = { ...previous, [outcome]: previous[outcome] + 1 };
    s.productOutcome = record;
    const tickets = ticket ? [ticket, ...state.tickets] : state.tickets;
    try {
      persist({ ...state, tickets });
    } catch {
      tag.outcomes = previous;
      delete s.productOutcome;
      return saveError(res);
    }
    state.tickets = tickets;
    notify();
    res.json(record);
  }
  return { create, feedback };
}
