import { ExpertMedia } from '../components/ExpertMedia';
import { headers } from './core';
import { renderRichText } from '../lib/format';
import { useComposer, type Composer } from './composer';
import { useEffect, useRef, useState } from 'react';
import { Pages, usePages, type Paginated } from './Pages';
import {
  ArrowUp,
  ClipboardCheck,
  CornerUpLeft,
  Headset,
  Inbox as Tray,
  MessageSquarePlus,
  MessagesSquare,
  Send,
  Sparkles,
  TicketCheck,
} from 'lucide-react';
import {
  Badge,
  caseLabel,
  Empty,
  Field,
  Heading,
  label,
  Loading,
  Modal,
  short,
  stamp,
  ticketState,
  useData,
  useDesk,
  values,
} from './core';
import type { Thread } from './Visitor';
import './inbox.css';

type Summary = Omit<Thread, 'messages' | 'cases'> & { last: string; operator?: string; active: boolean };
export function Transcript({ row }: { row: Thread }) {
  const { user } = useDesk();
  const view = useRef<HTMLDivElement>(null);
  const last = row.messages.at(-1)?.id;
  useEffect(() => {
    if (view.current) view.current.scrollTop = view.current.scrollHeight;
  }, [last]);
  return (
    <div className="lx-thread-log" role="log" aria-label="访客与坐席对话" ref={view}>
      {row.messages.map((m) => (
        <div key={m.id} className={'lx-note ' + m.sender}>
          <small>
            {label(m.sender)} · {stamp(m.created_at)}
          </small>
          <div>{renderRichText(m.body)}</div>
          {m.reference?.media && user.permissions.includes('inbox') && (
            <ExpertMedia
              hit={m.reference}
              headers={headers(user)}
              path={'/api/workspace/threads/' + row.id + '/attachment/' + m.reference.id}
            />
          )}
          {m.reference && (
            <small>
              {m.reference.title} · 片段 {m.reference.section}
            </small>
          )}
          {m.cards
            .filter((c) => c.type === 'product')
            .map(
              (c) =>
                c.type === 'product' && (
                  <small key={c.sku}>
                    {c.sku} · {c.name}
                  </small>
                )
            )}
        </div>
      ))}
    </div>
  );
}
function Conversation({
  id,
  pin,
  back,
  editor,
}: {
  editor: Composer;
  id: string;
  pin: () => void;
  back: () => void;
}) {
  const { user, busy, run, post, go } = useDesk();
  const { text: draft, write, complete } = editor;
  const [quality, review] = useState(false);
  const {
    data: row,
    issue,
    again,
  } = useData<Thread & { operator?: string; active: boolean }>('threads/' + id);
  if (!row) return <Loading issue={issue} again={again} />;
  const path = 'threads/' + row.id + '/';
  const mine = row.status === 'human' && row.assignee === user.actor;
  const active = row.active && row.status !== 'closed';
  const editable = active && mine;
  return (
    <section className="lx-thread" onFocusCapture={pin}>
      <div className="lx-pad lx-border lx-between">
        <div>
          <button className="lx-link lx-back" onClick={back}>
            返回列表
          </button>
          <h2>
            {label(row.channel)} · {short(row.id)}
          </h2>
          <div className="lx-row">
            <small>
              {label(row.agent)}
              {row.sku && ' · ' + row.sku}
              {row.lead && ' · ' + row.lead}
            </small>
            <Badge value={active ? row.status : 'closed'} />
            {row.operator && <small>坐席 {row.operator}</small>}
          </div>
        </div>
        {active && row.status !== 'human' && (
          <button
            className="lx-btn primary"
            disabled={busy}
            onClick={() => run(() => post(path + 'claim'), '人工接管成功，自动回复已停止。')}
          >
            <Headset />
            接管会话
          </button>
        )}
        {editable && (
          <div className="lx-row">
            <button
              className="lx-link"
              disabled={busy}
              onClick={() => run(() => post(path + 'release'), '已交回助手。')}
            >
              <CornerUpLeft />
              交回助手
            </button>
            <button
              className="lx-btn"
              disabled={busy}
              onClick={() => run(() => post(path + 'close'), '服务已结束。')}
            >
              结束
            </button>
          </div>
        )}
        {!active && user.permissions.includes('report') && (
          <button className="lx-btn" onClick={() => review(true)}>
            <ClipboardCheck />
            {row.reviewed ? '复核质检' : '会话质检'}
          </button>
        )}
      </div>
      {!!row.steps?.length && (
        <details className="lx-context">
          <summary>已尝试的排障步骤 · {row.steps.length}</summary>
          {row.steps.map((s, i) => (
            <p key={i}>{s}</p>
          ))}
        </details>
      )}
      <Transcript row={row} />
      {row.cases.map((c) => (
        <div key={c.id} className="lx-case-item">
          <button className="lx-link" onClick={() => go('tickets')}>
            {label(c.kind)} {short(c.id)}
          </button>{' '}
          · {caseLabel(c.kind, c.status)}
          {c.external && ' · 外部回执 #' + c.external}
          {c.notification && ' · 测试短信已接收回执'}
          {c.externalState && ' · 外部' + ticketState(c.externalState)}
        </div>
      ))}
      <div className="lx-thread-footer">
        {editable ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!draft.trim()) return;
              void run(async () => {
                await post(path + 'reply', { text: draft, nonce: crypto.randomUUID() });
                complete();
              });
            }}
          >
            <div className="lx-between">
              <button
                type="button"
                className="lx-link"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const r = await post<{ text: string }>(path + 'suggest');
                    complete(r.text);
                  })
                }
              >
                <Sparkles />
                根据知识库起草
              </button>
              <small>请复核后发送</small>
            </div>
            <div className="lx-row">
              <textarea
                aria-label="人工回复"
                maxLength={1000}
                rows={2}
                value={draft}
                onChange={(e) => write(e.target.value)}
                placeholder="以人工坐席身份回复…"
              />
              <button className="lx-btn primary" disabled={busy || !draft.trim()}>
                <ArrowUp />
                发送回复
              </button>
            </div>
          </form>
        ) : (
          <small>
            {active
              ? row.status === 'human'
                ? '该会话已由其他坐席接管。'
                : '接管会话后可以起草并回复访客。'
              : row.reviewed
                ? '质检 ' + row.reviewed.score + ' 分 · ' + row.reviewed.note
                : '会话已结束'}
            {row.rating && ' · 访客评分 ' + row.rating + ' 星'}
          </small>
        )}
      </div>
      {quality && (
        <Modal title="会话质检" close={() => review(false)}>
          <form
            className="lx-form"
            onSubmit={(e) => {
              e.preventDefault();
              const input = values(e.currentTarget);
              void run(async () => {
                await post(path + 'review', { score: Number(input.score), note: input.note });
                review(false);
              }, '质检记录已保存。');
            }}
          >
            <Field title="服务质量">
              <select name="score" defaultValue={row.reviewed?.score || 5}>
                {[5, 4, 3, 2, 1].map((n) => (
                  <option value={n} key={n}>
                    {n} 分
                  </option>
                ))}
              </select>
            </Field>
            <Field title="复盘意见">
              <textarea name="note" maxLength={400} required rows={4} defaultValue={row.reviewed?.note} />
            </Field>
            <button className="lx-btn primary" disabled={busy}>
              保存质检
            </button>
          </form>
        </Modal>
      )}
    </section>
  );
}

