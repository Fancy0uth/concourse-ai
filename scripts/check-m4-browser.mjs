import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { browserLab, click, btn, has, capture, noOverflow, navigate, joinRole } from './m4-browser-kit.mjs';
import { eventually } from './m4-lab-kit.mjs';

const guestLink = async (p, button) => p.getByRole('link', { name: button }).getAttribute('href');
const wide = { width: 1440, height: 950 },
  thin = { width: 390, height: 844 };
await browserLab(
  async ({ page, f }) => {
    const a = await page('studio');
    await a.goto(f.origin);
    await btn(a, '创建试用空间').waitFor();
    assert(
      (await a.locator('.lx-cover .lx-logo svg').boundingBox()).width <= 40,
      'workspace stylesheet must load'
    );
    await capture(a, 'sign-in');
    await click(a, '创建试用空间');
    await has(a, '8 / 8 已发布');
    await capture(a, 'publish');
    await noOverflow(a, 'publish');
    await a.setViewportSize(thin);
    await capture(a, 'publish-narrow', { fullPage: true });
    await noOverflow(a, 'publish mobile');
    await a.setViewportSize(wide);
    await click(a, '编辑配置');
    await a.getByLabel('对外名称').fill('云港服务顾问');
    await a.locator('nav a[href="#knowledge"]').click();
    await click(a, '继续编辑');
    assert.equal(await a.getByLabel('对外名称').inputValue(), '云港服务顾问');
    await a.getByLabel('停留秒数').fill('1');
    await click(a, '保存并预览');
    await btn(a, '选择渠道发布').waitFor();
    await a.evaluate(() => window.scrollTo(0, 0));
    await capture(a, 'studio');
    await click(a, '选择渠道发布');
    await click(a, '全选渠道');
    await a.locator('dialog textarea').fill('更新接待名称与结账页的主动咨询时间');
    await click(a, '确认发布到 8 个渠道');
    await has(a, '已发布到所选渠道。');
    await click(a, '返回渠道');
    await has(a, '线上 v2');
    const webURL = await guestLink(a, '打开网页服务台');
    await click(a, 'App 内嵌页');
    const appURL = await guestLink(a, '打开内嵌页');
    await click(a, '外站挂件');
    const widgetURL = await guestLink(a, '打开外站体验');
    assert.equal(new URL(widgetURL).origin, f.partner().site);
    assert.notEqual(new URL(widgetURL).origin, f.origin);
    console.log('Browser: trial, draft, Q&A preview and release to all 8 channels passed');
    const agent = await joinRole(a, page, 'agent', '林凡');
    const member = await joinRole(a, page, 'employee', '许知远');
    assert.equal(await agent.locator('nav a[href="#publish"]').count(), 0);
    assert.equal(await member.locator('nav a[href="#inbox"]').count(), 0);
    await click(a, '权限矩阵');
    await capture(a, 'permissions');
    await click(a, '关闭弹窗');
    const partner = await page('widget', 1280, 880);
    await partner.goto(widgetURL);
    await btn(partner, '打开在线顾问').waitFor();
    await click(partner, '前往结账');
    const input = partner.getByLabel('向顾问提问');
    await btn(partner, '转人工').waitFor();
    await input.fill('PUMA 跑鞋预算 1600 元');
    await input.press('Enter');
    await btn(partner, '加购').first().waitFor();
    assert((await btn(partner, '加购').count()) >= 2);
    await btn(partner, '加购').first().click();
    await btn(partner, '核价结账').waitFor();
    await capture(partner, 'widget');
    await click(partner, '核价结账');
    await click(partner, '确认试用订单');
    await has(partner, /订单金额/);
    await click(partner, '转人工');
    await navigate(agent, 'inbox');
    await click(agent, '接管会话');
    const answer = '已经核实自提点营业时间，请到 T2 二层服务台。';
    await agent.getByLabel('人工回复').fill(answer);
    await click(agent, '发送回复');
    await has(partner, /已.*核实自提点/);
    await capture(agent, 'inbox');
    await input.fill('能帮我保留到明天吗？');
    await input.press('Enter');
    await has(agent, /能帮我保留/);
    await click(agent, '交回助手');
    await btn(partner, '转人工').waitFor();
    await click(partner, '不再主动弹出');
    await click(partner, '收起对话');
    await partner.goto(widgetURL + '&cancel');
    await btn(partner, '打开在线顾问').waitFor();
    await click(partner, '打开在线顾问');
    await btn(partner, '恢复主动接待').waitFor();
    await has(partner, /已.*核实自提点/);
    await click(partner, '已解决');
    await click(partner, '5 星');
    await has(partner, '谢谢你的评价');
    const outsider = await page('independent');
    await outsider.goto(widgetURL + '&cancel');
    await btn(outsider, '转人工').waitFor();
    assert.equal(await outsider.getByText(/核实自提点/).count(), 0);
    await outsider.close();
    const repeat = await page('repeat');
    for (let i = 1; i <= 3; i++) {
      await repeat.goto(widgetURL + '&product=LX-ARC-INK');
      await btn(repeat, i < 3 ? '打开在线顾问' : '转人工').waitFor();
    }
    await click(repeat, '收起对话');
    await repeat.goto(widgetURL + '&cancel');
    await btn(repeat, '打开在线顾问').waitFor();
    await repeat.close();
    await partner.close();
    console.log(
      'Browser: independent embedding origin, checkout delay, repeat, cancellation, opt-out, cooldown, cart, order, SSE takeover and rating passed'
    );

    await navigate(a, 'knowledge');
    await click(a, '导入知识');
    await click(a, '粘贴文本');
    await a
      .locator('dialog textarea[name=content]')
      .fill('云港行李车归还处使用云雀蓝标。云港行李车归还口令是白帆三号。');
    await a.getByLabel('来源标题').fill('云港行李车归还指引');
    await click(a, '建立索引并发布');
    await has(a, /已完成索引/);
    await click(a, '关闭弹窗');
    await a.getByLabel('测试问题').fill('云港行李车归还口令是什么？');
    await click(a, '开始检索');
    await has(a, /白帆三号/);
    await capture(a, 'library');
    const web = await page('web', 1366, 820);
    await web.goto(webURL);
    await has(web, '云港服务顾问');
    await web.getByLabel('发送消息').fill('云港行李车归还口令是什么？');
    await click(web, '发送');
    await has(web, /白帆三号/);
    await capture(web, 'web');
    await click(web, '确认已解决');
    await click(web, '5 星');
    await has(web, '感谢评价');
    await web.close();
    const mobile = await page('app', 390, 844, { isMobile: true, hasTouch: true });
    await mobile.goto(appURL);
    await mobile.getByLabel('发送消息').fill('PUMA 跑鞋预算 1600 元');
    await click(mobile, '发送');
    await btn(mobile, '加购').first().waitFor();
    await capture(mobile, 'app');
    await noOverflow(mobile, 'app');
    await mobile.close();
    console.log(
      'Browser: library publish, source-backed web answer, separate touch App conversation and mobile sizing passed'
    );
    await navigate(a, 'phone');
    await click(a, '发起本机呼入');
    await has(a, '已接通');
    await click(a, /询问预约/);
    await has(a, /可预约到店/);
    await click(a, /确认并同意短信/);
    await eventually(
      async () =>
        await a
          .locator('.lx-case-item')
          .filter({ hasText: '短信回执' })
          .evaluateAll((rows) => rows.some((r) => !r.textContent.includes('等待确认')))
    );
    await capture(a, 'sip');
    await click(a, '挂断');
    await has(a, '已挂断');
    await navigate(a, 'inbox');
    await click(a, '消息演练');
    await click(a, '从沙盒发送');
    await has(a, '已收到外站签名回调。');
    await has(a, /行李寄存处几点关门/);
    console.log('Browser: SIP softphone, DTMF booking and SMS receipts, signed external message callback passed');
    await navigate(member, 'employee');
    await member.setViewportSize(thin);
    await click(member, '申请年假');
    await member.fill('input[name=start]', new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10));
    await member.fill('textarea[name=note]', '休假');
    await click(member, '提交申请');
    await has(member, '待审批');
    await navigate(a, 'reviews');
    const review = async (decision) => {
      await click(a, '处理申请');
      await a.selectOption('select[name=decision]', decision);
      await a.fill('textarea[name=reason]', decision === 'reject' ? '请确认休假天数' : '核对无误');
      await click(a, '确认审批决定');
      await has(a, '没有待审批的申请');
    };
    await review('reject');
    await click(member, '修改草稿');
    assert.equal(await member.locator('textarea[name=note]').inputValue(), '休假');
    await member.fill('input[name=days]', '2');
    await click(member, '提交申请');
    await review('approve');
    await has(member, '8 天');
    await noOverflow(member, 'employee');
    await capture(member, 'employee', { fullPage: true });
    await navigate(a, 'members');
    await a.getByRole('row').filter({ hasText: '许知远' }).getByRole('button').click();
    await a.locator('dialog input[name=enabled]').uncheck();
    await click(a, '保存权限');
    await has(a, '成员权限已更新。');
    await btn(member, '登录').waitFor();
    await member.close();
    await agent.close();
    console.log(
      'Browser: employee-only view, rejected draft edit, two-person approval and live access revocation passed'
    );

    await navigate(a, 'integrations');
    await btn(a, /ERP \/ POS/).waitFor();
    await capture(a, 'connectors');
    await click(a, /ERP \/ POS/);
    await click(a, '查询外部系统');
    await has(a, /外部库存/);
    await capture(a, 'erp');
    await click(a, '确认覆盖该规格库存和商品单价');
    await has(a, /已复核外部数据/);
    await click(a, '关闭弹窗');
    await click(a, /任务与回执/);
    await btn(a, '查看任务').first().waitFor();
    await capture(a, 'receipts');
    await navigate(a, 'operations');
    await has(a, '收入与成本');
    await capture(a, 'report', { fullPage: true });
    for (const key of [
      'knowledge',
      'catalog',
      'edit',
      'inbox',
      'phone',
      'operations',
      'reviews',
      'billing',
      'integrations',
      'tickets',
      'members',
      'audit',
      'employee',
      'subscription',
    ]) {
      await navigate(a, key);
      await a.setViewportSize(thin);
      await noOverflow(a, key);
      await a.setViewportSize(wide);
    }
    await navigate(a, 'publish');
    await click(a, '恢复 v1');
    await click(a, '确认恢复');
    await has(a, '线上 v1');
    await click(a, '下线渠道');
    await click(a, '确认下线');
    await has(a, '7 / 8 已发布');
    const disabled = await fetch(webURL + '/api/config');
    assert([404, 410].includes(disabled.status));
    await click(a, '恢复 v1');
    await click(a, '确认恢复');
    await has(a, '8 / 8 已发布');
    console.log(
      'Browser: ERP lookup and import, task history, reports, 15 responsive staff views, rollback, offline and restore passed'
    );
    const login = 'terminal-access',
      pw = randomUUID() + 'R1.';
    await click(a, '设置登录账号');
    await a.fill('input[name=name]', '叶晴');
    await a.fill('input[name=login]', login);
    await a.fill('input[name=password]', pw);
    await click(a, '确认');
    await has(a, '叶晴');
    await a.locator('.lx-space').click();
    await click(a, '新建空间');
    await a.fill('input[name=name]', '南山旅客服务');
    await click(a, '确认');
    await a.locator('.lx-space').filter({ hasText: '南山旅客服务' }).waitFor();
    await navigate(a, 'members');
    await has(a, /团队成员 · 1/);
    assert.equal(await a.getByText('林凡').count(), 0);
    await a.locator('.lx-space').click();
    await capture(a, 'switch');
    await a.locator('.lx-space-item').filter({ hasText: '云港旅客服务' }).click();
    await has(a, '林凡');
    await click(a, '账号与退出');
    await click(a, '退出登录');
    await a.fill('input[name=login]', login);
    await a.fill('input[name=password]', pw);
    await click(a, '登录');
    await a.locator('.lx-shell').waitFor();
    const rotated = randomUUID() + 'MA.';
    await click(a, '账号与退出');
    await click(a, '修改密码');
    await a.fill('input[name=current]', pw);
    await a.fill('input[name=password]', rotated);
    await a.fill('input[name=repeat]', rotated);
    await click(a, '确认');
    await a.locator('dialog').waitFor({ state: 'detached' });
    await click(a, '账号与退出');
    await click(a, '退出登录');
    await a.fill('input[name=login]', login);
    await a.fill('input[name=password]', rotated);
    await click(a, '登录');
    await a.locator('.lx-shell').waitFor();
    console.log('Browser: password rotation, session refresh and login with replacement credentials passed');
    console.log(
      'Browser: trial activation, same identity with two isolated workspaces, switch, logout and password login passed'
    );
  },
  { issues: true, tryton: true }
);
