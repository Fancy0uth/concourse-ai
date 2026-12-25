import {
  createContext,
  type CSSProperties,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Check, ChevronRight, Clipboard, RefreshCw, type LucideIcon, X } from 'lucide-react';

export type Role = 'admin' | 'ops' | 'agent' | 'employee' | 'auditor';
export const roles: Record<Role, string> = {
  admin: '管理员',
  ops: '运营',
  agent: '坐席',
  employee: '员工',
  auditor: '审计员',
};
export const roleKeys = Object.keys(roles) as Role[];
export const channels = {
  web: '网页服务台',
  widget: '外站挂件',
  app: 'App 内嵌页',
  message: '消息渠道',
  phone: '语音电话',
  employee: '员工入口',
  kiosk: '场馆大屏',
  qr: '包装码',
};
export type Channel = keyof typeof channels;
export const channelKeys = Object.keys(channels) as Channel[];
export const agents = {
  discovery: '选品顾问',
  sales: '销售顾问',
  support: '客户支持',
  retention: '订阅挽留',
  phone: '电话服务',
  hr: '员工服务',
};
export const tools = {
  catalog: '商品目录',
  checkout: '试用结算',
  ticket: '服务工单',
  subscription: '订阅管理',
  appointment: '到店预约',
  hr: '员工自助',
  warranty: '质保登记',
  hkTravel: '香港机场公开数据（大屏及续聊）',
};
export const collections = { service: '旅客服务', product: '产品资料', policy: '业务制度' };
export const engines = { lam_audio: 'LAM 3D', lite_avatar: 'LiteAvatar', audio: '仅语音', text: '仅文字' };
export const devices = { halo: 'Halo 全息舱', gateway: 'Gateway 7ft', portal: 'Portal 32″' };
export const labels: Record<string, string> = {
  ...channels,
  ...agents,
  bot: '智能接待',
  waiting: '等待坐席',
  human: '人工接管',
  closed: '已结束',
  absent: '未绑定',
  configured: '已配置',
  declared: '待投递验证',
  authenticated: '凭据可用',
  authorized: '授权已核对',
  disabled: '已停用',
  changed: '目标已变更',
  queued: '排队中',
  processing: '处理中',
  succeeded: '已收回执',
  failed: '失败',
  uncertain: '待核对',
  attention: '需要处理',
  manual: '人工处理',
  pending: '待审批',
  draft: '退回草稿',
  rejected: '已驳回',
  done: '已完成',
  resolved: '已解决',
  superseded: '已失效',
  registered: '已登记',
  local: '本机实接',
  sandbox: '沙盒',
  production: '生产',
  reply: '发送回复',
  ticket: '工单',
  order: '订单同步',
  lookup: '查询',
  refund: '退款',
  book: '预约',
  sms: '短信',
  leave: '请假',
  expense: '报销',
  room: '会议室',
  it: 'IT 工单',
  subscription: '订阅',
  appointment: '预约',
  active: '生效中',
  paused: '已暂停',
  canceled: '已取消',
  operator: '人工坐席',
  visitor: '访客',
  assistant: '智能助手',
  system: '系统',
  approved: '审批通过',
  verified: '已回读',
  accepted: '已接收',
  acknowledged: '接口已接受',
  yes: '是',
  no: '否',
  all: '所有角色',
};
export const label = (k: string | undefined) => (k ? (Object.hasOwn(labels, k) ? labels[k] : k) : '—');
// A successful dispatch is not a resolution of the customer's problem.
export const caseLabel = (kind: string, status: string) =>
  kind === 'ticket' && status === 'done' ? '已同步到外部' : label(status);
const ticketStates: Record<string, string> = {
  new: '新建',
  open: '处理中',
  pending: '等待回复',
  hold: '暂挂',
  solved: '已解决',
  closed: '已关闭',
};
export const ticketState = (s: string) => (Object.hasOwn(ticketStates, s) ? ticketStates[s] : '待核对');
export type User = {
  org: string;
  actor: string;
  role: Role;
  workspace: string;
  login: string;
  name: string;
  temporary: boolean;
  csrf: string;
  trial: boolean;
  memberships: { org: string; name: string; role: Role }[];
  permissions: string[];
};
export type Access = { user: User | null; sandbox: boolean; allowSignup: boolean; sso?: boolean };
export type Page =
  | 'publish'
  | 'edit'
  | 'inbox'
  | 'tickets'
  | 'leads'
  | 'phone'
  | 'knowledge'
  | 'catalog'
  | 'venue'
  | 'operations'
  | 'integrations'
  | 'members'
  | 'audit'
  | 'reviews'
  | 'employee'
  | 'billing'
  | 'subscription';
