import {useActiveNotices} from '../lib/activeNotices';
import type { LiveSession, Venue } from '../types';

export function TaskCards({ session, venues }: {session: LiveSession; venues: Venue[]}) {
  const notices=useActiveNotices(session.navigation?.notices);
  const venue = venues.find(v => v.id === session.activeRouteId);
  return (
    <section aria-label="当前任务" className="space-y-2 text-sm">
      {venue && <div className="rounded-xl border border-blue-100 bg-blue-50 p-3 text-blue-950">
        <strong>{venue.name}</strong>
        {notices.map(n=><div key={n.id} className="mt-1 text-xs">{n.name} · {n.status} {n.kind==='queue'?' · '+n.minutes+' 分钟':''}</div>)}
        {session.navigation?.unavailable ? <p className="mt-1 text-xs text-amber-800">暂无可通行路线，请向现场服务台确认。</p> :
          <p className="mt-1 text-xs">{venue.zone} · {session.navigation?.distanceMeters ?? venue.distanceMeters} 米 · 步行约 {session.navigation?.walkMinutes ?? venue.walkMinutes} 分钟</p>}
      </div>}
      {session.activeProducts.length > 0 && <div className="rounded-xl border border-slate-200 bg-white p-3">
        <div className="text-xs font-medium text-slate-500">门店库存快照 {session.selectedSize && ' · ' + session.selectedSize + ' 码'} · 结算前复核</div>
        {session.activeProducts.map(item => {
          const option = session.selectedSize || Object.keys(item.stockBySize)[0];
          const count = item.stockBySize[option];
          const updated = item.stockTimes?.[option] || item.updatedAt;
          return <div key={item.sku} className="mt-2 border-t border-slate-100 pt-2">
            <strong className="text-slate-900">{item.name}</strong>
            <p className="mt-1 text-xs text-slate-500">{item.stockSources?.[option] || item.source || '历史样例'} · {updated ? new Date(updated).toLocaleString('zh-CN') : '时间待核对'}</p>
            <div className="mt-1 flex flex-wrap justify-between gap-1 text-xs text-slate-500">
              <span>{item.aisle} · {session.selectedSize ? option + ' 码' : option}</span>
              <span className={count ? 'font-semibold text-emerald-700' : 'text-amber-800'}>
                {count == null ? '暂无该规格记录' : count === 0 ? '暂时无货' : '余 ' + count}
              </span>
            </div>
          </div>;
        })}
      </div>}
    </section>
  );
}
