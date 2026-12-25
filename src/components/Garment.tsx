import { sizeDescription, variantScale } from '../lib/variantScale';
import { cutOf } from '../lib/outerwear';
import type { Overlay } from './three/overlay';
import { type ReactNode, lazy, Suspense, useMemo, useEffect, useRef, useState } from 'react';
import { Shirt } from 'lucide-react';
import type { InventoryItem } from '../types';
import { useCamera } from '../lib/camera';
import { action, neutral } from '../lib/shop';
import { createCameraTracker, type Tracker } from '../lib/visionClient';
import { drawUniform, uniformPlacement, uniformCard } from '../lib/uniform';
import { ambientMeter, clothingWidth } from '../lib/sceneFit';
import { createOcclusion } from '../lib/occlusion';
import { Moments } from './Moments';

const Jersey = lazy(() => import('./three/Jersey'));
const Runner = lazy(() => import('./three/Runner'));
const Outerwear = lazy(() => import('./three/Outerwear'));
export const isShoe = (item: InventoryItem) => item.category === 'Running' || item.category === 'Racing';

const tracking = '随动试穿中';
const frameLifetime = 460;
export function Garment({
  product,
  size,
  jersey,
  getKey,
  mobile,
  open = false,
  picker,
}: {
  product: InventoryItem;
  size: string;
  jersey?: string;
  getKey: () => Promise<string>;
  mobile: boolean;
  open?: boolean;
  picker?: ReactNode;
}) {
  const shoes = isShoe(product);
  const chart = useMemo(() => variantScale(product, size), [product, size]);
  const cut = cutOf(product),
    coat = !!cut;
  const [expanded, expand] = useState(open),
    [status, tell] = useState(''),
    [issue, warn] = useState('');
  const camera = useCamera();
  const screen = useRef<HTMLCanvasElement>(null);
  const captured = useRef({ time: 0, key: '' });
  const choice = useRef({ product, size, jersey });
  choice.current = { product, size, jersey };
  const tint = product.tint || '#395b83';
  useEffect(() => {
    if (!camera.active) return;
    const canvas = screen.current!,
      ctx = canvas.getContext('2d')!,
      video = camera.video.current!;
    const source = document.createElement('canvas'),
      draw = source.getContext('2d')!;
    let firstFrame = true,
      alive = true,
      frame = 0,
      expiry: number | undefined,
      lastTime = -1,
      sample = 0,
      pending = false,
      generation = 0;
    const byFrame = typeof video.requestVideoFrameCallback === 'function';
    let model: Tracker | undefined, last: ReturnType<typeof uniformPlacement>;
    let layer: Overlay | undefined;
    const foreground = createOcclusion();
    const meter = ambientMeter();
    const width = clothingWidth();
    // A tracker can briefly lose the second visitor. Drop the previous pose
    // immediately, and require sustained single-person evidence to resume.
    let multiple = false,
      soloSince = 0,
      soloFrames = 0;
    // A paused feed (or a slow driver change) must not keep the previous
    // visitor visible or eligible for a photo. Never clear a multiple-person
    // lock just because we stopped receiving usable frames.
    function expireView(continuous = false) {
      if (!alive) return;
      clearTimeout(expiry);
      captured.current.time = 0;
      // A fresh frame can still be in inference as the previous one
      // expires. Preserve only the single-person count in that case,
      // never a pose, any pixels or the ability to take a photo.
      if (!continuous) soloSince = soloFrames = 0;
      last = undefined;
      layer?.reset();
      meter.reset();
      width.reset();
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      delete canvas.dataset.pose;
      delete canvas.dataset.surface;
      delete canvas.dataset.occlusion;
      tell('画面已暂停，正在重新定位…');
    }
    function fail() {
      if (!alive) return;
      warn('本机姿势识别暂不可用，您仍可选购。');
      camera.stop();
    }
    function suspend() {
      generation++;
      lastTime = -1;
      expireView();
    }
    video.addEventListener('pause', suspend);
    video.addEventListener('ended', suspend);
    function schedule() {
      // The media clock can advance even if a live track is no longer
      // supplying images. Only use a presented frame when supported.
      frame = byFrame ? video.requestVideoFrameCallback((_, info) => detect(info.mediaTime))
        : requestAnimationFrame(() => detect(video.currentTime));
    }
    async function detect(time: number) {
      if (!model || !alive) return;
      if (video.paused || video.readyState < 2 || (time >= lastTime && time - lastTime < 0.07)) {
        schedule();
        return;
      }
      const now = performance.now(), currentGeneration = generation;
      if (now - sample >= frameLifetime || time < lastTime) soloSince = soloFrames = 0;
      sample = now;
      lastTime = time;
      const { videoWidth: w, videoHeight: h } = video;
      if (source.width !== w || source.height !== h) {
        layer?.reset();
        width.reset();
        last = undefined;
        source.width = canvas.width = w;
        source.height = canvas.height = h;
      }
      if (firstFrame && coat) canvas.scrollIntoView({ block: 'center' });
      firstFrame = false;
      try {
        draw.drawImage(video, 0, 0, w, h);
        pending = true;
        const { points: people, mask, poseModel, recalibrated } = await model.process(source, now);
        pending = false;
        if (!alive) return;
        // A different tracker has a new coordinate history. Drop every
        // smoothed pose before reusing the canvas, retaining privacy holds.
        if (currentGeneration !== generation || performance.now() - now >= frameLifetime || video.paused || document.hidden) {
          expireView();
          schedule();
          return;
        }
        if (recalibrated) {
          layer?.reset();
          width.reset();
          meter.reset();
          last = undefined;
        }
        if (people.length !== 1) {
          soloSince = soloFrames = 0;
          if (people.length > 1) multiple = true;
        } else {
          if (soloFrames === 0) soloSince = now;
          soloFrames++;
          if (multiple && soloFrames >= 6 && now - soloSince >= 1200) multiple = false;
        }
        const single = !multiple && soloFrames >= 3;
        last = !layer && !shoes && !coat && single ? uniformPlacement(people[0], w, h, last) : undefined;
        ctx.clearRect(0, 0, w, h);
        if (!multiple) {
          ctx.save();
          ctx.translate(w, 0);
          ctx.scale(-1, 1);
          ctx.drawImage(source, 0, 0);
          ctx.restore();
        }
        const current = choice.current;
        if (!single) {
          layer?.reset();
          meter.reset();
          width.reset();
        }
        const ratio = single && !shoes ? width.read(now, people[0], mask) : 1;
        const attached =
          single &&
          layer?.draw(ctx, people[0], current.product, current.size, current.jersey, {
            light: meter.read(source),
            frame: shoes ? undefined : { source, mask },
            width: ratio,
          });
        if (last)
          drawUniform(
            ctx,
            last,
            current.product.tint || '#395b83',
            current.size,
            current.jersey,
            variantScale(current.product, current.size)
          );
        if (last || attached) {
          canvas.dataset.pose = poseModel || 'unknown';
          canvas.dataset.surface = attached ? 'mesh' : 'outline';
          canvas.dataset.occlusion =
            !shoes && foreground.restore(ctx, source, mask, people[0], coat ? 'coat' : 'jersey')
              ? 'layers'
              : 'landmarks';
          captured.current = {
            time: now,
            key: JSON.stringify([current.product.sku, current.size, current.jersey]),
          };
          tell(tracking);
        } else {
          delete canvas.dataset.pose;
          delete canvas.dataset.surface;
          delete canvas.dataset.occlusion;
          captured.current.time = 0;
          tell(
            multiple && people.length
              ? '检测到多人，暂停试穿与留影。请保持单人入镜。'
              : people.length && !single
                ? '正在确认单人位置…'
                : shoes
                  ? '请后退并侧站，让双膝、脚跟和脚尖完整入镜。'
                  : coat
                    ? '请正对相机，让肩、肘、手腕和腰部完整入镜。'
                    : '请正对相机，让双肩、肘部和腰部完整入镜。'
          );
        }
        clearTimeout(expiry);
        const remaining = frameLifetime - (performance.now() - now);
        if (remaining <= 0) expireView();
        else expiry = window.setTimeout(() => {
          expireView(pending && !video.paused && !document.hidden && performance.now() - sample < frameLifetime);
        }, remaining);
        schedule();
      } catch {
        fail();
      }
    }
    const loading = new AbortController();
    tell('正在准备本机试穿，首次加载可能需要几秒…');
    createCameraTracker(shoes, loading)
      .then(async (m) => {
        if (!alive) {
          m.close();
          return;
        }
        model = m;
        if (shoes) {
          const { footLayer } = await import('./three/Runner');
          if (!alive) return;
          layer = footLayer();
        } else if (coat) {
          const { coatLayer } = await import('./three/Outerwear');
          if (!alive) return;
          layer = coatLayer();
        } else {
          try {
            const { jerseyLayer } = await import('./three/Jersey');
            if (!alive) return;
            layer = jerseyLayer();
          } catch {
            warn('本机无法使用三维试穿，已切换到平面印号预览。');
          }
        }
        schedule();
      })
      .catch(fail);
    return () => {
      alive = false;
      captured.current.time = 0;
      video.removeEventListener('pause', suspend);
      video.removeEventListener('ended', suspend);
      if (byFrame) video.cancelVideoFrameCallback(frame);
      else cancelAnimationFrame(frame);
      clearTimeout(expiry);
      loading.abort();
      model?.close();
      foreground.close();
      meter.reset();
      width.reset();
      delete canvas.dataset.pose;
      delete canvas.dataset.surface;
      delete canvas.dataset.occlusion;
      layer?.close();
      canvas.width = canvas.height = source.width = source.height = 1;
      tell('');
    };
  }, [camera.active, shoes, coat]);
  const start = () => {
    warn('');
    void camera.start();
  };
  const stop = () => {
    captured.current.time = 0;
    camera.stop();
  };
  async function take() {
    const { key, time } = captured.current;
    if (
      !time ||
      !screen.current ||
      !camera.active ||
      camera.video.current?.paused !== false ||
      document.hidden ||
      performance.now() - time >= frameLifetime ||
      key !== JSON.stringify([product.sku, size, jersey])
    )
      throw Error('画面或规格已变动，请重新确认后拍摄。');
    return uniformCard(screen.current, product.name, size + (jersey ? ' · #' + jersey : ''));
  }
  const guide = (
    <p className="text-xs leading-5 text-slate-600">
      仅在本机单人定位。
      {shoes
        ? '鞋型为类别示意，开启相机后按脚踝、脚跟和脚尖随动。'
        : coat
          ? '立体外套按肩、肘、腕和腰部随动。'
          : '上衣按肩宽和腰部位置随动。'}
      {product.tint ? '使用所选配色。' : '使用示例配色。'}实物外观和合身度请到店确认。
      <br />
      {sizeDescription(product, size)}
    </p>
  );
  const controls = (
    <>
      {camera.active || camera.pending ? (
        <button type="button" className={neutral} onClick={stop}>
          停止试穿
        </button>
      ) : (
        <button type="button" className={action} onClick={start}>
          同意并开启试穿相机
        </button>
      )}
      {(issue || camera.error) && (
        <p role="alert" className="text-sm text-amber-800">
          {issue || camera.error}
        </p>
      )}
    </>
  );
  return (
    <div className={picker ? 'space-y-3' : 'space-y-3 py-2'}>
      {!picker && (
        <button
          type="button"
          className={neutral}
          aria-expanded={expanded}
          onClick={() => {
            if (expanded) stop();
            expand(!expanded);
          }}
        >
          <Shirt size={17} color={tint} />
          {expanded ? '收起试穿' : shoes ? '试穿跑鞋' : coat ? '试穿外套' : '试穿上衣'}
        </button>
      )}
      {(expanded || picker) && (
        <div className={picker ? 'space-y-3' : 'space-y-3 rounded-xl border border-slate-200 bg-white p-3'}>
          {!picker && guide}
          {!camera.active && !camera.pending && (
            <Suspense fallback={<p role="status">正在加载款式…</p>}>
              {shoes ? (
                <Runner product={product} size={size} />
              ) : cut ? (
                <Outerwear color={tint} size={size} cut={cut} chart={chart} />
              ) : (
                <Jersey color={tint} size={size} number={jersey} chart={chart} />
              )}
            </Suspense>
          )}
          <video ref={camera.video} autoPlay playsInline muted hidden />
          <canvas
            ref={screen}
            aria-label={shoes ? '跑鞋随动合成' : coat ? '外套随动合成' : '上衣随动合成'}
            className={
              camera.active ? 'mx-auto max-h-[355px] w-full rounded-xl bg-slate-900 object-contain' : 'hidden'
            }
          />
          {camera.active && (
            <p role="status" className="text-sm">
              {status}
            </p>
          )}
          {picker && (camera.active || camera.pending) && controls}
          {picker}
          {picker && guide}
          {(!picker || (!camera.active && !camera.pending)) && controls}
          {!mobile && (
            <Moments
              key={JSON.stringify([product.sku, size, jersey])}
              getKey={getKey}
              composite={{ ready: camera.active && status === tracking, stop, restart: start, take }}
            />
          )}
        </div>
      )}
    </div>
  );
}
