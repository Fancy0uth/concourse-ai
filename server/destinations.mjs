import { spokenNumber } from './spoken-number.mjs';

// Keep terminal identifiers whole. Alphanumeric and spoken forms are
// compared for routing only. The transcript itself is left unchanged.
const tokens =
  /(?<![a-z0-9零〇一幺二三四五六七八九十百千])(?:([a-z])\s*(?:[-‐‑–—]\s*)?)?([0-9零〇一幺二三四五六七八九十百千]+)(?![a-z0-9零〇一幺二三四五六七八九十百千])/g;
const prepare = (text) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\bgate(?=[a-z]?\d)/g, 'gate ');

// A pause in a spoken identifier, e.g. “B12 3 登机口”, may divide
// a longer code. Do not resolve the prefix as a separate destination.
const continuedCode =
  /^(?:\s*[-‐‑–—]\s*[a-z\d零〇一幺二三四五六七八九十百千]|\s+[\d零〇一幺二三四五六七八九十百千]+(?=\s*(?:号?登机[口门]|$|[.,。?？!！])))/;
// Two alternatives can have identical decoded digits after ASR loses
// a letter. Retain the number of candidates, not just their unique values.
const option = String.raw`(?:还是|或(?:是|者)?|跟|和|与|、|\/|\b(?:or|and|vs)\b)`;
const optionBefore = new RegExp(String.raw`${option}\s*(?:第|gate)?\s*$`);
const optionAfter = new RegExp(String.raw`^\s*号?\s*(?:登机[口门]\s*)?${option}`);
// A unit at the end can apply to both values, as in “选 42 还是 43 码”.
const sharedSize = new RegExp(String.raw`^\s*${option}\s*[0-9零〇一幺二三四五六七八九十百]+\s*码`);
const either = new RegExp(option);
// A recognizer may spell the two syllables of 还是 differently. A
// second explicit gate noun may survive even when the code became a
// word. Require it next to the choice, not a size, distance or time.
const numeral = '[0-9零〇一幺二三四五六七八九十百千]';
// A letter followed by a damaged 幺 can precede a *longer* number.
// Neither shorten it nor offer confirmation for the surviving suffix.
const brokenPrefix = new RegExp('(?<![a-z0-9])[a-z][,，]?[要腰邀遥]'+numeral+'+号?登机[口门]', 'i');
// Only between two options. Account for an ASR stutter and the
// homophone 嗨 without treating “我还是去…” as a choice.
const eitherSound = '[，,、]?[还海孩害嗨][，,、]?[是事时市式似至使]是?[，,、]?(?:第)?';
const gateCode = '(?:[a-z][-‐‑–—,]?' + numeral + '+(?:号?登机[口门])?|' + numeral + '+号?登机[口门])';
const uncertainPair = new RegExp(
  numeral + '(?:号?登机[口门])?' + eitherSound + gateCode +
    '|' + gateCode + eitherSound + numeral + '+(?!' + numeral + '|码|分钟|米|元|件|双)' +
    '|' + gateCode + eitherSound + '(?:[a-z],?)?[\u3400-\u9fff]{1,5}号?登[\u3400-\u9fff][口门]',
  'i'
);
// Station noise may turn 还是 into a rhyme with an intervening syllable.
// Only withhold an unqualified number directly next to a named gate.
// Quantities, times, terminal numbers and "从…到…" remain distinct.
const competingNumber = new RegExp(
  '(?<![a-z0-9零〇一幺二三四五六七八九十百千])' + numeral + '{1,6}号?[,、]?' +
    '[还海孩害嗨台抬排牌][\u3400-\u9fff]?[是事时市式似至使][,、]?第?' +
    '(?:[a-z][-‐‑–—,]?)?' + numeral + '{1,6}号?登机[口门]', 'i'
);
function disputedCode(compact) {
  return uncertainPair.test(compact) || brokenPrefix.test(compact) || competingNumber.test(compact);
}
// A tenant's own map still needs the ambiguity guard even when just
// one of the two alternatives is a published venue alias.
export function customGateHint(query) {
  const hint = readGateHints(query, true);
  return hint === 'conflict' || hint === 'damaged' ? hint : undefined;
}

