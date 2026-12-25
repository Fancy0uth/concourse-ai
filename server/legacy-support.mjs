import { handoffRequested, inquiryOnly } from './contact-intent.mjs';
import { createHash } from 'node:crypto';

const cam = 'WYZE-CAM-V4';
const pan = 'WYZE-CAM-PAN3';
const oldHash = 'ec8708e9d1d4efcef2b2870d576c359ea18cc06e4420bb6685fb780b2556c60b';

// Refresh only the unedited stock passage. Preserve local edits, visibility,
// withdrawals and deletions, and discard vectors made from the obsolete text.
export function refreshSample(docs, defaults) {
  const replacement = defaults.find((doc) => doc.id === 'kb-wyze-cam');
  return docs.map((doc) => {
    if (
      doc?.id !== 'kb-wyze-cam' ||
      doc.skuScope !== cam ||
      typeof doc.content !== 'string' ||
      createHash('sha256').update(doc.content).digest('hex') !== oldHash
    )
      return doc;
    const { chunks, model, index, fingerprint, ...rest } = doc;
    return {
      ...rest,
      title: doc.title === 'Wyze Cam v4 离线排障与配网手册' ? replacement.title : doc.title,
      content: replacement.content,
      sourceType: replacement.sourceType,
      updatedAt: replacement.updatedAt,
    };
  });
}

const setup =
  /离线|连不上|无法连接|红灯|配网|wi[-‑ ]?fi|offline|can(?:not|'t) connect|setup|ペアリング|オフライン|sin conexión/i;
const repair = /故障|报错|无法开机|售后|坏了|损坏|如何维修|无法启动|broken|malfunction|won't turn on/i;
const request =
  /(?:建|开|提交|发起|登记|申请|生成|创建|新建)[^。！？\n]{0,10}工单|建单|(?:open|raise|log|submit|file|create|make)\b.{0,18}\bticket\b|^escalate[. !]*$/i;
const ticket = /工单|转人工|人工客服|退款|投诉|\b(?:support ticket|zendesk|refund|escalate)\b/i;

function models(text) {
  const v4 = /wyze[\s-]*(?:cam[\s-]*)?v4\b|(?:^|\b)cam[\s-]*v4\b/i.test(text);
  const pan3 = /\bpan[\s-]*v?3\b/i.test(text);
  return { v4, pan3 };
}

export function matchesSample(text) {
  const { pan3 } = models(text);
  return !pan3 && !/\bv(?!4\b)\d+\b/i.test(text) && (setup.test(text) || text.trim() === '查看使用指引');
}

export function supportIntent(text, skuScope) {
  const query = text.normalize('NFKC').trim();
  const { v4, pan3 } = models(query);
  const identified = pan3 ? pan : v4 ? cam : undefined;
  const conflict = (pan3 && v4) || (skuScope && identified && identified !== skuScope);
  const sku = conflict ? undefined : skuScope || identified;
  const wants = request.test(query) || handoffRequested(query);
  const refused = inquiryOnly(query);
  return {
    sku,
    conflict: Boolean(conflict),
    needsGuide: setup.test(query) || repair.test(query),
    create: wants && !refused,
    inquiry: wants || ticket.test(query),
    refused,
  };
}
