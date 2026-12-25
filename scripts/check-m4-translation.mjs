// Pilot prompts. Keep reference facts fixed, report all outputs including refusals.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startSelector } from './selector.mjs';
import { interpretRequest, checkedTranslation } from '../server/interpreter.mjs';
import assert from 'node:assert/strict';

const examples = [
  ['ja', '去 C7 登机口要几分钟？', /C7.*分/i],
  ['ja', '我把一把蓝色的伞落在商店了。', /青.*傘|ブルー.*傘/],
  ['ja', '请帮我找最近的卫生间。', /トイレ/],
  ['ja', '这双鞋有别的颜色吗？', /色|カラー/],
  ['ja', '这个展览几点结束？', /終|閉/],
  ['ja', '子供用の椅子はありますか？', /(?:儿童|孩子|小孩).*椅/],
  ['ja', '出口は左ですか、右ですか？', /左.*右/],
  ['ja', '赤い財布を拾いました。', /(?:红|赤).*钱包/],
  ['ja', 'このレストランの予約を変更したいです。', /(?:预订|预约|订位)/],
  ['ja', 'エスカレーターは使えません。', /(?=.*(?:扶梯|手扶电梯))(?=.*(?:无法|不能|不可|停用|用不了))/],
  ['ko', '我要去 3 楼的书店。', /3.*서점/],
  ['ko', '下一班车几点出发？', /출발|떠나/],
  ['ko', '请用现金支付。', /현금/],
  ['ko', '这件外套可以试穿吗？', /입어|착용|입을/],
  ['ko', '请帮忙叫一辆出租车。', /택시/],
  ['ko', '분실물 센터는 문을 열었나요?', /失物/],
  ['ko', '가족과 함께 앉고 싶어요.', /家人|家庭/],
  ['ko', '이 가방은 너무 무거워요.', /重/],
  ['ko', '선물 포장을 할 수 있나요?', /包装|包裹/],
  ['ko', '여기서 사진을 찍어도 되나요?', /照片|摄影|拍照/],
];
// Independent venue prompts. Keep separate from the development set.
const venue = [
  ['ja', '去 B12 登机口请左转。', /(?=.*B12)(?=.*左)(?=.*(?:搭乗|ゲート))/i],
  ['ja', '请在出口右边等我。', /(?=.*右)(?=.*出口)(?=.*待)/],
  ['ja', '请乘电梯去 2 楼。', /(?=.*エレベータ)(?=.*2階)/],
  ['ja', '1 楼的扶梯停用了。', /(?=.*エスカレータ)(?=.*1階)(?=.*(?:休|停|止|禁止|使え|利用でき))/],
  ['ja', '車椅子を借りたいです。', /轮椅/],
  ['ja', 'この荷物を預けてもいいですか？', /(?=.*(?:寄存|存放|保管))(?=.*(?:行李|包裹))/],
  ['ja', '左側の入口を使ってください。', /(?=.*左)(?=.*入口)/],
  ['ja', 'エレベーターは故障しています。', /(?=.*(?:直梯|电梯))(?=.*(?:故障|坏|无法|检修))/],
  ['ko', '去 5 楼请坐电梯。', /(?=.*(?:엘리베이터|승강기))(?=.*5층)/],
  ['ko', '在入口处向右转。', /(?=.*입구)(?=.*(?:오른|우회전|우측))/],
  ['ko', '行李可以寄存到晚上吗？', /(?=.*(?:저녁|밤))(?=.*(?:보관|맡))/],
  ['ko', '请到服务台领取雨伞。', /(?=.*우산)(?=.*(?:데스크|안내|고객센터))/],
  ['ko', '왼쪽 출구는 닫혔어요.', /(?=.*左)(?=.*出口)(?=.*关)/],
  ['ko', '휠체어를 어디서 빌릴 수 있나요?', /(?=.*轮椅)(?=.*(?:借|租))/],
  ['ko', '에스컬레이터를 타고 내려가세요.', /(?=.*(?:扶梯|手扶电梯))(?=.*下)/],
  ['ko', '다음 기차는 18:30에 출발합니다.', /(?=.*18:30)(?=.*(?:发车|出发|开))/],
];
const fake = (content) => ({ choices: [{ finish_reason: 'stop', message: { content } }] });
const disabled = interpretRequest('エスカレーターは使えません。', 'ja', 'ja');
assert.throws(() => checkedTranslation(disabled, fake('电梯无法使用。')));
assert.throws(() => checkedTranslation(disabled, fake('扶梯可以使用。')));
assert.equal(checkedTranslation(disabled, fake('扶梯无法使用。')).target, 'zh');
assert.throws(() =>
  checkedTranslation(interpretRequest('出口在左边。', 'zh', 'ko'), fake('출구는 오른쪽에 있습니다.'))
);
assert.throws(() =>
  checkedTranslation(interpretRequest('入口在右边。', 'zh', 'ja'), fake('出口は右側です。'))
);
const timeQuestion = interpretRequest('送货需要几天？', 'zh', 'ja');
assert.equal(
  checkedTranslation(timeQuestion, fake('配達には何日かかますか？')).text,
  '配達には何日かかりますか？'
);
assert.equal(
  checkedTranslation(timeQuestion, fake('配達には何日かかりますか？')).text,
  '配達には何日かかりますか？'
);
const engine = await startSelector({ required: true, interpret: true });
const rows = [];
const corpus = examples.concat(venue);
try {
  for (const [pair, prompt, check] of corpus) {
    const request = interpretRequest(prompt, 'auto', pair);
    assert.ok(request);
    const start = performance.now();
    const result = await engine.translate(request);
    const ms = Math.round(performance.now() - start);
    const text = result?.text || '';
    const row = {
      prompt,
      set: rows.length < examples.length ? 'development' : 'venue',
      source: request.source,
      target: request.target,
      text,
      ms,
      containsAnchor: check.test(text.replaceAll(' ', '')),
    };
    rows.push(row);
    console.log(row.containsAnchor ? '✓' : '?', ms, prompt, text);
  }
} finally {
  await engine.close();
}
const seq = rows.map((r) => r.ms).sort((a, b) => a - b);
const report = {
  model: engine.name,
  device: engine.device,
  warmupMs: engine.warmupMs,
  time: new Date().toISOString(),
  rows,
  returned: rows.filter((x) => x.text).length,
  anchors: rows.filter((x) => x.containsAnchor).length,
  groups: Object.fromEntries(
    ['development', 'venue'].map((set) => {
      const selected = rows.filter((r) => r.set === set);
      const times = selected.map((r) => r.ms).sort((a, b) => a - b);
      return [
        set,
        {
          count: selected.length,
          returned: selected.filter((r) => r.text).length,
          anchors: selected.filter((r) => r.containsAnchor).length,
          p50: times[Math.ceil(times.length * 0.5) - 1],
          p95: times[Math.ceil(times.length * 0.95) - 1],
        },
      ];
    })
  ),
  p50: seq[Math.ceil(seq.length * 0.5) - 1],
  p95: seq[Math.ceil(seq.length * 0.95) - 1],
};
console.log(
  'Count',
  corpus.length,
  'returned',
  report.returned,
  'anchor only',
  report.anchors,
  'p50',
  report.p50,
  'p95',
  report.p95
);
if (process.env.LIVEX_EVIDENCE) {
  await mkdir(process.env.LIVEX_EVIDENCE, { recursive: true });
  await writeFile(join(process.env.LIVEX_EVIDENCE, 'translation.json'), JSON.stringify(report, null, 2));
}
assert.ok(report.groups.development.anchors >= 16, 'Too many missed development references');
assert.ok(report.groups.venue.anchors >= 10, 'Check the venue terms');
console.log(report.groups);
