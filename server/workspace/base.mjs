import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const token = (n = 32) => randomBytes(n).toString('base64url');
export const digest = (value) => createHash('sha256').update(value).digest('hex');
export const same = (a, b) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
export class Problem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export function check(condition, status = 400, message = '请核对输入。') {
  if (!condition) throw new Problem(status, message);
}
export const route = (handler) => (req, res, next) =>
  Promise.resolve()
    .then(() => handler(req, res))
    .catch(next);
export function str(value, max = 200, min = 1) {
  check(
    typeof value === 'string' && !value.includes('\x00') && value.trim().length >= min && value.length <= max
  );
  return value.trim();
}
export const uuid = (value) => {
  check(
    typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value),
    400,
    '编号不正确。'
  );
  return value;
};
export const pick = (value, options) => {
  check(options.includes(value), 400, '选项不受支持。');
  return value;
};
export const integer = (n, min, max) => {
  check(Number.isSafeInteger(n) && n >= min && n <= max, 400, '数字超出可用范围。');
  return n;
};
import { redact } from './privacy.mjs';
export { redact, fundsGuard } from './privacy.mjs';
export const clean = (value, max, min) => redact(str(value, max, min)).sanitized;

export function venueCode(value) {
  const code = str(value, 40);
  check(/^[A-Za-z0-9_-]+$/.test(code), 400, '场馆编号限字母、数字、下划线或短横。');
  return code;
}

export const rights = Object.freeze({
  admin: [
    'manage',
    'publish',
    'review',
    'inbox',
    'support',
    'knowledge',
    'catalog',
    'report',
    'integrate',
    'audit',
    'staff',
    'billing',
  ],
  ops: ['publish', 'inbox', 'support', 'knowledge', 'catalog', 'report', 'integrate', 'staff', 'billing'],
  agent: ['inbox', 'support', 'staff'],
  employee: ['staff'],
  auditor: ['audit', 'report'],
});
export const can = (role, action) => !!rights[role]?.includes(action);
export const channels = ['web', 'widget', 'app', 'message', 'phone', 'employee', 'kiosk', 'qr'];
export const agents = ['discovery', 'sales', 'support', 'retention', 'phone', 'hr'];
export const toolsAllowed = [
  'catalog',
  'checkout',
  'ticket',
  'subscription',
  'appointment',
  'hr',
  'warranty',
  'hkTravel',
];

export function limiter(ceiling, ms) {
  const counts = new Map();
  setInterval(() => {
    for (const [key, item] of counts) if (item.expires <= Date.now()) counts.delete(key);
  }, ms).unref();
  return (key) => {
    const now = Date.now();
    let row = counts.get(key);
    if (!row || row.expires <= now) counts.set(key, (row = { attempts: 0, expires: now + ms }));
    check(++row.attempts <= ceiling, 429, '操作过于频繁，稍后再试。');
  };
}
