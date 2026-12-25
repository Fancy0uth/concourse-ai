import { askedSize, branchAnswer } from '../server/products.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDefaultState } from '../server/seed.mjs';
import { installVisits, resolveTasks } from '../server/visits.mjs';
import { createKnowledge } from '../server/knowledge.mjs';
import { redact } from '../server/workspace/privacy.mjs';
import { graph, relevantLocation } from '../server/wayfinding.mjs';
import { plan } from '../src/lib/publicRoute.mjs';
import { directionRequest } from '../server/destinations.mjs';

const state = createDefaultState();
for (const text of [
  '我不要去比，一二登机口。',
  '我不要去鼻，1二登机口。',
  '我不要去避，12登机口。',
  '我们不想去Ｂ 12',
  '请别带我去 B12',
  '我不要去，星巴克。',
  '别带我逗比，一2号登机口。',
]) {
  const view = { language: 'zh-CN', activeProducts: [state.inventory[0]], selectedSize: '43',
    activeRouteId: 'medical', confirmTarget: 'b12' };
  assert.match(resolveTasks(state, view, text).reply, /没有开启新路线/, text);
  assert.equal(view.confirmTarget, undefined, text);
  resolveTasks(state, view, '是的');
  assert.equal(view.activeRouteId, 'medical', text);
  assert.equal(view.selectedSize, '43', text);
}
const simulate = (message) => {
  const session = { language: 'zh-CN', activeProducts: [], activeRouteId: 'starbucks' };
  resolveTasks(state, session, message);
  return session.activeRouteId === 'b12' ? 'direct' : session.confirmTarget ? 'confirm' : 'retained';
};
// A purchase refusal belongs to the sales guard even when the user
// also names a destination. Keep the two decisions independently tested.
const mixedRefusal = '不用帮我买鞋，我还是去B12登机口。';
assert.equal(directionRequest(mixedRefusal).declined, false);
const lastItem = { language: 'zh-CN', activeProducts: [state.inventory[0]], selectedSize: '43',
  activeRouteId: 'medical', confirmTarget: 'b12' };
const rejectedSale = resolveTasks(state, lastItem, mixedRefusal);
assert.match(rejectedSale.reply, /没有提交购买请求/);
assert.equal(rejectedSale.inventory, false);
assert.equal(lastItem.activeRouteId, 'medical');
assert.equal(lastItem.selectedSize, '43');
assert.equal(lastItem.confirmTarget, undefined);
assert.deepEqual(lastItem.activeProducts, [state.inventory[0]]);
resolveTasks(state, lastItem, '我还是去B12登机口。');
assert.equal(lastItem.activeRouteId, 'b12');
// A pause suggested by the kiosk can be rendered as a comma. Vary
// every letter, digit format and pause, preserving both of the user's tasks.
for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
  for (const number of ['12', '一二', '十二']) {
    for (const pause of [', ', '，']) {
      const label = letter + pause + number;
      for (const [question, expected] of [
        [label + '登机口怎么走？', letter === 'B' ? 'direct' : 'retained'],
        ['不要去' + label + '登机口', 'retained'],
        [label + '还是B，十二登机口', 'retained'],
        ['B，十二，还是' + label + '号登机口', 'retained'],
      ]) {
        assert.equal(simulate(question), expected, question);
        const visit = {
          language: 'zh-CN',
          activeProducts: [state.inventory[0]],
          selectedSize: '43',
          activeRouteId: 'medical',
        };
        const reply = resolveTasks(state, visit, question);
        assert(!reply.inventory && visit.selectedSize === '43' && !visit.confirmTarget, question);
        assert.equal(visit.activeRouteId, expected === 'direct' ? 'b12' : 'medical', question);
      }
    }
  }
}
for (const code of [
  'A12',
  'A 12',
  'A-12',
  '12A',
  'B123',
  'B12幺',
  'B，二',
  'B，零二',
  'A，一二',
  'B，一二三',
  'B幺二三',
  'B-123',
  'B112',
  '112',
  'B12-3',
  'B1二三',
  '一百一十二',
  'C三十六',
  'Ｂ１２３',
])
  assert.equal(simulate(code + '登机口怎么去？'), 'retained', code);
