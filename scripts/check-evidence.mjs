// Verify the complete offline evidence set, across viewports and media chapters.
import assert from 'node:assert/strict';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { stat, readFile, writeFile, realpath } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { chrome } from './test-server.mjs';
import { project } from './runtime.mjs';
import { checks } from './parity-steps.mjs';
import { auditSources, mapAudit, fieldChecklist } from './parity-audit.mjs';

// Use a dedicated, trusted output directory produced by evidence:m4.
assert(process.env.LIVEX_EVIDENCE, '请设置 LIVEX_EVIDENCE');
const folder = await realpath(resolve(process.env.LIVEX_EVIDENCE));
const diff = relative(await realpath(project), folder);
assert(
  isAbsolute(diff) || diff.startsWith('..\\') || diff.startsWith('../') || diff === '..',
  '证据应在项目外'
);
for (const [name, marker] of [
  ['index.html', '<!DOCTYPE html>\n<!-- LiveX M4 evidence -->'],
  ['compat-media/index.html', '<!-- livex-evidence-v1 -->'],
]) {
  const file = join(folder, name);
  const rel = relative(folder, await realpath(file));
  assert(!isAbsolute(rel) && !rel.startsWith('..'));
  assert((await readFile(file, 'utf8')).startsWith(marker), '请先生成本机验收页');
}
// Recompute from individual observations. Timing thresholds are reported
// separately, so a slow measurement must remain visible in the report.
function distribution(observations) {
  const sorted = [...observations].sort((a, b) => a - b);
  assert(sorted.length && sorted.every((v) => Number.isFinite(v) && v >= 0));
  const at = (p) => sorted[Math.ceil(sorted.length * p) - 1];
  return { n: sorted.length, p50: at(0.5), p95: at(0.95), max: sorted.at(-1) };
}
async function verifyMeasurements() {
  const read = async (name) => JSON.parse(await readFile(join(folder, name + '.json'), 'utf8'));
  const load = await read('load');
  let requests = 0;
  for (const run of load.results) {
    const all = Object.values(run.samples).flat();
    for (const [name, samples] of Object.entries({ ...run.samples, all })) {
      const { n, ...times } = distribution(samples);
      assert.deepEqual(run.summary[name], { count: n, ...times }, 'HTTP ' + run.parallel + ' / ' + name);
    }
    requests += all.length;
  }
  const media = await read('m4-media');
  assert.equal(media.turns.length, media.distribution.total);
  assert.equal(media.turns.filter((turn) => turn.correct).length, media.distribution.correct);
  function checkSpans(row) {
    for (const key of ['tailMs', 'idleMs', 'queueMs', 'decodeMs']) {
      assert(
        Number.isInteger(row.recognition?.[key]) && row.recognition[key] >= 0,
        'Missing recognition timing: ' + key
      );
    }
  }
  media.turns.forEach(checkSpans);
  const languages = await read('languages');
  assert.deepEqual(languages.inputs, await read('languages-inputs'));
  for (const code of ['ja', 'ko']) {
    assert.equal(languages.inputs[code].repeatable, true);
    assert.match(languages.inputs[code].sha256, /^[a-f0-9]{64}$/);
  }
  languages.turns.forEach(checkSpans);
  const corpus = await read('language-samples');
  assert.equal(corpus.samples.length, 36);
  for (const [key, n] of [
    ['development', 24],
    ['additional', 12],
  ]) {
    const group = corpus.samples.filter((s) => s.group === key);
    assert.equal(group.length, n);
    for (const lang of ['ja', 'ko']) {
      assert.equal(group.filter((s) => s.lang === lang).length, n / 2);
      assert.equal(corpus.speed[lang], languages.inputs[lang].speed);
      assert.equal(corpus.seed, languages.inputs[lang].seed);
    }
    for (const s of group) {
      assert(s.reference && s.direct && s.decoded && s.keyword);
      const hasWord = (value) =>
        s.keyword.split('|').some((term) => value.replaceAll(' ', '').includes(term));
      assert.equal(s.directMatch, s.directLanguage === s.lang && hasWord(s.direct));
      assert.equal(s.decodedMatch, s.decodedLanguage === s.lang && hasWord(s.decoded));
    }
    const direct = group.filter((s) => s.directMatch).length,
      decoded = group.filter((s) => s.decodedMatch).length;
    const both = group.filter((s) => s.directMatch && s.decodedMatch).length;
    assert.deepEqual(corpus.stats[key], { n, direct, decoded, both });
  }
  const rounds = {};
  for (const engine of ['lite_avatar', 'lam_audio']) {
    const result = await read('compat-media/voice-' + engine);
    const samples = result.samples;
    assert.equal(result.engine, engine);
    for (const [key, field] of [
      ['all', 'firstAudioMs'],
      ['visible', 'firstPoseMs'],
      ['interruption', 'bargeMs'],
    ]) {
      const values = samples.map((s) => s[field]).filter((v) => v != null);
      assert.deepEqual(result[key], distribution(values), engine + ' / ' + key);
    }
    assert.equal(result.clarifications, samples.filter((r) => r.clarified).length);
    samples.forEach(checkSpans);
    for (const r of samples) {
      if (r.held || r.gateOutcome === 'held') {
        assert.equal(r.name, 'gate');
        assert.equal(r.gateOutcome, 'held');
        assert.equal(r.held, true);
        assert.equal(r.recognition.acoustic, 'gate_review');
        assert.equal(r.transcript, null);
        assert.equal(r.transcripts, 0);
        assert.equal(r.requests, 0);
        assert.equal(r.unchanged, true);
        assert.equal(r.spoken, '请先说字母，停一下，再说完整号码。');
        assert(r.firstAudioMs > 0);
      } else {
        assert.equal(typeof r.transcript, 'string');
        assert(r.transcript.trim());
      }
    }
    const gates = samples.filter((r) => r.name === 'gate');
    assert(gates.length > 0);
    for (const turn of gates) {
      assert(['routed', 'confirm', 'repeat', 'held'].includes(turn.gateOutcome));
      assert.equal(turn.clarified, turn.gateOutcome !== 'routed');
      if (turn.gateOutcome === 'routed') assert.match(turn.spoken, /B12.*165\s*(?:米|m)/);
      if (turn.gateOutcome === 'confirm') assert.match(turn.spoken, /请确认，您说的是|Do you mean/i);
      if (turn.gateOutcome === 'repeat') assert.match(turn.spoken, /请确认目的地|Which destination/i);
    }
    assert.equal(result.visible.n, samples.length);
    rounds[engine] = samples.length;
  }
  return { requests, workspace: media.turns.length, rounds };
}
const local = (p) => pathToFileURL(resolve(p)).href;
const browser = await chromium.launch({
  headless: true,
  executablePath: chrome,
  args: ['--autoplay-policy=no-user-gesture-required'],
});
const issues = [],
  info = { checkedAt: new Date().toISOString(), pages: [] };
