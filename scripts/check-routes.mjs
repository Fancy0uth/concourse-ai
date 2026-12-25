import { scanCode } from './scan-qr.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { join } from 'node:path';
import { wayfind } from '../server/wayfinding.mjs';
import { createDefaultState } from '../server/seed.mjs';
import { resolveTasks } from '../server/visits.mjs';
import { chrome, testServer } from './test-server.mjs';

// T2 has a single named gate. Numeric suffixes and a different letter
// must never silently change a visitor's existing route or shoe size.
function checkT2GateNumbers() {
  const state = createDefaultState();
  const shoes = state.inventory.filter(item => item.sku.startsWith('PUMA'));
  assert(shoes.length);
  let count = 0;
  function check(text, expected) {
    const session = {
      activeRouteId: 'lounge', language: 'zh-CN', preferences: { mode: 'accessible' },
      selectedSize: '42', activeProducts: shoes,
    };
    const { reply } = resolveTasks(state, session, text);
    assert.equal(session.selectedSize, '42', text);
    assert.equal(session.activeProducts, shoes, text);
    assert.equal(session.activeRouteId, expected === 'direct' ? 'b12' : 'lounge', text);
    assert.equal(session.confirmTarget, expected === 'confirm' ? 'b12' : undefined, text);
    if (expected === 'direct') assert.match(reply, /B12.*165 米/, text);
    count++;
  }
  for (let n = 0; n <= 999; n++) {
    const spoken = Array.from(String(n), digit => '零一二三四五六七八九'[Number(digit)]).join('');
    for (const digits of [String(n), spoken]) {
      check(digits + '号登机口在哪', n === 12 ? 'confirm' : 'other');
      check('去B' + digits + '登机口', n === 12 ? 'direct' : 'other');
      check('登机口 ' + digits, n === 12 ? 'confirm' : 'other');
      check('A ' + digits + '登机口', 'other');
    }
    check('How do I get to Gate ' + n + '?', n === 12 ? 'confirm' : 'other');
    check('Gate B ' + n, n === 12 ? 'direct' : 'other');
  }
  for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    for (const digits of ['12', '十二', '一十二', '一二', '１2', '1二', '一2', '十2']) {
      for (const sep of ['', ' ', '-']) {
        check('去' + letter + sep + digits + '登机口', letter === 'B' ? 'direct' : 'other');
      }
    }
  }
  console.log('T2 gate text variants checked:', count);
}
checkT2GateNumbers();

const t = await testServer();
const evidence = process.env.LIVEX_EVIDENCE;
let browser;
const shot = async (page, name) => {
  if (evidence) await page.screenshot({ path: join(evidence, name + '.png'), fullPage: true });
};
const button = (p, name) => p.getByRole('button', { name, exact: true });
try {
  const direct = wayfind('b12');
  assert.equal(direct.distanceMeters, 165);
  const closure = wayfind('b12', { closed: ['main'] });
  assert.ok(closure.distanceMeters > 165 && !closure.steps.some(e => e.edge === 'main'));
  assert.ok(wayfind('lounge').steps.some(e => e.kind === 'stairs'));
  for (const mode of ['lift', 'accessible']) {
    assert.ok(wayfind('lounge', { mode }).steps.some(e => e.kind === 'lift'));
  }
  assert.ok(wayfind('lounge', { mode: 'accessible', closed: ['lift'] }).unavailable);
  assert.ok(wayfind('b12', { closed: ['gate'] }).unavailable);
  await t.start();
  const { secret } = await t.api('visit/start', {});
  await t.api('visit/route', { target: 'b12', mode: 'fast', closed: ['not-a-road'] }, { key: secret, status: 400 });
  const { session } = await t.api('visit/chat', { message: '我坐轮椅，需要去休息室' }, { key: secret });
  assert.equal(session.preferences.mode, 'accessible');
  assert.ok(session.navigation.steps.some(s => s.kind === 'lift'));
  const ambiguous = await t.api('visit/chat', { message: '一十二登机口怎么走' }, { key: secret });
  assert.equal(ambiguous.session.confirmTarget, 'b12');
  assert.equal(ambiguous.session.activeRouteId, 'lounge');
  const confirmed = await t.api('visit/chat', { message: '是的' }, { key: secret });
  assert.equal(confirmed.session.activeRouteId, 'b12');
  assert.equal(confirmed.session.confirmTarget, undefined);
  browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--use-angle=swiftshader'] });
  const errors = [];
  const make = async width => {
    const p = await browser.newPage({ viewport: { width, height: 1050 } });
    p.setDefaultTimeout(12500);
    p.on('pageerror', e => { errors.push(e.message); console.log(e.message); });
    p.on('console', m => { if (m.type() === 'error') console.warn(m.text().slice(0, 100)); });
    return p;
  };
  const k = await make(1440), m = await make(390);
  await k.goto(t.base + '/?kiosk');
  const gl = k.locator('canvas[aria-label="T2 三维路网"]');
  await gl.waitFor();
  await k.getByText('B12 路线 + 42 码库存').click();
  await k.getByLabel('当前任务').getByText(/165 米/).waitFor();
  await k.getByText(/模拟封路/).click();
  await k.locator('[data-edge="main"]').check();
  await k.getByLabel('当前任务').getByText(new RegExp(closure.distanceMeters + ' 米')).waitFor();
  await k.getByText(/模拟封路/).click();
  await shot(k, 't2-reroute');
  await button(k, '放大').click();
  await gl.press('ArrowLeft');
  await button(k, '还原视角').click();
  await k.getByRole('button', { name: '贵宾休息室', exact: true }).last().click();
  await k.getByLabel('途经地标').getByText(/楼梯至/).waitFor();
  await button(k, '无障碍').click();
  await k.getByLabel('途经地标').getByText(/电梯至/).waitFor();
  await shot(k, 't2-lift');
  await button(k, '2F').click();
  await button(k, '生成接力码').click();
  await m.goto(await scanCode(k, '路线接力二维码', '新标签页独立打开'));
  await m.getByLabel('途经地标').getByText(/电梯至/).waitFor();
  assert.equal(await button(m, '无障碍').getAttribute('aria-pressed'), 'true');
  await m.getByText(/已关闭 1 段/).waitFor();
  await shot(m, 't2-mobile');
  await m.getByText(/模拟封路/).click();
  await m.locator('[data-edge="lift"]').check();
  await m.getByRole('alert').getByText(/无可用路线/).or(m.getByText(/当前通行条件下无可用/)).first().waitFor();
  await button(m, '恢复默认通行条件').click();
  await m.getByLabel('途经地标').getByText(/楼梯至/).waitFor();
  await m.reload();
  await m.getByLabel('途经地标').getByText(/楼梯至/).waitFor();
  await button(m, '平面图').click();
  await m.getByLabel('室内导航').locator('svg[viewBox="0 0 100 95"]').waitFor();
  assert.deepEqual(errors, []);
  console.log('Passed 3D floors, rotation, closures, stairs, elevator preference, accessibility, no route, mobile handoff, reload and flat map.');
} catch (err) {
  for (const [i, c] of (browser?.contexts() || []).entries()) await shot(c.pages()[0], 'failed-route-' + i);
  throw err;
} finally { await browser?.close(); await t.close(); }
