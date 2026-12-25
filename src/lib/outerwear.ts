import type { InventoryItem } from '../types';

export const cuts = {
  PUFFER: '绗缝棉服',
  FIELD: '工装夹克',
  BOMBER: '飞行夹克',
  RIDER: '机车夹克',
  JACKET: '防风外套',
};
export type Cut = keyof typeof cuts;
export function cutOf(item: InventoryItem): Cut | undefined {
  return item.category === 'Apparel' && item.family && Object.hasOwn(cuts, item.family)
    ? (item.family as Cut)
    : undefined;
}
