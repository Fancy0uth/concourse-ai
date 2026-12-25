import { ConcourseMark } from '../components/ConcourseMark';
import { lazy, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Activity,
  ArrowRight,
  AudioLines,
  BookOpenText,
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  CircleUserRound,
  ClipboardCheck,
  CreditCard,
  Eye,
  EyeOff,
  Headset,
  History,
  Layers3,
  LogOut,
  Menu,
  MessageSquareText,
  MapPinned,
  Package,
  PhoneCall,
  Plug,
  Plus,
  RadioTower,
  RefreshCcw,
  Settings2,
  ShieldCheck,
  TicketCheck,
  UsersRound,
  X,
  type LucideIcon,
} from 'lucide-react';
import { publication } from '../lib/entry';
import {
  api,
  Desk,
  err,
  events,
  Failure,
  Field,
  headers,
  Loading,
  mark,
  Modal,
  roles,
  values,
  type User,
  type Access,
  type Dashboard,
  type Page,
  type Payload,
} from './core';
import './workspace.css';
import './layout.css';
import './metrics.css';
import './contact.css';

import { AtSign } from 'lucide-react';
const Leads = lazy(() => import('./Leads'));
const PrivateContact = lazy(() => import('./PrivateContact'));
const contactRoute =
  !publication && /^#(?:contact|withdraw)=/.test(location.hash) ? location.hash.slice(1) : null;
if (contactRoute) history.replaceState(null, '', location.pathname);
const Visitor = lazy(() => import('./Visitor'));
const Studio = lazy(() => import('./Studio'));
const Team = lazy(() => import('./Team'));
const Inbox = lazy(() => import('./Inbox'));
const Knowledge = lazy(() => import('./Knowledge'));
const Integrations = lazy(() => import('./Integrations'));
const VenueManager = lazy(() => import('./VenueManager'));
const Catalogue = lazy(() => import('./Catalogue'));
const Telephone = lazy(() => import('./Telephone'));
const Finance = lazy(() => import('./Finance'));
const Reports = lazy(() => import('./Reports'));