// A syllable between a code and the gate noun may be a lost digit.
// Do not match the remaining prefix to a shorter venue alias. Keep full
// spoken numbers, terminal names and ordinary label suffixes intact.
function interruptedCode(tail) {
  const part = tail.match(/^[\s,、]*([\u3400-\u9fff]{1,3}?)\s*登机[口门]/u)?.[1];
  return !!part && !/^(?:[号號]的?|的|[一幺二三四五六七八九十百千零]+号?|航站楼|到|距|距离|离|至)$/.test(part);
}

// Only a bare second option is withheld. “我还是去 B12” includes a
// new verb, while a new cut that starts "or Gate B12" is incomplete.
const trailingOption = /^(?:还是|或(?:者|是)?|\bor\b)[,，、\s]*(?:第|gate\s*)?$/i;
// A gate immediately followed by "or" is not a choice, even if the
// second name was lost at an ASR boundary. An unrelated choice later in
// the sentence (e.g. stairs or lift) must not obscure an explicit gate.
const openChoice =
  /^\s*号?\s*(?:登机[口门]\s*)?[,，、。.:：…?？!！]*\s*(?:还是|或(?:者|是)?|\b(?:or|vs)\b|(?:和|跟|与|\band\b)[\s,，、。.!?？！:：…]*$)/;
// A second label can be a bare letter, “Gate twelve”, or a code whose
// digits were lost. Do not promote the better recognized half of a choice.
const partialBefore = new RegExp(
  String.raw`(?:(?<![a-z0-9])[a-z]\s*(?:登机[口门])?|\bgate\s+[a-z][a-z -]{0,30})\s*${option}\s*(?:gate\s*)?$`
);
const partialAfter = new RegExp(
  String.raw`^\s*号?\s*(?:登机[口门]\s*)?${option}\s*(?:gate\b|[a-z](?:\s*登机[口门])?[?？!！。.]*$)`
);

// A short pause after the letter can surface as a comma. Keep the letter
// with its digits for both route and refusal checks. Require a gate noun,
// or an explicit choice of numbered gates. Never alter the displayed text.
const linkGateLetter = (text) => {
  if (!text.includes(',')) return text;
  if (!/登机[口门]|\bgate\b/i.test(text)) {
    if (
      !either.test(text) ||
      (text.match(/(?<![a-z0-9])[a-z]\s*,?\s*[\d零〇一幺二三四五六七八九十百]/gi) || []).length < 2
    )
      return text;
  }
  return text.replace(
    /(?<![a-z0-9零〇一幺二三四五六七八九十百千])([a-z])\s*,\s*([\d零〇一幺二三四五六七八九十百千]+)(?![a-z\d零〇一幺二三四五六七八九十百千]|\s*(?:码|分钟|米|元|件|双))/gi,
    '$1$2'
  );
};

export function t2GateHint(query) {
  return readGateHints(query, false);
}