for (const msg of [
  'B12 还是 A12？',
  'A，一二，还是 B，一二登机口？',
  'A，12，和 B，12 登机口',
  'A，12，B，12 登机口',
  'B，12，还是 A，12',
  'B12 还是 A，12',
  'A，12，还是 B12',
  '不，B，12登机口',
  '不要，B，十二登机口',
  '我不要，B，12登机口',
  '请不要，B，12登机口',
  'AB，12 登机口',
  'A B，12 登机口',
  'A，B，12 登机口',
  'A， B，12 登机口',
  '取消，B，幺二登机口',
  '不去，B12',
  'No, Gate B, 12',
  'Gate A, 12, Gate B, 12',
  'B，一二还是 A，一二登机口',
  '我不要去B，一二登机口',
  '不要找航道 B，12 登机口',
  '不去 B，十二号登机门',
  '不要去B，一二，去 A，一二登机口',
  'Gate A, 12 or Gate B, 12',
  'Not Gate B, 12',
  'B，一二三号登机口',
  'B，一二 3登机口',
  'B，一二 3 号登机口',
  'GATE A, 12',
  'A12 B12',
  'Gate B12, C12',
  'B12 A 12',
  'B12   3登机口',
  'B12 - 3 登机口',
  'B12 - 三',
  'B12 登机口，A十二',
  'A12 或 B12 登机口',
  'B12 / C12',
  'Gate B12 or A12?',
  'B12登记口还是A12登机口？',
  '是12还至B12登机口。',
  '事实，2孩是B12登机口。',
  '22嗨是B12登机口径一点。',
  '应该是12，还是是B12登机口。',
  '应该是十二还是，B12登机口。',
  '请问第17号还是，B12登机口？',
  '至12还至B12登极口。',
  '十二还似B一二',
  'B12还市三十',
  'B十二海是十三号登机门',
  '我要去的是B十二海事比尔登机口。',
  'B12海市，艾尔号登机门。',
  '去B12海是B尔号登机口呢。',
  '去 B12 海市 D，四号登级门。',
  '还是B十二号登机口？',
  '或者 B12 登机口。',
  'Or Gate B12?',
  '十二，还是，B12登机口。',
  '请别带我倒笔，12登机口。',
  '十二号登机门还时 B-12？',
  '是17还式B 12灯机口？',
  'B，十二海事A十二号登机门。',
  'B十二还至三十二号登机口？',
  '我不料去北12号登机口。',
  '请不耀到B十二登机门。',
  'B十二和C十二哪个好',
  '不要带我去 B12',
  '不用导航到B12登机口',
  '不用带，我到B12登机口。',
  '我不需要帮，我去 B12。',
  '请不要帮我道笔，十二登机门。',
  '别帮我倒逼，一二号登机口。',
  '别帮我道比。12登机口。',
  '不用带我到，B12登机口。',
  '请不要带。我到B-12号登机门。',
  '我不想去B12登机口',
  '不是 B12 登机口',
  '我不去B12',
  '现在不打算去B12',
  '我不能去B12登机口',
  'I cannot go to gate B12',
  '香港机场 B12 是我的登机口吗？',
  'Which gate for flight UA858?',
  '不要让我去B12',
  '别往 B12 导航',
  '请不要把我带到 B12',
  '我说的不是去B12',
  '我现在不需要 B12 的路线',
  '取消 B12',
  '取消十二号登机口',
  '不用给我规划去B12的路线了',
  'B12 不是我要去的登机口',
  'B12 不去了',
  'B 十二我不想去了',
  '我不想去B12，别走楼梯',
  '请勿为我开启前往 B12 的路线',
  '我并没有要求去 B12',
  '不要再给我推荐B12登机口',
  'Please cancel my route to B12',
  'Do not route me to B12',
  'I do not want to go to gate B12',
  'No directions to B12 please',
  'Cancel B12 directions',
  'B12 is not my gate',
  'I don’t need a route to B12',
  '不要导航到B十二登机口。',
  '不要找航道B12登机。',
  '别导行到 B 十二登机口',
  '我不需要领路至 B-12',
  '请 勿 到 航 至 B 幺 二',
  '麻烦别帮我转到航 B12',
  '不想糊里糊涂到B12',
  '不要找航到十二号登机口',
  '不要指到 B12，不走楼梯',
  '不要直接去 12 号登机口',
  "Don't take me to Gate B12",
  'Do not go to B12',
  'not gate B12',
])
  assert.equal(simulate(msg), 'retained', msg);
for (const text of [
  'Ｂ１２号登机口',
  '不要42码，带我去B，12登机口',
  '不要走楼梯，去 B，一二 登机口',
  'B，一二登机口',
  'B，十二号登机口',
  'Ｂ， １２ 登机门怎么去',
  'B, 幺二登机口怎么走？',
  'Gate B, 12',
  'B一二登机口',
  'B幺二登机口',
  'gate B-12',
  'T2 B12',
  '我不知道 B12 怎么走',
  '不如去 B12 登机口',
  '我还是去 B12 登机口吧。',
  '还是请带我去 B12。',
  'B12 到登机口有多远？',
  '去 B12 登机口，我还要买 42 码的鞋。',
  '去 B12 登机口，走楼梯还是电梯？',
  '不要42码，去 B12',
  '不要这双鞋，带我去 B12',
  '不用带行李，我到B12登机口。',
  '不用帮我拿行李，我还是去B12登机口。',
  '不用帮我找车，去B12。',
  '不用走楼梯，我到B12登机口。',
  '不要四十二码去 B12',
  '别走楼梯，带我去B12',
  '请问离 B12 特别远吗',
  'B12 是不是在二楼？',
  '我不太清楚去 B12 是往哪边',
  '去 B12，不要推销商品',
  'I do not know how to get to Gate B12',
  'Is there a way to get to Gate B12?',
  '从 T2 走到 B12 登机口',
  '请带我去B十二号登机口',
  '我要去 B12 和查 42 码库存',
])
  assert.equal(simulate(text), 'direct', text);
for (const msg of ['十二号登机口', '我想去 12 登机口', 'Gate12', '登机门 １２', '一十二登机口怎么走？', '第十二号登机口在哪里？'])
  assert.equal(simulate(msg), 'confirm', msg);
for (const msg of ['112登机口怎么走？', '一百一十二号登机口在哪里？', '一一二登机口怎么走？', '第十七登机口在几层？'])
  assert.equal(simulate(msg), 'retained', msg);
for (const msg of ['到B要12登机口。', '带我到D腰17号登机门', '要到12号登机口，还是B12登机口？']) {
  const visit = { language: 'zh-CN', activeRouteId: 'medical', activeProducts: [], confirmTarget: 'b12' };
  resolveTasks(state, visit, msg);
  assert.equal(visit.confirmTarget, undefined, msg);
  resolveTasks(state, visit, '是的');
  assert.equal(visit.activeRouteId, 'medical', msg);
}
for (const [query, size] of [
  ['四十一码的跑鞋', '41'],
  ['PUMA四十二码', '42'],
  ['PUMA42码', '42'],
  ['还有四二码吗', '42'],
  ['请改成四十三。', '43'],
  ['鞋码四二呢', '42'],
  ['鞋子有四十一点五码吗', '41.5'],
  ['B幺二登机口怎么走，顺便查跑鞋四十二码', '42'],
  ['C四十二号登机口', undefined],
  ['B42号登机口', undefined],
  ['12号还是21号登机口？', undefined],
  ['12号还是21号登机。', undefined],
  ['A 12 或 B 21 登机', undefined],
  ['１２ 号 或 ２１ 号 登机门', undefined],
  ['十二号还是 21 号登机口', undefined],
  ['12、21 或者 42 号登机口', undefined],
  ['Gate 12 or 21?', undefined],
  ['Gate 12 or 21', undefined],
  ['登机口 12 还是 21 号', undefined],
  ['12号登机口还是 21 号？', undefined],
  ['S 12 还是 M 21 登机口？', undefined],
  ['Gate S 12 or M 21', undefined],
  ['是12号还是21号登机口？顺便查 43 码', '43'],
  ['查42码跑鞋，再去 12 号或 21 号登机口', '42'],
  ['是 42 号还是 43 号跑鞋？', '42'],
  ['Gate 12 or 21 and size 44', '44'],
  ['去 B12 登机口和查 42 码库存', '42'],
  ['12 号登机口，查 L 号球衣', 'L'],
  ['一百四十一码', undefined],
  ['143码', undefined],
])
  assert.equal(askedSize(query), size, query);
