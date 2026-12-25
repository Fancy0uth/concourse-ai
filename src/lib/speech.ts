import type { LanguageCode } from '../types';

export function speakText(
  text: string,
  lang: LanguageCode,
  onStart?: () => void,
  onEnd?: () => void
) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    onStart?.();
    setTimeout(() => onEnd?.(), 1800);
    return;
  }

  window.speechSynthesis.cancel();
  const clean = text.replace(/\*\*/g, '').replace(/[#`]/g, '');
  const utter = new SpeechSynthesisUtterance(clean);
  utter.lang = lang;
  utter.rate = lang === 'zh-CN' ? 1.06 : 1.02;

  const voices = window.speechSynthesis.getVoices();
  const matched = voices.find((v) => v.lang.toLowerCase().startsWith(lang.slice(0, 2).toLowerCase()));
  if (matched) utter.voice = matched;

  let finished = false;
  const finish = () => {
    if (!finished) {
      finished = true;
      onEnd?.();
    }
  };

  utter.onstart = () => onStart?.();
  utter.onend = finish;
  utter.onerror = finish;

  onStart?.();
  window.speechSynthesis.speak(utter);

  // Safety fallback in case browser blocks autoplay audio
  setTimeout(() => {
    if (!window.speechSynthesis.speaking) {
      finish();
    }
  }, 6000);
}

export function stopSpeaking() {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

export function startVoiceRecognition(
  lang: LanguageCode,
  onResult: (transcript: string) => void,
  onEnd: () => void,
  onError?: (msg: string) => void
) {
  const SpeechRecognitionCtor =
    (window as unknown as Record<string, unknown>).SpeechRecognition ||
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition;

  if (!SpeechRecognitionCtor) {
    onError?.('当前浏览器不支持原生语音识别，请直接输入或点击快捷指令。');
    onEnd();
    return null;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recognition = new (SpeechRecognitionCtor as any)();
  recognition.lang = lang;
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  recognition.onresult = (event: any) => {
    const text = event.results?.[0]?.[0]?.transcript;
    if (text) onResult(text);
  };
  recognition.onerror = () => {
    onError?.('未检测到麦克风权限或语音输入，已切回文字交互。');
    onEnd();
  };
  recognition.onend = () => onEnd();

  recognition.start();
  return recognition;
}
