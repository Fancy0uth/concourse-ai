import type { InventoryItem, Navigation } from '../src/types';
import { createContext, useContext } from 'react';
import venue from 'virtual:venue';
import { journey } from './engine.mjs';
export type Language = 'zh' | 'en';
export const LanguageContext = createContext<Language>('zh');
export const words = (lang: Language) => (zh: string, en: string) => lang === 'zh' ? zh : en;
export const useWords = () => words(useContext(LanguageContext));
export type T = ReturnType<typeof words>;
export type Stop = 'b12' | 'medical' | 'starbucks' | 'lounge' | 'puma';
export type Trip = { target: Stop; accessible: boolean; closed: boolean };
export type Route = Navigation;
export type Question = { kind: string; trip: Trip; routeRequested?: boolean; products?: string[]; size?: string;
  citation?: { page: number; quote: string }; };
export type Choice = { sku: string; size?: string };
export type Quote = { sku: string; size: string; quantity: number; revision: number; print: string; total: number };
export type Receipt = Quote & { id: string };
export type Store = {catalog: InventoryItem[]; receipts: Receipt[]; revision: number};
export const repo = 'https://github.com/Fancy0uth/concourse-ai';
export const source = repo + '/blob/main/';
export const names: Record<string, [string, string]> = {
  kiosk: ['服务终端', 'Kiosk'], south: ['南大厅', 'South hall'], atrium: ['中庭', 'Atrium'],
  starbucks: ['咖啡店', 'Coffee shop'], cross: ['商业主廊', 'Shopping hall'], puma: ['运动门店', 'Sports store'],
  east: ['东指廊', 'East pier'], north: ['北指廊', 'North pier'], b12: ['B12 登机口', 'Gate B12'],
  west: ['西侧通道', 'West wing'], medical: ['医疗站', 'First aid'], bypass: ['连廊', 'Passage'],
  stairs1: ['南侧楼梯', 'South stairs'], stairs2: ['二楼平台', 'Landing'], upper: ['休息区', 'Seating'],
  lift1: ['无障碍电梯', 'Lift'], lift2: ['二楼电梯厅', 'Lift lobby'], upperEast: ['东侧走廊', 'Upper hall'],
  lounge: ['贵宾休息室', 'VIP lounge'],
};
export function place(t: T, id: string) { return names[id] ? t(...names[id]) : id; }
export function arrival(t: T, route: Route) {
  const metres = (route.distanceMeters ?? 0) + t(' 米', ' m');
  return t('从服务终端到' + place(t, route.target) + '，步行 ' + metres + '，约 ' + route.walkMinutes + ' 分钟。',
    'From the kiosk to ' + place(t, route.target) + ' it’s ' + metres + ', about ' + route.walkMinutes + ' min.');
}
export function walk(trip: Trip):Route { return journey(trip,venue.network); }
export const isShoe = (i:InventoryItem) => i.category === 'Running' || i.category === 'Racing';
const families:Record<string,string> = { PUFFER:'Quilted jacket', BOMBER:'Flight jacket', FIELD:'Field jacket', RIDER:'Biker jacket', JERSEY:'Team jersey' };
const colors:Record<string,string> = {
  SEA:'Lake', MOSS:'Moss', CITRUS:'Citrus', BERRY:'Berry', INLET:'Inlet', SLATE:'Slate',
  SAND:'Sand',PINE:'Pine',CLOUD:'Cloud',NIGHT:'Night',OAK:'Oak',PETROL:'Petrol',BLUE:'Indigo',RED:'Wine',
};
export function itemName(t:T, item:InventoryItem) {
  if (item.category==='Running') return t('Velocity Nitro 3 缓震跑鞋','Velocity Nitro 3');
  if (item.category==='Racing') return t('Deviate Nitro Elite 3 竞速鞋','Deviate Nitro Elite 3');
  return t(item.name,(families[item.family || ''] || 'Jacket')+' · '+(colors[item.sku.split('-').at(-1)!] || item.color));
}
export function sizeOf(item:InventoryItem, preferred?:string) {
  const key=preferred && Object.hasOwn(item.stockBySize,preferred) ? preferred : (isShoe(item)?'42':'M');
  return Object.hasOwn(item.stockBySize,key) ? key : Object.keys(item.stockBySize)[0];
}
