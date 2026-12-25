// Do not change a transcript. Resolve an exact, isolated spoken numeral
// only inside a recognisable location or retail size expression.
const digits = (text) =>
  text.replace(/[零〇一幺二三四五六七八九]/g, (c) => '001123456789'['零〇一幺二三四五六七八九'.indexOf(c)]);

export function spokenNumber(raw) {
  const s = digits(raw);
  if (/^\d+$/.test(s)) return s;
  const tens = /^([1-9]?)十([1-9]?)$/.exec(s);
  if (tens) return (tens[1] || '1') + (tens[2] || '0');
  const hundreds = /^([1-9])百(?:0([1-9])|([1-9])十([1-9])?)?$/.exec(s);
  if (hundreds) return hundreds[1] + (hundreds[3] || '0') + (hundreds[2] || hundreds[4] || '0');
  return raw;
}
