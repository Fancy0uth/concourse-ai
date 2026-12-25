import { useEffect, useState } from 'react';
import { CalendarClock, LockKeyhole, RefreshCw } from 'lucide-react';
import { channels, Field, Heading, Loading, Modal, stamp, label, useDesk, useData } from './core';
import { purposes } from './PrivateContact';

const states = {
  new: '待筛选',
  qualified: '已确认需求',
  scheduled: '已安排',
  converted: '已转化',
  lost: '未转化',
  withdrawn: '已撤回',
  expired: '已到期',
};
type Row = {
  id: string;
  channel: keyof typeof channels;
  created_at: string;
  expires_at: string;
  owner?: string;
  operator?: string;
  crm: boolean;
  status: keyof typeof states;
  purpose: keyof typeof purposes;
  contact_type: string;
  revision: number;
  usable: boolean;
  next_at?: string;
  submission?: string;
  archive?: string;
  receipt?: string;
  binding?: number;
};
type Data = {
  rows: Row[];
  more: boolean;
  totals: { total: number; active: number; due: number; converted: number };
  crm?: { mode: string; revision: number };
};
function localDate(s?: string) {
  if (!s) return '';
  const d = new Date(s);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function Edit({ row: r, crm, close }: { row: Row; crm: Data['crm']; close: () => void }) {
  const { user, post, run, busy } = useDesk();
  const [status, set] = useState<string>(r.status);
  const [next, schedule] = useState(localDate(r.next_at));
  const [contact, view] = useState('');
  const [mode, choose] = useState('');
  const manage = user.role === 'admin' || r.owner === user.actor;
  useEffect(() => {
    if (!contact) return;
    const hide = () => view('');
    const timer = setTimeout(hide, 20000);
    window.addEventListener('blur', hide);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('blur', hide);
    };
  }, [contact]);
  const path = 'leads/' + r.id + '/';
  const save = (op: string, body: Record<string, unknown> = {}) =>
    run(
      async () => {
        await post(path + op, { revision: r.revision, ...body });
        close();
      },
      op === 'sync' || op === 'archive' ? '已提交，回执可在此处和连接器查看。' : '跟进记录已更新。'
    );
  const confirm = () => {
    if (mode === 'reveal')
      return run(async () => {
        const result = await post<{ contact: string }>(path + 'reveal', {
          revision: r.revision,
          purpose: r.purpose,
          accept: true,
        });
        view(result.contact);
        choose('');
      });
    return save(mode, { binding: crm?.revision });
  };
  return (
    <Modal title={purposes[r.purpose] + ' · ' + channels[r.channel]} close={close}>
      <div className="lx-stack">
        <p>
          {stamp(r.created_at)} 登记 · {r.usable ? '有效期至 ' + stamp(r.expires_at) : states[r.status]} ·{' '}
          {r.operator || '尚未分配'}
        </p>
        <small>线索编号 {r.id}</small>
        <div className="lx-info">
          {!r.crm
            ? '访客只同意团队联系，未授权外部同步。'
            : r.archive
              ? '停用档案 · ' + label(r.archive)
              : r.submission
                ? 'CRM 建档 · ' + label(r.submission) + ' ' + (r.receipt || '')
                : '访客允许将编号和咨询类别同步到 CRM。'}
        </div>
        {mode ? (
          <div className="lx-stack">
            <p>
              {mode === 'reveal'
                ? '仅限用于本次' + purposes[r.purpose] + '。此次查看将留痕，20 秒后或离开窗口时隐藏。'
                : mode === 'erase'
                  ? '立即清除联系方式。此操作不可恢复。'
                  : mode === 'archive'
                    ? '在原授权客户系统中停用本条档案。'
                    : '同步到' +
                      (crm?.mode === 'production' ? '生产' : '沙盒') +
                      '客户系统，只发送线索编号与咨询类别。'}
            </p>
            <div className="lx-row">
              <button className="lx-btn" disabled={busy} onClick={() => choose('')}>
                返回
              </button>
              <button className="lx-btn primary" disabled={busy} onClick={confirm}>
                {mode === 'reveal' ? '确认查看' : '确认操作'}
              </button>
            </div>
          </div>
        ) : (
          <>
            {r.usable && (manage || !r.owner) && (
              <>
                <Field title="跟进状态">
                  <select
                    value={status}
                    onChange={(e) => {
                      set(e.target.value);
                      if (['converted', 'lost'].includes(e.target.value)) schedule('');
                    }}
                  >
                    {Object.entries(states)
                      .slice(0, 5)
                      .map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                  </select>
                </Field>
                {!['converted', 'lost'].includes(status) && (
                  <Field title="下次跟进" help="本机时间。只做待办记录，不会给访客发消息。">
                    <input type="datetime-local" value={next} onChange={(e) => schedule(e.target.value)} />
                  </Field>
                )}
                <button
                  className="lx-btn primary"
                  disabled={busy}
                  onClick={() => save('update', { status, next: next ? new Date(next).toISOString() : null })}
                >
                  {r.owner === user.actor ? '保存跟进' : '由我负责并保存'}
                </button>
              </>
            )}
            {r.usable && manage && (
              <div className="lx-row">
                {contact ? (
                  <button className="lx-btn" type="button" onClick={() => view('')}>
                    {contact} · 隐藏
                  </button>
                ) : (
                  <button className="lx-btn" onClick={() => choose('reveal')}>
                    <LockKeyhole />
                    查看{r.contact_type === 'email' ? '邮箱' : '电话'}
                  </button>
                )}
                <button className="lx-link danger" onClick={() => choose('erase')}>
                  清除联系方式
                </button>
              </div>
            )}
            {r.usable &&
              r.crm &&
              !r.submission &&
              (crm ? (
                <button className="lx-btn" disabled={r.status === 'new'} onClick={() => choose('sync')}>
                  同步至 CRM
                </button>
              ) : (
                <small>尚未绑定客户系统，可由管理员在连接器中设置。</small>
              ))}
            {!r.usable && r.submission === 'succeeded' && !r.archive && (
              <button
                className="lx-btn"
                disabled={crm?.revision !== r.binding}
                onClick={() => choose('archive')}
              >
                停用 CRM 档案
              </button>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
export default function Leads() {
  const [filter, select] = useState('active');
  const [page, move] = useState(1);
  const [id, open] = useState('');
  const { data, issue, again } = useData<Data>('leads?state=' + filter + '&page=' + page);
  useEffect(() => {
    const timer = setInterval(again, 60000);
    return () => clearInterval(timer);
  }, [filter, page]);
  if (!data) return <Loading issue={issue} again={again} />;
  const row = data.rows.find((r) => r.id === id);
  return (
    <>
      <Heading title="联系与跟进" help="仅收录明确同意联系的访客。授权到期或撤回后，联系方式不可再查看。">
        <button className="lx-btn" onClick={again}>
          <RefreshCw />
          刷新
        </button>
      </Heading>
      <div className="lx-stack">
        <div className="lx-panel lx-between">
          <div className="lx-row">
            <CalendarClock />
            <b>{data.totals.active} 条有效</b> · {data.totals.due} 条到期跟进 · {data.totals.converted}{' '}
            条已转化
          </div>
          <select
            aria-label="筛选线索"
            value={filter}
            onChange={(e) => {
              move(1);
              select(e.target.value);
            }}
            style={{ maxWidth: 185 }}
          >
            {Object.entries({ active: '有效授权', due: '需要跟进', ...states, all: '全部记录' }).map(
              ([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              )
            )}
          </select>
        </div>
        <section className="lx-panel lx-stack">
          {!data.rows.length && (
            <div className="lx-empty">
              <b>暂无符合条件的联系申请</b>
              <p>在智能体配置里启用访客留资，预览后发布到网页、App 或挂件。</p>
            </div>
          )}
          {data.rows.map((r) => (
            <button className="lx-lead-row" key={r.id} onClick={() => open(r.id)}>
              <span>
                <b>{purposes[r.purpose]}</b>
                <small>
                  {channels[r.channel]} · {stamp(r.created_at)}
                </small>
              </span>
              <span>
                {states[r.status]}
                <small>
                  {r.operator || '待分配'}
                  {r.next_at ? ' · ' + stamp(r.next_at) : ''}
                </small>
              </span>
              <span>
                {r.archive
                  ? '停用 · ' + label(r.archive)
                  : r.submission
                    ? label(r.submission)
                    : r.crm
                      ? '允许同步'
                      : '仅团队联系'}
                <small>{r.receipt || '尚无 CRM 回执'}</small>
              </span>
            </button>
          ))}
          {(page > 1 || data.more) && (
            <div className="lx-row">
              <button className="lx-btn" disabled={page === 1} onClick={() => move(page - 1)}>
                上一页
              </button>
              第 {page} 页
              <button className="lx-btn" disabled={!data.more} onClick={() => move(page + 1)}>
                下一页
              </button>
            </div>
          )}
        </section>
      </div>
      {row && <Edit key={row.id + ':' + row.revision} row={row} crm={data.crm} close={() => open('')} />}
    </>
  );
}
