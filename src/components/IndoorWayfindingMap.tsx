import React from 'react';
import { Navigation, Clock, MapPin } from 'lucide-react';
import type { Venue } from '../types';

interface Props {
  venues: Venue[];
  activeVenueId: string | null;
  onSelectVenue: (venue: Venue) => void;
  compact?: boolean;
}

export const IndoorWayfindingMap: React.FC<Props> = ({
  venues,
  activeVenueId,
  onSelectVenue,
  compact = false,
}) => {
  const activeVenue = venues.find((v) => v.id === activeVenueId && v.id !== 'kiosk') || null;

  const polylinePoints = activeVenue?.path
    ? activeVenue.path.map(([x, y]) => `${x},${y}`).join(' ')
    : '';

  return (
    <div className="flex flex-col gap-3">
      <div
        className={`relative w-full overflow-hidden rounded-2xl border border-slate-200/80 bg-[#0D131C] ${
          compact ? 'h-52' : 'h-64'
        }`}
      >
        {/* Architectural Terminal Floorplan SVG */}
        <svg viewBox="0 0 100 95" className="h-full w-full" preserveAspectRatio="xMidYMid meet">
          {/* Subtle architectural grid */}
          <defs>
            <pattern id="floorGrid" width="10" height="10" patternUnits="userSpaceOnUse">
              <path d="M 10 0 L 0 0 0 10" fill="none" stroke="#1E293B" strokeWidth="0.35" />
            </pattern>
          </defs>
          <rect x="0" y="0" width="100" height="95" fill="url(#floorGrid)" />

          {/* Terminal Corridors / Concourses */}
          <path
            d="M 12 84 L 12 18 L 90 18 L 90 84 Z"
            fill="#121B28"
            stroke="#243247"
            strokeWidth="0.8"
            rx="3"
          />
          {/* Main Concourse Walkways */}
          <path
            d="M 18 78 L 80 78 M 30 78 L 30 44 L 68 44 L 68 22 L 84 22 M 18 78 L 18 26 L 26 26 M 56 78 L 56 68 L 78 68"
            fill="none"
            stroke="#1F3047"
            strokeWidth="4.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {/* Zone Architectural Labels */}
          <text x="13" y="13" fill="#64748B" fontSize="2.9" fontWeight="600">
            TERMINAL T2 · AI CITY
          </text>
          <text x="43" y="34" fill="#475569" fontSize="2.6">
            RETAIL CONCOURSE A
          </text>
          <text x="89" y="13" textAnchor="end" fill="#475569" fontSize="2.6" fontWeight="600">
            GATES B10–B18
          </text>

          {/* Active Animated Walking Route */}
          {polylinePoints && (
            <>
              <polyline
                points={polylinePoints}
                fill="none"
                stroke="#0B5FFF"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity="0.28"
              />
              <polyline
                points={polylinePoints}
                fill="none"
                stroke="#38BDF8"
                strokeWidth="1.25"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="animate-route-dash"
              />
            </>
          )}

          {/* Venue Pins */}
          {venues.map((v) => {
            const isOrigin = v.id === 'kiosk';
            const isSelected = v.id === activeVenueId;
            return (
              <g
                key={v.id}
                onClick={() => !isOrigin && onSelectVenue(v)}
                className={isOrigin ? '' : 'cursor-pointer'}
              >
                {isSelected && (
                  <circle cx={v.x} cy={v.y} r="5.5" fill="#0B5FFF" opacity="0.25" />
                )}
                {isOrigin && (
                  <circle cx={v.x} cy={v.y} r="4.8" fill="#10B981" opacity="0.25" />
                )}
                <circle
                  cx={v.x}
                  cy={v.y}
                  r={isSelected ? '3.1' : isOrigin ? '2.8' : '2.3'}
                  fill={isOrigin ? '#10B981' : isSelected ? '#38BDF8' : '#CBD5E1'}
                  stroke="#05070A"
                  strokeWidth="0.7"
                />
                <text
                  x={v.x}
                  y={v.y + (v.y < 30 ? 6.5 : -4.2)}
                  textAnchor="middle"
                  fill={isOrigin ? '#6EE7B7' : isSelected ? '#FFFFFF' : '#94A3B8'}
                  fontSize={isSelected ? '3.1' : '2.65'}
                  fontWeight={isSelected || isOrigin ? '700' : '500'}
                >
                  {v.id === 'kiosk'
                    ? '当前终端'
                    : v.id === 'b12'
                    ? 'B12 登机口'
                    : v.id === 'puma'
                    ? 'PUMA 旗舰店'
                    : v.id === 'starbucks'
                    ? '星巴克臻选'
                    : v.id === 'lounge'
                    ? 'VIP 休息室'
                    : '医疗急救站'}
                </text>
              </g>
            );
          })}
        </svg>

        {/* Active Route Overlay Pill */}
        {activeVenue ? (
          <div className="absolute bottom-2.5 left-2.5 right-2.5 flex items-center justify-between rounded-xl border border-sky-400/30 bg-[#070B12]/90 px-3 py-2 text-xs text-white backdrop-blur-md">
            <div className="flex items-center gap-2 min-w-0">
              <Navigation className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              <span className="truncate font-semibold">{activeVenue.name}</span>
            </div>
            <div className="flex items-center gap-2.5 shrink-0 text-slate-300">
              <span className="flex items-center gap-1">
                <MapPin className="h-3 w-3 text-sky-400" />
                {activeVenue.distanceMeters}m
              </span>
              <span className="flex items-center gap-1 font-semibold text-emerald-400">
                <Clock className="h-3 w-3" />
                {activeVenue.walkMinutes} 分钟
              </span>
            </div>
          </div>
        ) : (
          <div className="absolute bottom-2.5 left-2.5 rounded-lg bg-[#070B12]/80 px-2.5 py-1 text-[11px] text-slate-300 backdrop-blur-sm">
            点击地图节点或语音询问任意目的地，立即生成室内导航
          </div>
        )}
      </div>

      {/* Quick POI Chips */}
      {!compact && (
        <div className="flex flex-wrap gap-1.5">
          {venues
            .filter((v) => v.id !== 'kiosk')
            .map((v) => {
              const active = v.id === activeVenueId;
              return (
                <button
                  key={v.id}
                  onClick={() => onSelectVenue(v)}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'border-[#0B5FFF] bg-[#0B5FFF] text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {v.name.split('（')[0]}
                </button>
              );
            })}
        </div>
      )}
    </div>
  );
};
