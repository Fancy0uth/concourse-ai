import { createCipheriv, createDecipheriv, randomBytes, randomUUID, hkdfSync } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { isDeepStrictEqual } from 'node:util';
import { check, digest, integer, limiter, pick, Problem, route, same, str, uuid } from './base.mjs';
import { current } from './studio.mjs';

const eligibility = 'closed_at IS NULL AND expires_at>now()';
const policy = 'request-contact-v1';
const purposes = ['product', 'visit', 'support', 'demo'];
const steps = ['new', 'qualified', 'scheduled', 'converted', 'lost'];
const marker = (id, action) => 'crm:' + id + ':' + action;
const payload = (row) => ({ reference: row.id, purpose: row.purpose });

function contactVault(home, sandbox) {
  let key;
  function root() {
    if (key) {
      check(key.length === 32, 503, '联系信息密钥异常。');
      return key;
    }
    if (!sandbox) {
      const value = process.env.LIVEX_CONTACT_KEY;
      check(typeof value === 'string' && /^[0-9a-fA-F]{64}$/.test(value), 503, '未配置独立的联系信息密钥。');
      key = Buffer.from(value, 'hex');
    } else {
      const path = join(home, '.contact-key');
      try {
        key = readFileSync(path);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        const bytes = randomBytes(32);
        writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
        key = bytes;
      }
    }
    check(key.length === 32, 503, '联系信息密钥异常。');
    return key;
  }
  const derive = (org) => hkdfSync('sha256', root(), Buffer.from(org), Buffer.from('contact:v1'), 32);
  const aad = (org, r) =>
    Buffer.from(JSON.stringify([org, r.id, r.thread, r.contact_type, r.purpose, r.crm, r.policy]));
  return {
    seal(org, r, contact) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', derive(org), iv);
      cipher.setAAD(aad(org, r));
      const encrypted = Buffer.concat([cipher.update(contact, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    },
    open(org, r) {
      try {
        const buf = r.sealed;
        const reader = createDecipheriv('aes-256-gcm', derive(org), buf.subarray(0, 12));
        reader.setAuthTag(buf.subarray(12, 28));
        reader.setAAD(aad(org, r));
        return Buffer.concat([reader.update(buf.subarray(28)), reader.final()]).toString('utf8');
      } catch {
        throw new Problem(409, '联系信息未能通过校验。');
      }
    },
  };
}

export async function validateLead(q, b, job) {
  if (b.kind !== 'crm') return;
  const id = uuid(job.payload.reference);
  const r = await q.one(`SELECT *,${eligibility} AS usable FROM leads WHERE id=$1 FOR SHARE`, [id]);
  check(
    r?.crm &&
      r.policy === policy &&
      isDeepStrictEqual(payload(r), job.payload) &&
      job.nonce === marker(id, job.action),
    409,
    '此线索未授权或内容发生变化。'
  );
  if (job.action === 'lead') {
    check(job.actor && r.usable && r.status !== 'new', 409, '需要有效的授权和已筛选的线索。');
  } else {
    const original = await q.one("SELECT revision,status FROM jobs WHERE kind='crm' AND nonce=$1", [
      marker(id, 'lead'),
    ]);
    check(
      job.action === 'archive' &&
        !r.usable &&
        original?.revision === job.revision &&
        original.status === 'succeeded',
      409,
      '需先核实建档和原始连接。'
    );
  }
}

export function leads(ctx) {
  const { api, app, authorize, db, origin, dialog, home, sandbox, connections, queue } = ctx;
  const vault = contactVault(home, sandbox);
  const protect = limiter(20, 60000);
  const intents = new Map();
  const cleanup = () => {
    for (const [digest, intent] of intents) if (intent.until <= Date.now()) intents.delete(digest);
  };
  async function intent(q, release, req) {
    check(release.config.leadCapture === true && release.channel === 'widget', 403, '该渠道未开放留资。');
    const row = await dialog.mine(q, release, req);
    check(row.status !== 'closed', 410, '当前对话已结束。');
    protect('intent:' + q.org + ':' + req.socket.remoteAddress);
    cleanup();
    check(intents.size < 1200, 429, '请稍候重试。');
    const ticket = randomUUID();
    intents.set(digest(ticket), {
      org: q.org,
      generation: row.generation,
      thread: row.id,
      from: req.get('origin'),
      until: Date.now() + 300000,
    });
    return { ticket };
  }
  app.post(
    '/privacy/contact',
    express.json({ limit: '3kb' }),
    route(async (req, res) => {
      check(!req.get('origin') || req.get('origin') === origin, 403);
      protect('form:' + req.socket.remoteAddress);
      cleanup();
      const code = digest(uuid(req.body?.ticket));
      const invitation = intents.get(code);
      check(invitation, 410, '入口已失效，请回到原对话重新打开。');
      const result = await db.tx(invitation.org, null, async (q) => {
        const release = await current(q, 'widget', true);
        check(
          release.generation === invitation.generation && release.config.origins.includes(invitation.from),
          410,
          '当前入口已换版。'
        );
        return request(q, release, req, invitation);
      });
      intents.delete(code);
      res.set('Cache-Control', 'no-store').json(result);
    })
  );
  async function request(q, release, req, invitation) {
    check(
      release.config.leadCapture === true && ['web', 'app', 'widget'].includes(release.channel),
      403,
      '当前渠道未开启留资。'
    );
    check(release.channel !== 'widget' || invitation, 403, '请从挂件提供的独立页面填写。');
    const thread = invitation
      ? await q.one(
          `SELECT * FROM threads WHERE id=$1 AND generation=$2
      AND channel='widget' AND expires_at>now() AND state->>'origin'=$3 FOR UPDATE`,
          [invitation.thread, invitation.generation, invitation.from]
        )
      : await dialog.mine(q, release, req, true);
    check(thread && thread.status !== 'closed', 410, '会话已结束。');
    protect('lead:' + q.org + ':' + req.socket.remoteAddress);
    const input = req.body;
    check(
      input.consent === true && input.policy === policy && typeof input.crm === 'boolean',
      422,
      '请单独确认联系授权。'
    );
    const purpose = pick(input.purpose, purposes);
    const contact = str(input.contact, 200);
    const kind = pick(input.kind, ['email', 'phone']);
    check(
      kind === 'phone'
        ? /^\+?[1-9]\d{6,14}$/.test(contact)
        : /^[A-Z0-9.!#$%&'*+/=?^_{}|~-]{1,64}@[A-Z0-9.-]{1,120}\.[A-Z]{2,24}$/i.test(contact),
      422,
      '请填写可用的邮箱或 7 至 15 位电话号码。'
    );
    const proof = digest(uuid(input.proof));
    const existing = await q.one(`SELECT *,${eligibility} AS usable FROM leads WHERE thread=$1 FOR SHARE`, [
      thread.id,
    ]);
    if (existing) {
      check(
        existing.usable &&
          same(existing.proof, proof) &&
          existing.purpose === purpose &&
          existing.crm === input.crm &&
          existing.contact_type === kind &&
          same(vault.open(q.org, existing), contact),
        409,
        '本次会话已提交，请使用原凭证管理授权。'
      );
      return { org: q.org, id: existing.id, expires: existing.expires_at };
    }
    const id = randomUUID();
    const r = { id, thread: thread.id, contact_type: kind, purpose, crm: input.crm, policy };
    const sealed = vault.seal(q.org, r, contact);
    const row = await q.one(
      `INSERT INTO leads
      (id,thread,channel,generation,purpose,contact_type,sealed,proof,crm,policy,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()+interval '30 days') RETURNING expires_at`,
      [id, thread.id, thread.channel, thread.generation, purpose, kind, sealed, proof, input.crm, policy]
    );
    await q.audit('lead.consent', id, { policy, purpose, channel: thread.channel, crm: input.crm });
    await q.event(thread.channel, id, 'contact', { purpose });
    q.notify('admin');
    return { org: q.org, id, expires: row.expires_at };
  }

  async function archive(q, r, manual) {
    const previous = await q.one("SELECT revision,status FROM jobs WHERE kind='crm' AND nonce=$1", [
      marker(r.id, 'lead'),
    ]);
    if (!r.crm || previous?.status !== 'succeeded') {
      check(!manual, 409, '尚无确认的建档回执。');
      return;
    }
    const binding = await connections.active(q, 'crm', 'archive', {
      revision: previous.revision,
      optional: true,
    });
    if (!binding || (!manual && binding.mode === 'production')) {
      check(!manual, 409, '原 CRM 连接未授权停用。');
      return;
    }
    return queue.enqueue(q, binding, 'archive', payload(r), marker(r.id, 'archive'));
  }
  async function close(q, r, reason) {
    if (r.closed_at) return;
    await q.run(
      `UPDATE leads SET status=$2,sealed=NULL,closed_at=now(),next_at=NULL,revision=revision+1
      WHERE id=$1 AND closed_at IS NULL`,
      [r.id, reason]
    );
    await q.audit('lead.' + reason, r.id);
    // Commit erasure independently from any downstream archival request.
    q.after(() => {
      void db.tx(q.org, null, (tx) => archive(tx, r, false)).catch(() => {});
    });
    q.notify('admin');
  }
  app.post(
    '/privacy/withdraw',
    express.json({ limit: '2kb' }),
    route(async (req, res) => {
      check(!req.get('origin') || req.get('origin') === origin, 403);
      protect('withdraw:' + req.socket.remoteAddress);
      const org = uuid(req.body?.org),
        id = uuid(req.body?.id),
        proof = digest(uuid(req.body?.proof));
      await db.tx(org, null, async (q) => {
        const row = await q.one('SELECT * FROM leads WHERE id=$1 FOR UPDATE', [id]);
        check(row && same(row.proof, proof), 404, '无效的撤回凭证。');
        await close(q, row, 'withdrawn');
      });
      res.set('Cache-Control', 'no-store').json({ ok: true });
    })
  );

  let job;
  async function expire() {
    if (job) return job;
    job = (async () => {
      for (const org of await db.orgs())
        await db.tx(org, null, async (q) => {
          const rows = await q.all(
            'SELECT * FROM leads WHERE closed_at IS NULL AND expires_at<=now() LIMIT 200 FOR UPDATE SKIP LOCKED'
          );
          for (const r of rows) await close(q, r, 'expired');
          const sync =
            await q.all(`SELECT l.id,l.crm,l.purpose FROM leads l JOIN jobs j ON j.kind='crm' AND j.nonce='crm:'||l.id::text||':lead'
          WHERE l.closed_at IS NOT NULL AND j.status='succeeded'
          AND NOT EXISTS(SELECT 1 FROM jobs a WHERE a.kind='crm' AND a.nonce='crm:'||l.id::text||':archive') LIMIT 100`);
          for (const r of sync) await archive(q, r, false);
        });
    })().finally(() => {
      job = undefined;
    });
    return job;
  }
  const sweep = () => {
    cleanup();
    void expire().catch(() => console.error('[contacts] 清理过期授权未完成'));
  };
  const timer = setInterval(sweep, 60000);
  timer.unref();
  api.get(
    '/leads',
    authorize('integrate', async (q, _u, req) => {
      const state = pick(req.query.state || 'active', [
        'all',
        'active',
        'due',
        'withdrawn',
        'expired',
        ...steps,
      ]);
      const page = integer(Number(req.query.page || 1), 1, 1000000);
      const crm = await connections.active(q, 'crm', 'lead', { optional: true });
      const source = `WITH records AS (
      SELECT id,channel,purpose,contact_type,crm,created_at,expires_at,owner,revision,next_at,
        CASE WHEN closed_at IS NULL AND expires_at<=now() THEN 'expired' ELSE status END AS status,
        ${eligibility} AS usable FROM leads
    )`;
      const filter = `WHERE $1='all' OR l.status=$1 OR ($1='active' AND l.usable)
      OR ($1='due' AND l.usable AND l.next_at<=now())`;
      const rows = await q.all(
        source +
          ` SELECT l.*,a.display_name AS operator,j.status AS submission,j.receipt->>'id' AS receipt,
      z.status AS archive,j.revision AS binding FROM records l LEFT JOIN accounts a ON a.id=l.owner
      LEFT JOIN jobs j ON j.kind='crm' AND j.nonce='crm:'||l.id::text||':lead'
      LEFT JOIN jobs z ON z.kind='crm' AND z.nonce='crm:'||l.id::text||':archive'
      ${filter} ORDER BY l.created_at DESC,l.id LIMIT 31 OFFSET $2`,
        [state, (page - 1) * 30]
      );
      const totals = await q.one(
        source +
          ` SELECT count(*)::int AS total,count(*) FILTER(WHERE usable)::int AS active,
      count(*) FILTER(WHERE usable AND next_at<=now())::int AS due,
      count(*) FILTER(WHERE status='converted')::int AS converted FROM records`
      );
      return {
        rows: rows.slice(0, 30),
        more: rows.length > 30,
        totals,
        crm: crm ? { revision: crm.revision, mode: crm.mode } : null,
      };
    })
  );
  api.post(
    '/leads/:id/:action',
    authorize('integrate', async (q, u, req) => {
      const action = pick(req.params.action, ['update', 'reveal', 'sync', 'archive', 'erase']);
      const r = await q.one(`SELECT *,${eligibility} AS usable FROM leads WHERE id=$1 FOR UPDATE`, [
        uuid(req.params.id),
      ]);
      check(r, 404, '未找到该线索。');
      check(req.body.revision === r.revision, 409, '线索已变更，请刷新后核实。');
      if (action === 'archive') {
        check(!r.usable, 409, '有效线索请先结束授权。');
        return archive(q, r, true);
      }
      check(r.usable, 410, '授权已撤回或已过期。');
      if (action === 'erase') return close(q, r, 'withdrawn');
      if (action === 'reveal') {
        check(
          req.body.purpose === r.purpose &&
            req.body.accept === true &&
            (u.role === 'admin' || r.owner === q.actor),
          403,
          '仅管理员或当前负责人可在授权用途内查看。'
        );
        await q.audit('lead.access', r.id, { purpose: r.purpose });
        return { contact: vault.open(q.org, r), kind: r.contact_type };
      }
      if (action === 'sync') {
        check(r.crm && r.status !== 'new', 409, '需完成筛选，且访客须同意同步。');
        const b = await connections.active(q, 'crm', 'lead', { revision: integer(req.body.binding, 1, 1e9) });
        check(b.actions.includes('archive'), 409, '该连接需同时授权停用线索。');
        return queue.enqueue(q, b, 'lead', payload(r), marker(r.id, 'lead'));
      }
      const status = pick(req.body.status, steps);
      check(!r.owner || r.owner === q.actor || u.role === 'admin', 403, '线索已由其他成员负责。');
      const next = req.body.next ? new Date(str(req.body.next, 40)) : null;
      if (next)
        check(
          next.getTime() > Date.now() && next < r.expires_at && !['converted', 'lost'].includes(status),
          422,
          '请在联系授权到期前安排跟进。'
        );
      check(status !== 'scheduled' || next, 422, '请指定下一次跟进时间。');
      await q.run('UPDATE leads SET status=$2,next_at=$3,owner=$4,revision=revision+1 WHERE id=$1', [
        r.id,
        status,
        next,
        q.actor,
      ]);
      await q.audit('lead.update', r.id, { status, next });
      q.notify('admin');
    })
  );
  return {
    request,
    intent,
    expire,
    start: sweep,
    stop: async () => {
      intents.clear();
      clearInterval(timer);
      await job?.catch(() => {});
    },
  };
}
