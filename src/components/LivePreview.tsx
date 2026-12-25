import { useState } from 'react';
import { Play } from 'lucide-react';
import { useLiveMedia } from '../lib/liveMedia';
import { LiveControls } from './LiveControls';
import { selectAvatarConfig } from '../lib/api';

export function LivePreview({ onSaved }: { onSaved: () => void }) {
  const [text, setText] = useState('您好，我是小岚。请问您要去哪个登机口？');
  const [heard, setHeard] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const live = useLiveMedia({ onText: value => { setText(value); setHeard(value); } });
  async function save() {
    if (!live.engine || saving) return;
    setSaving(true);
    try {
      await selectAvatarConfig({ mediaEngine: live.engine.id });
      setNotice(live.engine.name + ' 已设为默认。重新打开终端即可使用，当前通话不受影响。');
      onSaved();
    } catch (e) { setNotice((e as Error).message); }
    finally { setSaving(false); }
  }
  return (
    <section className="overflow-hidden rounded-2xl bg-[#0b121e] text-white lg:grid lg:grid-cols-[260px_1fr]">
      <div className="relative grid h-64 place-items-center bg-black lg:h-full lg:min-h-80">
        <video ref={live.video} aria-label="数字人实时预览" className="absolute inset-0 h-full w-full object-contain" autoPlay playsInline muted />
        {live.mode !== 'video' && <span className="text-xs text-slate-400">{live.mode === 'connecting' ? '等待解码首帧…' : '接通后显示实时视频'}</span>}
      </div>
      <div className="flex min-w-0 flex-col justify-center p-5 sm:p-7">
        <div className="mb-1 text-[11px] font-bold uppercase tracking-[0.2em] text-sky-300">WebRTC · Live preview</div>
        <h2 className="text-lg font-bold">{live.engine?.name || '数字人'} 实时试播</h2>
        <p className="mb-4 mt-1 text-xs leading-5 text-slate-300">
          {live.status?.speech ? '本机使用 SenseVoice 识别语音，MeloTTS 合成声音。打开麦克风可测试打断与转写。' : '启动 npm run live 后连接本地媒体服务。'}
          {live.engine?.id === 'lam_audio' ? '阿里 LAM 语音表情模型驱动原创三维向导。' :
            live.engine?.id === 'lite_avatar' ? '官方示例形象仅供本地演示，素材授权待核。' : ''}
        </p>
        <form className="flex gap-2" onSubmit={async e => {
          e.preventDefault();
          live.interrupt();
          await live.speak(text);
        }}>
          <input aria-label="试播内容" value={text} onChange={e => setText(e.target.value)} maxLength={180}
            className="min-w-0 flex-1 rounded-xl border border-slate-600 bg-slate-800 px-3 text-sm text-white focus:border-sky-400" />
          <button disabled={!text.trim() || !live.status?.speech} className="flex items-center gap-1 rounded-xl bg-white px-4 py-3 text-sm font-semibold text-slate-900 disabled:opacity-60"><Play size={15} />试播</button>
        </form>
        {heard && <p className="mt-2 text-sm text-sky-200">识别结果　{heard}</p>}
        <div className="-mx-3.5"><LiveControls live={live} dark showStats /></div>
        {live.engine && <div className="flex flex-wrap items-center gap-3 text-xs">
          <button type="button" onClick={save} disabled={saving} className="rounded-lg border border-sky-300/40 px-3 py-2 text-sky-200 hover:bg-white/10">
            设为默认实时引擎
          </button>
          <span className="text-slate-400">MeloTTS · {live.status?.ttsDevice?.toUpperCase()}　SenseVoice{live.status?.contextAsr && ' + X-ASR 场馆词'}{live.status?.reviewAsr && ' + Paraformer 复核'}{live.status?.englishAsr && ' · Zipformer 英文'}</span>
        </div>}
        {notice && <p role="status" className="mt-2 text-xs text-sky-200">{notice}</p>}
      </div>
    </section>
  );
}