type Pane = { key: Page; label: string; icon: LucideIcon; right: string; group: string };
const menu: Pane[] = [
  { key: 'publish', label: '渠道发布', icon: RadioTower, right: 'publish', group: '部署' },
  { key: 'edit', label: '智能体配置', icon: Settings2, right: 'publish', group: '部署' },
  { key: 'knowledge', label: '知识库', icon: BookOpenText, right: 'knowledge', group: '部署' },
  { key: 'venue', label: '场馆与路线', icon: MapPinned, right: 'publish', group: '部署' },
  { key: 'catalog', label: '商品与包装码', icon: Package, right: 'catalog', group: '部署' },
  { key: 'inbox', label: '实时会话', icon: MessageSquareText, right: 'inbox', group: '运营' },
  { key: 'tickets', label: '工单与预约', icon: TicketCheck, right: 'support', group: '运营' },
  { key: 'leads', label: '联系与跟进', icon: AtSign, right: 'integrate', group: '运营' },
  { key: 'phone', label: '电话联调', icon: PhoneCall, right: 'integrate', group: '运营' },
  { key: 'operations', label: '运营报表', icon: Activity, right: 'report', group: '运营' },
  { key: 'billing', label: '订单退款', icon: CreditCard, right: 'billing', group: '运营' },
  { key: 'reviews', label: '审批中心', icon: ClipboardCheck, right: 'review', group: '管理' },
  { key: 'integrations', label: '连接器', icon: Plug, right: 'integrate', group: '管理' },
  { key: 'members', label: '成员与角色', icon: UsersRound, right: 'manage', group: '管理' },
  { key: 'audit', label: '审计日志', icon: History, right: 'audit', group: '管理' },
  { key: 'employee', label: '员工自助', icon: CircleUserRound, right: 'staff', group: '我的' },
  { key: 'subscription', label: '个人订阅', icon: Layers3, right: 'staff', group: '我的' },
];
const invite = mark('join') || '';
if (!publication && invite) history.replaceState(null, '', location.pathname);
const startingPage = () => location.hash.slice(1) || (location.pathname === '/employee' ? 'employee' : '');
const denied = new URLSearchParams(location.search).get('sso') === 'denied';
if (denied && !publication) history.replaceState(null, '', location.pathname);
const entry = new URLSearchParams(location.search).get('entry');
const destination = location.pathname === '/employee' ? 'employee' : 'subscription';
function Logo() {
  return (
    <div className="lx-logo">
      <ConcourseMark size={33} ink="var(--wave,#caff9c)" />
      <span>
        Concourse <b>AI</b>
      </span>
    </div>
  );
}
const intro: Record<string, [string, string]> = {
  login: ['登录工作台', '使用已有账号，继续管理你的服务。'],
  join: ['加入工作空间', '邀请仅可使用一次，请确认账号和角色。'],
  register: ['创建工作空间', '为你的团队设置管理员账号和独立空间。'],
};
function SignIn({
  access,
  update,
  onClose,
  initialInvitation = '',
}: {
  access: Access;
  update: (a: Access) => void;
  onClose?: () => void;
  initialInvitation?: string;
}) {
  const [step, select] = useState(initialInvitation || onClose ? 'join' : 'login');
  const [useCurrent, current] = useState(!!access.user);
  const [shown, show] = useState(false);
  const [busy, set] = useState(false);
  const [issue, warn] = useState(denied ? '企业登录未完成。请重试或联系管理员核对身份绑定和成员状态。' : '');
  const [code, write] = useState(initialInvitation);
  function change(v: string) {
    select(v);
    warn('');
    show(false);
  }
  async function submit(body: Payload, type = step) {
    set(true);
    warn('');
    try {
      const result = await api<Access>(access.user, type, body);
      update(result);
    } catch (e) {
      warn(err(e));
    } finally {
      set(false);
    }
  }
  async function enterpriseLogin() {
    warn('');
    set(true);
    try {
      const { url } = await api<{ url: string }>(null, 'sso/start', { entry, target: destination });
      location.assign(url);
    } catch (e) {
      warn(err(e));
      set(false);
    }
  }
  const join = step === 'join';
  const existing = join && useCurrent;
  const login = step === 'login';
  return (
    <main className="lx-sign">
      <section className="lx-cover">
        <Logo />
        <div className="lx-cover-scene" aria-hidden="true">
          <div className="lx-orbit" />
          <img src="/lx-guide-lan.webp" alt="" />
          <div className="lx-scene-id">
            <RadioTower />
            T2
            <span />
            旅客服务
          </div>
          <div className="lx-quote">
            <span>
              <AudioLines /> 数字人接待示例
            </span>
            “您好，今天想去哪儿？”
          </div>
        </div>
        <div className="lx-cover-title">
          <small>Concourse AI Studio</small>
          <h1>
            一处配置，
            <br />
            多渠道接待。
          </h1>
          <p>让数字人、知识库和人工坐席一起服务访客。</p>
        </div>
        <div className="lx-cover-bottom">
          <span>工作空间</span>
          <span>样例形象 · 静态预览</span>
        </div>
      </section>
      <section className="lx-sign-right">
        <div className="lx-mobile-logo">
          <Logo />
        </div>
        <form
          className="lx-form lx-sign-form"
          onSubmit={(e) => {
            e.preventDefault();
            const data = values(e.currentTarget);
            void submit(
              join ? { ...data, invitation: code.split('#join=').at(-1)?.trim(), useCurrent: existing } : data
            );
          }}
        >
          <div className="lx-sign-title">
            <h2>{intro[step][0]}</h2>
            <p>{intro[step][1]}</p>
          </div>
          {join && (
            <Field title="邀请链接或邀请码">
              <input
                autoComplete="off"
                value={code}
                onChange={(e) => write(e.target.value)}
                required
                placeholder="粘贴管理员发来的邀请"
              />
            </Field>
          )}
          {join && access.user && (
            <label className="lx-check">
              <input type="checkbox" checked={useCurrent} onChange={(e) => current(e.target.checked)} />
              使用当前账号 {access.user.name} 加入
            </label>
          )}
          {step === 'register' && (
            <Field title="工作空间名称">
              <input
                name="workspace"
                autoComplete="organization"
                maxLength={42}
                required
                placeholder="例如 云港旅客服务"
              />
            </Field>
          )}
          {!existing && (
            <>
              {!login && (
                <Field title="显示名称">
                  <input name="name" autoComplete="name" maxLength={36} required placeholder="团队中的称呼" />
                </Field>
              )}
              <Field title="账号">
                <input
                  name="login"
                  autoCapitalize="none"
                  autoComplete="username"
                  minLength={3}
                  maxLength={50}
                  required
                  placeholder={login ? '请输入账号' : '以字母开头的 3 至 50 位账号'}
                />
              </Field>
              <Field title="密码">
                <div className="lx-password">
                  <input
                    type={shown ? 'text' : 'password'}
                    autoComplete={login ? 'current-password' : 'new-password'}
                    name="password"
                    minLength={12}
                    maxLength={192}
                    required
                    placeholder={login ? '请输入密码' : '至少 12 个字符'}
                  />
                  <button
                    className="lx-icon"
                    type="button"
                    aria-label={shown ? '隐藏密码' : '显示密码'}
                    onClick={() => show(!shown)}
                  >
                    {shown ? <EyeOff /> : <Eye />}
                  </button>
                </div>
              </Field>
            </>
          )}
          {issue && (
            <p role="alert" className="lx-error">
              {issue}
            </p>
          )}
          <button disabled={busy} className="lx-btn primary large">
            {busy ? '正在连接…' : login ? '登录' : join ? '接受邀请' : '创建并登录'}
            <ArrowRight />
          </button>
          {login && access.sso && (
            <button
              type="button"
              disabled={busy}
              className="lx-btn trial large"
              onClick={() => void enterpriseLogin()}
            >
              <Building2 />
              企业单点登录
            </button>
          )}
          {login && entry !== null && (
            <p className="lx-info">请使用该空间的成员账号登录，或通过已有邀请加入。</p>
          )}
          {login && entry === null && access.sandbox && (
            <>
              <div className="lx-or">
                <span>或</span>
              </div>
              <button
                type="button"
                disabled={busy}
                className="lx-btn trial large"
                onClick={() => submit({}, 'trial')}
              >
                <Headset />
                创建试用空间
              </button>
              <small>无需注册，每次创建独立空间。试用订单和短信仅在沙盒中处理。</small>
            </>
          )}
          <div className="lx-row lx-account-links">
            {onClose ? (
              <button className="lx-link" type="button" onClick={onClose}>
                返回工作台
              </button>
            ) : (
              <>
                {entry === null && access.allowSignup && step !== 'register' && (
                  <button type="button" className="lx-link" onClick={() => change('register')}>
                    注册团队
                  </button>
                )}
                {!join && (
                  <button type="button" className="lx-link" onClick={() => change('join')}>
                    已有邀请
                  </button>
                )}
                {!login && (
                  <button type="button" className="lx-link" onClick={() => change('login')}>
                    返回登录
                  </button>
                )}
              </>
            )}
          </div>
        </form>
        <footer>
          <ShieldCheck />
          {access.sandbox ? '本机试用环境' : '受保护的工作空间'}
        </footer>
      </section>
    </main>
  );
}

