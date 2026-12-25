import assert from 'node:assert/strict';
import { browserLab, click, btn, has, capture, noOverflow, navigate } from './m4-browser-kit.mjs';
import { eventually } from './m4-lab-kit.mjs';
import { scanCode } from './scan-qr.mjs';

const touch = { isMobile: true, hasTouch: true };
const link = (p, name) => p.getByRole('link', { name }).getAttribute('href');
const ask = async (p, q) => {
  await p.getByLabel('发送消息').fill(q);
  await click(p, '发送');
};
const retire = async (p, name) => {
  await click(p, name);
  await click(p, '撤回文档');
  await click(p, '确认撤回');
  await p.locator('dialog').waitFor({ state: 'detached' });
  await btn(p, name).waitFor({ state: 'detached' });
};

await browserLab(
  async ({ page, f }) => {
    const a = await page('operator');
    await a.goto(f.origin);
    await click(a, '创建试用空间');
    await has(a, '8 / 8 已发布');
    const webURL = await link(a, '打开网页服务台');
    await click(a, '场馆大屏');
    const kioskURL = await link(a, '打开大屏');

    await navigate(a, 'knowledge');
    const question = '雨伞借还柜的解锁口令是什么？';
    await retire(a, /T2 旅客服务手册/);
    await click(a, '导入知识');
    const form = a.locator('dialog');
    await form.locator('input[type=file]').setInputFiles('docs/samples/T2-guide.pdf');
    await form.getByLabel('来源标题').fill('现场导引手册');
    await click(form, '建立索引并发布');
    await has(form, /扫描识别/);
    await capture(a, 'field-pdf');
    await click(a, '关闭弹窗');
    await a.getByLabel('测试问题').fill(question);
    await click(a, '开始检索');
    await has(a, /蓝鲸七号/);
    const web = await page('customer');
    await web.goto(webURL);
    await ask(web, question);
    await has(web, /蓝鲸七号/);
    await has(web, /现场导引手册/);
    await capture(web, 'field-reference');
    for (const [width, height] of [
      [280, 546],
      [320, 568],
      [680, 330],
    ]) {
      await web.setViewportSize({ width, height });
      await noOverflow(web, 'small conversation');
      await clickSafe(web, '转人工');
      await clickSafe(web, '确认已解决');
    }
    await retire(a, /现场导引手册/);
    const fresh = await page('after-withdraw');
    await fresh.goto(webURL);
    await ask(fresh, question);
    await eventually(
      async () =>
        (await fresh.getByRole('log').innerText()).includes(question) &&
        (await fresh.getByRole('log').locator(':scope > *').count()) >= 3
    );
    assert.doesNotMatch(await fresh.getByRole('log').innerText(), /蓝鲸七号|现场导引手册/);
    await has(web, /蓝鲸七号/);
    const equipment = '周末去操场练长跑需要什么装备';
    await ask(fresh, equipment);
    await btn(fresh, '查看跑鞋').waitFor();
    await btn(fresh, '查看衣服').waitFor();
    assert.equal(await btn(fresh, '加购').count(), 0);
    await noOverflow(fresh, 'web category choice');
    await capture(fresh, 'field-category');
    await click(fresh, '查看跑鞋');
    await has(fresh, /Velocity Nitro 3/);
    await web.close();
    await fresh.close();
    console.log(
      'Browser: PDF file upload, workspace retrieval, cited answer, withdrawal, history and new session passed'
    );

    const k = await page('display', 1400, 950);
    const m = await page('receive', 390, 844, touch);
    const b = await page('reuse', 390, 844, touch);
    await k.goto(kioskURL);
    await k.getByText('B12 路线 + 42 码库存').click();
    await k.getByLabel('当前任务').getByText('余 3', { exact: true }).waitFor();
    const entry = k.getByPlaceholder('输入目的地、商品或手册问题');
    await entry.fill(equipment);
    await entry.press('Enter');
    await btn(k, '查看跑鞋').waitFor();
    await btn(k, '查看衣服').waitFor();
    await k.getByLabel('当前任务').getByText('余 3', { exact: true }).waitFor();
    await k.getByText('生成接力码').click();
    const href = await scanCode(k, '路线接力二维码', '新标签页独立打开');
    assert(href.startsWith(kioskURL));
    await noOverflow(k, 'performance terminal');
    await capture(k, 'field-kiosk');
    await m.goto(href);
    await m.getByLabel('当前任务').getByText(/B12/).first().waitFor();
    await k.getByLabel('当前任务').waitFor({ state: 'detached' });
    await b.goto(href);
    await has(b, /已失效/);
    await m.reload();
    // M4 quick questions come from the published space and its own map.
    // Exercise the same follow-up even when a store changes those suggestions.
    await m.getByLabel('当前任务').getByText(/B12/).first().waitFor();
    await btn(m, '查看跑鞋').waitFor();
    await btn(m, '查看衣服').waitFor();
    assert.equal(await m.getByText(equipment, { exact: true }).count(), 0);
    await noOverflow(m, 'pending category on phone');
    const followUp = m.getByLabel('手机追问');
    await followUp.fill('附近有咖啡店吗？');
    await followUp.press('Enter');
    await m
      .getByLabel('当前任务')
      .getByText(/星巴克/)
      .first()
      .waitFor();
    await m.getByLabel('当前任务').getByText('余 3', { exact: true }).waitFor();
    await noOverflow(m, 'received via QR');
    await capture(m, 'field-handoff', { fullPage: true });
    assert.equal(await btn(m, '查看衣服').count(), 0);
    await followUp.fill('跑步需要买什么装备');
    await followUp.press('Enter');
    await click(m, '查看衣服');
    await m
      .getByLabel('当前任务')
      .getByText(/北岸训练球衣/)
      .first()
      .waitFor();
    await m
      .getByLabel('当前任务')
      .getByText(/星巴克/)
      .first()
      .waitFor();
    console.log(
      'Category decision: two stock choices, explicit web selection, QR without original transcript, phone change and route retention passed'
    );
    await k.close();
    await m.close();
    await b.close();
    console.log(
      'Browser: kiosk pixels, one-time mobile pickup, public screen reset and preserved route + stock passed'
    );

    await navigate(a, 'catalog');
    await click(a, '批量建码');
    await form.locator('input[name=title]').fill('室内摄像机开箱助手');
    await form.locator('textarea[name=batch]').fill('LX-A01\nLX-A02');
    await click(a, '生成包装码');
    const row = a.getByRole('row').filter({ hasText: 'LX-A01' });
    await click(row, '查看码');
    const url = await scanCode(a, '包装码', a.getByRole('link', { name: '打开商品页面' }));
    await capture(a, 'field-tag');
    await click(a, '关闭弹窗');
    const product = await page('product', 390, 844, touch);
    await product.goto(url);
    await click(product, '质保登记');
    await product.getByLabel('序列号', { exact: true }).fill('LX-TEST-CAMERA-001');
    await product.locator('input[name=consent]').check();
    await click(product, '确认提交');
    await has(product, '电子质保 · 已登记');
    await click(product, '提交工单');
    await product.getByLabel('故障描述').fill('摄像机配网后无图像，已经重启。');
    await click(product, '确认提交');
    await has(product, /服务工单 · /);
    await eventually(async () => {
      await click(product, '刷新售后进度');
      return product.getByText(/外部回执 #1/).isVisible();
    });
    await product.reload();
    await has(product, '电子质保 · 已登记');
    await has(product, /外部回执 #1/);
    await has(product, '服务工单 · 已同步到外部');
    await noOverflow(product, 'QR product');
    await capture(product, 'field-product', { fullPage: true });
    await navigate(a, 'tickets');
    await click(a, '查看详情');
    await has(form, /摄像机配网后无图像/);
    await has(form, /外部回执 · 1/);
    await has(form, 'Gitea · 处理中');
    const org = (await (await a.request.get(f.origin + '/api/workspace/me')).json()).user.org;
    const desk = f.desk();
    // Change state from the independently running issue tracker, out of band.
    // Only the temporary test repository created in this fixture is addressable.
    assert.equal(new URL(desk.origin).hostname, '127.0.0.1');
    for (const [state, expected] of [
      ['closed', '已关闭'],
      ['open', '处理中'],
    ]) {
      const res = await fetch(desk.origin + '/api/v1' + desk.repo(org) + '/issues/1', {
        method: 'PATCH',
        redirect: 'error',
        headers: { Authorization: 'token ' + desk.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ state }),
        signal: AbortSignal.timeout(8000),
      });
      assert(res.ok);
      assert.equal((await res.json()).state, state);
      await click(form, '回读外部状态');
      await has(form, 'Gitea · ' + expected);
      await click(product, '刷新售后进度');
      await has(product, '外部回执 #1 · 外部' + expected);
      await has(product, '服务工单 · 已同步到外部');
      if (state === 'closed') await capture(a, 'field-ticket');
    }
    await form.getByLabel('内部结案说明').fill('访客确认处理完毕。');
    await click(form, '内部结案');
    await has(a, '已解决');
    await click(product, '刷新售后进度');
    await has(product, '服务工单 · 已解决');
    await has(product, '外部回执 #1 · 外部处理中');
    console.log(
      'Browser: real Gitea close and reopen propagated to the correct QR visitor, internal resolution kept separate'
    );
    await navigate(a, 'catalog');
    await click(row, '停用');
    await has(row, '已停用');
    // The scoped visit stream closes the active phone without another tap.
    await product
      .getByText(/会话已结束|已停用|失效/)
      .first()
      .waitFor({ timeout: 5000 });
    assert.equal(await btn(product, '刷新售后进度').count(), 0);
    assert.equal(await btn(product, '提交工单').count(), 0);
    const blocked = await page('product-disabled', 390, 844, touch);
    await blocked.goto(url);
    await has(blocked, /已停用|失效/);
    assert.equal(await btn(blocked, '提交工单').count(), 0);
    console.log(
      'Browser: packaging batch QR pixels, warranty, private Gitea receipt, reload, staff inspection and code withdrawal passed'
    );
  },
  { issues: true }
);

async function clickSafe(page, name) {
  const control = btn(page, name);
  await control.click({ trial: true });
  const box = await control.boundingBox();
  assert(box && box.height > 0 && box.y >= 0 && box.y + box.height <= page.viewportSize().height + 1);
}
