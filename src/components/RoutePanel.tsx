import {useActiveNotices} from '../lib/activeNotices';
import { FloorPlan } from './FloorPlan';
import { lazy, Suspense, useEffect, useState } from 'react';
import { ArrowRight, MapPin, Navigation as Arrow } from 'lucide-react';
import { request } from '../lib/visit';
import { AirportPanel } from './AirportPanel';
import type { LiveSession, Network, RoutePrefs, Venue } from '../types';
import { IndoorWayfindingMap } from './IndoorWayfindingMap';

const Terminal = lazy(() => import('./three/Terminal'));
const defaults: RoutePrefs = { mode: 'fast', closed: [] };

export function RoutePanel({ venues, session, onSelectVenue, getKey, onSession, compact }: {
  venues: Venue[];
  session?: LiveSession;
  onSelectVenue: (v: Venue) => void;
  getKey: () => Promise<string>;
  onSession: (s: LiveSession) => void;
  compact?: boolean;
}) {
  const [network, setNetwork] = useState<Network>();
  const notices=useActiveNotices(network?.notices);
  const [three, setThree] = useState(true);
  const [floor, setFloor] = useState(0);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [draft, setDraft] = useState<RoutePrefs>();
  const target = session?.activeRouteId;
  const nav = session?.navigation;
  const prefs = session?.preferences || defaults;
  useEffect(() => {
    let enabled = true;
    void request<Network>('network').then(data => { if (enabled) setNetwork(data); })
      .catch(() => { if (enabled) setError('路网连接失败，请查看二维示意图。'); });
    return () => { enabled = false; };
  }, [nav?.revision,session?.mapRevision]);
  const shown=network?.venues || venues;
  const choose=(id:string)=>{const v=shown.find(x=>x.id===id);if(v)onSelectVenue(v);};
  useEffect(() => { setFloor(target && nav?.steps.every(s => s.floor === 1) ? 1 : 0); }, [target]);

  async function update(next: RoutePrefs) {
    if (!target || pending) return;
    setPending(true);
    setDraft(next);
    setError('');
    try {
      const key = await getKey();
      if (!key) return;
      const data = await request('route', key, { target, ...next });
      onSession(data.session);
    } catch (e) { setError((e as Error).message); }
    finally { setPending(false); setDraft(undefined); }
  }
  if(!network && !venues.length)return <p role="status" className="p-5 text-center text-sm text-slate-600">{error||'场馆暂无开放路线。'}</p>;
  const travel = network?.hkTravel && !session?.humanTakeover && <AirportPanel getKey={getKey} sessionId={session?.id} />;
  if(network?.custom && !network.nodes.length)return <><p className="p-5 text-center text-sm text-slate-600">场馆暂未发布路网，仍可使用其他服务。</p>{travel}</>;
  const flat = network?.custom?<FloorPlan network={network} navigation={nav} onSelect={choose} closed={prefs.closed}/>:<IndoorWayfindingMap venues={venues.map(v => nav?.target === v.id && !nav.unavailable ?
    { ...v, path: nav.path, distanceMeters: nav.distanceMeters!, walkMinutes: nav.walkMinutes! } : v)}
    activeVenueId={nav?.unavailable ? null : target || null} onSelectVenue={onSelectVenue} compact={compact} />;
  const pill = (active: boolean) => 'rounded-lg px-2.5 py-2 text-xs font-medium ' +
    (active ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200');
  const labels = new Map(network?.nodes.map(p => [p.id, p.name]));
  return <section aria-label="室内导航" className="space-y-3">
    {travel}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex gap-1">
        <button className={pill(three)} onClick={() => setThree(true)}>3D 导航</button>
        <button className={pill(!three)} onClick={() => setThree(false)}>平面图</button>
      </div>
      {three && <div className="flex gap-1">
        <button className={pill(!floor)} onClick={() => setFloor(0)}>全部</button>
        {network?.floors.map(f => <button key={f.id} title={f.name} className={pill(floor === f.id)} onClick={() => setFloor(f.id)}>{f.id}F</button>)}
      </div>}
    </div>
    {three && network ? <>
      <Suspense fallback={<p className="grid h-52 place-items-center rounded-xl bg-slate-100 text-sm text-slate-600">正在加载三维路网…</p>}>
        <Terminal network={network} navigation={nav} closed={prefs.closed} venues={shown} compact={compact} floor={floor}
          onSelect={choose}
          fallback={<><p className="mb-2 text-xs text-amber-700">当前设备不支持 WebGL，已显示平面图。</p>{flat}</>} />
      </Suspense>
      <div className="flex flex-wrap gap-1.5">
        {shown.filter(v => v.type !== 'origin').map(v => <button key={v.id} onClick={() => onSelectVenue(v)}
          className={'flex items-center gap-1 rounded-lg border px-2 py-2 text-xs ' +
            (v.id === target ? 'border-blue-500 bg-blue-50 text-blue-800' : 'border-slate-200 bg-white text-slate-800')}>
          <MapPin size={13} />{labels.get(v.id) || v.name}
        </button>)}
      </div>
    </> : flat}
    {notices.length>0 && <div className="max-h-52 space-y-2 overflow-y-auto" aria-label="场馆动态">
      {notices.map(n=><button className="flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 text-left text-xs text-slate-800" key={n.id} onClick={()=>choose(n.target)}>
        <span><b>{n.name}</b> · {labels.get(n.target)}<br/>{n.time && new Date(n.time).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+' 北京时间 · '}{n.status}{n.kind==='queue'?' · 等候 '+n.minutes+' 分钟':''}</span>
        <span className="font-semibold text-blue-700">去这里 →</span>
      </button>)}
    </div>}
    {error && <p role="alert" className="text-xs text-amber-800">{error}</p>}
    {target && network && <>
      <div className="flex flex-wrap gap-1">
        {(['fast', 'lift', 'accessible'] as const).map((mode, i) => <button key={mode} disabled={pending}
          aria-pressed={prefs.mode === mode} onClick={() => update({ ...prefs, mode })} className={pill(prefs.mode === mode)}>
          {['最快路线', '电梯优先', '无障碍'][i]}
        </button>)}
      </div>
      {nav?.unavailable ? <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">当前通行条件下无可用路线，请联系现场服务人员。</p> :
        <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-700">
          <p className="mb-2 flex items-center gap-1.5 font-semibold text-slate-900"><Arrow size={15} className="text-blue-600" />
            途经地标 {nav?.distanceMeters && ' · ' + nav.distanceMeters + ' 米 · 约 ' + nav.walkMinutes + ' 分钟'}
          </p>
          <div className="flex flex-wrap items-center gap-1 leading-6" aria-label="途经地标">
            当前位置
            {nav?.steps.map(step => <span className="inline-flex items-center gap-1" key={step.edge}>
              <ArrowRight size={12} className="text-slate-400" />
              <span className={step.kind !== 'walk' ? 'font-bold text-teal-800' : ''}>
                {step.kind === 'stairs' ? '楼梯至 ' + step.floor + 'F' : step.kind === 'lift' ? '电梯至 ' + step.floor + 'F' : (step.turn ? ({left:'左转',right:'右转',around:'折返',straight:'前行',up:'上行',down:'下行'}[step.turn]+' '+step.meters+' 米至 '):'')+step.name}
              </span>
            </span>)}
          </div>
        </div>}
      <details className="text-xs leading-5 text-slate-600">
        <summary className="cursor-pointer font-medium">{network.custom?'避开路段并重算':'模拟封路并重算'} · 已关闭 {prefs.closed.length} 段</summary>
        <div className="mt-2 grid max-h-40 grid-cols-1 gap-1 overflow-y-auto rounded-lg bg-slate-50 p-2 sm:grid-cols-2">
          {network.edges.map(edge => <label key={edge.id} className="flex items-center gap-1.5 px-1 py-1">
            <input type="checkbox" data-edge={edge.id} disabled={pending || edge.closed} checked={(draft || prefs).closed.includes(edge.id) || !!edge.closed}
              onChange={e => update({ ...prefs, closed: e.target.checked ? [...prefs.closed, edge.id] : prefs.closed.filter(id => id !== edge.id) })} />
            {labels.get(edge.from)} 至 {labels.get(edge.to)}
          </label>)}
        </div>
        <button className="py-2 font-semibold text-blue-700" disabled={pending} onClick={() => update(defaults)}>恢复默认通行条件</button>
      </details>
    </>}
    <p className="text-[11px] leading-5 text-slate-500">{network?.custom?network.name+' · '+network.source+' v'+network.revision:'T2 测试路网'} · {three && '可拖动旋转、缩放。'}现场通行请以场馆指示为准。</p>
  </section>;
}