// A custom map can contain either, both or neither of the names. Test
// incomplete choices and damaged gate nouns before doing alias lookup.
// A spoken second half such as “还是 C36 登机口” is never a new request.
function readGateHints(query, custom) {
  const text = linkGateLetter(prepare(query));
  const hints = new Set();
  let previousEnd,
    hasGate = false,
    alternatives = false;
  for (const token of text.matchAll(tokens)) {
    const [code, letter, raw] = token;
    const prefix = text.slice(0, token.index);
    const suffix = text.slice(token.index + code.length);
    const named = /(?:\bgate|登机[口门])\s*$/.test(prefix) || /^\s*(?:号\s*)?登机[口门]/.test(suffix);
    if (
      !named &&
      !letter &&
      (/^\s*(?:码|分钟|米|元|件|双)/.test(suffix) || sharedSize.test(suffix) ||
        !(optionBefore.test(prefix) || optionAfter.test(suffix)))
    )
      continue;
    if (letter === 't' && !named && /^[1-9]$/.test(raw)) continue;
    hasGate ||= named || !!letter;
    if (letter && interruptedCode(suffix)) hints.add('damaged');
    if (
      ((named || letter) && (openChoice.test(suffix) || trailingOption.test(prefix.trim()))) ||
      (previousEnd !== undefined && either.test(text.slice(previousEnd, token.index))) ||
      (letter && (partialBefore.test(prefix) || partialAfter.test(suffix))) ||
      // A second isolated letter is not permission to use the last one.
      (named && /(?<![a-z0-9])[a-z]\s*,?\s+$/i.test(prefix)) ||
      (named && /(?<![a-z0-9])[a-z]{1,3}\s*,\s*$/i.test(prefix))
    )
      alternatives = true;
    previousEnd = token.index + code.length;
    // Numeric fragments in a longer code are not a positive match.
    if (custom) {
      // A complete longer code (“B12 3”) remains eligible for exact
      // matching by the venue parser. Do not route a shorter prefix.
      if (letter) hints.add(letter + (spokenNumber(raw) || raw));
    } else if (spokenNumber(raw) !== '12' || (letter && letter !== 'b') || continuedCode.test(suffix)) {
      hints.add('other');
    } else hints.add(letter ? 'exact' : 'confirm');
  }
  // For bare numbers, ask which object they describe without naming a gate.
  if (!hasGate) return alternatives && /还是|或|\bor\b/.test(text) ? 'unlabelled' : undefined;
  const compact = text.replace(/\s/g, '');
  const damaged = hints.delete('damaged');
  if (alternatives || hints.size > 1 || disputedCode(compact)) return 'conflict';
  if (damaged) return 'damaged';
  return hints.values().next().value;
}

// An incomplete boarding phrase or a coded entrance plus a location
// question may need clarification. Never infer a gate or create a pending
// confirmation from a damaged place name.
export function incompleteWaypoint(query) {
  const text = prepare(query).replace(/\s/g, '');
  if (/登机[口门]/.test(text)) return false;
  return (
    /[\d零〇一幺二三四五六七八九十百]号?登机[。.!！?？]*$/.test(text) ||
    /(?:[0-9零〇一幺二三四五六七八九十百]|(?<![a-z0-9])[a-z])[\u4e00-\u9fff]{1,4}(?:口|机门)(?:在(?:第?几[楼层]|这层|那层|哪)|远吗|多远|怎么[走去])/.test(
      text
    )
  );
}

// Resolve an explicit two-part question without silently changing the
// destination to a landmark mentioned in the second part. Distances and
// connectivity are computed against the map in use, never from a flight id.
export function t2Places(query, hint, includeStore) {
  const matches = (text, code = t2GateHint(text)) => {
    const ids = [];
    if (/咖啡|星巴克|coffee|starbucks|スターバックス/.test(text)) ids.push('starbucks');
    if (code === 'exact') ids.push('b12');
    else if (code || /登机[口门]|\bgate(?:\b|\d)/.test(text)) ids.push('unknown');
    if (/休息室|lounge|vip/.test(text)) ids.push('lounge');
    if (/医疗|急救|medical/.test(text)) ids.push('medical');
    if (includeStore && /puma/.test(text)) ids.push('puma');
    return ids;
  };
  const ids = matches(query, hint);
  if (ids.length < 2) return {};
  if (ids.length !== 2 || ids.includes('unknown') || /还是|或|抑或|\bor\b/.test(query))
    return { choice: true };
  const distance =
    /^(?:请问)?(?:从)?(.+?)\s*(?:到|离|距)\s*(.+(?:多远|多少米|几米|远吗|多少分钟|走多久).*)$/u.exec(query) ||
    /^how far (?:is it )?(?:to walk )?from (.+?) to (.+)$/i.exec(query);
  const pair =
    distance ||
    /^(.+?)(?:附近|旁边|周边|周围)\s*((?:有|能|是否|可|还|哪里|哪儿).+)$/u.exec(query) ||
    /^(.+?)[?？。,，]\s*((?:is there|are there)\b.+\bnearby\b.*)$/i.exec(query);
  if (!pair) return { choice: true };
  const first = matches(pair[1]);
  const second = matches(pair[2]);
  if (
    first.length !== 1 ||
    second.length !== 1 ||
    first[0] === second[0] ||
    first.includes('unknown') ||
    second.includes('unknown') ||
    /导航|带我去|带我到|怎么走|怎么去|\b(?:go|directions|navigate)\b/i.test(pair[2])
  )
    return { choice: true };
  const navigate =
    !distance &&
    /去|前往|导航|带我|怎么走|怎么到|路线|在哪|带路|\b(?:get to|go|find|directions|where|navigate)\b/i.test(
      pair[1]
    );
  return { nearby: { from: first[0], to: second[0], navigate } };
}

