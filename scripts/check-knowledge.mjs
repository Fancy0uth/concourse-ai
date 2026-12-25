import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { runPython, testServer } from './test-server.mjs';

const t = await testServer();
const { api } = t;
const ask = '雨伞借还柜的解锁口令是什么？';
const search = (query, scope) => api('kb/search', { query, ...scope });
async function upload(name, options = {}, status = 200) {
  return api('kb/pdf?' + new URLSearchParams({ title: name, ...options }),
    await readFile(join(t.dir, name + '.pdf')), { status, type: 'application/pdf' });
}

try {
  await runPython(['scripts/make-fixtures.py', t.dir]);
  await t.start();
  const { embeddings: hybrid, ocr } = await api('media/status');
  if (process.argv.includes('--live')) assert.equal(hybrid, true);
  assert.deepEqual((await api('visit/display')).publicQuestions, []);
  await upload('scan', {}, 422);
  if (process.argv.includes('--live')) {
    assert.ok(ocr && existsSync(join(t.dir, 'scanned.pdf')), 'Local OCR and a CJK font are required');
    const result = await upload('scanned');
    assert.deepEqual(result.item.ocrPages, [1]);
    const scanned = await search('宠物托运柜台在哪里');
    assert.equal(scanned.hits[0].ocr, true);
    assert.match(scanned.answer, /东区四号厅[\s\S]*第 1 页.*扫描识别/);
    assert.doesNotMatch(JSON.stringify(scanned), /13812345678/);
    console.log('PP-OCR scanned PDF', result.item.importMs, 'ms', scanned.answer.replace('\n', ' '));
  } else if (existsSync(join(t.dir, 'scanned.pdf'))) {
    await upload('scanned', {}, 422);
  }
  await upload('encrypted', {}, 422);
  await upload('internal', { audience: 'private' }, 400);
  await upload('internal', { venue: 'T3' }, 400);
  await api('kb/pdf?title=invalid', Buffer.from('not PDF'), { type: 'application/pdf', status: 400 });
  const { item } = await upload('manual', { title: '旅客手册', venue: 'T2' });
  const hints = (await api('visit/display')).publicQuestions;
  assert.ok(hints.some(h => h.text === ask));
  assert.doesNotMatch(JSON.stringify(hints), /蓝鲸七号|翠竹厅/);
  assert.equal(item.pageCount, 3);
  assert.equal(item.chunkCount, 3);
  assert.equal(item.index, hybrid ? 'hybrid' : 'keyword');
  assert.equal(item.chunks, undefined);
  await upload('manual', { venue: 'T2' }, 409);
  const start = performance.now();
  const result = await search(ask);
  assert.equal(result.hits[0].page, 2);
  assert.equal(result.hits[0].method, item.index);
  assert.match(result.answer, /蓝鲸七号。[\s\S]*旅客手册.*第 2 页/);
  assert.doesNotMatch(result.answer, /雪松|寄存/);
  assert.ok(performance.now() - start < 5000);
  assert.equal((await search('失物招领处的服务编号')).hits[0].page, 3);
  assert.ok(!(await search(ask, { venue: 'T3' })).hits.some(hit => hit.id === item.id));
  console.log('PDF page citation', result.answer.replaceAll('\n', ' '), 'index', item.index, 'import', item.importMs, 'ms');
  await upload('internal', { audience: 'internal' });
  await upload('sku', { skuScope: 'PUMA-VN3-42' });
  const privateQ = '内部通勤补贴在哪里办理？';
  const skuQ = '幻彩镜框的清洁步骤';
  assert.doesNotMatch(JSON.stringify(await search(privateQ)), /翠竹厅/);
  assert.match((await search(privateQ, { audience: 'internal' })).answer, /翠竹厅/);
  assert.doesNotMatch(JSON.stringify(await search(skuQ, { skuScope: 'WYZE-CAM-V4' })), /软布吸干/);
  assert.match((await search(skuQ, { skuScope: 'PUMA-VN3-42' })).answer, /软布吸干/);
  const { secret } = await api('visit/start', {});
  const chat = async (message, key = secret) => (await api('visit/chat', { message, audience: 'internal', skuScope: 'PUMA-VN3-42' }, { key })).session.messages.at(-1);
  assert.equal((await chat(ask)).ragHits[0].page, 2);
  assert.doesNotMatch(JSON.stringify(await chat(skuQ)), /软布吸干/);
  assert.doesNotMatch(JSON.stringify(await chat(privateQ)), /翠竹厅/);
  await api('kb/search', { query: privateQ, audience: 'internal' }, { key: secret, status: 403 });
  const { qrCodes, knowledgeBase } = await api('bootstrap');
  assert.doesNotMatch(JSON.stringify(knowledgeBase), /13812345678|vector|chunks/);
  for (const id of ['kb-retention-policy', 'kb-puma-stock', 'kb-airport-b12', 'kb-starbucks-lounge']) {
    assert.equal(knowledgeBase.find(d => d.id === id)?.audience, 'internal');
  }
  assert.doesNotMatch(JSON.stringify(await chat('价格敏感，取消挽留策略')), /kb-retention|高价值|Stripe|\$24\.5/);
  assert.doesNotMatch(JSON.stringify(await chat('会员优惠券')), /¥100|LIVEX100/);
  for (const sku of ['WYZE-CAM-V4', 'PUMA-VN3-42']) {
    const asset = qrCodes.find(q => q.sku === sku) || (await api('qrcodes', { title: sku, sku, batch: 'pdf' })).item;
    const phone = await api('visit/product', { assetId: asset.id });
    const scoped = await chat(skuQ, phone.secret);
    if (sku.startsWith('PUMA')) assert.match(scoped.text, /软布吸干/);
    else assert.doesNotMatch(JSON.stringify(scoped), /软布吸干/);
  }
  const digital = await api('chat', { message: ask, channel: 'web', agentRole: 'support' });
  assert.match(digital.assistantMessage.text, /蓝鲸七号/);
  const guard = await api('chat', { message: '退款 5000 ' + ask, channel: 'web' });
  assert.equal(guard.assistantMessage.ragHits.length, 0);
  await t.stop();
  assert.doesNotMatch(await readFile(join(t.dir, 'livex-db.json'), 'utf8'), /13812345678/);
  await t.start();
  assert.equal((await search(ask)).hits[0].page, 2);
  await api('kb/' + item.id, undefined, { method: 'DELETE' });
  assert.doesNotMatch(JSON.stringify(await search(ask)), /蓝鲸七号/);
  assert.ok(!(await api('visit/display')).publicQuestions.some(h => h.text === ask));
  await upload('manual', { audience: 'internal' });
  await upload('manual', { skuScope: 'PUMA-VN3-42' });
  assert.ok(!(await api('visit/display')).publicQuestions.some(h => h.text === ask));
  const reply = await chat(ask);
  assert.doesNotMatch(JSON.stringify(reply), /蓝鲸七号/);
  await api('kb', { title: '新口令', content: '雨伞借还柜的解锁口令更新为蓝天三号。' });
  assert.match((await search(ask)).answer, /蓝天三号/);
  await t.stop();
  await t.start({ LIVEX_MEDIA_KEY: '' });
  assert.match((await search(ask)).answer, /蓝天三号/);
  assert.doesNotMatch(JSON.stringify(await search(ask)), /蓝鲸七号/);
  const { item: fallback } = await api('kb', { title: '重建索引', content: '会议室预约服务位于兰花厅。' });
  assert.equal(fallback.index, 'keyword');
  const reindex = 'kb/' + fallback.id + '/reindex';
  await api(reindex, {}, { status: 503 });
  assert.match((await search('会议室预约服务')).answer, /兰花厅/);
  if (hybrid) {
    await t.stop();
    await t.start();
    const updated = await api(reindex, {});
    assert.equal(updated.knowledgeBase.find(d => d.id === fallback.id).index, 'hybrid');
    assert.equal((await search('会议室预约服务')).hits[0].method, 'hybrid');
    for (const d of updated.knowledgeBase.filter(d => ['scanned', '新口令'].includes(d.title))) {
      await api('kb/' + d.id, undefined, { method: 'DELETE' });
    }
    const { item: pilot } = await api('kb/pdf?title=T2&venue=T2',
      await readFile('docs/samples/T2-guide.pdf'), { type: 'application/pdf' });
    assert.equal(pilot.pageCount, 4);
    assert.deepEqual(pilot.ocrPages, [4]);
    await t.stop();
    await t.start();
    assert.deepEqual((await api('visit/display')).publicQuestions.map(q => q.label), ['借伞口令', '宠物托运']);
    const visitor = (await api('visit/start', {})).secret;
    for (const [question, page, answer] of [
      ['行李寄存处几点关门？', 1, /晚上十点/], [ask, 2, /蓝鲸七号/],
      ['失物招领处在哪里？', 3, /雪松二九/], ['宠物托运柜台在哪里？', 4, /东区四号厅[\s\S]*扫描识别/],
    ]) {
      const row = await chat(question, visitor);
      assert.match(row.text, answer);
      assert.equal(row.ragHits[0]?.id, pilot.id);
      assert.equal(row.ragHits[0]?.page, page);
      assert.equal(row.ragHits[0]?.method, 'hybrid');
    }
    const route = await chat('咖啡店在哪里？', visitor);
    assert.match(route.text, /星巴克/);
    assert.equal(route.ragHits.length, 0);
    assert.doesNotMatch((await chat('卫生间在哪里？', visitor)).text, /借伞|雨伞|蓝鲸/);
    const digitalRoute = msg => api('chat', { message: msg, channel: 'web', agentRole: 'support' });
    assert.equal((await digitalRoute('咖啡店在哪里？')).assistantMessage.uiPayload.venue.id, 'starbucks');
    assert.ok(!(await digitalRoute('卫生间在哪里？')).assistantMessage.uiPayload?.venue);
    console.log('Mixed T2 PDF: 4 pages after restart, reindex, SKU, visitor query routing', pilot.importMs, 'ms');
  }
  console.log('Passed invalid, encrypted, scanned, venue/role/SKU isolation, guard, visitor, digital, restart, withdrawal and offline lookup');
} finally { await t.close(); }
