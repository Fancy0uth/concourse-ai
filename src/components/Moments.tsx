import { Camera, Download, QrCode, RefreshCw, Trash2 } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useRef, useState } from 'react';
import { useCamera } from '../lib/camera';
import { captureCard, claimCard, revokeCard, shareCard } from '../lib/moment';
import { action, neutral } from '../lib/shop';

function useBlobUrl(blob?: Blob) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!blob) { setUrl(''); return; }
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return url;
}

type Composite = {ready:boolean;take:()=>Promise<Blob>;stop:()=>void;restart:()=>void};
export function Moments({ getKey,composite,place }: { getKey: () => Promise<string>;composite?:Composite;place?:string }) {
  const camera = useCamera();
  const live=composite?composite.ready:camera.active;
  const latest=useRef(composite);
  latest.current=composite;
  const [count, setCount] = useState(0);
  const [card, setCard] = useState<Blob>();
  const [sharing, setSharing] = useState(false);
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const current = useRef<Awaited<ReturnType<typeof shareCard>>>();
  const seq = useRef(0);
  const clock = useRef(0);
  const url = useBlobUrl(card);

  function discard() {
    ++seq.current;
    window.clearTimeout(clock.current);
    if (current.current) void revokeCard(current.current);
    current.current = undefined;
    camera.stop();
    setCard(undefined);
    setLink('');
    setError('');
    setCount(0);
    setSharing(false);
  }
  useEffect(() => () => discard(), []);
  useEffect(() => {
    if (!live && count){++seq.current;setCount(0)}
  }, [live]);
  useEffect(() => {
    if (!count || !live) return;
    const ticket = seq.current;
    const timer = window.setTimeout(async () => {
      if (count > 1) { setCount(count - 1); return; }
      try {
        const blob = latest.current?await latest.current.take():await captureCard(camera.video.current!,place);
        if (ticket !== seq.current) return;
        latest.current?.stop();
        camera.stop();
        setCard(blob);
      } catch (e) { setError((e as Error).message); }
      finally { setCount(0); }
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [count, live]);

  async function share() {
    if (!card || sharing) return;
    const ticket = ++seq.current;
    setSharing(true);
    setError('');
    try {
      const secret = await getKey();
      if (!secret || ticket !== seq.current) return;
      const result = await shareCard(card, secret);
      if (ticket !== seq.current) { await revokeCard(result); return; }
      current.current = result;
      setLink(result.href);
      clock.current = window.setTimeout(discard, 45000);
    } catch (err) { if (ticket === seq.current) setError((err as Error).message); }
    finally { if (ticket === seq.current) setSharing(false); }
  }

  if(composite&&!card&&!live&&!error&&!count)return null;
  return <section className="space-y-3" aria-label={composite?'试穿留影':'旅途留影'}>
    <div>
      <h2 className="font-semibold text-slate-900">{composite?'试穿留影':'旅途留影'}</h2>
      <p className="mt-1 text-xs leading-5 text-slate-600">相机只在本页预览。拍摄后可重拍或删除。选择领取时，成片会以加密形式临时保存在服务内存中。</p>
    </div>
    {(!composite||card)&&<div className="relative grid min-h-60 place-items-center overflow-hidden rounded-2xl bg-[#112d3e] text-white">
      <video ref={camera.video} aria-label="留影预览" playsInline muted autoPlay
        className={camera.active ? 'aspect-[56/45] w-full -scale-x-100 object-cover' : 'hidden'} />
      {url && card ? <img className="w-full" src={url} alt="旅途纪念卡预览" /> :
        !camera.active && <div className="flex flex-col items-center gap-3 p-6 text-center text-sm">
          <Camera size={34} strokeWidth={1.5} />
          <span>{camera.opening === 'preview' ? '已授权，正在读取相机画面…' : camera.pending ? '等待相机授权…' : '请确认画面内的人都同意拍摄'}</span>
        </div>}
      {count > 0 && <span role="timer" className="absolute grid h-24 w-24 place-items-center rounded-full bg-black/50 text-5xl font-bold">{count}</span>}
    </div>}
    {composite&&count>0&&<p role="timer">即将拍摄 · {count} 秒</p>}
    <div className="flex flex-wrap gap-2">
      {!composite && !card && !camera.active && !camera.pending && <button className={action} onClick={() => camera.start()}>同意拍摄并开启相机</button>}
      {live && !card && count === 0 && <button className={action} onClick={() => setCount(3)}>{composite?'同意留影并倒计时 3 秒':'倒计时 3 秒拍照'}</button>}
      {!card && (camera.active || camera.pending || count>0) && <button className={neutral} onClick={discard}>取消拍摄</button>}
      {card && <>
        {!link && <button className={action} disabled={sharing} onClick={share}><QrCode size={16} />生成照片领取码</button>}
        <button className={neutral} onClick={() => { discard(); if(composite) composite.restart(); else void camera.start(); }}><RefreshCw size={15} />重拍</button>
        <button className={neutral} onClick={discard}><Trash2 size={15} />删除照片</button>
      </>}
    </div>
    {link && <div className="flex flex-col items-center gap-2 rounded-xl bg-slate-50 p-3 text-center text-xs">
      <QRCodeSVG aria-label="留影领取二维码" value={link} size={228} minVersion={8} marginSize={4} level="M" />
      {['127.0.0.1', 'localhost'].includes(location.hostname) && <p className="text-xs text-slate-600">本机地址请用下方链接在新标签页领取。</p>}
      <p>仅可领取一次。45 秒内未领、离开留影或清屏将删除照片。</p>
      <a className="p-2 font-medium text-blue-700 underline" target="_blank" rel="noreferrer" href={link}>在新标签页领取照片</a>
    </div>}
    {(error || camera.error) && <p role="alert" className="text-sm text-amber-800">{error || camera.error}</p>}
  </section>;
}

export function MomentReceiver() {
  const [blob, setBlob] = useState<Blob>();
  const [notice, setNotice] = useState('正在领取照片…');
  const url = useBlobUrl(blob);
  const claim = useRef<Promise<Blob>>();
  function erase() {
    setBlob(undefined);
    claim.current = undefined;
    setNotice('当前页面的照片已删除。');
  }
  useEffect(() => {
    let active = true;
    claim.current ??= claimCard();
    claim.current.then(photo => {
      if (active) { setBlob(photo); claim.current = undefined; }
    }).catch(err => { if (active) setNotice(err.message || '无法领取照片。'); });
    const timer = window.setTimeout(erase, 5 * 60 * 1000);
    window.addEventListener('pagehide', erase);
    return () => { active = false; clearTimeout(timer); window.removeEventListener('pagehide', erase); };
  }, []);
  return <main className="mx-auto min-h-dvh max-w-md space-y-4 bg-[#112d3e] p-5 text-white">
    <h1 className="mt-5 text-xl font-semibold">旅途纪念卡</h1>
    {blob && url ? <>
      <img src={url} alt="我的旅途纪念卡" className="w-full rounded-xl" />
      <p className="text-sm leading-6 text-slate-200">领取码已失效。页面预览将在 5 分钟后删除，刷新也会清除。已保存到设备的副本需自行管理。</p>
      <div className="flex gap-2">
        <a href={url} download="Concourse-Moment.jpg" className={action}><Download size={16} />保存照片</a>
        <button className={neutral} onClick={erase}>删除预览</button>
      </div>
    </> : <p role="status">{notice}</p>}
  </main>;
}
