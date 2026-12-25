import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  AudioLines,
  CircleStop,
  Play,
  Check,
  ChevronRight,
  CircleUserRound,
  Code2,
  ExternalLink,
  Globe2,
  History,
  Layers,
  MessageCircle,
  Monitor,
  Phone,
  Power,
  QrCode,
  RotateCcw,
  Save,
  Send,
  Settings2,
  Smartphone,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import {
  agents,
  Badge,
  channelKeys,
  channels,
  collections,
  Copy,
  devices,
  engines,
  Field,
  Heading,
  Loading,
  Modal,
  stamp,
  theme,
  tools,
  useData,
  useDesk,
  type Channel,
} from './core';
import './studio.css';
import PortraitPanel from './PortraitPanel';

export type Draft = {
  name: string;
  welcome: string;
  questions?: string[];
  leadCapture?: boolean;
  accent: string;
  portrait: string;
  guide?: string;
  fieldAnswers?: { question: string; answer: string }[];
  engine: keyof typeof engines;
  voice: keyof typeof voices;
  device: keyof typeof devices;
  agents: string[];
  defaultAgent: 'support' | 'sales' | 'discovery';
  tools: string[];
  collections: string[];
  origins: string[];
  widget: 'bubble' | 'open';
  venue: string;
  trigger: {
    enabled: boolean;
    cancellation: boolean;
    checkoutSeconds: number;
    views: number;
    cooldown: number;
  };
};
export type Deployment = {
  channel: Channel;
  name: string | null;
  version: number | null;
  previous: number | null;
  generation: number;
  updated_at: string;
  token: string;
};
type HistoryEntry = { version: number; note: string; config: Draft; created_at: string; author: string };
export type StudioData = {
  voices?: Draft['voice'][];
  guides: { id: string; name: string; role: string; image: string }[];
  revision: number;
  draft: Draft;
  selector?: string | null;
  previewed: number | null;
  updated_at: string;
  origin: string;
  site?: string;
  transport: {
    message: 'local' | 'sandbox' | 'production' | null;
    phone: 'local' | 'sandbox' | null;
    sip: boolean;
  };
  portraits: {
    id: string;
    image: string;
    name: string;
    sample?: boolean;
    scope?: Channel[];
    motion_thumb?: string;
  }[];
  deployments: Deployment[];
  history: HistoryEntry[];
};
const artwork: Record<Channel, [LucideIcon, string, string]> = {
  web: [Globe2, '浏览器对话与实时音视频', '#176d5a'],
  widget: [Code2, '第三方站点嵌入', '#495abc'],
  app: [Smartphone, '适配移动端 WebView', '#406886'],
  message: [MessageCircle, '签名消息回调', '#21795b'],
  phone: [Phone, '本机 SIP 与按键预约', '#b05921'],
  employee: [CircleUserRound, '内部制度与业务申请', '#7351b2'],
  kiosk: [Monitor, '大屏导航与手机接力', '#0f7086'],
  qr: [QrCode, '开箱、排障与质保登记', '#795934'],
};
const entry = (d: StudioData, k: Channel) => d.deployments.find((x) => x.channel === k)!;
const toggle = (items: string[], key: string) =>
  items.includes(key) ? items.filter((v) => v !== key) : [...items, key];
