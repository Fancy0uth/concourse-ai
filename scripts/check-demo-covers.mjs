import { testServer, chrome } from './test-server.mjs';
import { createDefaultState } from '../server/seed.mjs';
import { chromium } from 'playwright';
import { loadImage } from '@napi-rs/canvas';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile, writeFile, mkdir, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const app = await testServer();
const db = join(app.dir, 'livex-db.json');
const disk = async () => JSON.parse(await readFile(db, 'utf8'));
const state = createDefaultState();
const preset = state.avatars[0];
const legacy = {
  id: 'av-custom-history',
  name: 'historical',
  isPreset: false,
  image: 'data:image/jpeg;base64,LEGACY',
};
state.avatars.unshift(legacy);
state.avatarRuntime.activeAvatarId = legacy.id;
state.avatarRuntime.connected = true;
state.avatarRuntime.openAvatarChatUrl = 'https://invalid.example/unsafe';
const api = app.api;
const display = async () => (await api('visit/display')).avatar;
let mode = 200,
  hits = 0,
  browser;
const host = createServer((_req, res) => {
  hits++;
  res.writeHead(mode, mode === 302 ? { location: '/unexpected' } : {});
  res.end('fixture');
});
try {
  await writeFile(db, JSON.stringify(state));
  await app.start();
  const before = await api('bootstrap');
  assert.equal(before.avatarRuntime.connected, false);
  assert.equal(before.avatarRuntime.openAvatarChatUrl, 'http://127.0.0.1:8282');
  assert.ok(!JSON.stringify(before).includes('LEGACY'));
  assert.equal((await display()).id, preset.id);
  await api('avatars/select', { avatarId: legacy.id }, { status: 409 });
  await api('avatars/' + preset.id + '/revoke', { confirmed: true }, { status: 404 });
  await api('avatars/custom', { imageDataUrl: 'data:image/png;base64,XX' }, { status: 403 });
  await api('avatars/custom', { name: 'a', medium: 'image', consent: true, frame: 'bad' }, { status: 422 });
  await api(
    'avatars/custom',
    { name: 'a', medium: 'image', consent: true, imageDataUrl: 'x' },
    { status: 400 }
  );
  await api('avatars/custom', {}, { key: 'visitor', status: 403 });
  await api('avatars/' + legacy.id + '/revoke', {}, { status: 400 });
  await api('avatars/' + legacy.id + '/revoke', { confirmed: true });
  assert.ok(!JSON.stringify(await disk()).includes('LEGACY'));

  host.listen(0, '127.0.0.1');
  await once(host, 'listening');
  const local = 'http://127.0.0.1:' + host.address().port;
  const test = (url, status = 200) => api('avatars/test-bridge', { openAvatarChatUrl: url }, { status });
  for (const bad of [
    'https://example.invalid',
    local + '/other',
    local + '?secret=x',
    'http://user@127.0.0.1',
    'file:///tmp',
  ])
    await test(bad, 400);
  assert.equal(hits, 0);
  assert.equal((await test(local)).reachable, true);
  mode = 302;
  const failed = await test(local);
  assert.equal(failed.reachable, false);
  assert.match(failed.detail, /302/);
  assert.equal(hits, 2);
  assert.equal(failed.avatarRuntime.mediaEngine, before.avatarRuntime.mediaEngine);
  assert.equal(failed.avatarRuntime.activeAvatarId, preset.id);

  browser = await chromium.launch({ executablePath: chrome, headless: true });
  const p = await browser.newPage({ viewport: { width: 1440, height: 970 } });
  const kiosk = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const problems = [];
  for (const page of [p, kiosk]) {
    page.setDefaultTimeout(11000);
    page.on('pageerror', (e) => problems.push(e.message));
  }
  // Routing disables Chrome's HTTP cache. Simulate loss of the static
  // server as well as SSE, even on a machine with a warmed profile.
  let markRequests = 0;
  await kiosk.route('**/lx-studio-mark.svg*', (route) => {
    ++markRequests;
    return route.abort('internetdisconnected');
  });
  const events = kiosk.waitForResponse(
    (r) => r.url().endsWith('/api/visit/cover-events') && r.status() === 200
  );
  await kiosk.goto(app.base + '/?kiosk');
  const eventHeaders = (await events).headers();
  assert.equal(eventHeaders['cache-control'], 'no-store');
  assert.match(eventHeaders['content-type'], /text\/event-stream/);
  const checkDisplay = async (name) => {
    const image = kiosk.getByAltText(name, { exact: true });
    await image.waitFor({ state: 'attached' });
    await image.evaluate((img) => img.decode());
    return image.getAttribute('src');
  };
  assert.equal(await checkDisplay(preset.name), preset.image);
  const posts = [];
  p.on('request', (r) => {
    if (r.url() === app.base + '/api/avatars/custom') posts.push(r.postDataJSON());
  });
  await p.goto(app.base);
  const click = async (label) => p.getByRole('button', { name: label, exact: true }).click();
  await click('国产开源形象中心');
  const panel = p.locator('form').filter({ hasText: '自定义待机图' });
  await panel.waitFor();
  await p.bringToFront();
  // Generated calibration frames. No face, source file or audio device needed.
  const [png, webm] = await p.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 640;
    const ctx = canvas.getContext('2d');
    const draw = (n) => {
      const bg = ctx.createLinearGradient(0, 0, 0, 640);
      bg.addColorStop(0, '#103555');
      bg.addColorStop(1, '#0f6f70');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, 640, 640);
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#b3fee988';
      for (let i = 0; i < 5; i++) {
        ctx.beginPath();
        ctx.arc(320, 270, 78 + i * 19 + n * 2, 0, 2 * Math.PI);
        ctx.stroke();
      }
      ctx.fillStyle = '#b5f88e';
      ctx.beginPath();
      ctx.arc(320, 270, 52 + n, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 31px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('T2   /   LIVE', 320, 510);
    };
    draw(0);
    const png = canvas.toDataURL().split(',')[1];
    const stream = canvas.captureStream(12);
    const track = stream.getVideoTracks()[0];
    const chunks = [];
    const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
    rec.ondataavailable = (e) => chunks.push(e.data);
    const complete = new Promise((resolve) => {
      rec.onstop = () => resolve();
    });
    rec.start();
    for (let n = 1; n < 10; n++) {
      draw(n);
      track.requestFrame();
      await new Promise((r) => setTimeout(r, 95));
    }
    rec.stop();
    await complete;
    stream.getTracks().forEach((t) => t.stop());
    const data = new Uint8Array(await new Blob(chunks).arrayBuffer());
    if (!data.length) throw Error('No WebM frames recorded');
    return [png, Array.from(data)];
  });

  const consent = panel.getByRole('checkbox');
  const save = panel.getByRole('button', { name: '保存并启用静态形象' });
  const created = [];
  const testFiles = [
    { name: 'do-not-send-original.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') },
    { name: 'do-not-send-original.webm', mimeType: 'video/webm', buffer: Buffer.from(webm) },
  ];
  for (const [i, file] of testFiles.entries()) {
    const name = ['测试向导', '视频选帧'][i];
    await panel.getByLabel('形象名称').fill(name);
    await panel.getByLabel('岗位标签').fill('场馆导览');
    await panel.getByLabel('待机图素材').setInputFiles(file);
    try {
      await panel.locator('canvas:visible').waitFor();
    } catch (error) {
      console.error('Preview failure', file.mimeType, file.buffer.length, await panel.evaluate(el => {
        const src = el.querySelector('video') || el.querySelector('img');
        return {
          bytes: el.querySelector('input[type=file]')?.files?.[0]?.size,
          readyState: src?.readyState, duration: src?.duration, seek: src?.seeking,
          loaded: src?.complete, tag: src?.tagName, error: src?.error?.code,
          hidden: el.querySelector('canvas')?.hidden, message: el.querySelector('[role="alert"]')?.textContent?.slice(-100),
        };
      }), problems);
      throw error;
    }
    assert.ok(await save.isDisabled());
    assert.equal(posts.length, i);
    await consent.check();
    assert.ok(await save.isEnabled());
    await panel.getByRole('slider', { name: '裁切位置' }).press('ArrowRight');
    assert.ok(await save.isDisabled());
    await consent.check();
    if (process.env.LIVEX_EVIDENCE && !i) {
      await panel.screenshot({ path: join(process.env.LIVEX_EVIDENCE, 'pilot-frame.png') });
    }
    await panel.getByLabel('岗位标签').fill('导览 13800000000');
    const saved = p.waitForResponse((r) => r.url().endsWith('/api/avatars/custom'));
    await save.click();
    const response = await saved;
    assert.equal(response.status(), 200, response.ok() ? '' : (await response.text()).slice(0, 190));
    assert.equal((await display()).name, name);
    const shown = await checkDisplay(name);
    assert.equal(posts.length, i + 1);
    const request = posts[i];
    assert.equal(request.medium, i ? 'video' : 'image');
    assert.equal(request.frame.length, 1244160);
    assert.equal(Buffer.from(request.frame, 'base64').length, 432 * 540 * 4);
    assert.deepEqual(Object.keys(request).sort(), [
      'consent',
      'engine',
      'frame',
      'medium',
      'name',
      'roleTag',
    ]);
    const avatar = await display();
    assert.equal(avatar.image === shown, true);
    assert.equal(avatar.name, name);
    assert.ok(!JSON.stringify(avatar).includes('13800000000'));
    const jpeg = await loadImage(avatar.image);
    assert.deepEqual([jpeg.width, jpeg.height], [432, 540]);
    const snapshot = await disk();
    assert.equal(snapshot.coverHistory[0].scope, 'pilot-display-still');
    assert.equal(snapshot.coverHistory[0].medium, request.medium);
    assert.ok(snapshot.coverHistory[0].grantedAt);
    assert.doesNotMatch(JSON.stringify(snapshot), /do-not-send-original|data:video|13800000000/);
    created.push(avatar);
  }
  const [photo, video] = created;
  await p.locator('button[aria-pressed]').filter({ hasText: photo.name }).click();
  await checkDisplay(photo.name);
  await mkdir(db + '.tmp');
  try {
    await api('avatars/' + photo.id + '/revoke', { confirmed: true }, { status: 503 });
    assert.equal((await display()).id, photo.id);
    assert.equal((await disk()).avatarRuntime.activeAvatarId, photo.id);
  } finally {
    await rmdir(db + '.tmp');
  }
  const photoCard = p.locator('button[aria-pressed]').filter({ hasText: photo.name }).locator('..');
  await photoCard.getByText('撤销授权并删除').click();
  await photoCard.getByText('取消').click();
  assert.equal((await display()).id, photo.id);
  await photoCard.getByText('撤销授权并删除').click();
  await photoCard.getByText('确认删除').click();
  await checkDisplay(preset.name);
  await api('avatars/select', { avatarId: photo.id }, { status: 404 });
  assert.ok(!(await readFile(db, 'utf8')).includes(photo.image));
  await api('avatars/select', { avatarId: video.id });
  await checkDisplay(video.name);
  await app.stop();
  const fallback = await checkDisplay('本机向导');
  const source = await readFile(new URL('../public/lx-studio-mark.svg', import.meta.url), 'utf8');
  assert.equal(fallback, 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source));
  assert.deepEqual(await kiosk.getByAltText('本机向导', { exact: true }).evaluate(img =>
    [img.naturalWidth, img.naturalHeight]), [432, 540]);
  assert.equal(markRequests, 0);
  assert.equal(await kiosk.getByAltText(video.name, { exact: true }).count(), 0);
  assert.equal(await kiosk.evaluate((old) => Array.from(document.images).some(img => old.includes(img.currentSrc)),
    [photo.image, video.image]), false);
  assert.deepEqual(problems, []);
  await browser.close();
  await app.start();
  assert.equal((await display()).id, video.id);
  await api('avatars/' + video.id + '/revoke', { confirmed: true });
  await app.stop();
  const restored = await disk();
  assert.ok(restored.coverHistory.every((r) => r.revokedAt));
  assert.ok(restored.avatars.every((a) => a.isPreset));
  await app.start({ LIVEX_PUBLIC_ONLY: '1' });
  assert.equal((await display()).id, preset.id);
  await api('avatars/select', { avatarId: preset.id }, { status: 403 });
  await test(local, 403);
  console.log(
    'Pilot covers: image and WebM, frame-only consent, delete/rollback, live kiosk, disconnected fallback, restart and loopback probe passed.'
  );
} finally {
  await browser?.close();
  host.closeAllConnections();
  host.close();
  await app.close();
}
