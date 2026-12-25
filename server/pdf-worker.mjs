import { parentPort, workerData } from 'node:worker_threads';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { getDocument, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createCanvas } from '@napi-rs/canvas';

// Resolve CMaps and fonts relative to the same PDF.js installation as the parser.
const pdfPackage = import.meta.resolve('pdfjs-dist/package.json');
const asset = name => fileURLToPath(new URL(name + '/', pdfPackage)).replaceAll('\\', '/');

function getLines(items) {
  const lines = [];
  let line = '', lastX = 0, lastY = null, lastHeight = 0;
  const flush = () => {
    const part = line.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/ +/g, ' ').trim();
    if (part) lines.push(part);
    line = '';
  };
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    const [, , , , x, y] = item.transform;
    if (lastY !== null && Math.abs(y - lastY) > Math.max(3, lastHeight * 0.6)) flush();
    if (line && x - lastX > Math.max(1, lastHeight * 0.22)) line += ' ';
    line += item.str;
    lastX = x + item.width;
    lastY = y;
    lastHeight = item.height;
    if (item.hasEOL) flush();
  }
  flush();
  return lines.join('\n');
}

async function recognize(page) {
  const original = page.getViewport({ scale: 1 });
  const longest = Math.max(original.width, original.height);
  if (!Number.isFinite(longest) || longest <= 0) throw Error('Invalid page dimensions');
  const viewport = page.getViewport({ scale: 1700 / longest });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const context = canvas.getContext('2d');
  try {
    await page.render({ canvas, canvasContext: context, viewport, background: 'white' }).promise;
    const buffer = Uint8Array.from(canvas.toBuffer('image/jpeg', 92)).buffer;
    // Wait for one reply before rendering the next page to bound memory.
    const result = once(parentPort, 'message');
    parentPort.postMessage({ buffer }, [buffer]);
    return (await result)[0];
  } finally {
    canvas.width = canvas.height = 1;
  }
}

const task = getDocument({
  data: new Uint8Array(workerData.raw), isEvalSupported: false, useSystemFonts: false,
  disableFontFace: true, stopAtErrors: true, verbosity: VerbosityLevel.ERRORS,
  cMapUrl: asset('cmaps'), cMapPacked: true, standardFontDataUrl: asset('standard_fonts'),
  wasmUrl: asset('wasm'), maxImageSize: 14000000,
});
try {
  const doc = await task.promise;
  if (doc.numPages > 160) throw new Error('size');
  const pages = [];
  const ocrPages = [], reviewPages = [];
  let count = 0;
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const { items } = await page.getTextContent();
    let text = getLines(items);
    if (workerData.ocr && !/\p{L}/u.test(text)) {
      const result = await recognize(page).catch(() => ({ text: '', uncertain: true }));
      if (result.uncertain) reviewPages.push(i);
      if (result.text && /\p{L}/u.test(result.text)) {
        text = result.text;
        ocrPages.push(i);
      }
    }
    count += text.length;
    if (count > 220000) throw new Error('size');
    pages.push(text);
    page.cleanup();
  }
  if (!pages.some(p => /[\p{L}\p{N}]/u.test(p))) throw new Error('scan');
  parentPort.postMessage({ pages, ocrPages, reviewPages });
} catch (e) {
  const error = e.name === 'PasswordException' ? '文档已加密，请在本地解密后重试。'
    : e.message === 'size' ? '请将文档拆分为 160 页和 22 万字以内的小文件。'
    : e.message === 'scan' ? '没有可提取的文字。请检查页面清晰度或启动本地 OCR 后重试。' : 'PDF 文件损坏或格式不受支持。';
  parentPort.postMessage({ error });
} finally {
  await task.destroy();
}
