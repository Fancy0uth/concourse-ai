import { useEffect, useRef, useState } from 'react';
import { ChevronDown, PlaneTakeoff, RefreshCw } from 'lucide-react';
import { request } from '../lib/visit';

const topics = { rail: '机场快线', weather: '赤鱲角气温', flights: '昨日离港' };
type Topic = keyof typeof topics;
type AirportData = {
  source: string;
  sourceUrl: string;
  attribution: string;
  asOf: string;
  expiresInMs: number;
} & (
  | {
      topic: 'rail';
      delayed: boolean;
      trips: { time: string; destination: string; platform: string; remainingMs: number }[];
    }
  | { topic: 'weather'; celsius: number; rain?: { max: number; start: string; end: string } }
  | {
      topic: 'flights';
      date: string;
      total: number;
      count: number;
      rows: { number: string; destinations: string[]; status?: string; time: string }[];
    }
);
type TimedResult = { data: AirportData; start: number; wall: number };
const elapsed = (r: TimedResult) => Math.max(performance.now() - r.start, Date.now() - r.wall);

function Snapshot({ data, age }: { data: AirportData; age: number }) {
  const trips = data.topic === 'rail' ? data.trips.filter((t) => t.remainingMs > age) : [];
  return (
    <div className="mt-3 space-y-2 text-xs leading-5 text-slate-700">
      {data.topic === 'rail' && (
        <>
          <p className="flex flex-wrap justify-between gap-1 font-semibold text-slate-800">
            <span>机场站 · 预计到站</span>
            {data.delayed && <b className="text-amber-800">港铁提示有延误</b>}
          </p>
          {(['香港站', '博览馆站'] as const).map((destination) => {
            const next = trips.filter((t) => t.destination === destination).slice(0, 2);
            return (
              <div
                key={destination}
                className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2"
              >
                <span>往{destination}</span>
                {next.length ? (
                  <div className="text-right tabular-nums">
                    {next.map((t) => (
                      <div key={t.time + t.platform}>
                        <span>{t.platform} 月台</span>{' '}
                        <b className="ml-2 text-base text-teal-900">{t.time.slice(11, 16)}</b>
                      </div>
                    ))}
                  </div>
                ) : (
                  <span>暂无班次，请刷新</span>
                )}
              </div>
            );
          })}
          <p>以车站显示为准。</p>
        </>
      )}
      {data.topic === 'weather' && (
        <>
          <p className="flex items-center justify-between">
            <span>赤鱲角实测气温</span>
            <b className="text-2xl text-teal-900">{data.celsius} °C</b>
          </p>
          {data.rain && (
            <p>
              离岛区最高雨量 {data.rain.max} 毫米 · {data.rain.start.slice(5, 16)} 至{' '}
              {data.rain.end.slice(5, 16)}，覆盖整个区域。
            </p>
          )}
        </>
      )}
      {data.topic === 'flights' && (
        <>
          <p className="font-medium text-amber-900">
            {data.date} 历史记录 · 仅供回顾。当前航班请查航司或机场公告。
          </p>
          <p>
            客运离港共 {data.total} 条，匹配 {data.count} 条
            {data.count > data.rows.length ? '，显示前 ' + data.rows.length + ' 条' : ''}。
          </p>
          {data.rows.map((row, i) => (
            <div
              key={i}
              className="flex flex-wrap items-center justify-between gap-1 border-t border-slate-200 pt-1 tabular-nums"
            >
              <span>
                {row.time} <b className="ml-1">{row.number}</b> → {row.destinations.join(' / ')}
              </span>
              <span>{row.status}</span>
            </div>
          ))}
        </>
      )}
      <div className="border-t border-slate-200 pt-2 text-[11px] leading-relaxed text-slate-600">
        <a
          className="font-semibold text-teal-800 underline underline-offset-2"
          href={data.sourceUrl}
          target="_blank"
          rel="noreferrer noopener"
        >
          {data.source}
        </a>
        <p>
          香港时间 · {data.asOf} {data.topic === 'weather' ? '观测' : '更新'}
        </p>
        <p>{data.attribution}</p>
      </div>
    </div>
  );
}

