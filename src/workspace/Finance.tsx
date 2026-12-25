import { useEffect, useState } from 'react';
import { reasons } from './retention';
import { Pages, usePages, type Paginated, type PageInfo } from './Pages';
import { ArrowRight, CalendarDays, ClipboardCheck, CornerDownLeft, ReceiptText } from 'lucide-react';
import {
  Badge,
  cents,
  description,
  Empty,
  Field,
  Heading,
  Loading,
  Modal,
  money,
  short,
  stamp,
  useData,
  useDesk,
  values,
} from './core';

interface RecordItem {
  id: string;
  subject: string;
  kind: string;
  name?: string;
  author?: string;
  reason?: string;
  created_at: string;
  status: string;
  result?: { id?: string; receipt?: { id: string }; monthly?: number; issue?: string };
  data: {
    amount?: number;
    reason?: string;
    discount?: number;
    note?: string;
    start?: string;
    days?: number;
    slot?: string;
    reference?: string;
    orderId?: string;
    kind?: string;
  };
}
type Order = {
  id: string;
  amount: number;
  kind: string;
  available: number;
  created: string;
  verified: boolean;
};
type Ledger = Paginated & {
  orders: Order[];
  recent: RecordItem[];
  limits: { refund: number };
  refundPage: PageInfo;
};
type Profile = { days: number; rooms: string[]; recent: RecordItem[] };
type Plan = {
  reminder?: { id: string; due: string; ready: boolean };
  subscription?: { price: number; revision: number; monthly: number; status: string; discount: number };
  recent: RecordItem[];
  limits: { discount: number };
};
const fields = {
  start: '开始',
  days: '申请天数',
  amount: '金额',
  discount: '折扣百分比',
  orderId: '订单',
  slot: '时段',
  reference: '凭据编号',
  note: '说明',
  reason: '原因',
};
const explain = (row: RecordItem) => (row.data ? description(row.data, fields) : '');
function History({ rows, open }: { rows: RecordItem[]; open?: (r: RecordItem) => void }) {
  return (
    <div className="lx-data-list">
      {rows.map((r) => (
        <div key={r.id}>
          <div className="lx-grow">
            <b>{r.subject}</b> <Badge value={r.status} />
            <p>{explain(r)}</p>
            <small>
              {stamp(r.created_at)} · {short(r.id)}
            </small>
            {r.reason && <p>处理意见 · {r.reason}</p>}
            {(r.result?.receipt || r.result?.id) && <p>回执 · {r.result?.receipt?.id || r.result?.id}</p>}
            {r.result?.issue && <p>{r.result.issue}</p>}
          </div>
          {r.status === 'draft' && open && (
            <button className="lx-btn" onClick={() => open(r)}>
              修改草稿
            </button>
          )}
        </div>
      ))}
      {!rows.length && <Empty icon={ReceiptText} title="暂无操作记录" />}
    </div>
  );
}
function Billing() {
  const [refundPage, flip] = useState(1);
  const pages = usePages('billing' + (refundPage > 1 ? '?refundPage=' + refundPage : ''));
  const { data, issue, again } = useData<Ledger>(pages.path);
  const { run, post, busy } = useDesk();
  const [row, select] = useState<Order>();
  const [nonce, renew] = useState(crypto.randomUUID());
  const [amount, change] = useState('');
  if (!data) return <Loading issue={issue} again={again} />;
  const cap = data.limits.refund;
  return (
    <>
      <Heading
        title="订单退款"
        help={'仅处理试用门店订单和 Stripe 测试支付。超过 ' + money(cap) + ' 需另一名管理员审批。'}
      />
      <div className="lx-stack">
        <section className="lx-panel flush">
          <h2 className="lx-pad">可核对订单</h2>
          <div className="lx-table">
            <table>
              <thead>
                <tr>
                  <th>订单号</th>
                  <th>来源</th>
                  <th>已付</th>
                  <th>仍可退</th>
                  <th>创建时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {data.orders.map((o) => (
                  <tr key={o.id}>
                    <td>
                      <code>{o.id}</code>
                    </td>
                    <td>{o.kind === 'erp' ? '试用门店' : 'Stripe 测试'}</td>
                    <td>{money(o.amount)}</td>
                    <td>{o.verified ? money(o.available) : '须核对原连接和回执'}</td>
                    <td>{stamp(o.created)}</td>
                    <td>
                      <button
                        className="lx-link"
                        disabled={!o.available}
                        onClick={() => {
                          select(o);
                          renew(crypto.randomUUID());
                          change('');
                        }}
                      >
                        申请退款
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!data.orders.length && (
            <Empty icon={ReceiptText} title="暂无可退订单">
              <p>完成试用结账后，订单将在这里显示。</p>
            </Empty>
          )}
          <Pages page={data.page} turn={pages.set} title="收款订单" />
        </section>
        <section className="lx-panel">
          <h2>退款进度</h2>
          <p>待审、投递中或待核对的申请均会预留对应金额。</p>
          <History rows={data.recent} />
          <Pages page={data.refundPage} turn={flip} title="退款进度" />
        </section>
      </div>
      {row && (
        <Modal title="提交退款" close={() => select(undefined)}>
          <form
            className="lx-form"
            onSubmit={(e) => {
              e.preventDefault();
              const input = values(e.currentTarget);
              void run(async () => {
                await post('refunds', {
                  orderId: row.id,
                  amount: cents(amount),
                  currency: 'CNY',
                  nonce,
                  reason: input.reason,
                  confirm: true,
                });
                select(undefined);
              }, '已登记申请，请查看退款进度。');
            }}
          >
            <b>{row.id}</b>
            <p>最多可退 {money(row.available)}，以执行时复核为准。</p>
            <Field title="退款金额（元）">
              <input
                name="amount"
                type="number"
                min=".01"
                max={row.available / 100}
                step=".01"
                value={amount}
                onChange={(e) => change(e.target.value)}
                required
              />
            </Field>
            <Field title="退款原因">
              <textarea name="reason" rows={3} required maxLength={180} />
            </Field>
            <label className="lx-check">
              <input type="checkbox" required />
              已核对该订单和退款金额，仅用于测试。
            </label>
            <button disabled={busy} className="lx-btn primary">
              {Number(amount) > cap / 100 ? '提交另一位管理员审批' : '确认提交测试退款'}
            </button>
          </form>
        </Modal>
      )}
    </>
  );
}

function Reviews() {
  const { user, post, run, busy } = useDesk();
  const [id, set] = useState(''),
    [all, view] = useState(false);
  const pages = usePages(all ? 'reviews' : 'reviews?queue=pending');
  const { data, issue, again } = useData<Paginated & { rows: RecordItem[] }>(pages.path);
  if (!data) return <Loading issue={issue} again={again} />;
  const list = data.rows.filter((r) => all || r.status === 'pending');
  const row = data.rows.find((r) => r.id === id);
  return (
    <>
      <Heading title="审批中心" help="申请人与审批人必须为不同成员。批准后系统会复核权限、余额或业务版本。">
        <div className="lx-tabs">
          <button
            aria-pressed={!all}
            onClick={() => {
              pages.reset();
              view(false);
            }}
          >
            待审批
          </button>
          <button
            aria-pressed={all}
            onClick={() => {
              pages.reset();
              view(true);
            }}
          >
            全部记录
          </button>
        </div>
      </Heading>
      <section className="lx-panel flush">
        <div className="lx-table">
          <table>
            <thead>
              <tr>
                <th>申请</th>
                <th>发起人</th>
                <th>申请内容</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id}>
                  <td>
                    {r.subject}
                    <small>
                      {short(r.id)} · {stamp(r.created_at)}
                    </small>
                  </td>
                  <td>
                    {r.name}
                    {r.author === user.actor ? '（我）' : ''}
                  </td>
                  <td className="wrap">{explain(r)}</td>
                  <td>
                    <Badge value={r.status} />
                  </td>
                  <td>
                    <button className="lx-link" onClick={() => set(r.id)}>
                      {r.author !== user.actor && r.status === 'pending' ? '处理申请' : '查看申请'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!list.length && <Empty icon={ClipboardCheck} title={all ? '暂无审批记录' : '没有待审批的申请'} />}
        <Pages page={data.page} turn={pages.set} title="审批" />
      </section>
      {row && (
        <Modal title={row.subject} close={() => set('')}>
          <div className="lx-form">
            <div className="lx-between">
              <b>{row.name}</b>
              <Badge value={row.status} />
            </div>
            <p>{explain(row)}</p>
            {row.reason && <p>处理意见 · {row.reason}</p>}
            {row.author === user.actor && row.status === 'pending' && (
              <p className="lx-warn">需要另一位管理员处理你的申请。</p>
            )}
            {row.author !== user.actor && row.status === 'pending' && (
              <form
                className="lx-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const body = values(e.currentTarget);
                  void run(async () => {
                    await post('reviews/' + row.id, body);
                    set('');
                  }, '审批决定已提交。');
                }}
              >
                <Field title="审批决定">
                  <select name="decision" required defaultValue="">
                    <option value="" disabled>
                      请选择
                    </option>
                    <option value="approve">批准</option>
                    <option value="reject">拒绝或退回</option>
                  </select>
                </Field>
                <Field title="处理意见">
                  <textarea name="reason" required maxLength={250} />
                </Field>
                <button className="lx-btn primary" disabled={busy}>
                  确认审批决定
                </button>
              </form>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
const planActions = {
  discount: '申请折扣',
  pause: '暂停续订',
  resume: '恢复续订',
  downgrade: '改为基础版',
  cancel: '取消订阅',
};
type PlanAction = keyof typeof planActions;
function Subscription() {
  const { user, run, post, busy } = useDesk();
  const { data, issue, again } = useData<Plan>('subscription');
  const [motive, reasonFor] = useState('');
  const reminder = data?.reminder;
  useEffect(() => {
    if (!reminder || reminder.ready) return;
    const timer = window.setInterval(again, 60000);
    return () => window.clearInterval(timer);
  }, [reminder?.id, reminder?.ready]);
  const [action, change] = useState<PlanAction>();
  const [offer, set] = useState(20);
  const [nonce, renew] = useState(crypto.randomUUID());
  const [revision, version] = useState(0);
  if (!data) return <Loading issue={issue} again={again} />;
  const s = data.subscription;
  const actions: PlanAction[] =
    s?.status === 'paused' ? ['resume', 'cancel'] : ['discount', 'downgrade', 'pause', 'cancel'];
  return (
    <>
      <Heading
        title="个人订阅"
        help="测试订阅仅属于当前登录成员。所有金额用于本地计费演练，不产生实际扣款。"
      />
      <div className="lx-spread">
        <section className="lx-panel lx-stack">
          <div className="lx-between">
            <h2>
              {user.name} · {s?.price === 4900 ? '基础版' : '进阶版'}
            </h2>
            {s && <Badge value={s.status} />}
          </div>
          {!s ? (
            <>
              <div className="lx-number">¥99 / 月</div>
              <p>启用后可以演练暂停、降级、折扣审批和取消。</p>
              <button
                className="lx-btn primary"
                disabled={busy}
                onClick={() => run(() => post('subscription/enroll', { confirm: true }), '已启用试用订阅。')}
              >
                启用个人试用订阅
              </button>
            </>
          ) : (
            <>
              <div className="lx-number">{money(s.monthly)} / 月</div>
              <p>
                常规月费 {money(s.price)} · 已减 {s.discount}% · 版本 v{s.revision}
              </p>
              {s.status !== 'canceled' ? (
                <>
                  {reminder && (
                    <div role="status" className="lx-info">
                      {reminder.ready
                        ? '暂停已满七天。可继续暂停，也可自行恢复续订。'
                        : '将在 ' + stamp(reminder.due) + ' 后于此处提醒。'}{' '}
                      不会自动续订或发送外部消息。
                      <button
                        className="lx-link"
                        disabled={busy}
                        onClick={() =>
                          run(() => post('subscription/reminder', { id: reminder.id }), '站内提醒已关闭。')
                        }
                      >
                        关闭提醒
                      </button>
                    </div>
                  )}
                  <p className="lx-info">若暂时用不到服务，可以暂停或改用基础版。拒绝优惠后仍可直接取消。</p>
                  <div className="lx-row">
                    {actions
                      .filter(
                        (k) => !(k === 'discount' && s.discount) && !(k === 'downgrade' && s.price === 4900)
                      )
                      .map((k) => (
                        <button
                          key={k}
                          className={'lx-btn ' + (k === 'cancel' ? 'danger' : '')}
                          onClick={() => {
                            change(k);
                            reasonFor('');
                            version(s.revision);
                            renew(crypto.randomUUID());
                          }}
                        >
                          {planActions[k]}
                        </button>
                      ))}
                  </div>
                </>
              ) : (
                <p className="lx-info">订阅已取消，后续模拟月费为零。</p>
              )}
            </>
          )}
        </section>
        <section className="lx-panel">
          <h2>操作回执</h2>
          <History rows={data.recent} />
        </section>
      </div>
      {action && s && (
        <Modal title={planActions[action]} close={() => change(undefined)}>
          <form
            className="lx-form"
            onSubmit={(e) => {
              e.preventDefault();
              const { reason, reminder } = values(e.currentTarget);
              void run(async () => {
                await post<RecordItem>('subscription', {
                  action,
                  reason,
                  motive: motive || undefined,
                  reminder: action === 'pause' && reminder === 'on',
                  revision,
                  nonce,
                  discount: offer,
                  currency: 'CNY',
                  confirm: true,
                });
                change(undefined);
              }, '已提交订阅操作，请查看回执。');
            }}
          >
            {action !== 'resume' && (
              <Field title="主要原因（可选）">
                <select value={motive} onChange={(e) => reasonFor(e.target.value)}>
                  <option value="">不填写</option>
                  {Object.entries(reasons).map(([key, title]) => (
                    <option key={key} value={key}>
                      {title}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {action === 'cancel' &&
              s.status === 'active' &&
              motive === 'price' &&
              (!s.discount || s.price > 4900) && (
                <div className="lx-info">
                  希望减少月费时也可选择以下方案。切换后需要再次确认。
                  <div className="lx-row">
                    {!s.discount && (
                      <button
                        type="button"
                        className="lx-link"
                        onClick={() => {
                          set(20);
                          change('discount');
                        }}
                      >
                        查看减免 20% 方案
                      </button>
                    )}
                    {s.price > 4900 && (
                      <button type="button" className="lx-link" onClick={() => change('downgrade')}>
                        查看基础版
                      </button>
                    )}
                  </div>
                </div>
              )}
            {action === 'cancel' && s.status === 'active' && motive === 'frequency' && (
              <button type="button" className="lx-link" onClick={() => change('pause')}>
                查看暂停方案
              </button>
            )}
            {action === 'pause' && (
              <>
                <p>暂停后试用月费为零。只有您主动恢复才会继续续订。</p>
                <label className="lx-check">
                  <input type="checkbox" name="reminder" />
                  七天后在个人订阅页提醒我，可随时关闭
                </label>
              </>
            )}
            {action === 'discount' && (
              <>
                <Field title="减免比例（%）">
                  <input
                    type="number"
                    min={1}
                    max={90}
                    required
                    value={offer || ''}
                    onChange={(e) => set(Number(e.target.value))}
                  />
                </Field>
                <p>
                  折后月价 {money(Math.round(s.price * (1 - offer / 100)))}。超过 {data.limits.discount}%
                  需另一位管理员批准。
                </p>
              </>
            )}
            {action === 'cancel' && <p>确认后将停止试用订阅，待审折扣也会失效。</p>}
            {action === 'downgrade' && <p>基础版常规月费 ¥49，已生效的折扣保留。</p>}
            <Field title="补充说明（可选）">
              <textarea name="reason" maxLength={180} rows={2} />
            </Field>
            <button className="lx-btn primary" disabled={busy || revision !== s.revision}>
              确认{planActions[action]}
            </button>
          </form>
        </Modal>
      )}
    </>
  );
}
const kindNames = { leave: '申请年假', expense: '提交报销', it: '申请 IT 服务', room: '预约会议室' };
type Kind = keyof typeof kindNames;
function Employee() {
  const { run, post, user, busy } = useDesk();
  const { data, issue, again } = useData<Profile>('employee');
  const [kind, set] = useState<Kind>();
  const [draft, fill] = useState<RecordItem>();
  const [answer, reply] = useState('');
  const [nonce, renew] = useState(crypto.randomUUID());
  const [query, write] = useState('我还剩多少天年假？');
  if (!data) return <Loading issue={issue} again={again} />;
  function start(k: Kind, row?: RecordItem) {
    set(k);
    fill(row);
    renew(crypto.randomUUID());
  }
  return (
    <>
      <Heading
        title="员工自助"
        help="按登录身份读取本空间的年假、会议室和申请记录。报销审批不触发银行付款。"
      />
      <div className="lx-stack">
        <div className="lx-grid2">
          <section className="lx-panel lx-stack">
            <div className="lx-between">
              <h2>{user.name}的服务</h2>
              <CalendarDays size={20} />
            </div>
            <div className="lx-number">{data.days} 天</div>
            <p>年假可用余额，审批通过后扣减。</p>
            <div className="lx-grid2">
              {(Object.keys(kindNames) as Kind[]).map((k) => (
                <button key={k} className="lx-btn" onClick={() => start(k)}>
                  {kindNames[k]}
                  <ArrowRight />
                </button>
              ))}
            </div>
          </section>
          <section className="lx-panel lx-stack">
            <h2>制度与资源问答</h2>
            <form
              className="lx-form"
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () =>
                  reply((await post<{ answer: string }>('employee/ask', { question: query })).answer)
                );
              }}
            >
              <Field title="向员工助手提问">
                <textarea
                  value={query}
                  maxLength={500}
                  required
                  onChange={(e) => write(e.target.value)}
                  rows={2}
                />
              </Field>
              <button className="lx-btn primary" disabled={busy}>
                <CornerDownLeft />
                查询
              </button>
            </form>
            {answer && (
              <div className="lx-info" style={{ whiteSpace: 'pre-line' }}>
                {answer}
              </div>
            )}
          </section>
        </div>
        <section className="lx-panel">
          <h2>我的申请</h2>
          <History rows={data.recent} open={(row) => start(row.kind as Kind, row)} />
        </section>
      </div>
      {kind && (
        <Modal title={kindNames[kind]} close={() => set(undefined)}>
          <form
            className="lx-form"
            onSubmit={(e) => {
              e.preventDefault();
              const body = values(e.currentTarget);
              void run(async () => {
                await post('employee/apply', {
                  ...body,
                  kind,
                  nonce,
                  days: body.days ? Number(body.days) : undefined,
                  amount: body.amount ? cents(body.amount) : undefined,
                  currency: 'CNY',
                  ...(draft ? { draft: draft.id } : {}),
                });
                set(undefined);
              }, '申请已登记，可在我的申请中查看编号。');
            }}
          >
            {kind === 'leave' && (
              <div className="lx-grid2">
                <Field title="开始日期">
                  <input type="date" name="start" defaultValue={draft?.data.start} required />
                </Field>
                <Field title="连续天数">
                  <input
                    type="number"
                    min={1}
                    max={data.days}
                    name="days"
                    defaultValue={draft?.data.days || 1}
                    required
                  />
                </Field>
              </div>
            )}
            {kind === 'expense' && (
              <>
                <Field title="报销金额（元）">
                  <input
                    type="number"
                    name="amount"
                    min={0.01}
                    step="0.01"
                    defaultValue={draft?.data.amount ? draft.data.amount / 100 : undefined}
                    required
                  />
                </Field>
                <Field title="凭据编号" help="仅登记凭据编号，不上传个人票据。">
                  <input name="reference" maxLength={80} defaultValue={draft?.data.reference} required />
                </Field>
              </>
            )}
            {kind === 'room' && (
              <Field title="空闲时段（北京时间）">
                <select name="slot" required>
                  {data.rooms.map((slot) => (
                    <option key={slot}>{slot}</option>
                  ))}
                </select>
              </Field>
            )}
            <Field title="申请说明">
              <textarea name="note" rows={3} required maxLength={500} defaultValue={draft?.data.note} />
            </Field>
            <button className="lx-btn primary" disabled={busy || (kind === 'room' && !data.rooms.length)}>
              提交申请
            </button>
          </form>
        </Modal>
      )}
    </>
  );
}
export default function Finance({ page }: { page: 'billing' | 'reviews' | 'subscription' | 'employee' }) {
  if (page === 'billing') return <Billing />;
  if (page === 'reviews') return <Reviews />;
  if (page === 'subscription') return <Subscription />;
  return <Employee />;
}
