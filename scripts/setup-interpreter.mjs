import { spawnSync } from 'node:child_process';
import { project, runtime, python } from './runtime.mjs';
import { checkSelector } from './selector.mjs';
const voices = process.argv[2] === '--voices';
if (!voices) await checkSelector();
const script = voices ? 'media/voice_pack.py' : 'media/prepare_interpreter.py';
const child = spawnSync(python, ['-u', script, ...process.argv.slice(voices ? 3 : 2)], {
  stdio: 'inherit',
  cwd: project,
  windowsHide: true,
  env: { ...process.env, LIVEX_RUNTIME: runtime, PYTHONDONTWRITEBYTECODE: '1', PYTHONUTF8: '1' },
});
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
