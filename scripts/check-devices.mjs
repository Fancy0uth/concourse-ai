import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { chrome, testServer } from './test-server.mjs';

const server = await testServer();
const evidence = process.env.LIVEX_EVIDENCE;
const errors = [];
let browser;
const button = (page, name) => page.getByRole('button', { name, exact: true });

async function overflow(page, label) {
  await page.waitForTimeout(350);
  const report = await page.evaluate(() => ({
    width: innerWidth, height: innerHeight, overflow: document.documentElement.scrollWidth - innerWidth,
    outside: [...document.querySelectorAll('button,input,select,video,canvas')].filter(n => {
      const bounds = n.getBoundingClientRect();
      return bounds.x < -2 || bounds.right > innerWidth + 2;
    }).slice(0, 8).map(n => n.textContent.slice(0, 16)),
  }));
  console.log(label, JSON.stringify(report));
  assert.equal(report.overflow, 0, label + ' overflows viewport');
  assert.deepEqual(report.outside, [], label + ' has clipped controls');
  if (evidence) await page.screenshot({ path: join(evidence, 'device-' + label + '.png'), fullPage: true });
}

async function testExpiration(k, key) {
  // A client which ignores screen events and continues sending pings should
  // still be revoked by the server's inactivity timer.
  const id = await k.evaluate(async key => {
    const pc = window.testPeer = new RTCPeerConnection({ iceServers: [] });
    const dc = window.testChannel = pc.createDataChannel('livex');
    pc.addTransceiver('audio', { direction: 'sendrecv' });
    await pc.setLocalDescription(await pc.createOffer());
    const until = performance.now() + 2000;
    while (pc.iceGatheringState !== 'complete' && performance.now() < until) await new Promise(resolve => setTimeout(resolve, 25));
    const res = await fetch('/api/media/offer', {
      method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sdp: pc.localDescription.sdp }),
    });
    if (!res.ok) throw Error('RTC offer HTTP ' + res.status);
    const answer = await res.json();
    await pc.setRemoteDescription(answer);
    const timer = setInterval(() => {
      if (dc.readyState === 'open') dc.send(JSON.stringify({ type: 'ping' }));
      if (dc.readyState === 'closed') clearInterval(timer);
    }, 1000);
    return answer.id;
  }, key);
  await k.waitForFunction(() => window.testChannel.readyState === 'open');
  return id;
}

try {
  await server.start({ LIVEX_PUBLIC_ONLY: '1' });
  await server.api('bootstrap', undefined, { status: 403 });
  await server.api('avatars/select', { mediaEngine: 'lam_audio' }, { status: 403 });
  await server.api('media/translate', { text: 'Hello', source: 'en' }, { status: 403 });
  const status = await server.api('media/status');
  if (process.argv.includes('--live')) assert.equal(status.speech, true);
  const key = (await server.api('visit/start', {})).secret;
  const other = (await server.api('visit/start', {})).secret;
  browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--use-angle=swiftshader'] });
  const terminal = await browser.newPage();
  await terminal.goto(server.base + '/?kiosk');
  const id = status.speech && await testExpiration(terminal, key);
  if (id) await server.api('media/close', { id }, { key: other, status: 403 });
  await server.api('visit/moment', { sealed: 'x'.repeat(256) }, { key, status: 403 });
  const sealed = randomBytes(580).toString('base64');
  const handoff = await server.api('visit/issue', {}, { key });
  const photo = await server.api('visit/moment', { sealed, consent: true }, { key });
  const began = Date.now();
  await server.api('visit/moment-delete', { code: photo.code }, { key: other, status: 204 });
  await server.api('visit/chat', { message: '我的手机号是13812345678，想查库存' }, { key: other });
  for (const f of await readdir(server.dir)) {
    const b = await readFile(join(server.dir, f));
    for (const sensitive of [sealed, key, other, photo.code, handoff.code, '13812345678']) {
      assert.ok(!b.includes(sensitive), 'Raw secret or personal data was persisted');
    }
  }
  const k = await browser.newPage({ viewport: { width: 1440, height: 1024 }, hasTouch: true });
  const external = [];
  k.on('request', req => {
    const url = new URL(req.url());
    if (/^https?:$/.test(url.protocol) && url.origin !== server.base) external.push(url.hostname);
  });
  k.on('pageerror', e => errors.push(e.message));
  await k.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
  });
  await k.goto(server.base + '/?kiosk&device=gateway');
  assert.equal(await button(k, 'Gateway 7ft').getAttribute('aria-pressed'), 'true');
  await button(k, 'Halo 全息舱').tap();
  if (status.speech) {
    await button(k, '语音提问').tap();
    await button(k, '同意并开启麦克风').tap();
    await k.getByText(/麦克风未授权/).waitFor();
    await k.getByPlaceholder(/输入目的地/).fill('B12 登机口怎么走');
    await button(k, '发送').tap();
    await k.getByLabel('当前任务').waitFor();
    await button(k, '结束并清屏').tap();
  }
  for (const [label, width, height, target] of [
    ['halo', 1440, 1024, 'Halo 全息舱'],
    ['gateway', 1080, 1920, 'Gateway 7ft'],
    ['portal', 1280, 800, 'Portal 32"'],
    ['tablet', 768, 1024, 'Portal 32"'],
    ['compact', 390, 844, 'Portal 32"'],
    ['small', 360, 800, 'Portal 32"'],
  ]) {
    await k.setViewportSize({ width, height });
    await button(k, target).tap();
    await k.getByRole('button', { name: target, pressed: true }).waitFor({ timeout: 2500 });
    await overflow(k, label);
    if (label === 'gateway') {
      const top = (await k.getByLabel('T2 服务').boundingBox()).y;
      assert.ok(top / height > .50 && top / height < .62, 'Gateway portrait service area');
    }
  }
  await button(k, '购物车').tap();
  await k.getByText(/购物车还是空的/).waitFor();
  await button(k, '继续选购 / 更换规格').tap();
  await k.getByLabel('门店商品').waitFor();
  await overflow(k, 'compact-store');
  await button(k, '旅途留影').tap();
  await button(k, '同意拍摄并开启相机').tap();
  await k.getByRole('alert').waitFor();
  await overflow(k, 'compact-camera');
  await button(k, '结束并清屏').tap();
  await k.getByRole('alert').waitFor({ state: 'detached' });
  assert.equal(await button(k, 'Portal 32"').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(external, []);

  const left = 45600 - (Date.now() - began);
  if (left > 0) await terminal.waitForTimeout(left);
  await server.api('visit/current', undefined, { key, status: 410 });
  await server.api('visit/moment-claim', { code: photo.code }, { status: 410 });
  await server.api('visit/claim', { code: handoff.code }, { status: 410 });
  if (id) {
    await terminal.waitForFunction(() => window.testChannel.readyState !== 'open', undefined, { timeout: 7000 });
    await server.api('media/close', { id }, { key, status: 204 });
  }
  assert.deepEqual(errors, []);
  console.log('Passed touch sizes, permission denial, public-only mode, private media, 45 second timeout and revocation.');
} finally {
  await browser?.close();
  await server.close();
}
