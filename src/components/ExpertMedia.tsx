import { useEffect, useState } from 'react';
import { publication } from '../lib/entry';

export type Attachment = { kind: 'image' | 'video'; alt: string };
type Reference = { id: string; media?: Attachment };

export function ExpertMedia({
  hit,
  secret,
  path,
  headers,
}: {
  hit: Reference;
  secret?: string;
  path?: string;
  headers?: HeadersInit;
}) {
  const [show, toggle] = useState(false);
  const [url, set] = useState('');
  const [failed, fail] = useState(false);
  const address = path || publication + '/api/answer/' + hit.id;
  useEffect(() => {
    if (!show || !hit.media || (!secret && !path)) return;
    const abort = new AbortController();
    let blob = '';
    set('');
    fail(false);
    void (async () => {
      const response = await fetch(address, {
        headers: headers || { Authorization: 'Bearer ' + secret },
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        credentials: path ? 'same-origin' : 'omit',
        signal: abort.signal,
      });
      if (
        !response.ok ||
        response.headers.get('content-type')?.split(';')[0] !==
          (hit.media?.kind === 'video' ? 'video/webm' : 'image/jpeg')
      )
        throw Error();
      const bytes = await response.blob();
      if (!abort.signal.aborted) {
        blob = URL.createObjectURL(bytes);
        set(blob);
      }
    })().catch(() => {
      if (!abort.signal.aborted) fail(true);
    });
    return () => {
      abort.abort();
      if (blob) URL.revokeObjectURL(blob);
    };
  }, [address, secret, show, hit.media?.kind]);
  if (!hit.media) return null;
  const { kind, alt } = hit.media;
  const reveal = (e: { currentTarget: HTMLElement }) =>
    e.currentTarget.closest('figure')?.scrollIntoView({ block: 'nearest' });
  const label = kind === 'video' ? '查看讲解视频' : '查看步骤图';
  return (
    <div className="lx-expert" style={{ maxWidth: '100%', marginTop: 6, overflowWrap: 'anywhere' }}>
      <button
        type="button"
        aria-expanded={show}
        className="lx-btn"
        style={{
          background: '#f0faf6',
          color: '#155949',
          padding: '7px 12px',
          borderRadius: 9,
          fontSize: 13,
        }}
        onClick={() => {
          set('');
          fail(false);
          toggle((x) => !x);
        }}
      >
        {show ? '收起附件' : label}
      </button>
      {show && (
        <figure style={{ margin: '8px 0 0' }}>
          {failed ? (
            <span role="status">附件已撤回或暂不可用。</span>
          ) : !url ? (
            <span role="status">正在读取…</span>
          ) : kind === 'image' ? (
            <img
              onLoad={reveal}
              alt={alt}
              src={url}
              style={{ width: '100%', maxWidth: 600, borderRadius: 8 }}
            />
          ) : (
            <video
              onLoadedMetadata={reveal}
              controls
              playsInline
              preload="metadata"
              aria-label={alt}
              src={url}
              style={{ width: '100%', maxWidth: 600, maxHeight: '52vh', borderRadius: 8 }}
            />
          )}
          <figcaption style={{ fontSize: 12, marginTop: 4 }}>{alt}</figcaption>
        </figure>
      )}
    </div>
  );
}
