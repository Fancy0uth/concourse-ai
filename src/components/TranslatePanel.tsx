import { AudioLines, Languages, Trash2, Volume2 } from 'lucide-react';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { mediaRequest, type LiveMedia, type SpeechLanguage } from '../lib/liveMedia';
import { localized, partnerTitle, type PartnerLanguage } from '../lib/interpreter';
import { action, neutral } from '../lib/shop';

export type ConversationControl = { say: (text: string) => void };
interface Pair {
  source: SpeechLanguage;
  target: SpeechLanguage;
  original: string;
  text: string;
  model: string;
}
type Props = {
  onPair: (code: PartnerLanguage) => void;
  getKey: () => Promise<string>;
  live: LiveMedia;
  voice: boolean;
  onReply: (pair?: Pair) => void;
};

export const TranslatePanel = forwardRef<ConversationControl, Props>(
  ({ getKey, live, voice, onReply, onPair }, ref) => {
    const [source, setSource] = useState<'auto' | SpeechLanguage>('auto');
    const [other, setOther] = useState<'en' | 'ja' | 'ko'>('en');
    const choices = live.status?.interpret ?? [];
    const extra = choices.length > 0;
    const languages = { en: 'EN', ja: '日本語', ko: '한국어' };
    const demo = {
      en: 'How much is this jacket?',
      ja: 'エレベーターはどこですか？',
      ko: '안내 데스크는 어디에 있나요?',
    };
    const audible = (lang: SpeechLanguage) =>
      Boolean(
        live.status?.speech && (lang === 'zh' || lang === 'en' || live.status.languages?.includes(lang))
      );
    const [input, setInput] = useState('');
    const editor = useRef<HTMLTextAreaElement>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    const [history, setHistory] = useState<Pair[]>([]);
    const [translatedUi, setTranslatedUi] = useState(false);
    const epoch = useRef(0);
    const edited = useRef(0);
    function edit(value: string) {
      edited.current++;
      setInput(value);
    }
    const label = (zh: string, en: string) => (translatedUi ? localized(other, en) : zh);
    useEffect(
      () => () => {
        epoch.current++;
      },
      []
    );
    const setInterpreterMode = live.setInterpreterMode;
    useEffect(() => {
      setInterpreterMode(other !== 'en');
      return () => setInterpreterMode(false);
    }, [other, setInterpreterMode]);
    function changeLanguage(value: typeof other) {
      if (value === other) return;
      epoch.current++;
      live.interrupt();
      if (live.mic || live.requesting) live.stopMic();
      setOther(value);
      onPair(value);
      setSource('auto');
      setError('');
      setPending(false);
      setHistory([]);
      onReply();
    }
    function correct(pair: Pair) {
      epoch.current++;
      setPending(false);
      live.interrupt();
      // Do not let ambient speech overwrite a correction while the visitor types.
      if (live.mic || live.requesting) live.stopMic();
      setSource((mode) => (mode === 'auto' ? 'auto' : pair.source));
      setError('');
      edit(pair.original);
      editor.current?.focus();
    }
    async function translate(value: string, submitted?: number) {
      if (!value.trim()) return;
      const japanese = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(value);
      const korean = /\p{Script=Hangul}/u.test(value);
      const invalid =
        /[\u0400-\u04ff]/.test(value) ||
        (japanese && other !== 'ja') ||
        (korean && other !== 'ko') ||
        (other === 'en'
          ? !/[\u3400-\u9fffa-z]/i.test(value)
          : !japanese && !korean && !/\p{Script=Han}/u.test(value));
      if (invalid || value.length > (other === 'en' ? 300 : 120)) {
        epoch.current++;
        setPending(false);
        live.interrupt();
        setError(
          other === 'en'
            ? label(
                extra ? '请换到对应的语种再试，每次最多 300 字。' : '暂时只支持中英文，每次最多 300 字。',
                'Use Chinese or English, up to 300 characters.'
              )
            : label(
                '请核对语种和原文，日语、韩语每次最多 120 字。',
                'Check the language pair. Use up to 120 characters.'
              )
        );
        return;
      }
      const current = ++epoch.current;
      setPending(true);
      setError('');
      live.interrupt();
      try {
        const key = await getKey();
        if (current !== epoch.current || !key) return;
        const pair = await mediaRequest<Pair>('translate', key, { text: value, source, pair: other });
        if (current !== epoch.current) return;
        setHistory((rows) => [pair, ...rows].slice(0, 10));
        onReply(pair);
        if (submitted === edited.current) edit('');
        if (voice && audible(pair.target)) void live.speak(pair.text, pair.target);
      } catch {
        if (current === epoch.current)
          setError(
            label(
              other === 'en' && !live.status?.translation
                ? '翻译服务不可用，请先使用文字问答，稍后重试。'
                : '未能确认译文。请核对方向、缩短原文或稍后重试。',
              'Translation is unavailable. Please try text chat.'
            )
          );
      } finally {
        if (current === epoch.current) setPending(false);
      }
    }
    useImperativeHandle(ref, () => ({ say: (value) => void translate(value) }));
    return (
      <section
        lang={translatedUi ? other : 'zh'}
        aria-label={extra ? '多语互译' : '中英互译'}
        className="space-y-3 text-slate-900"
      >
        <header className="flex items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <Languages className="text-blue-700" size={19} />
            {extra ? label('多语互译', 'Interpreter') : label('中英互译', 'Chinese ⇄ English')}
          </h2>
          <button type="button" className={neutral} onClick={() => setTranslatedUi((v) => !v)}>
            {translatedUi ? '中文' : partnerTitle[other]}
          </button>
        </header>
        {extra && (
          <div
            role="group"
            aria-label={label('翻译语种', 'Language pair')}
            className="flex flex-wrap gap-1.5"
          >
            {(['en', ...choices] as const).map((code) => (
              <button
                type="button"
                key={code}
                aria-pressed={other === code}
                onClick={() => changeLanguage(code)}
                className={
                  'rounded-lg border px-3 py-2 text-sm font-semibold ' +
                  (other === code
                    ? 'border-blue-600 bg-blue-50 text-blue-800'
                    : 'border-slate-200 bg-white text-slate-700')
                }
              >
                中文 ⇄ {languages[code]}
              </button>
            ))}
          </div>
        )}
        <p className="text-xs leading-5 text-slate-600">
          {other === 'en'
            ? label(
                '可交替说中文和英文。修正原文时会关闭麦克风，核对后点翻译。切换功能后清空记录。',
                'Speak either language. Editing the original turns the microphone off. Switching tools clears the captions.'
              )
            : label(
                '本机试译，最多 120 字。请核对站名、时间和数字。修正时会关闭麦克风，切换语种会清空字幕。',
                'Local preview. Check names, times and numbers. Editing mutes the microphone. Switching languages clears captions.'
              )}
        </p>
        {other !== 'en' && !audible(other) && (
          <p className="text-xs text-amber-800">
            {label('本机未启用此语种的语音，请使用文字。', 'Voice unavailable. Please type.')}
          </p>
        )}
        <div className="flex flex-wrap gap-1.5">
          {(['auto', 'zh', other] as const).map((mode, i) => (
            <button
              key={mode}
              className={
                'rounded-lg px-3 py-2 text-xs font-medium ' +
                (mode === source ? 'bg-slate-900 text-white' : 'bg-slate-100')
              }
              disabled={pending}
              onClick={() => setSource(mode)}
              aria-pressed={mode === source}
            >
              {[label('自动识别', 'Detect'), '中文 → ' + languages[other], languages[other] + ' → 中文'][i]}
            </button>
          ))}
        </div>
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void translate(input, edited.current);
          }}
        >
          <textarea
            ref={editor}
            value={input}
            maxLength={other === 'en' ? 300 : 120}
            rows={3}
            onChange={(e) => edit(e.target.value)}
            placeholder={label('输入要翻译的句子', 'Enter your sentence')}
            className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-base outline-none focus:border-blue-500"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button className={action} disabled={pending || !input.trim()}>
              {pending ? label('翻译中…', 'Translating…') : label('翻译', 'Translate')}
            </button>
            {audible(other) && (
              <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                <AudioLines size={15} />
                {live.mic
                  ? label('语音已开启', 'Listening')
                  : label('可使用大屏麦克风', 'Microphone available')}
              </span>
            )}
            {history.length > 0 && (
              <button
                type="button"
                className={neutral + ' ml-auto'}
                onClick={() => {
                  epoch.current++;
                  live.interrupt();
                  setHistory([]);
                  onReply();
                  setPending(false);
                  setInput('');
                  setError('');
                }}
              >
                <Trash2 size={14} />
                {label('清空', 'Clear')}
              </button>
            )}
          </div>
        </form>
        <div className="flex flex-wrap gap-1.5">
          {['请问咖啡店在哪里？', demo[other]].map((example) => (
            <button
              key={example}
              className="rounded-lg bg-blue-50 p-2 text-xs text-blue-800"
              onClick={() => edit(example)}
            >
              {example}
            </button>
          ))}
        </div>
        {error && (
          <p role="alert" className="text-sm text-amber-800">
            {error}
          </p>
        )}
        <div className="space-y-2" aria-live="polite">
          {history.map((pair, i) => (
            <article
              key={history.length - i}
              className="break-words rounded-xl border border-slate-200 bg-white p-4"
            >
              <div className="mb-2 flex flex-wrap items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <span>
                  {pair.source} → {pair.target} · {pair.model.startsWith('opus-mt-') ? 'OPUS-MT' : pair.model}
                </span>
                <button
                  type="button"
                  disabled={pending}
                  className="ml-auto rounded-lg bg-blue-50 px-2.5 py-2.5 text-xs font-semibold text-blue-800 disabled:opacity-50"
                  onClick={() => correct(pair)}
                >
                  {label('修正原文', 'Edit original')}
                </button>
                {audible(pair.target) && (
                  <button
                    className="rounded-lg bg-slate-100 p-2 text-slate-800"
                    aria-label={label('朗读译文', 'Speak translation')}
                    onClick={() => void live.speak(pair.text, pair.target)}
                  >
                    <Volume2 size={15} />
                  </button>
                )}
              </div>
              <p className="mb-2 text-sm text-slate-600" lang={pair.source}>
                {pair.original}
              </p>
              <p className="text-lg font-semibold text-blue-950" lang={pair.target}>
                {pair.text}
              </p>
            </article>
          ))}
        </div>
      </section>
    );
  }
);