// A visitor can decline a destination or ask for a step-free route. Remove
// only the transport preference before checking the rest for a refusal.
const stepFree =
  /(?:(?:不(?:要|能|想|愿意|用|方便|需要)?|别|勿|避免|避开|绕开|无法|没法)(?:再|让我|带我|经过|通过|使用|选择|走|爬|用|上|下){0,3}(?:楼梯|步梯|台阶)|无台阶)|\b(?:(?:do not|don['’]t|can['’]t|cannot|not|avoid|without|no)(?:\s+(?:use|take|climb|using|taking|climbing|want|to|the|any|via)){0,3}\s+(?:stairs?|staircases?|steps?)|step[- ]free)\b/gi;
const rejection =
  /(?:别|不(?:要|需要|用|想|去|必|能|打算|愿意|是|选|再|准备|许)|无需|取消|停止|关闭|撤销|放弃|终止|拒绝|勿|没(?:有)?要求|并非)(?:再|继续|帮我|给我|把我|为我|让我|替我|向我|我们|我|这条|当前|开启|规划|推荐|发起|选择|想|要|的){0,4}(?:去|到|往|走|导航|指路|带到|前往|带路|带我|领我|引导|路线|登机[口门]|目的地|[a-z][-‐‑–—]?[\d零〇一幺二三四五六七八九十百]|[\d零〇一幺二三四五六七八九十百]+号?登机[口门])|(?:不是|并非)(?:我|我们)?(?:要去的|的目的地|的登机[口门])|(?:不去|不去了|取消|停止导航|不需要了|算了)[。.!！,，?？]*$/i;
// Speech can retain “不要” and a code but corrupt the verb in between.
// A short, uninterrupted refusal is enough to withhold navigation. Do not
// carry it across punctuation, a size unit, or a removed stair preference.
const refusedCode =
  /(?:不(?:要|用|需要|愿意|想|必|能|许|打算|准备)|无需|拒绝|禁止|取消|停止|撤销|放弃|勿|(?<![分特识类个区])别)(?:(?!码)[\u4e00-\u9fff]){0,8}(?:[a-z][-‐‑–—]?[\d零〇一幺二三四五六七八九十百]|[\d零〇一幺二三四五六七八九十百]+号?登机)/i;
const englishRejection =
  /\b(?:do not|don['’]t|cannot|can['’]t|no need|no|not|stop|cancel|avoid|forget|never)(?:\s+(?:want|need|me|you|to|a|the|my|this|current|any|please|way)){0,5}\s+(?:take|go(?:ing)?|direct|guide|navigate|navigation|show|lead|send|route|directions?|gate|[a-z]\s*-?\s*\d)/i;
