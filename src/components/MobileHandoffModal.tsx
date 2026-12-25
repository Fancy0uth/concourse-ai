import {ExpertMedia} from './ExpertMedia';
import { visitorKey } from '../lib/entry';
import { ProductService } from '../workspace/ProductService';
import { ShopPanel } from './ShopPanel';
import { useEffect, useRef, useState } from 'react';
import { request, watchVisit, type Visit } from '../lib/visit';
import { renderRichText } from '../lib/format';
import { RoutePanel } from './RoutePanel';
import { TaskCards } from './TaskCards';
import { RouteUpdate } from './RouteUpdate';

async function openVisit(generation?:number) {
  const url = new URL(location.href);
  const key = visitorKey + url.search;
  const secret = sessionStorage.getItem(key);
  const params = new URLSearchParams(url.hash.slice(1));
  const purchase = params.has('buy');
  const code = params.get(purchase ? 'buy' : 'claim');
  if (!code && secret) return { secret, data: await request('current', secret) };
  const assetId = url.searchParams.get('product');
  const data = !code && assetId ? await request('product', undefined, { assetId, generation })
    : await request(purchase ? 'buy' : 'claim', undefined, { code });
  const id = data.session.id;
  const route = '?visit=' + id;
  sessionStorage.setItem(visitorKey + route, data.secret!);
  history.replaceState(null, '', route);
  return { secret: data.secret!, data };
}

