import { useState } from 'react';
import { Pages, usePages, type Paginated } from './Pages';
import { BadgeCheck, Cable, ChevronRight, Clock, Link2, Plug, ShieldCheck, Undo2 } from 'lucide-react';
import {
  Badge,
  Copy,
  Empty,
  Field,
  Heading,
  label,
  Loading,
  Modal,
  money,
  short,
  stamp,
  useData,
  useDesk,
  values,
} from './core';
import type { CatalogueData } from './Catalogue';
import './integrations.css';

type Binding = { id: string; driver: string; mode: string; actions: string[] };
type Connector = {
  kind: string;
  label: string;
  status: string;
  mode?: string;
  binding?: string;
  options: Binding[];
  actions: string[];
  granted: string[];
  checked_at?: string;
  revision: number;
  lastRead?: { at: string; receipt: string };
  detail: string;
};
type Task = {
  id: string;
  action: string;
  kind: string;
  status: string;
  updated_at: string;
  attempts: number;
  issue?: string;
  case_id?: string;
  readable: boolean;
  receipt?: {
    id: string;
    mode: string;
    action: string;
    status: string;
    reconciledAt?: string;
    externalState?: string;
    orderId?: string;
    amount?: number;
    movements?: number;
    localId?: boolean;
    responseCode?: number;
  };
};
type All = { connectors: Connector[]; jobs: Task[] };
const common: Record<string, string> = {
  gitea: '私有库建单、回读及对账',
  zendesk: '创建私密服务工单并回读',
  erp: '读取库存、同步试用订单与退款',
  crm: '访客单独同意后，同步线索编号与咨询类别，支持停用档案',
  shopify: '按 SKU 查询变体库存',
  stripe: '验证测试支付和退款回执',
  phone: '本机通话、预约和短信沙盒',
  message: '签名回调与双向回复',
  maps: '地点查询',
  pms: '酒店行政服务查询',
  his: '行政资料查询，不处理病历',
  wechatpay: '商户交易状态核对',
  alipay: '商户交易状态核对',
  youzan: '商品查询',
  wecom: '企业微信群机器人与消息网关',
  dingtalk: '加签群机器人与消息网关',
  feishu: '消息回复和投递回执',
};
const describe = (b: Binding) =>
  b.id === 'lab-radicale'
    ? 'Radicale · 本机独立日历'
    : b.id === 'lab-contacts'
      ? 'Tryton 客户档案（本机账套）'
      : b.id === 'lab-tryton'
        ? 'Tryton 7.8 · 本机 ERP'
        : b.id === 'lab-gitea'
          ? '本机 Gitea · 原生接口'
          : b.id.startsWith('lab-')
            ? '本机签名网关 · 沙盒'
            : b.id + ' · ' + (b.driver === 'native' ? '原生接口' : '签名网关') + ' · ' + label(b.mode);
