/** Install within LIVEX_RUNTIME only. No global Python, PATH or driver changes. */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { project, python, runtime } from './runtime.mjs';

const flags = new Set(process.argv.slice(2));
for (const arg of flags) {
  if (!['--verify', '--cpu', '--with-lite', '--lam', '--with-interpret', '--only-context', '--only-layers'].includes(arg)) throw Error('Unknown option ' + arg);
}
if (flags.has('--with-lite') && flags.has('--lam')) throw Error('Choose --lam or --with-lite');
const verify = flags.has('--verify');
const withLite = flags.has('--with-lite') || (!flags.has('--lam') && existsSync(join(runtime, 'models/model.pb')));
const env = { ...process.env, LIVEX_RUNTIME: runtime, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1',
  UV_HTTP_TIMEOUT: '180', UV_CACHE_DIR: process.env.UV_CACHE_DIR || join(runtime, 'uv-cache'), UV_LINK_MODE: 'copy' };
const run = (exe, args) => {
  const result = spawnSync(exe, args, { cwd: project, windowsHide: true, stdio: 'inherit', env });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
};
const windows = process.platform === 'win32' && process.arch === 'x64';
if (flags.has('--only-context') || flags.has('--only-layers')) {
  if (!existsSync(python)) throw Error('Run npm run setup:live first.');
  run(python, ['-u', 'media/setup.py', flags.has('--only-layers') ? '--only-layers' : '--only-context', ...(verify ? ['--verify'] : [])]);
  process.exit(0);
}
const cuda = windows && !flags.has('--cpu') && (verify
  ? existsSync(join(runtime, 'sherpa-cu'))
  : spawnSync('nvidia-smi', ['-L'], { windowsHide: true, stdio: 'ignore' }).status === 0);
console.log('LiveX', verify ? 'verify' : 'setup', runtime, withLite ? 'LAM + LiteAvatar' : 'LAM', cuda ? 'CUDA' : 'CPU');

if (!verify) {
  if (process.env.LIVEX_PYTHON) throw Error('Remove LIVEX_PYTHON before setup to keep dependencies isolated.');
  mkdirSync(runtime, { recursive: true });
  if (!existsSync(python)) run('uv', ['venv', '--python', '3.11', join(runtime, '.venv')]);
  run(python, ['-c', 'import sys; assert sys.version_info[:2] == (3, 11) and sys.prefix != sys.base_prefix']);
  const family = cuda ? 'cu126' : 'cpu';
  run('uv', ['pip', 'install', '--python', python, '--no-deps', '--default-index',
    'https://download.pytorch.org/whl/' + family, 'torch==2.8.0+' + family,
    'torchvision==0.23.0+' + family, 'torchaudio==2.8.0+' + family]);
  run('uv', ['pip', 'install', '--python', python, '-r', 'media/requirements.txt']);
}
if (!existsSync(python)) throw Error('Missing project Python. Run npm run setup:live first.');
run('uv', ['pip', 'check', '--python', python]);
run(python, ['-u', 'media/setup.py', ...(flags.has('--with-interpret') ? ['--with-interpret'] : []), ...(verify ? ['--verify'] : []), ...(withLite ? ['--with-lite'] : []), ...(cuda ? ['--cuda'] : [])]);
if (verify) run(python, ['-u', 'scripts/check-speech.py']);
