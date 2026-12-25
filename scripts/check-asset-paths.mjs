// Exercise the asset paths used by the server, including when Node resolves
// regular npm dependencies from an ancestor of this project.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { installVisionAssets } from '../server/media.mjs';

const sample = new URL('../docs/samples/T2-guide.pdf', import.meta.url);
const raw = await readFile(sample);
const worker = new Worker(new URL('../server/pdf-worker.mjs', import.meta.url), {
  workerData: { raw, ocr: false },
});
try {
  const [response] = await once(worker, 'message', { signal: AbortSignal.timeout(30000) });
  assert.ifError(response.error);
  assert.equal(response.pages.length, 4);
  // The fourth page is a scan. Text extraction must work without an OCR service.
  for (const [i, value] of ['行李寄存', '蓝鲸七号', '雪松二九'].entries()) {
    assert.ok(response.pages[i].replace(/\s/g, '').includes(value), 'Missing Chinese text on page ' + (i + 1));
  }
  assert.deepEqual(response.ocrPages, []);
} finally {
  await worker.terminate();
}

let asset;
installVisionAssets({ get(route, handler) {
  assert.equal(route, '/api/media/assets/:file');
  asset = handler;
} });
function request(file) {
  let result;
  asset({ params: { file } }, {
    sendFile(path) { result = path; },
    sendStatus(status) { result = status; },
  });
  return result;
}
for (const stem of ['vision_wasm_internal', 'vision_wasm_module_internal']) {
  for (const ext of ['.js', '.wasm']) {
    const name = stem + ext;
    const expected = fileURLToPath(import.meta.resolve('@mediapipe/tasks-vision/wasm/' + name));
    const actual = request(name);
    assert.equal(typeof actual, 'string', 'Missing ' + name);
    assert.equal(await realpath(actual), await realpath(expected));
    const data = await readFile(actual);
    if (ext === '.wasm') assert.equal(data.subarray(0, 4).toString('hex'), '0061736d');
    else assert.ok(data.length > 0);
  }
}
assert.equal(request('unknown-asset.wasm'), 404);
console.log('Chinese manual text layer, 4 MediaPipe assets and missing-asset handling passed.');
