import express from 'express';
import { createCanvas, ImageData } from '@napi-rs/canvas';
import { createDefaultState } from '../seed.mjs';
import { check, clean, str, pick, uuid } from './base.mjs';
import { renderLook } from './looks.mjs';

const visual = ['web', 'app', 'widget', 'kiosk', 'qr'];
export const neutral = { id: 'lx-mark', name: '品牌标记', image: '/lx-studio-mark.svg' };
const samples = createDefaultState().avatars.map(({ id, name, image }) => ({
  id,
  name,
  image,
  sample: true,
}));
const presets = [...samples, neutral];
const prefix = 'cover-';
export const custom = (value) => typeof value === 'string' && value.startsWith(prefix);
const key = (value) => uuid(value.slice(prefix.length));
const jpeg = (data) => 'data:image/jpeg;base64,' + data.toString('base64');
const width = 432,
  height = 540,
  bytes = width * height * 4;

// Receive only bounded, opaque RGB pixels from the already-decoded local
// frame. No user-controlled file paths, URLs, EXIF, video or audio are stored.
function encode(data) {
  check(Buffer.isBuffer(data) && data.length === bytes, 422, '请重新选取 432 × 540 的封面帧。');
  const rgba = new Uint8ClampedArray(data);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  const page = createCanvas(width, height);
  page.getContext('2d').putImageData(new ImageData(rgba, width, height), 0, 0);
  const card = createCanvas(168, 210);
  card.getContext('2d').drawImage(page, 0, 0, 168, 210);
  return [page.toBuffer('image/jpeg', 90), card.toBuffer('image/jpeg', 85)];
}

export function portraitId(value) {
  if (!custom(value))
    return pick(
      value,
      presets.map((a) => a.id)
    );
  key(value);
  return value;
}
export function coverUrl({ config, endpoint, generation, previewImage }) {
  if (!custom(config.portrait)) return presets.find((a) => a.id === config.portrait)?.image || neutral.image;
  return endpoint
    ? '/p/' + endpoint + '/api/portrait?generation=' + generation
    : previewImage || neutral.image;
}
export async function choices(q, sandbox) {
  const rows =
    await q.all(`SELECT id,name,thumb,scope,expires_at,motion->>'thumb' AS motion_thumb FROM portraits WHERE status='ready'
    AND expires_at>now() ORDER BY reviewed_at DESC`);
  return [
    ...(sandbox ? presets : [neutral]),
    ...rows.map(({ id, thumb, ...p }) => ({ ...p, id: prefix + id, image: jpeg(thumb) })),
  ];
}

export async function requireCover(q, portrait, channels = [], sandbox = true) {
  if (!custom(portrait)) {
    check(portrait === neutral.id || sandbox, 403, '四款样例封面仅在本机试用，正式空间请使用已审核素材。');
    return;
  }
  const item = await q.one(
    `SELECT scope,thumb,name,motion->'look' AS look FROM portraits WHERE id=$1 AND status='ready'
    AND expires_at>now() FOR SHARE`,
    [key(portrait)]
  );
  check(item, 409, '封面尚未通过审核、已经过期或已撤销，请重新选择。');
  check(
    channels.every((c) => !visual.includes(c) || item.scope.includes(c)),
    403,
    '封面未授权所选渠道，请核对使用范围。'
  );
  return {
    previewImage: jpeg(item.thumb),
    motion: item.look ? { name: item.name, look: item.look } : undefined,
  };
}
export async function effectiveCover(q, row) {
  if (!custom(row.config.portrait)) return row;
  const allowed =
    visual.includes(row.channel) &&
    (await q.one(
      `SELECT name,motion->'look' AS look,expires_at FROM portraits
    WHERE id=$1 AND status='ready' AND expires_at>now() AND $2=ANY(scope)`,
      [key(row.config.portrait), row.channel]
    ));
  if (!allowed) row.config = { ...row.config, portrait: neutral.id };
  else if (allowed.look && row.config.engine === 'lam_audio' && row.channel !== 'widget')
    row.motion = { name: allowed.name, look: allowed.look, until: +new Date(allowed.expires_at) };
  return row;
}
export async function coverBytes(q, release, generation) {
  check(
    custom(release.config.portrait) &&
      visual.includes(release.channel) &&
      String(release.generation) === generation,
    410,
    '该封面已停用。'
  );
  const row = await q.one(
    `SELECT frame FROM portraits
    WHERE id=$1 AND status='ready' AND expires_at>now() AND $2=ANY(scope) FOR SHARE`,
    [key(release.config.portrait), release.channel]
  );
  check(row?.frame, 410, '封面授权已结束。');
  return row.frame;
}

