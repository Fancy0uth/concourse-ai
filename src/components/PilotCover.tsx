import { useState, useRef, useEffect, type FormEvent } from 'react';
import { ImagePlus } from 'lucide-react';
import { createCustomAvatar } from '../lib/api';
import type { AvatarEngineType } from '../types';

const width = 432,
  height = 540;
const types = ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm'];
const field =
  'w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:border-blue-600 focus:bg-white';
function frameData(data: Uint8ClampedArray) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(Error('无法读取画面，请重新选取。'));
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(new Blob([data.slice().buffer]));
  });
}

export function PilotCover({ onSaved }: { onSaved: () => void }) {
  const [source, setSource] = useState('');
  const [medium, setMedium] = useState<'image' | 'video'>('image');
  const [engine, setEngine] = useState<AvatarEngineType>('lam');
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState(0);
  const [offset, setOffset] = useState(50);
  const [ready, setReady] = useState(false);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const still = useRef<HTMLImageElement>(null);
  const target = useRef<HTMLCanvasElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  useEffect(
    () => () => {
      if (source) URL.revokeObjectURL(source);
    },
    [source]
  );

  function openFile(file?: File) {
    setReady(false);
    setConsent(false);
    setSource('');
    setError('');
    setDuration(0);
    setTime(0);
    setOffset(50);
    if (!file) return;
    if (!types.includes(file.type)) return setError('支持 JPG、PNG、WebP、MP4 和 WebM。');
    const isVideo = file.type.startsWith('video/');
    const limit = isVideo ? 80 : 16;
    if (!file.size || file.size > limit * 1024 * 1024)
      return setError('请选择有效文件，最大 ' + limit + ' MB。');
    setMedium(isVideo ? 'video' : 'image');
    setSource(URL.createObjectURL(file));
  }
  function draw(point: number) {
    const node = medium === 'image' ? still.current : video.current;
    const ctx = target.current?.getContext('2d', { willReadFrequently: true });
    if (!node || !ctx || (node instanceof HTMLVideoElement && node.seeking)) return;
    setConsent(false);
    const w = node instanceof HTMLImageElement ? node.naturalWidth : node.videoWidth;
    const h = node instanceof HTMLImageElement ? node.naturalHeight : node.videoHeight;
    if (Math.min(w, h) < 128 || w * h > 36000000) {
      setReady(false);
      return setError('素材短边至少 128 像素，总像素不超过 3600 万。');
    }
    const scale = Math.max(width / w, height / h);
    ctx.fillStyle = '#112337';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(
      node,
      ((width - w * scale) * point) / 100,
      ((height - h * scale) * point) / 100,
      w * scale,
      h * scale
    );
    setReady(true);
    setError('');
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || !consent || busy || !name.trim()) return;
    const data = target.current?.getContext('2d')?.getImageData(0, 0, width, height).data;
    if (!data) return;
    setBusy(true);
    setError('');
    try {
      await createCustomAvatar({
        frame: await frameData(data),
        name: name.trim(),
        roleTag: role.trim(),
        engine,
        medium,
        consent,
      });
      openFile();
      setName('');
      setRole('');
      if (upload.current) upload.current.value = '';
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : '请检查连接后重试。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      className="min-w-0 rounded-2xl border border-slate-200/90 bg-white p-5 text-xs text-slate-700 shadow-xs"
    >
      <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
        <ImagePlus className="h-4 w-4 text-blue-600" />
        自定义待机图
      </h3>
      <p className="mt-1 leading-relaxed text-slate-500">
        从照片或视频选取一帧。仅保存预览中的静态画面，不上传原文件、音频或位置信息。实时形象保持不变。
      </p>
      <fieldset disabled={busy} className="mt-4 min-w-0 space-y-3">
        <label className="block space-y-1">
          <span>形象名称</span>
          <input
            className={field}
            value={name}
            maxLength={40}
            required
            placeholder="例如 门店向导"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <input
            aria-label="岗位标签"
            value={role}
            maxLength={48}
            placeholder="岗位标签（可选）"
            className={field}
            onChange={(e) => setRole(e.target.value)}
          />
          <select
            aria-label="分类标签"
            className={field}
            value={engine}
            onChange={(e) => setEngine(e.target.value as AvatarEngineType)}
          >
            <option value="lam">标签 · LAM</option>
            <option value="lite_avatar">标签 · LiteAvatar</option>
            <option value="musetalk">标签 · MuseTalk</option>
          </select>
        </div>
        <label className="block space-y-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-3">
          <span>图片 ≤ 16 MB，视频 ≤ 80 MB</span>
          <input
            aria-label="待机图素材"
            ref={upload}
            className="block w-full min-w-0 cursor-pointer text-slate-600 file:mr-2 file:rounded-lg file:bg-blue-100 file:px-3 file:py-2 file:text-blue-800"
            type="file"
            accept={types.join(',')}
            required
            onChange={(e) => openFile(e.target.files?.[0])}
          />
        </label>
        {source &&
          (medium === 'image' ? (
            <img
              key={source}
              ref={still}
              src={source}
              alt=""
              hidden
              onLoad={() => draw(offset)}
              onError={() => {
                setReady(false);
                setError('无法读取图片，请更换文件。');
              }}
            />
          ) : (
            <video
              key={source}
              ref={video}
              muted
              playsInline
              hidden
              preload="auto"
              src={source}
              onLoadedData={(e) => {
                const d = e.currentTarget.duration;
                setDuration(Number.isFinite(d) ? d : 0);
                draw(offset);
              }}
              onSeeked={() => draw(offset)}
              onError={() => {
                setReady(false);
                setError('无法读取视频，请使用浏览器支持的 MP4 或 WebM。');
              }}
            />
          ))}
        <canvas
          aria-label="待机图裁切预览"
          width={width}
          height={height}
          ref={target}
          hidden={!ready}
          className="mx-auto w-36 max-w-full rounded-lg"
        />
        {source && duration > 0.05 && (
          <label className="block">
            画面位置 · {time.toFixed(2)} 秒
            <input
              type="range"
              className="block w-full"
              min={0}
              max={duration - 0.01}
              step={0.01}
              value={time}
              onChange={(e) => {
                const t = Number(e.target.value);
                setConsent(false);
                setReady(false);
                setTime(t);
                if (video.current) video.current.currentTime = t;
              }}
            />
          </label>
        )}
        {ready && (
          <label className="block">
            裁切位置
            <input
              className="block w-full"
              type="range"
              min={0}
              max={100}
              value={offset}
              onChange={(e) => {
                const n = Number(e.target.value);
                setOffset(n);
                draw(n);
              }}
            />
          </label>
        )}
        <label className="flex items-start gap-2 leading-relaxed">
          <input
            className="mt-0.5"
            type="checkbox"
            required
            disabled={!ready}
            checked={consent}
            onChange={(e) => setConsent(e.target.checked)}
          />
          <span>我已取得素材与肖像授权，同意在本机演示和关联大屏展示这一帧。可在形象库撤销并删除。</span>
        </label>
        {error && (
          <p role="alert" className="text-rose-700">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={!ready || !name.trim() || !consent || busy}
          className="w-full cursor-pointer rounded-xl bg-blue-600 py-2.5 font-semibold text-white hover:bg-blue-700 disabled:cursor-default disabled:opacity-40"
        >
          {busy ? '正在保存…' : '保存并启用静态形象'}
        </button>
      </fieldset>
    </form>
  );
}
