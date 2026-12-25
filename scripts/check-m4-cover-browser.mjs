import assert from 'node:assert/strict';
import { browserLab, click, btn, has, capture, noOverflow } from './m4-browser-kit.mjs';

await browserLab(async ({ f, page }) => {
  const p = await page('cover');
  await p.goto(f.origin);
  await click(p, '创建试用空间');
  await click(p, '编辑配置');
  const requests = [];
  p.on('request', (r) => {
    if (r.method() === 'POST') requests.push(r);
  });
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
    const chunks = [];
    const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
    rec.ondataavailable = (e) => chunks.push(e.data);
    const complete = new Promise((resolve) => {
      rec.onstop = () => resolve();
    });
    rec.start();
    for (let n = 1; n < 10; n++) {
      draw(n);
      await new Promise((r) => setTimeout(r, 95));
    }
    rec.stop();
    await complete;
    stream.getTracks().forEach((t) => t.stop());
    const data = new Uint8Array(await new Blob(chunks).arrayBuffer());
    return [png, Array.from(data)];
  });
  const until = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
  const panel = p.locator('dialog');
  await click(p, '定制封面与授权');
  for (const medium of ['image', 'video']) {
    await click(panel, '新增封面');
    const name = medium === 'image' ? '云港导览' : '云港视频帧';
    const file =
      medium === 'image'
        ? { name: 'demo.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }
        : { name: 'demo.webm', mimeType: 'video/webm', buffer: Buffer.from(webm) };
    await panel.locator('input[type="file"]').setInputFiles(file);
    await panel.locator('canvas:visible').waitFor();
    await panel.locator('input[name=name]').fill(name);
    await panel.locator('input[name=reference]').fill('TEST-' + medium);
    await panel.locator('input[name=until]').fill(until);
    const start = requests.length;
    await click(panel, '生成并提交审核');
    assert.equal(requests.length, start);
    await panel.locator('input[name=consent]').check();
    await panel.getByLabel('外站挂件').check();
    if (medium === 'video') {
      const slider = panel.getByLabel('视频帧', { exact: true });
      await slider.press('ArrowRight');
      await panel.locator('canvas:visible').waitFor();
      assert(Number(await slider.inputValue()) > 0);
      await noOverflow(p, 'cover upload');
      await capture(p, 'cover-import');
    }
    await click(panel, '生成并提交审核');
    const entry = panel.locator('.lx-cover-record').filter({ hasText: name });
    await entry.getByText('待审核', { exact: true }).waitFor();
    await click(entry, '审核授权');
    await entry.getByRole('checkbox').check();
    await click(entry, '批准使用');
    await has(entry, '可使用');
  }
  const frames = requests.filter((r) => new URL(r.url()).pathname.endsWith('/frame'));
  assert.equal(frames.length, 2);
  for (const r of frames) {
    assert.equal(await r.headerValue('content-type'), 'application/octet-stream');
    assert.equal(Number(await r.headerValue('content-length')), 432 * 540 * 4);
  }
  await capture(p, 'cover-review');
  const entry = panel.locator('.lx-cover-record').filter({ hasText: '云港视频帧' });
  await click(entry, '用于草稿');
  await has(p, '云港视频帧');
  await click(p, '保存并预览');
  await click(p, '选择渠道发布');
  await panel.getByLabel('App 内嵌页').check();
  await panel.locator('textarea').fill('授权封面');
  await has(panel, /当前封面未授权/);
  assert(await btn(panel, '确认发布到 2 个渠道').isDisabled());
  await panel.getByLabel('App 内嵌页').uncheck();
  await panel.getByLabel('外站挂件').check();
  await click(panel, '确认发布到 2 个渠道');
  await has(p, '已发布到所选渠道。');
  await click(p, '返回渠道');
  const client = await page('web');
  const link = await p.getByRole('link', { name: '打开网页服务台' }).getAttribute('href');
  await client.goto(link);
  const selector = 'img[src*="/api/portrait"]';
  await client.waitForFunction((s) => document.querySelector(s)?.naturalWidth === 432, selector);
  await click(p, '外站挂件');
  const embed = await page('embedded');
  const widget = await p.getByRole('link', { name: '打开外站体验' }).getAttribute('href');
  await embed.goto(widget);
  await embed.locator(selector).first().waitFor({ state: 'attached' });
  await embed
    .locator(selector)
    .first()
    .evaluate((node) => node.decode());
  await click(p, '编辑配置');
  await click(p, '定制封面与授权');
  await p.setViewportSize({ width: 390, height: 844 });
  await noOverflow(p, 'cover review mobile');
  await click(entry, '撤销并删除');
  await entry.locator('input[name=reason]').fill('回归清理');
  await entry.getByRole('checkbox').check();
  await click(entry, '确认删除');
  await has(entry, '已撤销');
  await client.reload();
  await client.locator('img[src="/lx-studio-mark.svg"]').first().waitFor({ state: 'attached' });
  console.log(
    'Cover browser: PNG + WebM local decode, consent first, only 2 bounded frames sent, review + scope denial, web and external widget pixels, narrow removal and live fallback passed'
  );
});
