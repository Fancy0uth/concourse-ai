import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createCanvas, ImageData } from '@napi-rs/canvas';
import { project, python } from '../../scripts/runtime.mjs';
import { check, clean, pick, Problem, digest } from './base.mjs';

const limit = 12 * 1024 * 1024;
function still(bytes) {
  check(bytes.length === 960 * 540 * 4, 422, '请重新选取专家插图。');
  const pixels = new Uint8ClampedArray(bytes);
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  const canvas = createCanvas(960, 540);
  canvas.getContext('2d').putImageData(new ImageData(pixels, 960, 540), 0, 0);
  return canvas.toBuffer('image/jpeg', 90);
}

async function video(bytes) {
  return new Promise((resolve, reject) => {
    const child = spawn(python, ['-I', '-B', join(project, 'media', 'expert_video.py')], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 35000,
      env: { SYSTEMROOT: process.env.SYSTEMROOT, PATH: process.env.PATH, LANG: 'C.UTF-8' },
    });
    const parts = [];
    let size = 0;
    child.on('error', () => reject(new Problem(503, '视频转码环境未就绪，请先安装本机媒体依赖。')));
    child.on('close', (code) => {
      if (code === 0 && size > 0 && size <= limit) resolve(Buffer.concat(parts));
      else
        reject(
          new Problem(422, '视频不可用。请选择 45 秒内的 H.264 MP4 或 VP8/VP9 WebM，分辨率不超过 1080p。')
        );
    });
    child.stdout.on('data', (block) => {
      size += block.length;
      if (size <= limit) parts.push(block);
      else child.kill();
    });
    child.stdin.on('error', () => {});
    child.stdin.end(bytes);
  });
}

export async function parseExpert(req) {
  check(req.is('multipart/form-data') && Buffer.isBuffer(req.body), 415, '请上传专家答案表单。');
  const form = await new Response(req.body, { headers: { 'Content-Type': req.get('content-type') } })
    .formData()
    .catch(() => null);
  check(form && [...form.keys()].length <= 15, 400, '表单不完整。');
  const input = Object.fromEntries(form);
  check(input.rights === 'yes', 422, '请确认媒体授权与隐私检查。');
  const answer = clean(input.content, 1200);
  const question = clean(input.title, 100);
  const kind = pick(input.kind, ['text', 'image', 'video']);
  let bytes = null,
    media;
  if (kind !== 'text') {
    check(
      input.asset instanceof File && input.asset.size > 0 && input.asset.size <= limit,
      422,
      '请上传 12 MB 以内的媒体。'
    );
    const raw = Buffer.from(await input.asset.arrayBuffer());
    bytes = kind === 'image' ? still(raw) : await video(raw);
    media = { kind, alt: clean(input.alt, 140) };
  } else check(!input.asset);
  return { input, question, answer, media, bytes, hash: bytes && digest(bytes) };
}

export function expertRoutes(api, authorize) {
  api.post(
    '/knowledge/:id/approve',
    authorize('knowledge', async (q, _, req) => {
      const item = await q.one('SELECT doc,created_by FROM documents WHERE id=$1 AND pending FOR UPDATE', [
        req.params.id,
      ]);
      check(item, 409, '待审答案已变更。');
      check(item.created_by !== q.actor, 403, '请由另一位知识库编辑复核后发布。');
      check(req.body.checked === true, 422, '请核对内容、媒体授权和适用范围。');
      await q.run('UPDATE documents SET pending=false,reviewed_by=$2,reviewed_at=now() WHERE id=$1', [
        req.params.id,
        q.actor,
      ]);
      if (item.doc.gap)
        await q.run('UPDATE gaps SET resolved=$1 WHERE id=$2 AND resolved IS NULL', [
          req.params.id,
          item.doc.gap,
        ]);
      await q.audit('expert.approve', req.params.id, { kind: item.doc.media?.kind || 'text' });
      q.notify('admin');
      return { ok: true };
    })
  );
  api.get(
    '/knowledge/:id/attachment',
    authorize('knowledge', async (q, _, req) => mediaFile(q, req.params.id, true))
  );
  api.get(
    '/threads/:thread/attachment/:id',
    authorize('inbox', async (q, _, req) => {
      await referenced(q, req.params.thread, req.params.id);
      return mediaFile(q, req.params.id);
    })
  );
}

export async function referenced(q, thread, id) {
  check(
    await q.one(
      `SELECT 1 FROM messages WHERE thread=$1 AND reference->>'id'=$2
    AND sender='assistant' LIMIT 1`,
      [thread, id]
    ),
    404,
    '当前对话没有此引用。'
  );
}

export async function mediaFile(q, id, preview = false) {
  const asset = await q.one(
    `SELECT attachment AS file,doc->'media'->>'kind' AS kind FROM documents
    WHERE id=$1 AND attachment IS NOT NULL AND ($2 OR (NOT pending AND doc->>'audience'='public'))
    FOR SHARE`,
    [id, preview]
  );
  check(asset, 410, '附件已撤回或不可见。');
  return {
    file: asset.file,
    type: asset.kind === 'video' ? 'video/webm' : 'image/jpeg',
    name: asset.kind === 'video' ? 'answer.webm' : 'answer.jpg',
  };
}
