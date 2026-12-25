import {
  BinaryBitmap,
  HybridBinarizer,
  RGBLuminanceSource,
  DecodeHintType,
  BarcodeFormat,
} from '@zxing/library';
import MultiFormatOneDReader from '@zxing/library/esm/core/oned/MultiFormatOneDReader';

export function readCode(canvas: HTMLCanvasElement) {
  const { width: w, height: h } = canvas;
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, w, h);
  const pixels = new Uint8ClampedArray(w * h);
  for (let i = 0; i < pixels.length; i++)
    pixels[i] = (data[4 * i] + 2 * data[4 * i + 1] + data[4 * i + 2]) >> 2;
  const hints = new Map<DecodeHintType, unknown>([
    [DecodeHintType.TRY_HARDER, true],
    [
      DecodeHintType.POSSIBLE_FORMATS,
      [
        BarcodeFormat.EAN_13,
        BarcodeFormat.EAN_8,
        BarcodeFormat.UPC_A,
        BarcodeFormat.CODE_128,
        BarcodeFormat.ITF,
      ],
    ],
  ]);
  const reader = new MultiFormatOneDReader(hints);
  for (const rotate of [false, true]) {
    const bytes = rotate ? new Uint8ClampedArray(pixels.length) : pixels;
    if (rotate)
      for (let i = 0; i < bytes.length; i++) bytes[(i % w) * h + (h - 1 - Math.floor(i / w))] = pixels[i];
    const source = new RGBLuminanceSource(bytes, rotate ? h : w, rotate ? w : h);
    try {
      const value = reader.decode(new BinaryBitmap(new HybridBinarizer(source)), hints).getText();
      if (/^[\w-]{3,64}$/.test(value)) return value;
    } catch {
      /* a photo need not contain a barcode */
    } finally {
      reader.reset();
    }
  }
}
