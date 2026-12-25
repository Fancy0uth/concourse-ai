export type PartnerLanguage = 'ja' | 'ko' | 'en';
export const partnerTitle = { ja: '日本語', ko: '한국어', en: 'English' };
export const quickPhrase = {
  ja: '車椅子を借りたいです。',
  ko: '휠체어를 빌리고 싶어요.',
  en: 'I need a wheelchair.',
};
const ja: Record<string, string> = {
  Interpreter: '通訳',
  'Language pair': '翻訳する言語',
  Detect: '自動判別',
  Translate: '翻訳',
  'Translating…': '翻訳中…',
  Listening: '聞き取り中',
  'Microphone available': 'マイクを使えます',
  'Enter your sentence': '翻訳したい文を入力',
  Clear: '消去',
  'Edit original': '原文を修正',
  'Speak translation': '訳文を再生',
  'Check the language pair. Use up to 120 characters.': '言語を確認し、120 文字以内で入力してください。',
  'Translation is unavailable. Please try text chat.':
    '翻訳できませんでした。文を短くしてもう一度お試しください。',
  'Voice unavailable. Please type.': '音声は利用できません。文字で入力してください。',
  'Local preview. Check names, times and numbers. Editing mutes the microphone. Switching languages clears captions.':
    '機械翻訳です。地名、時刻、数字をご確認ください。原文を修正するとマイクがオフになります。言語を変えると字幕は消えます。',
};
const ko: Record<string, string> = {
  Interpreter: '통역',
  'Language pair': '번역 언어',
  Detect: '자동 감지',
  Translate: '번역',
  'Translating…': '번역 중…',
  Listening: '듣는 중',
  'Microphone available': '마이크 사용 가능',
  'Enter your sentence': '번역할 문장을 입력하세요',
  Clear: '지우기',
  'Edit original': '원문 수정',
  'Speak translation': '번역 듣기',
  'Check the language pair. Use up to 120 characters.': '언어를 확인하고 120자 이내로 입력하세요.',
  'Translation is unavailable. Please try text chat.': '번역할 수 없습니다. 문장을 줄여 다시 시도하세요.',
  'Voice unavailable. Please type.': '음성을 사용할 수 없습니다. 글로 입력하세요.',
  'Local preview. Check names, times and numbers. Editing mutes the microphone. Switching languages clears captions.':
    '기계 번역입니다. 지명, 시간 및 숫자를 확인하세요. 원문을 수정하면 마이크가 꺼집니다. 언어를 바꾸면 자막이 삭제됩니다.',
};
export function localized(language: PartnerLanguage, key: string) {
  if (language === 'en') return key;
  return (language === 'ja' ? ja : ko)[key] || key;
}
export const consentText = {
  ja: '音声はこのサービスで認識と割り込み検出に使用します。録音は保存しません。会話の文字は個人情報をマスキングして記録する場合があります。いつでもマイクをオフにできます。',
  ko: '음성은 서비스에서 음성 인식과 끼어들기 감지에 사용됩니다. 원본 오디오는 저장하지 않습니다. 개인 정보를 가린 대화 내용은 기록될 수 있습니다. 언제든지 마이크를 끌 수 있습니다.',
  en: 'The service processes your voice to recognize speech and detect interruptions. Audio is not saved. Redacted text may be logged. You can turn the microphone off at any time.',
};
export const micActions = {
  ja: ['話す', 'マイクをオフ', '同意して開始', '文字入力'],
  ko: ['말하기', '마이크 끄기', '동의하고 시작', '글로 입력'],
  en: ['Speak', 'Mic off', 'Agree and start', 'Type instead'],
};