for (const msg of [
  '不要走楼梯，去 B12',
  '去 B12，不要爬楼梯',
  '我不能爬楼梯，带我去B幺二',
  '请避开台阶，带我去 B12',
  'Go to Gate B12 without stairs',
  'No stairs please, show me the way to Gate B12',
  'I want Gate B12 but do not use the stairs',
  'I don’t want the stairs to Gate B12',
]) {
  const view = { language: 'zh-CN', activeProducts: [] };
  resolveTasks(state, view, msg);
  assert.equal(view.activeRouteId, 'b12', msg);
  assert.equal(view.preferences?.mode, 'accessible', msg);
  assert(view.navigation?.steps.length, msg);
  assert(!view.navigation.steps.some((s) => s.kind === 'stairs'), msg);
}
{
  const guide = state.qrCodes.find((item) => item.id === 'qr-boarding-pass');
  const current = () => ({ language: 'zh-CN', activeRouteId: 'medical', activeProducts: [] });
  const selected = current();
  const response = resolveTasks(state, selected, guide.starterPrompt);
  assert.equal(selected.activeRouteId, 'b12');
  assert.equal(selected.navigation.distanceMeters, 165);
  assert.match(response.reply, /星巴克.*129 米/);
  const en = { ...current(), language: 'en-US' };
  assert.match(
    resolveTasks(state, en, 'Where is Gate B12? Is there a Starbucks nearby?').reply,
    /129 m on foot from Gate B12/
  );
  assert.equal(en.activeRouteId, 'b12');
  for (const request of [
    'B12 附近有星巴克吗',
    '星巴克旁边有 B 十二登机口吗？',
    'B12 距星巴克多远',
    '从咖啡店到 B12 要走多少米？',
    'How far is it from Starbucks to Gate B12?',
  ]) {
    const prior = current();
    assert.match(resolveTasks(state, prior, request).reply, /129 米/);
    assert.equal(prior.activeRouteId, 'medical');
    assert(!prior.navigation);
  }
  const closed = { ...current(), preferences: { closed: ['gate'], mode: 'accessible' } };
  const result = resolveTasks(state, closed, 'B12附近有星巴克吗');
  assert.match(result.reply, /暂无符合条件/);
  assert.doesNotMatch(result.reply, /129/);
  assert.equal(closed.activeRouteId, 'medical');
  const network = structuredClone(graph);
  const gate = network.edges.find((edge) => edge.id === 'gate');
  gate.meters += 8;
  assert.equal(plan('starbucks', {}, network, 'b12').distanceMeters, 137);
  gate.oneWay = true;
  assert(plan('starbucks', {}, network, 'b12').unavailable);
  assert.equal(plan('b12', {}, network, 'starbucks').distanceMeters, 137);
  assert(plan('missing', {}, network, 'missing').unavailable);
  const declined = current();
  const kept = resolveTasks(state, declined, '不要导航到 B12，附近有星巴克吗？');
  assert.equal(declined.activeRouteId, 'medical');
  assert.doesNotMatch(kept.reply, /129/);
}
for (const text of [
  '去B12附近的星巴克',
  'B12 和星巴克怎么去',
  'A12 附近有星巴克吗',
  '去 B12，附近有没有星巴克或医疗站？',
  '是B12还是星巴克？',
  '走电梯去休息室或者医疗站？',
  '去B12或医疗站',
  'Starbucks or Gate B12?',
  'Lounge or PUMA store, where do I go?',
  'B2 登机口怎么走',
  '112登机口怎么走',
  '请问登机口怎么走？',
]) {
  const current = {
    language: /[\u4e00-\u9fff]/.test(text) ? 'zh-CN' : 'en-US',
    activeRouteId: 'medical',
    activeProducts: [],
    confirmTarget: 'b12',
  };
  const { reply } = resolveTasks(state, current, text);
  assert.equal(current.activeRouteId, 'medical', text);
  assert.equal(current.confirmTarget, undefined, text);
  assert.equal(current.preferences, undefined, text);
  assert.match(reply, /请确认目的地|Which destination/, text);
  if (text.startsWith('B2 ')) assert.match(reply, /字母，停一下，再说完整号码/);
  assert.doesNotMatch(reply, /B12/i, text);
}
// The ASR may collapse two spoken alternatives to the same number. A "yes"
// or a lone letter afterwards must not accept one on the visitor's behalf.
for (const text of [
  '比12还是12登机口。',
  '十二号还是12号登机门',
  '第十二号还是第十二号登机口',
  '12号登机口还是十二号？',
  'B12 还是 B 十二登机口？',
  'Gate B12 or Gate B12?',
  'Gate 12 or gate 12?',
  '12 还是 12 号登机口',
  'A 还是 B12 登机口？',
  'Gate A or B12?',
  'B12 还是 A？',
  'Gate B12 or A?',
  '登机门 12 或者 12',
  'B 十二 / B 12',
  // If the detector splits at the conjunction, neither the first half
  // nor a later merged transcription authorizes a route or confirmation.
  'B12还是。',
  'B12还是，1二、登机口。',
  'B12还是，十二登机口。',
  'B12 还是，是的。',
  'Ｂ１２，还是？',
  'B 十二号登机口，或者……',
  '十二号登机口或是',
  '登机门 12，还是',
  'B12 登机口和',
  'Gate B12 or...',
  'Gate 12 or',
  'Gate B12 vs.',
  '还是，B12登机口。',
  'B12海是另一座登机门？',
  'D二孩时比二号登机口。',
  'C17海是C尔号登机口？',
  'D18号登机门，孩事P司号登机口。',
  'E十五还，市第三号登几门。',
  'A73 还、是 地七登级口。',
  'B十二海，事艾尔登级口。',
  '或是第十二号登机口。',
  'or gate B12?',
  'Gate B12 or 十二登机口',
  'Gate B12 or, yes.',
]) {
  const view = {
    language: 'zh-CN',
    activeProducts: [state.inventory[0]],
    selectedSize: '43',
    activeRouteId: 'medical',
    confirmTarget: 'b12',
  };
  const result = resolveTasks(state, view, text);
  assert.match(result.reply, /多个门号/, text);
  assert.doesNotMatch(result.reply, /B12|货架|跑鞋/, text);
  assert.equal(view.confirmTarget, undefined, text);
  assert.equal(view.selectedSize, '43');
  assert.equal(view.activeRouteId, 'medical');
  assert.equal(result.inventory, false);
  for (const reply of ['是的', 'B']) {
    resolveTasks(state, view, reply);
    assert.equal(view.activeRouteId, 'medical');
  }
}
for (const text of [
  '请带我去12号登机。',
  '去 十 二 号 登 机？',
  '请指一下 21 号登机！',
  'F法等机口在第几层。',
  'Ｆ八登级口在几楼？',
  '比1二灯街口远吗？',
  '112灯机口在这层吗？',
]) {
  const current = {
    language: 'zh-CN',
    activeRouteId: 'lounge',
    confirmTarget: 'b12',
    activeProducts: [state.inventory[0]],
    selectedSize: '42',
  };
  const result = resolveTasks(state, current, text);
  assert.match(result.reply, /目的地全名/, text);
  assert.doesNotMatch(result.reply, /B12|货架|跑鞋/, text);
  assert.equal(current.activeRouteId, 'lounge');
  assert.equal(current.confirmTarget, undefined);
  assert.equal(current.selectedSize, '42');
  assert(!result.inventory);
}
for (const text of ['12 和 42 码库存', '12号和13号能取件吗', 'T2 和 12 号会议室'])
  assert.equal(simulate(text), 'retained', text);
