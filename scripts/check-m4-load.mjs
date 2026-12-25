import assert from 'node:assert/strict';
import { cpus, platform } from 'node:os';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { lab, guest, endpointMap } from './m4-lab-kit.mjs';

const f = await lab();
const tenants = 4,
  rounds = [
    { parallel: 8, batches: 4 },
    { parallel: 32, batches: 5 },
    { parallel: 96, batches: 4 },
  ];
const question = '云港夜航休息室的专用识别图案是什么？';
const marks = ['喜鹊牡丹', '翠竹团扇', '苍松白鹤', '海棠花窗'];
const quantile = (values, p) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1];
const results = [];
try {
  const instances = [];
  for (let i = 0; i < tenants; i++) {
    const a = f.client();
    await a.request('trial', {});
    await a.request('knowledge', {
      type: 'text',
      title: '夜航标识',
      content: '云港夜航休息室的专用识别图案是' + marks[i] + '。',
    });
    const m = endpointMap(await a.request('studio'));
    instances.push({ a, m, mark: marks[i] });
    const probe = guest(f.origin, m.web);
    await probe.start();
    assert((await probe.ask(question)).messages.at(-1).body.includes(marks[i]));
    await probe.act('finish', { resolved: true });
  }
  let total = 1;
  for (const { parallel, batches } of rounds) {
    const samples = {},
      errors = [];
    async function time(name, request) {
      const start = performance.now();
      try {
        return await request();
      } catch (e) {
        errors.push(e.name);
        throw e;
      } finally {
        (samples[name] ??= []).push(Number((performance.now() - start).toFixed(2)));
      }
    }
    const start = performance.now();
    for (let b = 0; b < batches; b++) {
      const clients = Array.from({ length: parallel }, async (_, i) => {
        const { a, m, mark } = instances[i % tenants];
        const channel = ['web', 'widget', 'app'][(b + i) % 3];
        const w = guest(f.origin, m[channel], { from: channel === 'widget' ? f.partner().site : undefined });
        await time('config', () => w.request('config'));
        const thread = await time('start', () => w.start());
        const answer = await time('answer', () => w.ask(question));
        const body = answer.messages.at(-1).body;
        assert(
          body.includes(mark) && !marks.some((k) => k !== mark && body.includes(k)),
          'Scoped answer mismatch'
        );
        const read = await time('current', () => w.request('current'));
        assert.equal(read.id, thread.id);
        if (i < tenants) {
          const { rows } = await time('operations', () => a.request('threads'));
          assert(rows.some((r) => r.id === thread.id));
          const other = instances[(i + 1) % tenants].a;
          await time('denied', () => other.request('threads/' + thread.id, null, 404));
        }
        await time('finish', () => w.act('finish', { resolved: true }));
        await time('rate', () => w.act('rate', { rating: 4 }));
      });
      const outcomes = await Promise.allSettled(clients);
      const failure = outcomes.find((r) => r.status === 'rejected');
      if (failure) throw failure.reason;
      total += parallel / tenants;
    }
    const duration = performance.now() - start,
      all = Object.values(samples).flat();
    const summary = Object.fromEntries(
      Object.entries({ ...samples, all }).map(([k, v]) => [
        k,
        { count: v.length, p50: quantile(v, 0.5), p95: quantile(v, 0.95), max: Math.max(...v) },
      ])
    );
    for (const { a } of instances) {
      const { service } = await a.request('report');
      assert.equal(service.sessions, total);
      assert.equal(service.rated, total - 1);
      assert.equal(service.ratio, 1);
    }
    assert.equal(errors.length, 0);
    results.push({
      parallel,
      batches,
      ms: Math.round(duration),
      requestsPerSecond: Math.round((all.length * 1000) / duration),
      errors,
      summary,
      samples,
    });
    console.log(
      'Local mixed HTTP ' +
        JSON.stringify({
          tenants,
          parallel,
          batches,
          summary,
          errors: errors.length,
          rps: results.at(-1).requestsPerSecond,
        })
    );
  }
  if (process.env.LIVEX_EVIDENCE)
    await writeFile(
      join(process.env.LIVEX_EVIDENCE, 'load.json'),
      JSON.stringify(
        {
          at: new Date().toISOString(),
          tenants,
          profile: 'loopback HTTP, warmed PostgreSQL + keyword index, no media',
          platform: platform(),
          cpu: cpus()[0]?.model,
          node: process.version,
          results,
        },
        null,
        2
      )
    );
  console.log(
    'Cross-tenant answers, 404 isolation, independent session and rating counts reconciled for every tenant.'
  );
} finally {
  await f.close();
}
