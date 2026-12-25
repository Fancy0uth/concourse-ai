import { scanCode } from './scan-qr.mjs';
// Run with node scripts/check-m1.mjs [--browser]. No writes to the project's data directory.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, writeFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const dir = await mkdtemp(join(tmpdir(), 'livex-g01-'));
const db = join(dir, 'livex-db.json');
let server, base;
async function start(publicOnly = false) {
  server = spawn(process.execPath, ['server/index.mjs'], {
    env: { ...process.env, LIVEX_HOST: '127.0.0.1', LIVEX_DATA_DIR: dir, LIVEX_PUBLIC_ONLY: publicOnly ? '1' : '0', PORT: '0' },
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [log] = await Promise.race([once(server.stdout, 'data'), once(server, 'exit').then(() => { throw Error('startup failed'); })]);
  base = String(log).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
}
async function stop() {
  if (server?.exitCode === null && !server.killed) {
    const done = once(server, 'exit');
    server.kill();
    await done;
  }
}
async function api(path, body, key, status = 200) {
  const r = await fetch(base + '/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(key && { Authorization: 'Bearer ' + key }) },
    body: body && JSON.stringify(body),
  });
  assert.equal(r.status, status, path + ' returned ' + r.status);
  return status === 200 ? r.json() : null;
}
const visit = (action, ...args) => api('visit/' + action, ...args);
const chat = async (key, message) => (await visit('chat', { message }, key)).session;
const dashboard = () => api('bootstrap');
const question = 'B12 登机口怎么走，顺便查 PUMA 42码';
async function checks() {
  await writeFile(db, JSON.stringify({ guardrails: { brandSafety: true }, analytics: { qrHandoffs: 118 },
    tickets: [{ id: 'fixture' }], avatars: [{ id: 'custom', name: 'test' }] }));
  await start();
  const before = await dashboard();
  const independent = (await visit('start', {})).secret;
  assert.equal((await chat(independent, 'B12 怎么走')).activeRouteId, 'b12');
  const split = await chat(independent, 'PUMA 42 码');
  assert.equal(split.activeRouteId, 'b12');
  assert.equal(split.activeProducts.length, 2);
  await api('sessions/' + split.id + '/takeover', {enabled:true});
  assert.equal((await chat(independent, '坐席测试')).messages.at(-1).role, 'user');
  await api('sessions/' + split.id + '/operator-reply', {text:'手机号 13800000001'});
  const operator = await visit('current', undefined, independent);
  assert.doesNotMatch(operator.session.messages.at(-1).text, /13800000001/);
  await visit('end', {}, independent, 204);
  const { secret: a } = await visit('start', {});
  const first = await chat(a, question);
  assert.equal(first.activeRouteId, 'b12');
  assert.equal(first.selectedSize, '42');
  assert.deepEqual(first.activeProducts.map(i => i.stockBySize[42]), [3, 1]);
  const legacy = await api('chat', { message: question, channel: 'physical-kiosk' });
  assert.equal(legacy.session.activeRouteId, 'b12');
  assert.equal(legacy.session.activeProducts.length, 2);
  // A dropped gate letter must not turn the route question into a size change.
  for (const text of ['12登机口怎么走？', '12 号登机口在哪', 'how do I get to gate 12', 'B 12 登机口怎么走']) {
    const nav = await chat(a, text);
    assert.equal(nav.selectedSize, '42', text);
    assert.equal(nav.activeProducts.length, 2);
    assert.doesNotMatch(nav.messages.at(-1).text, /暂无该规格|码：|PUMA Velocity/);
  }
  assert.equal((await chat(a, '我要去星巴克')).activeRouteId, 'starbucks');
  for (const text of [
    '你，1二登机口怎么走？', '一2号登机口怎么走？', '去十2登机口', '一十二登机口怎么走',
    '去１２号登机门', '登机口 12', 'Gate12', 'How do I get to gate 12?'
  ]) {
    const uncertain = await chat(a,text);
    assert.equal(uncertain.confirmTarget,'b12',text);
    assert.equal(uncertain.activeRouteId,'starbucks',text);
    assert.equal(uncertain.selectedSize,'42',text);
  }
  for (const [text,expected] of [
    ['比12还是12登机口。',/多个门号/],
    ['十二号还是12号登机门',/多个门号/],
    ['Gate B12 or Gate B12?',/多个门号/],
    ['请带我去12号登机。',/目的地全名/],
    ['F法等机口在第几层。',/目的地全名/],
  ]) {
    assert.equal((await chat(a, '12号登机口在哪？')).confirmTarget,'b12');
    const held=await chat(a,text);
    assert.equal(held.activeRouteId,'starbucks',text);
    assert(!held.confirmTarget,text);
    assert.equal(held.selectedSize,'42',text);
    assert.match(held.messages.at(-1).text,expected,text);
    assert.equal((await chat(a, '是的')).activeRouteId,'starbucks',text);
    const kiosk = await api('chat', {message:text,channel:'physical-kiosk'});
    assert.match(kiosk.session.messages.at(-1).text,expected,text);
    assert(!kiosk.session.confirmTarget);
  }
  for (const text of [
    '112登机口怎么走？', 'B112登机口', 'A12登机口', 'B一二三登机口', '一百一十二登机口', 'A 12登机口',
    'B12还是医疗站？', '休息室或者 B12？', 'B2 登机口怎么走？', '去 B一百一十二登机口', 'Gate A 12', 'gate 112', 'gate 12A', 'B12 登机口还是 A12 登机口？'
  ]) {
    const unknown = await chat(a,text);
    assert.equal(unknown.activeRouteId,'starbucks',text);
    assert(!unknown.confirmTarget,text);
    assert.equal(unknown.selectedSize,'42',text);
  }
  assert.equal((await chat(a, '是的')).activeRouteId, 'starbucks', 'Unknown gate must clear pending confirmation');
  // A refusal must consume an earlier gate prompt and cannot change a previous task.
  for(const text of ['取消 B12','别往B12导航','Do not route me to Gate B12','不要找航道B12登机。','我不需要领路至 B-12']) {
    assert.equal((await chat(a,'去 12 号登机口')).confirmTarget,'b12');
    const denied=await chat(a,text);
    assert.equal(denied.activeRouteId,'starbucks',text);
    assert(!denied.confirmTarget);
    assert.match(denied.messages.at(-1).text,/没有开启新路线|No new route/);
    assert.equal((await chat(a,'是的')).activeRouteId,'starbucks',text);
  }
  for (const text of ['UA858', '今天 UA 858 是哪个登机口？', '航班 CX123 从 B12 起飞吗？', 'Which gate for flight UA858?']) {
    const noFlight = await chat(a,text);
    assert.equal(noFlight.activeRouteId,'starbucks',text);
    assert(!noFlight.confirmTarget);
    assert.match(noFlight.messages.at(-1).text,/示例路网|T2 map is a demo/,text);
  }
  const nearby = await chat(a,'B12 附近有星巴克吗？');
  assert.equal(nearby.activeRouteId,'starbucks');
  assert.match(nearby.messages.at(-1).text,/129 米/);
  const visitBoth=await chat(a,'去 B12 登机口怎么走？附近有没有星巴克？');
  assert.equal(visitBoth.activeRouteId,'b12');
  assert.equal(visitBoth.navigation.distanceMeters,165);
  assert.match(visitBoth.messages.at(-1).text,/165 米[\s\S]*星巴克.*129 米/);
  const stepFree=await chat(a,'不要走楼梯，去 B12');
  assert.equal(stepFree.activeRouteId,'b12');
  assert.equal(stepFree.preferences.mode,'accessible');
  assert(stepFree.navigation.steps.every(s=>s.kind!=='stairs'));
  assert.equal((await chat(a,'走最快路线去星巴克')).activeRouteId,'starbucks');
  for (const text of ['Ｂ１２登机口', '去 B 一十二 登机口', 'gate B-12', '去B十二登机门']) {
    const exact = await chat(a, text);
    assert.equal(exact.activeRouteId, 'b12', text);
    assert(!exact.confirmTarget, text);
    assert.equal(exact.selectedSize, '42', text);
    assert.equal((await chat(a, '去星巴克')).activeRouteId, 'starbucks');
  }
  for (const letter of ['A', '是字母Ａ', 'letter A']) {
    const request=await chat(a,'12号登机口怎么去？');
    assert.equal(request.confirmTarget,'b12');
    const wrong=await chat(a,letter);
    assert.equal(wrong.activeRouteId,'starbucks');
    assert.match(wrong.messages.at(-1).text,/A12/);
    assert(!wrong.confirmTarget);
    assert.equal((await chat(a,'是的')).activeRouteId,'starbucks');
    assert.equal((await chat(a,'B')).activeRouteId,'starbucks');
  }
  for(const letter of ['B','字母是 B','Ｂ。','the letter is B']){
    assert.equal((await chat(a,'12号登机口怎么去？')).confirmTarget,'b12');
    const ok=await chat(a,letter);
    assert.equal(ok.activeRouteId,'b12',letter);
    assert(!ok.confirmTarget);
    assert.equal((await chat(a,'去星巴克')).activeRouteId,'starbucks');
  }
  for(const text of ['比','不是字母 B','字母 B 还是 A','B2','AB','B?']){
    assert.equal((await chat(a,'12号登机口怎么去？')).confirmTarget,'b12');
    const refused=await chat(a,text);
    assert.equal(refused.activeRouteId,'starbucks',text);
    assert(!refused.confirmTarget,text);
  }
  for (const q of ['12号还是21号登机口。', '12号还是21号登机。', '12号还是21号登记。', '12 还是 21', 'Gate 12 or 21', '12 号或 21 号登机门']) {
    const stable = await chat(a, q);
    assert.equal(stable.activeRouteId, 'starbucks', q);
    assert(!stable.confirmTarget);
    assert.equal(stable.selectedSize, '42', q);
    assert.doesNotMatch(stable.messages.at(-1).text, /货架|PUMA|¥|跑鞋|库存/i, q);
  }
  for (const reply of ['字母笔。', '字母爱叶。', '字母 B 还是 A', '不是字母 B', '不是字母币。', 'letter bee', 'B?']) {
    assert.equal((await chat(a,'带我去12号登机口')).confirmTarget, 'b12');
    const rejected = await chat(a, reply);
    assert.equal(rejected.activeRouteId, 'starbucks', reply);
    assert(!rejected.confirmTarget);
    assert.equal(rejected.selectedSize, '42', reply);
    assert.match(rejected.messages.at(-1).text, /完整门号|保留当前/, reply);
    assert.equal((await chat(a, '是的')).activeRouteId, 'starbucks');
  }
  const clarify = await chat(a, '去 12 号登机口，顺便查 PUMA 43 码');
  assert.equal(clarify.activeRouteId, 'starbucks');
  assert.match(clarify.messages.at(-1).text, /请确认/);
  assert.equal(clarify.selectedSize, '43');
  assert.equal((await chat(a, '是的')).activeRouteId, 'b12');
  const second = await chat(a, '换成 44 码');
  assert.match(second.messages.at(-1).text, /暂时无货/);
  assert.equal(second.activeRouteId, 'b12');
  assert.match((await chat(a, '换成 49 码')).messages.at(-1).text, /暂无该规格/);
  await chat(a, '42码');
  const { code: previous } = await visit('issue', {}, a);
  const { code } = await visit('issue', {}, a);
  await visit('claim', { code: previous }, null, 410);
  assert.equal((await dashboard()).analytics.qrHandoffs, before.analytics.qrHandoffs);
  const codes = await Promise.all([1,2].map(() => fetch(base + '/api/visit/claim', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
  })));
  assert.deepEqual(codes.map(r => r.status).sort(), [200,410]);
  const mobile = await codes.find(r => r.ok).json();
  assert.equal(mobile.session.selectedSize, '42');
  await api('bootstrap', undefined, mobile.secret, 403);
  await api('events/stream', undefined, mobile.secret, 403);
  await api('sessions/' + mobile.session.id, undefined, undefined, 410);
  await visit('current', undefined, a, 410);
  await visit('chat', { message: 'late' }, a, 410);
  const coffee = await chat(mobile.secret, '附近有咖啡店吗');
  assert.equal(coffee.activeRouteId, 'starbucks');
  assert.equal(coffee.activeProducts.length, 2);
  const { secret: b } = await visit('start', {});
  assert.equal((await chat(b, '去医疗站')).activeProducts.length, 0);
  const abandoned = await visit('issue', {}, b);
  await visit('end', {}, b, 204);
  await visit('claim', abandoned, null, 410);
  const urls = [];
  for (const batch of ['A','B']) {
    const { item } = await api('qrcodes', { sku: 'PUMA-VN3-42', title: 'sample', batch });
    urls.push(item.id);
    const open = await visit('product', { assetId: item.id });
    assert.equal(open.product.batch, batch);
    assert.equal(open.session.activeProducts.length, 1);
    await visit('current', undefined, open.secret);
    assert.equal((await dashboard()).qrCodes.find(q => q.id === item.id).scans, 1);
  }
  const scan1 = await visit('product', { assetId: urls[0] });
  await chat(scan1.secret, 'private');
  const scan2 = await visit('product', { assetId: urls[0] });
  assert.notEqual(scan1.session.id, scan2.session.id);
  assert.equal(scan2.session.messages.length, 1);
  await visit('issue', {}, scan2.secret, 403);
  await visit('current', undefined, mobile.session.id, 410);
  assert.ok(!(await dashboard()).activeSessions.some(s => s.id === mobile.session.id));
  const discounted = await api('stripe/action', { action: 'discount_50' });
  const again = await api('stripe/action', { action: 'discount_50' });
  assert.equal(discounted.analytics.churnSavedDollars, again.analytics.churnSavedDollars);
  const { secret: c } = await visit('start', {});
  const stale = await visit('issue', {}, c);
  const { secret: d } = await visit('start', {});
  const idle = await visit('issue', {}, d);
  await stop();
  const fixture = JSON.parse(await readFile(db, 'utf8'));
  const screens = Object.values(fixture.visits).filter(v => v.kind === 'screen');
  assert.equal(screens.length, 2);
  assert.ok(Math.abs(screens[0].codeUntil - screens[0].expiresAt - (1800000 - 45000)) < 1000);
  screens[0].codeUntil = Date.now() - 1;
  screens[1].expiresAt = Date.now() - 1;
  await writeFile(db, JSON.stringify(fixture));
  await start();
  await visit('claim', stale, null, 410);
  await visit('claim', idle, null, 410);
  await visit('claim', { code }, null, 410);
  const restored = await visit('current', undefined, mobile.secret);
  assert.equal(restored.session.activeRouteId, 'starbucks');
  assert.equal(restored.session.selectedSize, '42');
  const after = await dashboard();
  assert.equal(after.analytics.claimedVisits, 1);
  assert.equal(after.analytics.issuedVisits, 4);
  assert.equal(after.analytics.continuedVisits, 1);
  assert.equal(after.tickets[0].id, 'fixture');
  assert.equal(after.avatars[0].id, 'custom');
  assert.deepEqual(after.knowledgeBase, before.knowledgeBase);
  await legacyBoundaries(after);
  await stop();
  await start(true);
  await api('bootstrap', undefined, null, 403);
  await api('events/stream', undefined, null, 403);
  await visit('current', undefined, mobile.secret);
  console.log('G01–G08 API and R4 repeated discount passed, isolated JSON restart passed');
  await stop();
}

