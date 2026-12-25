/**
 * Small fetch client for native JS apps. The installer pins the origin, the
 * admin supplies a published App link. The session key stays in memory.
 * Pass a native secure UUID factory if the host lacks crypto.randomUUID().
 */
export function appEndpoint(link, origin) {
  if (
    typeof link !== 'string' ||
    typeof origin !== 'string' ||
    !link.startsWith(origin + '/p/') ||
    !/^[\w-]{24}$/.test(link.slice(origin.length + 3))
  )
    throw Error('请使用已发布的 App 地址。');
  const site = new URL(origin);
  if (
    site.origin !== origin ||
    !(site.protocol === 'https:' || (site.protocol === 'http:' && site.hostname === '127.0.0.1'))
  )
    throw Error('服务来源需要使用 HTTPS。');
  return link;
}

export class LiveAppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createLiveApp({
  link,
  origin,
  transport = globalThis.fetch,
  uuid = () => globalThis.crypto.randomUUID(),
}) {
  const target = appEndpoint(link, origin) + '/api/';
  const pending = new Set();
  let secret = '',
    closed = false,
    busy = false,
    opening,
    channel;
  let stop;
  const check = () => {
    if (closed) throw new LiveAppError(410, '已断开连接。');
  };
  const dispose = () => {
    closed = true;
    stop?.();
    secret = '';
    for (const handler of pending) handler.abort();
    pending.clear();
  };
  async function request(path, body) {
    check();
    const handler = new AbortController();
    pending.add(handler);
    const deadline = setTimeout(() => handler.abort(), 20000);
    try {
      const result = await transport(target + path, {
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: handler.signal,
        method: body ? 'POST' : 'GET',
        headers: {
          Accept: 'application/json',
          ...(secret ? { Authorization: 'Bearer ' + secret } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      check();
      if (result.redirected || (result.url && result.url !== target + path))
        throw new LiveAppError(403, '服务地址发生改变。');
      const data = await result.json().catch(() => null);
      check();
      if (!result.ok) {
        if ([401, 410].includes(result.status)) dispose();
        throw new LiveAppError(result.status, data?.error || '服务暂不可用。');
      }
      if (!data || typeof data !== 'object') throw new LiveAppError(502, '未取得有效的服务结果。');
      return data;
    } finally {
      clearTimeout(deadline);
      pending.delete(handler);
    }
  }
  function start() {
    check();
    if (secret) return request('current');
    if (!opening)
      opening = (async () => {
        channel = await request('config');
        if (channel.channel !== 'app' || !Number.isSafeInteger(channel.generation))
          throw new LiveAppError(403, '此地址没有发布为 App。');
        const result = await request('start', { generation: channel.generation });
        check();
        if (!result.thread?.id || !result.secret) throw new LiveAppError(502, '无法创建访客会话。');
        secret = result.secret;
        return result.thread;
      })().finally(() => {
        opening = undefined;
      });
    return opening;
  }
  async function refresh() {
    check();
    if (!secret) throw new LiveAppError(409, '请先建立连接。');
    return request('current');
  }
  async function act(action, args = {}, nonce = uuid()) {
    check();
    if (!secret || busy) throw new LiveAppError(409, '请连接后依次提交。');
    busy = true;
    try {
      return await request('action', { action, args, nonce });
    } finally {
      busy = false;
    }
  }
  function watch(receive, fail, interval = 2500) {
    check();
    stop?.();
    let active = true,
      timer;
    async function update() {
      try {
        if (!busy) {
          const row = await refresh();
          if (active && !closed) receive(row);
        }
      } catch (e) {
        if (active || (e instanceof LiveAppError && [401, 410].includes(e.status))) fail(e);
      }
      if (active && !closed) timer = setTimeout(update, Math.max(1500, interval));
    }
    stop = () => {
      active = false;
      clearTimeout(timer);
    };
    void update();
    return stop;
  }
  return { start, refresh, act, ask: (text, nonce) => act('ask', { text }, nonce), watch, dispose };
}
