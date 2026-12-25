import { visionClient } from './visionClient';

export const visionModel = 'mobilenet-v3-small-bbbb4c51';
export type VisualItem = { sku: string; name: string; barcode?: string; vectors: string[] };
export type VisualCatalog = { model: string; items: VisualItem[] };
export type Result = { hint: string; items: VisualItem[] };

export async function still(source: File | HTMLVideoElement) {
  if (
    source instanceof File &&
    (!/^image\/(?:jpeg|png|webp)$/i.test(source.type) || source.size > 8 * 1024 * 1024)
  )
    throw Error('请选择 8 MB 以内的 JPG、PNG 或 WebP 照片。');
  const image = source instanceof File ? await createImageBitmap(source) : source;
  try {
    const w = image instanceof HTMLVideoElement ? image.videoWidth : image.width;
    const h = image instanceof HTMLVideoElement ? image.videoHeight : image.height;
    if (w * h > 32000000 || Math.min(w, h) < 96)
      throw Error('请使用短边至少 96 像素且总像素不超过 3200 万的照片。');
    const canvas = document.createElement('canvas');
    const scale = Math.min(1280 / Math.max(w, h), 1);
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    if (image instanceof ImageBitmap) image.close();
  }
}

async function barcode(canvas: HTMLCanvasElement) {
  const { readCode } = await import('./readCode');
  return readCode(canvas);
}

export async function vector(canvas: HTMLCanvasElement) {
  const model = await visionClient<number[]>('image');
  try {
    const values = await model.process(canvas);
    if (values?.length !== 1024 || !values.every(Number.isFinite)) throw Error('请检查本机图像匹配模型。');
    const peak = values.reduce((n, x) => Math.max(n, Math.abs(x)), 0);
    if (!peak) throw Error('请重选清晰的商品照片。');
    const bytes = Int8Array.from(values, (x) => Math.round((x * 127) / peak));
    return btoa(String.fromCharCode(...new Uint8Array(bytes.buffer)));
  } finally {
    model.close();
  }
}

function unpack(s: string) {
  return new Int8Array(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer);
}
function cosine(a: Int8Array, b: Int8Array) {
  let dot = 0,
    x = 0,
    y = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    x += a[i] * a[i];
    y += b[i] * b[i];
  }
  return dot / Math.sqrt(x * y);
}
function oneTone(canvas: HTMLCanvasElement) {
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
  let sum = 0,
    square = 0,
    n = 0;
  for (let i = 0; i < data.length; i += 124) {
    const l = (data[i] + 2 * data[i + 1] + data[i + 2]) / 4;
    sum += l;
    square += l * l;
    n++;
  }
  return square / n - (sum / n) ** 2 < 85;
}

export async function recognize(
  canvas: HTMLCanvasElement,
  catalog: VisualCatalog,
  onlyCode: boolean
): Promise<Result> {
  const none = (hint: string) => ({ items: [], hint });
  if (oneTone(canvas)) return none('画面太暗或细节不足，请重新取景。');
  const decoded = await barcode(canvas);
  if (decoded) {
    const items = catalog.items.filter((i) => i.barcode === decoded || (!i.barcode && i.sku === decoded));
    return items.length
      ? { items, hint: '条码已识别，请核对商品。' }
      : none('条码不在本店目录中。请核对店铺或手动选款。');
  }
  if (onlyCode) return none('没有读到条码，请对准完整条纹，避开强光。');
  if (catalog.model !== visionModel) return none('识别模型已更新，请刷新页面。');
  if (!catalog.items.some((item) => item.vectors.length))
    return none('本店尚未登记商品参考图，请扫描条码或直接选款。');
  const query = unpack(await vector(canvas));
  const ranked = catalog.items
    .map((item) => ({ item, score: Math.max(0, ...item.vectors.map((s) => cosine(query, unpack(s)))) }))
    .sort((a, b) => b.score - a.score)
    .filter((x) => x.score >= 0.65);
  if (!ranked.length || ranked[0].score < 0.73)
    return none('没有把握识别这件商品。请换个角度、扫描条码或手动选款。');
  const close = ranked.slice(0, 3).filter((r) => ranked[0].score - r.score < 0.09);
  return {
    hint:
      close.length > 1 || ranked[0].score < 0.82
        ? '外观比较接近，请手动核对款式。'
        : '找到相似款，请核对品名和型号。',
    items: close.map((x) => x.item),
  };
}