async function legacyBoundaries(before) {
  const send = async (agentRole, message, language='zh-CN') => {
    const channel = agentRole === 'phone' ? 'phone-agent' : 'digital-web';
    const res = await api('chat', { agentRole, message, channel, language });
    return res.assistantMessage;
  };
  const lookup = await send('hr', '查询年假余额');
  assert.match(lookup.text, /样例员工/);
  assert.equal((await dashboard()).hrRequests.length,before.hrRequests.length);
  // Reserve the staging filename as an empty directory to induce a write error.
  await mkdir(db + '.tmp');
  try {
    await api('chat', {agentRole:'hr', message:'提交年假申请', channel:'digital-web'}, null, 503);
    await api('chat', {agentRole:'support', message:'创建工单', channel:'digital-web'}, null, 503);
    const rejected = await dashboard();
    assert.equal(rejected.hrRequests.length, before.hrRequests.length);
    assert.equal(rejected.tickets.length, before.tickets.length);
  } finally {
    await rmdir(db + '.tmp');
  }
  assert.equal((await send('hr','如何申请年假')).uiPayload,null);
  assert.equal((await send('phone','想了解人工智能产品')).uiPayload,null);
  const draft = await send('hr', '帮我发起年假申请');
  assert.equal(draft.uiPayload.request.status,'pending');
  assert.equal(draft.uiPayload.request.approver,'未送审');
  assert.equal(draft.toolCalls[0].output.external,false);
  await send('phone','不要预约，只问报价');
  assert.equal((await dashboard()).tickets.length,before.tickets.length);
  for (const query of [
    '请不要建立工单', '我只是想知道如何申请售后工单', '摄像机不要转人工',
    '不要退款 800，也不用建工单', 'How do I create a support ticket?', "Don't open a ticket",
  ]) {
    const response = await send('support', query);
    assert.equal(response.uiPayload, null, query);
    assert.equal(response.toolCalls.length, 0, query);
    assert.doesNotMatch(response.text, /SETUP|已创建|已退款/);
  }
  const unknown = await send('support', '能帮我查一下进度吗？');
  assert.match(unknown.text, /还没找到/);
  assert.equal((await dashboard()).tickets.length,before.tickets.length);
  const booking = await send('phone','帮我预约产品演示');
  assert.match(booking.text,/本机工单/);
  assert.equal(booking.uiPayload.booking.smsConfirmed,false);
  assert.equal(booking.uiPayload.booking.leadScore,undefined);
  const transfer = await send('phone','转人工预约顾问');
  assert.match(transfer.text,/没有接通外线/);
  const refund = await send('support','退款 ¥500');
  assert.match(refund.text,/未退款/);
  const support = await send('support','Please create a support ticket','en-US');
  assert.match(support.text,/Local support ticket/);
  await stop();
  await start();
  const disk = await dashboard();
  assert.equal(disk.hrRequests[0].id,draft.uiPayload.request.id);
  assert.equal(disk.tickets.length,before.tickets.length+4);
  for(const response of [booking,transfer,refund,support]){
    const {ticket} = response.uiPayload;
    assert.match(ticket.id,/^LOCAL-/);
    assert.equal(response.toolCalls[0].output.external,false);
    assert.equal(disk.tickets.find(t=>t.id===ticket.id).status,'open');
  }
  console.log('Local-only HR drafts, booking intent, callback, refund denial and support queue persisted without provider claims.');
}

