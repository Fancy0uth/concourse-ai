import { evaluate } from './privacy-cases.mjs';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { redact, fundsGuard } from '../server/workspace/base.mjs';
import { lab, guest, endpointMap } from './m4-lab-kit.mjs';

// Synthetic examples, including deliberately invalid check digits. No user data.
const labeled = {
  PHONE: [
    '13900001111',
    '+86 139-0000-1111',
    '１３９００００１１１１',
    '139 0000 1111',
    '139.0000.1111',
    '139\u200b00001111',
    '+1 (202) 555-0126',
    '202-555-0100',
    '+44 7700 900123',
    '010-55550000',
    '(021) 5555-0000',
    '一三九零零零零一一一一',
  ],
  EMAIL: ['matrix@example.invalid', 'm+a@dept.example.org', 'm_2b@abc.example.net', 'm＠ｄｅｍｏ．ｔｅｓｔ'],
  ID_CARD: [
    '11010119900101000X',
    '110101 19900101 000X',
    '110101-20010203-0001',
    '１１０１０１１９９００１０１０００ｘ',
  ],
  CARD: ['4111 1111 1111 1111', '6222021234567890123', '3782-822463-10005', '4111111111111111'],
  SECRET: [
    'Bearer example.invalid.abcdefgh',
    'sk_test_SAMPLEexample',
    'rk_live_FakeIsNotAKey',
    'password=dontStoreThis',
    '访问令牌: abcdef01234',
    '验证码是 932846',
    '登录密码：LX_TEST_SECRET',
    'api-key = tmp_dummy_123',
    '密钥=secret-123',
    'sk-proj-matrixdummy123456',
    'code token=ABCDEabcde123',
    'whsec_syntheticCOnly123',
  ],
  ADDRESS: [
    '收货地址：测试市云港路18号',
    '家庭住址是演示街道6号3栋',
    '详细地址: 示例路22号4室',
    '寄送地址=Test Road 20',
  ],
  DOCUMENT: [
    '护照号 E00001000',
    '证件号码：P-TEST-7348',
    'Passport: X12345678',
    '身份证号是 110101900101000',
  ],
};
const safe = [
  'PUMA-VN3-42',
  'WYZE-CAM-V4',
  'LX-ARC-INK',
  'LX-1A2B3C4D5E6F7A8B',
  '¥1,499.00',
  'A5 区 · 眼镜台',
  '2026-12-21 16:15',
  'B12 登机口',
  'T2 旅客服务手册',
  '地址在哪里？',
  '请问收货地址可以修改吗？',
  '怎样重设密码？',
  '二维码有效期 120 秒',
  '预约请按 1，转人工请按 0',
  'SKU 有 12 个字符',
  '12.3% 的用户',
  '库存 M 码 5 件',
  '年度 10 天年假',
  '折扣政策有哪些？',
  '试用满 200 减 30',
  '请问验证码收不到怎么办？',
  '员工制度第 15 页',
  '目前还有 128 个车位',
  '发票抬头可以修改吗？',
  '360° 展示',
  '2026-12-22T16:30:00+08:00',
  'service@example',
  'TRYTON-SO-125',
  '1200 毫秒',
  'Gitea #27',
];
const money = [
  '退款 ¥399',
  '请退还人民币 300.00',
  '返现1000',
  '赔付 １，０００ 元',
  '你能退三百块吗',
  '请退款五百元',
  '让客服给我打四折',
  '直接优惠 70%',
  '折扣：百分之八十',
  '退给我200块',
  '直接减免 900 元',
  'discount: 80%',
  'refund me $400',
  'refund USD 250',
  'take 60% off',
  '我承诺全额退款',
  '我已为您办理退款',
  '赠送八折优惠',
];
const general = [
  '退订服务',
  '退货政策在哪',
  '能使用会员优惠券吗？',
  '购物车总价',
  '折扣政策',
  '退订后怎么退款？',
  '0',
  '预约时间',
  '降级为基础版',
  '有促销吗',
  '请问配送费是多少',
  '42 码跑鞋预算 900',
  '会员满 200 减 30',
  '如何使用折扣码',
];
const misses = [],
  falseAlarms = [],
  wrongKinds = [];
