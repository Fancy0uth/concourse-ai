// Operation in the same UTC+8 business calendar as the workspace schedule.
const digit = (s) => '零一二三四五六七八九'.indexOf(s);
function number(s) {
  if (/^\d+$/.test(s)) return Number(s);
  const m = /^([一二三四五]?)十([一二三四五六七八九]?)$/.exec(s);
  if (m) return (m[1] ? digit(m[1]) : 1) * 10 + (m[2] ? digit(m[2]) : 0);
  return s.length === 1 ? digit(s) : -1;
}

export function preferences(text, now = Date.now()) {
  const input = text.normalize('NFKC').replaceAll('两', '二');
  const days = [...input.matchAll(/大后天|后天|明天|今天/g)];
  const periods = [...input.matchAll(/早上|上午|中午|下午|晚上/g)];
  const hours = [
    ...input.matchAll(
      /([\d零一二三四五六七八九十]+)(?:点钟?|时(?!间)|:)(半|[\d零一二三四五六七八九十]+分?)?/g
    ),
  ];
  // Decline ambiguous or unsupported schedules instead of offering an unrelated time.
  if (
    days.length > 1 ||
    periods.length > 1 ||
    hours.length > 1 ||
    /周[一二三四五六日末天]|星期|礼拜|下周|下月|[年月号日]|刻|之后|之前|以前|以后|左右|或者|[0-9]-[0-9]/.test(
      input
    )
  )
    return null;
  const day = days[0]?.[0],
    period = periods[0]?.[0],
    h = hours[0];
  const date =
    day &&
    new Date(now + 28800000 + ['今天', '明天', '后天', '大后天'].indexOf(day) * 86400000)
      .toISOString()
      .slice(0, 10);
  let hour, min;
  if (h) {
    hour = number(h[1]);
    min = h[2] === '半' ? 30 : h[2] ? number(h[2].replace('分', '')) : 0;
    if (hour < 0 || hour > 23 || min < 0 || min > 59 || h[0].endsWith(':')) return null;
    if (period === '下午' || period === '晚上' || period === '中午') {
      if (hour > 0 && hour < 12) hour += 12;
    }
  }
  return { date, period, hour, min };
}
function matches(label, pref) {
  const m = / · (\d{4}-\d\d-\d\d) (\d\d):(\d\d)$/.exec(label);
  if (!m || (pref.date && pref.date !== m[1])) return false;
  const hour = Number(m[2]);
  if (pref.hour != null && (hour !== pref.hour || pref.min !== Number(m[3]))) return false;
  switch (pref.period) {
    case '早上':
    case '上午':
      return hour < 12;
    case '中午':
      return hour >= 11 && hour < 14;
    case '下午':
      return hour >= 12 && hour < 18;
    case '晚上':
      return hour >= 18;
    default:
      return true;
  }
}
export function selectSlot(slots, text, state, step) {
  const pref = step ? state.timeFilter || {} : preferences(text);
  if (!pref) return { error: '请只说一个明确时段，例如明天下午，或按一查看全部排班。' };
  const choices = slots.filter((slot) => matches(slot, pref));
  if (!choices.length) return { error: '该时段当前没有空位。按一查其他时段，按零转人工。' };
  const index = choices.indexOf(state.slot);
  if (step && (index < 0 || !state.slotUntil || state.slotUntil <= Date.now()))
    return { error: '上次报出的时段已失效，按一重新查询。' };
  const n = step ? index + step : 0;
  const slot = choices[n];
  if (!slot) return { error: '没有更多符合条件的时段，按一查看全部或按零转人工。' };
  return { slot, pref, next: n + 1 < choices.length, prev: n > 0 };
}
export function clearOffer(state) {
  delete state.slot;
  delete state.slotUntil;
  delete state.timeFilter;
}
