/// <reference lib="webworker" />
import { type Anchor, type Observation, observation, observe, stillLimit, usable } from './maskTiming';
import {
  FaceLandmarker,
  FilesetResolver,
  PoseLandmarker,
  ImageEmbedder,
  ImageSegmenter,
} from '@mediapipe/tasks-vision';

const worker = self as unknown as DedicatedWorkerGlobalScope;
// This SDK version logs aggregate task metrics without a public opt-out.
// Give the entire model its own origin-restricted, read-only network scope.
// No patch to window.fetch, no third-party script and no photo in a request.
const localFetch = worker.fetch.bind(worker);
worker.fetch = (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (
    request.method !== 'GET' ||
    url.origin !== worker.location.origin ||
    url.search ||
    url.hash ||
    !/^\/(?:p\/[\w-]{24}\/)?api\/media\/assets\/[a-z_.]+$/i.test(url.pathname)
  ) {
    return Promise.reject(new TypeError('Offline vision worker'));
  }
  return localFetch(request, { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
};

let face: FaceLandmarker | undefined, pose: PoseLandmarker | undefined, image: ImageEmbedder | undefined;

// Only an explicitly started fitting session requests the second model.
// Presence, search and multi-person frames never enter this segmenter.
let layers: ImageSegmenter | undefined;
let fitting = false;
let sample: OffscreenCanvas | undefined;
let poseModel: 'full' | 'lite' | undefined;
type Compute = 'GPU' | 'CPU';
let poseDevice: Compute | undefined, layerDevice: Compute | undefined;
let activeGl: WebGL2RenderingContext | undefined;

// Use the very context the task will run on. A software renderer can be
// much slower than WASM. Neither the renderer string nor a device ID leaves
// this function. Presence, image search and facial landmarks retain CPU.
function accelerator(enabled: boolean) {
  if (!enabled || typeof OffscreenCanvas === 'undefined') return;
  try {
    const canvas = new OffscreenCanvas(1, 1);
    const gl = canvas.getContext('webgl2', {
      failIfMajorPerformanceCaveat: true,
      powerPreference: 'high-performance',
    });
    if (!gl) return;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const hardware = info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
    if (!hardware || /swiftshader|llvmpipe|software|basic render|lavapipe|warp/i.test(hardware)) {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return;
    }
    activeGl = gl;
    return canvas;
  } catch {
    return;
  }
}

// Shader compilation can take seconds on the very first run. Do that on a
// blank input during setup, without keeping a camera frame across startup.
function warmInput(width: number, height: number) {
  const blank = new OffscreenCanvas(width, height);
  blank.getContext('2d')!.fillRect(0, 0, width, height);
  return blank.transferToImageBitmap();
}
async function localVariant(url: string, bytes: number, sha: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(5600) });
  if (response.status !== 200 || Number(response.headers.get('content-length')) !== bytes) {
    await response.body?.cancel();
    return;
  }
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength !== bytes) return;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
  if (Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') === sha)
    return new Uint8Array(buffer);
}
async function loadLayers(files: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>, root: string, accelerate: boolean) {
  try {
    const buffer = await localVariant(
      root + '/layers.tflite',
      16371837,
      'c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0'
    );
    if (!buffer) return;
    const canvas = accelerator(accelerate);
    layerDevice = canvas ? 'GPU' : 'CPU';
    const model = await ImageSegmenter.createFromOptions(files, {
      canvas,
      baseOptions: { modelAssetBuffer: buffer, delegate: layerDevice },
      runningMode: 'VIDEO',
      outputConfidenceMasks: false,
      outputCategoryMask: true,
    });
    if (model.getLabels().join(',') !== 'background,hair,body-skin,face-skin,clothes,others') {
      model.close();
      return;
    }
    layers = model;
    if (canvas) {
      const blank = warmInput(288, 512);
      try {
        if (!segment(blank, 0)) throw Error('Segmenter unavailable');
      } finally {
        blank.close();
      }
    }
  } catch {
    // Optional on older devices. Keep the face/pose model and the cart usable.
    layers = undefined;
  }
}
function layerSize(frame: ImageBitmap) {
  const { width, height } = frame;
  // Preserve finer edges on a portrait view. The total grid remains at
  // most 384² and the CPU path keeps the previous long-side bound.
  const gpu = layerDevice === 'GPU';
  const ratio = Math.min(1, (gpu ? 512 : 384) / Math.max(width, height),
    gpu ? 384 / Math.sqrt(width * height) : 1);
  const fit = gpu ? Math.floor : Math.round;
  return [Math.max(1, fit(width * ratio)), Math.max(1, fit(height * ratio))];
}
function segment(frame: ImageBitmap, now: number) {
  if (!layers) return;
  try {
    if (activeGl?.isContextLost()) throw Error('Segmenter context lost');
    const [w, h] = layerSize(frame);
    if (!sample || sample.width !== w || sample.height !== h) sample = new OffscreenCanvas(w, h);
    const ctx = sample.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(frame, 0, 0, w, h);
    try {
      const result = layers.segmentForVideo(sample, now);
      try {
        const mask = result.categoryMask;
        if (mask) return { width: mask.width, height: mask.height, pixels: mask.getAsUint8Array().slice() };
      } finally {
        result.close();
      }
    } finally {
      ctx.clearRect(0, 0, w, h);
    }
  } catch {
    layers.close();
    layers = undefined;
    sample = undefined;
  }
}
// Each task needs its own module worker. The WASM loader installs a
// one-use factory; a second import in the same module scope is cached by
// the browser. The helper dies with its owning worker on camera revocation.
let helper: Worker | undefined;
let serial = 0;
let layerPath = '';
function askLayers(path?: string, frame?: ImageBitmap, now?: number, accelerate = false) {
  const port = helper;
  if (!port) return;
  return new Promise<import('./visionClient').LayerMask | undefined>((resolve) => {
    // The input pump is serial: no queue of prior visitor images is retained.
    const id = ++serial;
    const timeout = setTimeout(fail, frame ? 1600 : 8000);
    function finish() {
      clearTimeout(timeout);
      port!.onerror = null;
      port!.onmessage = null;
      port!.onmessageerror = null;
    }
    function fail() {
      finish();
      port!.terminate();
      helper = undefined;
      resetAlignment();
      resolve(undefined);
    }
    port.onerror = fail;
    port.onmessageerror = fail;
    port.onmessage = ({ data }) => {
      if (data.id !== id || data.error || !data.ready) {
        fail();
        return;
      }
      if (path) layerDevice = data.layerDevice;
      finish();
      resolve(data.mask);
    };
    try {
      port.postMessage({ id, path, frame, now, layersOnly: true, accelerate }, frame ? [frame] : []);
    } catch {
      fail();
    }
  });
}
// A failed delegate needs a clean WASM loader. A single retry never
// replays a visitor image. Missing optional assets leave pose operational.
async function startLayers(path: string, accelerate: boolean) {
  busy = true;
  layerPath = path;
  layerDevice = undefined;
  try {
    for (const gpu of accelerate ? [true, false] : [false]) {
      helper = new Worker(worker.location.href, { type: 'module', name: 'fitting-layers' });
      await askLayers(path, undefined, undefined, gpu);
      if (helper) return;
    }
  } catch {
    helper?.terminate();
    helper = undefined;
  } finally {
    busy = false;
  }
}
// The pose pump must not wait for a full semantic inference per frame.
// Keep just one anonymous categorical mask, a few alignment points and one
// in-flight prediction, never an RGB frame queue or an identity embedding.
type Layers = import('./visionClient').LayerMask;
let alignment: (Observation & { mask: Layers }) | undefined;
let inflight: Observation | undefined;
let busy = false,
  expire: ReturnType<typeof setTimeout> | undefined;