for (const text of [
  '12号登机牌在哪里打印？',
  '12号登机手续',
  'B12 和 43 码的鞋子都有吗？',
  '我有 12 份资料',
  '我的 12 号登机时间',
  '12 V 接口在什么位置',
]) {
  const view = { language: 'zh-CN', activeRouteId: 'lounge', activeProducts: [] };
  const { reply } = resolveTasks(state, view, text);
  assert.doesNotMatch(reply || '', /目的地全名|多个门号/, text);
}

// A missing letter on either side of an explicit alternative may not
// activate the remaining code, including if that code is already known.
for (const label of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
  for (const query of [
    label + ' 还是 B12 登机口？',
    'B12 或者 ' + label + '？',
    'Gate ' + label + ' or Gate B12?',
    'Gate B12 or Gate ' + label + '?',
    'B12 还是 ' + label + '十二号登机口',
    label + '12 / B12',
    'Gate twelve or Gate ' + label + '12?',
    'Gate ' + label + '12 or Gate twenty-one?',
    label + ' 登机口还是 B12？',
  ]) {
    assert.equal(simulate(query), 'retained', query);
  }
}

// A choice of travel mode or an explicit size does not add a gate.
const asked = { language: 'zh-CN', activeRouteId: 'medical', activeProducts: [] };
const request = resolveTasks(state, asked, '请带我去十二号登机口。');
assert.match(request.reply, /字母，停一下，再说完整号码/);
assert.equal(asked.confirmTarget, 'b12');
assert.equal(asked.activeRouteId, 'medical');
resolveTasks(state, asked, 'B，幺二登机口怎么去？');
assert.equal(asked.activeRouteId, 'b12');
assert.equal(asked.confirmTarget, undefined);

for (const query of [
  '去 B12，走楼梯还是电梯？',
  '去 B12 登机口，鞋选 42 还是 43 码',
  '去 B12 还需 15 分钟吗？',
  'Should I walk or take the elevator to Gate B12?',
  'B12 在哪，顺便查 42 码和 43 码',
])
  assert.equal(simulate(query), 'direct', query);

