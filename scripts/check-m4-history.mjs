import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { guest, endpointMap } from './m4-lab-kit.mjs';
import { browserLab, click, has, capture, navigate, noOverflow } from './m4-browser-kit.mjs';

await browserLab(async ({ f, page }) => {
  const a = f.client(),
    b = f.client();
  await a.request('trial', {});
  await b.request('trial', {});
  const auditor = await f.member(a, 'auditor');
  const agent = await f.member(a, 'agent');
  const op = await f.member(a, 'ops');
  const studio = await a.request('studio');
  const m = endpointMap(studio);
  const web = guest(f.origin, m.web);
  const phrase = '白梅香气的存放地';
  const date = (offset) => new Date(Date.now() + 28800000 + offset * 86400000).toISOString().slice(0, 10);
  const range = { from: date(-8), to: date(1) };
  const search = (opts = {}, client = a, status = 200) =>
    client.request('history', { ...range, ...opts }, status);
  await search({ from: date(2) }, a, 400);
  await search({ from: '2026-02-30' }, a, 400);
  await search({ channel: 'employee' }, a, 400);
  await search({ from: date(-368) }, a, 400);
  await search({}, agent, 403);
  assert.equal((await search()).total, 0);
  const first = await web.start();
  await web.ask('=2+2 ' + phrase + ' 请联系 13998761111');
  await web.ask('雨伞借还柜的解锁口令是什么？');
  await web.act('finish', { resolved: true });
  await web.act('rate', { rating: 2 });
  const app = guest(f.origin, m.app);
  await app.start();
  await app.ask(phrase);
  await app.ask(phrase);
  const widget = guest(f.origin, m.widget, { from: f.partner().site });
  await widget.start();
  await widget.act('handoff');
  const scope = await search({ channel: 'web' }, op);
  assert.equal(scope.rows.length, 1);
  assert.equal(scope.rows[0].id, first.id);
  assert.equal(scope.rows[0].result, 'self');
  assert.equal(scope.days[0].rating, 2);
  assert.equal((await search({ flag: 'low' })).total, 1);
  assert.equal((await search({ result: 'live' })).total, 2);
  assert.equal((await search({ flag: 'handed' })).total, 1);
  assert.equal((await search({ flag: 'cited' })).total, 1);
  assert.equal((await search({ words: phrase })).total, 2);
  assert.equal((await search({ words: phrase }, b)).total, 0);
  const stats = await search();
  assert(stats.topics.some((x) => x.question === phrase && x.times === 2 && x.gap));
  assert.equal(JSON.stringify(stats).includes('13998761111'), false);
  const summary = await search({}, auditor);
  assert.equal(summary.total, 3);
  assert.deepEqual([summary.rows, summary.topics], [[], []]);
  await search({ words: phrase }, auditor, 403);
  await auditor.request('history/export', range, 403);
  await agent.request('history/export', range, 403);
  const csv = (await op.request('history/export', { ...range, words: phrase })).toString();
  assert(csv.includes('白梅香气') && csv.includes("'=2+2"));
  assert(!csv.includes('13998761111') && !csv.includes(web.key) && !csv.includes('widget'));
  const audit = (await auditor.request('audit')).rows.find((r) => r.action === 'history.export');
  assert(
    audit && audit.detail.messages >= 6 && audit.detail.hasSearch && !JSON.stringify(audit).includes(phrase)
  );
  const report = async () => (await a.request('report')).service;
  assert.equal((await report()).closed, 1);
  await a.request('draft', { revision: 1, draft: studio.draft });
  await a.request('preview', { revision: 2, query: '库存' });
  await a.request('publish', { revision: 2, note: '会话测试', channels: ['app'], generations: { app: 1 } });
  assert.equal((await report()).closed, 2);
  assert.equal((await report()).ratio, 0.5);
  assert.equal((await search({ result: 'unconfirmed' })).total, 1);
  for (let n = 0; n < 19; n++) await guest(f.origin, m.web).start();
  const second = await search({ page: 2 });
  assert.equal(second.rows.length, 2);
  assert.equal(second.total, 22);
  assert(second.rows.some((r) => r.id === first.id));
  const history = await page('history', 1440, 950);
  const [name, value] = a.headers().cookie.split('=');
  await history.context().addCookies([{ name, value, url: f.origin, httpOnly: true }]);
  await history.goto(f.origin);
  await navigate(history, 'operations');
  await click(history, '会话历史与趋势');
  await has(history, /已筛选 22/);
  await history.getByLabel('搜索脱敏消息文本').fill(phrase);
  await click(history, '查询');
  await has(history, /已筛选 2 次会话/);
  await capture(history, 'history', { fullPage: true });
  await noOverflow(history, 'history');
  const download = history.waitForEvent('download');
  await click(history, '导出脱敏记录');
  await click(history, '确认下载 CSV');
  const file = await download;
  const bytes = await readFile(await file.path());
  assert(bytes.toString().includes('未确认') && !bytes.toString().includes('接待中'));
  assert(
    bytes.toString() === csv.replaceAll('"接待中"', '"未确认"'),
    'Only the republished App result may change'
  );
  await file.delete();
  await history.setViewportSize({ width: 390, height: 844 });
  await history.locator('.lx-history-row').last().click();
  await history.locator('dialog .lx-thread-log').waitFor();
  await noOverflow(history, 'detail');
  await click(history, '关闭弹窗');
  await noOverflow(history, 'history narrow');
  await history.evaluate(() => window.scrollTo(0, 0));
  await capture(history, 'history-mobile');
  await history.locator('.lx-history-counters').scrollIntoViewIfNeeded();
  await history.locator('.lx-history-plot').evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await capture(history, 'history-chart-mobile');
  console.log(
    'History: Beijing dates, range, channel, result and text filters, stale generation, trends, pagination, auditor aggregate only, safe CSV download and audit passed.'
  );
});