// Separate these feeds from the venue map. Ask only on deliberate interaction.
// Use relative validity from the server, even if the kiosk clock is wrong.
export function AirportPanel({ getKey, sessionId }: { getKey: () => Promise<string>; sessionId?: string }) {
  const [topic, setTopic] = useState<Topic>();
  const [flight, setFlight] = useState('');
  const [value, setValue] = useState<TimedResult>();
  const [age, setAge] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<AbortController | undefined>(undefined);
  const prior = useRef(sessionId);
  function reset() {
    active.current?.abort();
    setValue(undefined);
    setPending(false);
    setError('');
  }
  function clear() {
    reset();
    setTopic(undefined);
    setFlight('');
  }
  useEffect(() => {
    if (prior.current && sessionId !== prior.current) clear();
    prior.current = sessionId;
  }, [sessionId]);
  useEffect(() => {
    const hide = () => {
      if (document.hidden) clear();
    };
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      active.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (!value) return;
    const timer = window.setInterval(() => {
      const time = elapsed(value);
      if (time >= value.data.expiresInMs) {
        setValue(undefined);
        setError('记录已过期，请重新查询。');
      } else setAge(time);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [value]);

  async function query(next: Topic, code = '') {
    reset();
    setTopic(next);
    setFlight(code);
    setPending(true);
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    try {
      const key = await getKey();
      if (!key || signal.aborted) return;
      const start = performance.now(),
        wall = Date.now();
      const data = await request<AirportData>(
        'airport',
        key,
        { topic: next, ...(code.trim() && { flight: code.trim() }) },
        signal
      );
      if (signal.aborted) return;
      const record = { data, start, wall };
      const time = elapsed(record);
      if (time >= data.expiresInMs) throw new Error('记录已过期，请重新查询。');
      setAge(time);
      setValue(record);
    } catch (e) {
      if (!signal.aborted) setError((e as Error).message);
    } finally {
      if (!signal.aborted) setPending(false);
    }
  }

  return (
    <details
      className="group rounded-xl border border-teal-200 bg-teal-50/50 p-3 text-slate-800"
      onToggle={(e) => {
        if (!e.currentTarget.open) clear();
      }}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold">
        <PlaneTakeoff size={17} className="text-teal-800" />
        香港机场公开资料
        <ChevronDown className="ml-auto group-open:rotate-180" size={17} />
      </summary>
      <p className="my-2 text-xs leading-5 text-slate-600">香港国际机场独立查询，场馆导览另见下方地图。</p>
      <div className="flex flex-wrap gap-1.5">
        {(Object.keys(topics) as Topic[]).map((k) => (
          <button
            type="button"
            key={k}
            aria-pressed={topic === k}
            className="rounded-lg border border-teal-200 bg-white px-2 py-2 text-xs font-medium text-teal-900 aria-pressed:border-teal-800 aria-pressed:bg-teal-800 aria-pressed:text-white"
            onClick={() => void query(k)}
          >
            {topics[k]}
          </button>
        ))}
      </div>
      {topic === 'flights' && (
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void query('flights', flight);
          }}
        >
          <input
            className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm"
            aria-label="昨日离港航班号"
            placeholder="航班号，如 CX123"
            maxLength={12}
            autoComplete="off"
            value={flight}
            onChange={(e) => {
              reset();
              setFlight(e.target.value.toUpperCase());
            }}
          />
          <button type="submit" className="rounded-lg bg-teal-800 px-3 text-xs font-medium text-white">
            查询
          </button>
        </form>
      )}
      <div role="status" aria-live="polite">
        {pending && <p className="mt-2 text-xs">正在核对公开记录…</p>}
        {error && <p className="mt-2 text-xs text-amber-900">{error}</p>}
        {value && <Snapshot data={value.data} age={age} />}
      </div>
      {topic && topic !== 'flights' && !pending && (
        <button
          type="button"
          onClick={() => void query(topic)}
          className="mt-1 flex items-center gap-1 py-2 text-xs font-semibold text-teal-800"
        >
          <RefreshCw size={13} />
          刷新记录
        </button>
      )}
    </details>
  );
}