const usable = (c: Connector) => ['configured', 'declared', 'authenticated', 'authorized'].includes(c.status);
type Lookup = {
  verifiedAt?: string;
  price?: number;
  qty?: number;
  receipt: string;
  info?: string;
  sku?: string;
  size?: string;
};
function ScopeStatus({ item }: { item: Connector }) {
  if (item.status === 'declared' && ['pms', 'his', 'wechatpay', 'alipay', 'youzan'].includes(item.kind)) {
    return item.lastRead ? (
      <Badge value="succeeded">有只读记录</Badge>
    ) : (
      <Badge value="declared">待查询核对</Badge>
    );
  }
  return <Badge value={item.status} />;
}
function Query({ item }: { item: Connector }) {
  const { run, post, busy } = useDesk();
  const directory = ['pms', 'his'].includes(item.kind);
  const restricted =
    (directory || ['wechatpay', 'alipay', 'youzan'].includes(item.kind)) &&
    item.options.some((b) => b.id === item.binding && b.driver === 'native');
  const isStock = ['erp', 'shopify'].includes(item.kind);
  const { data } = useData<CatalogueData>(isStock ? 'catalog' : undefined);
  const [sku, select] = useState('LX-ARC-INK');
  const [size, choose] = useState('M');
  const [result, set] = useState<Lookup & { version?: number }>();
  const row = data?.inventory.find((i) => i.sku === sku);
  return (
    <div className="lx-form">
      <form
        className="lx-form"
        onSubmit={(e) => {
          e.preventDefault();
          const input = values(e.currentTarget);
          set(undefined);
          void run(async () => {
            const r = await post<Lookup>('connectors/' + item.kind + '/lookup', {
              ...input,
              ...(restricted ? { confirm: input.confirm === 'on' } : {}),
              sku,
              size,
              revision: item.revision,
            });
            set({ ...r, version: row?.version });
          });
        }}
      >
        {isStock ? (
          <>
            <Field title="商品">
              <select
                value={sku}
                onChange={(e) => {
                  const v = e.target.value;
                  select(v);
                  choose(Object.keys(data?.inventory.find((p) => p.sku === v)?.stockBySize || {})[0]);
                  set(undefined);
                }}
              >
                {data?.inventory.map((i) => (
                  <option key={i.sku} value={i.sku}>
                    {i.name} · {i.sku}
                  </option>
                ))}
              </select>
            </Field>
            {item.kind === 'erp' && (
              <Field title="规格">
                <select
                  value={size}
                  onChange={(e) => {
                    choose(e.target.value);
                    set(undefined);
                  }}
                >
                  {Object.keys(row?.stockBySize || {}).map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </Field>
            )}
            {row && (
              <small>
                当前试用库存 {row.stockBySize[size]} · {money(Math.round(row.price * 100))} · v{row.version}
              </small>
            )}
          </>
        ) : restricted ? (
          <>
            <Field title="已授权的查询编号">
              <input
                name="query"
                placeholder="请输入管理员登记的内部编号"
                maxLength={47}
                autoComplete="off"
                required
                disabled={busy}
                onChange={() => set(undefined)}
              />
            </Field>
            <label className="lx-check">
              <input type="checkbox" name="confirm" disabled={busy} required />
              {directory
                ? '确认按已登记编号只读查询' +
                  (item.kind === 'pms' ? '酒店配置' : '行政设施') +
                  '，不涉及个人记录'
                : '确认向正式商户发起一次只读查询，可能产生接口费'}
              {item.kind !== 'youzan' ? '，限管理员操作' : ''}
            </label>
          </>
        ) : (
          <Field title="查询条件">
            <input name="query" defaultValue="T2" maxLength={120} required />
          </Field>
        )}
        <button disabled={busy} className="lx-btn">
          查询外部系统
        </button>
      </form>
      {result && (
        <>
          <div className="lx-info">
            {result.info || '外部库存 ' + result.qty + ' · ' + money(result.price)}
            <br />
            {restricted ? '本次核对编号' : '回执'} {result.receipt}
            {result.verifiedAt && <p>查询时间 {new Date(result.verifiedAt).toLocaleString('zh-CN')}</p>}
          </div>
          {item.kind === 'erp' && (
            <button
              className="lx-btn primary"
              disabled={busy || !row}
              onClick={() =>
                run(async () => {
                  await post('connectors/erp/import', { ...result, revision: item.revision, confirm: true });
                  set(undefined);
                }, '已复核外部数据并更新本机试用库存。')
              }
            >
              确认覆盖该规格库存和商品单价
            </button>
          )}
        </>
      )}
    </div>
  );
}
function Notice({ item }: { item: Connector }) {
  const { run, post, busy } = useDesk();
  const { data } = useData<{ tickets: { id: string; subject: string; data: { channel?: string } }[] }>(
    'tickets'
  );
  const options = data?.tickets.filter((t) => t.data.channel);
  if (!options?.length) return <small>有服务工单后，可在此向已绑定的群发送处理提醒。</small>;
  return (
    <form
      className="lx-form"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const { ticket } = values(form);
        void run(async () => {
          await post('connectors/' + item.kind + '/notify/ticket', {
            ticket,
            confirm: true,
            mode: item.mode,
            revision: item.revision,
          });
          form.reset();
        }, '已登记工单提醒。相同目标和工单只会提交一次，请核对任务回执。');
      }}
    >
      <Field title="工单提醒">
        <select name="ticket" required>
          {options.map((t) => (
            <option key={t.id} value={t.id}>
              {short(t.id)} · {t.subject}
            </option>
          ))}
        </select>
      </Field>
      <p>只发内部工单编号和处理提示。收件群由服务端配置。</p>
      <label className="lx-check">
        <input type="checkbox" required />
        确认向{item.label} · {label(item.mode)} 发送群提醒
      </label>
      <button className="lx-btn" disabled={busy}>
        发送工单提醒
      </button>
    </form>
  );
}
function Details({ item, close }: { item: Connector; close: () => void }) {
  const { go, busy, run, post, user } = useDesk();
  const [target, select] = useState(item.binding || item.options[0]?.id);
  const [confirm, ask] = useState(false),
    [prod, ack] = useState(false);
  const choice = item.options.find((b) => b.id === target);
  const grant = item.options.find((b) => b.id === item.binding);
  const admin = user.role === 'admin';
  const ready = usable(item);
  const command = (op: string) =>
    run(async () => {
      await post('connectors/' + item.kind + '/' + op, {
        revision: item.revision,
        binding: target,
        confirm: prod,
      });
      ask(false);
    });
  return (
    <Modal title={item.label} close={close}>
      <div className="lx-form">
        <div className="lx-between">
          <ScopeStatus item={item} />
          <span>{item.mode && <Badge value={item.mode} />}</span>
        </div>
        <p>{common[item.kind]}</p>
        {item.detail && <p className={ready ? 'lx-info' : 'lx-warn'}>{item.detail}</p>}
        {grant && (
          <div>
            <b>{describe(grant)}</b>
            <p>配置范围 · {grant.actions.map(label).join('、')}</p>
            <small>
              上次核验 {stamp(item.checked_at)} · 连接版本 {item.revision}
            </small>
            {item.lastRead && (
              <p>
                上次只读成功 {stamp(item.lastRead.at)} · {item.lastRead.receipt}
              </p>
            )}
          </div>
        )}
        {item.kind === 'phone' && choice?.driver === 'native' && (
          <p className="lx-muted">
            CalDAV 专用日历按北京时间查询，每次占用 30 分钟。只写入预约编号和时段。
            {target === 'lab-radicale' ? '短信另走本机测试网关。' : '此连接不发送短信。'}
          </p>
        )}
        {target === 'lab-tryton' && (
          <p className="lx-info">Tryton 独立账套会确认销售单并出库。退款生成冲减单，不入库、不划款。</p>
        )}
        {choice?.driver === 'gateway' && target?.startsWith('lab-') && (
          <p className="lx-warn">
            此连接由独立的本机网关模拟业务系统。验证签名、范围和回执，不会投递至厂商。
          </p>
        )}
        {!item.options.length ? (
          <div className="lx-info">
            当前空间没有可选凭据。请在服务端配置该租户的授权目标和环境变量引用。这里不接收密钥。
          </div>
        ) : (
          admin && (
            <Field title="服务端配置">
              <select
                value={target}
                onChange={(e) => {
                  select(e.target.value);
                  ack(false);
                }}
              >
                {item.options.map((b) => (
                  <option key={b.id} value={b.id}>
                    {describe(b)}
                  </option>
                ))}
              </select>
            </Field>
          )
        )}
        {choice?.mode === 'production' && (
          <label className="lx-check">
            <input type="checkbox" checked={prod} onChange={(e) => ack(e.target.checked)} />
            已核实外部生产目标和操作范围
          </label>
        )}
        <div className="lx-row">
          {admin && choice && (!ready || target !== item.binding) && (
            <button
              className="lx-btn primary"
              disabled={busy || (choice.mode === 'production' && !prod)}
              onClick={() => command('bind')}
            >
              <Link2 />
              核验并绑定
            </button>
          )}
          {grant && item.status !== 'disabled' && (
            <button className="lx-btn" disabled={busy} onClick={() => command('verify')}>
              <ShieldCheck />
              验证连接
            </button>
          )}
          {admin && item.binding && item.status !== 'disabled' && (
            <button className="lx-link danger" onClick={() => ask(true)}>
              停用
            </button>
          )}
        </div>
        {confirm && (
          <div className="lx-form">
            <p className="lx-warn">停用后，旧版本任务不会再发给该系统。已经投递的请求需要在外部系统核对。</p>
            <div className="lx-row">
              <button disabled={busy} className="lx-btn danger" onClick={() => command('disable')}>
                确认停用
              </button>
              <button className="lx-link" onClick={() => ask(false)}>
                取消
              </button>
            </div>
          </div>
        )}
        {ready && target === item.binding && item.granted.includes('lookup') && (
          <Query key={item.revision} item={item} />
        )}
        {ready && target === item.binding && ['wecom', 'feishu', 'dingtalk'].includes(item.kind) && (
          <Notice key={item.revision} item={item} />
        )}
        {ready && item.kind === 'message' && (
          <button className="lx-btn" onClick={() => go('inbox')}>
            查看消息会话
            <ChevronRight />
          </button>
        )}
        {ready && item.kind === 'phone' && (
          <button className="lx-btn" onClick={() => go('phone')}>
            前往电话联调
            <ChevronRight />
          </button>
        )}
        {ready && grant?.id.startsWith('lab-') && ['wecom', 'feishu', 'dingtalk'].includes(item.kind) && (
          <button
            className="lx-btn"
            disabled={busy}
            onClick={() =>
              run(
                () =>
                  post('connectors/' + item.kind + '/exercise/send', {
                    nonce: crypto.randomUUID(),
                    text: 'Concourse 连接测试',
                  }),
                '已提交沙盒消息，请在任务记录中核对。'
              )
            }
          >
            发送沙盒测试消息
          </button>
        )}
      </div>
    </Modal>
  );
}

