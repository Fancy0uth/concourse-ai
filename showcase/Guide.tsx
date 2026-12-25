import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Pause, Play, Rotate3D, Square, Volume2 } from 'lucide-react';
import portrait from '../public/lx-guide-lan.webp';
import { createLan } from './renderer';
import { Modal } from './Modal';
import { LanguageContext, arrival, place, useWords, walk, type Trip } from './ui';

export function Guide({trip,close}:{trip:Trip;close:()=>void}){
  const t=useWords();
  const lang=useContext(LanguageContext);
  const route=useMemo(()=>walk(trip),[trip]);
  const steps=route.steps;
  const canvas=useRef<HTMLCanvasElement>(null);
  const [flat,fallback]=useState(false);
  const [step,go]=useState(0);
  const [angle,rotate]=useState(0);
  const [paused,pause]=useState(()=>matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [talking,speak]=useState(false);
  const [error,failed]=useState(false);
  const [voice,setVoice]=useState<SpeechSynthesisVoice|null>(null);
  const current=useRef<SpeechSynthesisUtterance|null>(null);
  const state=useRef({step,angle,paused,talking});
  useEffect(()=>{state.current={step,angle,paused,talking};},[step,angle,paused,talking]);
  useEffect(()=>{
    const el=canvas.current;
    if(!el)return;
    let view:ReturnType<typeof createLan>;
    try{view=createLan(el);}catch(e){
      console.warn('Guide preview unavailable.',e instanceof Error?e.message:'');
      fallback(true);
      return;
    }
    const start=performance.now();
    let last=0,frame=0,changed=start,previous=-1,yaw=0,level=0;
    let lastStep=-1,lastPaused=false;
    function tick(time:number){
      frame=requestAnimationFrame(tick);
      const {step,angle,paused,talking}=state.current;
      if(document.hidden||time-last<1000/25)return;
      if(!view.resize()&&lastStep===step&&previous===angle&&paused&&lastPaused)return;
      if(lastStep!==step){changed=time;lastStep=step;}
      last=time;lastPaused=paused;previous=angle;
      const age=Math.min(1,(time-changed)/780);
      yaw=paused?angle:yaw+(angle-yaw)*.29;
      level+=((talking?1:0)-level)*.44;
      view.draw(paused?0:(time-start)/1000,yaw/100,paused?0:level,paused?0:Math.sin(age*Math.PI));
    }
    function onLoss(){cancelAnimationFrame(frame);fallback(true);}
    el.addEventListener('webglcontextlost',onLoss);
    frame=requestAnimationFrame(tick);
    return ()=>{cancelAnimationFrame(frame);el.removeEventListener('webglcontextlost',onLoss);view.dispose();};
  },[]);
  useEffect(()=>{
    if(!('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window))return;
    // Only installed, local-service voices may read these fixed sample steps.
    const synth=window.speechSynthesis;
    const list=()=>setVoice(synth.getVoices().find(v=>v.localService&&v.lang.toLowerCase().split(/[-_]/)[0]===lang)||null);
    list();
    synth.addEventListener('voiceschanged',list);
    return ()=>{
      synth.removeEventListener('voiceschanged',list);
      if(current.current){current.current=null;synth.cancel();}
    };
  },[lang]);
  const stop=()=>{
    if(current.current){current.current=null;window.speechSynthesis.cancel();}
    speak(false);
  };
  const change=(n:number)=>{stop();go(n);};
  const line=steps[step-1];
  const prompt=step===0?arrival(t,route):
    (line.kind==='lift'?t('搭电梯到','Take the lift to '):line.kind==='stairs'?t('沿楼梯走到','Take the stairs to '):
      line.turn==='left'?t('左转，前往','Turn left to '):line.turn==='right'?t('右转，前往','Turn right to '):t('沿通道前往','Continue to '))+
    place(t,line.to)+t('，这一段 '+line.meters+' 米。',', '+line.meters+' metres.');
  function read(){
    if(talking){stop();return;}
    if(!voice?.localService)return;
    failed(false);
    const message=new SpeechSynthesisUtterance(prompt);
    message.lang=voice.lang;message.voice=voice;message.rate=.98;
    const finish=(error=false)=>{
      if(current.current!==message)return;
      current.current=null;speak(false);failed(error);
    };
    current.current=message;
    message.onstart=()=>{if(current.current===message)speak(true);};
    message.onend=()=>finish();
    message.onerror=()=>finish(true);
    try{speak(true);window.speechSynthesis.speak(message);}catch{finish(true);}
  }
  return <Modal title={t('小岚 · 分步导览','Lan · Guided walk')} close={close} wide>
    <div className="guide-body">
      <div className="live-portrait">
        {flat?<img src={portrait} alt={t('小岚','Lan')}/>:<>
          <canvas ref={canvas} width="480" height="620" aria-label={t('小岚实时三维形象','Live 3D rendering of Lan')}/>
          <button className="pause" aria-label={paused?t('继续动作','Resume motion'):t('暂停动作','Pause motion')}
            onClick={()=>pause(!paused)}>{paused?<Play size={16}/>:<Pause size={16}/>}</button>
        </>}
      </div>
      <div className="step-body">
        <span className="tagline">{place(t,trip.target)} · {step===0?t('概览','Overview'):step+' / '+steps.length+' · '+line.floor+'F'}</span>
        <p className="instruction" aria-live="polite">{prompt}</p>
        <div className="step-nav">
          <button className="outline-button" disabled={!step} onClick={()=>change(step-1)}><ArrowLeft size={15}/>{t('上一步','Back')}</button>
          <button className="solid-button" onClick={()=>change(step===steps.length?0:step+1)}>
            {step===steps.length?t('回到概览','Overview'):t('下一步','Next')}<ArrowRight size={15}/></button>
        </div>
        {!flat&&<label className="turn-head">
          <Rotate3D size={17}/>{t('转头','Turn')}
          <input type="range" min="-100" max="100" value={angle} onChange={e=>rotate(Number(e.target.value))}/>
        </label>}
        {voice&&<button className="underlink play-route" onClick={read}>
          {talking?<Square size={16} fill="currentColor"/>:<Volume2 size={17}/>}{talking?t('停止朗读','Stop reading'):t('朗读这一步','Read this step')}</button>}
        <p className="hint">{flat?t('当前浏览器显示静态形象。','Static image on this browser. '):
          t('WebGL 实时渲染，表情由程序驱动。完整版支持音频驱动和 WebRTC。','Live WebGL with procedural expressions. The full app supports audio-driven motion and WebRTC. ')}
          {error?t('朗读失败，可继续查看文字。','Playback failed. Follow the text instead.'):!voice?t('未检测到匹配的本机语音。','No matching local voice detected.'):t('朗读使用设备语音。','Uses your device voice.')}</p>
      </div>
    </div>
  </Modal>;
}