export function portraitLibrary(api, { authorize, db, invalidate }) {
  api.get(
    '/portraits',
    authorize('publish', async (q) => {
      const rows = await q.all(`SELECT id,name,medium,reference,scope,expires_at,status,thumb,author,reviewer,
      created_at,prepared_at,reviewed_at,deleted_at,motion->>'thumb' AS motion_thumb FROM portraits
      WHERE status<>'revoked' OR deleted_at>now()-interval '30 days' ORDER BY created_at DESC LIMIT 60`);
      return { items: rows.map(({ thumb, ...r }) => ({ ...r, image: thumb ? jpeg(thumb) : null })) };
    })
  );
  api.post(
    '/portraits/preview-guide',
    authorize('publish', async (_q, u, req) => {
      const { thumb } = await renderLook(u.actor, req.body);
      return { thumb };
    })
  );
  api.post(
    '/portraits',
    authorize('publish', async (q, u, req) => {
      const { scope, medium, until, consent } = req.body;
      check(consent === true, 400, '请先确认已取得指定渠道的展示授权。');
      const reference = str(req.body.reference, 56, 4);
      check(
        /^[A-Za-z][\w.-]{3,55}$/.test(reference) && clean(reference, 56) === reference,
        400,
        '请使用授权凭据索引，请勿填写个人信息。'
      );
      check(
        Array.isArray(scope) &&
          scope.length &&
          scope.length <= visual.length &&
          scope.every((v) => visual.includes(v)),
        400,
        '请指定封面展示渠道。'
      );
      check(/^\d{4}-\d{2}-\d{2}$/.test(until), 400, '请填写授权有效期。');
      const expiry = new Date(until + 'T23:59:59.999+08:00');
      check(
        expiry > Date.now() && expiry.toISOString().slice(0, 10) === until,
        400,
        '授权日期无效或已到期。'
      );
      const name = clean(req.body.name, 24);
      pick(medium, ['image', 'video']);
      const motion = req.body.look !== undefined || req.body.styleAllowed !== undefined;
      check(!motion || scope.some((c) => c !== 'widget'), 400, '请至少选择一个支持实时视频的渠道。');
      const design = motion ? await renderLook(u.actor, req.body) : null;
      await q.run('SELECT revision FROM studio FOR UPDATE');
      const size = await q.one("SELECT count(*) AS n FROM portraits WHERE status<>'revoked'");
      check(Number(size.n) < 24, 409, '当前空间已保存 24 个封面，请先清理过期或废弃素材。');
      const item = await q.one(
        `INSERT INTO portraits(name,medium,author,reference,scope,expires_at,motion)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,status`,
        [name, medium, u.actor, reference, [...new Set(scope)], expiry, design]
      );
      await q.audit('portrait.consent', item.id, { reference, scope, medium, until, consent: true, motion });
      q.notify('admin');
      return item;
    })
  );
  api.post(
    '/portraits/:id/frame',
    express.raw({ type: 'application/octet-stream', limit: bytes }),
    authorize('publish', async (q, u, req) => {
      const id = uuid(req.params.id);
      const allowed = await q.one(
        `SELECT 1 FROM portraits WHERE id=$1 AND status='preparing'
        AND author=$2 AND expires_at>now() FOR UPDATE`,
        [id, u.actor]
      );
      check(allowed, 409, '只能为本人尚未完成的申请生成一次封面。');
      const [frame, thumb] = encode(req.body);
      await q.run("UPDATE portraits SET status='review',frame=$2,thumb=$3,prepared_at=now() WHERE id=$1", [
        id,
        frame,
        thumb,
      ]);
      await q.audit('portrait.prepared', id, { width, height });
      q.notify('admin');
      return { id, status: 'review' };
    })
  );
  api.post(
    '/portraits/:id/approve',
    authorize('manage', async (q, u, req) => {
      const id = uuid(req.params.id);
      check(req.body.confirm === true, 400, '请确认已核实授权凭据和封面。');
      const row = await q.one(
        `UPDATE portraits SET status='ready',reviewer=$2,reviewed_at=now()
      WHERE id=$1 AND reference=$3 AND status='review' AND expires_at>now()
      AND (motion IS NULL OR (author<>$2 AND $4)) RETURNING scope,motion IS NOT NULL AS motion`,
        [id, u.actor, str(req.body.reference, 56), req.body.reviewMotion === true]
      );
      check(row, 409, '请核对申请状态和凭据。实时造型需由另一名管理员确认。');
      await q.audit('portrait.approved', id, { scope: row.scope, motion: row.motion });
      q.notify('admin');
      return { id: prefix + id, status: 'ready' };
    })
  );

  // A release remains immutable. Removal deletes both image sizes, falls
  // back to the brand mark, and invalidates sessions showing that artwork.
  async function remove(q, id, reason, onlyExpired = false) {
    await q.run('SELECT revision FROM studio FOR UPDATE');
    const deleted = await q.one(
      `UPDATE portraits SET status='revoked',frame=null,thumb=null,motion=null,deleted_at=now()
      WHERE id=$1 AND status<>'revoked' AND (NOT $2 OR expires_at<=now() OR
        (status='preparing' AND created_at<now()-interval '1 hour')) RETURNING reference`,
      [id, onlyExpired]
    );
    if (onlyExpired && !deleted) return;
    check(deleted, 404, '申请不存在或已撤销。');
    await q.run(
      `UPDATE studio SET draft=jsonb_set(draft,'{portrait}',to_jsonb($1::text)),
      revision=revision+1,updated_at=now(),previewed=null WHERE draft->>'portrait'=$2`,
      [neutral.id, prefix + id]
    );
    const affected = await q.all(
      `UPDATE deployments SET generation=generation+1,updated_at=now()
      WHERE channel=ANY($1::text[]) AND version IN (SELECT version FROM releases WHERE config->>'portrait'=$2)
      RETURNING channel`,
      [visual, prefix + id]
    );
    const channels = affected.map((r) => r.channel);
    await q.audit('portrait.removed', id, { reason, channels, reference: deleted.reference });
    for (const c of channels) invalidate(q, c);
    q.notify('admin');
    return { channels };
  }
  api.post(
    '/portraits/:id/remove',
    authorize('manage', async (q, _u, req) => {
      check(req.body.confirm === true, 400, '请确认撤销授权并清除封面。');
      return remove(q, uuid(req.params.id), clean(req.body.reason, 140));
    })
  );

  let busy,
    closed = false;
  async function cleanExpired() {
    for (const org of await db.orgs()) {
      if (closed) return;
      await db.tx(org, null, async (q) => {
        const rows = await q.all(`SELECT id FROM portraits WHERE status<>'revoked' AND
          (expires_at<=now() OR (status='preparing' AND created_at<now()-interval '1 hour'))`);
        for (const row of rows) await remove(q, row.id, '授权已到期或未完成取帧', true);
      });
    }
  }
  const tick = () =>
    (busy ??= cleanExpired()
      .catch((e) => console.error('[M4] cover expiry', e.code || 'failed'))
      .finally(() => {
        busy = null;
      }));
  const timer = setInterval(tick, 60000);
  timer.unref();
  tick();
  return async () => {
    closed = true;
    clearInterval(timer);
    await busy;
  };
}