function TaskDetail({ task, title, close }: { task: Task; title: string; close: () => void }) {
  const { run, post, busy } = useDesk();
  const path = 'jobs/' + task.id + '/';
  const stopped = ['failed', 'uncertain'].includes(task.status);
  return (
    <Modal title={title + ' · ' + label(task.action)} close={close}>
      <div className="lx-stack">
        <div className="lx-between">
          <Badge value={task.status} />
          <small>
            已尝试 {task.attempts} 次 · {stamp(task.updated_at)}
          </small>
        </div>
        <div>
          <b>任务编号</b>
          <div className="lx-code">{task.id}</div>
        </div>
        {task.case_id && <p>内部单号 · {task.case_id}</p>}
        {task.receipt && (
          <>
            <div className="lx-between">
              <b>
                {label(task.receipt.mode)} · {label(task.receipt.status)}
              </b>
              <Copy value={task.receipt.id} title="复制回执" />
            </div>
            <div className="lx-code">{task.receipt.id}</div>
            {task.receipt.localId && (
              <p>接口返回 {task.receipt.responseCode}。上方为本地追踪号，平台未提供独立消息编号。</p>
            )}
            {task.receipt.externalState === 'confirmed' && (
              <p>
                Tryton 已确认 · {task.receipt.orderId}
                <br />
                {task.action === 'refund' ? '冲减金额' : '销售金额'} {money(task.receipt.amount)}
                {task.action === 'refund' ? ' · 没有实际划款' : ' · ' + task.receipt.movements + ' 笔出库'}
              </p>
            )}
            {task.receipt.orderId && task.receipt.externalState !== 'confirmed' && (
              <p>
                关联订单 {task.receipt.orderId}
                <br />
                {task.action === 'refund' ? '测试退款' : '测试成交'} {money(task.receipt.amount)}
              </p>
            )}
            {task.receipt.reconciledAt && (
              <p className="lx-info">已从外部服务回读核对 · {stamp(task.receipt.reconciledAt)}</p>
            )}
          </>
        )}
        {task.issue && <div className="lx-warn">{task.issue}</div>}
        {task.readable && ['succeeded', 'uncertain'].includes(task.status) && (
          <form
            className="lx-form"
            onSubmit={(e) => {
              e.preventDefault();
              const body = values(e.currentTarget);
              void run(() => post(path + 'reconcile', body), '已完成外部核对。');
            }}
          >
            {task.kind === 'zendesk' && task.status === 'uncertain' && (
              <Field title="待核对的 Zendesk 工单号">
                <input name="externalNumber" inputMode="numeric" pattern="[1-9][0-9]*" required />
              </Field>
            )}
            <button disabled={busy} className="lx-btn">
              <BadgeCheck />
              回读对账
            </button>
          </form>
        )}
        {task.status === 'failed' && task.attempts < 6 && (
          <button
            disabled={busy}
            className="lx-btn"
            onClick={() => run(() => post(path + 'retry'), '已按原操作编号重新入队。')}
          >
            <Undo2 />
            重试原任务
          </button>
        )}
        {stopped && (
          <form
            className="lx-form"
            onSubmit={(e) => {
              e.preventDefault();
              const body = values(e.currentTarget);
              void run(() => post(path + 'manual', body), '已标记人工核对。');
            }}
          >
            <Field title="人工处理原因">
              <textarea rows={2} name="reason" required maxLength={140} />
            </Field>
            <button className="lx-btn" disabled={busy}>
              转人工核对
            </button>
          </form>
        )}
      </div>
    </Modal>
  );
}

