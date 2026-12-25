import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import { publication } from './entry';

export async function visionClient<T>(
  kind: 'image' | 'face' | 'pose' | 'eyewear' | 'feet' | 'preview',
  cpuOnly = false,
  signal?: AbortSignal
) {
  signal?.throwIfAborted();
  const worker = new Worker(new URL('./vision.worker.ts', import.meta.url), { type: 'module' });
  let closed = false,
    n = 0;
  const pending = new Map<number, { resolve: (x: T) => void; reject: (e: Error) => void }>();
  function close() {
    if (closed) return;
    closed = true;
    signal?.removeEventListener('abort', close);
    worker.terminate();
    for (const job of pending.values()) job.reject(Error('本机视觉服务已停止。'));
    pending.clear();
  }
  signal?.addEventListener('abort', close, { once: true });
  worker.onerror = close;
  worker.onmessageerror = close;
  worker.onmessage = ({ data }) => {
    const job = pending.get(data.id);
    pending.delete(data.id);
    if (!job) return;
    if (data.error) job.reject(Error('本机视觉模型不可用。请检查运行包或改用文字。'));
    else job.resolve(data.result);
  };
  function post(frame?: ImageBitmap, now?: number): Promise<T> {
    if (closed) {
      frame?.close();
      return Promise.reject(Error('本机模型已关闭。'));
    }
    const id = ++n;
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(close, frame ? 5000 : 18000);
      pending.set(id, {
        resolve: (x) => {
          clearTimeout(timer);
          resolve(x);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      const message = frame ? { id, frame, now } : { id, kind, cpuOnly, path: publication + '/api/media/assets' };
      try {
        worker.postMessage(message, frame ? [frame] : []);
      } catch {
        frame?.close();
        close();
      }
    });
  }
  try {
    await post();
  } catch (e) {
    close();
    throw e;
  }
  return {
    async process(input: HTMLCanvasElement | HTMLVideoElement, now?: number) {
      if (closed) throw Error('本机模型已关闭。');
      return post(await createImageBitmap(input), now);
    },
    close,
  };
}
export type LayerMask = { width: number; height: number; pixels: Uint8Array };
export type FitFrame = { points: NormalizedLandmark[][]; mask?: LayerMask; recalibrated?: boolean; poseModel?: 'full' | 'lite' };
export type Tracker = Awaited<ReturnType<typeof visionClient<FitFrame>>>;
export const createFaceDetector = () => visionClient<NormalizedLandmark[][]>('face');
export const createEyewearDetector = () => visionClient<FitFrame>('eyewear');
// A WebGL error can invalidate the entire MediaPipe module. Restart once
// on CPU. During recovery never reuse a past pose or re-send a captured frame.
export async function createPoseDetector(feet = false, controller = new AbortController()): Promise<Tracker> {
  const kind = feet ? 'feet' : 'pose';
  let retried = false;
  function open(cpuOnly: boolean) {
    retried = cpuOnly;
    return visionClient<FitFrame>(kind, cpuOnly, controller.signal);
  }
  let model = await open(false).catch(() => open(true));
  return {
    async process(input, now) {
      try {
        return await model.process(input, now);
      } catch (error) {
        if (retried || controller.signal.aborted) throw error;
        model.close();
        model = await open(true);
        return { points: [] };
      }
    },
    close: () => controller.abort(),
  };
}

// Start with CPU landmarks. Let the first few camera frames reach the
// visitor before shader compilation competes with WebGL compositing. Only
// one worker ever receives a given frame. Both stop on the session signal.
export async function createCameraTracker(feet: boolean, controller: AbortController): Promise<Tracker> {
  const signal = controller.signal;
  let preview: Tracker;
  try {
    preview = await visionClient<FitFrame>('preview', true, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return createPoseDetector(feet, controller);
  }
  let primary: Promise<Tracker | undefined> | undefined;
  let ready: Tracker | undefined;
  let frames = 0, swapped = false;
  function upgrade() {
    return primary ??= createPoseDetector(feet, controller)
      .then((m) => (ready = m))
      .catch(() => undefined);
  }
  return {
    async process(input, now) {
      if (ready) {
        const first = !swapped;
        if (first) {
          preview.close();
          swapped = true;
        }
        const result = await ready.process(input, now);
        return first ? { ...result, recalibrated: true } : result;
      }
      try {
        const result = await preview.process(input, now);
        if (++frames === 3 && !signal.aborted) void upgrade();
        return result;
      } catch (error) {
        preview.close();
        if (signal.aborted || !(await upgrade())) throw error;
        return { points: [] };
      }
    },
    close: () => controller.abort(),
  };
}
