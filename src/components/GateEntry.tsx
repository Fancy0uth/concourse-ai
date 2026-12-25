import { useEffect, useId, useRef, useState } from 'react';
import { Delete, Keyboard, X } from 'lucide-react';

type Props = {
  disabled: boolean;
  mic: boolean;
  english: boolean;
  onOpen: () => void;
  onQuery: (code: string) => void;
};

// A public touch screen may have neither a keyboard nor an IME. Always
// start blank, including after a disputed voice turn. Keep leading zeros.
export function GateEntry({ disabled, mic, english, onOpen, onQuery }: Props) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [code, setCode] = useState('');
  const [invalid, setInvalid] = useState(false);
  const display = useRef<HTMLOutputElement>(null);
  const complete = /^[A-Z][0-9]{1,4}$/.test(code);
  const label = (cn: string, en: string) => english ? en : cn;
  const close = () => {
    dialog.current?.close();
    setCode('');
    setInvalid(false);
  };

  useEffect(() => {
    const hide = () => { if (document.hidden) close(); };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);

  useEffect(() => {
    if (disabled) close();
  }, [disabled]);

  function press(key: string) {
    if (key === 'Backspace') {
      setCode(code.slice(0, -1));
      setInvalid(false);
    } else if (invalid) {
      return;
    } else if (code ? /^[0-9]$/.test(key) && code.length < 5 : /^[A-Z]$/.test(key)) {
      if (!code) display.current?.focus({ preventScroll: true });
      setCode(code + key);
      setInvalid(false);
    } else {
      // Do not silently shorten a longer code and offer the shorter route.
      setInvalid(true);
    }
  }
  const hint = invalid
    ? label('请核对门号，退格或清空后再输入。', 'Check the code. Delete or clear to correct it.')
    : !code ? label('先选一个字母', 'Select the letter')
      : label('输入一至四位数字，保留开头的零', 'Enter 1–4 digits, including leading zeros');
  const keys = code ? '1234567890' : 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const keyClass = 'min-h-11 touch-manipulation rounded-xl border border-white/15 bg-white/[0.06] text-lg font-semibold text-white hover:bg-white/15 active:bg-blue-600 focus-visible:outline-2 focus-visible:outline-sky-300';

  return (
    <>
      <button type="button" className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-sky-300/30 bg-sky-300/10 px-2.5 font-medium text-sky-100 hover:bg-sky-300/20 disabled:opacity-50"
        disabled={disabled} onClick={() => {
          if (document.hidden || disabled) return;
          onOpen();
          setInvalid(false);
          setCode('');
          dialog.current?.showModal();
        }}>
        <Keyboard size={16} aria-hidden />
        {mic ? label('关麦输门号', 'Mute & enter gate') : label('手输门号', 'Enter gate')}
      </button>
      <dialog ref={dialog} aria-labelledby={id} aria-describedby={id + '-hint'}
        className="m-auto max-h-[94dvh] w-[min(27rem,calc(100%-1rem))] max-w-none overflow-y-auto rounded-3xl border border-slate-600 bg-[#0c1828] p-3 text-white shadow-2xl backdrop:bg-slate-950/70 sm:p-5"
        onCancel={close}
        onKeyDown={event => {
          if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
          if (event.key === 'Backspace' || /^[A-Za-z0-9]$/.test(event.key)) {
            event.preventDefault();
            if (!event.repeat) press(event.key === 'Backspace' ? event.key : event.key.toUpperCase());
          }
        }}>
        <div className="flex items-center justify-between">
          <h2 id={id} className="text-lg font-semibold">{label('输入登机口', 'Enter gate number')}</h2>
          <button type="button" className="grid h-11 w-11 place-items-center rounded-xl hover:bg-white/10"
            aria-label={label('取消输入', 'Cancel gate entry')} onClick={close}><X size={20} aria-hidden /></button>
        </div>
        <div className="my-2 flex items-center justify-between gap-2 rounded-xl bg-black/25 px-3 py-2">
          <output tabIndex={-1} ref={display} aria-label={label('已输入门号', 'Gate code')} className="font-mono text-3xl font-semibold tracking-widest text-sky-100">{code || '—'}</output>
          <button type="button" className="inline-flex min-h-11 items-center gap-1.5 px-1 text-sm text-slate-100 disabled:opacity-40"
            disabled={!code && !invalid} onClick={() => press('Backspace')}><Delete size={16} aria-hidden />{label('退格', 'Delete')}</button>
        </div>
        <p aria-live="polite" id={id + '-hint'} className={'mb-3 text-sm ' + (invalid ? 'text-amber-200' : 'text-slate-300')}>{hint}</p>
        <div aria-label={label('门号键盘', 'Gate keypad')} role="group" className={'grid gap-1.5 ' + (code ? 'grid-cols-3' : 'grid-cols-5 min-[390px]:grid-cols-6')}>
          {[...keys].map(key => (
            <button key={key} type="button" onClick={() => press(key)}
              className={keyClass + (key === '0' ? ' col-start-2' : '')}>{key}</button>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-2">
          <button type="button" className="min-h-12 rounded-xl border border-slate-500 px-4 text-sm text-slate-200 hover:bg-white/10"
            onClick={() => { setCode(''); setInvalid(false); }}>{label('清空', 'Clear')}</button>
          <button type="button" disabled={!complete || invalid || disabled}
            className="min-h-12 flex-1 rounded-xl bg-sky-200 px-2 text-base font-semibold text-slate-950 hover:bg-sky-100 disabled:bg-slate-700 disabled:text-slate-300"
            onClick={() => {
              if (!dialog.current?.open || document.hidden || !complete || invalid || disabled) return;
              close();
              onQuery(code);
            }}>
            {complete && !invalid ? label('查询 ' + code + ' 路线', 'Route to ' + code) : label('查询路线', 'Get directions')}
          </button>
        </div>
      </dialog>
    </>
  );
}