function Panel({ page }: { page: Page }) {
  switch (page) {
    case 'publish':
    case 'edit':
      return <Studio page={page} />;
    case 'members':
    case 'audit':
      return <Team page={page} />;
    case 'knowledge':
      return <Knowledge />;
    case 'venue':
      return <VenueManager />;
    case 'catalog':
      return <Catalogue />;
    case 'integrations':
      return <Integrations />;
    case 'inbox':
    case 'tickets':
      return <Inbox page={page} />;
    case 'leads':
      return <Leads />;
    case 'phone':
      return <Telephone />;
    case 'billing':
    case 'subscription':
    case 'employee':
    case 'reviews':
      return <Finance page={page} />;
    case 'operations':
      return <Reports />;
  }
}
type AccountAction = 'activate' | 'organizations' | 'switch' | 'account' | 'join' | 'password';
function Shell({
  access,
  update,
  reload,
}: {
  access: Access;
  update: (v: Access) => void;
  reload: () => void;
}) {
  const user = access.user!;
  const allowed = menu.filter((m) => user.permissions.includes(m.right));
  const [selected, select] = useState(startingPage);
  const page = allowed.find((m) => m.key === selected) || allowed[0];
  const [drawer, open] = useState(false);
  const [account, set] = useState<AccountAction>();
  const [refresh, change] = useState(0);
  const [busy, spin] = useState(false);
  const [notice, tell] = useState<{ text: string; bad?: boolean }>();
  const working = useRef(false);
  const unsaved = useRef(false);
  const [pending, promptLeave] = useState<{ act: () => void }>();
  const leave = useCallback((act: () => void) => {
    if (unsaved.current) promptLeave({ act });
    else act();
  }, []);
  const main = useRef<HTMLElement>(null);
  const revise = useCallback(() => change((n) => n + 1), []);
  useEffect(() => {
    let timer: number | undefined;
    const notify = () => {
      if (!timer)
        timer = window.setTimeout(() => {
          timer = undefined;
          revise();
        }, 160);
    };
    const off = events('/api/workspace/events', headers(user), notify, reload);
    const nav = () => {
      const destination = startingPage();
      if (unsaved.current && destination !== 'edit') {
        history.replaceState(null, '', '#edit');
        leave(() => {
          location.hash = destination;
          select(destination);
        });
      } else select(destination);
    };
    window.addEventListener('hashchange', nav);
    return () => {
      off();
      window.clearTimeout(timer);
      window.removeEventListener('hashchange', nav);
    };
  }, [user.org, user.actor, user.csrf, reload, revise, leave]);
  useEffect(() => {
    if (!notice || notice.bad) return;
    const timer = setTimeout(() => tell(undefined), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    document.title = page.label + ' · ' + user.workspace + ' · Concourse AI';
    main.current?.scrollTo(0, 0);
    window.scrollTo(0, 0);
    open(false);
    tell(undefined);
  }, [page.key, user.workspace]);
  function go(key: Page) {
    if (key === page.key) {
      open(false);
      return;
    }
    leave(() => {
      if (location.hash !== '#' + key) location.hash = key;
      select(key);
      open(false);
    });
  }
  async function run(fn: () => Promise<unknown>, success?: string) {
    if (working.current) return false;
    working.current = true;
    spin(true);
    tell(undefined);
    try {
      await fn();
      if (success) tell({ text: success });
      revise();
      return true;
    } catch (e) {
      if (e instanceof Failure && e.status === 401) reload();
      else tell({ text: err(e), bad: true });
      return false;
    } finally {
      working.current = false;
      spin(false);
    }
  }
  function post<T = unknown>(path: string, body: Payload = {}) {
    return api<T>(user, path, body);
  }
  const desk: Dashboard = {
    user,
    unsaved,
    sandbox: access.sandbox,
    refresh,
    busy,
    problem: notice?.bad ? notice.text : undefined,
    go,
    run,
    reload: revise,
    post,
    account: () => set(user.temporary ? 'activate' : 'account'),
  };
  const close = () => set(undefined);
  function handle(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = values(e.currentTarget);
    leave(
      () =>
        void run(async () => {
          if (account === 'activate') {
            await post('activate', body);
            reload();
          }
          if (account === 'password') {
            if (body.password !== body.repeat) throw Error('两次新密码不一致。');
            update(await post<Access>('password', { current: body.current, password: body.password }));
          }
          if (account === 'organizations') update(await post<Access>('organizations', body));
          close();
        })
    );
  }
  if (account === 'join')
    return (
      <SignIn
        access={access}
        update={(v) => {
          close();
          update(v);
        }}
        onClose={close}
      />
    );
  return (
    <Desk.Provider value={desk}>
      <div className="lx-shell">
        {drawer && <button aria-label="关闭菜单" className="lx-scrim" onClick={() => open(false)} />}
        <aside className={'lx-sidebar' + (drawer ? ' is-open' : '')}>
          <div className="lx-between">
            <Logo />
            <button className="lx-icon lx-nav-close" onClick={() => open(false)} aria-label="收起导航">
              <X />
            </button>
          </div>
          <button className="lx-space" onClick={() => set('switch')}>
            <span>
              <Building2 />
            </span>
            <b>{user.workspace}</b>
            <ChevronDown />
          </button>
          <nav aria-label="工作台">
            {allowed.map((item, i) => (
              <div key={item.key}>
                {allowed[i - 1]?.group !== item.group && <div className="lx-nav-group">{item.group}</div>}
                <a
                  aria-current={page.key === item.key ? 'page' : undefined}
                  href={'#' + item.key}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
                    e.preventDefault();
                    go(item.key);
                  }}
                >
                  <item.icon />
                  {item.label}
                </a>
              </div>
            ))}
          </nav>
          <button className="lx-me" onClick={() => set('account')}>
            <span>{user.name.slice(0, 1)}</span>
            <span>
              <b>{user.name}</b>
              <small>{roles[user.role]}</small>
            </span>
            <ChevronRight />
          </button>
        </aside>
        <main className="lx-area" ref={main}>
          <header className="lx-topbar">
            <div className="lx-row">
              <button className="lx-icon lx-mobile-menu" onClick={() => open(true)} aria-label="打开导航">
                <Menu />
              </button>
              <span className="lx-breadcrumb">
                工作台 <ChevronRight />
              </span>
              <b>{page.label}</b>
            </div>
            <div className="lx-row">
              {access.sandbox && (
                <span className="lx-environment">
                  <i />
                  {user.trial ? '独立试用' : '本机环境'}
                </span>
              )}
              {user.temporary && (
                <button className="lx-link" onClick={() => set('activate')}>
                  设置登录账号
                </button>
              )}
              <button className="lx-icon" title="刷新" aria-label="刷新" onClick={revise}>
                <RefreshCcw />
              </button>
              <button
                className="lx-icon"
                title="账号与退出"
                aria-label="账号与退出"
                onClick={() => set('account')}
              >
                <CircleUserRound />
              </button>
            </div>
          </header>
          <div className="lx-area-body">
            <Panel page={page.key} key={page.key} />
          </div>
        </main>
        {notice && (
          <div
            role={notice.bad ? 'alert' : 'status'}
            className={'lx-notice' + (notice.bad ? ' problem' : '')}
          >
            {!notice.bad && <Check />}
            <span>{notice.text}</span>
            <button className="lx-icon" onClick={() => tell(undefined)} aria-label="关闭提示">
              <X />
            </button>
          </div>
        )}
        {account && (
          <Modal
            close={close}
            title={
              {
                activate: '设置登录账号',
                switch: '工作空间',
                organizations: '新建工作空间',
                account: '我的账号',
                password: '修改密码',
              }[account]
            }
          >
            {account === 'switch' ? (
              <div className="lx-form">
                {user.memberships.map((m) => (
                  <button
                    className="lx-space-item"
                    key={m.org}
                    onClick={() => {
                      if (user.org === m.org) return close();
                      leave(
                        () =>
                          void run(async () => {
                            const next = await post<Access>('switch', { org: m.org });
                            close();
                            update(next);
                          })
                      );
                    }}
                  >
                    <Building2 />
                    <span>
                      {m.name}
                      <small>{roles[m.role]}</small>
                    </span>
                    {user.org === m.org && <Check />}
                  </button>
                ))}
                {user.role === 'admin' && (access.allowSignup || access.sandbox) && (
                  <button className="lx-btn" onClick={() => set('organizations')}>
                    <Plus />
                    新建空间
                  </button>
                )}
                <button className="lx-link" onClick={() => leave(() => set('join'))}>
                  使用邀请加入其他空间
                </button>
              </div>
            ) : account === 'account' ? (
              <div className="lx-form">
                <p>
                  <b>{user.name}</b> · {roles[user.role]}
                </p>
                <p>{user.temporary ? '试用账号，退出前可设置登录信息。' : user.login}</p>
                {user.temporary && (
                  <button className="lx-btn primary" onClick={() => set('activate')}>
                    设置登录账号
                  </button>
                )}
                {!user.temporary && (
                  <button className="lx-btn" onClick={() => set('password')}>
                    修改密码
                  </button>
                )}
                <button className="lx-btn" onClick={() => set('switch')}>
                  <Building2 />
                  切换工作空间
                </button>
                <button
                  className="lx-btn danger"
                  onClick={() =>
                    leave(
                      () =>
                        void run(async () => {
                          await post('logout');
                          update({ ...access, user: null });
                        })
                    )
                  }
                >
                  <LogOut />
                  退出登录
                </button>
              </div>
            ) : (
              <form className="lx-form" onSubmit={handle}>
                {account === 'password' ? (
                  <>
                    <p>适用于此账号加入的所有工作空间。修改后会退出其他设备。</p>
                    <input name="login" autoComplete="username" value={user.login} hidden readOnly />
                    <Field title="当前密码">
                      <input
                        name="current"
                        type="password"
                        autoComplete="current-password"
                        minLength={12}
                        maxLength={192}
                        required
                      />
                    </Field>
                    <Field title="新密码">
                      <input
                        name="password"
                        type="password"
                        autoComplete="new-password"
                        minLength={12}
                        maxLength={192}
                        placeholder="至少 12 个字符"
                        required
                      />
                    </Field>
                    <Field title="再次输入新密码">
                      <input
                        name="repeat"
                        type="password"
                        autoComplete="new-password"
                        minLength={12}
                        maxLength={192}
                        required
                      />
                    </Field>
                  </>
                ) : account === 'activate' ? (
                  <>
                    <p>保留当前试用数据，之后可用这个账号重新登录。</p>
                    <Field title="显示名称">
                      <input name="name" defaultValue={user.name} maxLength={36} required />
                    </Field>
                    <Field title="账号">
                      <input
                        name="login"
                        autoComplete="username"
                        placeholder="以字母开头的 3 至 50 位账号"
                        required
                        minLength={3}
                        maxLength={50}
                      />
                    </Field>
                    <Field title="密码">
                      <input
                        name="password"
                        autoComplete="new-password"
                        type="password"
                        minLength={12}
                        maxLength={192}
                        required
                        placeholder="至少 12 个字符"
                      />
                    </Field>
                  </>
                ) : (
                  <Field title="空间名称">
                    <input name="name" required maxLength={42} placeholder="新团队名称" />
                  </Field>
                )}
                <button disabled={busy} className="lx-btn primary">
                  确认
                </button>
              </form>
            )}
          </Modal>
        )}
        {pending && (
          <Modal title="尚有未保存的配置" close={() => promptLeave(undefined)}>
            <div className="lx-form">
              <p>离开将丢失本次修改。可以返回编辑器先保存草稿。</p>
              <div className="lx-row">
                <button className="lx-btn primary" onClick={() => promptLeave(undefined)}>
                  继续编辑
                </button>
                <button
                  className="lx-btn danger"
                  onClick={() => {
                    unsaved.current = false;
                    promptLeave(undefined);
                    pending.act();
                  }}
                >
                  放弃修改并离开
                </button>
              </div>
            </div>
          </Modal>
        )}
      </div>
    </Desk.Provider>
  );
}

