import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, relative, isAbsolute, resolve } from 'node:path';
import { project, runtime } from './runtime.mjs';

const revision = '6a9a5e8a7f50421ff6310bd1db566b5929ba1ec3';
const files = [
  ['pose_squats.mp4', 508341, 'ea9151e447b301985d5d65666551ef863b369a2e0f3a71ddd58abef2e722f96a'],
  ['pose_squats.full.json', 130617, 'd951f67aa0bcc69cec683161ed407238a9fc5837d6d7d037a1d4f762a05a39b2'],
];
export const clipDir = resolve(process.env.LIVEX_MOTION_FIXTURE || join(runtime, 'quality-probe/poses'));
export async function readMotion(install = false) {
  const part = relative(project, clipDir);
  if (!part.startsWith('..') && !isAbsolute(part)) throw Error('Put test data outside the application.');
  const outputs = [];
  for (const [name, count, sha] of files) {
    const file = join(clipDir, name);
    const missing = !existsSync(file);
    let bytes;
    if (missing) {
      if (!install) throw Error('Run npm run setup:quality:motion with storage outside the project.');
      const url =
        'https://raw.githubusercontent.com/tensorflow/tfjs-models/' +
        revision +
        '/pose-detection/test_data/' +
        name;
      const r = await fetch(url, { signal: AbortSignal.timeout(30000), redirect: 'error' });
      if (r.status !== 200) throw Error('Fixture unavailable');
      const chunks = [];
      let n = 0;
      for await (const chunk of r.body) {
        n += chunk.length;
        if (n > count) throw Error('Unexpected file size');
        chunks.push(chunk);
      }
      bytes = Buffer.concat(chunks);
    } else bytes = await readFile(file);
    if (bytes.length !== count || createHash('sha256').update(bytes).digest('hex') !== sha)
      throw Error('Unexpected data for ' + name);
    if (missing) {
      await mkdir(clipDir, { recursive: true });
      await writeFile(file, bytes, { flag: 'wx' });
    }
    outputs.push(bytes);
  }
  return outputs;
}
