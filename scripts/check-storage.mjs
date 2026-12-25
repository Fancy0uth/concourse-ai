import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { project } from './runtime.mjs';
import { testServer } from './test-server.mjs';

const app = await testServer();
const { api, dir } = app;
const json = join(dir, 'livex-db.json');
const sql = join(dir, 'livex-sandbox.sqlite');
const sampleKey = 'local-test-only-' + crypto.randomUUID();
const labels = ['138-1234-5678', 'invalid+lab@example.org', '11010119900307123X', '4111 1111 1111 1111', '１３８１２３４５６７８'];
const message = '咨询客户 ' + labels.join('，邮箱或号码 ') + '，有新消息吗？';
const ensureClean = (what, data) => {
  const text = typeof data === 'string' ? data : JSON.stringify(data);
  for (const source of [...labels, sampleKey, '13812345678']) {
    assert.ok(!text.includes(source), 'unexpected unredacted field in ' + what);
  }
};
const calls = [];
const model = createServer(async (req, res) => {
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req) body += chunk;
  calls.push({ body, correct: req.headers.authorization === 'Bearer ' + sampleKey });
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content: '这里是本机测试回复 ' + message } }] }));
});
async function rejectBad(file, bad, reason) {
  const backup = await readFile(file);
  await writeFile(file, bad);
  const run = spawnSync(process.execPath, ['server/index.mjs'], {
    env: { ...process.env, LIVEX_DATA_DIR: dir, LIVEX_HOST: '127.0.0.1', PORT: '0' },
    cwd: project, windowsHide: true, timeout: 5500, encoding: 'utf8',
  });
  assert.ok(!run.error && run.status > 0, 'expected refused startup');
  assert.match(run.stderr, reason);
  assert.equal(await readFile(file, 'utf8'), bad);
  await writeFile(file, backup);
}
try {
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  const url = 'http://127.0.0.1:' + model.address().port;
  await writeFile(json, JSON.stringify({
    llmConfig: { baseUrl: url, apiKey: sampleKey, enabled: true },
    guardrails: { piiRedaction: false, maxAutonomousRefundYuan: 200 },
    analytics: { qrHandoffs: 118 }, customExtension: { keep: 'M0' },
    venues: [{id:'b12',name:'B12 登机口（飞往旧金山 UA858）',enName:'Gate B12 (Flight UA858 to SFO)',x:51},
      {id:'local',name:'自有大堂',x:25}],
  }));
  await app.start();
  const bootstrap = await api('bootstrap');
  ensureClean('bootstrap', bootstrap);
  assert.deepEqual(bootstrap.venues, [
    {id:'b12',name:'B12 登机口（T2 示例）',enName:'Gate B12 (T2 demo)',x:51},
    {id:'local',name:'自有大堂',x:25}
  ]);
  assert.equal(bootstrap.guardrails.piiRedaction, true);
  const required = await api('settings', { guardrails: { piiRedaction: false, requireCitation: false } });
  assert.equal(required.guardrails.piiRedaction, true);
  assert.equal(required.guardrails.requireCitation, true);
  const digital = await api('chat', { message, channel: 'web', agentRole: 'support' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].correct, true);
  ensureClean('model request', calls[0].body);
  assert.match(calls[0].body, /已脱敏:EMAIL/);
  assert.match(calls[0].body, /已脱敏:PHONE/);
  assert.match(calls[0].body, /已脱敏:ID_CARD/);
  assert.match(calls[0].body, /已脱敏:CARD/);
  assert.equal(digital.assistantMessage.usedExternalLLM, true);
  ensureClean('model reply', digital);
  const guard = await api('chat', { message: '退款 8888 ' + message });
  assert.equal(guard.assistantMessage.usedExternalLLM, false);
  const support = async (message, skuScope) => {
    const { assistantMessage: reply } = await api('chat', { message, channel: 'web', agentRole: 'support', skuScope });
    assert.equal(reply.usedExternalLLM, false);
    return reply;
  };
  const setup = await support('Wyze Cam v4 摄像机红灯离线，连不上 Wi-Fi 怎么办？');
  assert.match(setup.text, /样例指南/);
  assert.equal(setup.uiPayload.steps.length, 3);
  assert.equal(setup.ragHits[0].id, 'kb-wyze-cam');
  assert.match(setup.text, /单按一次/);
  assert.doesNotMatch(JSON.stringify(setup), /10 秒|88%/);
  assert.equal((await support('连不上 Wi-Fi', 'WYZE-CAM-V4')).uiPayload.type, 'troubleshoot');
  for (const [text, sku] of [
    ['摄像机离线'], ['Wyze Cam Pan v3 离线'], ['Wyze Cam v4 离线', 'WYZE-CAM-PAN3'],
    ['Wyze Cam v4 和 Pan v3 都连不上'], ['Wyze Cam v4 屏幕损坏'],
  ]) {
    const response = await support(text, sku);
    assert.match(response.text, /没有找到/);
    assert.doesNotMatch(JSON.stringify(response), /SETUP|2\.4 GHz|kb-wyze-cam|sandbox_inventory_query/);
  }
  assert.match((await support('摄像机离线，转人工')).text, /已创建本机售后工单/);
  assert.match((await support('不要建工单')).text, /没有建单/);
  await api('kb/kb-wyze-cam', undefined, { method: 'DELETE' });
  assert.match((await support('Wyze Cam v4 离线')).text, /没有找到/);
  assert.equal(calls.length, 1, 'business results and guide failures must not go to the model');
  const session = 'sessions/' + digital.sessionId;
  await api(session + '/takeover', { enabled: true });
  const paused = await api('chat', { message, sessionId: digital.sessionId });
  assert.equal(paused.assistantMessage, null);
  ensureClean('operator', await api(session + '/operator-reply', { text: message }));
  assert.equal(calls.length, 1);
  await api('settings', { llmConfig: { baseUrl: url + '/?key=' + sampleKey } }, { status: 400 });
  const settings = await api('settings', { llmConfig: { baseUrl: url + '/changed', enabled: true } });
  assert.equal(settings.llmConfig.enabled, false);
  const { secret } = await api('visit/start', {});
  ensureClean('visitor reply', await api('visit/chat', { message }, { key: secret }));
  const before = await api('shop/report');
  await app.stop();
  const saved = await readFile(json, 'utf8');
  ensureClean('JSON snapshot', saved);
  assert.ok(!saved.includes(secret));
  assert.equal(JSON.parse(saved).customExtension.keep, 'M0');
  const rejected = /Existing database unreadable/;
  for (const bad of ['{"ignore":', 'null', '[]', '{"knowledgeBase":{}}', '{"visits":[]}']) {
    await rejectBad(json, bad, rejected);
  }
  await rejectBad(sql, 'deliberate invalid SQLite contents'.repeat(40), /not a database|malformed/i);
  assert.equal(await readFile(json, 'utf8'), saved);
  await app.start();
  assert.equal((await api('bootstrap')).llmConfig.enabled, false);
  assert.deepEqual(await api('shop/report'), before);
  await api('visit/current', undefined, { key: secret });
  console.log('Passed M0 JSON, legacy key, phone/card/ID/email masking, operator and model, scoped manual + revocation, blocked actions, corrupt JSON + SQLite refusal and paired restore');
} finally {
  model.close();
  await app.close();
}
