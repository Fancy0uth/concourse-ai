import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import express from 'express';
import { createKnowledge, indexChunks, parsePdf, split, answerFromHit } from '../knowledge.mjs';
import { agents, clean, str, pick, redact, digest, check, can, Problem, uuid, venueCode } from './base.mjs';
import { office, readSource } from './importers.mjs';

import { parseExpert, expertRoutes } from './expert.mjs';

const metadata = (item) => {
  const { chunks, fingerprint, addressFingerprint, ...meta } = item;
  return { ...meta, chunkCount: chunks.length, excerpt: item.answer || chunks[0].text.slice(0, 140) };
};
async function extract(type, raw, source) {
  if (type === 'pdf') {
    check(Buffer.isBuffer(raw) && raw.subarray(0, 5).toString() === '%PDF-', 422, '请选择 PDF 文件。');
    try {
      return await parsePdf(raw);
    } catch {
      throw new Problem(422, '无法解析该 PDF，请检查加密状态、扫描识别和页数。');
    }
  }
  if (type === 'url') return { pages: await readSource(source) };
  if (type === 'docx' || type === 'xlsx') return { pages: await office(raw, type) };
  if (type === 'csv') {
    try {
      return { pages: [new TextDecoder('utf-8', { fatal: true }).decode(raw).replaceAll(',', '\t')] };
    } catch {
      throw new Problem(422, '请保存为 UTF-8 CSV。');
    }
  }
  return { pages: [str(raw, 220000)] };
}

async function build(type, input, raw, source) {
  const start = Date.now();
  const skuScope = str(input.skuScope || 'ALL', 64);
  check(/^[a-zA-Z0-9_-]+$/.test(skuScope) && skuScope !== 'INTERNAL_HR', 400, '请填写有效的商品编号。');
  const agent = pick(input.agent || 'all', ['all', ...agents]);
  const collection = pick(input.collection || 'service', ['service', 'product', 'policy']);
  const audience = agent === 'hr' ? 'internal' : pick(input.audience || 'public', ['public', 'internal']);
  const venue = venueCode(input.venue || 'ALL');
  const title = clean(input.title, 100);
  const { pages: original, ocrPages = [], reviewPages = [] } = await extract(type, raw, source);
  const pages = original.map((page) => redact(page).sanitized);
  check(pages.join('').length <= 220000 && pages.length <= 160, 422, '一次最多导入 22 万字和 160 页。');
  const pieces = split(pages);
  check(pieces.length && pieces.length <= 1000, 422, '文档为空或分段过多。');
  const indexed = await indexChunks(pieces);
  return {
    title,
    audience,
    collection,
    agent,
    skuScope,
    venue,
    sourceType: type,
    ...(type === 'url' ? { sourceKey: source.id, addressFingerprint: digest(source.url) } : {}),
    tags: [],
    category: collection,
    pageCount: pages.length,
    ocrPages,
    reviewPages,
    fingerprint: digest(JSON.stringify([pages, audience, collection, agent, skuScope, venue])),
    updatedAt: new Date().toISOString(),
    importMs: Date.now() - start,
    ...indexed,
  };
}

async function save(q, record, gap, bytes = null) {
  const pending = record.sourceType === 'expert';
  if (gap && pending) record = { ...record, gap: uuid(gap) };
  const doc = { ...record, id: 'kb-' + randomUUID(), tenant: q.org };
  const count = await q.run(
    `INSERT INTO documents(id,doc,fingerprint,created_by,pending,attachment) VALUES($1,$2,$3,$4,$5,$6)
    ON CONFLICT(tenant_id,fingerprint) DO NOTHING`,
    [doc.id, doc, doc.fingerprint, q.actor, pending, bytes]
  );
  check(count, 409, '此范围已有相同内容。');
  if (gap && !pending)
    check(
      await q.run('UPDATE gaps SET resolved=$1 WHERE id=$2 AND resolved IS NULL', [doc.id, uuid(gap)]),
      409,
      '此缺口已被处理。'
    );
  await q.audit(pending ? 'expert.submit' : 'knowledge.publish', doc.id, {
    type: doc.sourceType,
    audience: doc.audience,
    pages: doc.pageCount,
    mode: doc.index,
  });
  q.notify('admin');
  return { ...metadata(doc), pending };
}

