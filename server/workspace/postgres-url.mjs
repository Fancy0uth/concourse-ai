import { readFileSync } from 'node:fs';
import { check } from './base.mjs';

// Use the same parsed settings for migrations, application sessions, the
// maintenance lock, and the PG18 client tools. A URL query may only specify
// TLS verification, never a second host, identity or session options.
export function postgresTarget(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    check(false, 400, '请提供有效的 PostgreSQL 连接地址。');
  }
  const { protocol, hostname, port, username, password, pathname, searchParams } = parsed;
  const host = hostname.replace(/^\[|\]$/g, '');
  const db = decodeURIComponent(pathname.slice(1)),
    user = decodeURIComponent(username),
    secret = decodeURIComponent(password);
  check(
    ['postgresql:', 'postgres:'].includes(protocol) &&
      host &&
      /^[A-Za-z0-9_.-]+$/.test(db) &&
      /^[A-Za-z0-9_.-]+$/.test(user) &&
      secret &&
      !/[\n\r\0]/.test(secret) &&
      !parsed.hash &&
      port !== '0',
    400,
    '数据库连接需要明确的账号、密码、库名和主机。'
  );
  check(
    [...searchParams.keys()].every(
      (k) => ['sslmode', 'sslrootcert'].includes(k) && searchParams.getAll(k).length === 1
    ),
    400,
    '不支持此数据库连接参数。'
  );
  const local = ['127.0.0.1', '::1'].includes(host);
  const tls = searchParams.get('sslmode') || (local ? 'disable' : 'verify-full');
  check(tls === 'verify-full' || (local && tls === 'disable'), 400, '非回环数据库连接需要 verify-full TLS。');
  const root = searchParams.get('sslrootcert');
  check(
    tls === 'disable' ? !root : root && !/[\n\r\0]/.test(root),
    400,
    '验证 TLS 时请通过 sslrootcert 提供 CA 文件。'
  );
  return { host, db, user, secret, port: port || '5432', tls, root };
}

export function postgresOptions(target) {
  const { host, db, user, secret, port, tls, root } = target;
  return {
    host,
    port: Number(port),
    database: db,
    user,
    password: secret,
    ssl: tls === 'disable' ? false : { ca: readFileSync(root, 'utf8'), rejectUnauthorized: true },
  };
}
