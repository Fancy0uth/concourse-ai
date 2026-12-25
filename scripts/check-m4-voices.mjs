import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserLab, capture, click, has, noOverflow } from './m4-browser-kit.mjs';
import { endpointMap, guest } from './m4-lab-kit.mjs';
import { monitor } from './rtc-probe.mjs';
import { recognitionNames } from '../server/media.mjs';
import { redact } from '../server/workspace/privacy.mjs';

// Run separately with --catalog-only on a machine without a media server.
function checkVocabulary() {
  const shop = { tools: ['catalog'] };
  const kiosk = { channel: 'kiosk', config: shop };
  const req = { lx: kiosk, body: { places: ['访客注入词'], inventory: [{ name: '其他货物' }] } };
  const publicMap = () => [{ type: 'origin', name: '当前位置' }, { name: '杏林展厅' }, { name: '杏林展厅' }];
  const names = ['云杉冲锋衣', '清泉陶瓷杯'];
  const publicCatalog = () => [
    { name: names[0], highlight: '不要让备注进入词表', sku: '产品编号' },
    { name: names[1] + ' · 浅蓝', color: '浅蓝' },
    { name: names[1] + ' · 深蓝', color: '深蓝' },
    { name: '不符色名 · 墨绿', color: '黄色' },
    ...['一号登机口', '航站楼B12', '购买降价', '取消订单', '开启相机', '确认退款',
      '甲/乙', '尺寸', '姓名地址', '登录密码', '保密词汇', '这段提示超过允许的长度'].map((name) => ({ name })),
  ];
  const sanitize = (s) => s === '保密词汇' ? { sanitized: '[已脱敏]' } : redact(s);
  const source = { publicMap, publicCatalog, sanitize };
  const onlyMap = ['杏林展厅'];
  const map = { places: onlyMap, products: [] };
  assert.deepEqual(recognitionNames(req, source), { places: onlyMap, products: names });
  const disabled = { publicMap, publicCatalog: () => assert.fail('catalogue should not be read'), sanitize };
  for (const config of [{}, { tools: [] }, { tools: ['checkout'] }, { tools: 'catalog' }])
    assert.deepEqual(recognitionNames({ lx: { ...kiosk, config } }, disabled), map);
  for (const channel of ['qr', 'web', 'widget', 'app', 'phone', 'sms', 'unknown'])
    assert.deepEqual(recognitionNames({ lx: { ...kiosk, channel } }, disabled), { places: [], products: [] });
  assert.deepEqual(recognitionNames(req, { ...source, publicCatalog: () => [{ name: '竹影茶盘' }] }),
    { places: onlyMap, products: ['竹影茶盘'] });
  const many = () => Array.from('春夏秋冬雪霜水杉海杏树山云岛岩风松竹桂花梨桃雨雾空', c => ({ name: c + '泉水' }));
  assert.equal(recognitionNames(req, { ...source, publicCatalog: many }).products.length, 12);
  assert.equal(recognitionNames(req, { ...source, publicCatalog: many, publicMap: () => many().slice(0, 22).reverse()
    .map((x) => ({ name: x.name + '站' })) }).products.length, 2);
  assert.equal(recognitionNames(req, { ...disabled, publicMap: many }).places.length, 24);
  assert.deepEqual(recognitionNames(req, { ...source, publicCatalog: () => [{ name: onlyMap[0] }] }), map);
  console.log('Published kiosk vocabulary, disabled channels, tenant isolation and limits passed');
}
checkVocabulary();
if (process.argv.includes('--catalog-only')) process.exit(0);


assert(process.env.LIVEX_MEDIA_KEY, 'Run npm run test:m4:voices');
const names = ['mist', 'reed', 'amber'];
const welcome = '您好，我是您的购物助手。';
const report = {
  time: new Date().toISOString(),
  source: 'Fixed studio samples and decoded browser loopback',
  samples: [],
  sessions: [],
};
const reference = new Map();

