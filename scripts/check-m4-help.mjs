import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { browserLab, click, btn, has, capture, noOverflow, navigate, joinRole } from './m4-browser-kit.mjs';
import { eventually } from './m4-lab-kit.mjs';
import { setTimeout as wait } from 'node:timers/promises';

// Hold the HTTP response until an identical draft has been typed again,
// even if an earlier SSE notification has already redrawn the conversation.
async function race(p, field, button, path, text) {
  const current = Promise.withResolvers();
  const release = Promise.withResolvers();
  const done = Promise.withResolvers();
  const handle = async (r) => {
    if (r.request().method() !== 'POST') return r.continue();
    try {
      const response = await r.fetch();
      current.resolve(response.status());
      await release.promise;
      await r.fulfill({ response });
      done.resolve();
    } catch (e) {
      current.reject(e);
      done.reject(e);
    }
  };
  await p.route(path, handle);
  try {
    await field.fill(text);
    await click(p, button);
    const status = await Promise.race([current.promise, wait(9000, 0, { ref: false })]);
    assert.equal(status, 200);
    await field.fill('临时修改');
    await field.fill(text);
    release.resolve();
    await done.promise;
    await eventually(async () => await btn(p, button).isEnabled(), 3);
    await wait(150);
    assert.equal(await field.inputValue(), text, 'later draft lost at ' + button);
  } finally {
    release.resolve();
    await p.unroute(path, handle);
  }
}

await browserLab(async ({ page, f }) => {
  const a = await page('help-owner');
  await a.goto(f.origin);
  await click(a, '创建试用空间');
  await has(a, '8 / 8 已发布');
  const webURL = await a.getByRole('link', { name: '打开网页服务台' }).getAttribute('href');
  await click(a, '外站挂件');
  const partnerURL = await a.getByRole('link', { name: '打开外站体验' }).getAttribute('href');
  const op = await joinRole(a, page, 'ops', '方文');
  await navigate(a, 'knowledge');
  await click(a, '导入知识');
  await click(a, '专家答案');
  const title = '星砂雪车舱的启用标志';
  await a.getByLabel('客户问题').fill(title);
  await a.locator('dialog textarea[name=content]').fill('指引灯会**连续闪烁三次**，随后常亮。');
  const icon = createCanvas(960, 540);
  const g = icon.getContext('2d');
  g.fillStyle = '#112c33';
  g.fillRect(0, 0, 960, 540);
  for (let i = 0; i < 3; i++) {
    g.fillStyle = ['#3d6c70', '#58afa8', '#93ffd9'][i];
    g.beginPath();
    g.arc(236 + i * 244, 265, 64, 0, Math.PI * 2);
    g.fill();
  }
  await a
    .locator('dialog input[type=file]')
    .setInputFiles({ name: 'instructions.png', mimeType: 'image/png', buffer: icon.toBuffer('image/png') });
  await a.getByLabel('附件说明').fill('指示灯由暗转亮');
  await a.locator('dialog input[name=rights]').check();
  await click(a, '提交复核');
  await has(a, /待另一位知识库编辑/);
  await click(a, '关闭弹窗');
  await navigate(op, 'knowledge');
  await op.getByText(title, { exact: true }).first().click();
  await click(op, '查看步骤图');
  await op.locator('dialog figure img').waitFor();
  await op.locator('dialog input[type=checkbox]').check();
  await capture(op, 'expert-review');
  await click(op, '通过并发布');
  await has(op, /答案已通过审核/);
  const web = await page('help-visitor', 390, 844);
  await web.goto(webURL);
  const ask = web.getByLabel('发送消息');
  await race(web, ask, '发送', '**/api/action', title);
  await click(web, '查看步骤图');
  await web.locator('figure img').waitFor();
  await web.locator('strong').filter({ hasText: '连续闪烁三次' }).waitFor();
  await eventually(async () => {
    const box = await web.locator('figure img').boundingBox();
    return box && box.y + box.height < 745;
  });
  await noOverflow(web, 'media on mobile');
  await capture(web, 'expert-mobile');
  const partner = await page('help-search', 1260, 860);
  await partner.goto(partnerURL);
  const search = partner.getByRole('searchbox', { name: '搜索帮助中心' });
  await search.fill(title);
  await search.press('Enter');
  await click(partner, '查看步骤图');
  await partner.getByRole('img', { name: '指示灯由暗转亮' }).waitFor();
  await partner.locator('livex-support strong').filter({ hasText: '连续闪烁三次' }).waitFor();
  await capture(partner, 'help-search');
  await race(partner, partner.getByLabel('向顾问提问'), '发送', '**/api/action', '请介绍行李寄存服务');
  await click(partner, '转人工');
  await navigate(a, 'inbox');
  await click(a, '接管会话');
  await race(a, a.getByLabel('人工回复'), '发送回复', '**/reply', '请按**三次**开关');
  await partner.locator('livex-support strong').filter({ hasText: '三次' }).last().waitFor();
  await a.locator('.lx-thread-log strong').filter({ hasText: '三次' }).last().waitFor();
  await click(a, '查看步骤图');
  await a.locator('.lx-thread-log figure img').waitFor();
  await capture(a, 'expert-inbox');
  console.log(
    'Author and second editor, rich text + illustration, inline partner search, visitor/widget/agent same-value edits during delayed responses passed.'
  );
});