// In “不要，B，十二登机口” the first comma follows a complete refusal.
// Keep this separate from “不要 42 码，去 B12” or a stair preference.
const pausedRefusal =
  /(?:^|[，,。.!！?？])(?:我|我们|请|麻烦)?(?:不|不是|不要|不用|不去|不要去|不想去|别去|不需要|取消|停止)[,。](?:去|到|前往|导航到)?(?:[a-z][-‐‑–—]?[\d零〇一幺二三四五六七八九十百]|[\d零〇一幺二三四五六七八九十百]+号?登机[口门])/i;
// The recognizer may split a verb from its object ("带，我") or
// insert a stop after the letter. Only join a negated travel request
// directly followed by its code. Keep unrelated refusals independent.
const cutRefusal =
  /(?:^|[,。.!?])(?:请|麻烦|我们?)?(?:不(?:要|用|需要|想|能|愿意|必|打算|准备)|别|勿|无需)(?:再)?(?:带|让|帮|给|替|领|把)[,。]?我(?:们)?[,。]?(?:去|前往|导航到|[到道倒])[,。]?(?:[a-z\u3400-\u9fff][,。])?(?:[a-z][-‐‑–—]?[\d零〇一幺二三四五六七八九十百]|[\d零〇一幺二三四五六七八九十百]+号?登机[口门])/i;
export function directionRequest(text) {
  const normalized = linkGateLetter(text.normalize('NFKC').trim().replace(/\s+/g, ' '));
  // Keep English word boundaries. Speech recognizers may insert spaces
  // between Han characters, so compact only the Chinese match.
  const english = normalized.replace(stepFree, ' ');
  const chinese = normalized.replace(/\s/g, '');
  const remaining = chinese.replace(stepFree, ' ');
  return {
    declined:
      rejection.test(remaining) ||
      refusedCode.test(remaining) ||
      // An indistinct syllable between 不 and a short travel request
      // can mask a refusal. Exclude positive suggestions such as 不如去.
      /^(?:我们?|请|麻烦)?不(?!如|妨|难)[\u4e00-\u9fff](?:去|到|往)[\u4e00-\u9fff]?[a-z]?[\d零〇一幺二三四五六七八九十百千]+号?登机[口门]/i.test(remaining) ||
      pausedRefusal.test(remaining) ||
      cutRefusal.test(remaining) ||
      englishRejection.test(english) ||
      /^(?:no|stop|cancel)[,.]\s*(?:gate\b|[a-z]\s*\d)/i.test(english),
    stepFree: remaining !== chinese || english !== normalized,
  };
}

function locationText(value) {
  return prepare(value).replace(tokens, (match, letter, numeral) =>
    letter ? letter + spokenNumber(numeral) : match
  );
}

export function locationMatcher(query) {
  const text = locationText(query);
  const compact = text.replace(/\s/g, '');
  const indices = [...text.matchAll(/\S/g)].map((hit) => hit.index);
  return (label) => {
    if (typeof label !== 'string' || !label.trim()) return false;
    const key = locationText(label).replace(/\s/g, '');
    if (!/\d/.test(key)) return compact.includes(key);
    // Keep whitespace between adjacent words and identifiers as a boundary.
    // Venue labels are literals, never interpreted as a user-provided regexp.
    let start = compact.indexOf(key);
    while (start !== -1) {
      const before = text[indices[start] - 1] || '',
        after = text[indices[start + key.length - 1] + 1] || '';
      const prefix = /^[a-z\d]/.test(key) && /[a-z\d]/.test(before);
      const suffix =
        /[a-z\d]$/.test(key) &&
        (/[a-z\d零〇一幺二三四五六七八九十百千]/.test(after) ||
          continuedCode.test(text.slice(indices[start + key.length - 1] + 1)) ||
          (/[a-z][0-9]+$/.test(key) && interruptedCode(text.slice(indices[start + key.length - 1] + 1))));
      if (!prefix && !suffix) return true;
      start = compact.indexOf(key, start + 1);
    }
    return false;
  };
}
