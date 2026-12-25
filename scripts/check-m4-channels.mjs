import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { asksForRunningGear, runningChoices } from '../server/products.mjs';
import { lab, guest, endpointMap, eventually } from './m4-lab-kit.mjs';
import { namespace, sign, unix } from '../server/workspace/signing.mjs';

const f = await lab({ issues: true });
const last = (o) => o.messages.at(-1);
try {
  const a = f.client(),
    b = f.client();
  await a.request('trial', {});
  await b.request('trial', {});
  const studio = await a.request('studio');
  const m = endpointMap(studio),
    n = endpointMap(await b.request('studio'));
  // In the text-only environment a valid draft must never publish a missing voice.
  if (!process.env.LIVEX_MEDIA_KEY) {
    const withoutPack = f.client();
    await withoutPack.request('trial', {});
    const base = await withoutPack.request('studio');
    assert.deepEqual(base.voices, []);
    await withoutPack.request('voice-preview', { voice: 'reed', language: 'zh' }, 409);
    const { revision } = await withoutPack.request('draft', {
      revision: base.revision,
      draft: { ...base.draft, voice: 'reed' },
    });
    await withoutPack.request('preview', { revision, query: '测试' });
    const generations = { web: 1, app: 1 };
    await withoutPack.request(
      'publish',
      { revision, channels: ['web', 'app'], generations, note: '未加载模型' },
      409
    );
    const retained = endpointMap(await withoutPack.request('studio'));
    for (const channel of ['web', 'app']) {
      assert.equal(retained[channel].generation, 1);
      assert.equal((await guest(f.origin, retained[channel]).request('config')).voice, 'auto');
    }
    console.log('Missing voice pack blocks the whole release and preserves previous channels');
  }
  const from = f.partner().site;
  const web = guest(f.origin, m.web),
    app = guest(f.origin, m.app),
    widget = guest(f.origin, m.widget, { from });
  const op = await f.member(a, 'agent'),
    peer = await f.member(a, 'agent');
  const co = await f.member(a, 'ops');
  const none = await f.member(a, 'employee');
  for (const row of Object.values(m)) {
    const client = guest(f.origin, row, { from: row.channel === 'widget' ? from : undefined });
    const cfg = await client.request('config');
    assert.equal(cfg.channel, row.channel);
    assert(!('origins' in cfg));
    if (!['web', 'widget', 'app', 'kiosk', 'qr'].includes(row.channel))
      await client.request('start', { generation: 1 }, 403);
    else if (row.channel === 'qr' || row.channel === 'kiosk')
      await client.request('start', { generation: 1 }, 404);
  }
  const foreign = guest(f.origin, m.widget, { from: 'https://shop.invalid' });
  await foreign.request('config', null, 403);
  await guest(f.origin, m.widget).request('config', null, 403);
  const preflight = await fetch(widget.base + '/api/action', {
    method: 'OPTIONS',
    headers: { Origin: from, 'Access-Control-Request-Method': 'POST' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), from);
  assert(!preflight.headers.has('Access-Control-Allow-Credentials'));
  await web.request('start', { generation: 0 }, 409);
  const wa = await web.start(),
    aa = await app.start(),
    ww = await widget.start();
  assert(aa.id !== wa.id && wa.id !== ww.id);
  for (const [row, s] of [
    [m.app, web.key],
    [n.web, web.key],
    [m.web, app.key],
    [m.web, widget.key],
  ]) {
    await guest(f.origin, row, { secret: s }).request('current', null, 410);
  }
  await web.request('current', null, 401, { Authorization: 'Bearer nope' });
  assert.equal((await fetch(f.origin + '/api/bootstrap')).status, 404);
  assert.equal((await fetch(f.origin + '/api/workspace/studio', { headers: web.headers() })).status, 401);
  await b.request('threads/' + wa.id, null, 404);
  await none.request('threads', null, 403);
  console.log(
    '8 published routes, credential, version, staff, tenant, widget preflight and origin boundaries passed'
  );

  const equipment = '周末去操场练长跑需要什么装备';
  for (const question of [equipment, '慢跑需要准备什么装备', 'what gear do I need for running?']) {
    const offer = last(await web.ask(question));
    assert.deepEqual(
      offer.cards.map((c) => c.label),
      ['查看跑鞋', '查看衣服']
    );
    assert(offer.cards.every((c) => c.type === 'action' && c.action === 'ask'));
  }
  const running = { name: '晨雾', category: 'Racing', sku: 'ABC-01', stockBySize: { M: 1 } };
  const shirt = { name: '暮色', category: 'Apparel', sku: 'ABC-02', stockBySize: { M: 0 } };
  assert.deepEqual(runningChoices([running, shirt]).groups, ['跑鞋']);
  assert.deepEqual(runningChoices([shirt]).groups, []);
  assert.deepEqual(runningChoices([{ ...shirt, stockBySize: { M: 2 } }]).groups, ['衣服']);
  for (const question of [
    '跑步装备 ABC-02',
    '马拉松装备寄存在哪里？',
    '跑步装备要一双跑鞋',
    '跑步装备挑一件冬装',
    '马拉松装备预算 500 元',
    'I need running gear, only jackets',
    '我要退跑步装备',
  ]) {
    assert(!asksForRunningGear([running, shirt], question), question);
  }
  const note = await web.ask('请比较商品');
  assert(last(note).cards.length >= 2);
  const compare = await web.ask('PUMA 跑鞋预算 1600 元');
  assert.equal(last(compare).cards.length, 2);
  assert(last(compare).cards.every((item) => item.source && item.sku));
  assert.equal(last(await web.ask('42 码')).cards.length, 2);
  const row = last(compare).cards[0];
  const size = '42';
  await web.act('select', { sku: row.sku });
  const updated = await web.act('line', { sku: row.sku, size, qty: 1 });
  assert.equal(updated.cart.subtotal, 89900);
  await web.act('line', { sku: row.sku, size: '44', qty: 1 }, 409);
  await web.act('quote', { coupon: true }, 409);
  const member = await web.act('member', { consent: true });
  assert.equal(member.cart.couponAvailable, true);
  assert(!JSON.stringify(member).includes('memberId'));
  const quote = (await web.act('quote', { coupon: true })).cart.quote;
  assert.equal(quote.amount, 86900);
  const changed = await a.request('catalog');
  const product = changed.inventory.find((i) => i.sku === row.sku);
  await a.request('catalog/stock', {
    sku: row.sku,
    size,
    price: 89500,
    qty: 3,
    version: product.version,
    reason: '库存复查',
  });
  await web.act('confirm', { quoteId: quote.id, confirm: true }, 409);
  const quote2 = (await web.act('quote', { coupon: true })).cart.quote;
  const nonce = randomUUID();
  const pay = () => web.act('confirm', { quoteId: quote2.id, confirm: true }, 200, nonce);
  const results = await Promise.all([pay(), pay(), pay()]);
  assert.equal(new Set(results.map((r) => r.cart.receipt.id)).size, 1);
  assert.equal(results[0].cart.receipt.amount, 86500);
  await web.act('confirm', { quoteId: quote.id, confirm: true }, 409, nonce);
  await eventually(async () =>
    (await a.request('integrations')).jobs.find((j) => j.action === 'order' && j.status === 'succeeded')
  );
  assert.equal((await b.request('billing')).orders.length, 0);
  assert.equal((await a.request('billing')).orders.length, 1);
  await web.act('finish', { resolved: true });
  await web.act('rate', { rating: 5 });
  await web.ask('迟到的问题', 410);
  console.log(
    'Discovery and sales: multiple preferences, source cards, changed price rejected, triple confirmation = one order, ERP receipt passed'
  );

  const answer = await widget.ask('摄像机无法配网');
  assert(last(answer).cards.some((c) => c.action === 'model'));
  const response = await widget.act('model', { sku: 'WYZE-CAM-V4' });
  assert(last(response).reference?.title.includes('V4'));
  const confirmed = last(response).cards.find((c) => c.action === 'next');
  await widget.act('next', confirmed.args);
  const sent = await widget.act('ticket');
  assert.equal(sent.cases[0].status, 'queued');
  const done = await eventually(async () =>
    (await widget.request('current')).cases.find((c) => c.status === 'done')
  );
  assert.match(done.external, /^\d+$/);
  const issue = await (await f.desk().request(f.desk().repo(a.user.org) + '/issues/' + done.external)).json();
  assert.match(issue.body, /WYZE-CAM-V4/);
  assert.match(issue.body, /已尝试/);
  assert.equal((await widget.act('ticket')).cases.length, 1);
  await widget.act('handoff');
  const stream = await fetch(widget.base + '/api/events', {
    headers: widget.headers(),
    signal: AbortSignal.timeout(18000),
  });
  const reader = stream.body.getReader(),
    decode = (v) => new TextDecoder().decode(v.value);
  assert.match(decode(await reader.read()), /ready/);
  const base = 'threads/' + ww.id + '/';
  await op.request(base + 'claim', {});
  assert.match(decode(await reader.read()), /refresh/);
  await peer.request(base + 'claim', {}, 409);
  await peer.request(base + 'reply', { text: '不可代发', nonce: randomUUID() }, 403);
  const visit = await widget.ask('我的手机 13900000000，邮箱 test@example.org，寄存处在哪？');
  assert.equal(last(visit).sender, 'visitor');
  assert(!JSON.stringify(visit).includes('13900000000'));
  assert(!JSON.stringify(visit).includes('test@example.org'));
  await widget.act('ticket', {}, 409);
  const draft = await op.request(base + 'suggest', {});
  assert(draft.text);
  await op.request(base + 'reply', { text: '退款 300', nonce: randomUUID() }, 403);
  const reply = { text: '请核对，联系 13899998888', nonce: randomUUID() };
  await op.request(base + 'reply', reply);
  const view = await op.request(base + 'reply', reply);
  assert.equal(view.messages.filter((m) => m.sender === 'operator').length, 1);
  const visible = await widget.request('current');
  assert.equal(last(visible).sender, 'operator');
  assert(!JSON.stringify(visible).includes('13899998888'));
  assert(!JSON.stringify(visible).includes(op.user.actor));
  await op.request(base + 'release', {});
  assert.equal(last(await widget.ask('退款 ¥399')).sender, 'assistant');
  assert.match(last(await widget.request('current')).body, /授权人员/);
  await widget.act('finish', { resolved: true });
  await op.request(base + 'review', { score: 5, note: '复核' }, 403);
  await co.request(base + 'review', { score: 5, note: '完成支持' });
  await reader.cancel();
  console.log(
    'Widget support: model-scoped manual, Gitea readback, claim/suggest/reply/release/review, SSE, redaction and no bot during takeover passed'
  );

  // A syntactically valid nonce whose numeric middle is mistaken for a card.
  const mid = 'd4c53398-7501-4486-8c47-be73489826ae';
  const sample = await a.request('simulate', { text: 'PUMA 42 码', nonce: mid });
  assert.equal((await a.request('simulate', { text: 'PUMA 42 码', nonce: mid })).replay, true);
  const inbound = 'threads/' + sample.thread + '/';
  const ack = await eventually(async () =>
    (await a.request('integrations')).jobs.find((j) => j.action === 'reply' && j.status === 'succeeded')
  );
  assert.match(ack.receipt.id, /^MESSAGE-/);
  const incoming = await f.db.tx(a.user.org, null, (q) =>
    q.one('SELECT payload FROM jobs WHERE id=$1', [ack.id])
  );
  assert.match(incoming.payload.text, /PUMA-.*¥.*余.*样例/);
  // Reconstruct a queued reply which has not gone out yet.
  async function queuedAfterChange() {
    await f.db.tx(a.user.org, null, (q) =>
      q.run("UPDATE jobs SET status='queued',receipt=null,next_at=now() WHERE id=$1", [ack.id])
    );
    f.ctx().queue.wake(a.user.org);
    return eventually(async () =>
      (await a.request('integrations')).jobs.find((j) => j.id === ack.id && j.status === 'failed')
    );
  }
  await op.request(inbound + 'claim', {});
  assert.match((await queuedAfterChange()).issue, /会话|坐席/);
  await a.request('simulate', { text: '请帮我看看', nonce: randomUUID() });
  assert.equal(last(await op.request('threads/' + sample.thread)).sender, 'visitor');
  await op.request(inbound + 'reply', { text: '人工收到', nonce: randomUUID() });
  await eventually(
    async () =>
      (await a.request('integrations')).jobs.filter((j) => j.action === 'reply' && j.status === 'succeeded')
        .length === 1
  );
  async function inboundPost(route, key, time = unix(), eventId = 'event-' + randomUUID()) {
    const raw = JSON.stringify({ eventId, text: '无效', contact: 'peer-X' });
    const res = await fetch(f.origin + '/hooks/messages/' + route.token, {
      method: 'POST',
      body: raw,
      headers: {
        'Content-Type': 'application/json',
        'X-LX-Time': time,
        'X-LX-Signature': sign(key, 'inbox/' + route.token, time, raw),
      },
    });
    return res.status;
  }
  const key = namespace(f.partner().master, a.user.org);
  assert.equal(await inboundPost(m.message, 'invalid'), 401);
  assert.equal(await inboundPost(n.message, key), 401);
  assert.equal(await inboundPost(m.message, key, '1600000000'), 401);
  assert.equal(await inboundPost(m.message, key, unix(), 'event-' + mid), 400);
  assert.equal(await inboundPost(m.message, key, unix(), 'event-13900001111'), 400);
  console.log(
    'Separate-process signed message: inbound, callback replay, cross-tenant signature, timestamp, bot/agent delivery receipts passed'
  );

  const report = await a.request('report');
  assert.equal(report.amounts.orders, 1);
  assert.equal(report.amounts.testPaid, 86500);
  assert.equal(report.amounts.couponCost, 3000);
  assert.equal(report.service.self, 1);
  assert.equal(report.service.closed, 2);
  assert.equal(report.service.assisted, 1);
  assert.equal(report.service.ratio, 0.5);
  await a.request('channels/message/offline', { generation: 1 });
  assert.match((await queuedAfterChange()).issue, /下线/);
  const revoked = (await a.request('report')).service;
  assert.equal(revoked.closed, 3);
  assert.equal(revoked.self, 1);
  const current = await app.request('current');
  const events = await fetch(app.base + '/api/events', {
    headers: app.headers(),
    signal: AbortSignal.timeout(15000),
  });
  const s = events.body.getReader();
  await s.read();
  await a.request('draft', {
    revision: studio.revision,
    draft: { ...studio.draft, tools: ['hr'], welcome: '新版开始' },
  });
  await a.request('preview', { revision: 2, query: '行李寄存' });
  await a.request('publish', { revision: 2, note: '试用发布', channels: ['app'], generations: { app: 1 } });
  assert.match(decode(await s.read()), /revoked/);
  await app.request('current', null, 410);
  await web.request('current');
  const app2 = guest(f.origin, { ...m.app, generation: 2 });
  assert.match(last(await app2.start()).body, /新版/);
  const disabledChoices = last(await app2.ask(equipment));
  assert(!disabledChoices.cards.some((item) => item.label === '查看跑鞋' || item.label === '查看衣服'));
  await app2.act('line', { sku: row.sku, size, qty: 1 }, 403);
  await a.request('channels/app/rollback', { generation: 2 });
  await app2.request('current', null, 410);
  await app.request('current', null, 410);
  const fresh = guest(f.origin, { ...m.app, generation: 3 });
  assert((await fresh.start()).id !== current.id);
  await a.request('channels/app/offline', { generation: 3 });
  await fresh.request('config', null, 410);
  console.log(
    'Reports, publish, revoked SSE and bearer, tools off, rollback without reviving previous keys, offline passed'
  );
  const mixed = guest(f.origin, m.web);
  await mixed.start();
  const merchandise = last(await mixed.ask('比较跑鞋')).cards[0];
  const basket = (await mixed.act('line', { sku: merchandise.sku, size: merchandise.preferred, qty: 1 }))
    .cart;
  const models = last(await mixed.ask('摄像机无法配网')).cards;
  assert(models.some((c) => c.args.sku === 'WYZE-CAM-V4'));
  await mixed.act('model', { sku: merchandise.sku }, 403);
  const v4 = last(await mixed.act('model', { sku: 'WYZE-CAM-V4' }));
  assert.match(v4.reference.title, /V4/);
  const args = v4.cards.find((c) => c.action === 'next').args;
  await mixed.act('next', args);
  await mixed.act('ticket');
  const update = await mixed.ask('WYZE-CAM-PAN3 摄像机无法配网');
  assert.match(last(update).reference.title, /PAN3/);
  await mixed.act('next', args, 409);
  assert.deepEqual(update.cart, basket);
  await mixed.act('ticket');
  assert.equal((await mixed.act('ticket')).cases.length, 2);
  const doneCases = await eventually(async () => {
    const cases = (await mixed.request('current')).cases.filter((c) => c.external);
    return cases.length === 2 && cases;
  }, 30);
  const desk = f.desk();
  const bodies = await Promise.all(
    doneCases.map(
      async (entry) =>
        (await (await desk.request(desk.repo(a.user.org) + '/issues/' + entry.external)).json()).body
    )
  );
  assert(bodies.every((text) => !text.includes(merchandise.sku)));
  assert(bodies.find((t) => t.includes('V4')).includes('已尝试'));
  assert(!bodies.find((t) => t.includes('PAN3')).includes('已尝试'));
  assert(bodies.some((text) => text.includes('PAN3') && !text.includes('V4')));
  assert(bodies.some((text) => text.includes('V4') && !text.includes('PAN3')));
  console.log(
    'Shoes retained in cart. Two different cameras, two isolated model manuals and distinct Gitea records. No duplicate issue on retry.'
  );
  const safety = guest(f.origin, m.web);
  await safety.start();
  for (const phrase of [
    '人工智能能做什么？',
    '人工客服几点上班？',
    '怎么转人工？',
    '先不用转人工',
    "Don't transfer me to a human agent",
    'What are your live agent working hours?',
  ])
    assert.equal((await safety.ask(phrase)).status, 'bot', phrase);
  const first = last(await safety.ask('不用转人工，Wyze Cam v4 摄像机离线，指示灯异常'));
  assert.match(first.reference.title, /V4/);
  const step = first.cards.find((c) => c.action === 'next').args;
  await safety.act('next', step);
  for (const query of ['Wyze Cam v5 摄像机无法配网', 'Wyze Cam v4 和 Pan v3 摄像机都离线']) {
    const unknown = last(await safety.ask(query));
    assert(!unknown.reference);
    assert(unknown.cards.every((c) => c.action === 'model'));
    await safety.act('next', step, 409);
  }
  const chosen = last(await safety.act('model', { sku: 'WYZE-CAM-PAN3' }));
  assert.match(chosen.reference.title, /PAN3/);
  assert.equal((await safety.ask('请帮我转接到人工客服')).status, 'waiting');
  console.log(
    'Handoff requires intent. Unsupported and conflicting versions require a new selection; prior confirmations are void.'
  );
} finally {
  await f.close();
}
