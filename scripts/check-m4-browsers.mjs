// Keep the display in Chrome. Each receiver gets a new browser context and
// isolated trial with no access to a live site, phone, guest or merchant.
import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { firefox, webkit } from 'playwright';
import { browserLab, click, has, capture, noOverflow } from './m4-browser-kit.mjs';
import { endpointMap } from './m4-lab-kit.mjs';
import { scanCode } from './scan-qr.mjs';

const evidence = process.env.LIVEX_EVIDENCE;
const requested = new Set(process.argv.slice(2));
const available = new Map([
  ['webkit', webkit],
  ['firefox', firefox],
]);
if ([...requested].some((key) => !available.has(key))) throw Error('Choose webkit or firefox');
const report = { started: new Date().toISOString(), clients: [], platform: process.platform };
const save = async () => {
  if (!evidence) return;
  await mkdir(evidence, { recursive: true });
  const path = join(evidence, requested.size ? 'browsers-subset.json' : 'browsers.json');
  await writeFile(path, JSON.stringify(report, null, 2));
};
await save();

await browserLab(async ({ f, page, browser: display }) => {
  report.display = 'Chromium ' + display.version();
  for (const [name, type] of available) {
    if (requested.size && !requested.has(name)) continue;
    const admin = f.client();
    await admin.request('trial', {});
    const { kiosk, app } = endpointMap(await admin.request('studio'));
    const link = (entry) => f.origin + '/p/' + entry.token;
    const k = await page(name + '-display', 1440, 1024);
    const browser = await type.launch({ headless: true });
    const errors = [];
    const outcome = { engine: name, version: browser.version(), checks: [] };
    report.clients.push(outcome);
    const tab = async () => {
      const p = await browser.newPage({
        viewport: { width: 390, height: 844 },
        locale: 'zh-CN',
        hasTouch: true,
        ...(type === webkit ? { isMobile: true } : {}),
      });
      p.setDefaultTimeout(15500);
      p.on('pageerror', (e) => errors.push(e.name));
      p.on('response', (r) => {
        if (r.status() >= 500) errors.push('HTTP ' + r.status());
      });
      await p.route(/^https?:/, (r) => {
        if (new URL(r.request().url()).origin === f.origin) return r.continue();
        errors.push('unexpected origin');
        return r.abort();
      });
      return p;
    };
    const checked = async (key) => {
      assert.deepEqual(errors, []);
      outcome.checks.push(key);
      await save();
      console.log(name, key, 'passed');
    };
    try {
      const m = await tab(),
        b = await tab();
      await k.goto(link(kiosk));
      await k.getByText('B12 路线 + 42 码库存').click();
      await k.getByLabel('当前任务').getByText('余 3', { exact: true }).waitFor();
      await k.getByText('生成接力码').click();
      const claim = await scanCode(k, '路线接力二维码', '新标签页独立打开');
      assert(claim.startsWith(link(kiosk)));
      await m.goto(claim);
      const task = m.getByLabel('当前任务');
      await task.getByText(/B12/).first().waitFor();
      await k.getByLabel('当前任务').waitFor({ state: 'detached' });
      await b.goto(claim);
      await has(b, /已失效/);
      assert(!(await b.getByLabel('当前任务').count()));
      await m.reload();
      await task.getByText(/B12/).first().waitFor();
      const input = m.getByLabel('手机追问');
      await input.fill('附近有咖啡店吗？');
      await input.press('Enter');
      await task
        .getByText(/星巴克/)
        .first()
        .waitFor();
      await task.getByText('余 3', { exact: true }).waitFor();
      const map = m.getByLabel('室内导航');
      const scene = map.locator('canvas[aria-label="T2 三维路网"]');
      const flat = map.locator('svg[viewBox="0 0 100 95"]');
      await map.getByRole('button', { name: '全部', exact: true }).waitFor();
      await scene
        .or(map.getByText(/不支持 WebGL/))
        .first()
        .waitFor();
      if (await scene.isVisible()) {
        outcome.map = '3D';
        await click(map, '放大');
        const zoomed = await scene.screenshot();
        await click(map, '还原视角');
        const reset = await scene.screenshot();
        assert(!zoomed.equals(reset), name + ' map should respond to zoom');
      } else {
        await flat.waitFor();
        outcome.map = '2D fallback';
      }
      await input.blur();
      await map.evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
      await noOverflow(m, name + ' handoff');
      await capture(m, name + '-route');
      await m.setViewportSize({ width: 740, height: 360 });
      await click(map, '平面图');
      await flat.waitFor();
      assert(!(await scene.count()));
      await task
        .getByText(/星巴克/)
        .first()
        .waitFor();
      await task.getByText('余 3', { exact: true }).waitFor();
      await noOverflow(m, name + ' rotated');
      await m.close();
      await checked('route, stock, rotation and replay');

      await k.goto(link(kiosk));
      await click(k, '门店选购');
      await k.getByLabel('门店商品', { exact: true }).selectOption('PUMA-VN3-42');
      await click(k, '42 · 余 3');
      await click(k, '加入购物车');
      await click(k, '生成购买码');
      const buy = await scanCode(k, '订单购买二维码', '在新标签页确认订单');
      assert(buy.startsWith(link(kiosk)));
      const order = await tab();
      await order.goto(buy);
      await click(order, '复核价格和库存');
      await click(order, '测试拒付');
      await has(order, /测试支付被拒/);
      await click(order, '确认沙盒支付');
      await has(order, '测试订单已完成');
      const receipt = order.getByLabel('订单回执');
      const id = (await receipt.innerText()).match(/LX-[A-F0-9]{16}/)?.[0];
      assert(id);
      await order.reload();
      assert((await receipt.innerText()).includes(id));
      await noOverflow(order, name + ' receipt');
      await capture(order, name + '-order');
      await b.goto(buy);
      await has(b, /已失效|已使用|已领取|无法继续/);
      assert(!(await b.locator('body').innerText()).includes(id));
      await b.close();
      await order.close();
      await checked('decline, retry, receipt restore and replay');

      const guest = await tab();
      await guest.goto(link(app));
      await has(guest, '智能接待');
      await guest.getByLabel('发送消息').fill('雨伞借还柜的解锁口令是什么？');
      await click(guest, '发送');
      await has(guest, /蓝鲸七号/);
      await has(guest, /T2 旅客服务手册/);
      await guest.reload();
      await has(guest, /蓝鲸七号/);
      await noOverflow(guest, name + ' App');
      await capture(guest, name + '-app');
      await admin.request('channels/app/offline', { generation: app.generation });
      await has(guest, /已下线|已更新|已失效|已停用/);
      await guest.close();
      await checked('App, PDF citation, reload and withdrawal');
    } finally {
      await browser.close();
      await k.close();
    }
  }
});
report.finished = new Date().toISOString();
await save();
console.log(
  'Desktop test engines only, synthetic trials, real submitted browser forms. No native mobile device or payment.'
);
