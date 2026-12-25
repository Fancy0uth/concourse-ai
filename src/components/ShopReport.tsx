import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { action, channelName, money, time, neutral, type Report } from '../lib/shop';

export function ShopReport({ onChange }: { onChange: () => void }) {
  const [data, setData] = useState<Report>();
  const [sku, setSku] = useState('');
  const [size, setSize] = useState('');
  const [qty, setQty] = useState('');
  const [price, setPrice] = useState('');
  const [message, setMessage] = useState('');
  const [working, setWorking] = useState(false);
  const selected = data?.inventory.find(p => p.sku === sku) || data?.inventory[0];
  const option = size || Object.keys(selected?.stockBySize || {})[0];
  async function load(edit = false) {
    setWorking(true);
    setMessage('');
    try {
      const res = await fetch('/api/shop/' + (edit ? 'stock' : 'report'), {
        cache: 'no-store', method: edit ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json' },
        body: edit ? JSON.stringify({
          sku: selected?.sku, size: option, version: selected?.version,
          qty: qty === '' ? selected?.stockBySize[option] : Number(qty),
          price: Math.round(Number(price || selected?.price) * 100),
        }) : undefined,
      });
      const result = await res.json();
      if (!res.ok) throw Error(result.error || '无法读取库存。');
      setData(result);
      setPrice('');
      setQty('');
      if (edit) { onChange(); setMessage('门店已更新。待支付订单将在确认时重新校验。'); }
    } catch (err) { setMessage((err as Error).message); }
    finally { setWorking(false); }
  }
  useEffect(() => { void load(); }, []);
  const control = 'mt-1 block h-10 w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2 text-sm';
  return <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 text-slate-900">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="font-bold">T2 库存与对账</h2><p className="mt-1 text-xs text-slate-500">独立测试账本 · CNY · 不计历史演示数据及加购金额</p></div>
      <button className={neutral} disabled={working} onClick={() => load()}><RefreshCw size={15} />刷新对账</button>
    </header>
    {message && <p role="status" className="rounded-lg bg-sky-50 p-3 text-sm text-sky-900">{message}</p>}
    {data && selected && <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {[
          ['订单 / 归因', data.orders + ' / ' + data.attributed], ['订单净额', money(data.sales)],
          ['支付流水', money(data.receipts)], ['已核销优惠', money(data.discount)], ['取消 / 拒付记录', data.failureCount],
        ].map(([label, value]) => <div key={label} className="rounded-xl bg-slate-50 p-4">
          <p className="text-xs text-slate-500">{label}</p><strong className="mt-1 block text-xl tabular-nums">{value}</strong>
        </div>)}
      </div>
      <p className={'rounded-lg p-3 text-sm font-semibold ' + (data.balanced ? 'bg-emerald-50 text-emerald-900' : 'bg-red-50 text-red-900')}>
        {data.balanced ? '订单、回执、归因和库存流水一致' : '请检查差异'} · 支付 {data.paid} 笔 · 订单差异 {data.mismatch} 笔 · 库存差异 {data.drift} 项
      </p>
      <form className="grid items-end gap-3 rounded-xl bg-slate-50 p-4 text-xs font-medium sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr_auto]"
        onSubmit={e => { e.preventDefault(); void load(true); }}>
        <label className="min-w-0">测试商品
          <select className={control} value={selected.sku} onChange={e => { setSku(e.target.value); setSize(''); setQty(''); setPrice(''); }}>
            {data.inventory.map(i => <option key={i.sku} value={i.sku}>{i.name}</option>)}
          </select>
        </label>
        <label>规格<select value={option} className={control} onChange={e => { setSize(e.target.value); setQty(''); }}>
          {Object.keys(selected.stockBySize).map(s => <option key={s}>{s}</option>)}</select>
        </label>
        <label>可售数<input className={control} type="number" min="0" max="100000" step="1" value={qty} placeholder={String(selected.stockBySize[option])} onChange={e => setQty(e.target.value)} /></label>
        <label>整款单价（元）<input className={control} type="number" min="1" max="1000000" step="0.01" value={price} placeholder={String(selected.price)} onChange={e => setPrice(e.target.value)} /></label>
        <button className={action} disabled={working || (!qty && !price)}>保存调整</button>
        <p className="text-slate-500 sm:col-span-2 lg:col-span-full">{selected.sku} · 现有 {selected.stockBySize[option]} 件 · {money(selected.price * 100)} · 版本 {selected.version}</p>
      </form>
      <h3 className="pt-2 text-sm font-semibold">最近 30 笔已确认订单</h3>
      {data.recent.length === 0 && <p className="text-sm text-slate-500">尚无订单。用大屏生成购买码，手机完成测试支付后在此刷新。</p>}
      <div className="divide-y divide-slate-100">
        {data.recent.map(r => <details className="py-3 text-sm" key={r.id}>
          <summary className="cursor-pointer">
            <strong className="mr-3">{r.id}</strong>{channelName(r.channel)} · {time(r.created)} · {money(r.amount)}
          </summary>
          <div className="mt-2 break-all rounded-lg bg-slate-50 p-3 text-xs leading-6">
            <p>支付回执　{r.payment}</p>
            {r.lines.map(l => <p key={l.sku + l.size}>{l.name} · {l.size} × {l.qty} · {money(l.price * l.qty)}</p>)}
            <p>优惠 {money(r.discount)} · 净额 {money(r.amount)}</p>
          </div>
        </details>)}
      </div>
      {data.failures.length > 0 && <details className="text-sm">
        <summary className="cursor-pointer">最近的取消和拒付记录</summary>
        {data.failures.map(e => <p key={e.id} className="mt-2 break-all text-xs">{time(e.created)}　{e.status === 'canceled' ? '已取消' : '已拒付'}　{money(e.amount)}　{e.id}</p>)}
      </details>}
    </>}
  </div>;
}
