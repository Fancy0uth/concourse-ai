import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useWords } from './ui';

export function Modal({ children, title, close, wide=false }: {
  children:ReactNode; title:string; close:()=>void; wide?:boolean;
}) {
  const ref=useRef<HTMLDialogElement>(null);
  const t=useWords();
  useEffect(()=>{
    const el=ref.current!;
    const previous=document.activeElement;
    el.showModal();
    return ()=>{
      el.close();
      if(previous instanceof HTMLElement && previous.isConnected) previous.focus({preventScroll:true});
    };
  },[]);
  return <dialog ref={ref} aria-label={title} className={wide?'modal wide':'modal'} onCancel={e=>{e.preventDefault();close();}}
    onClick={e=>{if(e.target===e.currentTarget)close();}}>
    <div className="modal-body">
      <div className="modal-head"><h2>{title}</h2><button className="square" onClick={close} aria-label={t('关闭','Close')} autoFocus><X size={20}/></button></div>
      {children}
    </div>
  </dialog>;
}
