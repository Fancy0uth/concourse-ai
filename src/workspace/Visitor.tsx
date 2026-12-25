import { VisualPicker } from '../components/VisualPicker';
import { lazy, useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  AudioLines,
  ChevronRight,
  Headphones,
  Headset,
  MessageSquare,
  Mic,
  MicOff,
  Minus,
  Plus,
  RotateCcw,
  ShoppingBag,
  Square,
  Star,
  Video,
  Volume2,
} from 'lucide-react';
import { publication } from '../lib/entry';
import { useLiveMedia } from '../lib/liveMedia';
import { request } from '../lib/visit';
import { ContactButton } from './PrivateContact';
import { ExpertMedia, type Attachment } from '../components/ExpertMedia';
import type { AvatarProfile, Venue, PromptSuggestion } from '../types';
import {
  Badge,
  caseLabel,
  checked,
  err,
  events,
  Failure,
  label,
  Loading,
  money,
  short,
  theme,
  ticketState,
  type Channel,
} from './core';
import { renderRichText } from '../lib/format';
import { useComposer } from './composer';
import type { Draft } from './Studio';
import './visitor.css';

const Display = lazy(() =>
  import('../components/PhysicalKioskView').then((x) => ({ default: x.PhysicalKioskView }))
);
const Mobile = lazy(() =>
  import('../components/MobileHandoffModal').then((x) => ({ default: x.MobileHandoffView }))
);
const Moment = lazy(() => import('../components/Moments').then((x) => ({ default: x.MomentReceiver })));
type Config = Pick<
  Draft,
  | 'name'
  | 'engine'
  | 'accent'
  | 'portrait'
  | 'device'
  | 'welcome'
  | 'leadCapture'
  | 'questions'
  | 'tools'
  | 'agents'
  | 'voice'
> & { channel: Channel; generation: number; version: number; guideName?: string };
export type Hit = {
  media?: Attachment;
  id: string;
  title: string;
  page?: number;
  sheet?: number;
  section: number;
  quote: string;
  method: string;
  sourceType: string;
  ocr?: boolean;
};
export type Action = (action: string, args?: Record<string, unknown>) => void;
type Choice = {
  type: 'product';
  name: string;
  sku: string;
  source: string;
  highlight: string;
  price: number;
  preferred: string;
  updated?: string;
  aisle?: string;
  sizes: [string, number][];
};
type Card =
  | Choice
  | { type: 'action'; label: string; action: string; args: Record<string, unknown> }
  | { type: 'account'; label: string };
