/** Conservative synchronous filter for unstructured conversation and knowledge text.
 * It does not replace human review or touch login/transaction identifier columns. */
const delimiter = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu;
const canonical = (value) =>
  value.replace(delimiter, '').replace(/[^，。！？；：、]+/gu, (p) => p.normalize('NFKC'));
const patterns = [
  [
    'SECRET',
    /(?:Bearer\s+[\w.~-]{8,}|(?:sk|rk)_(?:live|test)_[a-z0-9]+|(?:sk-|whsec_|ghp_|github_pat_)[a-z0-9_-]{10,}|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,})/gi,
  ],
  [
    'SECRET',
    /(?:api[_ -]?key|password|passcode|secret|access[_ -]?token|\btoken|登录密码|支付密码|口令密钥|访问令牌|密钥|密码|验证码|动态码|安全码)\s*(?:[:：=]|是(?!否)|为)\s*(?!\[已脱敏)[^\s，。,；;!?！？]{1,500}/gi,
  ],
  [
    'ID_CARD',
    /(?<!\d)[1-9]\d{5}[- ]?(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[- ]?\d{3}[\dXx](?!\d)/g,
  ],
  [
    'DOCUMENT',
    /(?:护照|身份证|通行证|证件|驾照|passport)(?:号码|编号|号|number|no\.)?\s*(?:[:：=]|是(?!否)|为)?\s*(?=[A-Z\d-]{0,15}\d)[A-Z\d-]{6,24}(?![A-Z\d])/gi,
  ],
  ['EMAIL', /(?<![A-Z0-9._%+-])[A-Z0-9._%+-]{1,96}@[A-Z0-9.-]{1,190}\.[A-Z]{2,24}/gi],
  [
    'PHONE',
    /(?<!\d)(?:\+?86[ .-]?)?1[3-9]\d[ .-]?\d{4}[ .-]?\d{4}(?!\d)|(?<!\d)(?:\+?1[ .-]?)?\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}(?!\d)/g,
  ],
  [
    'PHONE',
    /(?<!\d)(?:\+?86[- ]?)?\(?0\d{2,3}\)?[- ]\d{3,4}[- ]?\d{4}(?!\d)|(?<!\d)\+[1-9]\d{0,2}(?:[ .()-]*\d){7,12}(?!\d)/g,
  ],
  ['PHONE', /[一幺] ?[三四五六七八九](?:[ ]{0,2}[零〇一二三四五六七八九幺两]){9}/g],
  [
    'PHONE',
    /(?:联系电话|电话号码|手机号码|联系方式|座机|电话|手机|tel|mobile|phone)\s*(?:[:：=]|是(?!否)|为)?\s*\+?\(?\d(?:[ ()-]*\d){6,14}(?!\d)/gi,
  ],
  ['CARD', /(?<!\d)\d(?:[ -]?\d){12,18}[Xx]?(?!\d)/g],
  [
    'ADDRESS',
    /(?:收货地址|寄送地址|收件地址|详细地址|家庭住址|住址|家庭地址|通信地址|通讯地址|邮寄地址|配送地址|shipping address|billing address)\s*(?:[:：=]|是(?!否)|为)\s*(?!\[已脱敏)[^。;；\n!！?？]{4,200}/gi,
  ],
  [
    'NAME',
    /(?:收件人|收货人|姓名|联系人|真实姓名|full name)\s*(?:[:：=]|是(?!否)|为)\s*(?:[\p{Script=Han}·]{2,12}|[A-Za-z.'-]+(?: [A-Za-z.'-]+){0,4})/giu,
  ],
];

export function redact(raw) {
  const redactions = [];
  let sanitized = canonical(raw);
  for (const [type, pattern] of patterns) {
    sanitized = sanitized.replace(pattern, (match) => {
      redactions.push({ type, originalLength: match.length });
      return '[已脱敏:' + type + ']';
    });
  }
  return { sanitized, redactions };
}

export function fundsGuard(value) {
  const text = canonical(value).replace(/[ ,，、：:\s]/g, '');
  const payout =
    /(?:退款|退还|退给|退回|赔付|退款给|申请退|返现|退[我你他她]|退(?=[一二三四五六七八九十百千万\d])|退费|减免|refund)(?:金额|人民币|为|给|我|你|您|客户|用户|现金|约|me|CNY|USD|RMB|元|[$¥€£]){0,8}(?:\d|[零一二两三四五六七八九十百千万])/i;
  const discount =
    /(?:折扣|优惠|减免|discount)(?:为|比例|约)?(?:\d+(?:\.\d+)?%|百分之[零一二两三四五六七八九十百\d]+)|[一二两三四五六七八九零\d]{1,3}(?:\.\d)?折|\d+(?:\.\d+)?%off/i;
  const promise =
    /(?:已|承诺|保证|同意|直接|立即|马上|全额|部分|确认)(?:为您|给您|办理|原路|进行|申请|立即|全额|部分|自动){0,6}(?:退款|返现|退费|赔付)|(?:退款|返现|赔付)(?:已到账|成功|已办理|已批准)/;
  const reverse =
    /[\d零一二两三四五六七八九十百千万]+(?:元|块钱?|人民币|美元|CNY|USD|%)(?:的)?(?:退款|赔付|返现|折扣|减免|优惠|refund|discount)/i;
  if (payout.test(text) || discount.test(text) || promise.test(text) || reverse.test(text)) {
    return { reason: '涉及资金操作，请由授权人员核对订单和政策。对话不会直接退款或修改账单。' };
  }
  return null;
}