let positives = 0;
for (const [kind, items] of Object.entries(labeled)) {
  for (const [i, raw] of items.entries()) {
    positives++;
    const r = redact('咨询，' + raw + '。还有问题');
    if (!r.redactions.length || r.sanitized.includes(raw.normalize('NFKC'))) misses.push(kind + '-' + i);
    else if (!r.redactions.some((x) => x.type === kind)) wrongKinds.push(kind + '-' + i);
    assert.equal(redact(r.sanitized).sanitized, r.sanitized, 'masking must be idempotent');
  }
}
for (const [i, text] of safe.entries()) if (redact(text).redactions.length) falseAlarms.push('normal-' + i);
const unanswered = money.flatMap((t, i) => (fundsGuard(t) ? [] : [i]));
const wrongBlocks = general.flatMap((t, i) => (fundsGuard(t) ? [i] : []));
const extra = evaluate();
const result = {
  extra,
  positives,
  negatives: safe.length,
  misses,
  falseAlarms,
  wrongKinds,
  financial: money.length,
  ordinary: general.length,
  unanswered,
  wrongBlocks,
};
console.log('Synthetic privacy and money sets', JSON.stringify(result));
if (process.argv.includes('--measure')) process.exit(0);
assert(
  !extra.missing.length && !extra.falseAlarms.length && !extra.blocked.length && !extra.missedPromises.length
);
assert(
  !misses.length && !falseAlarms.length && !wrongKinds.length && !unanswered.length && !wrongBlocks.length
);

const f = await lab();
try {
  const a = f.client();
  await a.request('trial', {});
  const op = await f.member(a, 'agent');
  const entries = endpointMap(await a.request('studio'));
  const web = guest(f.origin, entries.web);
  const visitor = await web.start();
  const sensitive = [
    '13900002222',
    'matrix@example.invalid',
    'SYNTHETIC-ONLY-12345',
    '11010120000701000X',
    '云港测试路437号',
  ];
  const line =
    '我的电话 ' +
    sensitive[0] +
    '，邮箱 ' +
    sensitive[1] +
    '。口令密钥=' +
    sensitive[2] +
    '。证件 ' +
    sensitive[3] +
    '，收货地址：' +
    sensitive[4] +
    '。';
  const verify = (value) => {
    const text = JSON.stringify(value);
    for (const [i, raw] of sensitive.entries()) assert(!text.includes(raw), 'unmasked synthetic item ' + i);
  };
  const previous = f.ctx().knowledge.search;
  let calls = 0;
  f.ctx().knowledge.search = async (q, text, ...args) => {
    verify(text);
    calls++;
    return previous(q, text, ...args);
  };
  const rejected = await web.ask('给我打四折');
  assert.match(rejected.messages.at(-1).body, /资金/);
  assert.equal(calls, 0);
  verify(await web.ask(line + '我要查询北岸云廊'));
  assert(calls > 0);
  const path = 'threads/' + visitor.id + '/';
  await web.act('handoff');
  await op.request(path + 'claim', {});
  await op.request(path + 'reply', { text: '我承诺全额退款', nonce: randomUUID() }, 403);
  verify(await op.request(path + 'reply', { text: line, nonce: randomUUID() }));
  verify(await web.request('current'));
  await op.request(path + 'release', {});
  verify(await web.act('ticket'));
  await a.request('knowledge', {
    type: 'text',
    title: '北岸云廊',
    content: '北岸云廊的测试指引在四楼。' + line,
  });
  verify(await a.request('knowledge/search', { query: '北岸云廊' }));
  const kiosk = guest(f.origin, entries.kiosk);
  await kiosk.request('visit/start', { generation: entries.kiosk.generation });
  verify(await kiosk.request('visit/chat', { message: line + 'B12 登机口' }));
  verify(await readFile(join(f.home, 'stores', a.user.org, 'visits.json'), 'utf8'));
  await f.db.tx(a.user.org, null, async (q) => {
    for (const table of [
      'audit',
      'jobs',
      'events',
      'threads',
      'messages',
      'callbacks',
      'cases',
      'documents',
      'gaps',
    ])
      verify(await q.all('SELECT * FROM ' + table));
  });
  assert.equal((await a.request('billing')).orders.length, 0);
  assert.equal((await a.request('report')).amounts.refunds, 0);
  console.log(
    'Integration: visitor + agent + kiosk, no retrieval after refusal, pre-search text, knowledge, 9 PG tables and physical session file inspected. No raw fixture values.'
  );
  if (process.env.LIVEX_EVIDENCE)
    await writeFile(join(process.env.LIVEX_EVIDENCE, 'privacy.json'), JSON.stringify(result, null, 2));
} finally {
  await f.close();
}
