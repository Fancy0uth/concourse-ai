import assert from 'node:assert/strict';
import { loadImage } from '@napi-rs/canvas';
import { lab, guest, endpointMap, eventually } from './m4-lab-kit.mjs';

const f = await lab();
const a = f.client(),
  b = f.client();
const until = new Date(Date.now() + 86400000 * 60).toISOString().slice(0, 10);
const cover = {
  name: '测试封面',
  medium: 'video',
  scope: ['web', 'widget', 'kiosk'],
  reference: 'TEST-COVER-1',
  until,
  consent: true,
};
const frame = Buffer.alloc(432 * 540 * 4, 125);
const revoke = { reason: '撤回封面展示授权', confirm: true };
const approve = { confirm: true, reference: cover.reference };
const query = '行李寄存在哪里？';
const make = (attendant) => attendant.request('portraits', cover);
const path = (id) => 'portraits/' + id + '/';
const checkStorage = (id) =>
  f.db.tx(a.user.org, null, (q) =>
    q.one(
      `SELECT status,deleted_at,frame IS NULL AND thumb IS NULL AS cleared
  FROM portraits WHERE id=$1`,
      [id]
    )
  );
try {
  await a.request('trial', {});
  await b.request('trial', {});
  const ops = await f.member(a, 'ops'),
    operator = await f.member(a, 'agent');
  await operator.request('portraits', null, 403);
  await operator.request('portraits', cover, 403);
  await ops.request('portraits', { ...cover, consent: false }, 400);
  await ops.request('portraits', { ...cover, scope: ['other'] }, 400);
  await ops.request('portraits', { ...cover, until: '2020-01-01' }, 400);
  const look = {
    base: 'lin',
    jacket: '#e85d3e',
    hair: '#67386c',
    trim: '#a53922',
    accent: '#ffcab4',
    uniform: 'crew',
    glasses: 'ink',
  };
  await operator.request('portraits/preview-guide', { look, styleAllowed: true }, 403);
  await ops.request('portraits', { ...cover, look }, 400);
  await ops.request('portraits', { ...cover, look, styleAllowed: true, scope: ['widget'] }, 400);
  await ops.request(
    'portraits/preview-guide',
    { look: { ...look, base: 'missing' }, styleAllowed: true },
    400
  );
  await ops.request('portraits/preview-guide', { look: { ...look, hair: 'red' }, styleAllowed: true }, 400);
  await ops.request('portraits/preview-guide', { look: { ...look, extra: true }, styleAllowed: true }, 400);
  if (!process.env.LIVEX_MEDIA_PORT)
    await ops.request('portraits/preview-guide', { look, styleAllowed: true }, 503);
  const { id } = await make(ops);
  const stage = path(id);
  const draft = (await a.request('studio')).draft;
  const edit = { revision: 1, draft: { ...draft, portrait: 'cover-' + id } };
  await a.request('draft', edit, 409);
  await ops.request(stage + 'frame', Buffer.alloc(300), 422);
  await a.request(stage + 'frame', frame, 409);
  await b.request(stage + 'frame', frame, 409);
  await ops.request(stage + 'frame', frame);
  await ops.request(stage + 'frame', frame, 409);
  const pending = (await a.request('portraits')).items[0];
  assert.equal(pending.status, 'review');
  assert(pending.image.startsWith('data:image/jpeg;base64,'));
  assert.equal((await b.request('portraits')).items.length, 0);
  await ops.request(stage + 'approve', approve, 403);
  await b.request(stage + 'approve', approve, 409);
  await a.request(stage + 'approve', { ...approve, reference: 'CHANGED' }, 409);
  await a.request(stage + 'approve', approve);
  await b.request('draft', edit, 409);
  await ops.request('draft', edit);
  const preview = await ops.request('preview', { revision: 2, query });
  assert.match(preview.config.portrait, /^data:image\/jpeg/);
  const targets = ['web', 'widget', 'kiosk'];
  const release = {
    channels: targets,
    generations: { web: 1, widget: 1, kiosk: 1, app: 1 },
    note: '限定范围封面',
    revision: 2,
  };
  await ops.request('publish', { ...release, channels: [...targets, 'app'] }, 403);
  assert.equal(endpointMap(await a.request('studio')).web.version, 1);
  const entries = endpointMap(await ops.request('publish', release));
  const one = guest(f.origin, entries.web);
  await one.start();
  const config = await one.request('config');
  assert(!JSON.stringify(config).includes('TEST-COVER'));
  const src = f.origin + config.portrait;
  const image = await fetch(src);
  assert.equal(image.status, 200);
  assert.match(image.headers.get('cache-control'), /no-store/);
  assert.equal(image.headers.get('content-type'), 'image/jpeg');
  const picture = await loadImage(Buffer.from(await image.arrayBuffer()));
  assert.equal(picture.width, 432);
  assert.equal(picture.height, 540);
  const kiosk = guest(f.origin, entries.kiosk);
  assert.equal((await kiosk.request('visit/display')).avatar.image, (await kiosk.request('config')).portrait);
  const widget = guest(f.origin, entries.widget, { from: f.partner().site });
  const link = f.origin + (await widget.request('config')).portrait;
  assert.equal((await fetch(link)).status, 403);
  assert.equal((await fetch(link, { headers: { Origin: f.partner().site } })).status, 200);
  const second = guest(f.origin, endpointMap(await b.request('studio')).web);
  await second.request('portrait?generation=2', null, 410);
  console.log(
    'Portrait: consent + owner, raw frame length, RGB re-encode, approval, atomic scope, active web + kiosk + widget, origin and tenant read boundaries passed'
  );

  await a.request('channels/kiosk/rollback', { generation: 2 });
  await ops.request(stage + 'remove', revoke, 403);
  await b.request(stage + 'remove', revoke, 404);
  const removed = await a.request(stage + 'remove', revoke);
  assert.deepEqual(removed.channels.sort(), ['web', 'widget']);
  await one.request('current', null, 410);
  assert.equal((await fetch(src)).status, 410);
  assert.equal((await one.request('config')).portrait, '/lx-studio-mark.svg');
  await a.request('channels/kiosk/rollback', { generation: 3 }, 409);
  const fresh = await a.request('studio');
  assert.equal(fresh.draft.portrait, 'lx-mark');
  assert.equal(fresh.previewed, null);
  const stored = await checkStorage(id);
  assert(stored.cleared && stored.deleted_at && stored.status === 'revoked');
  const audit = (await a.request('audit')).rows.filter((r) => r.action.startsWith('portrait.'));
  assert.equal(audit.length, 4);
  assert(!JSON.stringify(audit).includes('base64'));

  const abandoned = await make(a);
  await f.db.tx(a.user.org, null, (q) =>
    q.run("UPDATE portraits SET created_at=now()-interval '2 hours' WHERE id=$1", [abandoned.id])
  );
  await f.stop();
  await f.start();
  await eventually(async () => (await checkStorage(abandoned.id)).status === 'revoked');
  assert((await checkStorage(id)).cleared);
  console.log(
    'Portrait: revoked in-use cover invalidates sessions, fallback without data loss, rollback denied, media bytes cleared, audit preserved and abandoned work cleaned on restart'
  );
} finally {
  await f.close();
}
