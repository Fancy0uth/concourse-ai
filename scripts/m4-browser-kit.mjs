import { chromium } from 'playwright';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { chrome } from './test-server.mjs';
import assert from 'node:assert/strict';
import { lab } from './m4-lab-kit.mjs';

export const btn = (ctx, name) => ctx.getByRole('button', { name, exact: typeof name === 'string' });
export const click = (ctx, name) => btn(ctx, name).click();
export const has = (ctx, text) =>
  ctx
    .getByText(text, { exact: typeof text === 'string' })
    .first()
    .waitFor();
const safe = (value) => value.replace(/[A-Za-z0-9_-]{23,}/g, '***').replaceAll(/#join=\S+/g, '#join=***');
export async function capture(p, file, { fullPage = false, ...extra } = {}) {
  const dir = process.env.LIVEX_EVIDENCE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await p.evaluate(() => document.fonts.ready);
  await p.screenshot({ animations: 'disabled', fullPage, path: join(dir, file + '.png'), ...extra });
}
export async function noOverflow(p, which) {
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert(overflow <= 2, which + ' has ' + overflow + 'px horizontal overflow');
}
export async function navigate(p, path) {
  if (await btn(p, '打开导航').isVisible()) await click(p, '打开导航');
  await p.locator('nav a[href="#' + path + '"]').click();
  await p.locator('nav a[aria-current="page"][href="#' + path + '"]').waitFor({ state: 'attached' });
  await p.locator('.lx-area-body h1').waitFor();
}
export async function browserLab(fn, { issues = false, permissions = [], args = [], ...options } = {}) {
  const f = await lab({ issues, ...options });
  const faults = [];
  const pages = new Map();
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: chrome,
      args: ['--autoplay-policy=no-user-gesture-required', ...args],
    });
    async function page(name, width = 1440, height = 950, options = {}) {
      const p = await browser.newPage({
        viewport: { width, height },
        locale: 'zh-CN',
        permissions,
        ...options,
      });
      p.setDefaultTimeout(11500);
      p.on('pageerror', (e) => faults.push(safe(name + ' ' + e.message)));
      p.on('console', (msg) => {
        if (msg.type() !== 'error' || msg.text().startsWith('Failed to load resource:')) return;
        // Emscripten sends this specific CPU banner to stderr on startup.
        if (msg.text().trim() === 'INFO: Created TensorFlow Lite XNNPACK delegate for CPU.') return;
        faults.push(safe(name + ' ' + msg.text().slice(0, 210)));
      });
      p.on('response', (r) => {
        if (r.status() >= 500) faults.push(safe(name + ' ' + r.status() + ' ' + new URL(r.url()).pathname));
      });
      pages.set(name, p);
      return p;
    }
    await fn({ f, page, browser, faults });
    assert.deepEqual(faults, []);
  } catch (e) {
    for (const [name, p] of [...pages.entries()]
      .reverse()
      .filter(([, page]) => !page.isClosed())
      .slice(0, 5)) {
      if (p.isClosed()) continue;
      const visible = await p
        .locator('body')
        .innerText({ timeout: 800 })
        .catch(() => '');
      console.error(name, safe(visible.slice(-415)));
    }
    throw new Error(safe(String(e.stack || e) + '\n' + faults.join('\n')));
  } finally {
    await browser?.close();
    await f.close();
  }
}
export async function joinRole(admin, page, role, name) {
  await navigate(admin, 'members');
  await click(admin, '邀请成员');
  await admin.locator('select[name=role]').selectOption(role);
  await click(admin, '生成邀请链接');
  const invite = await admin.locator('dialog textarea[readonly]').inputValue();
  await click(admin, '关闭弹窗');
  const p = await page(role);
  await p.goto(invite);
  await p.fill('input[name=name]', name);
  await p.fill('input[name=login]', 'lx-' + role);
  await p.fill('input[name=password]', 'Studio-' + randomUUID());
  await click(p, '接受邀请');
  await p.locator('.lx-area-body h1').waitFor();
  assert(!p.url().includes('join='));
  return p;
}
