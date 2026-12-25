import { spawnSync } from 'node:child_process';
import { project, python, runtime } from './runtime.mjs';

const tests = {
  avatar: ['check-presence.py'],
  'avatar:lite': ['check-presence.py'],
  asr: ['check-speech.py', 'check-recognition.py'],
  gates: ['check-recognition.py'],
  corpus: ['check-corpus.py'],
  'corpus:setup': ['check-corpus.py'],
};
const names = process.argv.slice(2);
if (!names.length || names.some((name) => !Object.hasOwn(tests, name))) {
  throw new Error('Choose one of ' + Object.keys(tests).join(', '));
}
for (const name of names) {
  for (const script of tests[name]) {
    const child = spawnSync(
      python,
      [
        '-B',
        '-u',
        'scripts/' + script,
        ...(name === 'gates'
          ? ['--gates']
          : name === 'avatar:lite'
            ? ['--lite']
            : name === 'corpus:setup'
              ? ['--fetch']
              : []),
      ],
      {
        cwd: project,
        env: {
          ...process.env,
          PYTHONUTF8: '1',
          LIVEX_DEVICE: 'cpu',
          HF_HUB_OFFLINE: '1',
          LIVEX_RUNTIME: runtime,
          LIVEX_NODE: process.execPath,
          OMP_NUM_THREADS: '2',
          OPENBLAS_NUM_THREADS: '1',
        },
        stdio: 'inherit',
      }
    );
    if (child.error) throw child.error;
    if (child.status !== 0) process.exit(child.status || 1);
  }
}
