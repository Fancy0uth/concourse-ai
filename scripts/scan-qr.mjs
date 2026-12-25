import assert from 'node:assert/strict';
import { QRCodeReader, RGBLuminanceSource, BinaryBitmap, HybridBinarizer, DecodeHintType } from '@zxing/library';

/** Decode the rendered pixels of the actual on-screen code, not the SVG's attributes. */
export async function scanCode(page, label, link) {
  const png = await page.getByLabel(label, { exact: true }).screenshot({ animations: 'disabled' });
  const { data, width, height } = await page.evaluate(async image => {
    const canvas = document.createElement('canvas');
    const img = new Image();
    img.src = 'data:image/png;base64,' + image;
    await img.decode();
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const luminance = [];
    for (let i = 0; i < data.length; i += 4) luminance.push((data[i] + 2 * data[i+1] + data[i+2]) >> 2);
    return { data: luminance, width: canvas.width, height: canvas.height };
  }, png.toString('base64'));
  const bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(Uint8ClampedArray.from(data), width, height)));
  const reader = new QRCodeReader();
  let decoded;
  try {
    decoded = reader.decode(bitmap, new Map([[DecodeHintType.TRY_HARDER, true]])).getText();
  } catch {
    // A locator screenshot is axis-aligned and already cropped. ZXing also
    // supports decoding that format directly without guessing finder points.
    decoded = reader.decode(bitmap, new Map([[DecodeHintType.PURE_BARCODE, true]])).getText();
    console.log('Used aligned pixel decoder for', label);
  }
  const href = typeof link === 'string'
    ? await page.getByText(link, { exact: true }).getAttribute('href')
    : await link.getAttribute('href');
  const target = new URL(href, page.url());
  assert.ok(decoded === target.href && target.origin === new URL(page.url()).origin, label + ' target mismatch');
  console.log('QR decoded', label.split(' ')[0], width, height);
  return decoded;
}
