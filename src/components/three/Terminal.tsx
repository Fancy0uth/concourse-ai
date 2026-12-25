import { useMemo, type ReactNode } from 'react';
import { box, cylinder, line, Stage, type Build, type Pin } from './Stage';
import type { Navigation, Network, NetworkNode, Venue } from '../../types';

type Point = [number, number, number];
const level = (floor: number) => (floor - 1) * 12;
const xy = (p: NetworkNode, height: number): Point => [p.x, level(p.floor) + height, p.y];

interface Props {
  network: Network;
  navigation?: Navigation;
  closed: string[];
  venues: Venue[];
  floor: number;
  onSelect: (id: string) => void;
  fallback: ReactNode;
  compact?: boolean;
}

export default function Terminal({ network, navigation, closed, venues, floor, onSelect, fallback, compact }: Props) {
  // The SSE feed and the HTTP response include fresh copies of the same task.
  // Retain the user's camera angle when only chat text or stock has changed.
  const pathKey = JSON.stringify([navigation?.target, navigation?.steps.map(s => s.edge), closed, venues.map(v => v.id)]);
  const build = useMemo<Build>(() => group => {
    const nodes = new Map(network.nodes.map(n => [n.id, n]));
    const focus = navigation?.target;
    const active = new Set(navigation?.steps.map(s => s.edge));
    const pins: Pin[] = [];
    const visible = (n: NetworkNode) => !floor || n.floor === floor;
    for (const f of network.floors) {
      if (floor && floor !== f.id) continue;
      const points = network.nodes.filter(n => n.floor === f.id);
      if (points.length === 0) continue;
      const x = points.map(p => p.x), z = points.map(p => p.y);
      const sizeX = Math.max(...x) - Math.min(...x) + 16;
      const sizeZ = Math.max(...z) - Math.min(...z) + 14;
      const cx = Math.min(...x) + sizeX / 2 - 8, cz = Math.min(...z) + sizeZ / 2 - 7;
      box(group, [sizeX, 1.4, sizeZ], [cx, level(f.id) - 0.8, cz], f.id === 1 ? '#adbdcf' : '#69abb0');
      box(group, [sizeX - 0.6, 0.48, sizeZ - 0.6], [cx, level(f.id) + 0.08, cz], f.id === 1 ? '#d2dfe9' : '#adcfce');
      for (let i = 1; i < sizeX / 5; i++)
        box(group, [0.055, 0.02, sizeZ - 0.6], [cx - sizeX / 2 + i * 5, level(f.id) + 0.36, cz], '#bacad9');
      for (let i = 1; i < sizeZ / 5; i++)
        box(group, [sizeX - 0.6, 0.02, 0.055], [cx, level(f.id) + 0.36, cz - sizeZ / 2 + i * 5], '#bacad9');
    }
    if(network.custom){
      for(const z of network.zones||[]){
        if(floor && floor!==z.floor)continue;
        const midX=z.x+z.width/2,midZ=z.y+z.depth/2;
        box(group,[z.width,z.height,z.depth],[midX,level(z.floor)+z.height/2+.4,midZ],'#9db5ca');
        box(group,[z.width+.3,.48,z.depth+.3],[midX,level(z.floor)+z.height+.55,midZ],'#eef3f7');
      }
    }else if (!floor || floor === 1) {
      const shops = [
        [41, 33, 13, 11, 3], [54, 33, 10, 11, 4], [41, 54, 12, 9, 2.5], [58, 53, 6, 8, 2],
        [46, 74, 10, 4, 2], [24, 55, 5, 14, 3], [79, 39, 14, 22, 3.5],
        [43, 21, 14, 5, 2], [58, 21, 11, 5, 3.3], [80, 53, 14, 4, 1.5],
      ];
      for (const [x, z, w, d, h] of shops) {
        box(group, [w, h, d], [x, h / 2 + 0.38, z], '#9db5ca');
        box(group, [w + 0.35, 0.52, d + 0.35], [x, h + 0.55, z], '#eef3f7');
        for (let i = 1; i < w / 2; ++i) box(group, [0.2, h, 0.1], [x - w / 2 + 2 * i, h / 2 + 0.38, z + d / 2], '#f8fafc');
      }
    }
    for (const e of network.edges) {
      const a = nodes.get(e.from)!, b = nodes.get(e.to)!;
      if (!visible(a) && !visible(b)) continue;
      const blocked = e.closed || closed.includes(e.id);
      const steps = a.floor !== b.floor;
      if (!steps) {
        const length = Math.hypot(b.x - a.x, b.y - a.y);
        const path = box(group, [length + 3.8, 0.22, 4.8],
          [(a.x + b.x) / 2, level(a.floor) + 0.52, (a.y + b.y) / 2], '#fbfdff');
        path.rotation.y = -Math.atan2(b.y - a.y, b.x - a.x);
      } else {
        for (const p of [a, b]) {
          if (!visible(p)) continue;
          box(group, [5, 1.3, 5], xy(p, 0.9), e.kind === 'lift' ? '#0e9390' : '#7288a3');
        }
        if (!floor) box(group, [3, Math.abs(a.floor-b.floor)*12, 3], xy(a, (b.floor-a.floor)*6), '#a1becd', { transparent: true, opacity: 0.55 });
      }
      if (!(active.has(e.id) || blocked) || (floor && steps)) continue;
      const color = blocked ? '#e94835' : '#0957f2';
      const stroke = line(group, xy(a, 1.1), xy(b, 1.1), 0.72, color, true);
      if (!floor && active.has(e.id)) {
        stroke.renderOrder = 3;
        stroke.material.depthTest = false;
        stroke.material.depthWrite = false;
      }
      cylinder(group, 0.74, 1.4, xy(b, 1.1), color);
      if (blocked) {
        const m = box(group, [6, 2.7, 1.1], [(a.x + b.x) / 2, level(a.floor) + 2, (a.y + b.y) / 2], color);
        m.rotation.y = -Math.atan2(b.y - a.y, b.x - a.x) + Math.PI / 2;
      }
    }
    for (const v of venues) {
      const p = nodes.get(v.id);
      if (!p || !visible(p)) continue;
      const relevant = p.id === focus;
      const color = v.id === 'kiosk' ? '#009782' : relevant ? '#1855e1' : '#4c6780';
      cylinder(group, 2.3, 0.35, xy(p, 1), '#ffffff');
      cylinder(group, 1.7, 0.65, xy(p, 1.3), color);
      pins.push({ id: v.id, at: xy(p, 2), text: p.name, active: relevant, disabled: v.id === 'kiosk' });
    }
    if(network.custom){
      const y=floor?level(floor):level(Math.max(...network.floors.map(f=>f.id)))/2;
      return {width:130,height:110+(floor?0:y),eye:[75,y+110,145],target:[50,y,50],background:'#e5eef4',pins};
    }
    return floor === 2
      ? { width: 56, height: 42, eye: [77, 77, 120], target: [67, 12, 68], background: '#e5eef4', pins }
      : { width: 108, height: 76, eye: [65, 107, 123], target: [51, 1, 50], background: '#e5eef4', pins };
  }, [network, pathKey, floor]);
  return <Stage build={build} label={network.custom?network.name+' 三维路网':'T2 三维路网'} fallback={fallback} height={compact ? 'h-[256px]' : 'h-[var(--terminal-height,330px)]'} onPick={onSelect}>
    <div className="pointer-events-none absolute left-3 top-3 rounded-lg bg-[#13283f] px-2.5 py-1.5 text-[11px] font-semibold tracking-wider text-white">
      {network.custom?network.name:'T2'}　{floor ? floor + 'F' : '全楼层'}
    </div>
  </Stage>;
}
