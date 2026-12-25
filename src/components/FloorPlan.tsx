import { useState } from 'react';
import type { Network, Navigation } from '../types';

type Props = {
  network: Network;
  navigation?: Navigation;
  onSelect: (id: string) => void;
  active?: string;
  closed?: string[];
};
export function FloorPlan({ network, navigation, onSelect, active, closed = [] }: Props) {
  const [pick, choose] = useState<number>();
  if (!network.floors.length)
    return <p className="p-6 text-center text-sm text-slate-600">场馆尚未发布路网。</p>;
  const floor = network.floors.find((f) => f.id === pick)?.id || network.floors[0].id;
  const nodes = new Map(network.nodes.map((n) => [n.id, n]));
  const highlighted = new Set(navigation?.steps.map((s) => s.edge));
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 p-2">
        {network.floors.map((f) => (
          <button
            type="button"
            key={f.id}
            aria-pressed={floor === f.id}
            onClick={() => choose(f.id)}
            className={
              'rounded-lg px-3 py-1 text-xs font-medium ' +
              (floor === f.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700')
            }
          >
            {f.name}
          </button>
        ))}
      </div>
      <svg
        role="group"
        aria-label={network.name + ' 平面路网'}
        viewBox="-5 -6 110 112"
        style={{ width: '100%', maxHeight: 370, background: '#edf3f6', display: 'block' }}
      >
        {network.zones
          ?.filter((z) => z.floor === floor)
          .map((z, i) => (
            <g key={i}>
              <rect
                x={z.x}
                y={z.y}
                width={z.width}
                height={z.depth}
                rx="1.2"
                fill="#d3e2e7"
                stroke="#b6cdd4"
                strokeWidth=".4"
              />
              <text
                x={z.x + z.width / 2}
                y={z.y + z.depth / 2}
                textAnchor="middle"
                fontSize="2.8"
                fill="#506a77"
              >
                {z.name}
              </text>
            </g>
          ))}
        {network.edges.map((e) => {
          const a = nodes.get(e.from),
            b = nodes.get(e.to);
          if (!a || !b || a.floor !== floor || b.floor !== floor) return null;
          const blocked = e.closed || closed.includes(e.id);
          return (
            <g key={e.id}>
              <line
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke="#fff"
                strokeWidth="3.2"
                strokeLinecap="round"
              />
              <line
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke={blocked ? '#c04525' : highlighted.has(e.id) ? '#1855d4' : '#a2b8c2'}
                strokeDasharray={blocked ? '1.5 1.5' : undefined}
                strokeWidth={highlighted.has(e.id) ? 1.7 : 0.9}
              />
              {e.oneWay && (
                <path
                  d="M-1.1 -1.4 L1.5 0 L-1.1 1.4Z"
                  fill="#345468"
                  transform={`translate(${(a.x + b.x) / 2} ${(a.y + b.y) / 2}) rotate(${(Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI})`}
                />
              )}
            </g>
          );
        })}
        {network.nodes
          .filter((n) => n.floor === floor)
          .map((n) => {
            const focus = n.id === (active || navigation?.target),
              selectable = n.destination || !!active;
            const color = focus ? '#124ac6' : n.id === 'kiosk' ? '#087863' : '#405b70';
            const named = selectable || n.id === 'kiosk' || focus;
            return (
              <g
                key={n.id}
                transform={`translate(${n.x} ${n.y})`}
                role={selectable ? 'button' : undefined}
                tabIndex={selectable ? 0 : undefined}
                aria-label={n.name}
                onClick={() => selectable && onSelect(n.id)}
                onKeyDown={(e) => {
                  if (selectable && ['Enter', ' '].includes(e.key)) {
                    e.preventDefault();
                    onSelect(n.id);
                  }
                }}
                style={{ cursor: selectable ? 'pointer' : 'default' }}
              >
                <circle r={named ? 2.1 : 1} fill={color} stroke="#fff" strokeWidth=".75" />
                {named && (
                  <text
                    y={n.y < 9 ? 6 : -3.6}
                    textAnchor={n.x < 13 ? 'start' : n.x > 87 ? 'end' : 'middle'}
                    fontSize="3.3"
                    fontWeight="600"
                    fill={color}
                    stroke="#f5fafc"
                    strokeWidth="1.3"
                    paintOrder="stroke"
                  >
                    {n.name.slice(0, 14)}
                  </text>
                )}
              </g>
            );
          })}
      </svg>
    </div>
  );
}
