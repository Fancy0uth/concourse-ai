import type { InventoryItem } from '../types';

export const objects = { chair: '休闲椅', lamp: '落地灯', table: '边几' };
export type Feature = keyof typeof objects;
export type Room = Record<Feature, string> & {
  night: boolean;
  offset: number;
  focus: Feature;
  skus: Partial<Record<Feature, string>>;
  material: Partial<Record<Feature, string>>;
};
const parts = Object.keys(objects) as Feature[];

// A catalogue explicitly opts into one of the original meshes. An imported
// product must not inherit an unrelated preset just by sharing its SKU.
export function slot(i: InventoryItem) {
  if (i.category !== 'Spaces') return;
  return parts.find(
    (k) =>
      i.family === k.toUpperCase() ||
      (!i.family && i.source === 'T2 样例目录' && i.sku === 'LX-' + k.toUpperCase())
  );
}
export function fitted(room: Room, item: InventoryItem, size?: string) {
  const f = slot(item);
  if (!f) return room;
  const options = Object.keys(item.stockBySize);
  const value = size && options.includes(size) ? size : options[0];
  const tint = item.finishes?.[value] || item.tint;
  return {
    ...room,
    focus: f,
    [f]: value,
    skus: { ...room.skus, [f]: item.sku },
    material: { ...room.material, [f]: tint },
  };
}
export function arrange(items: InventoryItem[]) {
  let room: Room = {
    chair: '砂岩白',
    lamp: '暖白',
    table: '橡木',
    night: false,
    offset: 0,
    focus: 'chair',
    skus: {},
    material: {},
  };
  for (const f of parts) {
    const item = items.find((i) => slot(i) === f);
    if (item) room = fitted(room, item);
  }
  room.focus = parts.find((k) => room.skus[k]) || 'chair';
  return room;
}
export function design(room: Room, items: InventoryItem[], input: string) {
  const q = input.trim().toLowerCase();
  const named = items
    .filter((i) => q.includes(i.sku.toLowerCase()) || q.includes(i.name.toLowerCase()))
    .sort((a, b) => b.sku.length - a.sku.length)[0];
  const focus: Feature =
    slotIfPresent(named) ||
    (/桌|几|table/.test(q)
      ? 'table'
      : /灯|lamp/.test(q)
        ? 'lamp'
        : /椅|座|chair/.test(q)
          ? 'chair'
          : room.focus);
  const item = named || items.find((i) => i.sku === room.skus[focus]);
  const next = named && room.skus[focus] !== named.sku ? fitted(room, named) : { ...room, focus };
  const options = Object.keys(item?.stockBySize || {});
  const colors = options.slice().sort((a, b) => b.length - a.length);
  let variant = colors.find((v) => q.includes(v.toLowerCase()));
  if (!variant && /换一个|换个|换色|next/.test(q) && options.length)
    variant = options[(options.indexOf(next[focus]) + 1) % options.length];
  if (!variant && /换成|改成|颜色|绿色|白色|深色|棕色|浅色|green|brown|white|oak|grey|dark wood/.test(q)) {
    const color = /绿|green/.test(q)
      ? '绿'
      : /棕|焦糖|brown/.test(q)
        ? '棕'
        : /白|white/.test(q)
          ? '白'
          : /灰|grey/.test(q)
            ? '灰'
            : /深色|胡桃|dark wood/.test(q)
              ? '胡桃木'
              : /浅色|浅木|oak/.test(q)
                ? '橡木'
                : null;
    variant = color ? colors.find((s) => s.includes(color)) : undefined;
  }
  if (variant && item) Object.assign(next, fitted(next, item, variant));
  else if (!named && /换成|改成|换色/.test(q)) {
    return { reply: options.length ? '该商品可选' + options.join('、') + '。' : '该陈设尚未关联门店商品。' };
  }
  if (/夜间|夜景|开灯|night/.test(q)) next.night = true;
  if (/白天|日间|关灯|day/.test(q)) next.night = false;
  if (/右移|往右|right/.test(q) && focus === 'chair') next.offset = Math.min(0.5, room.offset + 0.25);
  if (/左移|往左|left/.test(q) && focus === 'chair') next.offset = Math.max(-0.45, room.offset - 0.25);
  const changed =
    room.focus !== focus ||
    room[focus] !== next[focus] ||
    room.skus[focus] !== next.skus[focus] ||
    room.night !== next.night ||
    room.offset !== next.offset;
  if (!changed && !named && !variant && !/椅|灯|桌|几|chair|lamp|table|当前|多少|款|什么|查看/.test(q))
    return { reply: '可以点选家具，告诉我想换的规格，也可以说“切换夜间”或“撤销”。' };
  const reply =
    (next.night ? '夜间' : '日间') +
    ' · ' +
    (item?.name || objects[focus]) +
    '为' +
    next[focus] +
    (item ? '，售价' + item.price + '元，余' + item.stockBySize[next[focus]] + '件。' : '，仅作空间示意。');
  return { reply, room: changed ? next : undefined };
}
function slotIfPresent(item?: InventoryItem) {
  return item && slot(item);
}
