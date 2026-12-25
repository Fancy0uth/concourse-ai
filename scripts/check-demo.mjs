/** Smoke test for the separate local demo only. Does not use a camera or a microphone. */
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { chrome, runtime } from './test-server.mjs';

const base = 'http://127.0.0.1:3111';
const marker = join(runtime, 'pilot-data', '.local-demo');
const running = await readFile(marker, 'utf8').catch(() => '');
assert.match(running, /^running [a-f0-9-]{36}$/, '请先运行 npm run demo，等示例手册导入完成。');
assert.ok(process.env.LIVEX_EVIDENCE, '请设置 LIVEX_EVIDENCE 作为本地验收目录。');
const folder = resolve(process.env.LIVEX_EVIDENCE);
await mkdir(folder, { recursive: true });
async function api(path, body) {
  const res = await fetch(base + '/api/' + path, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(16000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal(res.status, 200, path);
  return res.json();
}
const status = await api('media/status');
for (const name of ['ready', 'video', 'embeddings', 'ocr', 'speech', 'translation', 'englishAsr', 'face']) {
  assert.ok(status[name], name);
}
const engines = status.engines.map(e => e.id).sort();
assert.ok(engines.includes('lam_audio'));
console.log('Demo engines', engines);
const docs = (await api('bootstrap')).knowledgeBase.filter(d => d.title === 'T2 旅客服务手册');
assert.equal(docs.length, 1, '示例手册应当只发布一次');
assert.deepEqual(docs[0].ocrPages, [4]);
assert.equal(docs[0].index, 'hybrid');
assert.equal(docs[0].pageCount, 4);
const examples = [
  ['行李寄存处几点关门？', '晚上十点'],
  ['雨伞借还柜的解锁口令是什么？', '蓝鲸七号'],
  ['失物招领处在哪里？', '雪松二九'],
  ['宠物托运柜台在哪里？', '东区四号厅'],
];
const pages = [];
for (const [index, [query, expected]] of examples.entries()) {
  const { hits, answer } = await api('kb/search', { query, venue: 'T2' });
  assert.equal(hits[0]?.page, index + 1);
  assert.equal(hits[0]?.id, docs[0].id);
  assert.equal(hits[0]?.method, 'hybrid');
  assert.ok(answer.includes(expected), answer);
  assert.equal(Boolean(hits[0].ocr), index === 3);
  pages.push({ query, answer, page: index + 1, ocr: index === 3, method: hits[0].method });
  console.log('Page', index + 1, answer.replaceAll('\n', ' / '));
}

const browser = await chromium.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, permissions: [] });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.setDefaultTimeout(16000);
const button = name => page.getByRole('button', { name, exact: true });
const capture = name => page.screenshot({ path: join(folder, name + '.png') });
try {
  // Observe the page's actual playout element. The analyser has no output sink.
  await page.addInitScript(() => {
    window.Audio = class extends Audio {
      constructor(...args) {
        super(...args);
        this.addEventListener('playing', () => {
          if (!this.srcObject?.getAudioTracks().length) return;
          const context = new AudioContext();
          const analyser = context.createAnalyser();
          context.createMediaStreamSource(this.srcObject).connect(analyser);
          const data = new Float32Array(analyser.fftSize);
          void context.resume();
          window.readPeak = () => {
            if (this.muted || this.paused || !this.srcObject) return 0;
            analyser.getFloatTimeDomainData(data);
            return Math.max(...data, -Math.min(...data));
          };
        }, { once: true });
      }
    };
  });
  await page.goto(base + '/?kiosk');
  await button('连接数字人').click();
  const stats = page.getByTestId('rtc-stats');
  await stats.getByText(/已解码/).waitFor();
  const ui = [];
  for (const [q, pattern, file, hint] of [
    [examples[1][0], /蓝鲸七号[\s\S]*来源《T2 旅客服务手册》.*第 2 页/, 'pilot-pdf', '手册 · 借伞口令'],
    [examples[3][0], /东区四号厅[\s\S]*第 4 页.*扫描识别/, 'pilot-ocr', '手册 · 宠物托运'],
    ['咖啡店在哪里？', /星巴克[\s\S]*从大屏出发/, 'pilot-cafe'],
  ]) {
    const frames = await page.locator('video').evaluateAll(items =>
      Math.max(...items.map(v => v.getVideoPlaybackQuality().totalVideoFrames)));
    if (hint) await button(hint).click();
    else {
      await page.getByPlaceholder(/输入目的地/).fill(q);
      await button('发送').click();
    }
    const result = page.getByText(pattern).first();
    await result.waitFor();
    await button('停止播报').waitFor();
    const peak = await page.waitForFunction(() => {
      const value = window.readPeak?.();
      return value >= 0.012 && value;
    });
    await page.waitForFunction(previous => [...document.querySelectorAll('video')].some(v =>
      v.videoWidth === 480 && v.videoHeight === 620 && !v.paused &&
      v.getVideoPlaybackQuality().totalVideoFrames > previous + 5), frames);
    const state = await stats.innerText();
    console.log(file, state.replaceAll('\n', ' '), 'audio peak', await peak.jsonValue());
    ui.push({ q, text: (await result.innerText()).slice(0, 255), state, peak: await peak.jsonValue() });
    await capture(file);
    await button('停止播报').click();
    await button('停止播报').waitFor({ state: 'hidden' });
  }
  await button('结束并清屏').click();
  await button('连接数字人').waitFor();
  assert.equal(await page.getByText(/蓝鲸七号|东区四号厅/).count(), 0);
  await capture('pilot-start');
  const sizes = [];
  for (const [width, height, device] of [
    [1440, 900, 'Halo 全息舱'], [1080, 1920, 'Gateway 7ft'], [1280, 800, 'Portal 32"'],
    [768, 1024, 'Portal 32"'], [390, 844, 'Portal 32"'], [360, 800, 'Portal 32"'],
  ]) {
    await page.setViewportSize({ width, height });
    await button(device).click();
    await button('手册 · 借伞口令').waitFor();
    await page.waitForTimeout(360);
    const probe = await page.evaluate(() => {
      const actions = [...document.querySelectorAll('button')].filter(el => el.textContent.includes('手册 · '));
      return {
        width: innerWidth, height: innerHeight, overflow: document.documentElement.scrollWidth - innerWidth,
        hints: actions.map(el => {
          const box = el.getBoundingClientRect();
          return { width: box.width, height: box.height, inside: box.left >= 0 && box.right <= innerWidth + 1 };
        }),
      };
    });
    assert.equal(probe.overflow, 0);
    assert.equal(probe.hints.length, 2);
    assert.ok(probe.hints.every(box => box.inside && box.height >= 36));
    sizes.push(probe);
  }
  assert.deepEqual(errors, []);
  const output = { timestamp: new Date().toISOString(), browser: browser.version(), engines, manual: docs[0].title, pages, ui, sizes };
  await writeFile(join(folder, 'pilot-results.json'), JSON.stringify(output, null, 2));
  console.log('Demo passed', browser.version(), sizes.map(r => r.width));
} catch (error) {
  await capture('failed-pilot');
  throw error;
} finally {
  await browser.close();
}
