import { matchesSample } from './legacy-support.mjs';
import { randomUUID, createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import express from 'express';
import { embed, mediaCall } from './media.mjs';

import { split, terms, rankPassages } from './passage-search.mjs';
export { split };

const TENANT = 'local-studio';
const VENUE = 'T2';

export async function parsePdf(raw) {
  const ocr = await mediaCall('status', {}, 1600).then(s => !!s.ocr).catch(() => false);
  return new Promise((resolve, reject) => {
    const data = new Uint8Array(raw).buffer;
    const worker = new Worker(new URL('./pdf-worker.mjs', import.meta.url), {
      workerData: { raw: data, ocr }, transferList: [data], resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    const timer = setTimeout(() => done({ error: '解析超时，请拆分文档。' }), ocr ? 180000 : 30000);
    let finished = false;
    function done({ pages, error, ocrPages, reviewPages }) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      void worker.terminate();
      if (error) reject(new Error(error));
      else resolve({ pages, ocrPages, reviewPages });
    }
    worker.on('message', async msg => {
      if (!msg.buffer) return done(msg);
      const result = await mediaCall('ocr', Buffer.from(msg.buffer), 16000)
        .catch(() => ({ text: '', uncertain: true }));
      if (!finished) worker.postMessage(result);
    });
    worker.once('error', () => done({ error: '解析失败，请检查 PDF。' }));
    worker.once('exit', () => done({ error: '文档过大或格式不受支持。' }));
  });
}

function cosine(a, b) {
  const x = Buffer.from(a, 'base64');
  const y = Buffer.from(b, 'base64');
  if (x.length !== 512 || y.length !== x.length) return 0;
  let dot = 0, p = 0, q = 0;
  for (let i = 0; i < x.length; ++i) {
    const u = x.readInt8(i);
    const v = y.readInt8(i);
    dot += u * v;
    p += u * u;
    q += v * v;
  }
  return dot / (Math.sqrt(p * q) || 1);
}

export function answerFromHit(hit) {
  return hit.quote + '\n来源《' + hit.title + '》' + (hit.page ? ' · 第 ' + hit.page + ' 页' : '') +
    (hit.sheet ? ' · 工作表 ' + hit.sheet : '') + (hit.ocr ? ' · 扫描识别，请核对原件' : '');
}

function restricted(doc) {
  // M0 seeds predate visibility metadata. Archive obsolete route and offer
  // snapshots for studio review. Visitors get the current graph and catalog.
  return doc.skuScope === 'INTERNAL_HR' || doc.audience === 'internal' ||
    ['kb-retention-policy', 'kb-puma-stock', 'kb-airport-b12', 'kb-starbucks-lounge'].includes(doc.id);
}

function allowed(doc, { audience, sku, venue, tenant = TENANT }) {
  if ((doc.tenant || TENANT) !== tenant || doc.withdrawnAt) return false;
  if (doc.venue && doc.venue !== 'ALL' && doc.venue !== venue) return false;
  if (restricted(doc) && audience !== 'internal') return false;
  return !doc.skuScope || ['ALL', 'INTERNAL_HR', sku].includes(doc.skuScope);
}

function summary(doc) {
  const { chunks, fingerprint, ...rest } = doc;
  return { ...rest, ...(restricted(doc) && { audience: 'internal' }), ...(chunks && { chunkCount: chunks.length }) };
}

export async function indexChunks(chunks) {
  let model;
  const vectors = [];
  for (let i = 0; i < chunks.length; i += 16) {
    const batch = await embed(chunks.slice(i, i + 16).map(chunk => chunk.text));
    if (!batch || (model && model !== batch.model)) return { chunks, index: 'keyword' };
    model = batch.model;
    vectors.push(...batch.vectors);
  }
  return { index: 'hybrid', model, chunks: chunks.map((chunk, i) => ({ ...chunk, vector: vectors[i] })) };
}

export function createKnowledge({ state, sanitize, persist, log, tenant = TENANT }) {
  const list = () => state.knowledgeBase.map(summary);
  const cached = new WeakMap();
  function passages(doc) {
    if (cached.has(doc)) return cached.get(doc);
    const chunks = doc.chunks || split([sanitize(doc.content || '').sanitized]);
    const result = chunks.map((chunk,index) => ({
      chunk, doc, index, frequencies: terms(chunk.text), header: terms([doc.title, ...(doc.tags || [])].join(' ')),
    }));
    cached.set(doc, result);
    return result;
  }

  // Authorize before constructing the collection or computing corpus statistics.
  async function search(text, { sku, audience = 'public', venue = VENUE } = {}) {
    const scope = { sku, audience, venue, tenant };
    const docs = state.knowledgeBase.filter(doc => allowed(doc, scope) &&
      (doc.id !== 'kb-wyze-cam' || matchesSample(text)));
    const corpus = docs.flatMap(passages);
    const query = sanitize(text).sanitized.slice(0, 500);
    const tokens = terms(query);
    if (tokens.size === 0 || !corpus.length) return [];
    const qvec = docs.some(d => d.index === 'hybrid') ? await embed([query], true) : null;
    const current = new Set(state.knowledgeBase);
    return rankPassages({
      query, tokens, corpus, sku,
      visible: (doc) => current.has(doc) && allowed(doc, scope),
      similarity: (doc, chunk) => qvec && chunk.vector && doc.model === qvec.model
        ? cosine(chunk.vector, qvec.vectors[0]) : undefined,
    });
  }

  let busy = false;
  async function publish(req, res, pdf) {
    if (busy) return res.status(409).json({ error: '已有导入任务，请稍后重试。' });
    const input = pdf ? req.query : req.body || {};
    const str = (name, max) => sanitize(typeof input[name] === 'string' ? input[name].trim().slice(0, max) : '').sanitized;
    const title = str('title', 120);
    if ((input.audience != null && !['public', 'internal'].includes(input.audience)) ||
        (input.venue != null && !['T2', 'ALL'].includes(input.venue))) {
      return res.status(400).json({ error: '发布范围无效，请重新选择受众和场馆。' });
    }
    const skuScope = str('skuScope', 64) || 'ALL';
    const audience = input.audience === 'internal' || skuScope === 'INTERNAL_HR' ? 'internal' : 'public';
    const venue = input.venue === VENUE ? VENUE : 'ALL';
    if (!title || !/^[a-zA-Z0-9_-]+$/.test(skuScope)) return res.status(400).json({ error: '请填写标题及有效 SKU。' });
    if (pdf && (!Buffer.isBuffer(req.body) || !req.body.subarray(0, 8).toString().startsWith('%PDF-'))) {
      return res.status(400).json({ error: '请上传有效 PDF 文件。' });
    }
    if (!pdf && (typeof input.content !== 'string' || !input.content.trim() || input.content.length > 220000)) {
      return res.status(400).json({ error: '正文不能为空或超过 22 万字。' });
    }
    busy = true;
    try {
      const start = Date.now();
      const raw = pdf ? await parsePdf(req.body) : { pages: [input.content] };
      const pages = raw.pages.map(p => sanitize(p).sanitized);
      const fingerprint = createHash('sha256').update(JSON.stringify([pages, skuScope, audience, venue])).digest('hex');
      if (state.knowledgeBase.some(doc => doc.fingerprint === fingerprint && !doc.withdrawnAt)) {
        return res.status(409).json({ error: '相同范围已经收录这份内容。' });
      }
      const chunks = split(pages);
      if (!chunks.length || chunks.length > 1000) return res.status(422).json({ error: '文档为空或分块过多，请拆分后重试。' });
      const indexed = await indexChunks(chunks);
      const tags = Array.isArray(input.tags) ? input.tags.slice(0, 20) : str('tags', 240).split(/[,，\s]+/);
      const doc = {
        id: 'kb-' + randomUUID(), title, category: str('category', 70) || (pdf ? 'PDF 手册' : '业务知识'),
        tenant, venue, audience, skuScope, fingerprint,
        sourceType: pdf ? 'pdf' : (input.resolveGapId ? 'gap_resolved' : 'manual'),
        tags: tags.filter(t => typeof t === 'string' && t).map(t => sanitize(t.slice(0, 60)).sanitized),
        pageCount: pages.length, emptyPages: pages.filter(p => !p.trim()).length,
        ocrPages: raw.ocrPages, reviewPages: raw.reviewPages,
        content: chunks[0].text, updatedAt: new Date().toISOString(), importMs: Date.now() - start, ...indexed,
      };
      const oldGaps = state.knowledgeGaps;
      state.knowledgeBase.unshift(doc);
      if (input.resolveGapId) state.knowledgeGaps = oldGaps.filter(g => g.id !== input.resolveGapId);
      try { persist(); } catch (e) {
        state.knowledgeBase.shift();
        state.knowledgeGaps = oldGaps;
        throw e;
      }
      log('Studio · 知识库', '已发布 ' + doc.title + ' · ' + chunks.length + ' 段', 'Published');
      res.json({ item: summary(doc), knowledgeBase: list(), knowledgeGaps: state.knowledgeGaps });
    } catch (err) {
      const expected = /^(文档|解析|PDF|没有|请将)/.test(err.message);
      res.status(expected ? 422 : 500).json({ error: expected ? err.message : '索引发布失败，原文档未变更。' });
    } finally { busy = false; }
  }

  function install(app) {
    app.post('/api/kb', (req, res) => publish(req, res, false));
    app.post('/api/kb/pdf', express.raw({ type: 'application/pdf', limit: '15mb' }), (req, res) => publish(req, res, true));
    app.post('/api/kb/search', async (req, res, next) => {
      const { query, skuScope, audience, venue } = req.body || {};
      if (typeof query !== 'string' || !query.trim() || query.length > 500) return res.sendStatus(400);
      try {
        const hits = await search(query, { sku: skuScope, audience, venue });
        res.json({ hits, answer: hits.length ? answerFromHit(hits[0]) : null });
      } catch (error) { next(error); }
    });
    app.post('/api/kb/:id/reindex', async (req, res) => {
      const doc = state.knowledgeBase.find(k => k.id === req.params.id);
      if (!doc) return res.sendStatus(404);
      if (busy) return res.sendStatus(409);
      busy = true;
      try {
        const index = await indexChunks(passages(doc).map(({ chunk }) => ({ text: chunk.text, page: chunk.page })));
        if (index.index !== 'hybrid') return res.status(503).json({ error: 'BGE 暂不可用，保留原索引。' });
        const pos = state.knowledgeBase.indexOf(doc);
        if (pos < 0) return res.sendStatus(410);
        state.knowledgeBase[pos] = { ...doc, ...index };
        try { persist(); } catch (err) { state.knowledgeBase[pos] = doc; throw err; }
        res.json({ knowledgeBase: list() });
      } catch { res.status(500).json({ error: '重建索引失败。' }); } finally { busy = false; }
    });
    app.delete('/api/kb/:id', (req, res) => {
      const before = state.knowledgeBase;
      state.knowledgeBase = before.filter(doc => doc.id !== req.params.id);
      try { persist(); } catch (e) { state.knowledgeBase = before; throw e; }
      res.json({ knowledgeBase: list() });
    });
  }

  function legacyManual(sku, text) {
    return state.knowledgeBase.find(doc => doc.skuScope === sku && !doc.chunks &&
      (doc.id !== 'kb-wyze-cam' || matchesSample(text)) &&
      !['ALL', 'INTERNAL_HR'].includes(sku) && allowed(doc, { tenant, audience: 'public', sku, venue: VENUE }));
  }
  // Offer common T2 questions only when visitors may read the relevant PDF.
  // Expose a fixed question, never a title, raw passage, answer, or private tag.
  function publicQuestions() {
    const docs = state.knowledgeBase.filter(doc => doc.sourceType === 'pdf' &&
      allowed(doc, { tenant, audience: 'public', venue: VENUE }));
    return [
      [/雨伞借还柜.{0,8}解锁口令/, '借伞口令', '雨伞借还柜的解锁口令是什么？'],
      [/宠物托运柜台/, '宠物托运', '宠物托运柜台在哪里？'],
      [/失物招领处/, '失物招领', '失物招领处在哪里？'],
      [/行李寄存处/, '寄存时间', '行李寄存处几点关门？'],
    ].filter(([pattern]) => docs.some(doc => doc.chunks?.some(c => pattern.test(c.text))))
      .slice(0, 2).map(([, label, text]) => ({ label, text }));
  }
  return { search, list, install, legacyManual, publicQuestions };
}
