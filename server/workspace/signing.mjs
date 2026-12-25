import { createHmac, timingSafeEqual } from 'node:crypto';

// Shared with the isolated partner lab. Sign the identity, timestamp and
// unmodified body. Logical event IDs are additionally committed in PostgreSQL.
export function namespace(master, org) {
  return createHmac('sha256', master)
    .update('partner/v1/' + org)
    .digest('hex');
}
export function sign(secret, scope, time, raw) {
  return createHmac('sha256', secret)
    .update(scope + '\n' + time + '\n')
    .update(raw)
    .digest('hex');
}
export function valid(secret, scope, time, raw, given) {
  if (!secret || !/^\d{10}$/.test(time || '') || !/^[a-f0-9]{64}$/.test(given || '')) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(time)) > 300) return false;
  return timingSafeEqual(Buffer.from(sign(secret, scope, time, raw), 'hex'), Buffer.from(given, 'hex'));
}
export const unix = () => String(Math.floor(Date.now() / 1000));
