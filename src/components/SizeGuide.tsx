import { useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { request } from '../lib/visit';
import { sizeTableRow } from '../lib/variantScale';
import type { InventoryItem } from '../types';

export function SizeRows({ item }: { item: InventoryItem }) {
  const rows = Object.entries(item.stockBySize).map(([size, count]) => ({
    size, count, details: sizeTableRow(item, size),
    source: item.stockSources?.[size] || item.source || '来源待核对',
    updated: item.stockTimes?.[size] || item.updatedAt,
  }));
  const dimensions = rows.find(r => r.details)?.details;
  const stamp = (source: string, updated?: string) => '库存来源 · ' + source +
    (updated && Number.isFinite(Date.parse(updated)) ? ' · ' + new Date(updated).toLocaleString('zh-CN') : '');
  const shared = rows.length && rows.every(r => r.source === rows[0].source && r.updated === rows[0].updated)
    ? stamp(rows[0].source, rows[0].updated) : '';
  return (
    <section aria-label="商品尺寸与可用库存" className="min-w-0 space-y-2 break-words text-left text-sm text-slate-800">
      <p className="text-xs leading-5 text-slate-600">{dimensions
        ? '商品尺寸 · ' + dimensions.source + '。请与实物标签核对。'
        : '这款商品暂未提供尺寸表。'} 库存以结算时为准。</p>
      <ul className="divide-y divide-slate-200">
        {rows.map(({ size, count, details, source, updated }) => (
          <li key={size} className="space-y-1 py-2.5">
            <div className="flex items-start justify-between gap-2">
              <strong className="min-w-0 break-all text-base">{size}</strong>
              <span className={'shrink-0 rounded-md px-2 py-1 text-xs font-semibold ' +
                (count ? 'bg-teal-50 text-teal-900' : 'bg-slate-100 text-slate-600')}>
                {count ? '库存 ' + count : '缺货'}
              </span>
            </div>
            {dimensions && <p className="leading-5">{details?.label || '该规格缺少尺寸'}</p>}
            {!shared && <p className="text-xs text-slate-600">{stamp(source, updated)}</p>}
          </li>
        ))}
      </ul>
      {shared && <p className="pb-2 text-xs leading-5 text-slate-600">{shared}</p>}
    </section>
  );
}

// Only the visitor's own choice is used. Never read back a previous SKU,
// forward the recording, select the first item, or make a cart request.
export function SizeGuide({ getKey, onClose }: {
  getKey: () => Promise<string>;
  onClose: () => void;
}) {
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [catalog, setCatalog] = useState<InventoryItem[]>();
  const [sku, setSku] = useState('');
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const callbacks = useRef({ getKey, onClose });
  callbacks.current = { getKey, onClose };
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    const hide = () => { if (document.hidden) callbacks.current.onClose(); };
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      node.close();
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => callbacks.current.onClose(), 30000);
    async function load() {
      const key = await callbacks.current.getKey();
      if (!key || signal.aborted || document.hidden) return;
      const result = await request<{ catalog: InventoryItem[] }>('shop', key, undefined, signal);
      if (signal.aborted || document.hidden) return;
      setCatalog(result.catalog.filter(i => ['Apparel','Running','Racing','Eyewear'].includes(i.category)));
    }
    void load().catch(() => { if (!signal.aborted) setFailed(true); });
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [attempt]);

  const item = catalog?.find(i => i.sku === sku);
  return (
    <dialog ref={dialog} aria-labelledby={heading} onCancel={onClose}
      className="m-auto w-[min(30rem,calc(100%-1rem))] max-w-none overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-xl backdrop:bg-slate-950/70">
      <div className="flex max-h-[86dvh] flex-col">
        <div className="border-b border-slate-200 bg-slate-50 p-3 sm:p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 id={heading} className="text-lg font-semibold">按款查尺码</h2>
            <button type="button" aria-label="关闭尺码表" className="grid h-11 w-11 place-items-center rounded-lg hover:bg-slate-200" onClick={onClose}>
              <X size={20} aria-hidden />
            </button>
          </div>
          <p className="mb-3 text-xs leading-5 text-slate-600">麦克风已关，原话未发送。请按商品标签选款，30 秒后关闭。</p>
          {catalog && catalog.length > 0 && (
            <select className="h-11 w-full rounded-xl border border-slate-300 bg-white px-2 text-sm" value={sku}
              aria-label="按商品标签选款" onChange={e => setSku(e.target.value)}>
              <option value="">选择款式与编号</option>
              {catalog.map(i => <option value={i.sku} key={i.sku}>{i.name} · {i.sku}</option>)}
            </select>
          )}
        </div>
        <div key={sku} className="overflow-y-auto overscroll-contain p-4" tabIndex={item ? 0 : -1}>
          {failed ? <p role="alert" className="text-sm">暂时无法读取门店目录。
            <button type="button" className="min-h-11 px-2 text-blue-800 underline"
              onClick={() => { setFailed(false); retry(i => i + 1); }}>重新读取</button></p>
            : item ? <>
              <h3 className="mb-2 break-all font-semibold" role="status">{item.name} · {Object.keys(item.stockBySize).length} 个尺码</h3>
              <SizeRows item={item} />
            </> : <p role="status" className="text-sm text-slate-600">
              {!catalog ? '正在读取门店目录…' : catalog.length ? '选择后可查看各尺码和库存。' : '门店未发布可试穿商品。'}
            </p>}
        </div>
      </div>
    </dialog>
  );
}