function Conversations() {
  const { user, busy, run, post, sandbox } = useDesk();
  const [active, pick] = useState<string>();
  const [filter, change] = useState('all'),
    [simulate, show] = useState(false);
  const pages = usePages(filter === 'all' ? 'threads' : 'threads?queue=' + filter);
  const { data, issue, again } = useData<Paginated & { rows: Summary[]; total: number; waiting: number }>(
    pages.path
  );
  const rows = data?.rows || [];
  // A claim can move a thread out of the waiting filter. Pin an active
  // conversation until the agent chooses a different one, even after SSE.
  const current = active || rows[0]?.id;
  const editor = useComposer(user.org + ':' + user.actor + ':' + current);
  return (
    <>
      <Heading title="实时会话" help="接管后只由指定坐席回复。交回助手后，下一条访客消息将重新触发自动接待。">
        {user.permissions.includes('integrate') && sandbox && (
          <button className="lx-btn" onClick={() => show(true)}>
            <MessageSquarePlus />
            消息演练
          </button>
        )}
      </Heading>
      {!data ? (
        <Loading issue={issue} again={again} />
      ) : (
        <div className={'lx-inbox lx-panel flush' + (active && current ? ' has-detail' : '')}>
          <aside>
            <div className="lx-list-filter">
              <select
                aria-label="筛选会话"
                value={filter}
                onChange={(e) => {
                  pages.reset();
                  change(e.target.value);
                  pick(undefined);
                }}
              >
                <option value="all">全部会话 · {data.total}</option>
                <option value="waiting">等待坐席 · {data.waiting}</option>
                <option value="mine">我接管的会话</option>
                <option value="bot">智能接待</option>
                <option value="closed">已结束</option>
              </select>
            </div>
            <div className="lx-session-list">
              {rows.map((r) => (
                <button key={r.id} aria-pressed={r.id === current} onClick={() => pick(r.id)}>
                  <div className="lx-between">
                    <strong>
                      {label(r.channel)} · {short(r.id)}
                    </strong>
                    <small>{stamp(r.updated_at)}</small>
                  </div>
                  <span>{r.last || '新会话'}</span>
                  <div className="lx-row">
                    <Badge value={r.active ? r.status : 'closed'} />
                    <small>{r.operator || label(r.agent)}</small>
                  </div>
                </button>
              ))}
              {!rows.length && <Empty icon={Tray} title="暂无会话" />}
            </div>
            <Pages
              page={data.page}
              title="会话"
              turn={(n) => {
                pages.set(n);
                pick(undefined);
              }}
            />
          </aside>
          {current ? (
            <Conversation
              editor={editor}
              id={current}
              pin={() => pick(current)}
              key={current}
              back={() => pick(undefined)}
            />
          ) : (
            <Empty icon={MessagesSquare} title="等待访客接入">
              <p>访客打开已发布的服务后，会话会显示在这里。</p>
            </Empty>
          )}
        </div>
      )}
      {simulate && (
        <Modal title="模拟外部消息" close={() => show(false)}>
          <form
            className="lx-form"
            onSubmit={(e) => {
              e.preventDefault();
              const { text } = values(e.currentTarget);
              void run(async () => {
                const r = await post<{ thread: string }>('simulate', { text, nonce: crypto.randomUUID() });
                show(false);
                pages.reset();
                change('all');
                pick(r.thread);
              }, '已收到外站签名回调。');
            }}
          >
            <p>本机独立消息沙盒会通过已发布的回调地址发送消息。随后可在连接器中查看回复回执。</p>
            <Field title="访客消息">
              <textarea name="text" required rows={4} maxLength={1000} defaultValue="行李寄存处几点关门？" />
            </Field>
            <button className="lx-btn primary" disabled={busy}>
              <Send />
              从沙盒发送
            </button>
          </form>
        </Modal>
      )}
    </>
  );
}
type Ticket = {
  kind: string;
  unsent: boolean;
  id: string;
  thread: string;
  status: string;
  subject: string;
  reason: string;
  created_at: string;
  data: { channel?: string; sku?: string; slot?: string; body?: string; steps?: string[]; lead?: string };
  result?: {
    receipt?: { id: string; mode: string; externalState?: string; provider?: string; reconciledAt?: string };
    issue?: string;
    notification?: string;
  };
};
function Tickets() {
  const { busy, run, post } = useDesk();
  const pages = usePages('tickets');
  const { data, issue, again } = useData<
    Paginated & { tickets: Ticket[]; targets: { kind: string; mode: string; revision: number }[] }
  >(pages.path);
  const [id, select] = useState('');
  const [query, search] = useState('');
  if (!data) return <Loading issue={issue} again={again} />;
  const item = data.tickets.find((r) => r.id === id);
  const rows = data.tickets.filter((t) =>
    [t.id, t.subject, t.data.sku, t.data.channel, t.result?.receipt?.id]
      .join(' ')
      .toLowerCase()
      .includes(query.toLowerCase())
  );
  return (
    <>
      <Heading title="工单与预约" help="核对访客提交的型号、排障步骤、电话预约和外部系统回执。" />
      <section className="lx-panel flush">
        <div className="lx-pad lx-between">
          <h2>服务记录 · {rows.length}</h2>
          <div>
            <input
              aria-label="查找工单"
              placeholder="筛选本页编号、商品或主题"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </div>
        </div>
        <div className="lx-table">
          <table>
            <thead>
              <tr>
                <th>主题</th>
                <th>来源</th>
                <th>状态</th>
                <th>外部编号</th>
                <th>时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    {r.subject}
                    <small>{short(r.id)}</small>
                  </td>
                  <td>{label(r.data.channel || 'phone')}</td>
                  <td>
                    <Badge value={r.status}>{caseLabel(r.kind, r.status)}</Badge>
                  </td>
                  <td>{r.result?.receipt?.id || '—'}</td>
                  <td>{stamp(r.created_at)}</td>
                  <td>
                    <button className="lx-link" onClick={() => select(r.id)}>
                      查看详情
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!rows.length && <Empty title="暂无服务记录" icon={TicketCheck} />}
        <Pages page={data.page} turn={pages.set} title="工单" />
      </section>
      {item && (
        <Modal title={item.subject} close={() => select('')}>
          <div className="lx-stack">
            <div className="lx-code">{item.id}</div>
            <p style={{ whiteSpace: 'pre-wrap' }}>{item.data.body || item.data.slot}</p>
            {item.data.lead && <p>到店需求 · {item.data.lead}</p>}
            {!!item.data.steps?.length && (
              <div>
                <b>已尝试步骤</b>
                {item.data.steps.map((s, i) => (
                  <p key={i}>
                    {i + 1}. {s}
                  </p>
                ))}
              </div>
            )}
            {item.result?.receipt && (
              <p>
                外部回执 · {item.result.receipt.id}（{label(item.result.receipt.mode)}）
              </p>
            )}
            {item.result?.receipt?.provider && (
              <div className="lx-stack lx-info">
                <div className="lx-between">
                  <b>
                    {item.result.receipt.provider === 'gitea' ? 'Gitea' : 'Zendesk'} ·{' '}
                    {ticketState(item.result.receipt.externalState || '')}
                  </b>
                  <button
                    className="lx-btn"
                    disabled={busy}
                    onClick={() => run(() => post('tickets/' + item.id + '/refresh'), '外部状态已核对。')}
                  >
                    回读外部状态
                  </button>
                </div>
                <small>
                  {item.result.receipt.reconciledAt &&
                    '上次核对 ' + stamp(item.result.receipt.reconciledAt) + ' · '}
                  外部进度与内部结案分别记录。
                </small>
              </div>
            )}
            {item.result?.notification && <p>短信沙盒 · {item.result.notification}</p>}
            {item.result?.issue && <p className="lx-warn">{item.result.issue}</p>}
            {item.reason && <p>处理说明 · {item.reason}</p>}
            {item.unsent &&
              data.targets.map((target) => (
                <form
                  className="lx-form"
                  key={target.kind + target.revision}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(async () => {
                      await post('tickets/' + item.id + '/forward', { ...target, confirm: true });
                      select('');
                    }, '工单已提交，等待外部回执。');
                  }}
                >
                  <label className="lx-check">
                    <input type="checkbox" required />
                    已核对上方内容和排障记录，允许发往 {target.kind === 'gitea' ? 'Gitea' : 'Zendesk'} ·{' '}
                    {label(target.mode)}
                  </label>
                  <button className="lx-btn" disabled={busy}>
                    提交外部工单
                  </button>
                </form>
              ))}
            {item.data.channel && ['manual', 'done'].includes(item.status) && (
              <form
                className="lx-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const { reason } = values(e.currentTarget);
                  void run(async () => {
                    await post('tickets/' + item.id + '/resolve', { reason });
                    select('');
                  }, '内部工单已结案。');
                }}
              >
                <Field title="内部结案说明">
                  <textarea name="reason" required maxLength={200} />
                </Field>
                <button className="lx-btn primary" disabled={busy}>
                  内部结案
                </button>
              </form>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
export default function Inbox({ page }: { page: 'inbox' | 'tickets' }) {
  return page === 'inbox' ? <Conversations /> : <Tickets />;
}
