import assert from 'node:assert/strict';
import { browserLab, btn, click, has, noOverflow, capture } from './m4-browser-kit.mjs';
import { endpointMap, guest } from './m4-lab-kit.mjs';

await browserLab(async ({ f, page }) => {
  const a = await page('operator');
  await a.goto(f.origin);
  await click(a, '创建试用空间');
  await has(a, '8 / 8 已发布');
  const link = (name) => a.getByRole('link', { name }).getAttribute('href');
  const webURL = await link('打开网页服务台');
  await click(a, '员工入口');
  const employee = await link('进入员工自助');
  assert.match(employee, /employee\?entry=[\w-]{24}$/);
  const w = await page('customer', 390, 844);
  await w.goto(webURL);
  await w.getByLabel('发送消息').fill('想要取消订阅');
  await click(w, '发送');
  const subscription = await w.getByRole('link', { name: '登录管理订阅' }).getAttribute('href');
  assert.equal(new URL(subscription, f.origin).searchParams.get('entry'), webURL.split('/').at(-1));
  const outsider = await page('outsider', 390, 844);
  await outsider.goto(f.origin);
  await click(outsider, '创建试用空间');
  await has(outsider, '8 / 8 已发布');
  await outsider.goto(new URL(subscription, f.origin).href);
  await has(outsider, /此账号无法使用该入口/);
  assert.equal(await outsider.locator('.lx-shell').count(), 0);
  await outsider.goto(employee);
  await has(outsider, /此账号无法使用该入口/);
  await a.goto(employee);
  await has(a, '制度与资源问答');
  await a.locator('.lx-space').click();
  await click(a, '新建空间');
  await a.fill('input[name=name]', '南山旅客服务');
  await click(a, '确认');
  await a.locator('.lx-space').filter({ hasText: '南山旅客服务' }).waitFor();
  await a.setViewportSize({ width: 390, height: 844 });
  let reads = 0;
  a.on('request', (req) => {
    if (new URL(req.url()).pathname === '/api/workspace/subscription') reads++;
  });
  await a.goto(new URL(subscription, f.origin).href);
  await has(a, '链接来自其他工作空间');
  await has(a, '云港旅客服务');
  await has(a, '南山旅客服务');
  await noOverflow(a, 'tenant switch banner');
  await capture(a, 'link-switch');
  assert.equal(reads, 0);
  await click(a, '切换并继续');
  await btn(a, '启用个人试用订阅').waitFor();
  assert(reads > 0);
  assert.equal(new URL(a.url()).search, '');
  await click(a, '打开导航');
  await has(a.locator('.lx-space'), '云港旅客服务');
  console.log(
    'Published links: correct workspace, unknown member rejected, dual member asked before switch, no wrong-space subscription read'
  );

  const admin = f.client();
  await admin.request('trial', {});
  const studio = await admin.request('studio');
  const routes = endpointMap(studio);
  const audit = await f.member(admin, 'auditor');
  const token = routes.web.token;
  await audit.request('entry/' + token + '?target=subscription', null, 403);
  await admin.request('entry/' + token + '?target=employee', null, 403);
  await admin.request('knowledge', {
    title: '客服限定',
    type: 'text',
    content: '白鹤售后窗口的接待代码是梨花九号。',
    agent: 'support',
  });
  const scoped = { agent: 'support', query: '白鹤售后窗口的接待代码是什么？' };
  assert.match((await admin.request('knowledge/search', scoped)).answer, /梨花九号/);
  const draft = { ...studio.draft, agents: ['discovery', 'hr'], defaultAgent: 'discovery' };
  await admin.request('draft', { revision: 1, draft });
  assert.doesNotMatch((await admin.request('knowledge/search', scoped)).answer || '', /梨花九号/);
  await admin.request('preview', { revision: 2, query: scoped.query });
  const channels = ['web', 'kiosk', 'qr', 'employee'];
  const generations = Object.fromEntries(channels.map((key) => [key, 1]));
  await admin.request('publish', { revision: 2, note: '角色关联权限', channels, generations });
  for (const channel of channels) {
    const client = guest(f.origin, routes[channel]);
    const c = await client.request('config');
    assert.deepEqual(c.tools, ['catalog']);
  }
  const client = guest(f.origin, { ...routes.web, generation: 2 });
  await client.start();
  assert.doesNotMatch((await client.ask(scoped.query)).messages.at(-1).body, /梨花九号/);
  assert.match((await client.ask('摄像机配网失败')).messages.at(-1).body, /未启用排障服务/);
  await client.act('ticket', {}, 403);
  await client.act('member', { consent: true }, 403);
  await admin.request('entry/' + token + '?target=subscription', null, 403);
  await admin.request('subscription', null, 403);
  await admin.request('channels/web/offline', { generation: 2 });
  await admin.request('entry/' + token + '?target=subscription', null, 410);
  console.log(
    'Restricted agents: forced tool suppression, no support-only knowledge, tickets, checkout, retention or stale entry passed'
  );
});
