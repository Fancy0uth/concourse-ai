import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserLab, click, capture, noOverflow, has } from './m4-browser-kit.mjs';
import { guest, endpointMap } from './m4-lab-kit.mjs';

await browserLab(async ({ f, page }) => {
  const a = f.client(),
    b = f.client();
  await a.request('trial', {});
  await b.request('trial', {});
  const network = JSON.parse(await readFile(new URL('../docs/samples/venue.json', import.meta.url), 'utf8'));
  const checked = await a.request('venue/preview', { network, revision: 0 });
  await a.request('venue/publish', { network: checked.network, preview: checked.preview, revision: 0 });
  const data = await a.request('studio');
  const row = { question: '哪里可借用轮椅？', answer: '请至北展厅入口的志愿者服务台登记。' };
  const save = (fieldAnswers, status = 200) =>
    a.request('draft', { revision: data.revision, draft: { ...data.draft, fieldAnswers } }, status);
  await save([row, row], 400);
  await save([{ question: '没有答案', answer: '' }], 400);
  const { revision } = await save([row]);
  await a.request('preview', { revision, query: '路线' });
  await a.request('publish', {
    revision,
    note: '离线指引',
    channels: ['kiosk'],
    generations: { kiosk: endpointMap(data).kiosk.generation },
  });
  const ep = endpointMap(await a.request('studio'));
  assert(
    !JSON.stringify(
      await guest(f.origin, endpointMap(await b.request('studio')).kiosk).request('visit/field-guide')
    ).includes(row.answer)
  );
  await guest(f.origin, ep.web).request('visit/field-guide', null, 404);
  const p = await page('kiosk');
  await p.clock.install();
  const posts = [];
  p.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/api/visit/')) posts.push(r.url().split('/').at(-1));
  });
  const next = () => p.waitForResponse((r) => r.url().endsWith('/api/visit/field-guide'));
  const ready = next();
  await p.goto(f.origin + '/p/' + ep.kiosk.token);
  const snapshot = await (await ready).json();
  assert.deepEqual(Object.keys(snapshot).sort(), ['destinations', 'generation', 'network', 'tips']);
  assert.equal(snapshot.network.notices, undefined);
  assert.deepEqual(snapshot.tips, [row]);
  const started = p.waitForResponse((r) => r.url().endsWith('/api/visit/start'));
  const input = p.getByPlaceholder('输入目的地、商品或手册问题');
  await input.fill('仅当前会话可见的内容');
  await input.press('Enter');
  const { secret } = await (await started).json();
  await has(p, '仅当前会话可见的内容');
  await p.context().setOffline(true);
  await has(p, '离线指引');
  assert(!(await input.isVisible()));
  assert(!(await p.locator('body').innerText()).includes('仅当前会话'));
  await click(p, '云端会场');
  const route = p.locator('[aria-label="离线服务"] article');
  await has(route, /上楼 · 楼梯/);
  await p.getByLabel('无障碍路线').check();
  await has(route, /上楼 · 电梯/);
  assert(!(await route.innerText()).includes('上楼 · 楼梯'));
  await click(p, row.question);
  await has(p, row.answer);
  await capture(p, 'offline-guide');
  await p.setViewportSize({ width: 390, height: 844 });
  await noOverflow(p, 'offline');
  await capture(p, 'offline-phone', { fullPage: true });
  await a.request('venue/feed', { revision: 1, closed: ['east'] });
  const ended = p.waitForResponse((r) => r.url().endsWith('/api/visit/end'));
  const back = next();
  await p.context().setOffline(false);
  const refreshed = await (await back).json();
  assert(refreshed.network.edges.some((e) => e.id === 'east' && e.closed));
  assert.equal((await ended).status(), 204);
  await input.waitFor();
  await guest(f.origin, ep.kiosk, { secret }).request('visit/current', null, 410);
  assert.deepEqual(
    posts.filter((x) => !['touch', 'end'].includes(x)),
    ['start', 'chat']
  );
  await p.context().setOffline(true);
  await click(p, '云端会场');
  await has(route, /上楼 · 电梯/);
  await p.clock.fastForward(46000);
  assert(!(await route.isVisible()));
  await p.clock.fastForward(76000);
  await has(p, /离线资料已失效/);
  assert(!(await p.locator('body').innerText()).includes(row.question));
  const screen = guest(f.origin, ep.kiosk);
  await screen.request('visit/start', { generation: ep.kiosk.generation });
  await screen.request('visit/chat', { message: '主论坛无障碍路线' });
  const { code } = await screen.request('visit/issue', {});
  const phone = await page('venue-phone', 390, 844);
  await phone.goto(f.origin + '/p/' + ep.kiosk.token + '#claim=' + code);
  const header = phone.getByLabel('当前任务');
  await has(header, /云端会场/);
  const notice = phone.getByLabel('最新路线');
  const draft = phone.getByLabel('手机追问');
  await draft.fill('下一场还有座位吗');
  await a.request('venue/feed', { revision: 2, closed: ['elevator'] });
  // 30 s polling is disabled by the shorter wait. Require the push in both directions.
  await phone.getByText(/当前路线不通/).waitFor({ timeout: 5000 });
  assert.equal(await draft.inputValue(), '下一场还有座位吗');
  await a.request('venue/feed', { revision: 3, closed: [] });
  await phone.getByText(/已改道.*无障碍.*电梯.*77 米/).waitFor({ timeout: 5000 });
  assert.equal(await draft.inputValue(), '下一场还有座位吗');
  await noOverflow(phone, 'route update');
  await capture(phone, 'route-update');
  const revised = structuredClone(network);
  const forum = revised.nodes.find((n) => n.id === 'forum');
  forum.destination = false;
  const diff = await a.request('venue/preview', { network: revised, revision: 4 });
  await a.request('venue/publish', { network: diff.network, preview: diff.preview, revision: 4 });
  await phone.getByText(/原目的地已下线/).waitFor({ timeout: 5000 });
  assert(!(await phone.getByLabel('室内导航').isVisible()));
  await phone.reload();
  await notice.waitFor();
  await a.request('channels/kiosk/offline', { generation: ep.kiosk.generation });
  await has(phone, /会话已结束|已下线|已停用|已失效|暂不可用/);
  assert(!(await draft.isVisible()));
  assert(!(await notice.isVisible()));
  await p.context().setOffline(false);
  await has(p, /渠道暂不可用|已下线|已停用/);
  assert(!(await p.locator('body').innerText()).includes(row.question));
  assert(!(await input.isVisible()));
  console.log(
    'Offline OK | real Chrome disconnect, memory-only public subset, tenant, cached closures, accessible route, 45s reset, 120s purge, retire, no replay, revoked.'
  );
});