export type Payload = Record<string, unknown> | File | FormData;
export class Failure extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
  }
}
export const err = (e: unknown) =>
  e instanceof Error && e.name !== 'TypeError' ? e.message : '连接中断，请检查网络后重试。';
export function headers(user: User | null, body?: Payload) {
  return {
    'X-LiveX-Client': 'studio',
    ...(user ? { 'X-LiveX-Org': user.org, 'X-LiveX-CSRF': user.csrf } : {}),
    ...(body && !(body instanceof FormData)
      ? { 'Content-Type': body instanceof File ? 'application/octet-stream' : 'application/json' }
      : {}),
  };
}
export async function checked(res: Response) {
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    throw new Failure(detail.error || '操作未完成，请刷新后重试。', res.status);
  }
  return res;
}
export async function api<T>(
  user: User | null,
  path: string,
  body?: Payload,
  signal?: AbortSignal
): Promise<T> {
  const response = await checked(
    await fetch('/api/workspace/' + path, {
      method: body ? 'POST' : 'GET',
      headers: headers(user, body),
      body: body instanceof File || body instanceof FormData ? body : body && JSON.stringify(body),
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      signal: signal || AbortSignal.timeout(125000),
    })
  );
  return response.json();
}
export function events(path: string, headers: HeadersInit, changed: () => void, revoked: () => void) {
  const abort = new AbortController();
  const { signal } = abort;
  let timer: number | undefined;
  let first = true;
  async function watch() {
    try {
      const res = await fetch(path, { headers, cache: 'no-store', signal, credentials: 'same-origin' });
      if (signal.aborted) return;
      if ([401, 403, 404, 409, 410].includes(res.status)) {
        revoked();
        return;
      }
      if (!res.ok || !res.body) throw Error();
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let part = '';
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done || signal.aborted) break;
        const frames = (part + value).split('\n\n');
        part = frames.pop() || '';
        for (const v of frames) {
          if (v === 'data: revoked') {
            revoked();
            return;
          }
          if (v === 'data: refresh' || (v === 'data: ready' && !first)) changed();
          if (v === 'data: ready') first = false;
        }
      }
    } catch {
      /* Reconnect without including the bearer in an EventSource URL. */
    }
    if (!signal.aborted) timer = window.setTimeout(watch, 1400);
  }
  void watch();
  return () => {
    abort.abort();
    window.clearTimeout(timer);
  };
}

export interface Dashboard {
  user: User;
  sandbox: boolean;
  refresh: number;
  busy: boolean;
  problem?: string;
  unsaved: { current: boolean };
  go: (page: Page) => void;
  reload: () => void;
  account: () => void;
  run: (fn: () => Promise<unknown>, success?: string) => Promise<boolean>;
  post: <T = unknown>(path: string, body?: Payload) => Promise<T>;
}
export const Desk = createContext<Dashboard>(null!);
export const useDesk = () => useContext(Desk);
export function useData<T>(path?: string, listen = true) {
  const { user, refresh } = useDesk();
  const [item, set] = useState<{ path: string; value: T }>();
  const [issue, warn] = useState('');
  const [tick, revise] = useState(0);
  const epoch = listen ? refresh : 0;
  useEffect(() => {
    const controller = new AbortController();
    if (path) {
      warn('');
      void api<T>(user, path, undefined, controller.signal)
        .then((value) => {
          if (!controller.signal.aborted) set({ path, value });
        })
        .catch((e) => {
          if (!controller.signal.aborted) warn(err(e));
        });
    }
    return () => controller.abort();
  }, [user.org, user.actor, path, tick, epoch]);
  return {
    data: item && item.path === path ? item.value : undefined,
    issue,
    again: () => revise((i) => i + 1),
  };
}
export function Loading({ issue, again }: { issue?: string; again?: () => void }) {
  return (
    <div className="lx-empty" role={issue ? 'alert' : 'status'}>
      {issue || '载入中…'}
      {issue && again && (
        <button className="lx-btn" onClick={again}>
          <RefreshCw />
          重试
        </button>
      )}
    </div>
  );
}
export function Empty({
  icon: Icon,
  title,
  children,
}: {
  icon?: LucideIcon;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="lx-empty">
      {Icon && <Icon size={28} />}
      <strong>{title}</strong>
      {children}
    </div>
  );
}
export function Heading({ title, help, children }: { title: string; help?: string; children?: ReactNode }) {
  return (
    <div className="lx-heading">
      <div>
        <h1>{title}</h1>
        {help && <p>{help}</p>}
      </div>
      {children && <div className="lx-row">{children}</div>}
    </div>
  );
}
export const stamp = (value?: string | number | null) =>
  value
    ? new Intl.DateTimeFormat('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(value))
    : '—';
export const money = (cents?: number | null) =>
  cents == null
    ? '未接入'
    : new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', minimumFractionDigits: 2 }).format(
        cents / 100
      );
