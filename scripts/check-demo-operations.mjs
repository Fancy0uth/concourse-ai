import assert from 'node:assert/strict';
import { mkdir, readFile, rmdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { chrome, testServer } from './test-server.mjs';
import { preparePilotMetrics } from '../server/demo-operations.mjs';
import { createDefaultState } from '../server/seed.mjs';

const app = await testServer(),
  api = app.api;
const db = join(app.dir, 'livex-db.json');
const disk = async () => JSON.parse(await readFile(db, 'utf8'));
const overview = () => api('bootstrap');
const feedback = (key, replyId, outcome = 'resolved', status = 200) =>
  api('visit/product-feedback', { replyId, outcome }, { key, status });
async function withFailedWrite(action) {
  await mkdir(db + '.tmp');
  try {
    await action();
  } finally {
    await rmdir(db + '.tmp');
  }
}
let browser;
try {
  const state = createDefaultState();
  const [tag, other, guide] = state.qrCodes;
  assert.equal(guide.sku, 'T2-GUIDE');
  guide.sku = 'UA858-B12';
  const custom = { ...guide, batch: 'custom' };
  const kept = { ...guide, title: '航站楼专属牌' };
  const upgraded = { ...guide, scans: 7 };
  const migrated = { kind: 'product', product: { ...guide, guide: true } };
  preparePilotMetrics({
    ...createDefaultState(),
    qrCodes: [custom, kept, upgraded],
    visits: { prior: migrated },
  });
  assert.equal(custom.sku, 'UA858-B12');
  assert.equal(kept.sku, 'UA858-B12');
  assert.equal(upgraded.sku, 'T2-GUIDE');
  assert.equal(upgraded.scans, 7);
  assert.equal(migrated.product.sku, 'T2-GUIDE');
  assert(state.qrCodes.every((t) => !t.scans && !Object.hasOwn(t, 'selfResolvedRate')));
  assert.equal(state.tickets.length + state.knowledgeGaps.length + state.hrRequests.length, 0);
  delete tag.scanOrigin;
  Object.assign(tag, { scans: 429, selfResolvedRate: 91 });
  state.tickets.push({ id: 'ZD-4082', subject: '企业批量采购 12 台门禁摄像头发票开具', status: 'open' });
  state.knowledgeGaps.push(
    { id: 'gap-1', query: '宠物托运箱在 T2 哪个柜台办理？', count: 14 },
    { id: 'gap-2', query: '自定义问题', count: 5 }
  );
  await writeFile(db, JSON.stringify(state));
  await app.start();
  const before = await overview();
  assert.equal(before.qrCodes[0].scans, 0);
  assert.equal(before.qrCodes[2].sku, 'T2-GUIDE');
  assert.equal(before.tickets[0].sample, true);
  assert.deepEqual(
    before.knowledgeGaps.map((g) => g.query),
    ['自定义问题']
  );
  assert.doesNotMatch(JSON.stringify(before.qrCodes), /selfResolvedRate/);
  const example = before.qrCodes[2];
  const preview = await api('chat', {
    message: example.starterPrompt,
    channel: 'qr-connect',
    skuScope: example.sku,
    language: 'zh-CN',
  });
  assert.match(preview.assistantMessage.text, /B12.*165 米[\s\S]*星巴克.*129 米/);
  assert.equal((await overview()).qrCodes[2].scans, 0);
  const key = (await api('visit/start', {})).secret;
  await feedback(key, 'unknown', 'resolved', 403);
  await feedback('not-a-visit', 'unknown', 'resolved', 410);
  const a = await api('visit/product', { assetId: tag.id });
  const b = await api('visit/product', { assetId: other.id });
  await feedback(a.secret, a.session.messages[0].id, 'resolved', 409);
  const question = async (v) =>
    (
      await api('visit/chat', { message: '请帮忙看看 13800000000 的设备指示灯为什么闪烁' }, { key: v.secret })
    ).session.messages.at(-1).id;
  const stale = await question(a);
  const id = await question(a);
  await feedback(a.secret, stale, 'resolved', 409);
  await feedback(a.secret, id, 'unknown', 400);
  await feedback(b.secret, id, 'resolved', 409);
  const n = await question(b);
  await withFailedWrite(async () => {
    await feedback(b.secret, n, 'assistance', 503);
    assert.equal((await overview()).tickets.length, 1);
    assert.equal(
      (await api('visit/current', undefined, { key: b.secret })).session.productOutcome,
      undefined
    );
    await api('qrcodes', { sku: 'T1', batch: 'B1', title: 'test' }, { status: 503 });
    assert.equal((await overview()).qrCodes.length, state.qrCodes.length);
  });
  const [one, two] = await Promise.all([
    feedback(b.secret, n, 'assistance'),
    feedback(b.secret, n, 'assistance'),
  ]);
  assert.equal(one.ticketId, two.ticketId);
  assert.match(one.ticketId, /^LOCAL-/);
  await feedback(b.secret, n, 'resolved', 409);
  await feedback(a.secret, id);
  const recorded = await overview();
  assert.equal(recorded.tickets.length, 2);
  assert.doesNotMatch(recorded.tickets[0].subject, /13800000000/);
  assert.equal(recorded.tickets[0].id, one.ticketId);
  assert.deepEqual(
    recorded.qrCodes.map((t) => [t.scans, t.outcomes.resolved, t.outcomes.assistance]),
    [
      [1, 1, 0],
      [1, 0, 1],
      [0, 0, 0],
    ]
  );
  await app.stop();
  const saved = await disk();
  assert.equal(saved.previousPackageMetrics[0].scans, 429);
  assert.equal(saved.previousSampleGaps[0].count, 14);
  await app.start();
  assert.deepEqual(await feedback(b.secret, n, 'assistance'), one);
  assert.deepEqual((await overview()).qrCodes, recorded.qrCodes);
  assert.equal((await disk()).previousPackageMetrics.length, 1);

  const chat = (message) => api('chat', { channel: 'digital-web', agentRole: 'support', message });
  const first = await chat('月台寄存柜丢失钥匙如何补办');
  const second = await chat('月台寄存柜丢失钥匙如何补办');
  assert.equal((await overview()).knowledgeGaps.find((g) => g.query.includes('寄存柜'))?.count, 2);
  const base = 'sessions/' + first.session.id;
  await api('sessions/unknown/takeover', { enabled: true }, { status: 410 });
  await api(base + '/operator-reply', { text: '未接管' }, { status: 409 });
  await withFailedWrite(async () => {
    await api(base + '/takeover', { enabled: true }, { status: 503 });
    assert.ok(!(await api(base)).session.humanTakeover);
  });
  await api(base + '/takeover', { enabled: true });
  const reply = { text: '请记录设备型号', requestId: randomUUID() };
  await withFailedWrite(async () => {
    await api(base + '/operator-reply', reply, { status: 503 });
    assert.equal((await api(base)).session.messages.filter((m) => m.text.includes(reply.text)).length, 0);
  });
  await Promise.all([api(base + '/operator-reply', reply), api(base + '/operator-reply', reply)]);
  await api(base + '/operator-reply', { ...reply, text: '变化' }, { status: 409 });
  assert.equal((await api(base)).session.messages.filter((m) => m.text.includes(reply.text)).length, 1);
  assert.equal((await api(base)).session.messages.filter((m) => m.text.includes('人工坐席已接入')).length, 1);

  browser = await chromium.launch({ executablePath: chrome, headless: true });
  const [station, mobile] = await Promise.all([
    browser.newPage({ viewport: { width: 1440, height: 990 } }),
    browser.newPage({ viewport: { width: 390, height: 844 } }),
  ]);
  const errors = [];
  for (const p of [station, mobile]) {
    p.setDefaultTimeout(8500);
    p.on('pageerror', (e) => errors.push(e.message));
  }
  const click = (p, name) => p.getByRole('button', { name, exact: true }).click();
  await station.goto(app.base);
  await click(station, 'QR Connect 扫码');
  const row = station.getByText(tag.title, { exact: true }).locator('xpath=ancestor::div[.//a][1]');
  assert.doesNotMatch(await station.locator('body').innerText(), /自愈率|429 次/);
  await row.getByText('确认解决 1').waitFor();
  await mobile.goto(app.base + '/?product=' + tag.id);
  await mobile.getByRole('heading', { name: tag.title }).waitFor();
  assert.equal(await mobile.getByRole('region', { name: '包装码反馈' }).count(), 0);
  const ask = mobile.getByLabel('手机追问');
  await ask.fill('Wyze Cam v4 的配网步骤');
  await ask.press('Enter');
  const button = mobile.getByRole('button', { name: '已解决', exact: true });
  await button.waitFor();
  await mobile.getByText(/单按一次 SETUP/).waitFor();
  assert.match(await mobile.locator('body').innerText(), /请勿长按/);
  await mobile.route(
    '**/api/visit/product-feedback',
    (r) => r.fulfill({ status: 503, json: { error: '测试保存失败' } }),
    { times: 1 }
  );
  await button.click();
  await mobile.getByRole('alert').filter({ hasText: '测试保存失败' }).waitFor();
  await button.click();
  await mobile.getByText('已记录本次问题解决。').waitFor();
  await row.getByText('确认解决 2').waitFor();
  await mobile.reload();
  await mobile.getByText('已记录本次问题解决。').waitFor();
  assert.equal(await button.count(), 0);
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.LIVEX_EVIDENCE) {
    await mobile.screenshot({ path: join(process.env.LIVEX_EVIDENCE, 'pilot-feedback.png'), fullPage: true });
    await row.screenshot({ path: join(process.env.LIVEX_EVIDENCE, 'pilot-label.png') });
  }
  await mobile.goto(app.base + '/?product=' + tag.id);
  await click(mobile, '查看使用指引');
  await mobile.getByText(/单按一次 SETUP/).waitFor();
  await row.getByText('未反馈 1').waitFor();
  await mobile.goto(app.base + '/?product=' + other.id);
  await click(mobile, '42 码还有货吗');
  await mobile.getByLabel('当前任务').getByText('余 3', { exact: true }).waitFor();
  await mobile.goto(app.base + '/?product=qr-boarding-pass');
  await mobile.getByLabel('当前任务').getByText(/B12/).first().waitFor();
  await mobile.getByText('T2 示例路线 · 场馆导览').waitFor();
  assert.doesNotMatch(await mobile.locator('body').innerText(), /UA858|旧金山/);
  await click(mobile, '去咖啡店');
  await mobile
    .getByLabel('当前任务')
    .getByText(/星巴克/)
    .first()
    .waitFor();
  if (process.env.LIVEX_EVIDENCE)
    await mobile.screenshot({ path: join(process.env.LIVEX_EVIDENCE, 'pilot-boarding.png') });
  await click(station, 'Agent Studio 中台');
  const kpi = station.getByText('本机待处理工单', { exact: true }).locator('..');
  assert.match(await kpi.innerText(), /工单\s*1\s*不含/);
  await station.getByRole('button', { name: /人工实时接管台/ }).click();
  const choose = (id) => station.getByRole('button', { name: new RegExp(id) }).click();
  const draft = station.getByLabel('坐席回复');
  const send = station.getByRole('button', { name: '人工发送', exact: true });
  await choose(first.session.id);
  await draft.fill('甲访客的草稿');
  await choose(second.session.id);
  assert.equal(await draft.inputValue(), '');
  assert(await send.isDisabled());
  await draft.fill('乙访客的草稿');
  await choose(first.session.id);
  assert.equal(await draft.inputValue(), '甲访客的草稿');
  await station.route(
    '**/operator-reply',
    (r) => r.fulfill({ status: 503, json: { error: '本机记录未保存' } }),
    { times: 1 }
  );
  await send.click();
  await station.getByRole('alert').filter({ hasText: '本机记录未保存' }).waitFor();
  assert.equal(await draft.inputValue(), '甲访客的草稿');
  let unblock;
  const delay = new Promise((r) => {
    unblock = r;
  });
  await station.route(
    '**/operator-reply',
    async (r) => {
      await delay;
      await r.continue();
    },
    { times: 1 }
  );
  const arriving = station.waitForRequest((r) => r.url().endsWith('operator-reply'));
  await send.click();
  await arriving;
  try {
    await draft.fill('');
    await draft.fill('甲访客的草稿');
    await choose(second.session.id);
    assert.equal(await draft.inputValue(), '乙访客的草稿');
  } finally {
    unblock();
  }
  await choose(first.session.id);
  await station.getByText('【人工坐席】甲访客的草稿', { exact: true }).waitFor();
  assert.equal(await draft.inputValue(), '甲访客的草稿');
  assert.ok(
    !(await api('sessions/' + second.session.id)).session.messages.some((m) => m.text.includes('甲访客'))
  );
  assert.deepEqual(errors, []);
  await browser.close();
  await app.stop();
  const latest = await disk();
  assert.equal(latest.qrCodes[0].scans, 3);
  assert.equal(latest.qrCodes[0].outcomes.resolved, 2);
  assert.equal(latest.tickets.length, 2);
  assert.equal(latest.sessions[first.session.id].messages.filter((m) => m.text.includes('甲访客')).length, 1);
  console.log(
    'Pilot metrics: historic fixtures separated, explicit packaging feedback + ticket, replay, failed writes, phone refresh, operator ownership and same-value draft isolation passed.'
  );
} finally {
  await browser?.close();
  await app.close();
}