// Compare relative loudness in 10 ms windows rather than identical PCM bytes.
// Opus and the browser's jitter buffer introduce a variable delay.
function trace(pcm) {
  const bins = [];
  for (let i = 0; i + 160 <= pcm.length; i += 160) {
    let power = 0;
    for (let j = i; j < i + 160; j++) power += pcm[j] * pcm[j];
    bins.push(Math.sqrt(power / 160));
  }
  const cut = Math.max(...bins) * 0.05;
  const start = bins.findIndex((x) => x > cut);
  assert(start >= 0, 'No voiced sample');
  return bins.slice(start, bins.findLastIndex((x) => x > cut) + 1);
}
function similarity(actual, target) {
  let best = 0;
  const energy = (x) => x.reduce((a, b) => a + b * b, 0);
  const factor = Math.sqrt(energy(actual) * energy(target));
  for (let offset = -20; offset <= 20; offset++) {
    const score = actual.reduce((sum, s, i) => sum + s * (target[i + offset] || 0), 0) / factor;
    best = Math.max(best, score);
  }
  return +best.toFixed(3);
}
function listen() {
  const create = RTCPeerConnection.prototype.createDataChannel;
  RTCPeerConnection.prototype.createDataChannel = function (...args) {
    this.addEventListener('track', ({ track }) => {
      if (track.kind !== 'audio') return;
      const ctx = new AudioContext({ sampleRate: 16000 });
      const source = ctx.createMediaStreamSource(new MediaStream([track]));
      const recorder = ctx.createScriptProcessor(1024, 1, 1);
      const sink = ctx.createGain();
      sink.gain.value = 0;
      const state = (window.clip = { ctx, source, recorder, sink, blocks: [] });
      recorder.onaudioprocess = (event) => state.blocks.push(Array.from(event.inputBuffer.getChannelData(0)));
      source.connect(recorder);
      recorder.connect(sink);
      sink.connect(ctx.destination);
      ctx.resume();
    });
    return create.apply(this, args);
  };
}

