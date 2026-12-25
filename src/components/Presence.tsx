import { useEffect, useRef, useState } from 'react';
import { ScanFace } from 'lucide-react';
import { useCamera } from '../lib/camera';
import { createFaceDetector, dwellWindow } from '../lib/localVision';

const cues = {
  loading: '准备本机定位…',
  empty: '请单人站在屏幕中央',
  many: '检测到多人，已暂停感应',
  arriving: '请停留片刻…',
  wake: '欢迎，请选择一个问题或输入需求',
  present: '已唤醒 · 单人使用中',
  leave: '正在清屏',
  error: '定位暂不可用，请直接触屏提问。',
};

export function Presence({
  onWake,
  onLeave,
  canStart,
}: {
  onWake: () => Promise<void>;
  onLeave: () => void;
  canStart: boolean;
}) {
  const [expanded, expand] = useState(false);
  const camera = useCamera();
  const [cue, tell] = useState<keyof typeof cues>('loading');
  const callbacks = useRef({ onWake, onLeave });
  callbacks.current = { onWake, onLeave };
  useEffect(() => {
    if (!camera.active) return;
    let alive = true,
      last = -1,
      frame = 0,
      model: Awaited<ReturnType<typeof createFaceDetector>> | undefined;
    const sample = dwellWindow(),
      video = camera.video.current!;
    function failed() {
      if (!alive) return;
      tell('error');
      camera.stop();
    }
    async function detect(now: number) {
      if (!alive || !model) return;
      try {
        if (video.readyState >= 2 && video.currentTime >= last + 0.16) {
          last = video.currentTime;
          const faces = await model.process(video, now);
          if (!alive) return;
          const result = sample(now, faces);
          tell(result);
          if (result === 'wake') void callbacks.current.onWake().catch(failed);
          if (result === 'leave') {
            camera.stop();
            callbacks.current.onLeave();
            return;
          }
        }
        frame = requestAnimationFrame(detect);
      } catch {
        failed();
      }
    }
    createFaceDetector()
      .then((m) => {
        if (!alive) {
          m.close();
          return;
        }
        model = m;
        frame = requestAnimationFrame(detect);
      })
      .catch(failed);
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      model?.close();
    };
  }, [camera.active]);
  const active = camera.active || camera.pending;
  if (!active && !canStart && !expanded) return null;
  return (
    <div className="flex flex-col items-start gap-1.5 text-xs text-slate-700">
      <video ref={camera.video} muted playsInline autoPlay hidden aria-hidden />
      {!active && canStart && (
        <button
          className="flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-2"
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          <ScanFace size={15} />
          靠近唤醒
        </button>
      )}
      {active && (
        <div className="flex flex-wrap items-center gap-2">
          <span role="status" className="text-xs text-teal-800">
            {cues[cue]}
          </span>
          <button onClick={camera.stop} className="underline">
            停止感应
          </button>
        </div>
      )}
      {!active && expanded && canStart && (
        <div className="max-w-72 rounded-xl bg-blue-50 p-3 leading-relaxed">
          <p>
            相机只在本机判断是否有单人停留，不录制、不上传。居中停留 1.5 秒后唤醒。唤醒后连续 3.5
            秒无人或多人会清屏，切换工具即停止感应。
          </p>
          <button
            className="mt-2 rounded-lg bg-blue-700 px-3 py-2 text-white"
            onClick={() => {
              tell('loading');
              expand(false);
              void camera.start();
            }}
          >
            同意并开启本次感应
          </button>
        </div>
      )}
      {!active && (camera.error || cue === 'error') && <span role="alert">{camera.error || cues.error}</span>}
    </div>
  );
}
