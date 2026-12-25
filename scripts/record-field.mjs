// Record only fresh, public, fixture-backed kiosk pages. No workstation or desktop capture.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { browserLab, capture, click, has, noOverflow } from './m4-browser-kit.mjs';
import { endpointMap } from './m4-lab-kit.mjs';

assert(process.env.LIVEX_EVIDENCE, '请先指定外置的 LIVEX_EVIDENCE。');
const evidence = resolve(process.env.LIVEX_EVIDENCE);
await mkdir(evidence, { recursive: true });
const sample = JSON.parse(await readFile(new URL('../docs/samples/venue.json', import.meta.url), 'utf8'));
const answer = { question: '哪里可借用轮椅？', answer: '请至北展厅入口的志愿者服务台登记。' };
const clips = [];
await browserLab(async ({ f, page, browser }) => {
  const visit = async (name, title, custom, interact) => {
    const agent = f.client();
    await agent.request('trial', {});
    if (custom) {
      const checked = await agent.request('venue/preview', { network: sample, revision: 0 });
      await agent.request('venue/publish', {
        network: checked.network,
        revision: 0,
        preview: checked.preview,
      });
      const studio = await agent.request('studio');
      const { revision } = await agent.request('draft', {
        revision: studio.revision,
        draft: { ...studio.draft, fieldAnswers: [answer] },
      });
      await agent.request('preview', { revision, query: '路线' });
      await agent.request('publish', {
        channels: ['kiosk'],
        note: '双层展馆导览',
        revision,
        generations: { kiosk: endpointMap(studio).kiosk.generation },
      });
    }
    const channel = endpointMap(await agent.request('studio')).kiosk;
    const size = { width: 1440, height: 900 };
    const p = await page(name, size.width, size.height, { recordVideo: { dir: f.root, size } });
    const rec = p.video();
    const chapters = [];
    const start = Date.now();
    const chapter = (label) => chapters.push({ label, at: Date.now() - start });
    const delay = (ms = 1700) => p.waitForTimeout(ms);
    const field = () => p.waitForResponse((r) => r.url().endsWith('/api/visit/field-guide') && r.ok());
    const ready = field();
    const task = p.getByLabel('当前任务');
    const map = p.getByLabel('室内导航');
    const input = p.getByPlaceholder('输入目的地、商品或手册问题');
    const ask = async (message) => {
      await input.pressSequentially(message, { delay: 85 });
      await delay(400);
      await input.press('Enter');
    };
    await p.goto(f.origin + '/p/' + channel.token);
    await ready;
    await input.waitFor();
    await p.evaluate(() => document.fonts.ready);
    await interact({ p, task, map, agent, chapter, delay, field, ask });
    await noOverflow(p, name);
    await delay();
    await p.close();
    await rec.saveAs(join(evidence, name + '.webm'));
    // Verify playback and timeline with a separate, isolated Chrome context.
    const probe = await browser.newPage();
    await probe.route('http://127.0.0.1/film', (r) =>
      r.fulfill({ path: join(evidence, name + '.webm'), contentType: 'video/webm' })
    );
    const review = await probe.evaluate(async () => {
      const v = document.createElement('video');
      v.muted = true;
      v.src = 'http://127.0.0.1/film';
      await v.play();
      v.currentTime = 1;
      await new Promise((resolve, reject) => {
        v.onseeked = resolve;
        v.onerror = reject;
      });
      return { width: v.videoWidth, height: v.videoHeight, duration: v.duration };
    });
    await probe.close();
    assert.equal(review.width, size.width);
    assert.equal(review.height, size.height);
    assert(Number.isFinite(review.duration) && review.duration * 1000 > chapters.at(-1).at);
    clips.push({ name, title, ...review, chapters });
    console.log(title, review.duration, 's', chapters.map((c) => c.label).join(' / '));
  };

  await visit('airport-tour', 'T2 · 问路和查货', false, async ({ p, task, map, chapter, delay, ask }) => {
    chapter('问路时同时查鞋码');
    await delay(700);
    await p.getByText('B12 路线 + 42 码库存').click();
    await has(task, '余 3');
    await has(task, /B12/);
    await click(map, '3D 导航');
    await map.locator('canvas').first().waitFor();
    await delay();
    await capture(p, 'airport-tour');
    chapter('切换平面图');
    await click(map, '平面图');
    await delay();
    chapter('换目的地，保留查货结果');
    await ask('咖啡店怎么走');
    await has(task, /咖啡|星巴克/);
    await has(task, '余 3');
    await click(map, '3D 导航');
    await map.locator('canvas').first().waitFor();
  });

  await visit(
    'expo-tour',
    '云岸展馆 · 封路与离线服务',
    true,
    async ({ p, task, map, agent, chapter, delay, field, ask }) => {
      chapter('出发去二楼主论坛');
      await ask('主论坛怎么走');
      await has(task, /云端会场/);
      await click(map, '3D 导航');
      await map.locator('canvas').first().waitFor();
      const stairs = map.getByText('楼梯至 2F');
      const elevator = map.getByText('电梯至 2F');
      await stairs.scrollIntoViewIfNeeded();
      await delay();
      chapter('改用无障碍路线');
      await click(map, '无障碍');
      await elevator.scrollIntoViewIfNeeded();
      await has(p, /路线已更新.*无障碍.*电梯.*77 米/);
      await delay();
      await capture(p, 'expo-tour');
      chapter('电梯停运，暂停指路');
      await agent.request('venue/feed', { revision: 1, closed: ['elevator'] });
      await map.getByText(/当前通行条件下无可用路线/).scrollIntoViewIfNeeded();
      await has(p, /当前路线不通/);
      assert(!(await stairs.isVisible()));
      await delay(2400);
      chapter('电梯恢复，自动重算');
      await agent.request('venue/feed', { revision: 2, closed: ['east'] });
      await elevator.scrollIntoViewIfNeeded();
      await has(p, /已改道.*无障碍.*电梯/);
      await delay();
      chapter('断网后查询公开路线与服务台');
      await p.context().setOffline(true);
      await has(p, '离线指引');
      await delay(800);
      await click(p, '云端会场');
      const offline = p.locator('[aria-label="离线服务"] article');
      await has(offline, /上楼/);
      await p.getByLabel('无障碍路线').check();
      await has(offline, /电梯/);
      await delay();
      await click(p, answer.question);
      await has(p, answer.answer);
      await delay();
      chapter('网络恢复后清除旧会话');
      const reset = field();
      await p.context().setOffline(false);
      await reset;
      await p.getByPlaceholder('输入目的地、商品或手册问题').waitFor();
      assert(!(await task.isVisible()));
      assert(!(await p.locator('body').innerText()).includes(answer.answer));
    }
  );
});
await writeFile(
  join(evidence, 'field-tours.json'),
  JSON.stringify(
    {
      time: new Date().toISOString(),
      source: 'Chrome / two isolated trial workspaces / fixture data / no audio',
      clips,
    },
    null,
    2
  )
);