export function MobileHandoffView({ tools, generation, questions, pilotFeedback }: {pilotFeedback?: boolean; tools?: string[];generation?:number; questions?:string[]} = {}) {
  const init = useRef<ReturnType<typeof openVisit> | null>(null);
  const [visit, setVisit] = useState<Visit>();
  const [secret, setSecret] = useState('');
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const [shop, setShop] = useState(false);
  const [sending, setSending] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    // One redemption even with React StrictMode's development effect replay.
    init.current ??= openVisit(generation);
    init.current.then(({ data, secret }) => {
      if (active) { setVisit(data); setSecret(secret); }
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, []);

  const revision = useRef(0);
  useEffect(() => {
    if (!tools || !secret) return;
    let active = true;
    let known = visit?.session.mapRevision || 0;
    const refresh = () => {
      void request('current', secret).then(data => {
        if (!active) return;
        known = Math.max(known, data.session.mapRevision || 0);
        setVisit(old => old && old.session.id === data.session.id &&
          (data.session.mapRevision || 0) > (old.session.mapRevision || 0) ? data : old);
      }).catch(() => {});
    };
    // This stream is scoped to the redeemed phone, never the shared screen.
    const unsubscribe = watchVisit(secret, current => {
      if (!active) return;
      if (!current) {
        active = false;
        sessionStorage.removeItem(visitorKey + location.search);
        setSecret('');
        setVisit(undefined);
        setInput('');
        setError('会话已结束。');
      } else if ((current.mapRevision || 0) > known) refresh();
    });
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      unsubscribe();
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [secret]);
  function accept(data: Visit) {
    setVisit(old => old && data.session.id === old.session.id &&
      (data.session.mapRevision || 0) >= (old.session.mapRevision || 0) ? data : old);
  }
  async function ask(message: string,submitted?:number) {
    if (sending || !message.trim()) return;
    setSending(true);
    setError('');
    try {
      accept(await request('chat', secret, { message }));
      if(submitted===revision.current)setInput('');
      requestAnimationFrame(() => bottom.current?.scrollIntoView());
    } catch (e) { setError((e as Error).message); }
    finally { setSending(false); }
  }

  if (!visit) return <p role="status" className="mx-auto max-w-md p-10 text-center">{error || '正在接收任务…'}</p>;
  const { session, venues, product } = visit;
  const answered = session.messages.at(-1);
  async function confirmOutcome(outcome: 'resolved' | 'assistance') {
    if (sending || !answered || session.productOutcome) return;
    setSending(true);
    setError('');
    try {
      const productOutcome = await request<NonNullable<Visit['session']['productOutcome']>>(
        'product-feedback', secret, { outcome, replyId: answered.id }
      );
      setVisit(old => old?.session.id === session.id ? { ...old, session: { ...old.session, productOutcome } } : old);
    } catch (e) {
      setError((e as Error).message);
    } finally { setSending(false); }
  }
  return <main className="mx-auto flex min-h-dvh max-w-md flex-col bg-slate-50 shadow-sm">
    <header className="flex items-center justify-between bg-slate-950 px-5 py-4 text-white">
      <h1 className="font-semibold">{session.purchase ? '确认订单' : product?.guide ? '场馆指引' : product ? '商品助手' : '我的行程'}</h1>
      <button className="text-sm text-slate-300" onClick={async () => {
        try {
          await request('end', secret, {});
          sessionStorage.removeItem(visitorKey + location.search);
          setVisit(undefined);
          setSecret('');
          setError('会话已结束。');
        } catch (e) { setError((e as Error).message); }
      }}>结束会话</button>
    </header>
    <div className="flex-1 space-y-3 p-4">
      {product && <article className="rounded-xl bg-white p-4 text-sm">
        <h2 className="mb-2 font-semibold">{product.title}</h2>
        {product.guide ? <p>T2 示例路线 · 场馆导览</p> : <p>{product.sku} · 批次 {product.batch}</p>}
        <p className="mt-1 text-slate-600">{product.subtitle}</p>
      </article>}
      <TaskCards session={session} venues={venues} />
      {tools && product && <ProductService tools={tools} secret={secret} steps={session.guidance} />}
      {!session.purchase && (!tools || tools.includes('catalog')) && <button className="w-full rounded-xl bg-slate-900 p-3 text-sm font-semibold text-white" onClick={() => setShop(!shop)}>
        {shop ? '收起门店' : tools && !tools.includes('checkout') ? '查看门店商品' : '查看门店商品与购物车'}
      </button>}
      {(session.purchase || shop) && <ShopPanel mobile readOnly={!!tools && !tools.includes('checkout')} checkout={session.purchase} getKey={async () => secret}
        initial={session.activeProducts[0] && { sku: session.activeProducts[0].sku, size: session.selectedSize || '' }} />}
      {session.activeRouteId && <RoutePanel compact venues={venues} session={session} getKey={async () => secret}
        onSession={value => accept({ ...visit, session: value })} onSelectVenue={v => ask('怎么去' + v.name)} />}
      {!session.purchase && <div aria-live="polite" className="space-y-2">
        {session.messages.map(m => <div key={m.id} className={'w-fit max-w-[93%] whitespace-pre-line rounded-xl px-3 py-2 text-sm leading-6 ' +
          (m.role === 'user' ? 'ml-auto bg-blue-600 text-white' : 'bg-white text-slate-800')}>
          {renderRichText(m.text)}
          {m === session.messages.at(-1) && (m.suggestion || !!m.options?.length) && (
            <div className="mt-2 flex flex-wrap gap-2">
              {(m.suggestion ? [m.suggestion] : m.options)?.map(({ question, label }) => (
                <button key={question} className="min-h-11 rounded-lg bg-teal-700 px-3 py-2 text-white disabled:opacity-60"
                  type="button" disabled={sending} onClick={() => void ask(question)}>{label}</button>
              ))}
            </div>
          )}
          {m.ragHits?.[0]?.media&& <ExpertMedia hit={m.ragHits[0]} secret={secret}/>}
        </div>)}
      </div>}
      {pilotFeedback && product && !session.previousPackage && answered?.role === 'assistant' &&
        session.messages.at(-2)?.role === 'user' && (
        <section className="rounded-xl border border-slate-200 bg-white p-4 text-sm" aria-label="包装码反馈">
          {session.productOutcome ? <p className="break-words text-slate-700" role="status">
            {session.productOutcome.outcome === 'resolved' ? '已记录本次问题解决。' :
              '已登记本机工单 '+session.productOutcome.ticketId+'，尚未送达外部客服。'}
          </p> : <>
            <h2 className="font-semibold text-slate-900">这条回复解决了你的问题吗？</h2>
            <p className="mt-1 text-xs text-slate-500">每次访问可反馈一次。申请协助会将型号、批次和最近的问题保存到本机工单。</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button disabled={sending} className="rounded-lg bg-blue-600 px-3 py-2 font-semibold text-white disabled:opacity-50" onClick={() => confirmOutcome('resolved')}>已解决</button>
              <button disabled={sending} className="rounded-lg bg-slate-100 px-3 py-2 text-slate-900 disabled:opacity-50" onClick={() => confirmOutcome('assistance')}>仍需帮助，创建本机工单</button>
            </div>
          </>}
        </section>
      )}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <div ref={bottom} />
    </div>
    {!session.purchase && <footer className="sticky bottom-0 space-y-3 border-t border-slate-200 bg-white p-4">
      <RouteUpdate session={session} />
      <div className="flex flex-wrap gap-2">
        {(product?.guide ? ['B12 怎么走', '去咖啡店', '无障碍路线'] :
          pilotFeedback && product?.sku.startsWith('PUMA-') ? ['42 码还有货吗', '价格是多少', '会员优惠'] :
          product ? ['查看使用指引'] : questions?.length ? questions : !tools ? ['附近有咖啡店吗？', '换成 43 码', 'B12 怎么走'] :
          [...session.activeProducts.slice(0,1).map(p=>p.sku+' 库存'),...venues.filter(v=>v.type!=='origin').slice(0,2).map(v=>'怎么去'+v.name)]).map(q =>
          <button key={q} onClick={() => ask(q)} className="rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-800">{q}</button>)}
      </div>
      <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void ask(input,revision.current); }}>
        <input className="min-w-0 flex-1 rounded-xl bg-slate-100 px-3 py-2" value={input} maxLength={2000}
          aria-label="手机追问" placeholder="继续提问" onChange={e => {revision.current++;setInput(e.target.value)}} />
        <button className="rounded-xl bg-blue-600 px-4 text-white disabled:opacity-50" disabled={!input.trim() || sending}>发送</button>
      </form>
    </footer>}
  </main>;
}
