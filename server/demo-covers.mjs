import { randomUUID } from 'node:crypto';
import { createCanvas, ImageData } from '@napi-rs/canvas';
import { createDefaultState } from './seed.mjs';

const width = 432,
  height = 540,
  bytes = width * height * 4;
const engines = ['lam', 'lite_avatar', 'musetalk'];
const purpose = 'pilot-display-still';
const jpg = 'data:image/jpeg;base64,';
const fallback = createDefaultState().avatars[0];
const error = (res, status, message) => res.status(status).json({ error: message });

// Only accept one uncompressed, opaque frame. Never read a file, a URL, or
// source metadata supplied by the caller. Discard all original alpha values.
function encode(frame) {
  if (typeof frame !== 'string' || frame.length !== 4 * Math.ceil(bytes / 3)) return;
  const data = Buffer.from(frame, 'base64');
  if (data.length !== bytes || data.toString('base64') !== frame) return;
  const rgba = new Uint8ClampedArray(data);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  const canvas = createCanvas(width, height);
  canvas.getContext('2d').putImageData(new ImageData(rgba, width, height), 0, 0);
  return jpg + canvas.toBuffer('image/jpeg', 90).toString('base64');
}

function localOrigin(value) {
  if (
    typeof value !== 'string' ||
    !/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?\/?$/i.test(value.trim())
  )
    return;
  try {
    const url = new URL(value.trim());
    if (url.port === '0') return;
    if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
    return url.origin;
  } catch {
    return;
  }
}