export const short = (id?: string) => (id ? id.slice(0, 8).toUpperCase() : '—');
export const description = (values: Record<string, unknown>, fields: Record<string, string>) =>
  Object.entries(fields)
    .filter(([key]) => values[key] != null)
    .map(([key, name]) => name + ' ' + (key === 'amount' ? money(Number(values[key])) : String(values[key])))
    .join(' · ');
export function Badge({ value, children }: { value: string; children?: ReactNode }) {
  const state = [
    'authorized',
    'succeeded',
    'registered',
    'done',
    'yes',
    'resolved',
    'active',
    'approved',
  ].includes(value)
    ? 'good'
    : ['failed', 'rejected', 'attention', 'no', 'changed', 'canceled'].includes(value)
      ? 'bad'
      : ['waiting', 'pending', 'uncertain', 'manual', 'draft', 'production'].includes(value)
        ? 'warn'
        : ['processing', 'queued', 'human', 'authenticated'].includes(value)
          ? 'info'
          : 'plain';
  return <span className={'lx-badge ' + state}>{children || label(value)}</span>;
}
export function Field({ title, help, children }: { title: string; help?: string; children: ReactNode }) {
  return (
    <label className="lx-field">
      <span>{title}</span>
      {children}
      {help && <small>{help}</small>}
    </label>
  );
}
export function Copy({
  value,
  title = '复制',
  mini = false,
}: {
  value: string;
  title?: string;
  mini?: boolean;
}) {
  const [text, set] = useState('');
  return (
    <button
      type="button"
      className={'lx-btn ' + (mini ? 'lx-mini' : '')}
      aria-label={text || title}
      title={text || title}
      onClick={async (e) => {
        e.stopPropagation();
        try {
          await navigator.clipboard.writeText(value);
          set('已复制');
        } catch {
          set('请手动复制');
        }
        setTimeout(() => set(''), 2200);
      }}
    >
      {text ? <Check /> : <Clipboard />}
      {(!mini || text) && (text || title)}
    </button>
  );
}
export function Modal({
  title,
  children,
  close,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  wide?: boolean;
}) {
  const desk = useDesk();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      className={'lx-modal' + (wide ? ' wide' : '')}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="lx-between lx-dialog-head">
        <h2>{title}</h2>
        <button className="lx-icon" type="button" aria-label="关闭弹窗" onClick={close}>
          <X />
        </button>
      </div>
      <div className="lx-dialog-body">
        {children}
        {desk?.problem && (
          <p className="lx-error" role="alert">
            {desk.problem}
          </p>
        )}
      </div>
    </dialog>
  );
}
export function Open({ children, click }: { children: ReactNode; click: () => void }) {
  return (
    <button type="button" className="lx-link" onClick={click}>
      {children}
      <ChevronRight />
    </button>
  );
}
export const theme = (color: string) =>
  ({ '--theme': color, '--theme-fg': contrast(color) }) as CSSProperties;
export function contrast(color: string) {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(color.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.183 ? '#101918' : '#fff';
}
export const values = (form: HTMLFormElement) =>
  Object.fromEntries(new FormData(form).entries()) as Record<string, string>;
export function cents(value: string) {
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(value)) throw Error('请输入人民币金额，最多两位小数。');
  return Math.round(Number(value) * 100);
}
export function mark(key: string) {
  const tags = location.hash.slice(1);
  return new URLSearchParams(tags).get(key);
}
