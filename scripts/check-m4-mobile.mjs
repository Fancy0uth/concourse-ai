import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { browserLab, has, click, noOverflow, capture } from './m4-browser-kit.mjs';
import { endpointMap } from './m4-lab-kit.mjs';
import { appEndpoint, createLiveApp } from './hosts/mobile/live-app.mjs';

await browserLab(async ({ f, page }) => {
  const a = f.client();
  await a.request('trial', {});
  const op = await f.member(a, 'agent');
  const { app, web } = endpointMap(await a.request('studio'));
  const link = f.origin + '/p/' + app.token;
  for (const bad of [
    link + '#x',
    link + '/',
    link + '?entry=x',
    link.replace('127.0.0.1', '127.0.0.1.invalid'),
    'https://anything.invalid/p/' + app.token,
  ])
    assert.throws(() => appEndpoint(bad, f.origin));
  assert.throws(() => appEndpoint('http://example.com/p/' + app.token, 'http://example.com'));
  const options = { origin: f.origin, link };
  const other = createLiveApp({ ...options, link: f.origin + '/p/' + web.token });
  await assert.rejects(other.start(), { status: 403 });
  other.dispose();
  let starts = 0,
    lost = false;
  const transport = async (url, init) => {
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert(url.startsWith(link + '/api/'));
    if (url.endsWith('/start')) starts++;
    const result = await fetch(url, init);
    if (lost) {
      lost = false;
      await result.text();
      throw Error('test connection closed');
    }
    return result;
  };
  const client = createLiveApp({ ...options, transport });
  const [one, two] = await Promise.all([client.start(), client.start()]);
  assert.equal(one.id, two.id);
  assert.equal(starts, 1);
  assert(!one.secret);
  const nonce = randomUUID();
  lost = true;
  await assert.rejects(client.ask('怎么借伞', nonce), /test connection closed/);
  const thread = await client.ask('怎么借伞', nonce);
  assert.equal(thread.messages.filter((m) => m.sender === 'visitor').length, 1);
  assert(thread.messages.some((m) => m.reference?.page === 2));
  const answer = thread.messages.at(-1);
  assert.match(answer.body, /蓝鲸七号[\s\S]*东门旁[\s\S]*一把雨伞[\s\S]*次日晚上八点/);
  const where = (await client.ask('在哪里借伞？')).messages.at(-1).body;
  assert.match(where, /东门旁/);
  assert.doesNotMatch(where, /蓝鲸七号/);
  const store = (await client.ask('如何办理行李寄存？')).messages.at(-1);
  assert.equal(store.reference.page, 1);
  assert.match(store.body, /领取纸质凭条/);
  assert.doesNotMatch(store.body, /蓝鲸七号/);
  await assert.rejects(client.ask('变更同一请求内容', nonce), { status: 409 });
  const handoff = await client.act('handoff');
  assert.equal(handoff.status, 'waiting');
  const base = 'threads/' + handoff.id;
  await op.request(base + '/claim', {});
  await op.request(base + '/reply', { nonce: randomUUID(), text: '您的任务已转到本地服务台。' });
  const seen = await new Promise((resolve, reject) => {
    const id = setTimeout(() => reject(Error('No human answer')), 7000);
    const stop = client.watch((row) => {
      if (row.status === 'human') {
        stop();
        clearTimeout(id);
        resolve(row);
      }
    }, reject);
  });
  assert.equal(seen.messages.at(-1).body, '您的任务已转到本地服务台。');
  const phone = await page('mobile-app', 390, 844, { isMobile: true, hasTouch: true });
  await phone.goto(link);
  await phone.getByText('App 服务窗口', { exact: true }).waitFor({ state: 'attached' });
  await has(phone, '智能接待');
  await phone.getByLabel('发送消息').fill('雨伞借还柜的解锁口令是什么？');
  await click(phone, '发送');
  await has(phone, /蓝鲸七号/);
  await phone.reload();
  await has(phone, /蓝鲸七号/);
  assert(!(await phone.locator('body').innerText()).includes('您的任务已转到'));
  await noOverflow(phone, 'app');
  await capture(phone, 'mobile-app');
  await a.request('channels/app/offline', { generation: app.generation });
  await assert.rejects(client.refresh(), { status: 410 });
  await assert.rejects(client.ask('过期后的请求'), { status: 410 });
  client.dispose();
  await has(phone, /已下线|已更新|已失效|已停用/);
  console.log(
    'App API: approved origin, app only, concurrent start, PDF, lost reply, explicit idempotent retry, handoff and independent mobile Chrome reload + channel revocation passed.'
  );
});