export default function Integrations() {
  const [queue, choose] = useState('all');
  const pages = usePages(queue === 'all' ? 'integrations' : 'integrations?queue=' + queue);
  const { data, issue, again } = useData<All & Paginated>(pages.path);
  const [task, detail] = useState(''),
    [current, show] = useState('');
  const [history, toggle] = useState(false),
    [query, search] = useState('');
  if (!data) return <Loading issue={issue} again={again} />;
  const connector = (key: string) => data.connectors.find((c) => c.kind === key);
  const item = connector(current),
    job = data.jobs.find((t) => t.id === task);
  const filter = (v: string) => v.toLowerCase().includes(query.toLowerCase());
  const shown = data.connectors.filter((c) => filter(c.kind + c.label));
  const list = data.jobs.filter((j) =>
    filter(
      [
        j.id,
        j.kind,
        connector(j.kind)?.label,
        label(j.action),
        label(j.status),
        j.receipt?.id,
        j.receipt?.orderId,
      ].join(' ')
    )
  );
  return (
    <>
      <Heading title="连接器" help="凭据由服务端托管。身份验证、授权范围和每笔业务回执分别记录。" />
      <div className="lx-stack">
        <div className="lx-between">
          <div className="lx-tabs">
            <button
              aria-pressed={!history}
              onClick={() => {
                toggle(false);
                search('');
                pages.reset();
                choose('all');
              }}
            >
              服务目录 · {data.connectors.length}
            </button>
            <button
              aria-pressed={history}
              onClick={() => {
                toggle(true);
                search('');
              }}
            >
              任务与回执 · {data.jobs.length}
            </button>
          </div>
          <div className="lx-row">
            {history && (
              <select
                style={{ width: 'auto' }}
                aria-label="投递队列"
                value={queue}
                onChange={(e) => {
                  pages.reset();
                  choose(e.target.value);
                  search('');
                }}
              >
                <option value="all">全部任务</option>
                <option value="attention">需处理</option>
                <option value="working">投递中</option>
                <option value="succeeded">已成功</option>
              </select>
            )}
            <div>
              <input
                aria-label="筛选连接器或任务"
                value={query}
                onChange={(e) => search(e.target.value)}
                placeholder={history ? '筛选本页任务、回执、订单' : '搜索服务名称'}
              />
            </div>
          </div>
        </div>
        {!history ? (
          <div className="lx-connector-grid">
            {shown.map((c) => (
              <button key={c.kind} className="lx-connector lx-panel" onClick={() => show(c.kind)}>
                <div className="lx-between">
                  <span className="lx-channel-icon">{c.binding ? <Cable /> : <Plug />}</span>
                  <ScopeStatus item={c} />
                </div>
                <h2>{c.label}</h2>
                <p>{common[c.kind]}</p>
                <div className="lx-between">
                  <small>
                    {c.options.find((o) => o.id === c.binding)
                      ? describe(c.options.find((o) => o.id === c.binding)!)
                      : c.options.length
                        ? '有可选配置'
                        : '未提供凭据'}
                  </small>
                  <ChevronRight />
                </div>
              </button>
            ))}
          </div>
        ) : (
          <section className="lx-panel flush">
            <div className="lx-table">
              <table>
                <thead>
                  <tr>
                    <th>任务</th>
                    <th>服务</th>
                    <th>投递状态</th>
                    <th>尝试</th>
                    <th>更新时间</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((t) => (
                    <tr key={t.id}>
                      <td>
                        {label(t.action)}
                        <small>{short(t.id)}</small>
                      </td>
                      <td>
                        {connector(t.kind)?.label}
                        <small>{t.receipt && label(t.receipt.mode)}</small>
                      </td>
                      <td>
                        <Badge value={t.status} />
                        {t.receipt?.reconciledAt && <small>已对账</small>}
                      </td>
                      <td>{t.attempts}</td>
                      <td>{stamp(t.updated_at)}</td>
                      <td>
                        <button className="lx-link" onClick={() => detail(t.id)}>
                          查看任务
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!list.length && <Empty icon={Clock} title="没有匹配的任务" />}
            <Pages page={data.page} turn={pages.set} title="任务与回执" />
          </section>
        )}
      </div>
      {item && <Details item={item} close={() => show('')} />}
      {job && (
        <TaskDetail task={job} title={connector(job.kind)?.label || job.kind} close={() => detail('')} />
      )}
    </>
  );
}
