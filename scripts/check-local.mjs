import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { project, python, runtime } from './runtime.mjs';

// Keep the offline checks independent from the user's running models and DB.
const env = { ...process.env };
delete env.LIVEX_MEDIA_KEY;
delete env.LIVEX_MEDIA_PORT;
if (env.LIVEX_EVIDENCE) mkdirSync(env.LIVEX_EVIDENCE, { recursive: true });
if (!existsSync(join(project, 'dist/index.html'))) throw Error('Run npm run build first.');
if (!existsSync(python) || !existsSync(join(runtime, 'models/face_landmarker.task'))) {
  throw Error('Run npm run setup:live first for the PDF fixtures and local face landmark test.');
}
for (const [suite, ...args] of [
  ['asset-paths'],
  ['m1', '--browser'], ['storage'], ['demo-covers'], ['demo-operations'], ['commerce'], ['knowledge'], ['shop-ui'], ['routes'], ['experiences'],
]) {
  console.log('\n[LiveX]', suite);
  const result = spawnSync(process.execPath, ['scripts/check-' + suite + '.mjs', ...args], {
    cwd: project, stdio: 'inherit', env, windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
console.log('Offline browser and isolated persistence tests passed.');
