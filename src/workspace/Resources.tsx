import { useState } from 'react';
import { CalendarDays } from 'lucide-react';
import { Modal, Field, Loading, useData, useDesk, values } from './core';

type Plan = {
  revision: number;
  rooms: string[];
  appointments: string[];
  times: string[];
  days: number[];
  sample: boolean;
  limits: { actor: string; name: string; days: number }[];
};
const lines = (s: string) =>
  s
    .split(/[\n,，]+/)
    .map((v) => v.trim())
    .filter(Boolean);
function PlanEditor({ close }: { close: () => void }) {
  const { busy, run, post } = useDesk();
  const { data, issue, again } = useData<Plan>('resources', false);
  const [selected, choose] = useState('');
  const [tab, view] = useState<'schedule' | 'leave'>('schedule');
  if (!data) return <Loading issue={issue} again={again} />;
  const member = data.limits.find((m) => m.actor === selected) || data.limits[0];
  return (
    <>
      <div className="lx-tabs">
        <button aria-pressed={tab === 'schedule'} onClick={() => view('schedule')}>
          会议室与预约
        </button>
        <button aria-pressed={tab === 'leave'} onClick={() => view('leave')}>
          年假余额
        </button>
      </div>
      {tab === 'schedule' ? (
        <form
          className="lx-stack"
          onSubmit={(e) => {
            e.preventDefault();
            const input = new FormData(e.currentTarget);
            void run(async () => {
              await post('resources', {
                revision: data.revision,
                rooms: lines(String(input.get('rooms'))),
                appointments: lines(String(input.get('appointments'))),
                times: lines(String(input.get('times'))),
                days: input.getAll('day').map(Number),
                sample: input.has('sample'),
              });
              close();
            }, '排班已更新。已有预约继续保留。');
          }}
        >
          <small>按北京时间开放次日起的预约。每个资源每个时刻仅可登记一次。留空可关闭对应服务。</small>
          <div className="lx-grid2">
            <Field title="会议室 · 每行一个">
              <textarea
                name="rooms"
                rows={4}
                defaultValue={data.rooms.join('\n')}
                placeholder="如 2F 开放会议室"
              />
            </Field>
            <Field title="电话预约项目 · 每行一个">
              <textarea
                name="appointments"
                rows={4}
                defaultValue={data.appointments.join('\n')}
                placeholder="如 展厅咨询"
              />
            </Field>
          </div>
          <Field title="每天开始时刻 · 逗号分隔">
            <input name="times" defaultValue={data.times.join(', ')} placeholder="09:30, 14:00, 16:30" />
          </Field>
          <div className="lx-row">
            {[1, 2, 3, 4, 5, 6, 0].map((d) => (
              <label key={d} className="lx-check">
                <input type="checkbox" name="day" value={d} defaultChecked={data.days.includes(d)} />周
                {'日一二三四五六'[d]}
              </label>
            ))}
          </div>
          <label className="lx-check">
            <input name="sample" type="checkbox" defaultChecked={data.sample} />
            试用排班 · 未来三天，正式排班开放七天
          </label>
          <button className="lx-btn primary" disabled={busy}>
            保存排班
          </button>
        </form>
      ) : member ? (
        <form
          className="lx-stack"
          onSubmit={(e) => {
            e.preventDefault();
            const input = values(e.currentTarget);
            void run(async () => {
              await post('resources/leave', {
                actor: member.actor,
                previous: member.days,
                days: Number(input.days),
                reason: input.reason,
              });
              close();
            }, '年假余额已调整并记入审计。');
          }}
        >
          <Field title="成员">
            <select value={member.actor} onChange={(e) => choose(e.target.value)}>
              {data.limits.map((m) => (
                <option key={m.actor} value={m.actor}>
                  {m.name} · {m.actor.slice(0, 8)}
                </option>
              ))}
            </select>
          </Field>
          <Field title={'可用余额 · 当前 ' + member.days + ' 天'}>
            <input
              key={member.actor}
              name="days"
              type="number"
              min="0"
              max="366"
              required
              defaultValue={member.days}
            />
          </Field>
          <Field title="调整依据">
            <input name="reason" required maxLength={140} placeholder="如 新年度额度复核" />
          </Field>
          <button className="lx-btn primary" disabled={busy}>
            保存额度
          </button>
        </form>
      ) : (
        <p>暂无可用成员。</p>
      )}
    </>
  );
}
export function Resources() {
  const [open, show] = useState(false);
  return (
    <>
      <button type="button" className="lx-btn" onClick={() => show(true)}>
        <CalendarDays />
        排班与额度
      </button>
      {open && (
        <Modal title="排班与额度" close={() => show(false)}>
          <PlanEditor close={() => show(false)} />
        </Modal>
      )}
    </>
  );
}
