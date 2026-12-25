import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { readFile, writeFile, stat } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { chrome } from './test-server.mjs';
import { qualityMetrics, normalized } from './quality-metrics.mjs';

assert(process.env.LIVEX_EVIDENCE);
const dir = resolve(process.env.LIVEX_EVIDENCE);
const { receipt, records } = await qualityMetrics(dir);
assert.deepEqual(receipt, JSON.parse(await readFile(join(dir, 'quality.json'), 'utf8')));
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const widths = [320, 390, 768, 1024, 1440];
const proof = { widths, clips: [], outbound: [], overflow: [], broken: [], files: 0 };
try {
  const page = await browser.newPage({ locale: 'zh-CN' });
  page.on('pageerror', (e) => proof.broken.push(e.name));
  await page.route('**/*', (route) => {
    if (route.request().url().startsWith('file:')) return route.continue();
    proof.outbound.push('unexpected request');
    return route.abort();
  });
  await page.goto(pathToFileURL(join(dir, 'quality.html')).href);
  const refs = await page.evaluate(async () => {
    await Promise.all([...document.images].map((image) => image.decode()));
    const files = [];
    for (const a of document.links) {
      if (a.hash && !document.getElementById(a.hash.slice(1))) throw Error('Missing section');
      if (!a.hash && a.protocol === 'file:') files.push(a.href);
      if (!['file:', 'https:'].includes(a.protocol)) throw Error('Unexpected reference');
    }
    return [...new Set(files)];
  });
  for (const url of refs) {
    const path = fileURLToPath(url),
      r = relative(dir, path);
    assert(!r.startsWith('..') && !isAbsolute(r) && (await stat(path)).size > 0);
    proof.files++;
  }
  for (const [section, filename] of [
    ['speech', 'station.html'],
    ['host', 'receiver.html'],
    ['wear', 'motion.html'],
  ]) {
    const available = await stat(join(dir, filename)).then(
      async () => section !== 'host' || !!(await stat(join(dir, 'receiver-browser.json')).catch(() => null)),
      () => false
    );
    assert.equal(
      await page.locator('#' + section + ' a[href="./' + filename + '"]').count(),
      Number(available)
    );
  }
  const grouped = records['asr-public'].summary.byReference;
  const speechText = await page.locator('#speech').innerText();
  assert(speechText.includes(grouped.n + ' 条不同的标准化文稿'));
  for (const key of ['primary', 'visitor'])
    assert(speechText.includes((100 * grouped[key]).toFixed(3) + '%'));
  if (receipt.stream) {
    const speech = await page.getByRole('table', { name: '本机语音链路', exact: true }).innerText();
    for (const v of Object.values(receipt.stream)) {
      assert(speech.includes(v.errors + ' / ' + v.chars));
      assert(speech.includes([v.vad, v.silence, v.gap].join(' / ')));
    }
  }
  if (receipt.retry) {
    const retry = await page.getByRole('table', { name: '重说门号', exact: true }).innerText();
    for (const v of receipt.retry) {
      assert(retry.includes(v.recoveredAfterPrompt + ' / ' + v.promptedToPause));
      assert(retry.includes(v.wrongRoute + ' / ' + v.other));
    }
  }
  await page.locator('#speech summary').click();
  const samples = await page
    .locator('table[aria-label="示例"] tbody tr')
    .evaluateAll((nodes) => nodes.map((row) => [row.cells[1].textContent, row.cells[2].textContent]));
  assert(
    samples.length && samples.every(([a, b]) => normalized(a) !== normalized(b)),
    JSON.stringify(samples)
  );
  const text = await page.locator('body').textContent();
  assert(!/undefined|NaN|�|null 毫秒/.test(text));
  assert(text.includes('实测 2.6'));
  if (records['chart-public'].outerwear) assert(text.includes('18 档、54 项测量值'));
  for (const [engine, check] of [
    ['LAM', receipt.browserGate],
    ['LiteAvatar', receipt.browserGateLite],
  ]) {
    const details = await page.getByRole('table', { name: engine + ' 大屏', exact: true }).innerText();
    assert(details.includes(check.exact + ' / ' + check.n + ' 原始整句一致'));
    assert(details.includes(check.equivalent + ' / ' + check.n + ' 门号等价整句一致'));
    assert(details.includes(check.navigated + ' 次补 B 后导航'));
    assert(details.includes(check.preserved + ' 次补 A 后保留原路线'));
    assert(details.includes(check.letters.direct + ' / ' + check.letters.requested + ' 次补 B 后导航'));
    assert(
      details.includes(check.letters.wrongRoute + ' / ' + check.letters.other + ' 次补 A 或否认后误导航')
    );
    assert(details.includes(check.letters.understoodA + ' / 6 次提示 A12'));
    assert(details.includes(check.letters.refused + ' / 6 次否认后保留原路线'));
    assert(details.includes(check.direct + ' / ' + check.requested + ' 直接导航'));
    assert(details.includes(check.wrongRoute + ' / ' + check.other + ' 误导航'));
    assert(details.includes(check.audioP95 + ' 毫秒（P95）'));
    assert(details.includes(check.reviews + ' 次暂缓提交'));
    assert(details.includes(check.directP95 + ' 毫秒（P95）'));
    if (check.promptP95 !== null) assert(details.includes(check.promptP95 + ' 毫秒（P95）'));
    assert(details.includes(check.refusalsKept + ' / ' + check.refusals + ' 否定请求'));
  }
  const move = records['fitting-motion'];
  const seam = page.getByRole('table', { name: '试穿补边', exact: true });
  const pairs = [
    (m) => m.shirtPixels - m.shirtHidden,
    (m) => m.shirtPixels - m.coatHidden,
    (m) => m.armHidden,
    (m) => m.shirtBeyond,
    (m) => m.coatBeyond,
  ];
  for (const [i, measure] of pairs.entries()) {
    const cells = await seam.locator('tbody tr').nth(i).locator('td').allTextContents();
    assert.deepEqual(
      cells.slice(-2),
      [move.meshOnly, move.current].map((m) => String(measure(m)))
    );
  }
  for (const k of ['visitor', 'primary']) {
    assert(text.includes((receipt.people[k].cer * 100).toFixed(3) + '%'));
    assert(text.includes(receipt.synthetic[k].equivalent + ' / 216'));
  }
  for (const width of widths) {
    await page.setViewportSize({ width, height: width >= 800 ? 960 : 842 });
    await page.evaluate(() => {
      document.querySelectorAll('details').forEach((d) => (d.open = true));
      window.scrollTo(0, 0);
    });
    const extra = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (extra > 1) proof.overflow.push({ width, extra });
    if (width === 390 || width === 1440)
      await page.screenshot({ path: join(dir, 'quality-' + width + '.png') });
  }
  for (const key of ['speech', 'host', 'wear', 'services']) {
    await page.locator('nav a[href="#' + key + '"]').click();
    assert(page.url().endsWith('#' + key));
  }
  await page.locator('nav a[href="#host"]').click();
  assert.equal(await page.locator('video').count(), 2);
  for (const v of await page.locator('video').all()) {
    const data = await v.evaluate(async (node) => {
      node.muted = true;
      node.currentTime = 0.8;
      await node.play();
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Decode timeout')), 8000);
        node.ontimeupdate = () => {
          if (node.currentTime > 1.13 && node.readyState >= 2) {
            clearTimeout(timer);
            resolve();
          }
        };
      });
      node.pause();
      return {
        duration: node.duration,
        width: node.videoWidth,
        height: node.videoHeight,
        decoded: node.getVideoPlaybackQuality().totalVideoFrames,
      };
    });
    assert(
      data.width === 960 &&
        data.height === 660 &&
        data.decoded > 0 &&
        Math.abs(data.duration - receipt.seconds) < 0.15
    );
    proof.clips.push(data);
  }
  await page.screenshot({ path: join(dir, 'quality-videos.png') });
  assert.deepEqual(proof.overflow, []);
  assert.deepEqual(proof.broken, []);
  assert.deepEqual(proof.outbound, []);
  await writeFile(join(dir, 'quality-browser.json'), JSON.stringify(proof, null, 2) + '\n');
  console.log(
    'Checked offline scores, charts, playback, sections, responsive widths and local files',
    proof.files
  );
} finally {
  await browser.close();
}
