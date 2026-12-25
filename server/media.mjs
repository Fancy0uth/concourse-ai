import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { interpretRequest } from './interpreter.mjs';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { runtime } from '../scripts/runtime.mjs';

const port = Number(process.env.LIVEX_MEDIA_PORT);
const secret = process.env.LIVEX_MEDIA_KEY;
const enabled = !!secret && Number.isInteger(port) && port > 0 && port < 65536;
const face = path.resolve(runtime, 'models/face_landmarker.task');
const sessions = new Map();
const owner = (req) => {
  const key = req.get('Authorization')?.match(/^Bearer ([\w-]{43})$/)?.[1];
  return key ? createHash('sha256').update(key).digest('hex') : 'studio';
};
async function release(id) {
  clearTimeout(sessions.get(id)?.expiry);
  sessions.delete(id);
  await mediaCall('close', { id }, 2400).catch(() => {});
}
export function revokeMedia(key) {
  for (const [id, session] of sessions) {
    if (session.owner === key) void release(id);
  }
}
setInterval(() => {
  for (const [id, session] of sessions) if (session.until <= Date.now()) void release(id);
}, 60000).unref();

export async function mediaCall(endpoint, payload, timeout = 20000) {
  if (!enabled) throw new Error('Media service unavailable');
  const jpeg = endpoint === 'ocr' && Buffer.isBuffer(payload);
  const response = await fetch('http://127.0.0.1:' + port + '/' + endpoint, {
    method: 'POST',
    headers: { 'Content-Type': jpeg ? 'image/jpeg' : 'application/json', Authorization: 'Bearer ' + secret },
    body: jpeg ? payload : JSON.stringify(payload),
    signal: AbortSignal.timeout(timeout),
    redirect: 'error',
  });
  if (!response.ok) throw new Error('Media service HTTP ' + response.status);
  return response.json();
}

export async function embed(texts, query = false) {
  if (!enabled || !texts.length) return null;
  try {
    const result = await mediaCall('embed', { texts, query }, query ? 1800 : 30000);
    if (
      result.vectors?.length === texts.length &&
      result.vectors.every((v) => typeof v === 'string' && v.length === 684)
    )
      return result;
  } catch {
    /* A working lexical index stays available throughout an outage. */
  }
  return null;
}

