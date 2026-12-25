import type { InventoryItem } from '../types';

export type GarmentScale = {
  width: number;
  length: number;
  // Relative length from the centre of the back neckline to the cuff.
  centerBackSleeve?: number;
};
type SizeSource = Pick<InventoryItem, 'dimensions' | 'baseSize' | 'category'>;

// A single camera cannot infer millimetres on a visitor. Use the ratios
// between variants of the exact same SKU and nothing from a user profile.
// The reference remains fixed across stock changes and camera movement.
export function variantScale(item: SizeSource | undefined, size: string) {
  const { dimensions, baseSize, category } = item || {};
  if (!dimensions || !baseSize || !Object.hasOwn(dimensions, size) || !Object.hasOwn(dimensions, baseSize))
    return;
  const base = dimensions[baseSize],
    picked = dimensions[size];
  if (!base || !picked) return;
  const w =
    category === 'Apparel' || category === 'Eyewear' ? Number(picked.widthMm) / Number(base.widthMm) : 1;
  const h = category === 'Eyewear' ? 1 : Number(picked.lengthMm) / Number(base.lengthMm);
  if (!Number.isFinite(w + h) || w <= 0 || h <= 0) return;
  const bound = (n: number) => Math.min(1.22, Math.max(0.8, n));
  const width = bound(w),
    length = bound(h);
  const limited = width !== w || length !== h;
  if (category === 'Apparel') {
    const sleeve = Number(picked.centerBackSleeveMm) / Number(base.centerBackSleeveMm);
    if (Number.isFinite(sleeve) && sleeve > 0 && Number(base.centerBackSleeveMm) > 0) {
      const centerBackSleeve = bound(sleeve);
      return { width, length, centerBackSleeve, limited: limited || centerBackSleeve !== sleeve };
    }
    return { width, length, limited };
  }
  if (category === 'Eyewear') return { width, length: width, limited };
  if (category === 'Running' || category === 'Racing') return { width: length, length, limited };
}

function measurement(item: InventoryItem, size: string) {
  const value = Object.hasOwn(item.dimensions || {}, size) ? item.dimensions?.[size] : undefined;
  const scale = variantScale(item, size);
  if (!value || !scale) return;
  const unit = (mm?: number) => Number(((mm || 0) / 10).toFixed(3)) + ' 厘米';
  const description =
    item.category === 'Apparel'
      ? '平铺胸宽 ' + unit(value.widthMm) + ' · 衣长 ' + unit(value.lengthMm) +
        (scale.centerBackSleeve ? ' · 后领中心至袖口 ' + unit(value.centerBackSleeveMm) : '')
      : item.category === 'Eyewear'
        ? '镜框总宽 ' + unit(value.widthMm)
        : '鞋底全长 ' + unit(value.lengthMm);
  const provenance = item.dimensionReference
    ? 'SanMar · ' + item.dimensionReference.id + ' 公开规格'
    : item.source?.includes('样例')
      ? '样例尺码表'
      : '门店提供' + (item.dimensionSource ? ' · ' + item.dimensionSource : '');
  return { description, provenance, scale };
}

export function sizeTableRow(item: InventoryItem, size: string) {
  const value = measurement(item, size);
  if (value) return { label: value.description, source: value.provenance };
}

export function sizeDescription(item: InventoryItem, size: string) {
  const value = measurement(item, size);
  if (!value) return '示意比例 · 缺少商品尺寸表';
  const { description, provenance, scale } = value;
  const detail = scale.limited ? '显示比例已限幅，以上为商品尺寸' : '按比例示意';
  const wrist = scale.centerBackSleeve ? '，试穿袖口最远到手腕' : '';
  return description + ' · ' + provenance + '（以 ' + item.baseSize + ' 码为基准，' + detail + wrist + '）';
}
