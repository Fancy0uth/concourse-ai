import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { randomBytes, createHmac } from 'node:crypto';
import { createInterface } from 'node:readline';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { project, python, runtime } from './runtime.mjs';

const location = dirname(fileURLToPath(import.meta.url));
const win = process.platform === 'win32';
const env = join(runtime, 'caldav-venv');
const executable = join(env, win ? 'Scripts/python.exe' : 'bin/python');
const installArgs = [
  '-m',
  'pip',
  '--isolated',
  '--disable-pip-version-check',
  'install',
  '--only-binary=:all:',
  '--require-hashes',
  '--index-url',
  'https://pypi.org/simple',
  '-r',
  join(location, 'calendar-requirements.txt'),
];
const release = '3.9.3';
export function hasCalendar() {
  if (!existsSync(executable)) return false;
  const check = spawnSync(
    executable,
    [
      '-I',
      '-c',
      "import radicale, bcrypt; from importlib.metadata import version; print(version('radicale'))",
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 10000 }
  );
  return check.status === 0 && check.stdout.trim() === release;
}

function setup() {
  if (!win || process.arch !== 'x64')
    throw Error('此锁文件用于 Windows x64。其他系统可在隔离环境中独立配置 CalDAV。');
  if (resolve(env).startsWith(resolve(project) + (win ? '\\' : '/')))
    throw Error('请先设置项目外的 LIVEX_RUNTIME。');
  function execute(file, args) {
    const child = spawnSync(file, args, { stdio: 'inherit', windowsHide: true });
    if (child.status !== 0) throw Error('日历运行环境未安装完成。');
  }
  if (!existsSync(executable)) execute(python, ['-I', '-m', 'venv', env]);
  execute(executable, installArgs);
  execute(executable, ['-m', 'pip', 'check']);
  if (!hasCalendar()) throw Error('日历版本未通过校验。');
  console.log('Radicale ' + release + ' 已安装。只在本机实验环境启动。');
}

export async function calendarLab(home) {
  const master = randomBytes(32);
  const child = spawn(
    executable,
    ['-I', '-B', '-u', join(location, 'calendar-server.py'), join(home, 'radicale')],
    {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: Object.fromEntries(
        [
          'SystemRoot',
          'SYSTEMROOT',
          'PATH',
          'TEMP',
          'TMP',
          'HOME',
          'USERPROFILE',
          'WINDIR',
          'APPDATA',
          'LOCALAPPDATA',
        ]
          .filter((k) => process.env[k])
          .map((k) => [k, process.env[k]])
      ),
    }
  );
  const lines = createInterface({ input: child.stdout });
  const pending = new Map(),
    initialized = new Set();
  const lost = () => {
    for (const wait of pending.values()) wait.reject();
    pending.clear();
    initialized.clear();
  };
  child.on('error', lost);
  child.on('exit', lost);
  child.stdin.on('error', lost);
  const waitFor = (key) =>
    new Promise((resolve, reject) => {
      const clear = () => {
        clearTimeout(timeout);
        pending.delete(key);
      };
      const fail = () => {
        clear();
        reject(Error('本机日历暂时不可用。'));
      };
      const timeout = setTimeout(fail, 15000);
      pending.set(key, {
        resolve(data) {
          clear();
          resolve(data);
        },
        reject: fail,
      });
    });
  lines.on('line', (line) => {
    try {
      const data = JSON.parse(line);
      pending.get(data.account || 'startup')?.resolve(data);
    } catch {
      lost();
    }
  });
  let stopping;
  function stop() {
    if (stopping) return stopping;
    stopping = (async () => {
      lines.close();
      lost();
      if (child.exitCode !== null || child.signalCode || !child.pid) return;
      const done = once(child, 'exit').catch(() => {});
      const timer = setTimeout(() => child.kill(), 4000);
      child.stdin.end();
      try {
        await done;
      } finally {
        clearTimeout(timer);
      }
    })();
    return stopping;
  }
  let port;
  try {
    ({ port } = await waitFor('startup'));
    if (!Number.isInteger(port) || port <= 1024 || port > 65535) throw Error('日历端口无效。');
  } catch (e) {
    await stop();
    throw e;
  }
  const registering = new Map();
  function forTenant(org) {
    if (!/^[a-f0-9-]{36}$/.test(org)) throw Error('日历需要有效的空间编号。');
    const secret = createHmac('sha256', master).update(org).digest('hex');
    async function account() {
      if (stopping || child.exitCode !== null || child.signalCode) throw Error('日历服务已断开。');
      if (initialized.has(org)) return;
      if (registering.has(org)) return registering.get(org);
      const done = waitFor(org)
        .then(() => {
          initialized.add(org);
        })
        .finally(() => registering.delete(org));
      registering.set(org, done);
      child.stdin.write(JSON.stringify({ account: org, password: secret }) + '\n');
      return done;
    }
    return {
      origin: 'http://127.0.0.1:' + port,
      secret,
      account: org,
      calendarPath: '/' + org + '/appointments/',
      register: account,
    };
  }
  return { forTenant, stop };
}
if (process.argv.includes('--setup-calendar') && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  setup();