await browserLab(
  async ({ f, page }) => {
    const a = f.client();
    await a.request('trial', {});
    const agent = await f.member(a, 'agent');
    const studio = await a.request('studio');
    assert.deepEqual(studio.voices, ['auto', ...names]);
    await agent.request('voice-preview', { voice: 'mist', language: 'zh' }, 403);
    for (const body of [
      { voice: 'unknown', language: 'en' },
      { voice: 'mute', language: 'zh' },
      { voice: 'reed', language: 'ja' },
      { voice: 'auto', language: 'zh', text: 'untrusted prompt' },
    ])
      await a.request('voice-preview', body, 400);
    await a.request('draft', { revision: studio.revision, draft: { ...studio.draft, voice: 3 } }, 400);
    const ops = await page('voice editor', 1400, 910);
    const [name, value] = a.headers().cookie.split('=');
    await ops.context().addCookies([{ name, value, url: f.origin, httpOnly: true }]);
    await ops.addInitScript(() => {
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function (...args) {
        if (this.src.startsWith('blob:')) window.demo = this;
        return play.apply(this, args);
      };
    });
    await ops.goto(f.origin);
    await click(ops, '编辑配置');
    const select = ops.getByLabel('语音', { exact: true });
    await select.selectOption('mist');
    await select.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await ops.evaluate(() => scrollBy(0, -135));
    await click(ops, '试听中文');
    await ops.waitForFunction(() => window.demo?.currentTime > 0.05 && !window.demo.paused);
    await capture(ops, 'voice-editor');
    await select.selectOption('reed');
    await ops.waitForFunction(() => window.demo.paused && !window.demo.hasAttribute('src'));
    await click(ops, '试听英文');
    await ops.waitForFunction(() => window.demo?.currentTime > 0.05 && !window.demo.paused);
    await click(ops, '停止英文');
    await ops.waitForFunction(() => window.demo.paused && !window.demo.hasAttribute('src'));
    await ops.setViewportSize({ width: 390, height: 844 });
    await noOverflow(ops, 'voice sample');
    await click(ops, '保存草稿');
    await has(ops, /草稿已保存/);
    assert.equal((await a.request('studio')).draft.voice, 'reed');
    await ops.close();

    for (const language of ['zh', 'en']) {
      const unique = new Set();
      for (const voice of ['auto', ...names]) {
        const { wav } = await a.request('voice-preview', { voice, language });
        const bytes = Buffer.from(wav, 'base64');
        assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
        assert.equal(bytes.readUInt32LE(24), 16000);
        assert.equal(bytes.readUInt16LE(22), 1);
        const pcm = new Int16Array(bytes.buffer, bytes.byteOffset + 44, (bytes.length - 44) / 2);
        const signature = trace(pcm);
        const ms = Math.round(pcm.length / 16);
        assert(ms > 600 && ms < 9000);
        unique.add(createHash('sha256').update(bytes).digest('hex'));
        if (language === 'zh') reference.set(voice, signature);
        report.samples.push({ voice, language, ms });
      }
      assert.equal(unique.size, names.length + 1);
    }
    const url = f.origin + '/p/' + endpointMap(studio).web.token;
    async function publish(voice) {
      const data = await a.request('studio');
      const { revision } = await a.request('draft', {
        revision: data.revision,
        draft: { ...data.draft, welcome, voice },
      });
      const preview = await a.request('preview', { revision, query: '导览' });
      assert.equal(preview.config.voice, voice);
      const release = await a.request('publish', {
        revision,
        channels: ['web'],
        generations: { web: endpointMap(data).web.generation },
        note: '音色回归',
      });
      return endpointMap(release).web.generation;
    }
    async function visit(voice) {
      assert.equal((await (await fetch(url + '/api/config')).json()).voice, voice);
      const p = await page('stream ' + voice);
      p.setDefaultTimeout(24000);
      await p.addInitScript(monitor);
      await p.addInitScript(listen);
      await p.route('**/api/media/offer', (route) =>
        route.continue({
          postData: JSON.stringify({ ...route.request().postDataJSON(), voice: 'auto', sid: 2 }),
        })
      );
      await p.goto(url);
      const offer = p.waitForResponse((r) => r.url().endsWith('/api/media/offer'));
      await click(p, '视频');
      assert.equal((await (await offer).json()).voice, voice);
      await p.waitForFunction(
        () => window.probe.events.some((e) => e.type === 'ended') && window.probe.volumes.length > 4
      );
      await p.waitForTimeout(340);
      const { ms, phrase, pcm } = await p.evaluate(() => {
        const probe = window.probe;
        const sent = probe.sent.find((e) => e.type === 'speak');
        return {
          ms: Math.round(probe.volumes[0] - sent.at),
          phrase: sent.text,
          pcm: window.clip.blocks.flat(),
        };
      });
      assert.equal(phrase, welcome);
      const signature = trace(pcm);
      const matches = Array.from(reference, ([id, target]) => ({
        id,
        score: similarity(signature, target),
      })).sort((a, b) => b.score - a.score);
      const row = { voice, ms, matches };
      console.log('WebRTC', JSON.stringify(row));
      assert.equal(matches[0].id, voice);
      assert(matches[0].score > 0.67);
      report.sessions.push(row);
      return p;
    }
    await publish('mist');
    const first = await visit('mist');
    const generation = await publish('reed');
    await first.waitForFunction(() => window.probe.pc.connectionState === 'closed');
    const second = await visit('reed');
    await a.request('channels/web/rollback', { generation });
    await second.waitForFunction(() => window.probe.pc.connectionState === 'closed');
    const restored = await visit('mist');
    await publish('mute');
    await restored.waitForFunction(() => window.probe.pc.connectionState === 'closed');
    const status = await (await fetch(url + '/api/media/status')).json();
    assert(!status.speech && !status.video && !status.voiceIds);
    const muted = guest(f.origin, endpointMap(await a.request('studio')).web);
    await muted.start();
    await muted.request('media/offer', { sdp: 'v=0\r\nm=audio 0', voice: 'auto' }, 403);
    if (process.env.LIVEX_EVIDENCE)
      await writeFile(
        join(process.env.LIVEX_EVIDENCE, 'voices.json'),
        JSON.stringify({ ...report, closed: true, muted: true }, null, 2)
      );
    console.log(
      'Verified preview roles, 8 PCM samples, decoded WebRTC matches, rollback, channel revocation and mute'
    );
  },
  { args: ['--use-fake-device-for-media-stream', '--use-angle=swiftshader'] }
);
