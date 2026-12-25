import { cutOf } from '../lib/outerwear';
import { Garment, isShoe } from './Garment';
import { SizeRows } from './SizeGuide';
import { BranchAvailability } from './BranchAvailability';
import { VisualPicker } from './VisualPicker';
import { publicAddress } from '../lib/entry';
import { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  CreditCard,
  Glasses,
  Minus,
  Plus,
  QrCode,
  RefreshCw,
  ShoppingBag,
  Ticket,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { request } from '../lib/visit';
import {
  action,
  channelName,
  money,
  neutral,
  time,
  type Picked,
  type Receipt,
  type ShopState,
} from '../lib/shop';
import type { InventoryItem } from '../types';

type Storefront = ShopState & { catalog: InventoryItem[]; hasBranches?: boolean };
interface Props {
  getKey: () => Promise<string>;
  initial?: Picked;
  mobile?: boolean;
  checkout?: boolean;
  readOnly?: boolean;
  tryOn?: (choice: Picked) => void;
}

function ReceiptCard({ receipt: r }: { receipt: Receipt }) {
  return (
    <article
      aria-label="订单回执"
      className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950"
    >
      <h3 className="flex items-center gap-2 font-bold">
        <CheckCircle2 size={18} />
        测试订单已完成
      </h3>
      <div className="my-3 space-y-2 border-y border-emerald-200 py-3">
        {r.lines.map((l) => (
          <p key={JSON.stringify([l.sku, l.size, l.jersey])}>
            {l.name} · {l.size}
            {l.jersey && ' · 印号 #' + l.jersey} × {l.qty}
            <span className="block text-xs text-emerald-800">{l.aisle}</span>
          </p>
        ))}
        <p>
          {r.discount > 0 && '优惠 ' + money(r.discount) + ' · '}沙盒金额 <strong>{money(r.amount)}</strong>
        </p>
      </div>
      <div className="space-y-1 break-all text-xs leading-5">
        <p>订单号　{r.id}</p>
        <p>回执号　{r.payment}</p>
        <p>
          {r.store} · {channelName(r.channel)}
        </p>
        <p>{time(r.created)} · 未实际扣款</p>
      </div>
    </article>
  );
}

export function ShopPanel({
  getKey,
  initial,
  mobile = false,
  checkout = false,
  readOnly = false,
  tryOn,
}: Props) {
  const [data, setData] = useState<Storefront>();
  const [selection, setSelection] = useState<Picked | undefined>(initial);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [message, setMessage] = useState('');
  const [code, setCode] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [credential, setCredential] = useState('');
  const [restore, setRestore] = useState('');
  const [useCoupon, setUseCoupon] = useState(false);
  const [browsing, setBrowsing] = useState(!checkout);
  const [group, setGroup] = useState('全部');
  const idempotency = useRef<{ id: string; key: string }>();
  const keyRef = useRef(getKey);
  keyRef.current = getKey;
  const selected = data?.catalog.find((i) => i.sku === selection?.sku) || data?.catalog[0];
  const size =
    selected && selection?.size && Object.hasOwn(selected.stockBySize, selection.size)
      ? selection.size
      : Object.keys(selected?.stockBySize || {}).find((s) => selected!.stockBySize[s] > 0) ||
        Object.keys(selected?.stockBySize || {})[0] ||
        '';
  const count = selected?.stockBySize[size] ?? 0;
  const customized = selected?.category === 'Apparel' && selected.family === 'JERSEY';
  const jersey = customized && selection?.sku === selected?.sku ? selection?.jersey : undefined;
  const variants = data?.lines.filter((l) => l.sku === selected?.sku && l.size === size) || [];
  const totalQty = variants.reduce((sum, line) => sum + line.qty, 0);
  const existing = variants.find((l) => l.jersey === jersey);
  const cartQty = existing?.qty || 0;

  async function refresh() {
    const key = await keyRef.current();
    if (key) setData(await request<Storefront>('shop', key));
  }

  useEffect(() => {
    let active = true;
    keyRef
      .current()
      .then(async (key) => (key ? request<Storefront>('shop', key) : undefined))
      .then((result) => {
        if (result && active) {
          setData(result);
          setUseCoupon(!!result.quote?.discount && !!result.couponAvailable);
        }
      })
      .catch(() => {
        if (active) setFailure('库存服务暂不可用，请刷新后重试。');
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (initial) setSelection(initial);
  }, [initial?.sku, initial?.size, initial?.jersey]);

  async function run(fn: (key: string) => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    setFailure('');
    try {
      const key = await keyRef.current();
      if (key) await fn(key);
    } catch (err) {
      setFailure((err as Error).message);
      setCode('');
      await refresh().catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  async function change(endpoint: string, body: object) {
    await run(async (key) => {
      const result = await request<ShopState>(endpoint, key, body);
      setCode('');
      setData((current) => current && { ...current, ...result });
      if (endpoint === 'member') {
        setCredential(result.credential || '');
        setRestore('');
        setAgreed(false);
        setUseCoupon(false);
      }
      if (endpoint === 'cart') setMessage('购物车已更新。');
      if (endpoint === 'confirm') {
        idempotency.current = undefined;
        if (result.status === 'canceled') setMessage('已取消本次确认，购物车保留。');
        if (result.status === 'declined') setMessage('测试支付被拒，未扣库存。请重试或更换商品。');
        if (result.status === 'approved') {
          setUseCoupon(false);
          setBrowsing(false);
          await refresh().catch(() => {});
        }
      }
    });
  }

  const pay = (outcome: string) => {
    const quoteId = data?.quote?.id;
    if (!quoteId) return;
    const key = quoteId + '-' + outcome;
    if (key !== idempotency.current?.key) idempotency.current = { key, id: crypto.randomUUID() };
    void change('confirm', { outcome, quoteId, eventId: idempotency.current!.id });
  };

  const update = (item: Picked, qty: number) =>
    change('cart', { sku: item.sku, size: item.size, jersey: item.jersey, separatePrints: true, qty });
  const issue = () =>
    run(async (key) => {
      const result = await request<{ code: string }>('buy-code', key, {});
      setCode(publicAddress + '#buy=' + result.code);
    });
  const labels: Record<string, string> = {
    Running: '跑鞋',
    Racing: '跑鞋',
    'Smart Home': '数码',
    Eyewear: '眼镜',
    Spaces: '家居',
    Apparel: '服装',
  };
  const kind = (name: string) => (Object.hasOwn(labels, name) ? labels[name] : name);
  const groups = ['全部', ...new Set((data?.catalog || []).map((i) => kind(i.category)))];
  const catalog = data?.catalog.filter((i) => group === '全部' || kind(i.category) === group);
  const title = selected?.sku || '';

  return (
    <section aria-label="门店购物" className="space-y-3 text-sm text-slate-800">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-bold">{data?.store || '门店库存'}</h2>
          <p className="mt-0.5 text-[11px] text-slate-500">
            {readOnly ? '仅供查货 · 本渠道未开放结账' : '库存快照 · 沙盒结算，不涉及实际支付'}
          </p>
        </div>
        <button className={neutral} disabled={busy} onClick={() => run(refresh)}>
          <RefreshCw size={14} />
          刷新库存
        </button>
      </header>
      {!data && !failure && (
        <p role="status" className="py-6 text-center text-slate-500">
          查询库存中…
        </p>
      )}
      {data && (
        <>
          {!browsing && data.receipt && <ReceiptCard receipt={data.receipt} />}
          {!browsing && !data.receipt && !data.lines.length && (
            <p className="rounded-xl bg-slate-50 p-4 text-slate-600">
              购物车还是空的。可选购商品、试戴眼镜，或把休息室同款加入购物车。
            </p>
          )}
          {!readOnly && mobile && !data.lines.length && data.member && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-3 text-xs">
              <span>
                会员 {data.member.id} · {data.member.eligible ? '优惠券可用' : '优惠券已核销'}
              </span>
              <button
                disabled={busy}
                className="text-slate-600 underline"
                onClick={() => change('member', { action: 'leave' })}
              >
                退出并注销
              </button>
            </div>
          )}
          {!readOnly && (mobile || checkout) && (
            <button
              className="text-xs font-medium text-blue-700 underline"
              onClick={() => setBrowsing(!browsing)}
            >
              {browsing ? '收起商品目录' : '继续选购 / 更换规格'}
            </button>
          )}
          {!data.catalog.length && (
            <p role="status" className="rounded-xl bg-slate-50 p-4">
              门店暂未发布商品。
            </p>
          )}
          {browsing && selected && (
            <div className="space-y-3">
              <VisualPicker
                load={async () => request('visual', await keyRef.current())}
                disabled={busy}
                pick={(sku) => {
                  setGroup('全部');
                  setSelection({ sku, size: '' });
                  setMessage('请核对商品和规格。');
                }}
              />
              <div className="flex flex-wrap gap-1.5">
                {groups.map((g) => (
                  <button
                    type="button"
                    key={g}
                    onClick={() => {
                      setGroup(g);
                      const item = data.catalog.find((i) => g === '全部' || kind(i.category) === g);
                      if (item) setSelection({ sku: item.sku, size: '' });
                    }}
                    className={
                      'rounded-lg px-2.5 py-2 text-xs font-medium ' +
                      (group === g ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700')
                    }
                  >
                    {g}
                  </button>
                ))}
              </div>
              <select
                className="w-full rounded-xl border border-slate-200 bg-white p-2.5"
                aria-label="门店商品"
                value={title}
                onChange={(e) => setSelection({ sku: e.target.value, size: '' })}
              >
                {catalog?.map((item) => (
                  <option key={item.sku} value={item.sku}>
                    {item.name} · {money(item.price * 100)}
                  </option>
                ))}
              </select>
              <article className="rounded-xl bg-slate-50 p-3.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-semibold">{selected.name}</h3>
                    <p className="mt-1 text-xs leading-5 text-slate-600">{selected.highlight}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {selected.aisle} · {selected.sku}
                    </p>
                  </div>
                  <strong className="text-lg">{money(selected.price * 100)}</strong>
                </div>
                <div className="my-3 flex flex-wrap gap-1.5">
                  {Object.entries(selected.stockBySize).map(([option, qty]) => (
                    <button
                      type="button"
                      key={option}
                      aria-pressed={option === size}
                      onClick={() => setSelection({ sku: title, size: option, jersey })}
                      className={
                        'rounded-lg border px-2.5 py-2 text-xs ' +
                        (option === size
                          ? 'border-blue-600 bg-blue-50 text-blue-800'
                          : 'border-slate-200 bg-white')
                      }
                    >
                      {option} · {qty ? '余 ' + qty : '缺货'}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {customized && (
                    <label className="flex flex-wrap items-center gap-2 text-xs font-medium">
                      球衣印号
                      <input
                        aria-label="球衣印号"
                        inputMode="numeric"
                        maxLength={2}
                        placeholder="可选"
                        className="w-16 rounded-lg border border-slate-300 bg-white p-2 text-center text-sm"
                        value={jersey || ''}
                        onChange={(e) =>
                          setSelection({
                            sku: title,
                            size,
                            jersey: e.target.value.replace(/[^0-9]/g, '') || undefined,
                          })
                        }
                      />
                      <span className="text-slate-500">
                        可留空或输入 1–2 位数字。换号加购会新增一行，共用同尺码库存。
                      </span>
                    </label>
                  )}
                  {!readOnly && (
                    <button
                      className={action}
                      disabled={busy || !count || totalQty >= Math.min(count, 9)}
                      onClick={() => update({ sku: title, size, jersey }, cartQty + 1)}
                    >
                      <ShoppingBag size={15} />
                      {!count
                        ? '暂时无货'
                        : totalQty >= count
                          ? '库存已选完'
                          : totalQty >= 9
                            ? '已达限购数量'
                            : '加入购物车'}
                    </button>
                  )}
                  {tryOn && cutOf(selected) && (
                    <button className={neutral} onClick={() => tryOn({ sku: title, size })}>
                      换色与试穿外套
                    </button>
                  )}
                  {tryOn && isShoe(selected) && (
                    <button className={neutral} onClick={() => tryOn({ sku: title, size })}>
                      三维看鞋与试穿
                    </button>
                  )}
                  {tryOn && selected.category === 'Eyewear' && (
                    <button className={neutral} onClick={() => tryOn({ sku: title, size })}>
                      <Glasses size={17} />
                      试戴
                    </button>
                  )}
                </div>
                {((selected.category === 'Apparel' && (!tryOn || !cutOf(selected))) || (!tryOn && isShoe(selected))) && (
                  <Garment product={selected} size={size} jersey={jersey} getKey={getKey} mobile={mobile} />
                )}
                {['Apparel', 'Running', 'Racing', 'Eyewear'].includes(selected.category) && (
                  <details key={selected.sku} className="mt-3 rounded-xl border border-slate-200 bg-white px-3">
                    <summary className="cursor-pointer py-3 text-sm font-semibold text-blue-800">按尺码对照尺寸与库存</summary>
                    <SizeRows item={selected} />
                  </details>
                )}
                {selected.updatedAt && (
                  <p className="mt-2 text-[11px] text-slate-500">
                    {selected.stockSources?.[size] || selected.source || '历史样例'} · 库存更新于{' '}
                    {time(selected.stockTimes?.[size] || selected.updatedAt)}
                  </p>
                )}
                {data.hasBranches && size && (
                  <BranchAvailability
                    key={JSON.stringify([selected.sku, size])}
                    getKey={getKey}
                    sku={selected.sku}
                    size={size}
                  />
                )}
              </article>
            </div>
          )}
          {!readOnly && data.lines.length > 0 && (
            <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-3.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold">购物车</h3>
                <span>
                  合计 <strong>{money(data.subtotal)}</strong>
                </span>
              </div>
              {data.lines.map((l) => (
                <div
                  key={JSON.stringify([l.sku, l.size, l.jersey])}
                  className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3"
                >
                  <div className="min-w-0 flex-1 basis-32">
                    <p className="font-medium">{l.name}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {l.size}
                      {l.jersey && ' · 印号 #' + l.jersey} · {money(l.price)} / 件
                    </p>
                    {l.available < l.qty && (
                      <p className="mt-1 text-xs text-rose-700">
                        库存不足，{l.reserved ? `同规格其他印号已选 ${l.reserved} 件，本行可选` : '当前余'}{' '}
                        {l.available} 件。
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      className={neutral}
                      aria-label={'减少 ' + l.name + (l.jersey ? ' 印号 ' + l.jersey : '')}
                      disabled={busy}
                      onClick={() => update(l, l.qty - 1)}
                    >
                      <Minus size={14} />
                    </button>
                    {l.qty}
                    <button
                      className={neutral}
                      aria-label={'增加 ' + l.name + (l.jersey ? ' 印号 ' + l.jersey : '')}
                      disabled={busy || l.qty >= Math.min(l.available, 9 - (l.reserved || 0))}
                      onClick={() => update(l, l.qty + 1)}
                    >
                      <Plus size={14} />
                    </button>
                  </div>
                </div>
              ))}
              {mobile ? (
                <>
                  <div className="space-y-2 border-t border-slate-200 pt-3 text-xs leading-5">
                    {data.member ? (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <span className="flex items-center gap-1 font-bold text-emerald-800">
                            <Check size={15} />
                            会员 {data.member.id}
                          </span>
                          <button
                            className="text-slate-500 underline"
                            onClick={() => change('member', { action: 'leave' })}
                          >
                            退出并注销
                          </button>
                        </div>
                        {credential && (
                          <details>
                            <summary className="cursor-pointer text-blue-700">保存会员凭证</summary>
                            <p className="my-2 break-all rounded-lg bg-slate-100 p-2 font-mono">
                              {credential}
                            </p>
                            <p>此凭证仅展示一次。凭证持有人可恢复会员和用券，请妥善保管。</p>
                          </details>
                        )}
                        {data.couponAvailable ? (
                          <label className="flex items-center gap-2 rounded-xl bg-amber-50 p-3 font-semibold text-amber-950">
                            <input
                              type="checkbox"
                              checked={useCoupon}
                              onChange={(e) => setUseCoupon(e.target.checked)}
                            />
                            <Ticket size={16} />
                            使用会员满 200 减 30 元券
                          </label>
                        ) : (
                          <p>
                            {data.member.eligible
                              ? '未达到满 200 元的用券门槛，或超出当前折扣权限。'
                              : '此会员的优惠券已使用。'}
                          </p>
                        )}
                      </>
                    ) : (
                      <details>
                        <summary className="cursor-pointer text-sm font-semibold text-blue-700">
                          可选会员优惠 · 满 200 减 30 元
                        </summary>
                        <label className="my-3 flex items-start gap-2">
                          <input
                            type="checkbox"
                            checked={agreed}
                            onChange={(e) => setAgreed(e.target.checked)}
                            className="mt-1"
                          />
                          我同意加入 30 天测试会员。仅记录随机编号、有效期和用券状态，可随时注销。
                        </label>
                        <button
                          className={neutral}
                          disabled={!agreed || busy}
                          onClick={() => change('member', { action: 'enroll', consent: agreed })}
                        >
                          确认入会
                        </button>
                        <div className="mt-3 flex gap-2">
                          <input
                            className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2"
                            type="password"
                            autoComplete="off"
                            placeholder="已有会员凭证"
                            value={restore}
                            onChange={(e) => setRestore(e.target.value)}
                          />
                          <button
                            className={neutral}
                            disabled={busy || !restore}
                            onClick={() => change('member', { action: 'restore', credential: restore })}
                          >
                            恢复
                          </button>
                        </div>
                      </details>
                    )}
                  </div>
                  <button
                    disabled={busy || data.lines.some((l) => l.available < l.qty)}
                    className={neutral + ' w-full'}
                    onClick={() =>
                      change('quote', { coupon: useCoupon && data.couponAvailable ? 'WELCOME30' : null })
                    }
                  >
                    复核价格和库存
                  </button>
                  {data.quote && !!data.quote.discount === (useCoupon && data.couponAvailable) && (
                    <div className="space-y-2 rounded-xl bg-blue-50 p-3">
                      <p>
                        优惠 {money(data.quote.discount)} · 应付{' '}
                        <strong className="text-lg">{money(data.quote.amount)}</strong>
                      </p>
                      <p className="text-xs text-slate-600">
                        {data.quote.store} · 核价有效至 {new Date(data.quote.until).toLocaleTimeString()}
                        ，支付前将再次核验。
                      </p>
                      <button className={action + ' w-full'} disabled={busy} onClick={() => pay('approved')}>
                        <CreditCard size={17} />
                        确认沙盒支付
                      </button>
                      <div className="flex items-center justify-between gap-2 text-xs text-blue-900">
                        <button className="p-2" disabled={busy} onClick={() => pay('canceled')}>
                          取消本次支付
                        </button>
                        <button className="p-2" disabled={busy} onClick={() => pay('declined')}>
                          测试拒付
                        </button>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <button className={action + ' w-full'} disabled={busy} onClick={issue}>
                    <QrCode size={16} />
                    {code ? '重新生成购买码' : '生成购买码'}
                  </button>
                  {code && (
                    <div className="flex flex-col items-center gap-2 text-center text-xs">
                      <QRCodeSVG
                        aria-label="订单购买二维码"
                        value={code}
                        size={245}
                        minVersion={6}
                        marginSize={4}
                        level="M"
                      />
                      <p className="leading-5 text-slate-500">
                        扫码后在手机确认订单。单次有效，清屏或更改商品即失效。
                      </p>
                      {['127.0.0.1', 'localhost'].includes(location.hostname) && (
                        <p className="text-slate-600">本机地址请用下方链接在新标签页测试。</p>
                      )}
                      <a
                        href={code}
                        target="_blank"
                        rel="noreferrer"
                        className="font-semibold text-blue-700 underline"
                      >
                        在新标签页确认订单
                      </a>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </>
      )}
      {message && (
        <p role="status" className="rounded-lg bg-sky-50 p-3 text-sm text-sky-900">
          {message}
        </p>
      )}
      {failure && (
        <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">
          {failure}
        </p>
      )}
    </section>
  );
}