export function demoCovers({ state, persist, sanitize, notify }) {
  const listeners = new Set();
  if (Object.hasOwn(state, 'coverHistory') && !Array.isArray(state.coverHistory))
    throw Error('Invalid cover history');
  state.coverHistory ??= [];
  const grant = (id) =>
    state.coverHistory.find((r) => r.id === id && r.scope === purpose && r.grantedAt && !r.revokedAt);
  const allowed = (a) => a.isPreset === true || (grant(a.id) && a.image?.startsWith(jpg));
  // Old uploads have no record of permission. Keep them locally until the
  // owner deletes them, but never send the source bytes back to a browser.
  const listing = () =>
    state.avatars.map((a) => {
      if (a.isPreset === true) return a;
      if (allowed(a)) {
        const { grantedAt, medium } = grant(a.id);
        return { ...a, grantedAt, medium };
      }
      return {
        id: a.id,
        name: '历史上传 · 待授权',
        roleTag: '请重新选择素材并确认展示授权',
        provider: '未启用',
        image: '/lx-studio-mark.svg',
        engine: 'lam',
        isPreset: false,
      };
    });
  if (!state.avatars.some((a) => a.isPreset === true)) {
    const id = state.avatars.some((a) => a.id === fallback.id) ? 'av-' + randomUUID() : fallback.id;
    state.avatars.push({ ...fallback, id });
  }
  const preset = () => state.avatars.find((a) => a.isPreset === true);
  function activate(avatar) {
    return { ...state.avatarRuntime, activeAvatarId: avatar.id, activeEngine: avatar.engine };
  }
  if (!state.avatars.some((a) => a.id === state.avatarRuntime.activeAvatarId && allowed(a))) {
    state.avatarRuntime = activate(preset());
  }
  state.avatarRuntime.connected = false;
  state.avatarRuntime.openAvatarChatUrl =
    localOrigin(state.avatarRuntime.openAvatarChatUrl) || 'http://127.0.0.1:8282';

  function commit(res, changes) {
    try {
      persist({ ...state, ...changes });
    } catch {
      return error(res, 503, '未能写入本机数据，待机形象没有更改。');
    }
    Object.assign(state, changes);
    for (const listener of listeners) listener.write('data: refresh\n\n');
    notify();
    return res.json({ avatars: listing(), avatarRuntime: state.avatarRuntime });
  }
  function subscribe(_req, res) {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.write('data: refresh\n\n');
    listeners.add(res);
    const keepalive = setInterval(() => res.write('event: heartbeat\ndata: ok\n\n'), 10000);
    res.on('close', () => {
      clearInterval(keepalive);
      listeners.delete(res);
    });
  }
  function select(req, res) {
    const a = state.avatars.find((a) => a.id === req.body?.avatarId);
    if (!a) return error(res, 404, '形象不存在或已撤销。');
    if (!allowed(a)) return error(res, 409, '请重新选择素材并确认展示授权。');
    return commit(res, { avatarRuntime: activate(a) });
  }
  function create(req, res) {
    const { name, roleTag = '', engine = 'lam', medium, consent, frame } = req.body || {};
    if (consent !== true) return error(res, 403, '请先确认静态画面的展示授权。');
    if (
      !['image', 'video'].includes(medium) ||
      !engines.includes(engine) ||
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 40 ||
      typeof roleTag !== 'string' ||
      roleTag.length > 48 ||
      Object.keys(req.body).some(
        (k) => !['name', 'roleTag', 'engine', 'medium', 'consent', 'frame'].includes(k)
      )
    ) {
      return error(res, 400, '请检查名称、岗位和素材类型。');
    }
    const image = encode(frame);
    if (!image) return error(res, 422, '请重新选择一帧 432 × 540 的画面。');
    const avatar = {
      id: 'av-custom-' + randomUUID(),
      name: sanitize(name.trim()).sanitized,
      roleTag: sanitize(roleTag.trim()).sanitized || '本机向导',
      provider: '本地授权 · 静态待机图',
      engine,
      recommendedFps: '静态图片',
      voice: '沿用服务默认声音',
      image,
      isPreset: false,
    };
    const record = { id: avatar.id, medium, scope: purpose, grantedAt: new Date().toISOString() };
    return commit(res, {
      avatars: [avatar, ...state.avatars],
      avatarRuntime: activate(avatar),
      coverHistory: [record, ...state.coverHistory],
    });
  }
  function revoke(req, res) {
    if (req.body?.confirmed !== true) return error(res, 400, '请确认删除这幅待机图。');
    const id = req.params.id;
    const avatar = state.avatars.find((a) => a.id === id);
    if (!avatar || avatar.isPreset === true) return error(res, 404, '没有可撤销的待机图。');
    const revokedAt = new Date().toISOString();
    const coverHistory = state.coverHistory.map((r) =>
      r.id === id && !r.revokedAt ? { ...r, revokedAt } : r
    );
    if (!coverHistory.some((r) => r.id === id)) coverHistory.unshift({ id, scope: 'legacy', revokedAt });
    return commit(res, {
      avatars: state.avatars.filter((a) => a.id !== id),
      coverHistory,
      ...(state.avatarRuntime.activeAvatarId === id ? { avatarRuntime: activate(preset()) } : {}),
    });
  }
  async function probe(req, res) {
    const url = localOrigin(req.body?.openAvatarChatUrl);
    if (!url)
      return error(res, 400, '请输入本机 HTTP 或 HTTPS 根地址，仅支持 127.0.0.1、localhost 和 [::1]。');
    let status;
    try {
      const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(1800) });
      status = response.status;
      await response.body?.cancel();
    } catch {
      /* No model or playback state can be inferred from an unavailable origin. */
    }
    const reachable = status >= 200 && status < 300;
    const detail =
      (reachable ? 'HTTP 可达' : '未通过 HTTP 检查') +
      (status ? '（' + status + '）' : '，连接失败或超时') +
      '。未验证模型或 WebRTC，当前视频设置保持不变。';
    Object.assign(state.avatarRuntime, { openAvatarChatUrl: url, connected: reachable });
    return res.json({ reachable, detail, avatarRuntime: state.avatarRuntime });
  }
  return { listing, select, create, revoke, subscribe, probe };
}
