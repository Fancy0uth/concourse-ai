import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { turnConfig, readTurn } from '../server/workspace/turn.mjs';
import { browserLab, btn, click, has } from './m4-browser-kit.mjs';
import { endpointMap, guest } from './m4-lab-kit.mjs';
import { runtime, runPython } from './test-server.mjs';
import { monitor } from './rtc-probe.mjs';

assert(process.env.LIVEX_MEDIA_KEY, 'Use npm run test:m4:turn');
const secret = randomBytes(32).toString('hex');
const exe =
  process.env.LIVEX_TEST_TURN ||
  join(runtime, 'go-kit', process.platform === 'win32' ? 'turn-lab.exe' : 'turn-lab');
const child = spawn(exe, [], {
  stdio: ['pipe', 'pipe', 'inherit'],
  windowsHide: true,
  env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH },
});
const lines = createInterface({ input: child.stdout });
const close = once(child, 'close').catch(() => {});
const next = async () => {
  const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(12000) });
  return line.split(' ');
};
async function stats() {
  const result = next();
  child.stdin.write('stats\n');
  const [tag, allocations, permissions] = await result;
  assert.equal(tag, 'stats');
  return { allocations: Number(allocations), permissions: Number(permissions) };
}
try {
  await once(child, 'spawn');
  const ready = next();
  child.stdin.write(secret + '\n');
  const [tag, port] = await ready;
  assert.equal(tag, 'ready');
  const config = {
    url: 'turn:127.0.0.1:' + port + '?transport=udp',
    secret,
    ip: '127.0.0.1',
    minPort: 40100,
    maxPort: 40599,
  };
  for (const bad of [
    { url: 'https://127.0.0.1' },
    { secret: 'short' },
    { ip: '::1' },
    { ttl: 86400 },
    { minPort: 0 },
    { maxPort: 65536 },
    { url: 'turns:localhost:1234?transport=udp' },
  ])
    assert.throws(() => turnConfig({ ...config, ...bad }));
  assert.throws(() => readTurn('relative.json'));
  const relay = turnConfig(config);
  await browserLab(
    async ({ f, page }) => {
      const a = f.client();
      await a.request('trial', {});
      const endpoints = endpointMap(await a.request('studio'));
      const web = guest(f.origin, endpoints.web);
      const denied = await fetch(web.base + '/api/media/ice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert([401, 403].includes(denied.status));
      const status = await web.request('media/status');
      assert.equal(status.relay, true);
      assert(!JSON.stringify(status).includes('credential'));
      await web.start();
      const one = await web.request('media/ice', {}),
        two = await web.request('media/ice', { url: 'turn:unused.invalid' });
      assert.equal(one.iceTransportPolicy, 'relay');
      assert(one.iceServers[0].username !== two.iceServers[0].username);
      assert(one.iceServers[0].credential !== two.iceServers[0].credential);
      assert.equal(two.iceServers[0].urls, config.url);
      assert(!JSON.stringify(one).includes(secret));
      const ttl = Number(one.iceServers[0].username.split(':')[0]) - Math.floor(Date.now() / 1000);
      assert(ttl > 1170 && ttl <= 1200);
      const voice = process.env.LIVEX_TEST_VOICE || join(f.root, 'voice');
      if (!process.env.LIVEX_TEST_VOICE) await runPython([resolve('scripts/make-speech.py'), voice], runtime);
      const p = await page('TURN', 1360, 920);
      p.setDefaultTimeout(26000);
      await p.addInitScript(monitor);
      await p.route('**/fixture/manual.wav', (r) =>
        r.fulfill({ path: join(voice, 'manual.wav'), contentType: 'audio/wav' })
      );
      await p.goto(web.base);
      const offer = p.waitForResponse((r) => r.url().endsWith('/api/media/offer'));
      await click(p, '视频');
      const res = await offer;
      const sdp = res.request().postDataJSON().sdp;
      const count = (s) =>
        s.split(/\r?\n/).filter((l) => l.startsWith('a=candidate:') && l.includes(' typ relay')).length;
      console.log('offer relay candidates', count(sdp), 'response', res.status());
      assert(count(sdp) > 0 && !/ typ (host|srflx)\b/.test(sdp));
      assert(res.ok());
      const answer = await res.json();
      assert(count(answer.sdp) > 0 && !/ typ (host|srflx)\b/.test(answer.sdp));
      assert(!answer.sdp.includes(secret));
      await p.waitForFunction(() => window.probe.frames.length > 12 && window.probe.volumes.length > 4);
      await click(p, '打开麦克风');
      await btn(p, '关闭麦克风').waitFor();
      const at = await p.evaluate(async () => (await window.probe.say('manual')).start);
      await has(p, /蓝鲸七号/);
      await p.waitForFunction((start) => {
        const r = window.probe,
          request = r.sent.find((e) => e.at > start && e.type === 'speak' && e.text.includes('蓝鲸七号'));
        const playing = request && r.events.find((e) => e.type === 'playing' && e.turn === request.turn);
        return playing && r.volumes.some((t) => t > playing.at);
      }, at);
      const pair = await p.evaluate(async () => {
        const r = window.probe,
          stats = await r.pc.getStats(),
          t = [...stats.values()].find((v) => v.type === 'transport' && v.selectedCandidatePairId);
        const pair = stats.get(t.selectedCandidatePairId);
        return {
          local: stats.get(pair.localCandidateId).candidateType,
          remote: stats.get(pair.remoteCandidateId).candidateType,
          bytesSent: pair.bytesSent,
          bytesReceived: pair.bytesReceived,
          frames: r.frames.length,
          permissions: r.pc.getConfiguration().iceTransportPolicy,
        };
      });
      const lab = await stats();
      console.log('Selected ICE pair', pair, lab);
      assert.equal(pair.local, 'relay');
      assert.equal(pair.remote, 'relay');
      assert.equal(pair.permissions, 'relay');
      assert(
        pair.frames >= 12 &&
          pair.bytesSent > 1000 &&
          pair.bytesReceived > 1000 &&
          lab.allocations >= 2 &&
          lab.permissions >= 2
      );
      await a.request('channels/web/offline', { generation: endpoints.web.generation });
      await has(p, /已失效|下线/);
      await p.waitForFunction(() => window.probe.pc.connectionState === 'closed');
      const invalid = await fetch(web.base + '/api/media/ice', {
        method: 'POST',
        headers: web.headers({}),
        body: '{}',
      });
      assert([403, 404, 409, 410].includes(invalid.status));
      if (process.env.LIVEX_EVIDENCE)
        await writeFile(
          join(process.env.LIVEX_EVIDENCE, 'turn.json'),
          JSON.stringify({ pair, lab, ttl, at: new Date().toISOString() }, null, 2)
        );
    },
    { prepare: () => ({ relay }) }
  );
  console.log(
    'Pion TURN: scoped access, two relayed peers, real WebRTC video, PDF voice query, revocation passed.'
  );
} finally {
  lines.close();
  child.stdin.end();
  await close;
}
