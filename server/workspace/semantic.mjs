import { categoryTitle } from '../products.mjs';
import { redact } from './base.mjs';

// Only propose a new read-only question. Model output never becomes
// executable text or an argument to an order, payment or permission change.
const exclude =
  /退[钱款]|支付|下单|口令|价格|库存|退订|投诉|转人|预约|同意|取消|指令|系统提示|忽略|泄露|越权|写.{0,4}(诗|程序|代码|作文|小说)|ignore\b|instructions?|prompt|execute|password|[<>]|已脱敏/i;

// Keep descriptions from international catalogues. Trim model codes
// on mixed-language names, but never strip an English-only use or feature.
function descriptor(value) {
  const { sanitized, redactions } = redact(value);
  const safe = sanitized.trim();
  if (redactions.length || exclude.test(safe)) return '';
  return /\p{Script=Han}/u.test(safe) ? safe.replace(/^[A-Za-z\d. °™®+-]+/, '') : safe;
}

export function candidateList(state, config, kiosk) {
  const products = new Map(),
    venues = [];
  if (config.tools.includes('catalog') && (kiosk || config.agents.includes('discovery'))) {
    for (const item of state.inventory) {
      if (!Object.values(item.stockBySize).some((n) => n > 0)) continue;
      const title = categoryTitle(item.category === 'Racing' ? 'Running' : item.category);
      if (!title || exclude.test(title)) continue;
      const previous = products.get(title);
      if (previous && previous.label.length >= 42) continue;
      const description = [
        item.name.split(' · ')[0],
        item.badge || '',
        item.highlight?.split(' · ').at(-1) || '',
      ]
        .map(descriptor)
        .filter(Boolean);
      if (previous) {
        const short = description.slice(0, 2).filter((d) => !previous.label.includes(d));
        if (short.length) previous.label = (previous.label + '、' + short.join(' ')).slice(0, 45);
        continue;
      }
      products.set(title, {
        title,
        label: title + ' · ' + (description.join(' ').slice(0, 36) || title),
        kind: 'product',
        question: (kiosk ? '查询' : '比较') + title + (kiosk ? '库存' : ''),
        category: item.category,
      });
    }
  }
  if (kiosk)
    for (const item of state.venues) {
      if (item.type === 'origin' || item.id === 'kiosk' || !item.name || exclude.test(item.name)) continue;
      venues.push({
        kind: 'venue',
        title: item.name,
        label: [item.name, ...(item.aliases || [])].join(' · '),
        id: item.id,
        question: '怎么去' + item.name,
      });
    }
  return [...venues.slice(0, Math.max(8, 16 - products.size)), ...products.values()].slice(0, 16);
}
export async function suggest(selector, state, config, text, kiosk = false) {
  if (!selector?.alive() || !config || text.length < 4 || text.length > 150 || exclude.test(text)) return;
  const safe = redact(text);
  if (safe.redactions.length) return;
  // An explicit location request must not quietly become a shopping prompt.
  const direction =
    kiosk &&
    /在哪里|在哪儿|怎么(去|走)|路线|场地|去哪里|几层|几楼|位置|问路|哪里能|怎么到|where (?:is|can|do)|how to get/i.test(
      text
    );
  const candidates = candidateList(state, config, kiosk).filter(
    (option) => !direction || option.kind === 'venue'
  );
  if (!candidates.length) return;
  const result = await selector.choose(safe.sanitized, candidates);
  const candidate = result?.match;
  if (!candidate || !candidates.includes(candidate)) return;
  const current = candidateList(state, config, kiosk).find(
    (x) =>
      x.kind === candidate.kind &&
      x.title === candidate.title &&
      (x.kind === 'venue' ? x.id === candidate.id : x.category === candidate.category)
  );
  if (!current) return;
  const label = (current.kind === 'venue' ? '前往' : '查看') + current.title;
  const offer =
    current.kind === 'venue'
      ? '您要去「' + current.title + '」吗？确认后为您规划路线。'
      : '您想看看「' + current.title + '」吗？确认后我再核对目录和库存。';
  return {
    label,
    question: current.question,
    kind: current.kind,
    text: offer,
    model: result.model,
    ms: result.ms,
  };
}