async function browserCheck() {
  await unlink(db);
  await start();
  const { chromium } = createRequire(import.meta.url)('playwright');
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true });
  try {
    const errors = [];
    async function page(width) {
      const p = await browser.newPage({ viewport: { width, height: 915 } });
      p.setDefaultTimeout(6500);
      p.on('pageerror', e => errors.push(e.message));
      p.on('request', req => {
        if (/\/api\/(bootstrap|events|sessions)/.test(req.url())) errors.push(req.url());
      });
      return p;
    }
    const k = await page(1440);
    const m = await page(390);
    const b = await page(390);
    await k.goto(base + '/?kiosk');
    const typeGate=k.getByPlaceholder('输入目的地、商品或手册问题');
    const editGate=k.getByRole('button',{name:'补充字母',exact:true});
    const issue=async text=>{
      const got=k.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/api/visit/chat');
      await typeGate.fill(text);
      await typeGate.press('Enter');
      const response=await got;
      assert(response.ok());
      return (await response.json()).session;
    };
    await issue('去星巴克');
    // A manual keypad is available even when the kiosk has no microphone
    // or system keyboard. Never infer missing digits or commit on dismissal.
    const entry = k.getByRole('button', { name: '手输门号', exact: true });
    const modal = k.getByRole('dialog', { name: '输入登机口' });
    const key = name => modal.getByRole('button', { name, exact: true });
    const currentCode = modal.getByLabel('已输入门号');
    const submissions = [];
    const track = req => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/visit/chat')
        submissions.push(req.postDataJSON().message);
    };
    k.on('request', track);
    await entry.click();
    assert.equal(await currentCode.textContent(), '—');
    assert(await key('查询路线').isDisabled());
    await key('C').click();
    await key('0').click();
    await key('1').click();
    await key('2').click();
    assert.equal(await currentCode.textContent(), 'C012');
    await key('退格').click();
    assert.equal(await currentCode.textContent(), 'C01');
    await k.keyboard.press('Escape');
    await modal.waitFor({ state: 'hidden' });
    await typeGate.fill('草稿');
    assert(await entry.isDisabled());
    await typeGate.fill('');
    await entry.click();
    assert.equal(await currentCode.textContent(), '—');
    await k.keyboard.type('b12345');
    assert(await key('查询路线').isDisabled());
    await key('清空').click();
    await key('B').click();
    await k.keyboard.type('12');
    assert.equal(await currentCode.textContent(), 'B12');
    assert.deepEqual(submissions, []);
    const gateResponse = k.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/visit/chat');
    await key('查询 B12 路线').click();
    assert.equal((await (await gateResponse).json()).session.activeRouteId, 'b12');
    assert.deepEqual(submissions, ['B12 登机口怎么走']);
    k.off('request', track);
    console.log('Manual gate entry: literal input, no prefill, cancel, overlong, unsubmitted draft and explicit confirmation passed');
    await issue('去星巴克');
    for(const letter of ['A','B']){
      assert.equal((await issue('去十二号登机口')).confirmTarget,'b12');
      await editGate.click();
      assert(await typeGate.evaluate(el=>el===document.activeElement));
      const result=await issue(letter);
      assert.equal(result.activeRouteId,letter==='A'?'starbucks':'b12');
      await editGate.waitFor({state:'hidden'});
      await k.getByLabel('当前任务',{exact:true}).locator('strong').first()
        .filter({hasText:letter==='A'?/星巴克/:/B12/}).waitFor();
    }
    await k.getByText('B12 路线 + 42 码库存').click();
    await k.getByLabel('当前任务').getByText('余 3', {exact: true}).waitFor();
    await k.getByText('生成接力码').click();
    const href = await scanCode(k, '路线接力二维码', '新标签页独立打开');
    await m.goto(href);
    await m.getByLabel('当前任务').getByText(/B12/).waitFor();
    await k.getByLabel('当前任务').waitFor({ state: 'detached' });
    await b.goto(href);
    await b.getByText(/已失效/).waitFor();
    await m.reload();
    await m.getByText('附近有咖啡店吗？').click();
    await m.getByLabel('当前任务').getByText(/星巴克/).waitFor();
    await m.getByLabel('当前任务').getByText('余 3', {exact: true}).waitFor();
    assert.ok(await m.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await k.getByPlaceholder(/输入目的地/).fill('去医疗站');
    await k.getByRole('button',{name:'发送'}).click();
    await k.getByLabel('当前任务').getByText(/医疗站/).waitFor();
    assert.doesNotMatch(await k.getByLabel('当前任务').innerText(), /PUMA/);
    await k.getByText('生成接力码').click();
    await b.goto(await scanCode(k, '路线接力二维码', '新标签页独立打开'));
    await b.getByLabel('当前任务').getByText(/医疗站/).waitFor();
    assert.doesNotMatch(await b.getByLabel('当前任务').innerText(), /PUMA/);
    assert.equal((await dashboard()).analytics.claimedVisits, 2);
    const item = (await dashboard()).qrCodes[0];
    const studio = await browser.newPage({ viewport: { width: 1440, height: 915 } });
    await studio.goto(base);
    await studio.getByRole('button', { name: 'QR Connect 扫码' }).click();
    const expected = '/?product=' + encodeURIComponent(item.id);
    const productLink = studio.locator('a[href="' + expected + '"]');
    const destination = await scanCode(studio, '包装二维码 ' + item.id, productLink);
    assert.equal(destination, base + expected);
    await studio.getByRole('button',{name:/Digital AI 6大智能体/}).click();
    await studio.getByRole('button',{name:/Phone 语音电话/}).click();
    const countBeforeCall = (await dashboard()).tickets.length;
    const started = studio.waitForResponse(r=>r.url().endsWith('/api/chat'));
    await studio.getByRole('button',{name:'模拟拨通企业热线'}).click();
    const simulated = (await (await started).json()).session;
    assert.equal(simulated.channel,'phone-agent');
    assert.match(simulated.customerLabel,/本机模拟来电/);
    await studio.getByRole('button',{name:/挂断/}).waitFor();
    assert.equal((await dashboard()).tickets.length,countBeforeCall);
    await studio.getByRole('button',{name:/模拟来电/}).click();
    await studio.getByText('未发送短信',{exact:true}).waitFor();
    await studio.getByText('时段待确认，尚未占用排班').waitFor();
    await studio.getByRole('button',{name:/Human Capital 员工/}).click();
    assert.equal(await studio.getByText('未发送短信',{exact:true}).count(),0);
    const hrSent = studio.waitForResponse(r=>r.url().endsWith('/api/chat'));
    await studio.getByRole('button',{name:/查样例年假/}).click();
    const hrSession = (await (await hrSent).json()).session;
    assert.notEqual(hrSession.id,simulated.id);
    assert.equal(hrSession.channel,'digital-web');
    await studio.getByText(/已保存本机草稿/).first().waitFor();
    assert.doesNotMatch(await studio.locator('body').innerText(),/短信已下发|已自动流转|专属工程师将在/);
    // The server write failure is exercised above. Simulate its response here
    // without blocking file writes from the other three concurrent browsers.
    const compose = studio.getByPlaceholder('输入问题，请勿提供私人信息');
    await studio.route('**/api/chat', route=>route.fulfill({status:503,json:{error:'未保存'}}),{times:1});
    await compose.fill('帮我创建报销草稿');
    await compose.press('Enter');
    await studio.getByRole('alert').filter({hasText:'本机记录未保存'}).waitFor();
    assert.equal(await compose.inputValue(),'帮我创建报销草稿');
    await compose.press('Enter');
    await studio.getByText(/已保存本机草稿/).nth(1).waitFor();
    assert.equal(await compose.inputValue(),'');
    assert.equal(await studio.getByText(/本机记录未保存/).count(),0);
    await studio.getByRole('button', { name: /Support 工单售后/ }).click();
    assert.equal(await studio.getByText(/已保存本机草稿/).count(),0);
    const webSent = studio.waitForResponse(r=>r.url().endsWith('/api/chat'));
    await studio.getByRole('button', { name: /一键测试该 Agent/ }).click();
    const webSession = (await (await webSent).json()).session;
    assert.notEqual(webSession.id,hrSession.id);
    assert.notEqual(webSession.id,simulated.id);
    await studio.getByText(/单按一次 SETUP/).waitFor();
    assert.doesNotMatch(await studio.locator('body').innerText(), /长按机身底部|88% 的离线/);
    const oldTickets = (await dashboard()).tickets.length;
    await studio.getByRole('button', { name: /仍未解决？创建本机售后工单/ }).click();
    await studio.getByText(/已创建本机售后工单/).first().waitFor();
    assert.equal((await dashboard()).tickets.length, oldTickets + 1);
    const search = studio.getByPlaceholder(/试试搜/);
    await studio.route('**/api/chat', route=>route.fulfill({status:503,json:{error:'未保存'}}),{times:1});
    await search.fill('PUMA 42 码');
    await search.press('Enter');
    await studio.getByRole('alert').filter({hasText:'本机记录未保存'}).waitFor();
    assert.equal(await search.inputValue(),'PUMA 42 码');
    await search.press('Enter');
    await studio.waitForFunction(()=>document.querySelector('input[placeholder^="试试搜"]')?.value==='');
    console.log('Pilot phone startup created no ticket. Phone, employee and shopping transcripts are separate. Search retry passed.');
    const widget = await browser.newPage({ viewport: { width: 320, height: 640 } });
    widget.setDefaultTimeout(6500);
    const streams = [];
    widget.on('pageerror', e => errors.push(e.message));
    widget.on('request', r=>{
      const url=new URL(r.url());
      if (url.pathname.endsWith('/stream')) streams.push(url.pathname);
    });
    await widget.goto(base + '/demo-host-site.html');
    const assistant = widget.getByRole('log', {name:'对话记录'});
    const submitted = widget.waitForResponse(r => r.url().endsWith('/api/chat'));
    await widget.getByRole('button', { name: '问 AI 快速排障' }).click();
    const widgetSession = (await (await submitted).json()).sessionId;
    await assistant.getByText(/单按一次 SETUP/).waitFor();
    assert.doesNotMatch(await widget.locator('body').innerText(),/实时视频客服|LAM 3DGS|独立的第三方|45s/);
    assert(await widget.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const draft = widget.getByLabel('问题', {exact:true});
    await widget.route('**/api/chat', r=>r.fulfill({status:503,json:{error:'未保存'}}), {times:1});
    await draft.fill('我的联系邮箱是 invalid+test@example.org');
    await draft.press('Enter');
    await widget.getByRole('alert').filter({hasText:'未收到确认'}).waitFor();
    assert.match(await draft.inputValue(), /example\.org/);
    await draft.press('Enter');
    await assistant.getByText(/已脱敏:EMAIL/).waitFor();
    assert.doesNotMatch(await assistant.innerText(),/example\.org/);
    const help='sessions/'+widgetSession;
    await api(help+'/takeover',{enabled:true});
    await assistant.getByText(/人工坐席已接入/).waitFor();
    await api(help+'/operator-reply',{text:'请检查型号 13812345678'});
    await assistant.getByText(/请检查型号.*已脱敏:PHONE/).waitFor();
    assert.equal(await assistant.getByText(/请检查型号/).count(),1);
    assert.doesNotMatch(await assistant.innerText(),/13812345678/);
    await widget.getByRole('button',{name:'关闭文字助手'}).click();
    await api(help+'/takeover',{enabled:false});
    await widget.getByRole('button',{name:'Concourse AI 顾问'}).click();
    await assistant.getByText(/已恢复 AI 托管/).waitFor();
    assert.equal(await assistant.getByText(/请检查型号/).count(),1);
    assert(streams.length >= 2 && streams.every(p => p==='/api/'+help+'/stream'));
    await widget.close();
    console.log('Same-origin widget: static cover, only the active stream, 320 px, retry, masked staff, resume and deduplication passed.');
    await studio.close();
    await b.goto(destination);
    await b.getByText(item.title, {exact:true}).waitFor();
    await b.reload();
    await b.getByText(item.title, {exact:true}).waitFor();
    assert.equal((await dashboard()).qrCodes[0].scans, item.scans + 1);
    await k.clock.install();
    await k.getByText('B12 路线 + 42 码库存').click();
    await k.getByLabel('当前任务').getByText(/B12/).waitFor();
    await k.clock.fastForward(46000);
    await k.getByLabel('当前任务').waitFor({ state: 'detached' });
    await k.getByText('B12 路线 + 42 码库存').click();
    await k.getByLabel('当前任务').getByText(/B12/).waitFor();
    await k.getByText('结束并清屏').click();
    await k.getByLabel('当前任务').waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    console.log('Browser passed: kiosk, two isolated mobile contexts, replay, refresh, follow-up, product, no global requests');
  } finally { await browser.close(); }
}

try {
  await checks();
  if (process.argv.includes('--browser')) await browserCheck();
} finally {
  await stop();
  for (const path of [db, db + '.tmp', join(dir, 'livex-sandbox.sqlite'), join(dir, 'livex-sandbox.sqlite-journal')]) await unlink(path).catch(() => {});
  await rmdir(dir);
}
