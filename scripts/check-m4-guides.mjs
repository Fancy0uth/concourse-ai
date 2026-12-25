import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { browserLab, click, has, btn, capture, noOverflow } from './m4-browser-kit.mjs';
import { endpointMap } from './m4-lab-kit.mjs';
import { monitor } from './rtc-probe.mjs';

assert(process.env.LIVEX_MEDIA_KEY, 'Run npm run test:m4:guides');
await browserLab(
  async ({ f, page }) => {
    const a = f.client(),
      b = f.client();
    await a.request('trial', {});
    await b.request('trial', {});
    const studio = await a.request('studio'),
      guides = studio.guides;
    assert.equal(new Set(guides.map((g) => g.id)).size, 12);
    await a.request(
      'draft',
      { revision: studio.revision, draft: { ...studio.draft, guide: 'unknown' } },
      400
    );
    const ops = await page('guide editor', 1440, 1000);
    const [name, value] = a.headers().cookie.split('=');
    await ops.context().addCookies([{ name, value, url: f.origin, httpOnly: true }]);
    await ops.goto(f.origin);
    await click(ops, '编辑配置');
    const editor = ops.getByRole('region', { name: '实时三维向导' });
    await editor.scrollIntoViewIfNeeded();
    await click(editor, '星辰 · 赛事助手');
    assert.equal(await btn(editor, '星辰 · 赛事助手').getAttribute('aria-pressed'), 'true');
    await capture(ops, 'guide-editor');
    await ops.setViewportSize({ width: 390, height: 844 });
    await noOverflow(ops, 'guides');
    await click(ops, '保存草稿');
    await has(ops, /草稿已保存/);
    assert.equal((await a.request('studio')).draft.guide, 'chen');
    await ops.close();
    async function release(client, guide, channel = 'web') {
      const data = await client.request('studio');
      const revision = data.revision + 1;
      await client.request('draft', {
        revision: data.revision,
        draft: { ...data.draft, guide, device: 'halo', welcome: '欢迎来到北岸服务台。' },
      });
      const preview = await client.request('preview', { revision, query: '试用' });
      assert.equal(preview.config.guide, guide);
      const generation = endpointMap(data)[channel].generation;
      await client.request('publish', {
        revision,
        note: '三维造型验收',
        channels: [channel],
        generations: { [channel]: generation },
      });
      const url = f.origin + '/p/' + endpointMap(data)[channel].token;
      const result = await (await fetch(url + '/api/config')).json();
      assert.equal(result.guide, guide);
      return url;
    }
    const records = [];
    async function view(client, id, title, keep = false) {
      const url = await release(client, id);
      const p = await page('guide ' + title, 1280, 850);
      p.setDefaultTimeout(23000);
      await p.addInitScript(monitor);
      // Deliberately ask for another guide. The server must use the publication.
      await p.route('**/api/media/offer', (r) =>
        r.continue({
          postData: JSON.stringify({
            ...r.request().postDataJSON(),
            guide: id === 'lan' ? 'bo' : 'lan',
            dark: true,
          }),
        })
      );
      await p.goto(url);
      const result = p.waitForResponse((r) => r.url().endsWith('/api/media/offer'));
      await click(p, '视频');
      const hand = await (await result).json();
      assert.equal(hand.guide, id);
      assert.equal(hand.dark, false);
      await p.waitForFunction(() => window.probe.frames.length >= 14 && window.probe.volumes.length >= 4);
      const sample = await p.evaluate(async (guides) => {
        const canvas = document.createElement('canvas');
        canvas.width = 60;
        canvas.height = 78;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const pixels = (image) => {
          ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
          return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        };
        const actual = pixels(document.querySelector('video'));
        const scores = await Promise.all(
          guides.map(async (g) => {
            const image = new Image();
            image.src = g.image;
            await image.decode();
            const expected = pixels(image);
            let sum = 0;
            for (let i = 0; i < expected.length; i++) sum += Math.abs(expected[i] - actual[i]);
            return { id: g.id, error: Math.round((sum * 100) / expected.length) / 100 };
          })
        );
        const r = window.probe;
        return {
          closest: scores.sort((a, b) => a.error - b.error).slice(0, 2),
          frames: r.frames.length,
          audio: r.volumes.length,
          connection: r.pc.connectionState,
        };
      }, guides);
      assert.equal(sample.connection, 'connected');
      console.log(
        id,
        'decoded',
        sample.frames,
        'voiced',
        sample.audio,
        'nearest',
        JSON.stringify(sample.closest)
      );
      assert.equal(sample.closest[0].id, id);
      records.push({ id, ...sample });
      if (id === 'mi' || id === 'chen') await capture(p, 'guide-rtc-' + id);
      if (!keep) {
        await click(p, '文字');
        await p.close();
      }
      return p;
    }
    const [a1, b1] = await Promise.all([view(a, 'mi', 'A', true), view(b, 'chen', 'B', true)]);
    await b.request('channels/web/offline', { generation: 2 });
    await has(b1, /失效|下线|已更/);
    await a1.waitForFunction(
      () => window.probe.frames.length > 28 && window.probe.pc.connectionState === 'connected'
    );
    await b1.close();
    await a1.close();
    for (const g of guides) if (!['mi', 'chen'].includes(g.id)) await view(a, g.id, g.id);
    const url = await release(b, 'mu', 'kiosk');
    const k = await page('Halo', 1440, 970);
    await k.addInitScript(monitor);
    await k.goto(url);
    const offer = k.waitForResponse((r) => r.url().endsWith('/api/media/offer'));
    await click(k, '连接数字人');
    const body = await (await offer).json();
    assert.equal(body.dark, true);
    assert.equal(body.guide, 'mu');
    await k.waitForFunction(() => window.probe.frames.length > 15);
    const mean = await k.evaluate(() => {
      const c = document.createElement('canvas'),
        ctx = c.getContext('2d');
      ctx.drawImage(document.querySelector('video'), 0, 0);
      const data = ctx.getImageData(0, 0, 54, 50).data;
      return data.reduce((s, t, i) => (i % 4 < 3 ? s + t : s), 0) / 4050 / 2;
    });
    assert(mean < 12, 'Halo background ' + mean);
    await capture(k, 'guide-halo');
    await click(k, '结束并清屏');
    if (process.env.LIVEX_EVIDENCE)
      await writeFile(
        join(process.env.LIVEX_EVIDENCE, 'guide-rtc.json'),
        JSON.stringify({ records, mean }, null, 2)
      );
    console.log(
      '12/12 received video identities, simultaneous publications, invalidated session and Halo background verified.'
    );
  },
  { args: ['--use-fake-device-for-media-stream', '--use-angle=swiftshader'] }
);