function Multi({
  items,
  selected,
  onChange,
}: {
  items: Record<string, string>;
  selected: string[];
  onChange: (v: string[]) => void;
}) {
  return (
    <div className="lx-check-grid">
      {Object.entries(items).map(([key, title]) => (
        <label className="lx-check" key={key}>
          <input
            type="checkbox"
            checked={selected.includes(key)}
            onChange={() => onChange(toggle(selected, key))}
          />
          {title}
        </label>
      ))}
    </div>
  );
}
function Icon({ channel }: { channel: Channel }) {
  const [Glyph, , color] = artwork[channel];
  return (
    <span className="lx-channel-icon" style={{ background: color + '10', color }}>
      <Glyph />
    </span>
  );
}
function Publish({
  studio: current,
  check,
  close,
}: {
  studio: StudioData;
  check: Channel[];
  close: () => void;
}) {
  const { run, post, busy, go } = useDesk();
  // The operator must see and submit the exact revision and generations they opened.
  const [studio] = useState(current);
  const [targets, set] = useState<string[]>(check);
  const [note, write] = useState('');
  const ready = studio.revision === studio.previewed;
  const portrait = studio.portraits.find((p) => p.id === studio.draft.portrait);
  const denied = portrait?.scope
    ? targets.filter(
        (k) => ['web', 'widget', 'app', 'qr', 'kiosk'].includes(k) && !portrait.scope?.includes(k as Channel)
      )
    : [];
  return (
    <Modal title="发布到渠道" close={close}>
      <form
        className="lx-form"
        onSubmit={(e) => {
          e.preventDefault();
          const generations = Object.fromEntries(studio.deployments.map((r) => [r.channel, r.generation]));
          void run(async () => {
            await post('publish', { revision: studio.revision, channels: targets, generations, note });
            close();
          }, '已发布到所选渠道。');
        }}
      >
        <div className="lx-between">
          <h3>{studio.draft.name}</h3>
          <Badge value={ready ? 'yes' : 'pending'}>
            草稿 {studio.revision} · {ready ? '已预览' : '待预览'}
          </Badge>
        </div>
        {!ready ? (
          <>
            <p className="lx-warn">请先保存配置并在预览区完成一次问答。</p>
            <button type="button" className="lx-btn primary" onClick={() => go('edit')}>
              去预览
              <ArrowRight />
            </button>
          </>
        ) : (
          <>
            <div className="lx-between">
              <b>选择目标渠道</b>
              <button
                className="lx-link"
                type="button"
                onClick={() => set(targets.length === 8 ? [] : channelKeys)}
              >
                {targets.length === 8 ? '取消全选' : '全选渠道'}
              </button>
            </div>
            <Multi items={channels} selected={targets} onChange={set} />
            {!!denied.length && (
              <p className="lx-warn">
                当前封面未授权 {denied.map((k) => channels[k as Channel]).join('、')}，请取消选择或更换封面。
              </p>
            )}
            <Field title="版本说明">
              <textarea
                required
                rows={3}
                maxLength={140}
                value={note}
                onChange={(e) => write(e.target.value)}
                placeholder="简要说明本次变更，例如更新服务手册和接待语"
              />
            </Field>
            <div className="lx-warn">
              发布会结束这些渠道的旧会话。入口地址保留，其他渠道继续使用各自的版本。
            </div>
            <button
              disabled={busy || !targets.length || !note.trim() || !!denied.length || !portrait}
              className="lx-btn primary"
            >
              <Send />
              确认发布到 {targets.length} 个渠道
            </button>
          </>
        )}
      </form>
    </Modal>
  );
}
function Preview({ studio, draft }: { studio: StudioData; draft: Draft }) {
  const portrait =
    studio.portraits.find((p) => p.id === draft.portrait) || studio.portraits.find((p) => p.id === 'lx-mark');
  const custom = draft.engine === 'lam_audio' && draft.voice !== 'mute' && portrait?.motion_thumb;
  return (
    <div className="lx-agent-preview" style={theme(draft.accent)}>
      <div className="lx-preview-bg">
        <AudioLines />
        <span>{engines[draft.engine]}</span>
      </div>
      <img src={custom || portrait?.image} alt={portrait?.name} />
      <div>
        <small>{custom ? '实时造型预览' : '静态预览'}</small>
        <h3>{draft.name || '服务助手'}</h3>
      </div>
    </div>
  );
}
function Channels({ studio }: { studio: StudioData }) {
  const { go, post, run, busy, user } = useDesk();
  const [chosen, set] = useState<Channel>('web');
  const [publish, begin] = useState<Channel[]>();
  const [confirm, show] = useState<{ op: string; item: Deployment }>();
  const [history, view] = useState(false);
  const item = entry(studio, chosen);
  const config = studio.history.find((h) => h.version === item.version)?.config;
  const path = studio.origin + '/p/' + item.token;
  const employee = studio.origin + '/employee?entry=' + item.token;
  const { transport } = studio;
  const missing = (key: Channel) => (key === 'message' || key === 'phone') && !transport[key];
  const widget =
    '<script src="' +
    studio.origin +
    '/sdk/livex-widget.js" data-channel="' +
    item.token +
    '" defer></script>';
  const searchSnippet =
    '<div id="lx-help"></div>\n' + widget.replace(' defer', ' data-search="lx-help" defer');
  const snippet =
    chosen === 'widget'
      ? widget
      : chosen === 'message'
        ? studio.origin + '/hooks/messages/' + item.token
        : chosen === 'employee'
          ? employee
          : path;
  const urls: Partial<Record<Channel, string | undefined>> = {
    web: path,
    app: path,
    kiosk: path,
    employee,
    message: transport.message ? '#inbox' : '#integrations',
    phone: transport.sip && !transport.phone ? '#integrations' : '#phone',
    qr: '#catalog',
    widget:
      studio.site && config?.origins.includes(studio.site)
        ? studio.site + '/?widget=' + item.token
        : undefined,
  };
  const titles: Partial<Record<Channel, string>> = {
    widget: '打开外站体验',
    message: !transport.message ? '设置消息网关' : transport.message === 'local' ? '联调消息' : '查看会话',
    phone: !transport.sip ? '查看接入条件' : transport.phone ? '呼入测试' : '设置电话连接',
    qr: '管理包装码',
    app: '打开内嵌页',
    employee: '进入员工自助',
    kiosk: '打开大屏',
  };
  const url = urls[chosen];
  const online = studio.deployments.filter((r) => r.version).length;
  const isHistory = chosen === 'widget' || chosen === 'message';
  return (
    <>
      <Heading title="渠道发布" help="按渠道管理版本。外部投递结果以连接器回执为准。">
        <button className="lx-btn" onClick={() => view(!history)}>
          <History />
          {history ? '返回渠道' : '版本记录'}
        </button>
        <button className="lx-btn primary" onClick={() => begin([chosen])}>
          <Send />
          发布到渠道
        </button>
      </Heading>
      {history ? (
        <section className="lx-panel">
          <h2>已发布版本</h2>
          <p>按发布时间排列。回滚和下线在对应渠道内操作。</p>
          <div className="lx-data-list">
            {studio.history.map((r) => (
              <div key={r.version}>
                <Badge value="yes">v{r.version}</Badge>
                <div className="lx-grow">
                  <b>{r.note}</b>
                  <p>
                    {r.config.name} · {engines[r.config.engine]} · {r.config.agents.length} 个角色
                  </p>
                  <small>
                    {stamp(r.created_at)} ·{' '}
                    {studio.deployments
                      .filter((d) => d.version === r.version)
                      .map((d) => channels[d.channel])
                      .join('、') || '暂无使用中的渠道'}
                  </small>
                </div>
                <button
                  className="lx-btn"
                  onClick={() => {
                    sessionStorage.setItem('studioRestore:' + user.org, String(r.version));
                    go('edit');
                  }}
                >
                  载入编辑
                </button>
              </div>
            ))}
          </div>
          {!studio.history.length && <div className="lx-empty">尚未发布版本</div>}
        </section>
      ) : (
        <div className="lx-distribution">
          <div className="lx-stack">
            <div className="lx-release-status">
              <span className="lx-status-glyph">
                <Layers />
              </span>
              <div className="lx-grow">
                <strong>{studio.draft.name}</strong>
                <div className="lx-row">
                  草稿 {studio.revision} · {studio.previewed === studio.revision ? '预览已完成' : '等待预览'}
                </div>
              </div>
              <button className="lx-btn" onClick={() => go('edit')}>
                <Settings2 />
                编辑配置
              </button>
            </div>
            <section className="lx-panel flush">
              <div className="lx-between lx-pad">
                <h2>发布渠道</h2>
                <div className="lx-row">
                  <i className="lx-dot" />
                  <span className="lx-subtitle">
                    {online} / {channelKeys.length} 已发布
                  </span>
                </div>
              </div>
              <div className="lx-channel-list">
                <div className="lx-list-head">
                  <span>渠道</span>
                  <span>状态</span>
                  <span>版本</span>
                  <span>最近变更</span>
                  <span />
                </div>
                {channelKeys.map((c) => {
                  const row = entry(studio, c);
                  return (
                    <button
                      key={c}
                      aria-label={channels[c]}
                      aria-pressed={chosen === c}
                      onClick={() => set(c)}
                    >
                      <span className="lx-channel-title">
                        <Icon channel={c} />
                        <span>
                          <b>{channels[c]}</b>
                          <small>{artwork[c][1]}</small>
                        </span>
                      </span>
                      <span>
                        <Badge value={!row.version ? 'absent' : missing(c) ? 'pending' : 'yes'}>
                          {!row.version ? '未发布' : missing(c) ? '待接入' : '已发布'}
                        </Badge>
                      </span>
                      <span className="lx-version">{row.version ? 'v' + row.version : '—'}</span>
                      <span className="lx-subtitle">{stamp(row.updated_at)}</span>
                      <ChevronRight />
                    </button>
                  );
                })}
              </div>
            </section>
          </div>
          <aside className="lx-panel flush lx-deployment" aria-label={channels[chosen] + '详情'}>
            {config ? (
              <Preview studio={studio} draft={config} />
            ) : (
              <div className="lx-offline">
                <Icon channel={chosen} />
                <span>此渠道暂未上线</span>
              </div>
            )}
            <div className="lx-pad lx-stack">
              <div className="lx-between">
                <h2>{channels[chosen]}</h2>
                {item.version && <Badge value="yes">线上 v{item.version}</Badge>}
              </div>
              {item.version ? (
                <>
                  <p>
                    {
                      {
                        web: '用浏览器体验选品、手册问答和人工接管。',
                        app: '将此地址配置为 App 内嵌页。音视频需要宿主开放麦克风和播放权限。',
                        widget: '将脚本放到已授权网站中，在配置页管理来源和触发条件。',
                        message:
                          transport.message === 'local'
                            ? '在实时会话中发起消息演练，验证本机网关双向投递。'
                            : '请在授权网关配置下方回调地址及消息签名。',
                        phone: '本机 SIP 支持实时语音、按键预约和人工接管，仅使用沙盒预约与短信。',
                        employee: '登录后，员工可以查询制度、办理申请和管理个人订阅。',
                        kiosk: '请在大屏浏览器中打开，手机凭接力码继续。',
                        qr: '每款商品按批次发码，请从商品目录获取完整地址。',
                      }[chosen]
                    }
                  </p>
                  {missing(chosen) && (
                    <p className="lx-warn">
                      {chosen === 'phone'
                        ? !transport.sip
                          ? '仅发布了版本，部署环境尚未开启 SIP 监听。'
                          : '请先授权提供预约服务的电话沙盒。'
                        : '消息网关尚未授权或已停用，暂时无法收发消息。'}
                    </p>
                  )}
                  {chosen === 'message' && transport.message && (
                    <span>
                      <Badge value={transport.message}>
                        {transport.message === 'local'
                          ? '本机沙盒'
                          : transport.message === 'production'
                            ? '生产网关已授权'
                            : '沙盒网关已授权'}
                      </Badge>
                    </span>
                  )}
                  {!['qr', 'phone'].includes(chosen) && (
                    <div>
                      <div className="lx-between">
                        <b className="lx-subtitle">
                          {chosen === 'widget' ? '嵌入脚本' : chosen === 'message' ? '回调地址' : '访问地址'}
                        </b>
                        <Copy value={snippet} title={isHistory ? '复制接入内容' : '复制地址'} mini />
                      </div>
                      <div className="lx-code">{snippet}</div>
                    </div>
                  )}
                  {chosen === 'widget' && (
                    <>
                      <details className="lx-access-qr">
                        <summary>搜索栏与 WordPress</summary>
                        <p>将搜索栏和挂件一起放入帮助中心模板。每页只引入一次脚本。</p>
                        <Copy value={searchSnippet} title="复制搜索栏代码" mini />
                        <div className="lx-code">{searchSnippet}</div>
                        <p>WordPress 安装工作台插件并配置服务地址和渠道标识后，在页面插入以下短代码。</p>
                        <div className="lx-code">[livex_support search="yes"]</div>
                      </details>
                      <small>
                        允许来源
                        <br />
                        {config?.origins.join('、')}
                      </small>
                    </>
                  )}
                  {url && (
                    <a
                      href={url}
                      target={url.startsWith('#') ? undefined : '_blank'}
                      rel="noreferrer"
                      className="lx-btn primary"
                    >
                      {titles[chosen] || '打开网页服务台'}
                      <ExternalLink />
                    </a>
                  )}
                  {['app', 'web', 'kiosk'].includes(chosen) && (
                    <details className="lx-access-qr">
                      <summary>入口二维码</summary>
                      <QRCodeSVG value={path} size={152} marginSize={4} title={channels[chosen] + '入口'} />
                      <small>
                        {path.startsWith('http://127.')
                          ? '回环地址仅限本机，真机请配置可达的 HTTPS 地址。'
                          : '扫码前确认设备可访问发布地址。'}
                      </small>
                    </details>
                  )}
                </>
              ) : (
                <button className="lx-btn primary" onClick={() => begin([chosen])}>
                  选择当前渠道发布
                </button>
              )}
              {(item.version || item.previous) && (
                <div className="lx-between lx-manage">
                  <button
                    className="lx-link"
                    disabled={!item.previous}
                    onClick={() => show({ op: 'rollback', item })}
                  >
                    <RotateCcw />
                    {item.previous ? '恢复 v' + item.previous : '暂无上一版'}
                  </button>
                  {item.version && (
                    <button className="lx-link danger" onClick={() => show({ op: 'offline', item })}>
                      <Power />
                      下线渠道
                    </button>
                  )}
                </div>
              )}
            </div>
          </aside>
        </div>
      )}
      {confirm && (
        <Modal close={() => show(undefined)} title={confirm.op === 'offline' ? '下线渠道' : '恢复上一版'}>
          <div className="lx-form">
            <p>
              {channels[confirm.item.channel]}将
              {confirm.op === 'offline' ? '停止接待' : '恢复到 v' + confirm.item.previous}
              。进行中的会话会结束，现有会话凭证将失效。
            </p>
            <button
              disabled={busy}
              className="lx-btn primary"
              onClick={() =>
                run(async () => {
                  await post('channels/' + confirm.item.channel + '/' + confirm.op, {
                    generation: confirm.item.generation,
                  });
                  show(undefined);
                }, '渠道已更新。')
              }
            >
              确认{confirm.op === 'offline' ? '下线' : '恢复'}
            </button>
          </div>
        </Modal>
      )}
      {publish && <Publish studio={studio} check={publish} close={() => begin(undefined)} />}
    </>
  );
}

