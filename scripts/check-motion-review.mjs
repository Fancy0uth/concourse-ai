import assert from 'node:assert/strict';
import { readFile, writeFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { chromium } from 'playwright';
import { chrome } from './test-server.mjs';
import { buildReplay } from './motion-review.mjs';
assert(process.env.LIVEX_EVIDENCE);
const dir = resolve(process.env.LIVEX_EVIDENCE),
  file = pathToFileURL(join(dir, 'motion.html')).href;
const info = await buildReplay(dir, true);
const proof = { widths: [], outbound: 0, errors: [], broken: [], files: 0, checked: [], links: 0 };
const browser = await chromium.launch({ headless: true, executablePath: chrome });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  page.setDefaultTimeout(5200);
  page.on('pageerror', (e) => proof.errors.push(e.name + ': ' + e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') proof.errors.push(msg.text().slice(0, 125));
  });
  await page.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith('file:')) {
      const rel = relative(dir, fileURLToPath(u));
      if (!isAbsolute(rel) && !rel.startsWith('..')) return route.continue();
    }
    proof.outbound++;
    return route.abort();
  });
  const loaded = async (i, view) =>
    page.waitForFunction(
      ([n, key]) => {
        const s = document.getElementById('stage');
        return (
          document.getElementById('busy').hidden &&
          s.dataset.frame === String(n) &&
          (!key || s.dataset.view === key)
        );
      },
      [i, view]
    );
  const key = async (group, id) => page.locator('#' + group + ' [data-value="' + id + '"]').click();
  async function fit(width) {
    const over = await page.evaluate(() => [
      document.documentElement.scrollWidth - window.innerWidth,
      ...Array.from(document.querySelectorAll('button:not(:disabled),select,figcaption,.bar,.tools'))
        .filter((e) => e.getBoundingClientRect().width)
        .map((e) => {
          const r = e.getBoundingClientRect();
          return Math.round(Math.max(r.right - window.innerWidth, -r.left));
        }),
    ]);
    assert(Math.max(...over) < 2, 'Overflow ' + width + ' ' + Math.max(...over));
  }
  for (const width of [1440, 1024, 768, 390, 360, 320]) {
    await page.setViewportSize({ width, height: width <= 390 ? 844 : 960 });
    await page.goto(file);
    const mode = width <= 640 ? 'wipe' : 'pair';
    await loaded(6, '0-old-' + mode + '-focus');
    await fit(width);
    if (width === 1440 || width === 390)
      await page.screenshot({ path: join(dir, 'motion-' + width + '.png'), fullPage: true });
    await page.locator('[data-at="23"]').click();
    await key('product', '1');
    await loaded(23, '1-old-' + mode + '-focus');
    if (!info.steps[23].old[1]) assert(await page.locator('#leftFlag').isVisible());
    await fit(width);
    await key('layout', 'wipe');
    const r = page.locator('#reveal');
    await r.focus();
    await r.press('ArrowRight');
    assert.equal(await r.inputValue(), '51');
    assert.equal(await page.locator('#stage').evaluate((e) => e.style.getPropertyValue('--cut')), '49%');
    await page.locator('#reference').selectOption('mesh');
    await loaded(23, '1-mesh-wipe-focus');
    await key('product', '2');
    await loaded(23, '2-old-wipe-focus');
    assert(await page.locator('#reference option[value=mesh]').isDisabled());
    await key('zoom', 'full');
    await key('layout', 'pair');
    await loaded(23, '2-old-pair-full');
    await fit(width);
    await page.locator('#reference').selectOption('source');
    await loaded(23, '2-source-pair-full');
    await page.locator('#prev').click();
    await loaded(22);
    await page.locator('#next').click();
    await loaded(23);
    await page.locator('#seek').press('Home');
    await loaded(0);
    assert(await page.locator('#prev').isDisabled());
    assert(!(await page.locator('#leftFlag').isVisible()));
    assert(await page.locator('#rightFlag').isVisible());
    await page.locator('#seek').press('End');
    await loaded(64);
    assert(await page.locator('#next').isDisabled());
    await page.locator('#speed').selectOption('1.5');
    await page.locator('#play').click();
    await page.waitForFunction(() => {
      const n = +document.querySelector('#stage').dataset.frame;
      return n > 0 && n < 64;
    });
    await page.locator('#play').click();
    assert.equal((await page.locator('#play').innerText()).trim(), '播放');
    await page.waitForTimeout(110);
    const tick = await page.locator('#stage').getAttribute('data-frame');
    await page.waitForTimeout(240);
    assert.equal(await page.locator('#stage').getAttribute('data-frame'), tick);
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('ArrowLeft');
    await loaded(+tick - 1);
    proof.widths.push(width);
  }
  const list = info.steps.flatMap((x) => x.names.map((f) => f.name));
  for (let i = 0; i < list.length; i += 30) {
    const problem = await page.evaluate(
      async (batch) => {
        const failed = [];
        await Promise.all(
          batch.map(async (name) => {
            const img = new Image();
            img.src = './motion-frames/' + name;
            try {
              await img.decode();
              if (img.naturalWidth !== 432 || img.naturalHeight !== 768) failed.push(name);
            } catch {
              failed.push(name);
            }
          })
        );
        return failed;
      },
      list.slice(i, i + 30)
    );
    proof.broken.push(...problem);
  }
  proof.files = list.length;
  proof.checked = [
    'first-frame',
    'last-frame',
    'keyboard',
    'seek',
    'play-pause',
    'speed',
    'labels',
    'overlay',
    '3 garments',
    '3 comparisons',
    'full body',
    'local detail',
    'resize',
    'image decode',
  ];
  {
    for (const href of await page.locator('a').evaluateAll((links) => links.map((a) => a.href))) {
      if (href.startsWith('https:')) continue;
      const target = fileURLToPath(href);
      assert((await stat(target)).isFile());
      const anchor = new URL(href).hash;
      if (anchor) assert((await readFile(target, 'utf8')).includes('id="' + anchor.slice(1) + '"'));
      proof.links++;
    }
    const nav = ['quality.html', 'station.html', 'index.html'].filter((n) => existsSync(join(dir, n)));
    assert.equal(proof.links, 2 + nav.length);
  }
  assert.deepEqual(proof.errors, []);
  assert.deepEqual(proof.broken, []);
  assert.equal(proof.outbound, 0);
  await writeFile(join(dir, 'motion-browser.json'), JSON.stringify(proof, null, 2) + '\n');
  console.log(proof);
} catch (e) {
  console.error(proof.widths, proof.errors.slice(0, 2));
  throw e;
} finally {
  await browser.close();
}