async function verify(name, main) {
  const p = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  p.setDefaultTimeout(10000);
  p.on('pageerror', (e) => issues.push(e.message));
  p.on('console', (e) => {
    if (e.type() === 'error') issues.push(e.text().slice(0, 124));
  });
  p.on('requestfailed', (req) => {
    if (!/ABORTED/.test(req.failure()?.errorText || '')) issues.push(req.url().slice(-105));
  });
  await p.route(/^https?:/, (r) => {
    issues.push('unexpected network');
    return r.abort();
  });
  await p.goto(local(join(folder, name)));
  await p.evaluate(() => document.fonts.ready);
  if (!main)
    await p.waitForFunction(() =>
      Array.from(document.querySelectorAll('video[preload="auto"]')).every((v) => v.readyState >= 2)
    );
  const summary = { name };
  const missingFragments = await p
    .locator('a[href^="#"]')
    .evaluateAll((nodes) =>
      nodes.filter((a) => !document.getElementById(a.hash.slice(1))).map((a) => a.hash)
    );
  assert.deepEqual(missingFragments, []);
  const references = await p
    .locator('a,video,audio,img')
    .evaluateAll((nodes) => [...new Set(nodes.flatMap((n) => [n.href, n.src, n.poster]).filter(Boolean))]);
  // The media report has a manual link to the local kiosk. Check the
  // anchor here without opening a service during the offline test.
  if (!main) {
    const launch = 'http://127.0.0.1:3111/?kiosk';
    assert.equal(await p.locator(`a[href="${launch}"][target="_blank"][rel~="noopener"]`).count(), 1);
    const i = references.indexOf(launch);
    assert(i >= 0);
    references.splice(i, 1);
    summary.manualLaunch = launch;
  }
  const paths = new Set();
  for (const ref of references) {
    if (ref.startsWith('data:')) continue;
    assert(ref.startsWith('file:'), ref.slice(-65));
    const path = await realpath(fileURLToPath(ref)),
      rel = relative(folder, path);
    assert(
      !isAbsolute(rel) &&
        !rel.startsWith('..') &&
        !/^public-|\.env|backup|password|\.key|\.sqlite/i.test(rel),
      rel
    );
    if (paths.has(path)) continue;
    const file = await stat(path);
    assert(file.isFile() && file.size > 0, rel);
    paths.add(path);
  }
  summary.localFiles = paths.size;
  for (const width of [320, 390, 768, 1024, 1440]) {
    await p.setViewportSize({ width, height: width < 500 ? 844 : 960 });
    const extra = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (extra > 2) issues.push(name + ' ' + width + ' overflow +' + extra);
    if (width === 390 || width === 1440)
      await p.screenshot({ path: join(folder, (main ? 'evidence' : 'bench') + '-' + width + '.png') });
  }
  if (main) {
    assert.equal(await p.locator('a[href="./outerwear.json"]').count(), 1);
    assert.match(
      await p.locator('body').innerText(),
      /Tryton 7\.8 测试账套回读 LX-PUFFER-CITRUS，L 码，¥599/
    );
    const model = JSON.parse(await readFile(join(folder, 'selector.json'), 'utf8'));
    const misses = model.results.filter((record) => !record.ok);
    assert.equal(model.total - model.passed, misses.length);
    const decisions = p.getByRole('heading', { name: '语义选品 · 人工确认' }).locator('..');
    if (misses.length) {
      await decisions.locator('summary').click();
      const text = await decisions.innerText();
      for (const miss of misses)
        assert(text.includes(miss.text) && text.includes('预期 ' + miss.expected + '，实际 ' + miss.actual));
      await decisions.locator('summary').click();
    }
    if (model.clarification) {
      assert.equal(model.clarification.selectorCalls, 0);
      assert.equal(await decisions.locator('a[href="./field-category.png"]').count(), 1);
      for (const label of model.clarification.labels) assert((await decisions.innerText()).includes(label));
    }
    const timingRows = p.locator('[data-timing]');
    const media = JSON.parse(await readFile(join(folder, 'm4-media.json'), 'utf8'));
    assert.equal(await timingRows.count(), 5);
    const limits = { audio: 1200, web: 1200, app: 1200, visible: 2000, interrupt: 300 };
    for (const row of await timingRows.all()) {
      const key = await row.getAttribute('data-timing');
      const data = media.distribution[key],
        limit = limits[key];
      const measured = limit === 1200 ? data.p95 : data.max;
      const cells = await row.locator('td').allInnerTexts();
      assert.deepEqual(
        cells.slice(1, 5),
        [data.n, data.p50, data.p95, data.max].map((v) => String(v ?? '—'))
      );
      assert.equal(cells[7], !data.n ? '未测' : measured > limit ? '超出' : '达标');
    }
    await p.locator('#voice-detail summary').click();
    const parts = p.locator('[data-turn]:visible');
    assert.equal(await parts.count(), media.turns.length);
    for (const [i, t] of media.turns.entries()) {
      const { tailMs, idleMs, queueMs, decodeMs } = t.recognition;
      const values = await parts.nth(i).locator('td').allTextContents();
      assert.deepEqual(
        values.slice(1),
        [
          t.asrMs,
          tailMs,
          idleMs,
          queueMs,
          decodeMs,
          t.logicMs,
          t.synthesisMs,
          t.playbackMs,
          t.msToFirstSound,
        ].map(String)
      );
    }
    await p.locator('#voice-detail summary').click();
    const tabs = await p.locator('[data-audit]').all();
    const index = JSON.parse(await readFile(join(folder, 'audit.json'), 'utf8'));
    const suite = JSON.parse(await readFile(join(folder, 'suite.json'), 'utf8'));
    const special = JSON.parse(await readFile(join(folder, 'special-suite.json'), 'utf8'));
    const keys = new Set([...suite.suites, ...special.steps].map((s) => s.key));
    assert.equal(index.suiteFinished, suite.finished);
    assert.equal(index.specialFinished, special.finished);
    const downloading = p.waitForEvent('download');
    await p.getByRole('link', { name: '下载现场复核表' }).click();
    const sheet = await downloading;
    assert.equal(sheet.suggestedFilename(), 'LiveX-现场复核表.csv');
    const csv = await readFile(await sheet.path(), 'utf8');
    assert.equal(csv, fieldChecklist(index));
    const lines = csv.slice(1).trimEnd().split('\r\n');
    assert(csv.startsWith('\uFEFF'));
    assert.equal(lines.length, 43);
    assert.equal(lines.filter((s) => s.startsWith('"官网",')).length, 16);
    assert.equal(lines.filter((s) => s.startsWith('"PRD",')).length, 26);
    assert(lines.slice(1).every((s) => s.endsWith(',"","","",""')));
    assert(
      fieldChecklist({ ...index, publicTasks: [{ ...index.publicTasks[0], title: '\0\t=1+"2"' }] }).includes(
        `"'=1+""2""`
      )
    );
    summary.checklistRows = lines.length - 1;
    assert.equal(index.cases.length, 39);
    assert.equal(new Set(index.cases.map((c) => c.id)).size, 39);
    assert.equal(index.simulations.length, 8);
    for (const row of index.cases) {
      assert(row.scenario && row.expected && row.logs.length > 0 && !row.missing.length);
      assert(row.logs.every((file) => keys.has(file.slice(0, -4)) && file.endsWith('.log')));
    }
    const source = await auditSources();
    const mapped = mapAudit(source, keys);
    assert.deepEqual(mapped.simulations, index.simulations);
    assert.deepEqual(mapped.replacements, index.replacements);
    // Check the complete published list separately from the eight simulation rows.
    assert.deepEqual(index.replacements.map((row) => row.title), [
      '3111 初始配置、目录、路网与运营统计',
      '3211 建团队和首次发布',
      '店铺、冬装与分店',
      '商品语音与原厂表',
      '场馆与知识',
      '排班与额度',
      '个人订阅',
      '数字人、音色与模型',
      '连接器与本机协议服务',
    ]);
    assert.throws(
      () => mapAudit({ ...source, parity: source.parity.replace('G01、G02', 'G02') }, keys),
      /未覆盖/
    );
    assert.throws(
      () => mapAudit({ ...source, parity: source.parity.replace('G01、G02', 'G01、G01') }, keys),
      /唯一/
    );
    assert.throws(
      () =>
        mapAudit(
          {
            ...source,
            verification: source.verification.replace('erp、governance、providers', '../secret、providers'),
          },
          keys
        ),
      /没有对应/
    );
    summary.requirements = mapped.requirements.flatMap((item) => item.source).length;
    summary.fixes = mapped.fixes.flatMap((item) => item.source).length;
    assert.equal(tabs.length, 8);
    assert.equal(index.publicTasks.length, 16);
    summary.publicTasks = index.publicTasks.length;
    assert.deepEqual(
      index.publicTasks.map((t) => t.title),
      mapped.tasks.map((t) => t.title)
    );
    assert.throws(
      () => mapAudit({ ...source, parity: source.parity.replace('终端 · Kiosk', '终端 · Hologram') }, keys),
      /官网名称/
    );
    assert.throws(
      () =>
        mapAudit(
          { ...source, parity: source.parity.replace('`devices`、`rtc`', '`unknown-guide`、`rtc`') },
          keys
        ),
      /官网对照/
    );
    for (const row of index.publicTasks) {
      const task = mapped.tasks.find((t) => t.title === row.title);
      assert.equal(task.scope, row.scope);
      assert.equal(task.check, row.check);
      assert.deepEqual(
        task.source.map((r) => r.id),
        row.requirements
      );
      assert.deepEqual(
        task.logs.map((k) => k + '.log'),
        row.logs
      );
      assert.equal(row.missing.length, 0);
    }
    const search = p.locator('#audit-find'),
      items = p.locator('[data-phase]:visible');
    summary.audit = [];
    for (const [i, tab] of tabs.entries()) {
      await tab.click();
      const rows = await items.count();
      assert.equal(rows, [8, 4, 4, 7, 7, 9, 16, index.replacements.length][i]);
      assert.equal(await tab.getAttribute('aria-pressed'), 'true');
      summary.audit.push(rows);
      if (i === 0 || i === 7) {
        const expected = i === 0 ? index.simulations : index.replacements;
        const actual = await items.evaluateAll((list) =>
          list.map((item) => Array.from(item.children, (cell) => cell.textContent))
        );
        assert.deepEqual(
          actual,
          expected.map(({ title, scope, check }) => [title, scope, check])
        );
        continue;
      }
      assert.equal(await items.locator('details').count(), rows);
      for (const row of await items.all()) {
        const title = await row.locator('dt').innerText();
        const product = i === 6 ? index.publicTasks.find((t) => t.title === title) : null;
        if (i === 6) assert.ok(product, title);
        const ids = product ? product.requirements : title.split('、');
        await row.locator('summary').click();
        const links = await row
          .locator('details a')
          .evaluateAll((list) => list.map((a) => a.getAttribute('href').slice(2)));
        const rendered = await row.locator('details').innerText();
        for (const id of ids) {
          const record = index.cases.find((c) => c.id === id);
          assert(record && rendered.includes(record.expected), id);
          assert.deepEqual(links, product ? product.logs : record.logs);
        }
        await row.locator('summary').click();
      }
    }
    for (const term of [
      'G08',
      'M4.7',
      '退款',
      'SIP',
      '冬装',
      'A1',
      'B6',
      'TryOn',
      'Human Capital',
      'Hologram',
      '商品语音与原厂表',
      '排班与额度',
    ]) {
      await search.fill(term);
      assert((await items.count()) > 0);
      assert((await items.allTextContents()).every((value) => value.includes(term)));
    }
    await search.fill('DOES-NOT-EXIST');
    assert.equal(await items.count(), 0);
    await search.clear();
    assert.equal(await items.count(), index.replacements.length);
    for (const [hash, expected] of [
      ['audit', 8],
      ['product', 16],
      ['audit', 8],
    ]) {
      await p.locator('nav a[href="#' + hash + '"]').click();
      await p.waitForFunction(
        (n) =>
          Array.from(document.querySelectorAll('[data-phase]')).filter((row) => !row.hidden).length === n,
        expected
      );
    }
    for (const width of [390, 1440]) {
      await p.setViewportSize({ width, height: 950 });
      await p.locator('#audit').evaluate((el) => el.scrollIntoView());
      await p.screenshot({ path: join(folder, 'review-' + width + '.png') });
      await tabs[6].click();
      await p.locator('#audit').evaluate((el) => el.scrollIntoView());
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
      await p.screenshot({ path: join(folder, 'official-' + width + '.png') });
      await tabs[0].click();
    }
    const filters = await p.locator('[data-filter]').all();
    summary.groups = filters.length;
    summary.images = await p.locator('[data-group]').count();
    assert(filters.length >= 8);
    await p.evaluate(() =>
      document.querySelectorAll('[data-group] img').forEach((i) => (i.loading = 'eager'))
    );
    await p.waitForFunction(() =>
      Array.from(document.querySelectorAll('[data-group] img')).every(
        (img) => img.complete && img.naturalWidth > 0
      )
    );
    for (const button of filters) {
      await button.click();
      const cards = p.locator('[data-group]:visible');
      assert((await cards.count()) >= 1);
      await cards.first().click();
      const modal = p.locator('dialog[open]');
      await modal.waitFor();
      const title = await modal.locator('#caption').innerText();
      await p.keyboard.press('ArrowRight');
      if ((await cards.count()) > 1) assert.notEqual(await modal.locator('#caption').innerText(), title);
      await p.keyboard.press('ArrowLeft');
      assert.equal(await modal.locator('#caption').innerText(), title);
      await p.keyboard.press('Escape');
      await modal.waitFor({ state: 'hidden' });
    }
    const groups = await p.locator('.film').all();
    assert.equal(groups.length, 3);
    summary.films = [];
    for (const row of groups) {
      const v = row.locator('video');
      const list = await row.locator('[data-seek]').all();
      const times = [];
      for (const button of list) {
        const t = Number(await button.getAttribute('data-seek'));
        await button.click();
        await p.waitForFunction(
          ([v, t]) => !v.paused && !v.seeking && v.currentTime >= t + 0.03 && v.currentTime < t + 1.7,
          [await v.elementHandle(), t]
        );
        await v.evaluate((v) => {
          v.pause();
        });
        const actual = await v.evaluate((v) => v.currentTime);
        assert(actual >= t && actual - t < 2);
        times.push(t);
      }
      summary.films.push({
        seconds: await v.evaluate((v) => v.duration),
        width: await v.evaluate((v) => v.videoWidth),
        times,
      });
    }
    const raw = JSON.parse(await readFile(join(folder, 'm4-conversation.json'), 'utf8'));
    assert(raw.turns.length === 4 && raw.turns.every((t) => t.outputRms > 0.002));
    summary.successful = await p.locator('.main-results b.ok').count();
    assert.equal(summary.successful, 34);
    summary.supplementary = await p.locator('.breakdown b.ok').count();
    assert.equal(summary.supplementary, checks.length);
    assert.equal(await p.locator('.breakdown li a').count(), checks.length);
  } else {
    const gates = [],
      inputs = new Set();
    let turns = 0;
    for (const key of ['lite_avatar', 'lam_audio']) {
      const raw = JSON.parse(await readFile(join(folder, 'compat-media/voice-' + key + '.json'), 'utf8'));
      for (const sample of raw.samples) {
        turns++;
        inputs.add('voice/' + sample.name + '.wav');
        if (sample.name === 'gate') gates.push(sample.gateOutcome);
      }
    }
    const labels = await p.locator('[data-gate]').evaluateAll((nodes) => nodes.map((n) => n.dataset.gate));
    assert.deepEqual(labels, gates);
    summary.gates = gates;
    const audio = p.locator('audio');
    summary.audio = await audio.count();
    if (summary.audio) {
      assert.equal(summary.audio, turns);
      assert.deepEqual(
        new Set(await audio.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('src')))),
        inputs
      );
      for (const src of inputs) {
        const control = p.locator('audio[src="' + src + '"]').first();
        const duration = await control.evaluate(async (element) => {
          element.muted = true;
          await element.play();
          element.pause();
          return element.duration;
        });
        assert(Number.isFinite(duration) && duration > 0);
      }
      summary.distinctInputs = inputs.size;
    }
    for (const video of await p.locator('video').all()) {
      await video.evaluate((v) => {
        v.muted = true;
        return v.play();
      });
      assert((await video.evaluate((v) => v.videoWidth)) > 0);
      await video.evaluate((v) => v.pause());
    }
    summary.films = await p.locator('video').count();
    assert(summary.films >= 3);
  }
  await p.close();
  info.pages.push(summary);
}
try {
  info.measurements = await verifyMeasurements();
  await verify('index.html', true);
  await verify('compat-media/index.html', false);
  console.log(JSON.stringify(info));
  assert.deepEqual(issues, []);
  await writeFile(join(folder, 'evidence-checked.json'), JSON.stringify(info, null, 2));
} finally {
  await browser.close();
}
