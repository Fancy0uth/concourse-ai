import { useEffect, useState } from 'react';
import { MapPin } from 'lucide-react';
import { request } from '../lib/visit';
import { time } from '../lib/shop';
type Stock = {
  code: string;
  name: string;
  location: string;
  aisle?: string;
  observed: string;
  source: string;
  expires: string;
  qty?: number;
  status: 'stale' | 'unknown' | 'changed' | 'empty' | 'available';
};
export function BranchAvailability({
  sku,
  size,
  getKey,
}: {
  sku: string;
  size: string;
  getKey: () => Promise<string>;
}) {
  const [stores, set] = useState<Stock[]>(),
    [issue, warn] = useState(''),
    [pending, wait] = useState(false);
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (!stores) return;
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [stores]);
  async function load() {
    set(undefined);
    warn('');
    wait(true);
    try {
      const key = await getKey();
      if (!key) return;
      const result = await request<{ stores: Stock[] }>('branches', key, { sku, size });
      tick(Date.now());
      set(result.stores);
    } catch {
      warn('暂时无法查询其他门店，请重试或咨询工作人员。');
    } finally {
      wait(false);
    }
  }
  return (
    <section className="mt-3 border-t border-slate-200 pt-3 text-xs">
      <button
        type="button"
        className="flex items-center gap-1 py-1.5 font-semibold text-blue-700"
        onClick={load}
        disabled={pending}
      >
        <MapPin size={15} />
        {pending ? '正在查货…' : stores ? '刷新分店库存' : '查询其他门店'}
      </button>
      {issue && <p role="status">{issue}</p>}
      {stores && (
        <div aria-live="polite" className="space-y-2 pt-1">
          <p className="text-slate-600">
            {stores.length
              ? size + ' · 仅供查货，到店前请再次核对。购物车从本店扣减。'
              : '暂无分店提供库存。'}
          </p>
          {stores.map((r) => {
            const status = Date.parse(r.expires) <= now ? 'stale' : r.status;
            const label = {
              unknown: '未提供此规格',
              changed: '商品变更，待核对',
              stale: '库存已过期',
              empty: '缺货',
              available: '余 ' + r.qty + ' 件',
            };
            return (
              <div
                className="space-y-1 break-words rounded-lg border border-slate-200 bg-white p-3 leading-5"
                key={r.code}
              >
                <div className="flex flex-wrap justify-between gap-2 text-sm">
                  <b>{r.name}</b>
                  <strong className={status === 'available' ? 'text-emerald-700' : 'text-amber-800'}>
                    {label[status]}
                  </strong>
                </div>
                <p>
                  {r.location}
                  {status === 'available' && ' · ' + r.aisle}
                </p>
                <p className="text-slate-500">
                  {r.source} · {time(r.observed)}
                </p>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
