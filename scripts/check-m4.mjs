import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { project, runtime } from './runtime.mjs';
import { hasTryton } from './tryton-lab.mjs';

const suites = [
  'identity',
  'catalog',
  'spaces',
  'branches',
  'venue',
  'offline',
  'privacy',
  'knowledge',
  'expert',
  'help',
  'history',
  'crm',
  'optin',
  'retention',
  'channels',
  'mobile',
  'physical',
  'governance',
  'connections',
  'providers',
  'merchants',
  'directory',
  'erp',
  'phone',
  'portraits',
  'recovery',
  'cli',
  'edge',
  'pages',
  'load',
  'browser',
  'cover-browser',
  'field',
  'entry',
];
const selected = process.argv.slice(2);
if (selected.some((k) => !suites.includes(k))) throw Error('Unknown check. Choose from ' + suites.join(', '));
const chosen = selected.length ? [...new Set(selected)] : suites;
if (!existsSync(join(project, 'dist', 'index.html'))) throw Error('Run npm run build first.');
if (!selected.length && (!hasTryton() || !existsSync(join(runtime, 'issues', 'gitea-1.27.3.exe'))))
  throw Error('Run npm run setup:m4 before the full local integration suite.');
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([k]) => !/^LIVEX_/i.test(k) || /^LIVEX_(?:EVIDENCE|PG_BIN|OPENSSL|PYTHON|RUNTIME|KEEP_FIXTURE)$/i.test(k)
  )
);
const evidence = env.LIVEX_EVIDENCE;
if (evidence) await mkdir(evidence, { recursive: true });
const result = { node: process.version, started: new Date().toISOString(), suites: [] };
const saveResult = async () => {
  if (evidence)
    await writeFile(
      join(evidence, selected.length ? 'subset.json' : 'suite.json'),
      JSON.stringify(result, null, 2)
    );
};
await saveResult();
for (const key of chosen) {
  const started = performance.now();
  console.log('\n[M4] ' + key);
  const proc = spawn(process.execPath, ['scripts/check-m4-' + key + '.mjs'], {
    cwd: project,
    windowsHide: true,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    out += chunk;
    process.stdout.write(chunk);
  });
  proc.stderr.pipe(process.stderr, { end: false });
  const [code] = await once(proc, 'close');
  const ms = Math.round(performance.now() - started);
  result.suites.push({ key, ms, passed: code === 0 });
  await saveResult();
  if (code !== 0) {
    process.exitCode = code || 1;
    break;
  }
  if (evidence) await writeFile(join(evidence, key + '.log'), out);
}
result.finished = new Date().toISOString();
result.passed = result.suites.filter((s) => s.passed).length;
await saveResult();
console.log(
  '[M4] ' +
    result.passed +
    '/' +
    chosen.length +
    ' isolated suites passed. Live media is tested by npm run test:m4:live.'
);
