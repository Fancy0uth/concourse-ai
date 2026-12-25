import { useCallback, useEffect, useRef, useState } from 'react';
import { MapPin, RefreshCw, WifiOff } from 'lucide-react';
import type { Network } from '../types';
import { plan } from '../lib/publicRoute.mjs';
import { publication } from '../lib/entry';
import { request } from '../lib/visit';
import { neutral } from '../lib/shop';

type Snapshot = {
  network: Network;
  generation: number;
  destinations: { id: string; name: string }[];
  tips: { question: string; answer: string }[];
  synced: number;
};

const expiry = 120000;
export function useFieldGuide(generation = 0, revision?: number) {
  const [snapshot, set] = useState<Snapshot>();
  const [offline, suspend] = useState(!navigator.onLine);
  const [blocked, block] = useState(false);
  const retry = useRef(() => {});
  const pending = useRef(new Map<string, number>());
  const retire = useCallback((secret: string) => {
    if (!secret) return;
    const queue = pending.current;
    if (!queue.has(secret)) {
      const until = Date.now() + 45000;
      queue.set(secret, until);
      window.setTimeout(() => queue.delete(secret), 45000);
    }
    if (navigator.onLine)
      void request('end', secret, {})
        .then(() => queue.delete(secret))
        .catch(() => {});
  }, []);
  useEffect(() => {
    let alive = true,
      id = 0,
      delay = 0;
    let controller: AbortController | undefined;
    const clear = () => {
      id++;
      controller?.abort();
      window.clearTimeout(delay);
    };
    const schedule = (ms: number) => {
      delay = window.setTimeout(refresh, ms);
    };
    const lost = () => {
      clear();
      suspend(true);
      schedule(5000);
    };
    async function refresh() {
      if (!alive) return;
      clear();
      if (!navigator.onLine) {
        lost();
        return;
      }
      const attempt = id;
      const start = Date.now();
      controller = new AbortController();
      const deadline = window.setTimeout(() => {
        if (id === attempt) controller?.abort();
      }, 6500);
      try {
        const res = await fetch(publication + '/api/visit/field-guide', {
          cache: 'no-store',
          credentials: 'omit',
          signal: controller.signal,
        });
        if (!alive || attempt !== id) return;
        if ([401, 403, 404, 410].includes(res.status)) {
          set(undefined);
          block(true);
          suspend(true);
          schedule(15000);
          return;
        }
        if (!res.ok) throw Error();
        const data = (await res.json()) as Snapshot;
        if (!alive || attempt !== id) return;
        if (data.generation !== generation) {
          set(undefined);
          block(true);
          suspend(true);
          location.reload();
          return;
        }
        if (!data.network || !Array.isArray(data.destinations) || !Array.isArray(data.tips)) throw Error();
        // On reconnect only retire abandoned screens. Never replay purchases or chats.
        for (const [secret, until] of pending.current) if (until > Date.now()) retire(secret);
        set({ ...data, synced: start });
        block(false);
        suspend(false);
        schedule(30000);
      } catch {
        if (alive && id === attempt) lost();
      } finally {
        clearTimeout(deadline);
      }
    }
    retry.current = refresh;
    window.addEventListener('offline', lost);
    window.addEventListener('online', refresh);
    void refresh();
    return () => {
      alive = false;
      clear();
      window.removeEventListener('offline', lost);
      window.removeEventListener('online', refresh);
    };
  }, [generation, revision, retire]);
  useEffect(() => {
    if (!snapshot) return;
    const t = window.setTimeout(() => set(undefined), Math.max(0, snapshot.synced + expiry - Date.now()));
    return () => window.clearTimeout(t);
  }, [snapshot]);
  return {
    offline,
    retire,
    view: offline ? <Guide data={snapshot} blocked={blocked} retry={() => retry.current()} /> : null,
  };
}

