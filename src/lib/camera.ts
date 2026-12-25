import { useEffect, useRef, useState } from 'react';

let owner: { stop: () => void; epoch: object } | undefined;
export function releaseCamera() { owner?.stop(); }

const permissionLimit = 20_000;
const firstFrameLimit = 3_500;

// A live track does not guarantee that a replacement stream has started
// playing. Only retry the attachment, never the permission request.
function attachPreview(
  video: HTMLVideoElement,
  stream: MediaStream,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const track = stream.getVideoTracks()[0];
    let attempt = 0;
    let timeout = 0;
    let done = false;
    function finish(error?: unknown) {
      if (done) return;
      done = true;
      window.clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
      video.removeEventListener('playing', check);
      video.removeEventListener('loadeddata', check);
      if (error === undefined) resolve();
      else reject(error);
    }
    function cancel() { finish(new DOMException('Cancelled', 'AbortError')); }
    function check() {
      if (done || signal.aborted || document.hidden || video.srcObject !== stream) return;
      if (track?.readyState === 'live' && !video.paused &&
          video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth && video.videoHeight)
        finish();
    }
    function attach() {
      if (signal.aborted || document.hidden) { cancel(); return; }
      if (!track || track.readyState !== 'live') {
        finish(new Error('相机已断开，您可以重新开启。'));
        return;
      }
      const token = ++attempt;
      try {
        if (token > 1) video.srcObject = null;
        video.srcObject = stream;
        timeout = window.setTimeout(() => {
          check();
          if (done) return;
          if (token === 1) attach();
          else finish(new Error('未收到相机画面，已关闭相机。请检查摄像头后重新开启。'));
        }, firstFrameLimit);
        video.play().then(check, reason => {
          if (token === attempt) finish(reason ?? new Error('相机预览启动失败。'));
        });
      } catch (e) { finish(e); }
    }
    signal.addEventListener('abort', cancel, { once: true });
    video.addEventListener('playing', check);
    video.addEventListener('loadeddata', check);
    attach();
  });
}

export function useCamera(facingMode: 'user' | 'environment' = 'user') {
  const [active, setActive] = useState(false);
  const [opening, setOpening] = useState<'permission' | 'preview' | null>(null);
  const [error, setError] = useState('');
  const video = useRef<HTMLVideoElement>(null);
  const media = useRef<MediaStream>();
  const epoch = useRef(0);
  const starting = useRef<AbortController>();
  function stop() {
    if (owner?.epoch === epoch) owner = undefined;
    epoch.current++;
    starting.current?.abort();
    starting.current = undefined;
    media.current?.getTracks().forEach(t => t.stop());
    media.current = undefined;
    if (video.current) video.current.srcObject = null;
    setOpening(null);
    setActive(false);
  }
  useEffect(() => {
    const hide = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); stop(); };
  }, []);
  async function start() {
    stop();
    releaseCamera();
    owner = { stop, epoch };
    const call = epoch.current;
    const request = new AbortController();
    starting.current = request;
    setOpening('permission');
    setError('');
    const timer = window.setTimeout(() => {
      if (epoch.current !== call) return;
      stop();
      setError('等待相机授权超时。允许访问后请重新开启。');
    }, permissionLimit);
    request.signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw Error('请使用 HTTPS 或 localhost 开启相机。');
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode, width: { ideal: 960 }, height: { ideal: 720 } }, audio: false,
      });
      window.clearTimeout(timer);
      if (call !== epoch.current || document.hidden || !video.current) {
        stream.getTracks().forEach(track => track.stop());
        if (call === epoch.current) stop();
        return;
      }
      setOpening('preview');
      media.current = stream;
      const track = stream.getVideoTracks()[0];
      if (!track) throw Error('未找到可用的相机画面。');
      track.onended = () => {
        if (epoch.current === call) { stop(); setError('相机已断开，您可以重新开启。'); }
      };
      await attachPreview(video.current, stream, request.signal);
      if (epoch.current === call) setActive(true);
    } catch (err) {
      if (epoch.current !== call) return;
      stop();
      setError(err instanceof DOMException ? '相机未授权或不可用。您仍可浏览商品和使用文字功能。' : (err as Error).message);
    } finally {
      window.clearTimeout(timer);
      if (epoch.current === call) {
        starting.current = undefined;
        setOpening(null);
      }
    }
  }
  return { video, active, pending: opening !== null, opening, error, start, stop };
}
