import { sizeDescription, variantScale } from '../lib/variantScale';
import { cutOf, cuts } from '../lib/outerwear';
import { createEyewearDetector } from '../lib/visionClient';
import { createOcclusion } from '../lib/occlusion';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Camera, ShoppingBag } from 'lucide-react';
import type { Tracker } from '../lib/visionClient';
import type { InventoryItem } from '../types';
import { action, money, neutral, type Picked } from '../lib/shop';
import { Garment, isShoe } from './Garment';
import { useCamera } from '../lib/camera';
import { request } from '../lib/visit';
import { drawFit, estimate, type Fit } from '../lib/fit';

const Eyewear = lazy(() => import('./three/Eyewear'));

export function TryOn({
  getKey,
  initial,
  select,
}: {
  getKey: () => Promise<string>;
  initial?: Picked;
  select: (value: Picked) => void;
}) {
  const camera = useCamera();
  const [products, setProducts] = useState<InventoryItem[]>([]);
  const [sku, setSku] = useState(initial?.sku || 'LX-ARC-INK');
  const [preferred, setSize] = useState(initial?.size || 'M');
  const [jersey, setJersey] = useState(initial?.jersey);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const overlay = useRef<HTMLCanvasElement>(null);
  const get = useRef(getKey);
  const item = products.find((i) => i.sku === sku) || products[0];
  const size =
    !item || Object.hasOwn(item.stockBySize, preferred)
      ? preferred
      : Object.keys(item.stockBySize).find((s) => item.stockBySize[s] > 0) ||
        Object.keys(item.stockBySize)[0];
  const chosen = useRef({ item, size });
  chosen.current = { item, size };

  useEffect(() => {
    let canceled = false;
    (async () => {
      try {
        const key = await get.current();
        if (canceled || !key) return;
        const { catalog } = await request<{ catalog: InventoryItem[] }>('shop', key);
        if (!canceled) {
          const list = catalog.filter(
            (i) => i.category === 'Eyewear' && ['ARC', 'LOOP'].includes(i.family || '') && i.tint
          );
          list.push(...catalog.filter((i) => isShoe(i) || i.category === 'Apparel'));
          setProducts(list);
          if (!list.length) setError('暂未配置可试戴或试穿的商品。');
        }
      } catch {
        if (!canceled) setError('无法查询试戴目录，请返回门店重试。');
      }
    })();
    return () => {
      canceled = true;
    };
  }, []);

  useEffect(() => {
    if (!camera.active) return;
    const canvas = overlay.current!;
    const video = camera.video.current!;
    const ctx = canvas.getContext('2d')!;
    let model: Tracker | undefined;
    const foreground = createOcclusion();
    let layer: ReturnType<typeof import('./three/Eyewear').eyewearLayer> | undefined;
    let alive = true;
    let frame = 0,
      lastTime = -1;
    let last: Fit | undefined;
    function fail() {
      if (!alive) return;
      setError('本地人脸定位暂不可用。请检查模型文件，或使用三维商品预览。');
      camera.stop();
    }
    async function detect(now: number) {
      if (!model || !alive) return;
      if (now - lastTime < 65 || video.readyState < 2) {
        frame = requestAnimationFrame(detect);
        return;
      }
      const elapsedMs = now - lastTime;
      lastTime = now;
      if (video.videoWidth !== canvas.width || video.videoHeight !== canvas.height) {
        last = undefined;
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
      }
      try {
        const { points: faces, mask } = await model.process(video, now);
        if (!alive) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        last = faces.length === 1 ? estimate(faces[0], canvas.width, canvas.height, last, elapsedMs) : undefined;
        const { item: choice, size: fitSize } = chosen.current;
        if (last && choice) {
          if (layer) {
            try {
              layer.draw(ctx, last, choice, fitSize);
            } catch {
              layer.close();
              layer = undefined;
              setError('三维显示已中断，当前为平面试戴。');
            }
          }
          if (!layer)
            drawFit(
              ctx,
              last,
              choice.tint!,
              choice.family === 'LOOP',
              fitSize,
              variantScale(choice, fitSize)?.width
            );
          canvas.dataset.surface = layer ? 'mesh' : 'outline';
          canvas.dataset.occlusion = foreground.restore(ctx, null, mask, faces[0], 'eyewear')
            ? 'layers'
            : 'landmarks';
          setStatus('已定位 · 实时试戴');
        } else {
          delete canvas.dataset.surface;
          delete canvas.dataset.occlusion;
          setStatus(faces.length > 1 ? '检测到多人，请单人入镜。' : '请面向镜头，并保持双眼可见。');
        }
        frame = requestAnimationFrame(detect);
      } catch {
        fail();
      }
    }
    (async () => {
      setStatus('正在加载本地人脸定位…');
      try {
        model = await createEyewearDetector();
        if (!alive) {
          model.close();
          return;
        }
        try {
          const { eyewearLayer } = await import('./three/Eyewear');
          if (!alive) return;
          layer = eyewearLayer();
        } catch {
          if (!alive) return;
          setError('本机无法显示三维镜架，当前为平面试戴。');
        }
        frame = requestAnimationFrame(detect);
      } catch {
        fail();
      }
    })();
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      layer?.close();
      model?.close();
      foreground.close();
      delete canvas.dataset.surface;
      delete canvas.dataset.occlusion;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [camera.active]);

  if (!item)
    return (
      <p role="status" className="text-sm text-slate-600">
        {error || '正在查询可试戴商品…'}
      </p>
    );
  const groups = [
    { label: '眼镜', items: products.filter((i) => i.category === 'Eyewear') },
    { label: '跑鞋', items: products.filter(isShoe) },
    { label: '上衣', items: products.filter((i) => i.category === 'Apparel' && !cutOf(i)) },
    { label: '外套', items: products.filter((i) => cutOf(i)) },
  ].filter((row) => row.items.length);
  function pick(value: string) {
    camera.stop();
    setJersey(undefined);
    setError('');
    setSku(value);
  }
  const tabs = groups.length > 1 && (
    <div className="flex gap-1 rounded-xl bg-slate-100 p-1" role="group" aria-label="试穿品类">
      {groups.map(({ label, items }) => (
        <button
          type="button"
          key={label}
          aria-pressed={items.includes(item)}
          disabled={items.includes(item)}
          className={
            'flex-1 min-h-10 rounded-lg px-2 text-sm font-semibold ' +
            (items.includes(item) ? 'bg-white shadow-sm text-blue-800' : 'text-slate-600')
          }
          onClick={() => pick(items[0].sku)}
        >
          {label}
        </button>
      ))}
    </div>
  );
  if (item.category !== 'Eyewear') {
    const styles = groups.find((g) => g.items.includes(item))!.items;
    const cut = cutOf(item);
    const availableCuts = [...new Set(styles.flatMap((v) => (cutOf(v) ? [cutOf(v)!] : [])))];
    const variants = styles.filter((v) => cutOf(v) === cut);
    const custom = item.category === 'Apparel' && item.family === 'JERSEY';
    const choices = (
      <>
        {cut && (
          <div className="space-y-2">
            <div role="group" aria-label="外套版型" className="grid grid-cols-2 gap-1.5">
              {availableCuts.map((value) => (
                <button
                  key={value}
                  aria-pressed={value === cut}
                  className={
                    'min-h-10 rounded-xl border px-2 font-medium ' +
                    (value === cut
                      ? 'border-blue-600 bg-blue-50 text-blue-800'
                      : 'border-slate-200 bg-white text-slate-700')
                  }
                  onClick={() => pick(styles.find((v) => cutOf(v) === value)!.sku)}
                >
                  {cuts[value]}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="外套配色">
              {variants.map((v) => (
                <button
                  className={neutral + (v === item ? ' ring-2 ring-blue-500' : '')}
                  key={v.sku}
                  onClick={() => pick(v.sku)}
                  aria-pressed={v === item}
                  aria-label={'选色 ' + (v.color || v.name)}
                >
                  <span
                    className="size-4 rounded-full ring-1 ring-black/10"
                    style={{ background: v.tint || '#395b83' }}
                  />
                  {v.color || v.name}
                </button>
              ))}
            </div>
          </div>
        )}
        <p className="text-xs leading-5 text-slate-600">
          {item.highlight} · {item.aisle}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(item.stockBySize).map(([value, count]) => (
            <button
              type="button"
              key={value}
              onClick={() => setSize(value)}
              aria-pressed={size === value}
              className={neutral + (value === size ? ' ring-2 ring-blue-500' : '')}
            >
              {value} · {count ? '余 ' + count : '缺货'}
            </button>
          ))}
        </div>
        {custom && (
          <label className="flex items-center gap-3 text-sm">
            球衣印号
            <input
              aria-label="球衣印号"
              inputMode="numeric"
              maxLength={2}
              placeholder="可选"
              className="w-20 rounded-lg border border-slate-300 bg-white p-2"
              value={jersey || ''}
              onChange={(e) => setJersey(e.target.value.replace(/[^0-9]/g, '') || undefined)}
            />
            <span className="text-xs text-slate-500">1–2 位数字</span>
          </label>
        )}
        <button
          className={action}
          disabled={!item.stockBySize[size]}
          onClick={() => select({ sku: item.sku, size, ...(custom && jersey ? { jersey } : {}) })}
        >
          <ShoppingBag size={16} />
          带此款去选购
        </button>
        {item.updatedAt && (
          <p className="text-xs leading-5 text-slate-600">
            {item.stockSources?.[size] || item.source || '历史样例'} ·{' '}
            {new Date(item.stockTimes?.[size] || item.updatedAt).toLocaleString('zh-CN')}
          </p>
        )}
      </>
    );
    return (
      <section aria-label="虚拟试穿" className="space-y-3 text-sm text-slate-800">
        {tabs}
        <label className="block font-semibold">
          选款
          <select
            value={item.sku}
            aria-label="试穿款式"
            onChange={(e) => pick(e.target.value)}
            className="mt-1.5 block w-full rounded-xl border border-slate-300 bg-white p-2.5 text-sm font-medium"
          >
            {styles.map((value) => (
              <option key={value.sku} value={value.sku}>
                {value.name} · {money(value.price * 100)}
              </option>
            ))}
          </select>
        </label>
        {!cut && choices}
        <Garment
          key={isShoe(item) ? 'feet' : cut ? 'coat' : 'top'}
          product={item}
          size={size}
          jersey={custom ? jersey : undefined}
          getKey={getKey}
          mobile={false}
          picker={cut ? choices : undefined}
          open
        />
      </section>
    );
  }
  const family = item.family;
  const glasses = products.filter((p) => p.category === 'Eyewear');
  const options = glasses.filter((p) => p.family === family);
  return (
    <section aria-label="虚拟试戴" className="space-y-3 text-sm">
      {tabs}
      <header className="flex items-start justify-between gap-2">
        <div>
          <h2 className="font-bold text-slate-900">{item.name}</h2>
          <p className="mt-1 text-xs text-slate-600">{item.highlight}</p>
        </div>
        <strong className="text-lg">{money(item.price * 100)}</strong>
      </header>
      <div className={camera.active ? 'relative overflow-hidden rounded-xl bg-black' : 'hidden'}>
        <video
          ref={camera.video}
          muted
          autoPlay
          playsInline
          aria-label="试戴相机"
          className="block max-h-[370px] w-full -scale-x-100 object-contain"
        />
        <canvas
          ref={overlay}
          aria-label="人脸试戴合成"
          className="pointer-events-none absolute inset-0 h-full w-full -scale-x-100 object-contain"
        />
        <p
          className="absolute bottom-3 left-3 rounded-lg bg-black/70 px-2.5 py-1.5 text-xs text-white"
          role="status"
        >
          {status}
        </p>
      </div>
      {!camera.active && (
        <Suspense fallback={<p>加载商品模型…</p>}>
          <Eyewear product={item} size={size} />
        </Suspense>
      )}
      <div className="flex flex-wrap gap-2">
        {['ARC', 'LOOP'].map((f, i) => (
          <button
            type="button"
            key={f}
            className={neutral + (family === f ? ' ring-2 ring-blue-500' : '')}
            aria-pressed={family === f}
            disabled={!glasses.some((p) => p.family === f)}
            onClick={() =>
              setSku(
                (glasses.find((p) => p.family === f && p.color === item.color) ||
                  glasses.find((p) => p.family === f))!.sku
              )
            }
          >
            {['弧光方框', '圆屿圆框'][i]}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {options.map((p) => (
          <button
            type="button"
            key={p.sku}
            aria-pressed={p.sku === item.sku}
            onClick={() => setSku(p.sku)}
            className={neutral + (p.sku === item.sku ? ' bg-slate-50 ring-2 ring-blue-500' : '')}
          >
            <span className="h-4 w-4 rounded-full" style={{ backgroundColor: p.tint }} />
            {p.color || p.name}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {Object.entries(item.stockBySize).map(([value, count]) => (
          <button
            key={value}
            className={neutral + (value === size ? ' ring-2 ring-blue-500' : '')}
            aria-pressed={value === size}
            onClick={() => setSize(value)}
          >
            {value} · {count ? '余 ' + count : '缺货'}
          </button>
        ))}
      </div>
      <p className="text-xs leading-5 text-slate-600">
        {sizeDescription(item, size)}
        <br />
        相机与人脸关键点只在浏览器内用于试戴，不上传、不保存。合成效果仅供参考，尺码以实物为准。
      </p>
      <div className="flex flex-wrap gap-2">
        {camera.active || camera.pending ? (
          <button className={neutral} onClick={camera.stop}>
            关闭试戴相机
          </button>
        ) : (
          <button
            className={neutral}
            onClick={() => {
              setError('');
              void camera.start();
            }}
          >
            <Camera size={15} />
            同意并开启试戴
          </button>
        )}
        <button
          className={action}
          disabled={!item.stockBySize[size]}
          onClick={() => select({ sku: item.sku, size })}
        >
          <ShoppingBag size={16} />
          带此款去选购
        </button>
      </div>
      {(camera.error || error) && (
        <p role="alert" className="text-sm text-amber-800">
          {camera.error || error}
        </p>
      )}
    </section>
  );
}
