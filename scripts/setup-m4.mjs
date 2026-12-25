import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { python, runtime, project } from './runtime.mjs';
import { envDir, interpreter, createTemplate } from './tryton-lab.mjs';

function run(program, args) {
  const child = spawnSync(program, args, { cwd: project, stdio: 'inherit', windowsHide: true });
  if (child.error || child.status !== 0) throw Error('本机实验环境安装失败。需要 Python 3.11、curl.exe 和 uv。');
}
const base = process.env.LIVEX_TRYTON_PYTHON || (existsSync(python) ? python : 'python');
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('本机服务包适用于 Windows x64。');
if (process.argv.includes('--pg-tools')) {
  run(base, ['scripts/install-pg-tools.py', runtime]);
  process.exit(0);
}
run(base, ['scripts/install-issues.py', runtime]);
if (!existsSync(interpreter)) run('uv', ['venv', '--python', base, envDir]);
run(interpreter, [
  '-c',
  'import sys; assert sys.version_info[:2] == (3, 11), "Use LIVEX_TRYTON_PYTHON with Python 3.11"',
]);
run('uv', [
  'pip',
  'install',
  '--python',
  interpreter,
  '--require-hashes',
  '--only-binary=:all:',
  '--default-index',
  'https://pypi.org/simple',
  '-r',
  'scripts/tryton.lock',
]);
const template = await createTemplate();
console.log(
  '[M4] Tryton 7.8 · 空白账套 · ' + template.products + ' 个样例规格 · ' + template.movements + ' 笔期初入库。'
);
