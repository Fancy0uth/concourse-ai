// Manual, local-only supplement to test:m4. Never start production services,
// read deployment credentials, write to project data, or include public API checks.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { checks } from './parity-steps.mjs';
import { project, runtime, python } from './runtime.mjs';

const { scripts } = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'));
const steps = checks.map(([key, , ...command]) => [key, ...command]);
const selected = new Set(process.argv.slice(2));
if (selected.size === 1 && selected.has('--list')) {
  for (const [name, command, ...args] of steps) console.log(name, '·', command, ...args);
  process.exit(0);
}
for (const name of selected)
  if (!steps.some(([key]) => key === name)) throw Error('未知专项，请先运行 npm run test:parity -- --list。');
const chosen = steps.filter(([name]) => !selected.size || selected.has(name));
if (!process.env.LIVEX_EVIDENCE) throw Error('请先指定外置的 LIVEX_EVIDENCE 证据目录。');
if (!existsSync(join(project, 'dist', 'index.html'))) throw Error('请先执行 npm run build。');
if (
  chosen.some(([k]) => ['footwear', 'garment', 'outerwear'].includes(k)) &&
  !existsSync(process.env.LIVEX_POSE_FIXTURE || '')
)
  throw Error('请将 LIVEX_POSE_FIXTURE 指向已获准的单人测试图。');
const evidence = resolve(process.env.LIVEX_EVIDENCE);
function external(folder) {
  const rel = relative(project, folder);
  return isAbsolute(rel) || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\');
}
if (!external(evidence)) throw Error('证据需保存在项目目录外。');
await mkdir(evidence, { recursive: true });
if (!external(await realpath(evidence))) throw Error('请使用独立的外置证据目录。');
const report = {
  node: process.version,
  started: new Date().toISOString(),
  expected: chosen.length,
  requireLayers: process.env.LIVEX_REQUIRE_LAYERS === '1',
  requireFittingGPU: process.env.LIVEX_FIT_GPU === '1',
  steps: [],
};
const path = join(evidence, selected.size ? 'special-subset.json' : 'special-suite.json');
const save = () => writeFile(path, JSON.stringify(report, null, 2));
await save();

async function run(key, command, ...options) {
  const [runner, file, ...args] = (scripts[command] || command).split(' ');
  const root = key.includes('/') ? join(evidence, key.split('/')[0]) : evidence;
  await mkdir(root, { recursive: true });
  if (!external(await realpath(root))) throw Error('测试输出路径必须在项目目录外。');
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) =>
        !/^LIVEX_/i.test(k) ||
        /^LIVEX_(PG_BIN|OPENSSL|TEST_VOICE|POSE_FIXTURE|REQUIRE_LAYERS|TEST_TURN|INTERPRETER_ENGINE|INTERPRETER_DEVICE)$/i.test(
          k
        )
    )
  );
  const py = runner === 'python';
  if ((!py && runner !== 'node') || !/^scripts\/[\w-]+\.(mjs|py)$/.test(file))
    throw Error('不支持的专项命令。');
  const child = spawn(
    py ? python : process.execPath,
    [py ? join(project, file) : file, ...args, ...options],
    {
      cwd: py ? runtime : project,
      env: {
        ...env,
        ...(report.requireFittingGPU && ['garment','footwear','outerwear'].includes(key)
          ? { LIVEX_FIT_GPU: '1' } : {}),
        ...Object.fromEntries(['LIVEX_DEVICE','LIVEX_TTS_DEVICE']
          .filter(name => ['cpu','cuda'].includes(process.env[name]))
          .map(name => [name, process.env[name]])),
        LIVEX_RUNTIME: runtime,
        LIVEX_PYTHON: python,
        LIVEX_EVIDENCE: root,
        PYTHONUTF8: '1',
        PYTHONDONTWRITEBYTECODE: '1',
      },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', (s) => {
    stdout += s;
    process.stdout.write(s);
  });
  child.stderr.pipe(process.stderr, { end: false });
  const code = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  if (code === 0) await writeFile(join(evidence, key + '.log'), stdout.trim() ? stdout : key + ' · exit 0\n');
  return code;
}

for (const step of chosen) {
  const [key] = step;
  console.log('\n[专项]', key);
  const start = performance.now();
  let passed = false;
  try {
    passed = (await run(...step)) === 0;
  } catch (e) {
    console.error(e.message);
  }
  report.steps.push({ key, ms: Math.round(performance.now() - start), passed });
  await save();
}
report.finished = new Date().toISOString();
report.passed = report.steps.filter((s) => s.passed).length;
await save();
console.log('[专项]', report.passed + '/' + chosen.length);
if (report.passed !== chosen.length) process.exitCode = 1;
