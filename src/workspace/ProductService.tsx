import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck, TicketCheck } from 'lucide-react';
import { publication } from '../lib/entry';
import { checked, err, caseLabel, ticketState } from './core';

type Case = { id: string; kind: string; status: string; external?: string; externalState?: string };
export function ProductService({
  secret,
  tools,
  steps = [],
}: {
  secret: string;
  tools: string[];
  steps?: { id: string; text: string }[];
}) {
  const [action, set] = useState<'ticket' | 'warranty'>();
  const [items, list] = useState<Case[]>([]);
  const [busy, spin] = useState(false);
  const [issue, warn] = useState('');
  const read = useCallback(
    async (data?: object) => {
      spin(true);
      warn('');
      try {
        const r = await checked(
          await fetch(publication + '/api/service', {
            method: data ? 'POST' : 'GET',
            headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
            body: data ? JSON.stringify(data) : undefined,
            cache: 'no-store',
          })
        );
        list((await r.json()).cases);
        if (data) set(undefined);
      } catch (e) {
        warn(err(e));
      } finally {
        spin(false);
      }
    },
    [secret]
  );
  useEffect(() => {
    void read();
  }, [read]);
  return (
    <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-sm">
      <div className="flex items-center justify-between">
        <b>售后服务</b>
        <button onClick={() => read()} disabled={busy} className="lx-icon" aria-label="刷新售后进度">
          <RefreshCw />
        </button>
      </div>
      {items.map((v) => (
        <div className="rounded-lg bg-slate-50 p-3 text-xs" key={v.id}>
          <strong>
            {v.kind === 'ticket' ? '服务工单' : '电子质保'} · {caseLabel(v.kind, v.status)}
          </strong>
          <p className="mt-1 select-all break-all">{v.id}</p>
          {v.external && (
            <p>
              外部回执 #{v.external}
              {v.externalState && ' · 外部' + ticketState(v.externalState)}
            </p>
          )}
        </div>
      ))}
      <div className="lx-row">
        {tools.includes('ticket') && !items.some((v) => v.kind === 'ticket') && (
          <button className="lx-btn" onClick={() => set('ticket')}>
            <TicketCheck />
            提交工单
          </button>
        )}
        {tools.includes('warranty') && !items.some((v) => v.kind === 'warranty') && (
          <button className="lx-btn" onClick={() => set('warranty')}>
            <ShieldCheck />
            质保登记
          </button>
        )}
      </div>
      {action && (
        <form
          className="space-y-3"
          key={action}
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            void read({
              action,
              serial: data.get('serial'),
              consent: data.has('consent'),
              note: data.get('note'),
              steps: data.getAll('step'),
            });
          }}
        >
          {action === 'ticket' ? (
            <>
              <textarea
                className="lx-input"
                name="note"
                aria-label="故障描述"
                placeholder="描述遇到的问题"
                rows={3}
                maxLength={650}
                required
              />
              <p className="text-xs text-slate-600">会附上型号与批次。只勾选确实尝试过的步骤。</p>
              {steps.map((step) => (
                <label key={step.id} className="lx-check">
                  <input name="step" value={step.id} type="checkbox" />
                  {step.text}
                </label>
              ))}
            </>
          ) : (
            <>
              <input
                className="lx-input"
                name="serial"
                aria-label="序列号"
                placeholder="6 至 48 位商品序列号"
                minLength={6}
                maxLength={48}
                autoComplete="off"
                required
              />
              <label className="lx-check">
                <input type="checkbox" name="consent" required />
                同意将序列号摘要与型号、批次绑定，用于此空间的质保登记。此登记不代表厂商保修生效。
              </label>
            </>
          )}
          <div className="lx-row">
            <button className="lx-btn primary" disabled={busy}>
              确认提交
            </button>
            <button type="button" className="lx-link" onClick={() => set(undefined)}>
              取消
            </button>
          </div>
        </form>
      )}
      {issue && (
        <p className="lx-error" role="alert">
          {issue}
        </p>
      )}
    </section>
  );
}