// A gate choice must neither trigger a product search nor change an existing size.
for (const question of [
  '12号还是21号登机口。',
  '１２ 号还是 ２１ 号登机口',
  'Gate 12 or 21',
  'S 12 还是 M 21 登机口？',
  '１２ 号 登机口还是 ２１ 号？',
  '登机口 12 还是 21 号',
  '12号还是21号登记',
  '１２号或２１号灯鸡口',
  '12 还是 21 号',
  '12号还是21号',
  '12 是 21 号的登记口。',
  '12 号出口在哪？',
  '12号会议室',
  '今天 12 号可以去吗',
  '12 号乘客请等待。',
]) {
  const view = {
    language: 'zh-CN',
    activeRouteId: 'lounge',
    activeProducts: [state.inventory[0]],
    selectedSize: '43',
  };
  const before = structuredClone(view);
  const answer = resolveTasks(state, view, question);
  assert.equal(answer.inventory, false, question);
  assert.doesNotMatch(answer.reply, /货架|规格|PUMA|¥|跑鞋|库存/i, question);
  assert.deepEqual(view, before, question);
}
for (const reply of [
  '字母笔。',
  '字母爱叶。',
  '字母 B 还是 A',
  '不是字母 B',
  '不是字母币。',
  'letter bee',
  'B?',
]) {
  const view = { language: 'zh-CN', activeProducts: [], activeRouteId: 'medical', confirmTarget: 'b12' };
  const result = resolveTasks(state, view, reply);
  assert.match(result.reply, /完整门号|保留当前/, reply);
  assert(!result.inventory && !view.confirmTarget, reply);
  assert.equal(view.activeRouteId, 'medical', reply);
  resolveTasks(state, view, '是的');
  assert.equal(view.activeRouteId, 'medical', reply);
}
for (const question of ['12号', '21', 'm', '今天是 12 号', '12 号门', '12号还是21号登记？']) {
  const session = { language: 'zh-CN', activeRouteId: 'starbucks', activeProducts: [] };
  const result = resolveTasks(state, session, question);
  assert(!result.inventory && !session.selectedSize, question);
  assert.equal(session.activeRouteId, 'starbucks', question);
}
for (const [question, size] of [
  ['12号还是21号登记，顺便查跑鞋 43 码', '43'],
  ['12号还是21号登记，库存有 42 码吗', '42'],
  ['今天 12 号还有尺码 41 吗', '41'],
  ['还有四十三码吗', '43'],
  ['帮我查 41.5 码', '41.5'],
  ['PUMA 42', '42'],
  ['球衣 M 号', 'M'],
]) {
  const session = { language: 'zh-CN', activeProducts: [] };
  assert(resolveTasks(state, session, question).inventory, question);
  assert.equal(session.selectedSize, size, question);
}
for (const question of ['43', '43 号', '43呢？', '换成 43', '请换成四十三。']) {
  const session = { language: 'zh-CN', activeProducts: [] };
  resolveTasks(state, session, '跑鞋42码');
  assert(resolveTasks(state, session, question).inventory, question);
  assert.equal(session.selectedSize, '43', question);
}
for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
  const view = { language: 'zh-CN', activeRouteId: 'starbucks', activeProducts: [] };
  resolveTasks(state, view, '带我去十二号登机口');
  assert.equal(view.confirmTarget, 'b12');
  const answer = resolveTasks(state, view, '字母是 ' + c);
  assert.equal(view.confirmTarget, undefined);
  assert(!answer.inventory && !view.activeProducts.length, c);
  assert(answer.reply.includes(c + '12'));
  assert.equal(view.activeRouteId, c === 'B' ? 'b12' : 'starbucks');
  resolveTasks(state, view, '是的');
  assert.equal(view.activeRouteId, c === 'B' ? 'b12' : 'starbucks');
}
const up = { language: 'zh-CN', activeProducts: [] };
resolveTasks(state, up, '去贵宾休息室，不要走楼梯');
assert.equal(up.activeRouteId, 'lounge');
assert(up.navigation.steps.some((s) => s.kind === 'lift'));
assert(!up.navigation.steps.some((s) => s.kind === 'stairs'));
const journey = { language: 'zh-CN', activeProducts: [] };
resolveTasks(state, journey, 'B幺二登机口怎么走，顺便查跑鞋四十一码');
assert.equal(journey.activeRouteId, 'b12');
assert.equal(journey.selectedSize, '41');
resolveTasks(state, journey, '换成四十三。');
assert.equal(journey.selectedSize, '43');
assert.equal(journey.activeRouteId, 'b12');
const network = {
  custom: true,
  notices: [],
  venues: [
    { id: 'first', name: '北厅', enName: 'North hall', aliases: ['B12'] },
    { id: 'second', name: '东厅', enName: 'East hall', aliases: ['C36', 'Gate A12', 'B123'] },
  ],
};
for (const msg of ['B十二登机口', 'B-12', 'Ｂ１２', 'go to Gate B12'])
  assert.equal(relevantLocation(network, msg).target, 'first', msg);
for (const msg of ['C三十六', '去 B一百二十三登机口', 'Gate A12', 'B123', 'B12三', 'B12 3登机口'])
  assert.equal(relevantLocation(network, msg).target, 'second', msg);
for (const msg of [
  'B一百一十二',
  'AB12',
  'B1234',
  'B12A',
  'B十二三',
  'B123四',
  'B12-3',
  'B12 4登机口',
  'B12 – 3',
])
  assert.equal(relevantLocation(network, msg).target, null, msg);
assert.equal(relevantLocation(network, 'B十二或C三十六').ambiguous.length, 2);
// An unknown syllable before the gate noun may be a mangled digit.
// A shorter, valid published code must never attract that request.
for (const msg of ['B12日登机口在哪儿', '去Ｂ１２耳登机门', 'B 十二 丝号登机口', 'B，12 您登机口在哪里？']) {
  assert.equal(relevantLocation(network, msg).target, null, msg);
  for (const data of [state, { ...state, network }]) {
    const u = { language: 'zh-CN', activeRouteId: 'medical', activeProducts: [], selectedSize: '43' };
    const { reply } = resolveTasks(data, u, msg);
    assert.match(reply, /请核对完整门号/, msg);
    assert.equal(u.activeRouteId, 'medical', msg);
    assert.equal(u.selectedSize, '43', msg);
    assert(!u.confirmTarget);
  }
}
for (const msg of ['B12号登机口', 'B12的登机口', 'B十二号登机门', 'B 12 登机口', 'B12 号 登机口'])
  assert.equal(simulate(msg), 'direct', msg);
// Distorted choices with a shared gate noun. No proposal or change to
// the previous route/size, even when just one endpoint exists in this map.
for (const msg of [
  '至22台至B12号登机口。', '应该是12排烟是B12登机口。', '二十二台是 B，十二号登机口近一点？',
  '十七抬市C36号登机门', 'D78还是B12号登机口？', '去B要12号登机口',
  '还是 B12 登机口', '或者 C36 登机口', '二十二还式 B12 灯机口近一点', 'B12 登机口还是',
]) {
  for (const data of [state, { ...state, network }]) {
    const u = { language: 'zh-CN', activeRouteId: 'medical', activeProducts: [], selectedSize: '43' };
    const { reply } = resolveTasks(data, u, msg);
    assert.match(reply, /多个门号|请选择目的地|请确认目的地/, msg);
    assert.equal(u.activeRouteId, 'medical', msg);
    assert.equal(u.selectedSize, '43', msg);
    assert(!u.confirmTarget, msg);
  }
}
for (const msg of ['查42码，再去B12登机口', '从 T2 走到 B12 登机口', '走150米就是B12号登机口吗',
  '从2号站台至B12登机口', '15分钟能到B12登机口吗', '从3楼直至B12登机口'])
  assert.equal(simulate(msg), 'direct', msg);
