import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { lab, guest, endpointMap } from './m4-lab-kit.mjs';

const zip = (items) =>
  Buffer.from(zipSync(Object.fromEntries(Object.entries(items).map(([k, v]) => [k, strToU8(v)]))));
const doc = zip({
  'word/document.xml':
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>极地仓库的寄送暗号是金叶松。员工电话 13899991122</w:t></w:r></w:p></w:body></w:document>',
});
const sheet = zip({
  'xl/sharedStrings.xml': '<sst><si><t>海盐饼干保质期为九个月。</t></si></sst>',
  'xl/worksheets/sheet1.xml':
    '<worksheet><sheetData><row><c t="s"><v>0</v></c><c><f>1+2</f><v>跳过公式</v></c></row></sheetData></worksheet>',
  'xl/worksheets/sheet2.xml':
    '<worksheet><sheetData><row><c t="inlineStr"><is><t>红玉苹果的仓储温度是四摄氏度。</t></is></c></row></sheetData></worksheet>',
});
const f = await lab();
try {
  const a = f.client(),
    b = f.client();
  await a.request('trial', {});
  await b.request('trial', {});
  const m = endpointMap(await a.request('studio'));
  const web = guest(f.origin, m.web);
  await web.start();
  const search = (query, opts = {}) => a.request('knowledge/search', { query, ...opts });
  const ask = async (text) => (await web.ask(text)).messages.at(-1);
  for (const [type, buf] of [
    ['docx', doc],
    ['xlsx', sheet],
    ['csv', Buffer.from('运单,星港蜜柚提货柜在枫叶路八号。')],
  ]) {
    const row = await a.request('knowledge?type=' + type + '&title=' + type, buf);
    assert.equal(row.sourceType, type);
    assert(!row.excerpt.includes('跳过公式'));
    assert(!row.excerpt.includes('13899991122'));
    assert(!('chunks' in row));
    assert.equal(row.pageCount, type === 'xlsx' ? 2 : 1);
  }
  await a.request('knowledge?type=docx&title=again', doc, 409);
  await a.request('knowledge?type=xlsx&title=bad', Buffer.from('broken'), 422);
  await a.request('knowledge?type=pdf&title=bad', Buffer.from('broken'), 422);
  await a.request(
    'knowledge?type=docx&title=bad',
    zip({ 'word/document.xml': '<!DOCTYPE r><r>不受支持的声明</r>' }),
    422
  );
  const guide = await a.request('knowledge', { type: 'url', title: '交接点', source: 'lab-guide' });
  assert.match(guide.excerpt, /橙色柜台/);
  assert(!guide.excerpt.includes('禁止索引'));
  await a.request('knowledge', { type: 'url', title: '拒绝', source: 'https://example.org/' }, 403);
  const report = [];
  for (const [query, expected, page] of [
    ['极地仓库的寄送暗号', '金叶松', 1],
    ['海盐饼干保质期', '九个月', 1],
    ['红玉苹果的仓储温度', '四摄氏度', 2],
    ['星港蜜柚提货柜', '枫叶路八号', 1],
    ['雨伞借还柜的解锁口令是什么？', '蓝鲸七号', 2],
    ['机场快递打包点在哪里', '橙色柜台', 1],
  ]) {
    const result = await search(query);
    assert(result.answer?.includes(expected), query + ' ' + result.answer);
    const hit = result.hits[0];
    assert.equal(hit.page ?? hit.sheet ?? hit.section, page);
    assert(!JSON.stringify(result).includes('13899991122'));
    report.push(hit.title + (hit.page ? ' p' : hit.sheet ? ' sheet ' : ' section ') + page);
  }
  console.log(
    'Tenant knowledge: ' + report.join(', ') + ', duplicate/malformed files, markup and formula exclusions passed'
  );
  const umbrella = await ask('雨伞借还柜的解锁口令是什么？');
  assert.equal(umbrella.reference.page, 2);
  assert(umbrella.body.includes('蓝鲸七号'));
  assert(!JSON.stringify(await b.request('knowledge/search', { query: '极地仓库的寄送暗号' })).includes('金叶松'));
  const question = '青鸾乐团签到地点';
  const missing = await ask(question);
  assert(!missing.reference, JSON.stringify(missing));
  const gap = (await a.request('knowledge')).gaps.find((g) => g.question === question);
  assert(gap);
  const entry = await a.request('knowledge', {
    type: 'text',
    title: '演出手册',
    content: '青鸾乐团签到地点为白玉厅。',
    gap: gap.id,
  });
  const now = performance.now();
  const hit = await ask(question);
  const elapsed = Math.round(performance.now() - now);
  assert.match(hit.body, /白玉厅/);
  assert(elapsed < 5000);
  assert(!(await a.request('knowledge')).gaps.some((g) => g.id === gap.id));
  await b.request('knowledge/' + entry.id + '/withdraw', {}, 404);
  await a.request('knowledge/' + entry.id + '/withdraw', {});
  assert(!(await ask(question)).body.includes('白玉厅'));
  assert((await a.request('knowledge')).gaps.some((g) => g.id === gap.id));
  console.log(
    'Missing question → indexed ' +
      entry.index +
      ' → served in ' +
      elapsed +
      'ms from publish; re-opened on withdrawal. Import ' +
      entry.importMs +
      'ms.'
  );
  const scope = {
    type: 'text',
    title: '角色范围',
    content: '朱鹭饲养点的代号是青荷。',
    agent: 'sales',
    skuScope: 'PUMA-VN3-42',
    collection: 'product',
  };
  await a.request('knowledge', scope);
  const label = '朱鹭饲养点的代号';
  assert(!(await search(label, { agent: 'support', sku: scope.skuScope })).answer?.includes('青荷'));
  assert(!(await search(label, { agent: 'sales', sku: 'OTHER' })).answer?.includes('青荷'));
  assert((await search(label, { agent: 'sales', sku: scope.skuScope })).answer?.includes('青荷'));
  const studio = await a.request('studio');
  await a.request('draft', { revision: 1, draft: { ...studio.draft, collections: ['service'], venue: 'ALL' } });
  assert(!(await search(label, { agent: 'sales', sku: scope.skuScope })).answer?.includes('青荷'));
  assert(!(await search('雨伞借还柜的解锁口令是什么？')).answer?.includes('蓝鲸七号'));
  assert((await ask('雨伞借还柜的解锁口令是什么？')).body.includes('蓝鲸七号'));
  console.log(
    'Permission filter before search: actor, agent, SKU, collection, venue, tenant; draft did not affect published visitor'
  );
} finally {
  await f.close();
}
