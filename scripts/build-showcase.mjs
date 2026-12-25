// Build the exact same single-file app for file://, the release asset and Pages.
import { build } from 'esbuild';
import { readFile, writeFile, mkdir, lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

for (const key of Object.keys(process.env)) if (/^LIVEX_/i.test(key)) delete process.env[key];
const base = fileURLToPath(new URL('../', import.meta.url));
const site = resolve(base, 'site');
const read = f => readFile(join(base, f), 'utf8');
const { demoInputs } = await import('./demo-inputs.mjs');
const snapshot = await demoInputs();
// Include just the project's GLSL materials. The showcase needs neither a Python
// environment nor a remote model. Do not evaluate the Python files at build time.
const shader = await read('media/portrait_shader.py');
const sky = await read('media/rig.py');
function webgl(source, name) {
  const glsl = source.split(name + ' = """')[1]?.split('"""')[0].trim();
  if (!glsl?.startsWith('#version 330') || !glsl.includes('void main()')) throw Error('Missing ' + name);
  return glsl.replaceAll('\r\n','\n').replace('#version 330', '#version 300 es\nprecision highp float;\nprecision highp int;');
}
const shaders = {
  vertex: webgl(shader,'VERTEX')
    .replace('uniform vec3 rotation;', 'uniform float xScale;\nuniform vec3 rotation;')
    .replace('world.x/1.6', 'world.x*xScale/1.6'),
  fragment: webgl(shader,'FRAGMENT'),
  sky: webgl(sky,'BACKGROUND')
    .replace('out vec4 color;', 'uniform float width;\nout vec4 color;')
    .replace('gl_FragCoord.xy/vec2(480.,620.)', '(gl_FragCoord.xy-vec2((width-480.)*.5,0.))/vec2(480.,620.)'),
};
assert(shaders.vertex.includes('*xScale') && shaders.sky.includes('width-480.'), 'Review preview aspect ratio');
const result = await build({
  entryPoints: ['showcase/main.tsx'], absWorkingDir: base, write: false, bundle: true,
  format: 'iife', minify: true, target: 'es2022', charset: 'utf8',
  legalComments: 'inline', jsx: 'automatic', metafile: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  loader: { '.webp': 'dataurl' },
  plugins: [{
    name: 'verified-venue',
    setup(api) {
      api.onResolve({ filter: /^virtual:venue$/ }, () => ({ path: 'venue', namespace: 'example' }));
      api.onResolve({ filter: /^virtual:shaders$/ }, () => ({ path: 'shaders', namespace: 'example' }));
      api.onLoad({ filter: /.*/, namespace: 'example' }, ({ path }) => ({
        contents: JSON.stringify(path === 'venue' ? snapshot : shaders), loader: 'json',
      }));
    },
  }],
});
const licenses = new Set();
for (const name of Object.keys(result.metafile.inputs)) {
  if (name.startsWith('node_modules/')) {
    const dirs = name.split('/');
    licenses.add(dirs.slice(1, dirs[1].startsWith('@') ? 3 : 2).join('/'));
  } else if (!/^(showcase\/|example:(?:venue|shaders)$|src\/|public\/lx-guide-lan\.webp$|server\/(workspace\/privacy\.mjs|spoken-number\.mjs|passage-search\.mjs|destinations\.mjs|products\.mjs|size-charts\.json)$)/.test(name)) {
    throw Error('Unexpected input in public build: ' + name);
  }
}
const notices = [];
for (const pkg of [...licenses].sort()) {
  const license = await read('node_modules/' + pkg + '/LICENSE');
  notices.push(pkg + '\n' + license.trim().replaceAll('\r\n','\n'));
}
const esc = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
assert.equal(result.outputFiles.length, 1);
const script = result.outputFiles[0].text;
assert(!/<\/script/i.test(script));
const policy = "default-src 'none'; base-uri 'none'; form-action 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'sha256-" +
  createHash('sha256').update(script).digest('base64') + "'";
const css = await read('showcase/style.css');
const html = (await read('showcase/template.html')).replace('%%CSP%%', () => policy)
  .replace('%%CSS%%', () => css).replace('%%LICENSES%%', () => esc(notices.join('\n\n')))
  .replace('%%JS%%', () => script);
assert(!/%%[A-Z]+%%/.test(html));
await mkdir(site, { recursive: true });
assert((await lstat(site)).isDirectory());
for (const [file, text] of [['index.html',html],['.nojekyll','']]) {
  const path = join(site, file);
  const stat = await lstat(path).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (stat) assert(stat.isFile() && stat.nlink === 1);
  await writeFile(path, text);
}
console.log('site/index.html · ' + Buffer.byteLength(html) + ' bytes · sha256 ' + createHash('sha256').update(html).digest('hex'));
