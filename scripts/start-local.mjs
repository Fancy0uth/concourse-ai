// This profile is deliberately separate from imported stores, model servers and M4.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const home = join(project, '.runtime');
const profile = process.env.CONCOURSE_PROFILE || 'showroom';
if (!/^[a-z][a-z0-9-]{0,62}$/.test(profile)) throw Error('Invalid CONCOURSE_PROFILE');
const profiles = join(home, 'showrooms');
const dir = join(profiles, profile);
const port = Number(process.env.PORT ?? 3190);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('Invalid port');
if (!existsSync(join(project, 'dist/index.html'))) throw Error('请先执行 npm run build，或直接使用 npm run quickstart。');

for (const key of Object.keys(process.env)) {
  if (/^LIVEX_/i.test(key)) delete process.env[key];
}
Object.assign(process.env, {
  PORT: String(port), LIVEX_DATA_DIR: dir, LIVEX_RUNTIME: home,
  LIVEX_HOST: '127.0.0.1', LIVEX_SHOWROOM: '1', LIVEX_AIRPORT_DATA: '0',
});
for (const location of [home, profiles, dir]) {
  mkdirSync(location, { recursive: true, mode: 0o700 });
  if (resolve(realpathSync.native(location)) !== location) throw Error('Do not link the local data directory.');
}
// SQLite releases this lock if the process crashes. Two ports must never write
// the same JSON file, even during first launch.
const lock = new DatabaseSync(join(dir, 'profile.sqlite'));
try {
  lock.exec('BEGIN EXCLUSIVE');
} catch {
  lock.close();
  throw Error('已有实例在使用这个演示目录。请先关闭它或选择另一个 CONCOURSE_PROFILE。');
}
const db = join(dir, 'livex-db.json');
if (!existsSync(db)) {
  if (existsSync(join(dir, 'livex-sandbox.sqlite'))) throw Error('演示目录缺少配套的 JSON，请选择全新的档案名称。');
  const { createDefaultState } = await import('../server/seed.mjs');
  const { sampleManual } = await import('./sample-manual.mjs');
  const state = createDefaultState();
  state.knowledgeBase.unshift(await sampleManual());
  writeFileSync(db, JSON.stringify(state, null, 2), { flag: 'wx', mode: 0o600 });
}
const { server } = await import('../server/index.mjs');
if (!server.listening) await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
console.log('Concourse AI · 文字体验，示例库存，沙盒交易');
console.log('航站大屏  ' + base + '/?kiosk');
console.log('本机后台  ' + base + '/');
console.log('示例手册提供 3 页文字。第 4 页扫描件需另启 OCR 并重新导入。按 Ctrl+C 停止。');
process.send?.({ ready: true, base });
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  server.close(() => {
    // Let the existing server finish pending debounced persistence.
    setTimeout(() => {
      lock.close();
      process.disconnect?.();
    }, 450);
  });
  server.closeAllConnections();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
if (process.send) process.on('message', (message) => { if (message === 'stop') stop(); });