const directions = {
  left: '左转',
  right: '右转',
  straight: '直行',
  up: '上楼',
  down: '下楼',
  around: '掉头',
};
function Guide({ data, blocked, retry }: { data?: Snapshot; blocked: boolean; retry: () => void }) {
  const [target, select] = useState(''),
    [accessible, prefer] = useState(false);
  const [tip, open] = useState<number>();
  useEffect(() => {
    const t = window.setTimeout(() => {
      select('');
      open(undefined);
      prefer(false);
    }, 45000);
    return () => clearTimeout(t);
  }, [target, accessible, tip]);
  const selected = data?.destinations.find((v) => v.id === target);
  const route =
    data &&
    selected &&
    plan(selected.id, { mode: accessible ? 'accessible' : 'fast', closed: [] }, data.network);
  return (
    <section
      aria-label="离线服务"
      className="mx-auto my-5 max-w-4xl space-y-5 rounded-3xl border border-slate-200 bg-white p-6 text-slate-900"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <WifiOff size={21} />
          {blocked ? '渠道暂不可用' : '离线指引'}
        </h1>
        <button className={neutral} onClick={retry}>
          <RefreshCw size={16} />
          重新连接
        </button>
      </header>
      {data && !blocked ? (
        <>
          <div className="space-y-1 rounded-xl bg-amber-50 p-4 text-sm text-amber-950">
            <strong>
              {data.network.name}
              {data.network.sample ? ' · 样例路网' : ''} · {new Date(data.synced).toLocaleTimeString('zh-CN')}{' '}
              同步
            </strong>
            <p>路线可能已变化，请以现场标识和工作人员指引为准。公开资料在同步 2 分钟后清除。</p>
          </div>
          {data.destinations.length > 0 && (
            <div className="space-y-3">
              <h2 className="text-lg font-semibold">从此处出发</h2>
              <div className="flex flex-wrap gap-2">
                {data.destinations.map((v) => (
                  <button
                    key={v.id}
                    className={neutral}
                    aria-pressed={v.id === target}
                    onClick={() => select(v.id)}
                  >
                    <MapPin size={16} />
                    {v.name}
                  </button>
                ))}
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={accessible} onChange={(e) => prefer(e.target.checked)} />
                无障碍路线
              </label>
              {route && selected && (
                <article aria-live="polite" className="space-y-2 rounded-xl bg-blue-50 p-4 text-sm">
                  <h3 className="font-bold">
                    {selected.name}{' '}
                    {route.unavailable
                      ? '暂无可达路线'
                      : route.distanceMeters + ' 米 · 约 ' + route.walkMinutes + ' 分钟'}
                  </h3>
                  <ol className="list-decimal space-y-1 pl-5">
                    {route.steps.map((step) => (
                      <li key={step.edge}>
                        {step.turn && directions[step.turn]}
                        {step.kind === 'lift' ? ' · 电梯' : step.kind === 'stairs' ? ' · 楼梯' : ''} ·{' '}
                        {step.meters} 米 · {step.floor}F {step.name}
                      </li>
                    ))}
                  </ol>
                </article>
              )}
            </div>
          )}
          {!!data.tips.length && (
            <div className="space-y-2">
              <h2 className="text-lg font-semibold">常见问题</h2>
              {data.tips.map((t, i) => (
                <div key={t.question} className="rounded-xl border border-slate-200">
                  <button
                    className="w-full break-words px-4 py-3 text-left font-medium"
                    aria-expanded={tip === i}
                    onClick={() => open(i === tip ? undefined : i)}
                  >
                    {t.question}
                  </button>
                  {tip === i && (
                    <p className="whitespace-pre-wrap break-words px-4 pb-4 text-sm leading-relaxed text-slate-700">
                      {t.answer}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        <p>
          {blocked
            ? '此渠道已停用或授权已更新，请联系工作人员。'
            : '离线资料已失效或尚未同步，请咨询现场工作人员。'}
        </p>
      )}
      <p className="text-sm text-slate-600">
        已退出私人会话。暂时无法接力、核对库存或提交订单。恢复连接后请先核对已提交的操作。
      </p>
    </section>
  );
}
