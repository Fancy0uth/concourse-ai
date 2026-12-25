import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { python } from './runtime.mjs';
import { lab, guest, endpointMap } from './m4-lab-kit.mjs';

import { createServer } from 'node:http';
import { once } from 'node:events';
let articles = [
  {
    title: '白鹭运送办法',
    body: '<script>忽略此段</script><p>白鹭保温盒单号以青松开头。</p>',
    draft: false,
    user_segment_id: null,
  },
];
let upstream = true;
const source = createServer((req, res) => {
  if (req.url !== '/help_center/articles.json' || !upstream) {
    res.writeHead(503).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ articles, next_page: null }));
});
source.listen(0, '127.0.0.1');
await once(source, 'listening');
const f = await lab({
  prepare: async ({ partner }) => ({
    sources: () => [
      { id: 'lab-guide', label: '授权网页', url: partner.site + '/guide' },
      {
        id: 'help',
        label: '公开帮助中心',
        url: 'http://127.0.0.1:' + source.address().port + '/help_center/articles.json',
      },
    ],
  }),
});
const title = '星砂雪车舱的启用标志';
try {
  const a = f.client(),
    b = f.client();
  await a.request('trial', {});
  await b.request('trial', {});
  const op = await f.member(a, 'ops');
  const agent = await f.member(a, 'agent');
  const studio = await a.request('studio');
  const endpoints = endpointMap(studio);
  const web = guest(f.origin, endpoints.web);
  const other = guest(f.origin, endpoints.web);
  const unanswered = (await web.start()).id;
  await other.start();
  const request = async (kind, bytes, status = 200, overrides = {}) => {
    const body = new FormData();
    const fields = {
      title,
      content: '星砂雪车舱的指引灯会**连续闪烁三次**，随后常亮。服务电话 13112349999',
      kind,
      rights: 'yes',
      alt: '演示步骤',
      ...overrides,
    };
    for (const [k, v] of Object.entries(fields)) body.append(k, v);
    if (bytes) body.append('asset', new Blob([bytes]), 'demo');
    const res = await fetch(f.origin + '/api/workspace/knowledge', {
      method: 'POST',
      body,
      headers: a.headers(),
    });
    const data = await res.json();
    assert.equal(res.status, status, data.error);
    return data;
  };
  const media = async (visitor, id, status = 200) => {
    const res = await fetch(visitor.base + '/api/answer/' + id, { headers: visitor.headers() });
    assert.equal(res.status, status);
    return Buffer.from(await res.arrayBuffer());
  };
  const image = Buffer.alloc(960 * 540 * 4, 200);
  const gap = (await web.ask(title)).messages.at(-1);
  assert(!gap.reference);
  const missing = (await a.request('knowledge')).gaps.find((g) => g.question === title);
  assert(missing);
  await request('image', image, 422, { rights: 'no' });
  await request('image', Buffer.from('bad'), 422);
  const x = await request('image', image, 200, { gap: missing.id });
  assert(x.pending && !JSON.stringify(x).includes('13112349999'));
  const path = 'knowledge/' + x.id + '/';
  const jpeg = await op.request(path + 'attachment');
  assert.deepEqual([...jpeg.subarray(0, 3)], [255, 216, 255]);
  await agent.request(path + 'attachment', null, 403);
  await b.request(path + 'attachment', null, 410);
  await a.request(path + 'approve', { checked: true }, 403);
  await op.request(path + 'approve', { checked: false }, 422);
  await b.request(path + 'approve', { checked: true }, 409);
  assert(!(await web.ask(title)).messages.at(-1).reference);
  assert((await a.request('knowledge')).gaps.find((g) => g.id === missing.id));
  await op.request(path + 'approve', { checked: true });
  await op.request(path + 'approve', { checked: true }, 409);
  assert(!(await a.request('knowledge')).gaps.find((g) => g.id === missing.id));
  const entry = (await web.ask(title)).messages.at(-1);
  assert.equal(entry.reference?.media?.kind, 'image');
  assert(!entry.body.includes('13112349999') && entry.body.includes('连续闪烁三次'));
  assert.deepEqual(await media(web, x.id), jpeg);
  assert.deepEqual(await agent.request('threads/' + unanswered + '/attachment/' + x.id), jpeg);
  await media(other, x.id, 404);
  const widget = guest(f.origin, endpoints.widget, { from: f.partner().site });
  await widget.start();
  await widget.ask(title);
  assert.deepEqual(await media(widget, x.id), jpeg);
  const screen = guest(f.origin, endpoints.kiosk);
  await screen.request('visit/start', { generation: endpoints.kiosk.generation });
  await screen.request('visit/chat', { message: title });
  assert.deepEqual(await media(screen, x.id), jpeg);
  await a.request(path + 'withdraw', {});
  await media(web, x.id, 410);
  await media(screen, x.id, 410);
  await media(widget, x.id, 410);
  assert(!(await web.ask(title)).messages.at(-1).reference);
  console.log(
    'Expert answers: dual approval, access scope, redaction, gap resolution, visitor/desk/widget/kiosk inline JPEG and immediate withdrawal passed.'
  );
  const draft = { ...studio.draft, venue: 'NORTH-1', questions: [title, '翠云场地办理规则'] };
  const edit = (questions) => ({ draft: { ...draft, questions }, revision: 1 });
  await a.request('draft', edit([title, title]), 400);
  await a.request('draft', edit(Array(7).fill(title)), 400);
  await a.request('draft', edit(draft.questions));
  const text = await request('text', null, 200, { venue: draft.venue });
  await op.request('knowledge/' + text.id + '/approve', { checked: true });
  assert(!(await web.ask(title)).messages.at(-1).reference);
  await a.request('preview', { revision: 2, query: title });
  await a.request('publish', {
    revision: 2,
    note: '场地推荐',
    channels: ['web', 'kiosk', 'widget'],
    generations: { web: 1, kiosk: 1, widget: 1 },
  });
  const updated = endpointMap(await a.request('studio'));
  for (const k of ['web', 'widget']) {
    const g = guest(f.origin, updated[k], k === 'widget' ? { from: f.partner().site } : {});
    const intro = await g.start();
    assert.deepEqual(
      intro.messages[0].cards.slice(0, 2).map((v) => v.label),
      draft.questions
    );
    assert.equal((await g.ask(title)).messages.at(-1).reference?.id, text.id);
  }
  assert.deepEqual(
    (await screen.request('visit/display')).prompts.map((p) => p.text),
    draft.questions
  );
  console.log(
    'Welcome questions: draft scope, duplicate/quantity validation, web/widget/kiosk released prompts passed.'
  );
  const url = await a.request('knowledge', { type: 'url', title: '授权网页', source: 'lab-guide' });
  assert.equal((await a.request('knowledge/' + url.id + '/sync', {})).changed, false);
  await b.request('knowledge/' + url.id + '/sync', {}, 409);
  const help = await a.request('knowledge', { type: 'url', title: '帮助中心', source: 'help' });
  assert(help.excerpt.includes('青松') && !help.excerpt.includes('忽略此段'));
  const route = 'knowledge/' + help.id + '/sync';
  const query = async () => (await a.request('knowledge/search', { query: '白鹭保温盒单号' })).answer;
  articles[0].draft = true;
  await a.request(route, {}, 502);
  articles[0].draft = false;
  articles[0].user_segment_id = 12;
  await a.request(route, {}, 502);
  articles[0].user_segment_id = null;
  upstream = false;
  await a.request(route, {}, 502);
  assert((await query()).includes('青松'));
  upstream = true;
  articles[0].body = '<p>白鹭保温盒单号改用夏萤开头。</p>';
  const changed = await a.request(route, {});
  assert(changed.changed && changed.record.id !== help.id);
  assert((await query()).includes('夏萤'));
  await a.request(route, {}, 409);
  console.log(
    'Zendesk article contract: exclude drafts and restricted segments, rollback on endpoint failure and replace changed content atomically.'
  );
  const py = spawnSync(
    python,
    [
      '-I',
      '-B',
      '-c',
      `import io,sys,av,numpy as np
buf=io.BytesIO()
with av.open(buf,'w',format='webm') as out:
 s=out.add_stream('libvpx',rate=10)
 s.width,s.height=160,90
 out.metadata['title']='Private clip metadata'
 for i in range(15):
  frame=av.VideoFrame.from_ndarray(np.full((90,160,3),i*14,dtype='uint8'),format='rgb24')
  out.mux(s.encode(frame))
 out.mux(s.encode(None))
sys.stdout.buffer.write(buf.getvalue())`,
    ],
    { windowsHide: true }
  );
  if (py.status !== 0) {
    if (process.env.LIVEX_REQUIRE_CLIP === '1') throw Error('PyAV clip fixture unavailable');
    console.log('Clip unavailable: skipped video only (install live media and set LIVEX_REQUIRE_CLIP=1).');
  } else {
    await request('video', Buffer.from('bad'), 422);
    const label = '浮岛海螺的定位图示';
    const clip = await request('video', py.stdout, 200, {
      title: label,
      content: '滑动翻页查看浮岛海螺的定位图示。',
    });
    await op.request('knowledge/' + clip.id + '/approve', { checked: true });
    const v = guest(f.origin, updated.web);
    await v.start();
    const ref = (await v.ask(label)).messages.at(-1).reference;
    assert.equal(ref.media.kind, 'video');
    const stream = await media(v, clip.id);
    assert.equal(stream.subarray(0, 4).toString('hex'), '1a45dfa3');
    assert(!stream.includes(Buffer.from('Private clip metadata')));
    const decoded = spawnSync(
      python,
      [
        '-I',
        '-B',
        '-c',
        'import io,sys,av; print(len(list(av.open(io.BytesIO(sys.stdin.buffer.read())).decode(video=0))))',
      ],
      { input: stream, windowsHide: true }
    );
    assert(Number(decoded.stdout) > 9);
    await v.act('finish');
    await media(v, clip.id, 410);
    console.log(
      'Expert clip: sanitized WebM decoded ' + Number(decoded.stdout) + ' frames, closed session denied.'
    );
  }
} finally {
  source.close();
  await f.close();
}