function resetAlignment() {
  alignment = undefined;
  clearTimeout(expire);
  inflight = undefined;
}
// Carry only a small, transferable copy to the segmentation worker. Start
// before pose inference so both graphs overlap. No queue builds up
// and slow hardware still gets a fresh pose within one preview interval.
let downsample: OffscreenCanvas | undefined;
function beginLayers(frame: ImageBitmap, now: number) {
  if (busy || !helper) return;
  const at = performance.now();
  const [w, h] = layerSize(frame);
  try {
    if (!downsample || downsample.width !== w || downsample.height !== h)
      downsample = new OffscreenCanvas(w, h);
    const ctx = downsample.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(frame, 0, 0, w, h);
    const copy = downsample.transferToImageBitmap();
    busy = true;
    const pending = Promise.resolve(askLayers(undefined, copy, now)).finally(() => {
      copy.close();
      busy = false;
      if (!helper && layerDevice === 'GPU') void startLayers(layerPath, false);
    });
    return { at, pending };
  } catch {
    downsample = undefined;
    busy = false;
  }
}
async function fitLayers(frame: ImageBitmap, request: ReturnType<typeof beginLayers>, landmarks?: Anchor[]) {
  if (!helper) return;
  if (!landmarks) {
    resetAlignment();
    return;
  }
  const indices = face ? [33, 263, 168, 10, 152] : [11, 12, 0, 23, 24, 13, 14, 15, 16];
  const anchors = indices.map((i) => ({ x: landmarks[i]?.x, y: landmarks[i]?.y }));
  const aspect = frame.width / frame.height;
  if (anchors.some((a) => !Number.isFinite(a.x + a.y))) {
    resetAlignment();
    return;
  }
  const at = performance.now();
  if (alignment && (!observe(alignment, at, aspect, anchors) || !usable(alignment, at))) {
    alignment = undefined;
    clearTimeout(expire);
  }
  if (inflight && !observe(inflight, at, aspect, anchors)) inflight = undefined;
  if (request) {
    const sample = (inflight = observation(request.at, aspect, anchors));
    const ready = request.pending.then((mask) => {
      const left = stillLimit - (performance.now() - request.at);
      if (inflight !== sample) return;
      inflight = undefined;
      if (!mask || left <= 0) return;
      clearTimeout(expire);
      alignment = { mask, ...sample };
      expire = setTimeout(() => {
        alignment = undefined;
      }, left);
    });
    // Pose and segmentation refer to this same source frame whenever
    // possible. A synchronous CPU inference may consume the full 78 ms
    // budget while the helper's matching answer is already queued. Give
    // it one event-loop turn instead of dropping it on every slow frame.
    const spent = performance.now() - request.at;
    const budget = Math.max(1, Math.min(45, 78 - spent));
    if (spent < stillLimit) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        ready,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, budget);
        }),
      ]);
      clearTimeout(timer);
    }
  }
  const previous = alignment;
  if (!previous || !usable(previous, performance.now())) return;
  const deltas = anchors.map((p, i) => ({ x: p.x - previous.anchors[i].x, y: p.y - previous.anchors[i].y }));
  const dx = (deltas[0].x + deltas[1].x) * 0.5,
    dy = (deltas[0].y + deltas[1].y) * 0.5;
  // Reject stale changes of shape, depth alignment or rapid displacements.
  // Foreground hand depth is always recomputed from the *current* landmarks.
  if (
    Math.hypot(dx, dy) > 0.052 ||
    deltas.some((d, i) => Math.hypot(d.x - dx, d.y - dy) > (i < 3 ? 0.017 : 0.032))
  )
    return;
  const { width, height, pixels } = previous.mask;
  const sx = Math.round(dx * width),
    sy = Math.round(dy * height);
  if (!sx && !sy) return { width, height, pixels: pixels.slice() };
  const shifted = new Uint8Array(pixels.length);
  const start = Math.max(0, -sx),
    end = Math.min(width, width - sx);
  for (let y = Math.max(0, -sy); y < Math.min(height, height - sy); y++) {
    shifted.set(pixels.subarray(y * width + start, y * width + end), (y + sy) * width + start + sx);
  }
  return { width, height, pixels: shifted };
}
async function start(kind: string, path: string, cpuOnly: boolean) {
  const root = worker.location.origin + path;
  const files = await FilesetResolver.forVisionTasks(root, true);
  const base = (name: string) => ({
    modelAssetPath: root + '/' + name,
    delegate: 'CPU' as const,
    crossOriginStorage: false as const,
  });
  let preparing: Promise<void> | undefined;
  fitting = kind === 'eyewear' || kind === 'pose' || kind === 'feet' || kind === 'preview';
  if (kind === 'face' || kind === 'eyewear') {
    if (kind === 'eyewear' && !cpuOnly) preparing = startLayers(path, true);
    face = await FaceLandmarker.createFromOptions(files, {
      baseOptions: base('face_landmarker.task'),
      runningMode: 'VIDEO',
      numFaces: 2,
      minFaceDetectionConfidence: 0.55,
      minTrackingConfidence: 0.55,
    });
  } else if (kind === 'pose' || kind === 'feet' || kind === 'preview') {
    const full = await localVariant(
      root + '/pose_landmarker_full.task',
      9398198,
      '5134a3aad27a58b93da0088d431f366da362b44e3ccfbe3462b3827a839011b1'
    ).catch(() => undefined);
    poseModel = full ? 'full' : 'lite';
    const canvas = accelerator(!!full && !cpuOnly);
    poseDevice = canvas ? 'GPU' : 'CPU';
    if (canvas && kind === 'pose') preparing = startLayers(path, true);
    pose = await PoseLandmarker.createFromOptions(files, {
      canvas,
      baseOptions: full ? { modelAssetBuffer: full, delegate: poseDevice } : base('pose_landmarker_lite.task'),
      runningMode: 'VIDEO',
      numPoses: 2,
      minPoseDetectionConfidence: 0.55,
      minTrackingConfidence: 0.55,
    });
    if (canvas) {
      const blank = warmInput(432, 768);
      try {
        pose.detectForVideo(blank, 0);
      } finally {
        blank.close();
      }
    }
  } else if (kind === 'image') {
    image = await ImageEmbedder.createFromOptions(files, {
      baseOptions: base('product.tflite'),
      l2Normalize: true,
      quantize: false,
      runningMode: 'IMAGE',
    });
  } else throw Error('Unexpected model');
  if (preparing) {
    // Cold shader compilation shares the GPU with pose. Run both warm-ups
    // together. Bound the optional wait and never hold a camera frame.
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([preparing, new Promise<void>((resolve) => {
      timer = setTimeout(resolve, 3800);
    })]);
    clearTimeout(timer);
  } else if (kind === 'pose' || kind === 'eyewear') {
    void startLayers(path, false);
  }
}
worker.onmessage = async ({ data }) => {
  const { id, kind, path, frame, now } = data;
  try {
    if (data.layersOnly) {
      if (path) {
        const root = worker.location.origin + path;
        await loadLayers(await FilesetResolver.forVisionTasks(root, true), root, data.accelerate !== false);
      }
      const mask = frame ? segment(frame, now) : undefined;
      worker.postMessage({ id, ready: !!layers, layerDevice, mask }, mask ? [mask.pixels.buffer] : []);
      return;
    }
    if (kind) await start(kind, path, data.cpuOnly === true);
    if (activeGl?.isContextLost()) throw Error('Tracker context lost');
    const pending = frame && fitting ? beginLayers(frame, now) : undefined;
    const result = !frame
      ? null
      : face
        ? face.detectForVideo(frame, now).faceLandmarks
        : pose
          ? pose.detectForVideo(frame, now).landmarks
          : image?.embed(frame).embeddings[0]?.floatEmbedding;
    if (frame && fitting) {
      const mask = await fitLayers(
        frame,
        pending,
        result?.length === 1 && Array.isArray(result[0]) ? result[0] : undefined
      );
      worker.postMessage(
        { id, result: { points: result, mask, poseModel, poseDevice, layerDevice } },
        mask ? [mask.pixels.buffer as ArrayBuffer] : []
      );
    } else worker.postMessage({ id, result });
  } catch {
    worker.postMessage({ id, error: true });
  } finally {
    frame?.close();
  }
};
