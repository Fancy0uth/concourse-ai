import assert from 'node:assert/strict';
import { browserLab, navigate, click, has, btn, capture, noOverflow } from './m4-browser-kit.mjs';
import { endpointMap, eventually } from './m4-lab-kit.mjs';

await browserLab(async ({ f, page }) => {
  const a = f.client();
  await a.request('trial', {});
  const studio = await a.request('studio');
  await a.request('draft', { revision: 1, draft: { ...studio.draft, leadCapture: true } });
  await a.request('preview', { revision: 2, query: '试用' });
  await a.request('publish', {
    revision: 2,
    note: '接受访客预约',
    channels: ['web', 'widget'],
    generations: { web: 1, widget: 1 },
  });
  const endpoints = endpointMap(await a.request('studio'));
  await a.request('connectors/crm/bind', { revision: 0, binding: 'lab-crm' });
  const web = await page('consent-web', 390, 844);
  await web.goto(f.origin + '/p/' + endpoints.web.token);
  await click(web, '申请联系');
  await web.locator('dialog input[name=contact]').fill('first@example.invalid');
  await click(web, '提交联系申请');
  assert.equal((await a.request('leads')).totals.total, 0);
  await web.locator('input[name=consent]').check();
  await web.locator('input[name=crm]').check();
  await noOverflow(web, 'app consent form');
  await web.locator('input[name=contact]').fill('');
  await capture(web, 'contact-form');
  await web.locator('input[name=contact]').fill('first@example.invalid');
  await click(web, '提交联系申请');
  await has(web, '已登记联系申请');
  const url = await web.getByLabel('专用撤回链接').inputValue();
  await click(web, '关闭弹窗');
  await click(web, '结束会话');
  const admin = await page('consent-admin');
  const [name, value] = a.headers().cookie.split('=');
  await admin.context().addCookies([{ name, value, url: f.origin, httpOnly: true }]);
  await admin.goto(f.origin);
  await navigate(admin, 'leads');
  await admin.locator('.lx-lead-row').click();
  await admin.locator('dialog select').selectOption('qualified');
  await click(admin, '由我负责并保存');
  await has(admin, /跟进记录已更新/);
  await admin.locator('.lx-lead-row').click();
  await click(admin, '查看邮箱');
  await click(admin, '确认查看');
  await has(admin, /first@example.invalid/);
  await admin.evaluate(() => window.dispatchEvent(new Event('blur')));
  await btn(admin, '查看邮箱').waitFor();
  await click(admin, '同步至 CRM');
  await click(admin, '确认操作');
  await eventually(async () => !!(await a.request('leads')).rows[0]?.receipt);
  await admin.locator('.lx-lead-row').filter({ hasText: 'CRM-' }).waitFor();
  await capture(admin, 'leads');
  const revoke = await page('withdraw', 410, 850);
  await revoke.goto(url);
  await click(revoke, '撤回联系授权');
  assert.equal(new URL(revoke.url()).hash, '');
  await has(revoke, /工作台中的联系方式已清除/);
  await has(admin, /暂无符合条件/);
  const partner = await page('opt-in-partner', 1120, 840);
  await partner.goto(f.partner().site + '/?widget=' + endpoints.widget.token);
  await click(partner, '打开在线顾问');
  await click(partner, '申请联系');
  const link = partner.getByRole('link', { name: /前往独立页面填写/ });
  const newPage = partner.waitForEvent('popup');
  await link.click();
  const form = await newPage;
  await form.getByLabel('联系渠道').selectOption('phone');
  assert.equal(new URL(form.url()).origin, f.origin);
  assert.equal(new URL(form.url()).hash, '');
  assert.equal(await form.evaluate(() => !!window.opener), false);
  await form.getByLabel('联系电话').fill('13912349999');
  await form.locator('input[name=consent]').check();
  await click(form, '提交联系申请');
  await has(form, '已登记联系申请');
  await form.close();
  assert(!(await partner.locator('body').innerText()).includes('13912349999'));
  await admin.locator('.lx-lead-row').filter({ hasText: '仅团队联系' }).waitFor();
  await admin.setViewportSize({ width: 390, height: 844 });
  await noOverflow(admin, 'leads');
  console.log(
    'Browser: explicit opt-in, limited reveal, signed CRM, team-only flow, single-purpose independent form and withdrawal after ending conversation passed.'
  );
});
