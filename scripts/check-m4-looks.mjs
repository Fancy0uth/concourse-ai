import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { browserLab, btn, capture, click, has, noOverflow } from './m4-browser-kit.mjs';
import { endpointMap } from './m4-lab-kit.mjs';
import { monitor } from './rtc-probe.mjs';

assert(process.env.LIVEX_MEDIA_KEY, 'Run npm run test:m4:looks');
await browserLab(
  async ({ f, page }) => {
    const a = f.client(),
      b = f.client();
    await a.request('trial', {});
    await b.request('trial', {});
    const other = await f.member(a, 'admin');
    async function open(client, title) {
      const p = await page(title, 1430, 1060);
      const [name, value] = client.headers().cookie.split('=');
      await p.context().addCookies([{ name, value, url: f.origin, httpOnly: true }]);
      await p.goto(f.origin);
      await click(p, '编辑配置');
      await click(p, '定制封面与授权');
      return p;
    }
    const canvas = createCanvas(432, 540),
      ctx = canvas.getContext('2d');
    for (const [color, x, y, w, h] of [
      ['#884862', 0, 0, 432, 540],
      ['#ff412c', 0, 400, 432, 140],
      ['#a03d1d', 142, 400, 46, 140],
      ['#ffce5b', 190, 400, 50, 140],
    ]) {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
    }
    const author = await open(a, 'drawing');
    const panel = author.locator('dialog');
    await click(panel, '新增封面');
    await panel
      .locator('input[type=file]')
      .setInputFiles({ name: 'colors.png', mimeType: 'image/png', buffer: canvas.toBuffer('image/png') });
    await panel.locator('canvas:visible').waitFor();
    await panel.locator('input[name=name]').fill('木棉服务员');
    await panel.locator('input[name=reference]').fill('DEMO-LOOK-1');
    await panel
      .locator('input[name=until]')
      .fill(new Date(Date.now() + 86400000 * 16).toISOString().slice(0, 10));
    await panel.locator('input[name=consent]').check();
    await panel.locator('input[name=styleAllowed]').check();
    const submit = btn(panel, '生成并提交审核');
    assert(await submit.isDisabled());
    await click(panel, '从裁切帧取色');
    assert.equal(await panel.getByLabel('外套', { exact: true }).inputValue(), '#ff412c');
    await panel.getByLabel('服装款式').selectOption('headset');
    await click(panel, '预览三维造型');
    await panel.getByAltText('LAM 造型预览').waitFor();
    await panel.getByLabel('眼镜').selectOption('ink');
    assert(await submit.isDisabled());
    const drawing = author.waitForRequest((r) => r.url().endsWith('/portraits/preview-guide'));
    await click(panel, '预览三维造型');
    assert.deepEqual(Object.keys((await drawing).postDataJSON()).sort(), ['look', 'styleAllowed']);
    const thumb = panel.getByAltText('LAM 造型预览');
    await thumb.waitFor();
    const drawn = await thumb.getAttribute('src');
    assert.match(drawn, /^data:image\/jpeg;base64,/);
    await submit.scrollIntoViewIfNeeded();
    await capture(author, 'look-designer');
    await author.setViewportSize({ width: 390, height: 844 });
    await noOverflow(author, 'look editor');
    assert(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 2));
    await submit.click();
    await has(panel, /需另一位管理员/);
    assert.equal(await btn(panel, '审核授权').count(), 0);
    const item = (await a.request('portraits')).items[0];
    assert.equal(item.motion_thumb === drawn, true, 'review preview must match local generation');
    assert(!('look' in item));
    assert.equal((await b.request('portraits')).items.length, 0);
    const path = 'portraits/' + item.id + '/';
    const approval = { confirm: true, reference: item.reference, reviewMotion: true };
    await a.request(path + 'approve', approval, 409);
    await b.request(path + 'approve', approval, 409);
    await other.request(path + 'approve', { ...approval, reviewMotion: false }, 409);
    await author.close();
    const reviewer = await open(other, 'review');
    const review = reviewer.locator('dialog');
    await click(review, '审核授权');
    await review.getByRole('checkbox').check();
    await capture(reviewer, 'look-review');
    await click(review, '批准使用');
    await has(review, '可使用');
    await click(review, '用于草稿');
    await reviewer.getByAltText('已审核三维造型').waitFor();
    await click(reviewer, '保存草稿');
    await has(reviewer, /草稿已保存/);
    await reviewer.close();

    const draft = await a.request('studio'),
      revision = draft.revision;
    assert.equal(draft.draft.portrait, 'cover-' + item.id);
    const preview = await a.request('preview', { revision, query: '导览' });
    assert.equal(preview.config.guide, 'lin');
    const targets = { revision, generations: { web: 1, kiosk: 1 }, note: '合成色卡造型' };
    await a.request('publish', { ...targets, channels: ['web', 'kiosk'] }, 403);
    const published = await a.request('publish', { ...targets, channels: ['web'] });
    const address = f.origin + '/p/' + endpointMap(published).web.token;
    const config = async () => await (await fetch(address + '/api/config')).json();
    const live = await config();
    assert.equal(live.guideName, '木棉服务员');
    assert(!/DEMO-LOOK|ff412c|motion_thumb/.test(JSON.stringify(live)));
    const archived = await f.db.tx(a.user.org, null, (q) => q.all('SELECT config FROM releases'));
    assert(!/ff412c|motion_thumb|data:image/.test(JSON.stringify(archived)));
    const visitor = await page('look visit', 1240, 820);
    visitor.setDefaultTimeout(22000);
    await visitor.addInitScript(monitor);
    await visitor.route('**/api/media/offer', (r) =>
      r.continue({
        postData: JSON.stringify({ ...r.request().postDataJSON(), guide: 'mu', look: { jacket: '#32ff42' } }),
      })
    );
    await visitor.goto(address);
    const reply = visitor.waitForResponse((r) => r.url().endsWith('/api/media/offer'));
    await click(visitor, '视频');
    const result = await (await reply).json();
    assert.equal(result.guide, 'lin');
    await visitor.waitForFunction(() => window.probe.frames.length > 16 && window.probe.volumes.length > 4);
    const stats = await visitor.evaluate(async (approved) => {
      const page = document.createElement('canvas');
      page.width = 120;
      page.height = 155;
      const ctx = page.getContext('2d', { willReadFrequently: true });
      function read(source) {
        ctx.drawImage(source, 0, 0, 120, 155);
        return ctx.getImageData(0, 0, 120, 155).data;
      }
      async function load(source) {
        const ref = new Image();
        ref.src = source;
        await ref.decode();
        return read(ref);
      }
      const actual = read(document.querySelector('video'));
      const diff = (sample) => {
        let delta = 0;
        for (let i = 0; i < actual.length; i++) delta += Math.abs(actual[i] - sample[i]);
        return Number((delta / actual.length).toFixed(2));
      };
      return {
        approved: diff(await load(approved)),
        preset: diff(await load('/lx-guide-lin.webp')),
        frames: window.probe.frames.length,
        voiced: window.probe.volumes.length,
      };
    }, drawn);
    assert(stats.approved < stats.preset * 0.72, JSON.stringify(stats));
    await capture(visitor, 'look-rtc');
    await other.request(path + 'remove', { confirm: true, reason: '测试结束' });
    await visitor.waitForFunction(() => window.probe.pc.connectionState === 'closed');
    const fallback = await config();
    assert.equal(fallback.guide, draft.draft.guide);
    assert.equal(fallback.generation, live.generation + 1);
    assert.equal(fallback.portrait, '/lx-studio-mark.svg');
    const cleared = await f.db.tx(a.user.org, null, (q) =>
      q.one('SELECT motion IS NULL AND thumb IS NULL AND frame IS NULL AS ok FROM portraits WHERE id=$1', [
        item.id,
      ])
    );
    assert(cleared.ok);
    await a.request('draft', { revision: (await a.request('studio')).revision, draft: draft.draft }, 409);
    if (process.env.LIVEX_EVIDENCE)
      await writeFile(
        join(process.env.LIVEX_EVIDENCE, 'looks.json'),
        JSON.stringify({ ...stats, closed: true, cleared: true }, null, 2)
      );
    console.log(
      'Authorized look, second reviewer, no channel widening, decoded pixel MAE, revocation and deleted assets passed',
      JSON.stringify(stats)
    );
  },
  { args: ['--use-fake-device-for-media-stream', '--use-angle=swiftshader'] }
);