export type Message = {
  id: string;
  body: string;
  sender: string;
  cards: Card[];
  reference?: Hit;
  created_at: string;
};
type Line = { name: string; sku: string; price: number; size: string; qty: number };
type Basket = {
  lines: Line[];
  member: boolean;
  subtotal: number;
  couponAvailable: boolean;
  quote?: { amount: number; id: string };
  receipt?: { id: string; amount: number };
};
export type Thread = {
  id: string;
  status: string;
  messages: Message[];
  agent: string;
  cases: {
    id: string;
    kind: string;
    status: string;
    external?: string;
    externalState?: string;
    notification?: string;
    sms?: boolean;
    slot?: string;
  }[];
  created_at: string;
  updated_at: string;
  channel: Channel;
  assignee?: string;
  reviewed?: { score: number; note: string };
  sku?: string;
  lead?: string;
  steps?: string[];
  rating?: number;
  cart?: Basket;
  resolved?: boolean;
};
const publicAPI = async <T,>(path: string, key?: string, body?: object): Promise<T> => {
  const res = await checked(
    await fetch(publication + '/api/' + path, {
      headers: {
        ...(key ? { Authorization: 'Bearer ' + key } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(32000),
    })
  );
  return res.json();
};
function Kiosk({ config }: { config: Config }) {
  const [data, set] = useState<{
    generation: number;
    mapRevision?: number;
    venueName?: string;
    welcome?: string;
    prompts?: { label: string; text: string }[];
    venues: Venue[];
    avatar: AvatarProfile;
    publicQuestions: PromptSuggestion[];
  }>();
  const [issue, warn] = useState('');
  useEffect(() => {
    let active = true;
    function checkPage(current: Config | NonNullable<typeof data>) {
      if (!active) return;
      if (current.generation !== config.generation) {
        location.reload();
        return;
      }
      if ('venues' in current)
        set((previous) => (previous && previous.mapRevision === current.mapRevision ? previous : current));
    }
    const stopped = (e: unknown) => {
      if (!active) return;
      if (e instanceof Failure && [403, 404, 410].includes(e.status)) set(undefined);
      warn(err(e));
    };
    void request<NonNullable<typeof data>>('display').then(checkPage).catch(stopped);
    const timer = window.setInterval(
      () =>
        void publicAPI<Config>('config')
          .then((current) => {
            checkPage(current);
            if (active && current.generation === config.generation)
              return request<NonNullable<typeof data>>('display').then(checkPage);
          })
          .catch(stopped),
      15000
    );
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [config.generation]);
  if (!data) return <Loading issue={issue} />;
  return (
    <main className="mx-auto max-w-[1440px] p-5">
      <Display
        venues={data.venues}
        configuredPrompts={data.prompts}
        guideName={config.guideName}
        mapRevision={data.mapRevision}
        venueName={data.venueName}
        welcome={data.welcome}
        activeAvatar={data.avatar}
        publicQuestions={data.publicQuestions}
        language="zh-CN"
        fixedDevice={config.device}
        generation={config.generation}
        catalogEnabled={config.tools.includes('catalog')}
        checkoutEnabled={config.tools.includes('checkout')}
      />
    </main>
  );
}
function Product({
  item,
  act,
  buy,
  disabled,
}: {
  item: Choice;
  act: Action;
  buy: boolean;
  disabled: boolean;
}) {
  const [size, choose] = useState(item.preferred);
  return (
    <div className="lx-product">
      <small>
        {item.source} · {item.updated ? new Date(item.updated).toLocaleString('zh-CN') : '时间待核对'}
      </small>
      <strong>{item.name}</strong>
      <p>{item.highlight}</p>
      <small>
        {item.sku} · {item.aisle} · {item.sizes.map(([s, n]) => s + ' 余' + n).join(' / ')}
      </small>
      <b>{money(item.price)}</b>
      <div className="lx-row">
        <button disabled={disabled} className="lx-link" onClick={() => act('select', { sku: item.sku })}>
          选中此款
        </button>
        {buy && (
          <>
            <select
              aria-label={item.name + '规格'}
              disabled={disabled}
              value={size}
              onChange={(e) => choose(e.target.value)}
            >
              {item.sizes.map(([s, n]) => (
                <option key={s} value={s}>
                  {s} · 余 {n}
                </option>
              ))}
            </select>
            <button
              className="lx-btn"
              disabled={disabled}
              onClick={() => act('line', { sku: item.sku, size, qty: 1 })}
            >
              加购
            </button>
          </>
        )}
      </div>
    </div>
  );
}
function Cart({ cart, act, busy }: { cart: Basket; act: Action; busy: boolean }) {
  return (
    <details className="lx-basket">
      <summary>
        <ShoppingBag />
        购物车 · {cart.lines.length} 款 <b>{money(cart.subtotal)}</b>
        {cart.couponAvailable && <span>可减 ¥30</span>}
        <ChevronRight />
      </summary>
      {cart.lines.map((row) => (
        <div key={row.sku + row.size} className="lx-between">
          <span>
            {row.name} · {row.size}
          </span>
          <div className="lx-row">
            <button
              className="lx-icon"
              disabled={busy}
              aria-label="减少"
              onClick={() => act('line', { sku: row.sku, size: row.size, qty: row.qty - 1 })}
            >
              <Minus />
            </button>
            {row.qty}
            <button
              disabled={busy || row.qty >= 9}
              className="lx-icon"
              aria-label="增加"
              onClick={() => act('line', { sku: row.sku, size: row.size, qty: row.qty + 1 })}
            >
              <Plus />
            </button>
          </div>
        </div>
      ))}
      <div className="lx-row">
        {cart.member ? (
          <button disabled={busy} className="lx-link" onClick={() => act('member', { consent: false })}>
            注销试用会员
          </button>
        ) : (
          <button disabled={busy} className="lx-link" onClick={() => act('ask', { text: '查看优惠' })}>
            会员优惠
          </button>
        )}
        {cart.lines.length > 0 && (
          <button
            disabled={busy}
            className="lx-btn primary"
            onClick={() => act('quote', { coupon: cart.couponAvailable })}
          >
            核价结账
          </button>
        )}
      </div>
    </details>
  );
}
function Digital({ config }: { config: Config }) {
  const storage = 'lx.public.' + publication;
  const [thread, set] = useState<Thread>();
  const [busy, spin] = useState(false);
  const [issue, warn] = useState('');
  const [expired, expire] = useState(false);
  const { text: input, write, complete } = useComposer();
  const questionField = useRef<HTMLInputElement>(null);
  const initial = useRef<Promise<{ secret: string; thread: Thread }>>();
  const bearer = useRef('');
  const posting = useRef(false);
  const bottom = useRef<HTMLDivElement>(null);
  const latest = useRef<Thread>();
  const spoken = useRef('');
  const live = useLiveMedia({
    getSecret: async () => bearer.current,
    reviewGates: !input && !busy && thread?.status === 'bot',
    onText: (text) => {
      if (posting.current) write(input ? input + ' ' + text : text);
      else void act('ask', { text });
    },
  });
  const reset = useCallback(() => {
    sessionStorage.removeItem(storage);
    expire(true);
    set(undefined);
    latest.current = undefined;
    bearer.current = '';
    live.disconnect();
  }, [storage]);
  function update(row: Thread) {
    const old = latest.current;
    if (!bearer.current || (old && old.id !== row.id)) return;
    if (
      old &&
      (new Date(old.updated_at) > new Date(row.updated_at) ||
        BigInt(old.messages.at(-1)?.id || 0) > BigInt(row.messages.at(-1)?.id || 0))
    )
      return;
    latest.current = row;
    set(row);
  }
  useEffect(() => {
    let running = true;
    initial.current ??= (async () => {
      const secret = sessionStorage.getItem(storage);
      if (secret) {
        try {
          return { secret, thread: await publicAPI<Thread>('current', secret) };
        } catch (e) {
          if (!(e instanceof Failure) || ![401, 410].includes(e.status)) throw e;
          sessionStorage.removeItem(storage);
        }
      }
      return publicAPI<{ secret: string; thread: Thread }>('start', '', { generation: config.generation });
    })();
    initial.current
      .then((data) => {
        if (!running) return;
        sessionStorage.setItem(storage, data.secret);
        bearer.current = data.secret;
        spoken.current = data.thread.messages.at(-1)?.id || '';
        update(data.thread);
      })
      .catch((e) => {
        if (running) warn(err(e));
      });
    return () => {
      running = false;
    };
  }, []);
  const id = thread?.id;
  useEffect(() => {
    if (!id) return;
    let running = true;
    const key = bearer.current;
    const sync = () => {
      void publicAPI<Thread>('current', key)
        .then((r) => {
          if (running) update(r);
        })
        .catch((e) => {
          if (running && e instanceof Failure && [401, 403, 410].includes(e.status)) reset();
        });
    };
    const off = events(publication + '/api/events', { Authorization: 'Bearer ' + key }, sync, reset);
    sync();
    return () => {
      running = false;
      off();
    };
  }, [id, reset]);
  const last = thread?.messages.at(-1);
  useEffect(() => {
    if (!thread || !last) return;
    const element = bottom.current;
    if (element) element.scrollTop = element.scrollHeight;
    if (thread.status === 'closed') live.disconnect();
    if (last.id === spoken.current) return;
    spoken.current = last.id;
    if (live.connected && thread.status !== 'closed' && ['operator', 'assistant'].includes(last.sender))
      void live.speak(last.body);
  }, [last?.id, thread?.status]);
  async function act(action: string, args: Record<string, unknown> = {}, submitted = false) {
    if (posting.current || !bearer.current) return;
    posting.current = true;
    spin(true);
    warn('');
    if (action === 'ask') live.interrupt();
    const key = bearer.current;
    const body = { nonce: crypto.randomUUID(), action, args };
    try {
      const result = await publicAPI<Thread>('action', key, body).catch((e) => {
        if (e instanceof Failure) throw e;
        return publicAPI<Thread>('action', key, body);
      });
      update(result);
      if (submitted && key === bearer.current) complete();
    } catch (e) {
      if (e instanceof Failure && [401, 410].includes(e.status)) reset();
      else warn(err(e));
    } finally {
      posting.current = false;
      spin(false);
    }
  }
  async function connect(next: 'text' | 'video' | 'audio') {
    live.disconnect();
    if (next === 'text') return;
    if (await live.start(next === 'audio')) {
      const line = latest.current?.messages.filter((v) => v.sender !== 'visitor').at(-1)?.body;
      if (line) void live.speak(line);
    }
  }
  if (expired)
    return (
      <div className="lx-empty">
        <h2>当前会话已失效</h2>
        <p>渠道已更新或会话已到期。</p>
        <button className="lx-btn" onClick={() => location.reload()}>
          重新打开
        </button>
      </div>
    );
  if (!thread) return <Loading issue={issue} again={() => location.reload()} />;
  const active = thread.status !== 'closed';
  const manual = thread.status !== 'bot';
  const canBuy = config.tools.includes('checkout') && config.agents.includes('sales');
  const realtime = live.connected || live.mode === 'connecting';
  return (
    <main className={'lx-guest ' + config.channel} style={theme(config.accent)}>
      <div className="lx-console">
        <aside className="lx-screen">
          <img src={config.portrait} alt="" hidden={live.mode === 'video'} />
          <video
            ref={live.video}
            autoPlay
            playsInline
            muted
            hidden={live.mode !== 'video'}
            aria-label="实时数字人"
          />
          <div className="lx-signal">
            <span />
            {live.mode === 'video'
              ? live.engine?.name + ' · 实时视频' + (config.guideName ? ' · ' + config.guideName : '')
              : live.mode === 'audio'
                ? '实时语音'
                : live.mode === 'connecting'
                  ? '正在连接'
                  : '静态封面'}
          </div>
          <div className="lx-screen-caption">
            <small>
              {live.speaking
                ? '正在播报'
                : live.hearing
                  ? '正在聆听'
                  : config.channel === 'app'
                    ? 'App 服务窗口'
                    : '在线服务'}
            </small>
            <h1>{config.name}</h1>
            {active && (
              <div className="lx-modes">
                <button aria-pressed={!realtime} onClick={() => connect('text')}>
                  <MessageSquare />
                  文字
                </button>
                <button
                  aria-pressed={realtime && live.mode === 'audio'}
                  disabled={!live.status?.speech}
                  onClick={() => connect('audio')}
                >
                  <AudioLines />
                  语音
                </button>
                <button
                  aria-pressed={realtime && live.mode === 'video'}
                  disabled={!live.status?.video}
                  onClick={() => connect('video')}
                >
                  <Video />
                  视频
                </button>
              </div>
            )}
          </div>
        </aside>
        <section className="lx-dialogue">
          <header className="lx-between">
            <div className="lx-row">
              <Headset />
              <b>{label(thread.agent)}</b>
              <Badge value={thread.status} />
            </div>
            {active && (
              <button className="lx-link" disabled={busy} onClick={() => act('finish')}>
                结束会话
              </button>
            )}
          </header>
          <div className="lx-transcript" ref={bottom} role="log" aria-label="会话记录">
            {thread.messages.map((m) => (
              <div className={'lx-chat ' + m.sender} key={m.id}>
                <small>
                  {m.sender === 'visitor' ? '我' : m.sender === 'operator' ? '人工坐席' : config.name}
                </small>
                <div className="lx-bubble">{renderRichText(m.body)}</div>
                {m.reference?.media && active && <ExpertMedia hit={m.reference} secret={bearer.current} />}
                {m.reference && (
                  <small>
                    引用 · {m.reference.method === 'hybrid' ? '混合检索' : '关键词'} · 片段{' '}
                    {m.reference.section}
                  </small>
                )}
                {m.cards.length > 0 && active && !manual && (
                  <div className="lx-card-choices">
                    {m.cards.map((c, i) =>
                      c.type === 'product' ? (
                        <Product key={c.sku} item={c} act={act} buy={canBuy} disabled={busy} />
                      ) : c.type === 'account' ? (
                        <a
                          key={i}
                          className="lx-btn"
                          href={'/?entry=' + publication.slice(3) + '#subscription'}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {c.label}
                        </a>
                      ) : (
                        <button
                          className="lx-btn"
                          key={i}
                          disabled={
                            busy ||
                            (['confirm', 'decline'].includes(c.action) &&
                              c.args.quoteId !== thread.cart?.quote?.id)
                          }
                          onClick={() => act(c.action, c.args)}
                        >
                          {c.label}
                        </button>
                      )
                    )}
                  </div>
                )}
              </div>
            ))}
            {busy && <small role="status">正在处理…</small>}
            {thread.cases.map((c) => (
              <div className="lx-case" key={c.id}>
                {label(c.kind)} {short(c.id)} · {caseLabel(c.kind, c.status)}{' '}
                {c.external && '· 外部编号 #' + c.external}
                {c.externalState && ' · 外部' + ticketState(c.externalState)}
              </div>
            ))}
            {!active && (
              <div className="lx-rating">
                <strong>{thread.rating ? '感谢评价' : '这次服务怎么样？'}</strong>
                <div className="lx-row">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      aria-label={n + ' 星'}
                      key={n}
                      disabled={busy || !!thread.rating}
                      onClick={() => act('rate', { rating: n })}
                    >
                      <Star fill={thread.rating && n <= thread.rating ? 'currentColor' : 'transparent'} />
                    </button>
                  ))}
                </div>
                <button
                  className="lx-btn"
                  onClick={() => {
                    sessionStorage.removeItem(storage);
                    location.reload();
                  }}
                >
                  <RotateCcw />
                  开始新会话
                </button>
              </div>
            )}
          </div>
          {active && (
            <footer>
              {thread.cart && !manual && <Cart cart={thread.cart} act={act} busy={busy} />}
              {issue && (
                <div role="alert" className="lx-error">
                  {issue}
                </div>
              )}
              {live.notice && (
                <p className="lx-warn" role="status">
                  {live.notice}
                </p>
              )}
              {live.gateDraft && (
                <section className="lx-audio-row" aria-label="核对门号">
                  <span role="status">未发送 · {live.gateDraft.text}</span>
                  <button type="button" className="lx-link" onClick={() => {
                    if (input || questionField.current?.value) return;
                    const text = live.takeGateDraft();
                    if (!text) return;
                    write(text);
                    questionField.current?.focus();
                  }}>关麦并编辑</button>
                  <button type="button" className="lx-link" onClick={live.clearProposal}>取消</button>
                </section>
              )}
              {realtime && (
                <div className="lx-audio-row">
                  <button
                    className="lx-link"
                    disabled={!live.connected || live.requesting}
                    onClick={() => live.toggleMic()}
                  >
                    {live.mic ? <MicOff /> : <Mic />}
                    {live.mic ? '关闭麦克风' : '打开麦克风'}
                  </button>
                  {live.speaking && (
                    <button className="lx-link" onClick={() => live.interrupt()}>
                      <Square />
                      打断
                    </button>
                  )}
                  {!live.canPlay && (
                    <button className="lx-link" onClick={() => live.resume()}>
                      <Volume2 />
                      播放声音
                    </button>
                  )}
                  <small>{live.mic ? '正在识别，可随时关闭' : '开启后用于实时识别'}</small>
                </div>
              )}
              <form
                className="lx-compose"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (input.trim()) void act('ask', { text: input }, true);
                }}
              >
                <input
                  ref={questionField}
                  value={input}
                  onChange={(e) => { live.clearProposal(); write(e.target.value); }}
                  maxLength={1000}
                  autoComplete="off"
                  aria-label="发送消息"
                  placeholder={manual ? '发送给人工坐席…' : '输入问题，或告诉我你的需求…'}
                />
                <button disabled={busy || !input.trim()} aria-label="发送">
                  <ArrowUp />
                </button>
              </form>
              <div className="lx-between">
                {config.leadCapture ? (
                  <ContactButton key={thread.id} id={thread.id} secret={bearer.current} />
                ) : (
                  <small>AI 服务 · 订单仅供试用</small>
                )}
                {!manual && config.tools.includes('catalog') && config.agents.includes('discovery') && (
                  <VisualPicker
                    key={thread.id}
                    disabled={busy}
                    load={() => publicAPI('visual', bearer.current)}
                    pick={(sku) => void act('ask', { text: '查看商品 ' + sku })}
                  />
                )}
                {!manual && (
                  <button className="lx-link" disabled={busy} onClick={() => act('handoff')}>
                    <Headphones />
                    转人工
                  </button>
                )}
                <button className="lx-link" disabled={busy} onClick={() => act('finish', { resolved: true })}>
                  确认已解决
                </button>
              </div>
            </footer>
          )}
        </section>
      </div>
    </main>
  );
}
export default function Visitor() {
  const [config, set] = useState<Config>();
  const [issue, warn] = useState('');
  useEffect(() => {
    void publicAPI<Config>('config')
      .then((r) => {
        set(r);
        document.title = r.name + ' · Concourse AI';
      })
      .catch((e) => warn(err(e)));
  }, []);
  if (!config) return <Loading issue={issue} again={() => location.reload()} />;
  if (['web', 'app'].includes(config.channel)) return <Digital config={config} />;
  const params = new URLSearchParams(location.search);
  if (config.channel === 'kiosk') {
    if (params.has('moment') || location.hash.startsWith('#moment=')) return <Moment />;
    if (!params.has('visit') && !/^#(claim|buy)=/.test(location.hash)) return <Kiosk config={config} />;
  }
  if (['qr', 'kiosk'].includes(config.channel))
    return <Mobile questions={config.questions} tools={config.tools} generation={config.generation} />;
  if (config.channel === 'employee')
    return (
      <div className="lx-empty">
        <a className="lx-btn" href={'/employee?entry=' + publication.slice(3)}>
          登录员工自助
        </a>
      </div>
    );
  return <div className="lx-empty">此渠道需要专用客户端接入。</div>;
}
