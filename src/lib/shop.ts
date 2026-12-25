import type { InventoryItem } from '../types';

export type Picked = { sku: string; size: string; jersey?: string };
export type ShopLine = Picked & { name: string; qty: number; price: number; available: number; reserved?: number; aisle: string };
interface Totals {
  id: string;
  lines: ShopLine[];
  discount: number;
  amount: number;
  channel: string;
  subtotal: number;
}
export type Receipt = Totals & { payment: string; created: string; store: string };
export interface ShopState {
  store: string;
  lines: ShopLine[];
  subtotal: number;
  member?: { id: string; eligible: boolean; expires: number };
  credential?: string;
  couponAvailable: boolean;
  quote?: Totals & { until: number; store:string };
  receipt?: Receipt;
  status?: 'approved' | 'declined' | 'canceled';
}
export interface Report {
  inventory: InventoryItem[];
  recent: Receipt[];
  failures: { id: string; amount: number; status: string; created: string }[];
  failureCount: number;
  orders: number;
  paid: number;
  discount: number;
  attributed: number;
  sales: number;
  balanced: boolean;
  drift: number;
  mismatch: number;
  receipts: number;
}
export function money(cents: number) {
  return '¥' + (cents / 100).toLocaleString('zh-CN', {
    minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2,
  });
}
export function time(iso: string | number) {
  return new Date(iso).toLocaleString('zh-CN', { hour12: false });
}
export const channelName = (id: string) => ({ kiosk: '大屏购买码', product: '实物码', handoff: '任务接力' }[id] || id);
export const action = 'inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-[#1556db] px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer';
export const neutral = 'inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer';
