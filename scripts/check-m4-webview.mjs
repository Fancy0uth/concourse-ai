import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { copyFile, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { buildApp, launch } from './windows-app.mjs';
import { lab, endpointMap } from './m4-lab-kit.mjs';

buildApp();
const f = await lab();
const live = !!process.env.LIVEX_MEDIA_KEY;
try {
  const a = f.client(),
    b = f.client();
  await a.request('trial', {});
  await b.request('trial', {});
  const { app } = endpointMap(await a.request('studio'));
  const op = await f.member(a, 'agent');
  const expected = [...(live ? ['DECODED'] : []), 'WAITING', 'REPLIED', 'REVOKED'];
  const seen = [];
  const save = async (temp, name, out) => {
    const file = join(temp, name + '.png');
    assert((await stat(file)).size > 8000, 'Capture missing visible contents');
    const dir = process.env.LIVEX_EVIDENCE;
    if (dir) {
      await mkdir(dir, { recursive: true });
      await copyFile(file, join(dir, out + '.png'));
    }
  };
  await launch(f.origin + '/p/' + app.token, {
    probe: true,
    live,
    async verify(proc, temp) {
      for await (const line of createInterface({ input: proc.stdout, crlfDelay: Infinity })) {
        if (line.startsWith('WebView2 ')) {
          console.log(line);
          continue;
        }
        assert.equal(line, expected[seen.length]);
        seen.push(line);
        if (line === 'DECODED') {
          await save(temp, 'video', 'webview-video');
          console.log('WebView2 decoded >= 10 live video frames from the published app channel');
        }
        if (line === 'WAITING') {
          const { rows } = await op.request('threads');
          assert.equal(rows.length, 1);
          const [row] = rows;
          assert.equal(row.channel, 'app');
          assert.equal(row.status, 'waiting');
          const base = 'threads/' + row.id;
          const record = await op.request(base);
          assert(record.messages.some((m) => m.reference?.page === 2 && m.body.includes('蓝鲸七号')));
          await b.request(base, null, 404);
          await op.request(base + '/claim', {});
          await op.request(base + '/reply', { nonce: randomUUID(), text: '请随身携带接力卡，到服务台领取雨伞。' });
        }
        if (line === 'REPLIED') {
          await save(temp, 'conversation', 'webview');
          await a.request('channels/app/offline', { generation: app.generation });
        }
      }
    },
  });
  assert.deepEqual(seen, expected);
  console.log(
    'Native Windows WinForms + WebView2: scoped app link, PDF p2, reload in same thread, SSE human reply and offlining passed'
  );
} finally {
  await f.close();
}
