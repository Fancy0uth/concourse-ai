import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserLab, click, btn, has, capture } from './m4-browser-kit.mjs';
import { endpointMap } from './m4-lab-kit.mjs';
import { monitor } from './rtc-probe.mjs';

assert(process.env.LIVEX_MEDIA_KEY, 'Use npm run test:m4:weak');
await browserLab(async ({ f, page, browser }) => {
  const a = f.client();
  await a.request('trial', {});
  const m = endpointMap(await a.request('studio'));
  const p = await page('weak', 1350, 860);
  p.setDefaultTimeout(24000);
  await p.addInitScript(monitor);
  await p.goto(f.origin + '/p/' + m.web.token);
  const cdp = await p.context().newCDPSession(p);
  await cdp.send('Network.enable');
  const evidence = { browser: browser.version(), rules: [], samples: [] };
  // Apply the global rule before the first ICE offer so this Chromium build
  // also shapes peer traffic. Never infer success from the accepted rule ID.
  const now = () => p.evaluate(() => Math.round(performance.now()));
  const configure = async (kbps, loss) => {
    const at = await now();
    const condition = {
      urlPattern: '',
      latency: 60,
      downloadThroughput: kbps * 125,
      uploadThroughput: kbps * 125,
      packetLoss: loss,
      packetQueueLength: 24,
    };
    await cdp.send('Network.emulateNetworkConditionsByRule', {
      offline: false,
      matchedNetworkConditions: [condition],
    });
    evidence.rules.push({ at, kbps, loss, latency: condition.latency, queue: condition.packetQueueLength });
    return at;
  };
  const record = async () => {
    const data = await p.evaluate(async () => {
      const r = window.probe,
        t = await r.pc.getStats();
      const stats = {
        at: Math.round(performance.now()),
        link: r.pc.connectionState,
        mode: document.querySelector('.lx-signal').innerText,
      };
      t.forEach((row) => {
        if (row.type === 'inbound-rtp')
          stats[row.kind] = {
            fps: row.framesPerSecond,
            frames: row.framesDecoded,
            received: row.packetsReceived,
            lost: row.packetsLost,
            bytes: row.bytesReceived,
            jitter: row.jitter,
          };
      });
      return stats;
    });
    evidence.samples.push(data);
    return data;
  };
  const ask = async (text) => {
    await p.getByLabel('发送消息').fill(text);
    await click(p, '发送');
  };
  try {
    await ask('推荐跑鞋');
    await btn(p, '加购').first().click();
    await has(p, /购物车 · 1 款/);
    const cart = await p.locator('.lx-basket summary').innerText();
    await configure(500, 0);
    await click(p, '视频');
    await p.waitForFunction(() => window.probe.frames.length > 12 && window.probe.volumes.length > 5);
    const start = await record();
    for (let i = 0; i < 4; i++) {
      await p.waitForTimeout(1000);
      await record();
    }
    const at500 = await record();
    evidence.videoFps = Math.round((1000 * (at500.video.frames - start.video.frames)) / (at500.at - start.at));
    assert(evidence.videoFps > 10 && at500.mode.includes('实时视频'));
    const weak = await configure(260, 18);
    let low;
    do {
      await p.waitForTimeout(510);
      low = await record();
    } while (low.at - weak < 10000 && low.mode.includes('实时视频'));
    assert.equal(low.mode, '实时语音');
    evidence.downgradeMs = low.at - weak;
    evidence.lost = low.video.lost - at500.video.lost;
    assert(evidence.lost > 0, 'The receiver saw no loss. Check browser network emulation.');
    assert(await p.evaluate(() => window.probe.sent.some((s) => s.type === 'video' && !s.enabled)));
    await configure(260, 0);
    await has(p, /切换到语音与字幕/);
    await capture(p, 'weak-audio');
    // The same peer must actually play another answer after dropping video.
    const from = await now();
    await ask('摄像机无法配网');
    await btn(p, 'WYZE-CAM-V4').waitFor();
    await p.waitForFunction((s) => {
      const r = window.probe;
      const spoken = r.sent.find((x) => x.type === 'speak' && x.at > s);
      return (
        spoken &&
        r.events.some((x) => x.type === 'playing' && x.turn === spoken.turn) &&
        r.volumes.some((t) => t > spoken.at + 100)
      );
    }, from);
    const audible = await record();
    assert(audible.audio.received > low.audio.received);
    assert.equal(await btn(p, '语音').getAttribute('aria-pressed'), 'true');
    await click(p, '打开麦克风');
    await btn(p, '关闭麦克风').waitFor();
    await p.evaluate(() => {
      window.weakMic = window.probe.pc.getSenders().find((s) => s.track?.kind === 'audio').track;
    });
    const loss = await configure(260, 100);
    await p.waitForFunction(() => window.probe.pc.connectionState === 'closed');
    evidence.disconnectMs = (await now()) - loss;
    assert.equal(await p.evaluate(() => window.weakMic.readyState), 'ended');
    await has(p, /媒体连接已中断/);
    assert.equal(await btn(p, '文字').getAttribute('aria-pressed'), 'true');
    assert(!(await btn(p, '打开麦克风').isVisible()));
    await ask('比较太阳镜');
    await has(p, /弧光/);
    await record();
    assert.equal(await p.locator('.lx-basket summary').innerText(), cart);
    assert.equal(await p.evaluate(() => window.probe.pc.connectionState), 'closed');
    await capture(p, 'weak-text');
    await configure(1800, 0);
    await click(p, '视频');
    await p.waitForFunction(
      () => window.probe.pc.connectionState === 'connected' && document.querySelector('video').videoWidth > 0
    );
    await has(p, /实时视频/);
    assert.equal(await p.locator('.lx-basket summary').innerText(), cart);
    await btn(p, '打开麦克风').waitFor();
    const resumed = await record();
    assert.equal(resumed.link, 'connected');
    evidence.pass = true;
    console.log(
      'Weak network, browser CNY test cart preserved, video → audible voice → text + mic released → reconnected',
      JSON.stringify({
        fpsAt500: evidence.videoFps,
        videoLostAt260: evidence.lost,
        downgradeMs: evidence.downgradeMs,
        disconnectMs: evidence.disconnectMs,
      })
    );
  } finally {
    await cdp
      .send('Network.emulateNetworkConditionsByRule', { offline: false, matchedNetworkConditions: [] })
      .catch(() => {});
    if (process.env.LIVEX_EVIDENCE)
      await writeFile(join(process.env.LIVEX_EVIDENCE, 'weak.json'), JSON.stringify(evidence, null, 2));
  }
});