type EntryTarget = { org: string; name: string; switchRequired: boolean };
function MemberEntry({
  user,
  update,
  reload,
}: {
  user: User;
  update: (v: Access) => void;
  reload: () => void;
}) {
  const [next, set] = useState<EntryTarget>();
  const [issue, warn] = useState('');
  const [busy, spin] = useState(false);
  useEffect(() => {
    warn('');
    set(undefined);
    if (!entry || !/^[\w-]{24}$/.test(entry)) {
      warn('入口不完整，请重新打开原链接。');
      return;
    }
    let active = true;
    void api<EntryTarget>(user, 'entry/' + entry + '?target=' + destination)
      .then((value) => {
        if (!active) return;
        if (value.switchRequired) set(value);
        else if (value.org === user.org) location.replace('/#' + destination);
        else warn('工作空间已变更，请重新打开原链接。');
      })
      .catch((e) => {
        if (active) warn(err(e));
      });
    return () => {
      active = false;
    };
  }, [user]);
  async function proceed() {
    if (!next) return;
    spin(true);
    try {
      update(await api<Access>(user, 'switch', { org: next.org }));
    } catch (e) {
      warn(err(e));
    } finally {
      spin(false);
    }
  }
  if (!issue && !next) return <Loading />;
  return (
    <main className="lx-entry">
      <section className="lx-panel lx-stack">
        <Logo />
        <h1>{issue ? '无法打开此入口' : '链接来自其他工作空间'}</h1>
        {issue ? (
          <p role="alert" className="lx-error">
            {issue}
          </p>
        ) : (
          <>
            <p>
              当前登录的是 <b>{user.workspace}</b>。此链接来自 <b>{next?.name}</b>，需要切换后再办理。
            </p>
            <small>当前浏览器的其他工作台页面也会切换，请先保存修改。</small>
            <button type="button" className="lx-btn primary" disabled={busy} onClick={proceed}>
              切换并继续
              <ArrowRight />
            </button>
          </>
        )}
        <div className="lx-between">
          <a className="lx-link" href="/">
            返回当前工作台
          </a>
          {issue && (
            <button className="lx-link" onClick={reload}>
              重新核对
            </button>
          )}
        </div>
      </section>
    </main>
  );
}
function AccessGate() {
  const [access, update] = useState<Access>();
  const [joining, offer] = useState(!!invite);
  const [issue, warn] = useState('');
  const epoch = useRef(0);
  const reload = useCallback(() => {
    const turn = ++epoch.current;
    void api<Access>(null, 'me')
      .then((value) => {
        if (epoch.current === turn) {
          warn('');
          update(value);
        }
      })
      .catch((e) => {
        if (epoch.current === turn) {
          warn(err(e));
          update(undefined);
        }
      });
  }, []);
  useEffect(() => {
    document.title = '工作台 · Concourse AI';
    reload();
    return () => {
      epoch.current++;
    };
  }, [reload]);
  const set = (value: Access) => {
    epoch.current++;
    offer(false);
    update(value);
  };
  if (!access) return <Loading issue={issue} again={reload} />;
  if (!access.user || joining)
    return (
      <SignIn
        access={access}
        update={set}
        initialInvitation={joining ? invite : ''}
        onClose={access.user ? () => offer(false) : undefined}
      />
    );
  if (entry !== null)
    return <MemberEntry key={access.user.csrf} user={access.user} update={set} reload={reload} />;
  return (
    <Shell
      key={access.user.org + access.user.actor + access.user.csrf}
      access={access}
      update={set}
      reload={reload}
    />
  );
}

export default function Workspace() {
  return (
    <div className="lx">
      {contactRoute ? <PrivateContact route={contactRoute} /> : publication ? <Visitor /> : <AccessGate />}
    </div>
  );
}
