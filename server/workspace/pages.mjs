import { check } from './base.mjs';

export function pageNumber(req, key = 'page') {
  const value = req.query[key] ?? '1';
  check(typeof value === 'string' && /^[1-9]\d{0,5}$/.test(value), 400, '请检查页码。');
  return Number(value);
}

// Only static, ordered queries are passed here. Fetch one extra record instead
// of counting every historic row on every inbox refresh.
export async function listPage(q, req, field, sql, values = [], limit = 100, key = 'page') {
  const number = pageNumber(req, key);
  const rows = await q.all(sql + ' LIMIT $' + (values.length + 1) + ' OFFSET $' + (values.length + 2), [
    ...values,
    limit + 1,
    limit * (number - 1),
  ]);
  return { [field]: rows.slice(0, limit), [key]: { number, more: rows.length > limit } };
}
