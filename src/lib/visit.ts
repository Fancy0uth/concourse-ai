import { publication } from './entry';
import type { LiveSession, Venue, QrCodeAsset } from '../types';

export type Visit = {
  secret?: string;
  task?: { routed: boolean; inventory: boolean; needsItem: boolean };
  session: LiveSession;
  venues: Venue[];
  product?: Pick<QrCodeAsset, 'id' | 'sku' | 'batch' | 'title' | 'subtitle'> & { guide?: boolean };
};

export async function request<T = Visit>(action: string, secret?: string, body?: object, signal?: AbortSignal): Promise<T> {
  const res = await fetch(publication + '/api/visit/' + action, {
    signal, method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(secret && { Authorization: 'Bearer ' + secret }) },
    body: body && JSON.stringify(body), cache: 'no-store', keepalive: ['end', 'moment-delete'].includes(action),
  });
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    throw new Error(detail.error || '连接失败，请稍后重试。');
  }
  return res.status === 204 ? undefined as T : res.json();
}

// fetch allows the credential to stay out of EventSource URLs and request logs.
export function watchVisit(secret: string, update: (session: LiveSession | null) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  let timer: number;
  async function listen() {
    try {
      const res = await fetch(publication + '/api/visit/stream', { signal, headers: { Authorization: 'Bearer ' + secret } });
      if (signal.aborted) return;
      if ([401, 403, 404, 410].includes(res.status)) return update(null);
      if (!res.ok || !res.body) throw new Error();
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done || signal.aborted) break;
        const frames = (buffer + value).split('\n\n');
        buffer = frames.pop() || '';
        for (const frame of frames) {
          if (frame.startsWith('data: ')) update(JSON.parse(frame.slice(6)).session);
        }
      }
    } catch { /* retry below while the visit is still active */ }
    if (!signal.aborted) timer = window.setTimeout(listen, 1000);
  }
  void listen();
  return () => { controller.abort(); window.clearTimeout(timer); };
}
