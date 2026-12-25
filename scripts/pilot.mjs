// Local trial only: no admin shutdown route and no changes to the main data dir.
import { existsSync, readFileSync, writeFileSync, watchFile, unwatchFile } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { project, runtime } from './runtime.mjs';

const dir = join(runtime, 'pilot-data');
const control = join(dir, '.local-demo');
const host = '127.0.0.1';
const port = 3111;
const url = 'http://' + host + ':' + port;
const id = randomUUID();
let seed = false;

function readControl() {
  try { return readFileSync(control, 'utf8'); } catch { return ''; }
}

export async function configure(stop) {
  if (stop) {
    const active = readControl().match(/^running ([a-f0-9-]{36})$/);
    if (!active) { console.log('当前没有运行中的本地试用实例。'); process.exit(0); }
    await writeFile(control, 'stop ' + active[1]);
    for (let t = 0; t < 50; t++) {
      await sleep(150);
      if (readControl() === 'stopped ' + active[1]) { console.log('试用服务已停止。'); process.exit(0); }
    }
    throw Error('未收到试用进程的停止回执。请检查原终端。');
  }
  if (!existsSync(join(project, 'dist/index.html'))) throw Error('请先执行 npm run build。');
  const probe = createServer();
  try {
    probe.listen(port, host);
    await once(probe, 'listening');
  } catch {
    throw Error(url + ' 已有服务，请先确认试用实例是否正在运行。');
  }
  await new Promise(resolve => probe.close(resolve));
  await mkdir(dir, { recursive: true });
  seed = !existsSync(join(dir, 'livex-db.json')) && !existsSync(join(dir, 'livex-sandbox.sqlite'));
  Object.assign(process.env, { LIVEX_DATA_DIR: dir, LIVEX_HOST: host, LIVEX_PUBLIC_ONLY: '0', PORT: String(port) });
}

export async function prepare(server) {
  if (!server.listening) await once(server, 'listening');
  writeFileSync(control, 'running ' + id);
  process.once('exit', () => {
    if (readControl().endsWith(id)) {
      try { writeFileSync(control, 'stopped ' + id); } catch { /* already exiting */ }
    }
  });
  watchFile(control, { interval: 400, persistent: false }, () => {
    if (readControl() !== 'stop ' + id) return;
    unwatchFile(control);
    server.close();
    server.closeAllConnections();
    // Allow the JSON debounce and normal launcher shutdown to finish.
    setTimeout(() => process.emit('SIGTERM'), 350);
  });
  if (seed) {
    try {
      const path = join(project, 'docs/samples/T2-guide.pdf');
      const params = new URLSearchParams({ title: 'T2 旅客服务手册', venue: 'T2', audience: 'public' });
      const response = await fetch(url + '/api/kb/pdf?' + params, {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/pdf' },
        body: await readFile(path), signal: AbortSignal.timeout(45000),
      });
      if (!response.ok) throw Error('HTTP ' + response.status);
      const { item } = await response.json();
      console.log('已发布示例手册', item.pageCount, '页，索引', item.index, 'OCR 页', item.ocrPages);
      if (!item.ocrPages?.includes(4)) console.warn('扫描页未被识别，请检查 OCR 后手动重新上传。');
    } catch (err) {
      console.warn('手册未导入，请在 Agent Studio 上传 docs/samples/T2-guide.pdf。', err.message);
    }
  }
  console.log('大屏 ' + url + '/?kiosk  工作台 ' + url + '/  仅供本机测试，停止用 npm run demo:stop。');
}