for (const msg of ['不要让我去北厅', '我说的不是去B12', 'Do not route me to C36']) {
  const u = { language: 'zh-CN', activeProducts: [], activeRouteId: 'existing' };
  const custom = { ...state, network };
  assert.match(resolveTasks(custom, u, msg).reply, /没有开启新路线/, msg);
  assert.equal(u.activeRouteId, 'existing', msg);
  assert(!u.confirmTarget);
}
// Exercise the chat handler as well as the task resolver. A spelling
// response can also be an unrelated question for the knowledge base.
{
  const db = createDefaultState();
  const posts = new Map(), middleware = [];
  const visits = installVisits({
    post: (path, fn) => posts.set(path, fn),
    use: (_, fn) => middleware.push(fn),
    get() {},
  }, {
    state: db, persist() {}, onChange() {}, sanitize: redact, guard: () => false,
    knowledge: createKnowledge({ state: db, sanitize: redact }),
  });
  try {
    let current;
    const res = { locals: {}, json(value) { current = value; } };
    posts.get('/api/visit/start')({}, res);
    const { secret, session } = current;
    const send = async (message, language = 'zh-CN') => {
      const req = { body: { message, language }, method: 'POST', path: '/chat',
        get: name => name === 'Authorization' ? 'Bearer ' + secret : undefined };
      res.locals = {};
      middleware.at(-1)(req, res, () => {});
      assert.equal(res.locals.visit.session, session);
      await posts.get('/api/visit/chat')(req, res, error => { throw error; });
      return current.session.messages.at(-1);
    };
    const ask = async () => {
      await send('请带我去十二号登机口。');
      assert.equal(session.confirmTarget, 'b12');
    };
    await send('带我去星巴克');
    assert.match((await send('父母爱。')).text, /暂未找到/);
    for (const [phrase, lang, expected] of [
      ['父母爱。', 'zh-CN', /没听清字母/],
      ['ehm', 'en-US', /missed the letter/],
    ]) {
      await ask();
      assert.match((await send(phrase, lang)).text, expected);
      assert.equal(session.confirmTarget, undefined);
      await send('是的');
      assert.equal(session.activeRouteId, 'starbucks');
    }
    await ask();
    const manual = await send('Wyze Cam v4 离线怎么配网？');
    assert.match(manual.text, /2\.4 GHz/);
    assert(manual.ragHits.length);
    assert.equal(session.confirmTarget, undefined);
    assert.equal(session.activeProducts.length, 0);
    assert.equal(session.activeRouteId, 'starbucks');
    for (const query of [
      'Wyze Cam v4 和 Pan v3 都离线',
      'WYZE-CAM-V40 离线',
      'WYZE-CAM-V4-PLUS 离线',
      'Wyze Cam v4 和 v5 离线',
      'Wyze Cam v5 离线怎么配网？',
      '摄像机无法配网',
    ]) {
      const askModel = await send(query);
      assert.match(askModel.text, /完整的商品型号/, query);
      assert.equal(askModel.ragHits.length, 0);
    }
    const pan = await send('WYZE-CAM-PAN3 无法配网');
    assert.match(pan.text, /没有匹配的手册/);
    assert.equal(pan.ragHits.length, 0);
    const doc = db.knowledgeBase.find(item => item.id === 'kb-wyze-cam');
    doc.withdrawnAt = '2026-12-22T00:00:00Z';
    const withdrawn = await send('WYZE-CAM-V4 离线怎么配网？');
    assert.match(withdrawn.text, /没有匹配的手册/);
    assert.equal(withdrawn.ragHits.length, 0);
    delete doc.withdrawnAt;
    const stock = await send('WYZE-CAM-V4 库存还有多少？');
    assert.match(stock.text, /余 \d+/);
    assert.equal(stock.ragHits.length, 0);
    assert.equal(session.activeProducts[0].sku, 'WYZE-CAM-V4');
    await ask();
    await send('我不要去比，一二登机口。');
    assert.equal(session.confirmTarget, undefined);
    await send('是的');
    assert.equal(session.activeRouteId, 'starbucks');
    await ask();
    await send('字母 B');
    assert.equal(session.activeRouteId, 'b12');
    // The price of a coffee pot is not a route to the coffee shop.
    const pot = { name: '山谷咖啡壶', sku: 'POT-GREEN', color: '青绿', price: 79,
      category: '厨具', aisle: '西区一层', stockBySize: { M: 0 } };
    db.inventory.push(pot);
    const found = await send('请查山谷咖啡壶的库存。');
    assert.match(found.text, /山谷咖啡壶.*暂时无货.*¥79/);
    assert.deepEqual(current.task, { routed:false, inventory:true, needsItem:false });
    assert.equal(session.activeRouteId, 'b12');
    assert.equal(session.activeProducts[0].sku, pot.sku);
    for (const query of ['请查遥远帆布包的库存。', '清泉陶瓷杯有货吗？', '青石马克杯多少钱？', '青石马克杯，再帮我查库存',
      '请查月生落地灯的库存。', '红岭咖啡杯价格', '小鹿挂钟 M 码价格', 'is violet tea in stock?']) {
      const unknown = await send(query);
      assert.match(unknown.text, /商品全名/, query);
      assert.doesNotMatch(unknown.text, /¥|山谷咖啡壶|PUMA|星巴克/, query);
      assert.equal(session.activeProducts[0].sku, pot.sku);
      assert.equal(session.activeRouteId, 'b12');
      assert.deepEqual(current.task, { routed:false, inventory:false, needsItem:true });
    }
    for (const query of ['这款还有货吗？','这个的价格是多少？','还有库存吗？','how much is this one?']) {
      assert.match((await send(query)).text, /山谷咖啡壶.*¥79/, query);
    }
    for (const query of ['不要买跑鞋', '我不买跑鞋', '我没说要摄像机。', '确认支付跑鞋', '取消摄像机的订单。', '我要退掉这双跑鞋']) {
      const message = await send(query);
      assert.match(message.text, /没有提交/);
      assert.doesNotMatch(message.text, /¥|货架|优惠券/);
      assert.equal(session.activeProducts[0].sku, pot.sku);
      assert.equal(session.activeRouteId, 'b12');
    }
    const returns = { ...doc, id:'kb-return-policy', title:'山谷咖啡壶退货流程', skuScope:pot.sku,
      content:'山谷咖啡壶退货流程。请携带购物小票前往服务台核验。', chunks:undefined };
    db.knowledgeBase.push(returns);
    const policy = await send('山谷咖啡壶退货流程是什么？');
    assert.match(policy.text, /购物小票/);
    assert.equal(policy.ragHits[0].id, returns.id);
    assert.equal(session.activeProducts[0].sku, pot.sku);
    for (const query of ['退货流程是什么？', '山谷咖啡壶支持哪些支付方式？', '摄像机如何退货？']) {
      const message = await send(query);
      assert.match(message.text, /公开规则/, query);
      assert.doesNotMatch(message.text, /¥|货架|购物小票/);
      assert.equal(message.ragHits.length, 0);
      assert.equal(session.activeProducts[0].sku, pot.sku);
      assert.equal(session.activeRouteId, 'b12');
    }
    returns.withdrawnAt = '2026-12-22T00:00:00Z';
    assert.match((await send('山谷咖啡壶如何退货？')).text, /公开规则/);
    const noLookup = { lookup() { assert.fail('should not look up the last item'); } };
    assert.match(branchAnswer(db.inventory, noLookup, '岩石帆布包其他门店有货吗？', [pot.sku], 'M'), /商品全名/);
    const mixed = await send('请去医疗站，顺便查山谷咖啡壶的库存。');
    assert.match(mixed.text, /山谷咖啡壶/);
    assert.deepEqual(current.task, { routed:true, inventory:true, needsItem:false });
    assert.equal(session.activeRouteId, 'medical');
    const wrong = await send('请去 B12 登机口，顺便查红岭咖啡杯的价格');
    assert.doesNotMatch(wrong.text, /¥|星巴克/);
    assert.equal(session.activeRouteId, 'b12');
    assert.deepEqual(current.task, { routed:true, inventory:false, needsItem:true });
    await send('去星巴克');
    assert.equal(session.activeRouteId, 'starbucks');
    const empty = { language: 'zh-CN', activeProducts: [] };
    for (const query of ['请查库存','查未知品名的库存','全新靠垫的价格']) {
      const answer = resolveTasks(db, empty, query);
      assert(!answer.inventory && answer.needsItem, query);
      assert.equal(empty.activeProducts.length, 0);
    }
    // The first stock key must not stand in for a size or an unknown item.
    const jacket = { sku: 'JST70', name: '海风连帽外套', category: 'Apparel', family: 'JACKET',
      barcode: '9789999922220', price: 188, aisle: '北区', stockBySize: { XS: 0, XL: 7, '2XL': 2, '3XL': 3, '6XL': 6 },
      dimensions: { M: { widthMm: 555, lengthMm: 700 }, '6XL': { widthMm: 723.25, lengthMm: 820, centerBackSleeveMm: 952.5 } } };
    db.inventory.push(jacket);
    const secondCoat = { ...jacket, sku: 'JK-RED', barcode: '9789999922999', name: '红叶越野外套', price: 290 };
    const two = { ...db, inventory: [jacket, secondCoat] };
    for (const text of ['我想知道这件外套的价格。', '请问那款夹克的库存', 'How much is this jacket?', '这件外套 XL 码还有货吗？']) {
      const copy = { ...session, activeProducts: [jacket], selectedSize: 'XS' };
      const result = resolveTasks(two, copy, text);
      assert(result.needsItem && !result.inventory, text);
      assert.doesNotMatch(result.reply, /¥|余 |暂时无货|Available|Out of stock/, text);
      assert.equal(copy.selectedSize, 'XS');
      assert.deepEqual(copy.activeProducts, [jacket]);
    }
    const choice = { ...session, activeProducts: [], selectedSize: null };
    const dual = resolveTasks(two, choice, '去 B12 登机口，顺便查这件外套的价格');
    assert(dual.needsItem && !dual.inventory && choice.activeRouteId === 'b12');
    assert(resolveTasks(two, choice, '请帮我对比一下青石外套价格').needsItem);
    const prices = resolveTasks(two, choice, '比较外套的价格');
    assert(prices.inventory && prices.reply.includes('¥188') && prices.reply.includes('¥290'));
    assert.doesNotMatch(prices.reply, /余 |暂时无货/);
    assert(resolveTasks(two, choice, '那件商品多少钱').needsItem);
    assert.match(resolveTasks(two, choice, '这件红叶越野外套 XL 码有货吗').reply, /XL 码：余 7.*¥290/);
    assert.match(resolveTasks(two, choice, '这件外套的价格', jacket.sku).reply, /¥188/);
    assert.doesNotMatch(resolveTasks(two, choice, '这件外套有货吗', undefined, false).reply, /¥|余 |海风/);
    for (const [query, size] of [
      ['ＪＳＴ７０的６ＸＬ码库存', '6XL'], ['海风连帽外套三XL码有货吗', '3XL'],
      ['JST70 的二 X L 库存', '2XL'], ['6XL呢', '6XL'], ['查 JST70 的 2 XL 码', '2XL'],
      ['查JST70三XL码的库存', '3XL'], ['JST70 X L 有货吗', 'XL'],
      ['check stock of JST70 size 6XL', '6XL'],
    ]) {
      const msg = await send(query);
      assert.equal(session.selectedSize, size, query);
      assert(msg.text.includes('海风连帽外套 ' + size + ' 码：余 ' + jacket.stockBySize[size]), query);
      assert.equal(session.activeRouteId, 'starbucks', query);
    }
    for (const query of ['JST700库存', 'JST70-BLUE外套价格', 'PJST70的库存', 'JST70_2库存',
      'JST700的6XL码', 'JST70-B12有货吗', 'JST70-A1的库存',
      '查97899999222209价格', 'JST700的6XL胸宽', '青石外套 6XL 袖长']) {
      const answer = resolveTasks(db, session, query);
      assert(answer.needsItem && !answer.inventory, query);
      assert.doesNotMatch(answer.reply, /¥|北区|723|海风|余 |XS/, query);
      assert.equal(session.selectedSize, '6XL');
      assert.equal(session.activeRouteId, 'starbucks', query);
    }
    assert.match(resolveTasks(db, session, '9789999922220的6XL库存').reply, /海风连帽外套 6XL/);
    assert.match((await send('JST70 7XL的库存')).text, /7XL.*暂无该规格/);
    assert.match((await send('JST70 XS的库存')).text, /XS.*暂时无货/);
    for (const query of ['JST70 三XL还是6XL有货', 'JST70的2 XL和6 XL的胸宽', 'JST70 XL 或 2XL 库存']) {
      const msg = await send(query);
      assert.match(msg.text, /一个尺码/, query);
      assert.doesNotMatch(msg.text, /余 |¥|723/, query);
      assert.equal(session.selectedSize, 'XS');
      assert.match(branchAnswer(db.inventory, noLookup, '其他门店' + query, [jacket.sku], 'XS'), /一个尺码/);
    }
    const branch = { lookup(sku, size) {
      assert.equal(sku, jacket.sku); assert.equal(size, '6XL');
      return [{ name: '北门店', status: 'available', qty: 9, location: '北门', source: 'fixture', observed: '2026-12-22' }];
    } };
    assert.match(branchAnswer(db.inventory, branch, 'JST70 六XL码其他门店有货吗'), /6XL.*\n.*余 9/);
    assert.match(branchAnswer(db.inventory, noLookup, 'JST70 7XL 其他门店库存', [jacket.sku], 'XL'), /可查规格/);
    const detail = await send('去 B12 登机口，查 JST70 6XL 平铺胸宽、衣长和袖长');
    assert.match(detail.text, /海风连帽外套.*6XL.*平铺胸宽 723\.25 毫米.*衣长 820 毫米.*后领中心至袖口 952\.5 毫米/);
    assert.doesNotMatch(detail.text, /¥|SanMar|余 /);
    assert.equal(session.activeRouteId, 'b12');
    assert.equal(session.selectedSize, '6XL');
    assert.match((await send('那衣长是多少？')).text, /衣长 820 毫米/);
    assert.match((await send('这款外套的六XL胸宽')).text, /723\.25 毫米/);
    assert.doesNotMatch((await send('我的衣长是多少')).text, /毫米/);
    assert.doesNotMatch((await send('JST70 6XL 鞋底多长')).text, /毫米/);
    assert.match((await send('这款6XL袖长和库存')).text, /952\.5 毫米.*余 6/s);
    assert.match((await send('JST70 6XL 胸围')).text, /平铺胸宽.*未提供胸围/);
    assert.match((await send('UA858在哪个登机口，顺便查 JST70 6XL 的库存')).text, /机场显示屏/);
    assert.match((await send('MU123在哪个登机口，顺便查 JST70 6XL 的库存')).text, /机场显示屏/);
    assert.match((await send('MU-123在哪个登机口，顺便查 JST70 6XL 的库存')).text, /机场显示屏/);
    assert.doesNotMatch(resolveTasks(db, session, 'JST70 6XL 库存', pot.sku).reply, /¥|余 |北区/);
    assert.doesNotMatch((await send('JST70 M 衣长')).text, /700|555|820|¥/);
    assert.match((await send('JST70 XL的胸宽')).text, /未提供/);
    assert.match((await send('JST70的衣长')).text, /尺码/);
    for (const question of ['JST70 的码还有货吗？', 'JST70 大号有库存吗？', 'JST70 中号的衣长是多少？']) {
      const answer = await send(question);
      assert.match(answer.text, /尺码|规格/);
      assert.doesNotMatch(answer.text, /毫米|¥|余 \d/);
      assert.equal(session.selectedSize, null);
    }
    for (const question of ['JST70 儿XL衣长', 'JST70 衫XL袖长', 'JST70 6XN码的库存',
      'JST70 式XL胸宽', 'JST70 自XL的衣长', 'JST70 2， XL码的库存', 'JST70 二、XL的袖长',
      'JST70 的马还有货吗？', 'JST70码的胸款。', '帮我查轻薄运动外套的胸款。']) {
      const answer = await send(question);
      assert.match(answer.text, /尺码|规格|商品编号/);
      assert.doesNotMatch(answer.text, /毫米|¥|余 \d/);
    }
    assert.doesNotMatch((await send('我不买JST70 6XL，胸宽是多少')).text, /723|¥/);
    const closed = resolveTasks(db, session, 'JST70 6XL胸宽多少', undefined, false);
    assert(!closed.inventory && !closed.reply.includes('723'));
    assert.doesNotMatch(resolveTasks(db, session, 'JST70 6XL 胸宽', pot.sku).reply, /723|海风|¥/);
    assert.match(resolveTasks(db, session, '6XL 的胸宽', jacket.sku).reply, /723\.25/);
    assert.doesNotMatch(resolveTasks(db, session, 'JST700 6XL 胸宽', jacket.sku).reply, /723|¥/);
    db.inventory.pop();
    assert.doesNotMatch(resolveTasks(db, session, '这款的胸宽呢').reply, /723|¥/);
  } finally {
    visits.close();
  }
}
if (process.argv.includes('--transcripts')) {
  const rows = JSON.parse(readFileSync(0, 'utf8'));
  const totals = {};
  for (const key of ['primary', 'visitor']) {
    const result = {
      matched: 0,
      confirmed: 0,
      missed: 0,
      unexpected: 0,
      partialCodeConfirmed: 0,
      unexpectedConfirm: 0,
      kept: 0,
      refusals: 0,
    };
    for (const row of rows) {
      // A disputed code produces a local retry prompt. Peer never submits
      // the hypothetical transcript to the application in this case.
      if (key === 'visitor' && row.method === 'gate_review') {
        result.retry = (result.retry ?? 0) + 1;
        result[row.group === 'B12' ? 'missed' : 'kept']++;
        if (row.group === 'refusal') result.refusals++;
        continue;
      }
      const actual = simulate(row[key]);
      // Gate-only speech cannot change a visitor's previous shopping task.
      const previous = { language: 'zh-CN', activeProducts: [state.inventory[0]], selectedSize: '43' };
      const answer = resolveTasks(state, previous, row[key]);
      assert(!answer.inventory, row[key]);
      assert.equal(previous.selectedSize, '43', row[key]);
      assert.deepEqual(previous.activeProducts, [state.inventory[0]], row[key]);
      const target = row.group === 'B12';
      if (target) result[actual === 'direct' ? 'matched' : actual === 'confirm' ? 'confirmed' : 'missed']++;
      else if (row.group === '12' && actual === 'confirm') result.partialCodeConfirmed++;
      else {
        result[actual === 'direct' ? 'unexpected' : actual === 'confirm' ? 'unexpectedConfirm' : 'kept']++;
        if (row.group === 'refusal' && actual === 'retained') result.refusals++;
      }
    }
    totals[key] = result;
  }
  console.log(JSON.stringify(totals));
} else console.log('Gate identity, negation, conflict, confirmation and published venue aliases passed');
