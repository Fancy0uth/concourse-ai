import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Download, Search } from 'lucide-react';
import {
  api,
  checked,
  channels,
  agents,
  err,
  headers,
  Heading,
  Field,
  label,
  Loading,
  Modal,
  stamp,
  useData,
  useDesk,
} from './core';
import { Transcript } from './Inbox';
import type { Thread } from './Visitor';
import './history.css';

const results = {
  live: '接待中',
  self: '自主解决',
  assisted: '人工解决',
  unresolved: '未解决',
  unconfirmed: '未确认',
};
const flags = {
  handed: '转过人工',
  low: '评分 1–2 星',
  unreviewed: '未质检',
  cited: '使用了知识库',
  gap: '有待补录问题',
};
const day = 86400000;
const date = (ms: number) => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
const defaults = () => ({
  from: date(Date.now() - 29 * day),
  to: date(Date.now()),
  channel: 'all',
  agent: 'all',
  result: 'all',
  flag: 'all',
  words: '',
  page: 1,
});
type Scope = ReturnType<typeof defaults>;
type Stats = {
  day: string;
  sessions: number;
  handed: number;
  self: number;
  assisted: number;
  unresolved: number;
  unconfirmed: number;
  rated: number;
  rating: number | null;
};
type Row = {
  id: string;
  day: string;
  first: string;
  created_at: string;
  channel: keyof typeof channels;
  agent: keyof typeof agents;
  version: number;
  result: keyof typeof results;
  handed: boolean;
  rating?: number;
  reviewed: boolean;
};
type Summary = {
  total: number;
  page: number;
  pageSize: number;
  details: boolean;
  days: Stats[];
  topics: { question: string; times: number; sessions: number; gap: boolean }[];
  rows: Row[];
};

function RecordModal({ row, close }: { row: Row; close: () => void }) {
  const { data, issue, again } = useData<Thread>('threads/' + row.id, false);
  return (
    <Modal title={channels[row.channel] + ' · ' + stamp(row.created_at)} close={close} wide>
      <p>
        {agents[row.agent]} · v{row.version} · {results[row.result]} ·{' '}
        {row.rating ? row.rating + ' 星' : '未评分'}
      </p>
      {data ? (
        <div className="lx-history-log">
          <Transcript row={data} />
        </div>
      ) : (
        <Loading issue={issue} again={again} />
      )}
    </Modal>
  );
}

function Trend({ data, scope }: { data: Summary; scope: Scope }) {
  const values = useMemo(() => {
    const byDate = new Map(data.days.map((x) => [x.day, x]));
    const list: Stats[] = [];
    for (let d = Date.parse(scope.from); d <= Date.parse(scope.to); d += day) {
      const key = date(d);
      list.push(
        byDate.get(key) || {
          day: key,
          sessions: 0,
          handed: 0,
          self: 0,
          assisted: 0,
          unconfirmed: 0,
          unresolved: 0,
          rated: 0,
          rating: null,
        }
      );
    }
    return list;
  }, [data.days, scope]);
  const plot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = plot.current;
    if (!el) return;
    const resize = new ResizeObserver(() => {
      el.scrollLeft = el.scrollWidth;
    });
    resize.observe(el);
    return () => resize.disconnect();
  }, [values]);
  const max = Math.max(1, ...values.map((d) => d.sessions));
  const [current, choose] = useState<Stats>();
  const chosen = current || data.days.at(-1) || values.at(-1);
  const count = (field: keyof Omit<Stats, 'day' | 'rating'>) => values.reduce((n, x) => n + x[field], 0);
  return (
    <section className="lx-panel lx-stack">
      <div className="lx-history-counters">
        {[
          ['访客会话', data.total],
          ['转过人工', count('handed')],
          ['自主解决', count('self')],
          ['人工解决', count('assisted')],
          ['结果未确认', count('unconfirmed')],
        ].map(([label, n]) => (
          <div key={label}>
            <small>{label}</small>
            <b>{n}</b>
          </div>
        ))}
      </div>
      <div className="lx-between">
        <h2>每日来访</h2>
        <small>青绿色表示自主解决，浅色表示其他会话</small>
      </div>
      <div ref={plot} className="lx-history-plot" role="group" aria-label="逐日会话趋势">
        {values.map((x, i) => {
          const caption = x.day + ' · ' + x.sessions + ' 次会话 · ' + x.self + ' 次自主解决';
          return (
            <button
              key={x.day}
              title={caption}
              aria-label={caption}
              aria-pressed={chosen?.day === x.day}
              onPointerMove={() => choose(x)}
              onFocus={() => choose(x)}
              onClick={() => choose(x)}
            >
              <span style={{ height: (x.sessions ? (100 * x.sessions) / max : 0) + '%' }}>
                <i style={{ height: (100 * x.self) / (x.sessions || 1) + '%' }} />
              </span>
              {(i === 0 ||
                i === values.length - 1 ||
                i % Math.max(3, Math.ceil(values.length / 6)) === 0) && <small>{x.day.slice(5)}</small>}
            </button>
          );
        })}
      </div>
      {chosen && (
        <p aria-live="polite">
          <b>{chosen.day}</b>　{chosen.sessions} 次会话 · 转人工 {chosen.handed} · 自主解决 {chosen.self} ·
          人工解决 {chosen.assisted} · 未解决 {chosen.unresolved} · 未确认 {chosen.unconfirmed} ·{' '}
          {chosen.rated ? chosen.rating + ' 星（' + chosen.rated + ' 条评价）' : '暂无评价'}
        </p>
      )}
    </section>
  );
}