const voices = {
  auto: '自动播报 · 中英文',
  mist: '云舒 · 女声 / 英文 Maple',
  reed: '松远 · 男声 / 英文 Sol',
  amber: '琥珀 · 女声 / 英文 Vale',
  mute: '关闭播报和识别',
} as const;

function VoiceSample({ voice, enabled }: { voice: Draft['voice']; enabled: boolean }) {
  const { post } = useDesk();
  const [busy, mark] = useState<'zh' | 'en'>();
  const [notice, report] = useState('');
  const active = useRef(0);
  const player = useRef<HTMLAudioElement | null>(null);
  const clear = () => {
    active.current++;
    const p = player.current;
    if (p) {
      p.onended = p.onerror = null;
      p.pause();
      if (p.src.startsWith('blob:')) URL.revokeObjectURL(p.src);
      p.removeAttribute('src');
      player.current = null;
    }
  };
  useEffect(() => clear, []);
  const play = async (language: 'zh' | 'en') => {
    clear();
    report('');
    if (busy === language) {
      mark(undefined);
      return;
    }
    mark(language);
    const turn = active.current;
    const finish = (error = '') => {
      if (active.current !== turn) return;
      clear();
      mark(undefined);
      report(error);
    };
    try {
      const { wav } = await post<{ wav: string }>('voice-preview', { voice, language });
      if (turn !== active.current) return;
      const bytes = Uint8Array.from(atob(wav), (ch) => ch.charCodeAt(0));
      const audio = new Audio(URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' })));
      player.current = audio;
      audio.onended = () => finish();
      audio.onerror = () => finish('试听音频无法播放，请重试。');
      await audio.play();
    } catch (error) {
      finish(error instanceof Error ? error.message : '暂时无法试听，请稍后重试。');
    }
  };
  if (voice === 'mute') return <small>新会话关闭语音和视频。访客仍可使用文字。</small>;
  if (!enabled)
    return <small role="status">当前音色不可用。请启动媒体服务、检查扩展语音包，或选择自动播报。</small>;
  return (
    <div className="lx-voice-sample">
      <div>
        {(['zh', 'en'] as const).map((lang) => (
          <button
            type="button"
            className="lx-btn"
            key={lang}
            aria-pressed={lang === busy}
            onClick={() => void play(lang)}
          >
            {busy === lang ? <CircleStop aria-hidden /> : <Play aria-hidden />}
            {busy === lang ? '停止' : '试听'}
            {lang === 'zh' ? '中文' : '英文'}
          </button>
        ))}
      </div>
      <small aria-live="polite">{notice || '中英文分别使用配对音色。日语和韩语沿用翻译专用声线。'}</small>
    </div>
  );
}

function Editor({ studio }: { studio: StudioData }) {
  const { go, busy, run, post, user, unsaved } = useDesk();
  const restoreKey = 'studioRestore:' + user.org;
  const [draft, set] = useState(
    () =>
      studio.history.find((r) => String(r.version) === sessionStorage.getItem(restoreKey))?.config ||
      studio.draft
  );
  const [origins, change] = useState(draft.origins.join('\n'));
  const [rev, version] = useState(studio.revision);
  const [answer, reply] = useState('');
  const [query, ask] = useState('雨伞借还柜的解锁口令是什么？');
  const [publish, open] = useState(false);
  const [covers, library] = useState(false);
  const [saved, remember] = useState(studio.draft);
  const [seen, review] = useState(studio.previewed);
  useEffect(() => {
    sessionStorage.removeItem(restoreKey);
  }, []);
  const merged = {
    ...draft,
    ...(draft.questions ? { questions: draft.questions.map((x) => x.trim()).filter(Boolean) } : {}),
    origins: origins
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean),
  };
  const dirty = JSON.stringify(merged) !== JSON.stringify(saved);
  const ready = !dirty && seen === rev;
  const stale = studio.revision > rev;
  const chosen = studio.portraits.find((p) => p.id === draft.portrait);
  const samples = studio.portraits.filter((p) => p.sample);
  useEffect(() => {
    if (stale && !dirty && !busy) {
      const next = studio.draft;
      set(next);
      remember(next);
      version(studio.revision);
      review(studio.previewed);
      change(next.origins.join('\n'));
      reply('');
    }
  }, [studio, stale, dirty, busy]);
  const patch = (value: Partial<Draft>) => {
    set({ ...draft, ...value });
    reply('');
  };
  const trigger = (value: Partial<Draft['trigger']>) => patch({ trigger: { ...draft.trigger, ...value } });
  async function save() {
    if (!dirty) return rev;
    const result = await post<{ draft: Draft; revision: number }>('draft', { revision: rev, draft: merged });
    version(result.revision);
    set(result.draft);
    remember(result.draft);
    change(result.draft.origins.join('\n'));
    review(null);
    reply('');
    return result.revision;
  }
  useEffect(() => {
    if (!dirty) return;
    unsaved.current = true;
    const leave = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', leave);
    return () => {
      unsaved.current = false;
      window.removeEventListener('beforeunload', leave);
    };
  }, [dirty, unsaved]);
  return (
    <>
      <Heading
        title="智能体配置"
        help={'草稿 ' + rev + ' · ' + (dirty ? '尚未保存' : ready ? '已预览，可发布' : '请在右侧预览问答')}
      >
        <button className="lx-btn" disabled={dirty} onClick={() => go('publish')}>
          返回渠道
        </button>
        <button
          className="lx-btn"
          disabled={!dirty || busy || stale}
          onClick={() => run(save, '草稿已保存。')}
        >
          <Save />
          保存草稿
        </button>
        <button className="lx-btn primary" disabled={!ready || stale || busy} onClick={() => open(true)}>
          <Send />
          发布到渠道
        </button>
      </Heading>
      {stale && <div className="lx-warn">其他成员有更新，请刷新并合并后保存。</div>}
      <div className="lx-spread">
        <fieldset className="lx-stack" disabled={busy}>
          <section className="lx-panel lx-stack">
            <h2>接待形象</h2>
            <Field title="对外名称">
              <input value={draft.name} maxLength={36} onChange={(e) => patch({ name: e.target.value })} />
            </Field>
            <Field title="欢迎语">
              <textarea
                value={draft.welcome}
                rows={3}
                maxLength={240}
                onChange={(e) => patch({ welcome: e.target.value })}
              />
            </Field>
            <Field title="欢迎问题" help="每行一个，最多六个，每个不超过 80 字。留空使用默认建议。">
              <textarea
                rows={3}
                value={(draft.questions || []).join('\n')}
                placeholder="例如 如何办理退换货？"
                onChange={(e) => patch({ questions: e.target.value.split('\n') })}
              />
            </Field>
            <details className="lx-stack">
              <summary>大屏离线问答 · {draft.fieldAnswers?.length || 0} 组</summary>
              <small>
                仅填写可以公开的固定指引。发布后断网仍可能显示至上次同步后 2
                分钟，请勿填写内部资料、临时口令或个人信息。
              </small>
              {draft.fieldAnswers?.map((tip, i) => (
                <div className="lx-stack" key={i}>
                  <Field title={'离线问题 ' + (i + 1)}>
                    <input
                      value={tip.question}
                      maxLength={64}
                      onChange={(e) =>
                        patch({
                          fieldAnswers: draft.fieldAnswers?.map((v, j) =>
                            j === i ? { ...v, question: e.target.value } : v
                          ),
                        })
                      }
                    />
                  </Field>
                  <Field title={'离线答复 ' + (i + 1)}>
                    <textarea
                      rows={2}
                      value={tip.answer}
                      maxLength={256}
                      onChange={(e) =>
                        patch({
                          fieldAnswers: draft.fieldAnswers?.map((v, j) =>
                            j === i ? { ...v, answer: e.target.value } : v
                          ),
                        })
                      }
                    />
                  </Field>
                  <button
                    type="button"
                    className="lx-link danger"
                    onClick={() => patch({ fieldAnswers: draft.fieldAnswers?.filter((_, j) => j !== i) })}
                  >
                    移除此条
                  </button>
                </div>
              ))}
              <button
                className="lx-btn"
                type="button"
                disabled={(draft.fieldAnswers?.length || 0) >= 8}
                onClick={() =>
                  patch({ fieldAnswers: [...(draft.fieldAnswers || []), { question: '', answer: '' }] })
                }
              >
                添加离线问答
              </button>
            </details>
            <label className="lx-row">
              <input
                type="checkbox"
                checked={!!draft.leadCapture}
                onChange={(e) => patch({ leadCapture: e.target.checked })}
              />
              开放访客留资
            </label>
            <small>
              网页、App 和外站挂件可由访客自主申请联系。默认关闭。联系方式保留 30 天，CRM 同步需另行同意。
            </small>
            <div className="lx-between">
              <b>静态封面</b>
              <div className="lx-row">
                <button className="lx-link" onClick={() => patch({ portrait: 'lx-mark' })}>
                  使用品牌标记
                </button>
                <button className="lx-link" onClick={() => library(true)}>
                  定制封面与授权
                  <ChevronRight />
                </button>
              </div>
            </div>
            {!!samples.length && (
              <div className="lx-portraits">
                {samples.map((p) => (
                  <button
                    key={p.id}
                    aria-pressed={p.id === draft.portrait}
                    onClick={() => patch({ portrait: p.id })}
                  >
                    <img alt="" src={p.image} />
                    <span>{p.name.split(' · ')[0]}</span>
                    {p.id === draft.portrait && <Check />}
                  </button>
                ))}
              </div>
            )}
            {!chosen ? (
              <p className="lx-warn">该封面不可用，请重新选择。</p>
            ) : (
              !chosen.sample && (
                <div className="lx-cover-active">
                  <img src={chosen.image} alt="" />
                  <div>
                    <b>{chosen.name}</b>
                    <small>
                      {chosen.scope
                        ? '已授权 · ' + chosen.scope.map((c) => channels[c]).join('、')
                        : '适用于所有展示渠道'}
                    </small>
                  </div>
                </div>
              )
            )}
            <small>
              {!!samples.length && '四款样例仅供本机预览。'}普通封面只用于静态展示，实时视频使用 LAM 向导或
              LiteAvatar 待核样例。
            </small>
            {chosen?.motion_thumb && (
              <div className="lx-cover-active">
                <img alt="已审核三维造型" src={chosen.motion_thumb} />
                <div>
                  <b>{chosen.name} · 定制造型</b>
                  <small>
                    {draft.engine === 'lam_audio' && draft.voice !== 'mute'
                      ? '本次发布将优先使用此造型。授权撤销或到期后恢复下方选定的向导。'
                      : '启用 LAM 引擎及声音即可使用此造型。'}
                  </small>
                </div>
              </div>
            )}
            {draft.engine === 'lam_audio' && (
              <section className="lx-render-settings" aria-label="实时三维向导">
                <div className="lx-between">
                  <b>{chosen?.motion_thumb ? '备用三维向导' : '实时三维向导'}</b>
                  <small>LAM · {studio.guides.length} 套原创造型</small>
                </div>
                <div className="lx-guides">
                  {studio.guides.map((g) => (
                    <button
                      type="button"
                      key={g.id}
                      aria-pressed={(draft.guide || 'lan') === g.id}
                      onClick={() => patch({ guide: g.id })}
                      aria-label={g.name + ' · ' + g.role}
                    >
                      <img src={g.image} alt="" />
                      <span>
                        {g.name}
                        <small>{g.role}</small>
                      </span>
                      {(draft.guide || 'lan') === g.id && <Check aria-hidden />}
                    </button>
                  ))}
                </div>
                <small>
                  图示来自本机渲染器。保存并发布后，用网页、App
                  或大屏开启实时视频验证。各造型共用表情模型，可单独选音色。商业部署前需核实模型与声音授权。
                </small>
              </section>
            )}
            <div className="lx-grid2">
              <Field title="实时引擎">
                <select
                  value={draft.engine}
                  onChange={(e) => patch({ engine: e.target.value as Draft['engine'] })}
                >
                  {Object.entries(engines).map(([key, title]) => (
                    <option key={key} value={key}>
                      {title}
                    </option>
                  ))}
                </select>
              </Field>
              <Field title="语音">
                <select
                  aria-label="语音"
                  value={draft.voice}
                  onChange={(e) => patch({ voice: e.target.value as Draft['voice'] })}
                >
                  {Object.entries(voices).map(([id, label]) => {
                    const unavailable =
                      !['auto', 'mute'].includes(id) && !studio.voices?.includes(id as Draft['voice']);
                    return (
                      <option key={id} value={id} disabled={unavailable}>
                        {label}
                        {unavailable ? '（未加载）' : ''}
                      </option>
                    );
                  })}
                </select>
              </Field>
              <Field title="大屏形态">
                <select
                  value={draft.device}
                  onChange={(e) => patch({ device: e.target.value as Draft['device'] })}
                >
                  {Object.entries(devices).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </Field>
              <Field title="主题色">
                <div className="lx-color">
                  <input
                    type="color"
                    aria-label="主题色"
                    value={draft.accent}
                    onChange={(e) => patch({ accent: e.target.value })}
                  />
                  <code>{draft.accent}</code>
                </div>
              </Field>
            </div>
            {draft.engine === 'text' ? (
              <small>文字模式关闭语音和视频。</small>
            ) : (
              <VoiceSample
                key={draft.voice}
                voice={draft.voice}
                enabled={studio.voices?.includes(draft.voice) === true}
              />
            )}
          </section>
          <section className="lx-panel lx-stack">
            <h2>服务角色</h2>
            <Multi items={agents} selected={draft.agents} onChange={(items) => patch({ agents: items })} />
            <div className="lx-grid2">
              <Field title="默认接待">
                <select
                  value={draft.defaultAgent}
                  onChange={(e) => patch({ defaultAgent: e.target.value as Draft['defaultAgent'] })}
                >
                  {(['discovery', 'sales', 'support'] as const).map((k) => (
                    <option key={k} value={k}>
                      {agents[k]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field title="知识范围" help="填场馆编号可同时查询共享资料。ALL 仅查共享资料。">
                <input
                  value={draft.venue}
                  maxLength={40}
                  placeholder="ALL"
                  onChange={(e) => patch({ venue: e.target.value })}
                />
              </Field>
            </div>
            <small>
              {studio.selector
                ? studio.selector + ' · 本地语义选项匹配，需访客确认'
                : '使用商品目录、路网和知识库检索。未启用本地语义匹配。'}
            </small>
            <h3>知识目录</h3>
            <Multi
              items={collections}
              selected={draft.collections}
              onChange={(v) => patch({ collections: v })}
            />
            <h3>可用工具</h3>
            <Multi items={tools} selected={draft.tools} onChange={(v) => patch({ tools: v })} />
            <small>
              关闭角色会同时停用其工具。结算需要销售顾问和商品目录，工单和质保需要客户支持。只做场馆导览或包装售后时可关闭商品目录。
            </small>
          </section>
          <section className="lx-panel lx-stack">
            <h2>外站挂件</h2>
            <Field title="允许来源" help="每行一个 HTTPS 来源，不带路径。本机演练支持回环地址。">
              <textarea
                rows={2}
                value={origins}
                onChange={(e) => change(e.target.value)}
                placeholder="https://shop.example.com"
              />
            </Field>
            <Field title="初次显示">
              <select
                value={draft.widget}
                onChange={(e) => patch({ widget: e.target.value as Draft['widget'] })}
              >
                <option value="bubble">悬浮入口</option>
                <option value="open">展开对话</option>
              </select>
            </Field>
            <label className="lx-check">
              <input
                type="checkbox"
                checked={draft.trigger.enabled}
                onChange={(e) => trigger({ enabled: e.target.checked })}
              />
              根据访客行为主动接待
            </label>
            {draft.trigger.enabled && (
              <>
                <div className="lx-grid3">
                  {(
                    [
                      ['checkoutSeconds', '停留秒数', 1, 600],
                      ['views', '同款浏览次数', 2, 20],
                      ['cooldown', '冷却秒数', 30, 86400],
                    ] as const
                  ).map(([k, title, min, max]) => (
                    <Field key={k} title={title}>
                      <input
                        type="number"
                        min={min}
                        max={max}
                        value={draft.trigger[k] || ''}
                        onChange={(e) => trigger({ [k]: Number(e.target.value) })}
                      />
                    </Field>
                  ))}
                </div>
                <label className="lx-check">
                  <input
                    type="checkbox"
                    checked={draft.trigger.cancellation}
                    onChange={(e) => trigger({ cancellation: e.target.checked })}
                  />
                  访客进入退订页时接待
                </label>
              </>
            )}
          </section>
        </fieldset>
        <aside className="lx-panel flush lx-deployment">
          <Preview studio={studio} draft={draft} />
          <div className="lx-pad lx-stack">
            <div className="lx-between">
              <h2>问答预览</h2>
              <Badge value={ready ? 'yes' : 'pending'}>{ready ? '已预览' : '待预览'}</Badge>
            </div>
            <p className="lx-hello" style={theme(draft.accent)}>
              {draft.welcome || '请输入欢迎语'}
            </p>
            {!!merged.questions?.length && (
              <div className="lx-row">
                {merged.questions.map((text, i) => (
                  <button key={i} className="lx-btn" type="button" onClick={() => ask(text)}>
                    {text}
                  </button>
                ))}
              </div>
            )}
            <Field title="用公开资料试问">
              <textarea value={query} maxLength={500} rows={2} onChange={(e) => ask(e.target.value)} />
            </Field>
            <button
              className="lx-btn primary"
              disabled={!query.trim() || busy || stale}
              onClick={() =>
                run(async () => {
                  const revision = await save();
                  const r = await post<{ answer: string }>('preview', { revision, query });
                  review(revision);
                  reply(r.answer);
                })
              }
            >
              <Sparkles />
              {dirty ? '保存并预览' : '预览回答'}
            </button>
            {answer && (
              <div className="lx-info" style={{ whiteSpace: 'pre-line' }}>
                {answer}
              </div>
            )}
            {ready && (
              <button className="lx-btn" onClick={() => open(true)}>
                选择渠道发布
                <ArrowRight />
              </button>
            )}
          </div>
        </aside>
      </div>
      {publish && (
        <Publish
          studio={{ ...studio, draft, revision: rev, previewed: seen }}
          check={['web']}
          close={() => open(false)}
        />
      )}
      {covers && (
        <PortraitPanel
          guides={studio.guides}
          close={() => library(false)}
          select={(id) => {
            patch({ portrait: id });
            library(false);
          }}
        />
      )}
    </>
  );
}
export default function Studio({ page }: { page: 'publish' | 'edit' }) {
  const { data, issue, again } = useData<StudioData>('studio');
  if (!data) return <Loading issue={issue} again={again} />;
  return page === 'publish' ? <Channels studio={data} /> : <Editor studio={data} />;
}