export function installVisionAssets(app) {
  const files = new Map([
    ['face_landmarker.task', face],
    ['layers.tflite', path.resolve(runtime, 'models/selfie_multiclass_256x256.tflite')],
    ['pose_landmarker_full.task', path.resolve(runtime, 'models/pose_landmarker_full.task')],
    ['pose_landmarker_lite.task', path.resolve(runtime, 'models/pose_landmarker_lite.task')],
    ['product.tflite', path.resolve(runtime, 'models/mobilenet_v3_small.tflite')],
  ]);
  for (const stem of ['vision_wasm_internal', 'vision_wasm_module_internal']) {
    for (const ext of ['.js', '.wasm']) {
      const asset = '@mediapipe/tasks-vision/wasm/' + stem + ext;
      try {
        files.set(stem + ext, fileURLToPath(import.meta.resolve(asset)));
      } catch (error) {
        // Keep text service available when vision assets are missing.
        if (!['ERR_MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(error.code)) throw error;
      }
    }
  }
  app.get('/api/media/assets/:file', (req, res) => {
    const file = files.get(req.params.file);
    if (file && ['layers.tflite','pose_landmarker_full.task'].includes(req.params.file) && !existsSync(file)) return res.set('Cache-Control', 'no-store').status(204).end();
    if (!file || !existsSync(file)) return res.sendStatus(404);
    res.sendFile(file, { maxAge: '1d', dotfiles: 'allow' });
  });
}

// The media worker accepts up to 24 Han names for this offer. Prefer the
// venue map and never query a catalogue for a non-catalogue channel.
export function recognitionNames(req, { publicMap, publicCatalog, sanitize }) {
  if (req.lx && req.lx.channel !== 'kiosk') return { places: [], products: [] };
  const names = new Set();
  const safe = (name) => typeof name === 'string' && /^[\u4e00-\u9fff]{2,9}$/.test(name) &&
    sanitize(name).sanitized === name;
  for (const item of publicMap?.() || []) {
    if (item?.type !== 'origin' && safe(item?.name)) names.add(item.name);
    if (names.size === 24) return { places: [...names], products: [] };
  }
  const tools = req.lx?.config?.tools;
  const places = [...names];
  if (!publicCatalog || (req.lx && !(Array.isArray(tools) && tools.includes('catalog'))))
    return { places, products: [] };
  // Never send SKUs, stock, prices, search
  // history, descriptions, notes or a name assembled from arbitrary text.
  const limit = Math.min(24, names.size + 12);
  for (const item of publicCatalog(req) || []) {
    let name = item?.name;
    // A display name can include its colour. Remove only the exact
    // suffix already present as a separate public variant field.
    if (typeof name !== 'string') continue;
    if (typeof item.color === 'string' && /^[\u4e00-\u9fff]{1,6}$/.test(item.color)) {
      const suffix = ' · ' + item.color;
      if (name.endsWith(suffix)) name = name.slice(0, -suffix.length);
    }
    if (!safe(name) || name.length < 3) continue;
    if (/[零〇一幺二两三四五六七八九十百千万亿不无未勿莫没否别停要对错是行好拒能可]/.test(name) ||
        /取消|同意|确认|购买|预约|退款|转账|密码|支付|订单|短信|授权|退订|折扣|登录|验证码/.test(name) ||
        /登机|导航|手机号|电话|邮箱|地址|下单|删除|禁用|开启|关闭|启用|撤销/.test(name)) continue;
    names.add(name);
    if (names.size === limit) break;
  }
  return { places, products: [...names].slice(places.length) };
}

export function installMedia(app, { sanitize, hasVisit, preferred, interpreter, relay, publicMap, publicCatalog }) {
  installVisionAssets(app);
  app.get('/api/media/status', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const status = {
      video: false,
      speech: false,
      translation: false,
      embeddings: false,
      ocr: false,
      face: existsSync(face),
    };
    try {
      Object.assign(status, await mediaCall('status', {}, 1800));
    } catch {
      /* text-only */
    }
    // Chrome loopback calibration. A receiver hint, independent of sender FPS.
    if (status.video) status.videoBufferMs = 85;
    if (req.lx) {
      const { engine, voice } = req.lx.config;
      const allowed =
        voice !== 'mute' && (!voice || voice === 'auto' || status.voiceIds?.includes(voice) === true);
      status.engines = (status.engines || []).filter((e) => e.id === engine && allowed);
      status.video = status.video && status.engines.length > 0;
      status.speech = status.speech && engine !== 'text' && allowed;
      if (!status.video) {
        delete status.engine;
        delete status.device;
      }
    }
    if (status.engines?.length) {
      const i = status.engines.findIndex((e) => e.id === preferred());
      if (i > 0) status.engines.unshift(...status.engines.splice(i, 1));
      status.device = status.engines[0].device;
      status.engine = status.engines[0].name;
    }
    delete status.voiceIds;
    status.relay = Boolean(req.lx && relay && status.speech);
    status.interpret = req.lx?.channel === 'kiosk' && interpreter?.alive() ? ['ja', 'ko'] : [];
    if (!status.speech) status.languages = [];
    else if (!status.interpret.length) status.languages = ['zh', 'en'];
    res.json(status);
  });

  app.post(
    ['/api/media/offer', '/api/media/ice', '/api/media/translate', '/api/media/close'],
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const isLocal = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
      const canVisit = hasVisit(req);
      if (req.lx && !canVisit) return res.sendStatus(403);
      if (
        !req.is('application/json') ||
        (req.get('Origin') &&
          !['http://' + req.get('host'), 'https://' + req.get('host')].includes(req.get('Origin')))
      ) {
        return res.sendStatus(403);
      }
      const { sdp, text, source, id, engine } = req.body || {};
      if (req.path.endsWith('/close')) {
        if (typeof id !== 'string' || !/^[\w-]{32}$/.test(id)) return res.sendStatus(400);
        const session = sessions.get(id);
        if (!session) return res.sendStatus(204);
        if (session.owner !== owner(req)) return res.sendStatus(403);
        await release(id);
        return res.sendStatus(204);
      }
      if (!canVisit && (req.get('Authorization') || !isLocal || process.env.LIVEX_PUBLIC_ONLY === '1'))
        return res.sendStatus(403);
      try {
        if (req.path.endsWith('/ice')) {
          if (
            !relay ||
            !req.lx ||
            !canVisit ||
            req.lx.config.engine === 'text' ||
            req.lx.config.voice === 'mute'
          )
            return res.sendStatus(403);
          if (!(await req.lx.stillAllowed().catch(() => false)) || !hasVisit(req)) return res.sendStatus(410);
          return res.json({ iceServers: [relay.issue()], iceTransportPolicy: 'relay' });
        }
        if (req.path.endsWith('/offer')) {
          if (
            typeof sdp !== 'string' ||
            !sdp.startsWith('v=0') ||
            !sdp.includes('m=audio') ||
            sdp.length > 65000
          )
            return res.sendStatus(400);
          if (engine !== undefined && !['lite_avatar', 'lam_audio'].includes(engine))
            return res.sendStatus(400);
          if (req.lx) {
            const configured = req.lx.config;
            if (
              configured.engine === 'text' ||
              configured.voice === 'mute' ||
              (engine && engine !== configured.engine) ||
              (sdp.includes('m=video') && (!engine || configured.engine === 'audio'))
            )
              return res.sendStatus(403);
          }
          // The visitor cannot override a published actor or venue from the SDP request.
          const look = engine === 'lam_audio' ? req.lx?.motion?.look : undefined;
          const guide = look?.base || req.lx?.config.guide || 'lan';
          const dark = req.lx?.channel === 'kiosk' && req.lx.config.device === 'halo';
          const { places, products } = recognitionNames(req, {
            publicMap, publicCatalog: canVisit ? publicCatalog : null, sanitize,
          });
          const result = await mediaCall('offer', {
            sdp,
            places,
            products,
            engine,
            guide,
            dark,
            look,
            voice: req.lx?.config.voice,
            peer: req.socket.remoteAddress,
            relay: req.lx ? relay?.media() : undefined,
          });
          if (
            (canVisit && !hasVisit(req)) ||
            res.destroyed ||
            (req.lx && !(await req.lx.stillAllowed().catch(() => false)))
          ) {
            await release(result.id);
            return res.sendStatus(410);
          }
          const now = Date.now();
          const until = Math.min(now + 3600000, look ? req.lx.motion.until : Infinity);
          if (until <= now) {
            await release(result.id);
            return res.sendStatus(410);
          }
          const expiry = setTimeout(() => void release(result.id), until - now).unref();
          sessions.set(result.id, { owner: owner(req), until, expiry });
          return res.json(result);
        }
        const pair = req.body?.pair;
        if (pair !== undefined && pair !== 'en') {
          if (req.lx?.channel !== 'kiosk' || !canVisit) return res.sendStatus(403);
          if (!['ja', 'ko'].includes(pair) || typeof text !== 'string' || text.length > 120)
            return res.status(400).json({ error: '仅接受中日或中韩短句，每次最多 120 字。' });
          const clean = sanitize(text.trim()).sanitized;
          const request = interpretRequest(clean, source, pair);
          if (!request) return res.status(400).json({ error: '请检查输入语种和翻译方向。' });
          const out = await interpreter?.translate(request);
          if (!hasVisit(req) || res.destroyed || !(await req.lx.stillAllowed().catch(() => false)))
            return res.sendStatus(410);
          if (!out) return res.status(503).json({ error: '译文未通过检查或本机服务忙，请缩短原文后重试。' });
          return res.json({ ...out, original: clean, text: sanitize(out.text).sanitized });
        }
        if (
          typeof text !== 'string' ||
          !text.trim() ||
          text.length > 300 ||
          !['auto', 'zh', 'en'].includes(source) ||
          /[\u3040-\u30ff\uac00-\ud7af]/u.test(text)
        ) {
          return res.status(400).json({ error: '翻译支持 1–300 字的中文或英文。' });
        }
        const clean = sanitize(text.trim()).sanitized;
        const out = await mediaCall('translate', { text: clean, source }, 12000);
        if ((canVisit && !hasVisit(req)) || (req.lx && !(await req.lx.stillAllowed().catch(() => false))))
          return res.sendStatus(410);
        res.json({ ...out, original: clean, text: sanitize(out.text).sanitized });
      } catch {
        res.status(503).json({ error: '本机推理服务暂不可用，请重试或使用文字。' });
      }
    }
  );
}
