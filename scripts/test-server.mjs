import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { project, python, runtime } from './runtime.mjs';
import { existsSync } from 'node:fs';

export { runtime, python };
export const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(f => existsSync(f));

export async function runPython(args, cwd = project) {
  const child = spawn(python, args, { env: { ...process.env, PYTHONUTF8: '1' }, stdio: 'inherit', windowsHide: true, cwd });
  const [code] = await once(child, 'exit');
  assert.equal(code, 0, args[0]);
}

export async function testServer() {
  const dir = await mkdtemp(join(tmpdir(), 'livex-m23-'));
  let server, base;
  async function start(overrides = {}) {
    server = spawn(process.execPath, ['server/index.mjs'], {
      env: { ...process.env, LIVEX_RUNTIME: runtime, LIVEX_PUBLIC_ONLY: '0', ...overrides, LIVEX_HOST: '127.0.0.1', LIVEX_DATA_DIR: dir, PORT: '0' },
      cwd: project, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    });
    const [log] = await Promise.race([once(server.stdout, 'data'), once(server, 'exit').then(() => { throw Error('Cannot start test server'); })]);
    base = String(log).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    server.stdout.resume();
  }
  async function stop() {
    if (server?.exitCode === null && !server.killed) {
      const done = once(server, 'exit');
      server.kill();
      await done;
    }
  }
  async function api(endpoint, body, { key, status = 200, method, type = 'application/json' } = {}) {
    const r = await fetch(base + '/api/' + endpoint, {
      method: method || (body === undefined ? 'GET' : 'POST'),
      headers: { 'Content-Type': type, ...(key && { Authorization: 'Bearer ' + key }) },
      body: body === undefined ? undefined : type === 'application/json' ? JSON.stringify(body) : body,
      signal: AbortSignal.timeout(45000),
    });
    const payload = await r.text();
    assert.equal(r.status, status, endpoint.split('?')[0] + ' ' + r.status + ' ' + payload.slice(0, 260));
    return payload && r.headers.get('content-type')?.includes('application/json') ? JSON.parse(payload) : payload;
  }
  return {
    dir, start, stop, api, get base() { return base; },
    async close() {
      await stop();
      if (dirname(dir) === tmpdir() && dir.startsWith(join(tmpdir(), 'livex-m23-'))) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    },
  };
}
