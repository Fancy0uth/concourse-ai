import { useState } from 'react';
import { AudioLines, Mic, MicOff, Square, Video, Volume2, X } from 'lucide-react';
import { consentText, micActions, type PartnerLanguage } from '../lib/interpreter';
import type { LiveMedia } from '../lib/liveMedia';

export function mediaLabel(live: LiveMedia) {
  if (live.mode === 'video') return (live.engine?.name || '数字人') + ' · WebRTC';
  if (live.mode === 'audio') return 'WebRTC · 仅语音';
  if (live.mode === 'connecting') return '正在接通…';
  if (live.mode === 'offline') return '文字模式';
  return live.status?.video ? live.engine?.name + ' 待机' : live.status?.speech ? '语音待机' : '静态预览';
}

export function LiveControls({ live, onStart, dark = false, showStats = false, interpreting }: {
  live: LiveMedia;
  onStart?: () => void;
  dark?: boolean;
  showStats?: boolean;
  interpreting?: PartnerLanguage;
}) {
  const hint = (i: number) => interpreting ? <span lang={interpreting} className="font-normal">{micActions[interpreting][i]}</span> : null;
  const [consent, setConsent] = useState(false);
  const onMic = () => {
    if (live.mic || live.requesting) live.stopMic();
    else setConsent(!consent);
  };
  const btn = 'flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60 ';
  const basic = btn + (dark ? 'border-white/20 text-white hover:bg-white/10' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50');
  return (
    <section className={'flex flex-col gap-2 px-3.5 py-3 ' + (dark ? 'bg-[#0b121e] text-slate-200' : 'bg-slate-50 text-slate-700')} aria-label="实时交互">
      <div className="flex flex-wrap items-center gap-2">
        {!live.connected && live.mode !== 'connecting' && (live.status?.engines?.length || 0) > 1 &&
          <select aria-label="实时引擎" className={basic + (dark ? ' bg-slate-900' : '')}
            value={live.engine?.id} onChange={e => live.selectEngine(e.target.value)}>
            {live.status?.engines?.map(e => <option key={e.id} value={e.id}>
              {e.id === 'lam_audio' ? 'LAM · 原创向导' : 'LiteAvatar · 样例'}
            </option>)}
          </select>}
        {live.connected || live.mode === 'connecting' ? (
          <button type="button" onClick={() => live.disconnect()} className={basic}>
            <X size={14} />{live.mode === 'connecting' ? '取消连接' : '断开媒体'}
          </button>
        ) : (
          <button type="button" className={btn + 'border-transparent bg-[#0b5fff] text-white hover:bg-blue-700'}
            onClick={() => { onStart?.(); void live.start(); }}>
            <Video size={15} />{live.mode === 'offline' ? '重试实时连接' : live.status?.video ? '连接数字人' : '接通语音'}
          </button>
        )}
        {live.mode === 'idle' && live.status?.video && <button type="button" className={basic}
          onClick={() => { onStart?.(); void live.start(true); }}>
          <AudioLines size={15} />仅接通语音
        </button>}
        {live.status?.speech && <button type="button" onClick={onMic} aria-pressed={live.mic} className={live.mic
          ? btn + (dark ? 'border-rose-300/70 bg-rose-950 text-rose-100 hover:bg-rose-900' : 'border-rose-300 bg-rose-50 text-rose-800')
          : basic}>
          {live.mic ? <MicOff size={15} /> : <Mic size={15} />}
          {live.mic ? '关闭麦克风' : live.requesting ? '取消授权' : '语音提问'}{!live.requesting && hint(live.mic?1:0)}
        </button>}
        {live.speaking && <button type="button" onClick={live.stopPlayback} className={basic}><Square size={13} />停止播报</button>}
        {!live.canPlay && <button type="button" className={basic} onClick={live.resume}><Volume2 size={15} />允许播放</button>}
        <span className="ml-auto flex items-center gap-1.5 text-[11px]" aria-live="polite">
          {live.hearing ? <AudioLines size={15} /> : <i className={'h-2 w-2 rounded-full ' + (live.connected ? 'bg-emerald-400' : 'bg-slate-400')} />}
          {live.hearing ? '正在听…' : live.mic ? '可直接插话' : mediaLabel(live)}
        </span>
      </div>
      {consent && !live.mic && (
        <div className={'rounded-lg p-3 text-xs leading-5 ' + (dark ? 'bg-white/10' : 'bg-white')}>
          <p>开启后，声音会传至本服务进行语音识别和插话检测。原音不保存，对话文字经脱敏后可进入会话记录。可随时关闭。</p>
          {interpreting && <p lang={interpreting} className="mt-1.5">{consentText[interpreting]}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className={btn + 'border-transparent bg-blue-600 text-white'} onClick={() => { setConsent(false); void live.toggleMic(); }}>同意并开启麦克风{hint(2)}</button>
            <button type="button" className={basic} onClick={() => setConsent(false)}>继续打字{hint(3)}</button>
          </div>
        </div>
      )}
      {showStats && live.mode === 'video' && <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] opacity-85" data-testid="rtc-stats">
        <span>{live.engine?.device?.toUpperCase()} · 480 × 620</span>
        <span>首帧 {live.stats.firstMs} ms</span>
        {live.stats.fps > 0 && <><span>已解码 {live.stats.frames} 帧</span><span>{live.stats.fps} FPS</span></>}
      </div>}
      {live.notice && <p role="status" className={'text-xs leading-5 ' + (dark ? 'text-amber-200' : 'text-amber-800')}>{live.notice}</p>}
    </section>
  );
}
