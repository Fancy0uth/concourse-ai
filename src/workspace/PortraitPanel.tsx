import { useEffect, useRef, useState } from 'react';
import { Check, FileImage, Film, ImagePlus, ShieldCheck, Trash2 } from 'lucide-react';
import {
  Badge,
  channels,
  Field,
  Loading,
  Modal,
  stamp,
  useData,
  useDesk,
  values,
  type Channel,
} from './core';
import './portraits.css';
import LookDesigner, { type Design } from './LookDesigner';
import type { StudioData } from './Studio';

type Medium = 'image' | 'video';
type Entry = {
  id: string;
  name: string;
  medium: Medium;
  scope: Channel[];
  reference: string;
  status: 'preparing' | 'review' | 'ready' | 'revoked';
  image?: string;
  author: string;
  motion_thumb?: string;
  expires_at: string;
  created_at: string;
  deleted_at?: string;
};
const media: Channel[] = ['web', 'app', 'widget', 'kiosk', 'qr'];
const state = { preparing: '等待取帧', review: '待审核', ready: '可使用', revoked: '已撤销' };
const width = 432,
  height = 540;
const sourceTypes = ['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'video/webm'];
const localDate = (time: number) => new Date(time + 8 * 3600000).toISOString().slice(0, 10);

function ImportCover({ done, guides }: { done: () => void; guides: StudioData['guides'] }) {
  const { busy, post, run } = useDesk();
  const [file, choose] = useState<File>();
  const [url, source] = useState('');
  const [error, warn] = useState('');
  const [ready, loaded] = useState(false);
  const [duration, length] = useState(0);
  const [position, seek] = useState(0);
  const [focus, frame] = useState(50);
  const [status, step] = useState('');
  const [design, style] = useState<Design>();
  const [scope, allow] = useState<Channel[]>(['web']);
  const medium: Medium = file?.type.startsWith('video/') ? 'video' : 'image';
  const video = useRef<HTMLVideoElement>(null);
  const still = useRef<HTMLImageElement>(null);
  const target = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!file) return;
    const object = URL.createObjectURL(file);
    source(object);
    return () => URL.revokeObjectURL(object);
  }, [file]);

  function render(point: number) {
    const node = medium === 'image' ? still.current : video.current;
    const context = target.current?.getContext('2d', { willReadFrequently: true });
    if (!node || !context) return;
    const w = node instanceof HTMLImageElement ? node.naturalWidth : node.videoWidth;
    const h = node instanceof HTMLImageElement ? node.naturalHeight : node.videoHeight;
    if (!w || !h || w * h > 36000000 || Math.min(w, h) < 128) {
      loaded(false);
      warn('请使用短边至少 128 像素、总像素不超过 3600 万的素材。');
      return;
    }
    const scale = Math.max(width / w, height / h);
    const x = ((width - w * scale) * point) / 100,
      y = ((height - h * scale) * point) / 100;
    context.fillStyle = '#0f2d29';
    context.fillRect(0, 0, width, height);
    context.drawImage(node, x, y, w * scale, h * scale);
    loaded(true);
  }

  return (
    <form
      className="lx-form"
      onSubmit={(e) => {
        e.preventDefault();
        const { name, reference, until } = values(e.currentTarget);
        if (!ready || !file || !scope.length || (design && !design.thumb)) return;
        const pixels = target.current?.getContext('2d')?.getImageData(0, 0, width, height).data;
        if (!pixels) return;
        void run(async () => {
          try {
            step('记录授权');
            const record = await post<{ id: string }>('portraits', {
              name,
              reference,
              until,
              scope,
              medium,
              consent: true,
              ...(design ? { look: design.look, styleAllowed: true } : {}),
            });
            step('生成封面');
            const data = new File([pixels.slice().buffer], 'frame.rgba', {
              type: 'application/octet-stream',
            });
            await post('portraits/' + record.id + '/frame', data);
            done();
          } finally {
            step('');
          }
        }, '封面已生成，管理员审核后可用于发布。');
      }}
    >
      <div className="lx-cover-upload">
        <div className="lx-crop">
          <canvas ref={target} width={width} height={height} aria-label="封面裁切预览" hidden={!ready} />
          {!ready && (
            <div>
              <FileImage />
              <span>{file && !error ? '读取中' : '4 ∶ 5'}</span>
            </div>
          )}
          {file &&
            url &&
            (medium === 'image' ? (
              <img
                key={url}
                ref={still}
                src={url}
                hidden
                alt=""
                onLoad={() => render(focus)}
                onError={() => warn('图片无法读取，请更换文件。')}
              />
            ) : (
              <video
                key={url}
                ref={video}
                src={url}
                muted
                hidden
                playsInline
                preload="auto"
                onLoadedData={(e) => {
                  const v = e.currentTarget;
                  if (isFinite(v.duration)) length(v.duration);
                  render(focus);
                }}
                onSeeked={() => render(focus)}
                onError={() => warn('无法解码此视频，请试用 MP4 或 WebM。')}
              />
            ))}
        </div>
        <div className="lx-form">
          <Field title="单图或视频" help="图片 ≤ 16 MB，视频 ≤ 80 MB。只上传预览所用的 432 × 540 像素。">
            <input
              type="file"
              aria-label="单图或视频"
              accept={sourceTypes.join(',')}
              required
              disabled={busy}
              onChange={(e) => {
                const selected = e.target.files?.[0];
                loaded(false);
                warn('');
                length(0);
                seek(0);
                source('');
                choose(undefined);
                style(undefined);
                frame(50);
                if (!selected) return;
                if (!sourceTypes.includes(selected.type)) return warn('支持 PNG、JPG、WebP、MP4 和 WebM。');
                const max = selected.type.startsWith('video/') ? 80 : 16;
                if (!selected.size || selected.size > max * 1024 * 1024)
                  return warn('请使用不超过 ' + max + ' MB 的有效文件。');
                choose(selected);
              }}
            />
          </Field>
          {duration > 0 && (
            <Field title={'视频帧 · ' + position.toFixed(2) + ' 秒'}>
              <input
                type="range"
                aria-label="视频帧"
                value={position}
                min="0"
                max={Math.max(0, duration - 0.04)}
                step={0.01}
                onChange={(e) => {
                  if (!video.current) return;
                  const n = Number(e.target.value);
                  seek(n);
                  loaded(false);
                  video.current.currentTime = n;
                }}
              />
            </Field>
          )}
          <Field title="移动裁切窗口">
            <input
              type="range"
              min="0"
              aria-label="移动裁切窗口"
              max="100"
              value={focus}
              disabled={!ready || busy}
              onChange={(e) => {
                const value = Number(e.target.value);
                frame(value);
                render(value);
              }}
            />
          </Field>
          {error && (
            <p className="lx-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
      <div className="lx-grid2">
        <Field title="封面名称">
          <input name="name" required maxLength={24} placeholder="例如 春季接待" />
        </Field>
        <Field title="授权凭据编号">
          <input
            name="reference"
            required
            minLength={4}
            maxLength={56}
            placeholder="例如 LIC-2048"
            pattern="[A-Za-z][A-Za-z0-9_.\-]{3,55}"
          />
        </Field>
      </div>
      <Field title="授权有效期至" help="北京时间当日结束时失效。请保留编号对应的原始凭据，方便管理员核验。">
        <input type="date" name="until" required min={localDate(Date.now())} />
      </Field>
      <b>允许展示的渠道</b>
      <div className="lx-cover-scope">
        {media.map((k) => (
          <label key={k} className="lx-check">
            <input
              type="checkbox"
              checked={scope.includes(k)}
              onChange={() => allow(scope.includes(k) ? scope.filter((c) => c !== k) : [...scope, k])}
            />
            {channels[k]}
          </label>
        ))}
      </div>
      <label className="lx-check">
        <input type="checkbox" required name="consent" />
        已获授权，可在所选渠道展示此静态封面。原始文件和视频声音留在本机。
      </label>
      <LookDesigner key={url} value={design} set={style} guides={guides} ready={ready} canvas={target} />
      {design && !scope.some((c) => c !== 'widget') && (
        <p role="alert" className="lx-warn">
          请至少选择一个支持视频的渠道。
        </p>
      )}
      <button
        type="submit"
        className="lx-btn primary"
        disabled={
          busy ||
          !scope.length ||
          !ready ||
          (!!design && (!design.thumb || !scope.some((c) => c !== 'widget')))
        }
      >
        <ImagePlus />
        {status || '生成并提交审核'}
      </button>
      {status && <progress value={status === '记录授权' ? 1 : 2} max="3" aria-label={status} />}
    </form>
  );
}

function Cover({ item, select }: { item: Entry; select: (id: string) => void }) {
  const { user, busy, run, post } = useDesk();
  const [action, ask] = useState<'remove' | 'approve'>();
  const admin = user.role === 'admin';
  const selfReview = item.motion_thumb && item.author === user.actor;
  const path = 'portraits/' + item.id + '/';
  const Icon = item.medium === 'image' ? FileImage : Film;
  const status = item.status;
  const active = new Date(item.expires_at).getTime() > Date.now();
  return (
    <section className="lx-cover-record">
      <div className="lx-cover-entry">
        {item.image ? (
          <div className="lx-cover-pair">
            <img alt={item.name} src={item.image} />
            {item.motion_thumb && <img alt="待核对的三维造型" src={item.motion_thumb} />}
          </div>
        ) : (
          <div className="lx-cover-removed">
            <Icon />
          </div>
        )}
        <div>
          <div className="lx-between">
            <b>{item.name}</b>
            <Badge value={status === 'ready' ? 'approved' : status === 'revoked' ? 'disabled' : 'pending'}>
              {state[status]}
            </Badge>
          </div>
          <small>
            {item.medium === 'video' ? '视频取帧' : '单图'} · {item.reference} ·{' '}
            {item.deleted_at
              ? '已于 ' + stamp(item.deleted_at) + ' 清除'
              : '授权至 ' + localDate(+new Date(item.expires_at))}
          </small>
          <p>{item.scope.map((k) => channels[k]).join('、')}</p>
          {item.motion_thumb && (
            <small>含 LAM 实时造型{selfReview && status === 'review' ? ' · 需另一位管理员审核' : ''}</small>
          )}
          {!action && status !== 'revoked' && (
            <div className="lx-row">
              {admin && status === 'review' && active && !selfReview && (
                <button className="lx-btn" disabled={busy} onClick={() => ask('approve')}>
                  <ShieldCheck />
                  审核授权
                </button>
              )}
              {status === 'ready' && active && (
                <button className="lx-btn" disabled={busy} onClick={() => select('cover-' + item.id)}>
                  <Check />
                  用于草稿
                </button>
              )}
              {admin && (
                <button className="lx-link danger" disabled={busy} onClick={() => ask('remove')}>
                  <Trash2 />
                  撤销并删除
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      {admin && action && (
        <form
          className="lx-form"
          onSubmit={(e) => {
            e.preventDefault();
            const fields = values(e.currentTarget);
            void run(
              async () => {
                await post(path + action, {
                  ...fields,
                  confirm: true,
                  reference: item.reference,
                  reviewMotion: !!item.motion_thumb,
                });
                ask(undefined);
              },
              action === 'approve' ? '该封面已通过审核。' : '已清除在线封面。涉及的渠道改用品牌标记。'
            );
          }}
        >
          {action === 'remove' ? (
            <>
              <p className="lx-warn">
                服务器会清除两种尺寸的封面和关联造型，保留授权和删除记录。正在使用此封面的渠道将切换为品牌标记并结束旧会话。
              </p>
              <Field title="删除原因">
                <input name="reason" maxLength={140} required />
              </Field>
            </>
          ) : (
            <p className="lx-info">
              请对照原始凭据核实素材、使用范围与有效期。审核通过后，运营人员可在指定渠道发布。
            </p>
          )}
          <label className="lx-check">
            <input type="checkbox" required />
            {action === 'remove'
              ? '确认撤销授权并清除图片'
              : item.motion_thumb
                ? '已核实凭据、使用范围、有效期、封面及实时造型授权'
                : '已核实授权范围、有效期和封面内容'}
          </label>
          <div className="lx-row">
            <button disabled={busy} className={'lx-btn ' + (action === 'remove' ? 'danger' : 'primary')}>
              {action === 'remove' ? '确认删除' : '批准使用'}
            </button>
            <button type="button" disabled={busy} className="lx-link" onClick={() => ask(undefined)}>
              取消
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

export default function PortraitPanel({
  select,
  close,
  guides,
}: {
  select: (id: string) => void;
  close: () => void;
  guides: StudioData['guides'];
}) {
  const { data, again, issue } = useData<{ items: Entry[] }>('portraits');
  const { busy } = useDesk();
  const [newCover, set] = useState(false);
  return (
    <Modal
      title="定制封面与授权"
      wide
      close={() => {
        if (!busy) close();
      }}
    >
      <div className="lx-stack">
        <div className="lx-between">
          <div className="lx-tabs">
            <button aria-pressed={!newCover} disabled={busy} onClick={() => set(false)}>
              授权记录
            </button>
            <button aria-pressed={newCover} disabled={busy} onClick={() => set(true)}>
              新增封面
            </button>
          </div>
          <small>静态封面可搭配三维造型，不训练人脸或声音。</small>
        </div>
        {newCover ? (
          <ImportCover
            guides={guides}
            done={() => {
              set(false);
              again();
            }}
          />
        ) : data ? (
          data.items.length ? (
            data.items.map((item) => <Cover key={item.id} item={item} select={select} />)
          ) : (
            <div className="lx-cover-empty">
              <ImagePlus />
              <h3>还没有定制封面</h3>
              <p>请先取得展示授权，再从图片或视频中选取一帧。</p>
              <button className="lx-btn primary" onClick={() => set(true)}>
                开始制作
              </button>
            </div>
          )
        ) : (
          <Loading issue={issue} again={again} />
        )}
      </div>
    </Modal>
  );
}