export function workspaceKnowledge({ sources }) {
  let sample;
  async function prepare(q) {
    // Only the bundled synthetic sample can share the initial parse. IDs,
    // publication state and index changes are stored per organization.
    sample ??= readFile(new URL('../../docs/samples/T2-guide.pdf', import.meta.url))
      .then((raw) => build('pdf', { title: 'T2 旅客服务手册', venue: 'T2' }, raw))
      .catch((e) => {
        sample = null;
        throw e;
      });
    await save(q, await sample);
    for (const sku of ['WYZE-CAM-V4', 'WYZE-CAM-PAN3']) {
      await save(
        q,
        await build(
          'text',
          { title: sku + ' 试用开箱指南', agent: 'support', collection: 'product', skuScope: sku },
          sku +
            ' 试用开箱与排障。摄像机无法配网、连不上或指示灯异常时，第一步核对包装上的型号和配件，第二步检查供电线是否接好。仍未解决时记录指示灯状态，联系人工支持。'
        )
      );
    }
    await save(
      q,
      await build(
        'text',
        { title: '员工服务制度', audience: 'internal', agent: 'hr', collection: 'policy' },
        '试用空间制度。员工报销需上传凭据并由主管审核。申请年假请先确认可用天数。IT 故障请附设备编号。'
      )
    );
  }
  async function scoped(q, config, { employee = false, agent = 'support', sku = 'ALL' } = {}) {
    const audience = employee ? 'internal' : 'public';
    const docs = await q.all(
      `SELECT doc FROM documents WHERE NOT pending AND
      doc->>'audience' IN ('public',$1) AND doc->>'agent' IN ('all',$2)
      AND doc->>'collection'=ANY($3::text[]) AND doc->>'skuScope' IN ('ALL',$4)
      AND doc->>'venue' IN ('ALL',$5) AND doc->>'tenant'=$6`,
      [audience, config.agents.includes(agent) ? agent : 'all', config.collections, sku, config.venue, q.org]
    );
    const state = { knowledgeBase: docs.map((r) => r.doc) };
    const kb = createKnowledge({ state, sanitize: redact, tenant: q.org });
    return { kb, audience };
  }
  async function search(q, text, config, opts = {}) {
    const { kb, audience } = await scoped(q, config, opts);
    const hits = await kb.search(text, { sku: opts.sku, audience, venue: config.venue });
    if (!hits.length) return [];
    const valid = await q.all(
      `SELECT id,doc->>'skuScope' AS sku,doc->'media' AS media,doc->>'answer' AS answer
      FROM documents WHERE NOT pending AND id=ANY($1::text[]) FOR SHARE`,
      [hits.map((h) => h.id)]
    );
    return hits
      .filter((h) => valid.some((v) => v.id === h.id))
      .map(({ content, ...h }) => {
        const doc = valid.find((v) => v.id === h.id);
        return { ...h, skuScope: doc.sku, ...(doc.answer ? { quote: doc.answer, media: doc.media } : {}) };
      });
  }
  async function hints(q, config) {
    const { kb } = await scoped(q, config);
    return kb.publicQuestions();
  }
  function install(api, { identity, authorize }) {
    expertRoutes(api, authorize);
    api.get(
      '/knowledge',
      authorize('knowledge', async (q) => ({
        documents: (
          await q.all('SELECT doc,pending,created_by,reviewed_at FROM documents ORDER BY created_at DESC')
        ).map(({ doc, pending, created_by, reviewed_at }) => ({
          ...metadata(doc),
          pending,
          reviewed_at,
          mayApprove: pending && q.actor !== created_by,
        })),
        gaps: await q.all(
          'SELECT id,question,occurrences,created_at FROM gaps WHERE resolved IS NULL ORDER BY created_at DESC LIMIT 60'
        ),
        sources: sources(q.org).map(({ id, label }) => ({ id, label })),
      }))
    );
    const busy = new Set();
    api.post(
      '/knowledge',
      express.raw({
        type: ['application/pdf', 'application/octet-stream', 'multipart/form-data'],
        limit: '15mb',
      }),
      async (req, res, next) => {
        let tenant;
        try {
          const user = await identity(req);
          check(can(user.role, 'knowledge'), 403, '不能编辑知识库。');
          check(!busy.has(user.org) && busy.size < 3, 429, '文档索引任务正在执行，请稍后再试。');
          tenant = user.org;
          busy.add(tenant);
          const expert = req.is('multipart/form-data') ? await parseExpert(req) : null;
          const binary = Buffer.isBuffer(req.body);
          const input = expert?.input || (binary ? req.query : req.body);
          const type = expert
            ? 'expert'
            : pick(input.type, binary ? ['pdf', 'docx', 'xlsx', 'csv'] : ['text', 'url']);
          const source = sources(tenant).find((s) => s.id === input.source);
          const record = await build(
            type,
            input,
            expert ? expert.question + '\n' + expert.answer : binary ? req.body : input.content,
            source
          );
          if (expert) {
            record.answer = expert.answer;
            record.media = expert.media;
            record.fingerprint = digest(JSON.stringify(['expert', record.fingerprint, expert.hash]));
          }
          // Re-check authentication and membership after slow OCR/embedding.
          await authorize('knowledge', async (q) => {
            check(q.org === tenant && q.actor === user.actor, 409, '身份发生变化，请重新上传。');
            return save(q, record, input.gap, expert?.bytes);
          })(req, res, next);
        } catch (error) {
          next(error);
        } finally {
          if (tenant) busy.delete(tenant);
        }
      }
    );
    api.post(
      '/knowledge/search',
      authorize('knowledge', async (q, _u, req) => {
        const { agent = 'support', sku = 'ALL', query } = req.body;
        pick(agent, agents);
        const config = (await q.one('SELECT draft FROM studio')).draft;
        const hits = await search(q, clean(query, 500), config, {
          agent,
          sku: str(sku, 64),
          employee: agent === 'hr',
        });
        return { hits, answer: hits.length ? answerFromHit(hits[0]) : null };
      })
    );
    api.post(
      '/knowledge/:id/sync',
      authorize('knowledge', async (q, _u, req) => {
        check(!busy.has(q.org) && busy.size < 3, 429, '已有知识任务进行中。');
        const old = await q.one("SELECT doc FROM documents WHERE id=$1 AND doc->>'sourceType'='url'", [
          req.params.id,
        ]);
        check(old?.doc.sourceKey, 409, '只有重新登记的授权网页可同步。');
        const source = sources(q.org).find(
          (s) => s.id === old.doc.sourceKey && digest(s.url) === old.doc.addressFingerprint
        );
        check(source, 403, '来源已失效或地址更换，请重新登记。');
        busy.add(q.org);
        try {
          const updated = await build('url', old.doc, null, source);
          const current = await q.one('SELECT doc FROM documents WHERE id=$1 FOR UPDATE', [req.params.id]);
          check(current?.doc.updatedAt === old.doc.updatedAt, 409, '资料已变更，请刷新再试。');
          const changed = updated.fingerprint !== old.doc.fingerprint;
          let record = metadata(old.doc);
          if (changed) {
            record = await save(q, updated);
            await q.run('UPDATE gaps SET resolved=$1 WHERE resolved=$2', [record.id, old.doc.id]);
            await q.run('DELETE FROM documents WHERE id=$1', [old.doc.id]);
          }
          await q.audit('knowledge.sync', record.id, { changed, previous: old.doc.id });
          return { changed, record };
        } finally {
          busy.delete(q.org);
        }
      })
    );
    api.post(
      '/knowledge/:id/withdraw',
      authorize('knowledge', async (q, _u, req) => {
        const item = await q.one('DELETE FROM documents WHERE id=$1 RETURNING id', [req.params.id]);
        check(item, 404, '没有找到该文档。');
        await q.run('UPDATE gaps SET resolved=null WHERE resolved=$1', [item.id]);
        await q.audit('knowledge.withdraw', item.id);
        q.notify('admin');
      })
    );
    api.post(
      '/knowledge/:id/rebuild',
      authorize('knowledge', async (q, _u, req) => {
        const item = await q.one('SELECT doc,pending,created_by FROM documents WHERE id=$1 FOR UPDATE', [
          req.params.id,
        ]);
        check(item, 404, '文档已撤回。');
        const indexed = await indexChunks(item.doc.chunks.map(({ text, page }) => ({ text, page })));
        check(indexed.index === 'hybrid', 503, '向量服务不可用，保留原索引。');
        const doc = { ...item.doc, ...indexed, updatedAt: new Date().toISOString() };
        await q.run('UPDATE documents SET doc=$1 WHERE id=$2', [doc, doc.id]);
        await q.audit('knowledge.reindex', doc.id);
        return {
          ...metadata(doc),
          pending: item.pending,
          mayApprove: item.pending && q.actor !== item.created_by,
        };
      })
    );
  }
  return { install, search, prepare, hints };
}
