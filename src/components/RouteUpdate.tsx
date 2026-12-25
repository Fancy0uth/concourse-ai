import { Route, TriangleAlert } from 'lucide-react';
import type { LiveSession } from '../types';

export function RouteUpdate({ session, dark = false }: { session: LiveSession; dark?: boolean }) {
  const { navigation, routeChange, preferences } = session;
  if (!routeChange) return null;
  const blocked = !navigation || navigation.unavailable;
  const Icon = blocked ? TriangleAlert : Route;
  const via = navigation?.steps.find((step) => step.kind === 'lift' || step.kind === 'stairs');
  const mode =
    preferences?.mode === 'accessible' ? '无障碍' : preferences?.mode === 'lift' ? '电梯优先' : '最快';
  const message =
    routeChange === 'withdrawn'
      ? '原目的地已下线，请重新选择。'
      : blocked
        ? '当前路线不通，请联系现场服务台。'
        : [
            routeChange === 'network' ? '通行变化，已改道' : '路线已更新',
            mode,
            via && (via.kind === 'lift' ? '乘电梯' : '走楼梯'),
            navigation.distanceMeters + ' 米',
            '约 ' + navigation.walkMinutes + ' 分钟',
          ]
            .filter(Boolean)
            .join(' · ');
  const color = dark
    ? blocked
      ? 'bg-amber-400/15 text-amber-100'
      : 'bg-teal-400/10 text-teal-100'
    : blocked
      ? 'bg-amber-50 text-amber-900'
      : 'bg-teal-50 text-teal-900';
  return (
    <p
      role={blocked ? 'alert' : 'status'}
      aria-atomic="true"
      aria-label="最新路线"
      className={`flex items-center gap-2 px-3 py-2 text-xs font-medium leading-5 ${color}`}
    >
      <Icon size={16} aria-hidden className="shrink-0" />
      {message}
    </p>
  );
}