export default function History({ back }: { back: () => void }) {
  const { user, run, busy } = useDesk();
  const details = user.permissions.includes('inbox');
  const [draft, edit] = useState(defaults);
  const [scope, apply] = useState(draft);
  const [issue, warn] = useState('');
  const [info, set] = useState<Summary>();
  const [opened, open] = useState<Row>();
  const [exporting, ask] = useState(false);
  const patch = (next: Partial<Scope>) => edit((prev) => ({ ...prev, ...next, page: 1 }));
  useEffect(() => {
    const controller = new AbortController();
    warn('');
    set(undefined);
    void api<Summary>(user, 'history', scope, controller.signal)
      .then((r) => {
        if (!controller.signal.aborted) set(r);
      })
      .catch((e) => {
        if (!controller.signal.aborted) warn(err(e));
      });
    return () => controller.abort();
  }, [scope, user.actor, user.org]);
  async function download() {
    const r = await checked(
      await fetch('/api/workspace/history/export', {
        method: 'POST',
        headers: headers(user, scope),
        body: JSON.stringify(scope),
        redirect: 'error',
        cache: 'no-store',
      })
    );
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await r.blob());
    link.download = 'conversations-' + scope.from + '-' + scope.to + '.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1500);
    ask(false);
  }
  const select = (
    key: 'channel' | 'agent' | 'flag' | 'result',
    name: string,
    items: Record<string, string>
  ) => (
    <Field title={name}>
      <select value={draft[key]} onChange={(e) => patch({ [key]: e.target.value })}>
        <option value="all">全部</option>
        {Object.entries(items)
          .filter(([key]) => !['qr', 'kiosk', 'employee', 'hr'].includes(key))
          .map(([k, v]) => (
            <option value={k} key={k}>
              {v}
            </option>
          ))}
      </select>
    </Field>
  );
  return (
    <>
      <Heading
        title={details ? '会话历史与趋势' : '会话趋势'}
        help="按会话发起日期统计，使用北京时间。包含网页、挂件、App、消息与电话。员工服务和私人现场会话不写入此表。"
      >
        <button className="lx-btn" onClick={back}>
          <ArrowLeft />
          返回总览
        </button>
      </Heading>
      <div className="lx-stack">
        <form
          className="lx-panel lx-history-filters"
          onSubmit={(e) => {
            e.preventDefault();
            apply({ ...draft, page: 1 });
          }}
        >
          <Field title="起始日期">
            <input
              type="date"
              required
              value={draft.from}
              onChange={(e) => patch({ from: e.target.value })}
            />
          </Field>
          <Field title="结束日期">
            <input
              type="date"
              required
              min={draft.from}
              value={draft.to}
              onChange={(e) => patch({ to: e.target.value })}
            />
          </Field>
          {select('channel', '渠道', channels)}
          {select('agent', '末次服务角色', agents)}
          {select('result', '会话结果', results)}
          {select('flag', '会话特征', flags)}
          {details && (
            <label className="lx-history-search">
              <input
                placeholder="搜索脱敏消息文本"
                maxLength={120}
                aria-label="搜索脱敏消息文本"
                value={draft.words}
                onChange={(e) => patch({ words: e.target.value })}
              />
            </label>
          )}
          <button className="lx-btn primary" type="submit">
            <Search />
            查询
          </button>
          <button
            className="lx-btn"
            type="button"
            onClick={() => {
              const initial = defaults();
              edit(initial);
              apply(initial);
            }}
          >
            重置
          </button>
        </form>
        {!info ? (
          <Loading issue={issue} again={() => apply({ ...scope })} />
        ) : (
          <>
            <Trend data={info} scope={scope} />
            {details && !!info.topics.length && (
              <section className="lx-panel lx-stack">
                <div className="lx-between">
                  <h2>常见提问</h2>
                  <small>按相同文本归组，选择问题可筛选会话</small>
                </div>
                <div className="lx-history-questions">
                  {info.topics.map((topic, i) => (
                    <button
                      key={i}
                      onClick={() => {
                        const next = { ...scope, page: 1, words: topic.question.slice(0, 120) };
                        edit(next);
                        apply(next);
                      }}
                    >
                      <span>
                        {topic.gap && <em>待补录</em>}
                        {topic.question}
                      </span>
                      <b>{topic.times} 次</b>
                    </button>
                  ))}
                </div>
              </section>
            )}
            {details && (
              <section className="lx-panel lx-stack">
                <div className="lx-between">
                  <h2>已筛选 {info.total} 次会话</h2>
                  <button className="lx-btn" disabled={!info.total} onClick={() => ask(true)}>
                    <Download />
                    导出脱敏记录
                  </button>
                </div>
                {!info.rows.length && <p>此范围暂无记录，可调整日期和会话特征。</p>}
                {info.rows.map((r) => (
                  <button key={r.id} className="lx-history-row" onClick={() => open(r)}>
                    <span>
                      <b>{channels[r.channel]}</b>
                      <small>{stamp(r.created_at)}</small>
                    </span>
                    <span>
                      <b>{r.first || '尚未提问'}</b>
                      <small>
                        {label(r.agent)} · v{r.version}
                        {r.handed ? ' · 转过人工' : ''}
                      </small>
                    </span>
                    <span>
                      <b>{results[r.result]}</b>
                      <small>
                        {r.reviewed ? '已质检' : '未质检'} · {r.rating ? r.rating + ' 星' : '未评分'}
                      </small>
                    </span>
                    <ChevronRight size={16} />
                  </button>
                ))}
                {info.total > info.pageSize && (
                  <div className="lx-row">
                    <button
                      className="lx-btn"
                      disabled={info.page === 1}
                      onClick={() => apply({ ...scope, page: info.page - 1 })}
                    >
                      <ChevronLeft />
                      上一页
                    </button>
                    {info.page} / {Math.ceil(info.total / info.pageSize)}
                    <button
                      className="lx-btn"
                      disabled={info.page * info.pageSize >= info.total}
                      onClick={() => apply({ ...scope, page: info.page + 1 })}
                    >
                      下一页
                      <ChevronRight />
                    </button>
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </div>
      {opened && <RecordModal row={opened} close={() => open(undefined)} />}
      {exporting && (
        <Modal title="导出筛选结果" close={() => ask(false)}>
          <div className="lx-stack">
            <p>
              导出 {scope.from} 至 {scope.to} 当前查询匹配会话的全部消息，最多 5000
              条。文件不含附件和会话凭证。导出操作将写入审计日志。
            </p>
            <p className="lx-info">自动脱敏可能有遗漏。请按团队要求保管 CSV 文件，分享前再次核对。</p>
            <button
              className="lx-btn primary"
              disabled={busy}
              onClick={() => run(download, '已生成 CSV 文件。')}
            >
              确认下载 CSV
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
