import { randomUUID } from 'node:crypto';
import { setTimeout as delayFor } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { check, uuid, Problem, clean, can, pick } from './base.mjs';
import { canRecover, dispatch, reconcile, RemoteFailure } from './adapters.mjs';
import { ticketNotice } from './providers.mjs';
import { isLab, remote } from './connections.mjs';

const transientLimit = 3;
const brief = (e) =>
  e instanceof Problem || e instanceof RemoteFailure ? e.message : '外部状态未确认，请人工核对。';
const isPending = (j) => ['queued', 'processing'].includes(j.status);
const actionRole = {
  reply: 'support',
  ticket: 'support',
  refund: 'billing',
  book: 'staff',
  sms: 'staff',
  order: 'integrate',
  lead: 'integrate',
  archive: 'integrate',
};
export function outbox({ db, api, authorize, connections, preflight, afterReceipt, delay = 1200 }) {
  // Bound parallelism, one active pump per tenant in this process. A lease
  // excludes other processes and permits crash recovery after a timeout.
  const active = new Map();
  const waiting = new Set();
  let stopping = false,
    scan;
  function wake(org) {
    if (stopping) return;
    waiting.add(org);
    for (const next of waiting) {
      if (active.size >= 5) return;
      if (active.has(next)) continue;
      waiting.delete(next);
      const run = drain(next)
        .catch((e) => console.error('[queue]', e.code || 'failed to drain'))
        .finally(() => {
          active.delete(next);
          if (waiting.size && !stopping) wake(waiting.values().next().value);
        });
      active.set(next, run);
    }
  }
  function poll() {
    if (scan || stopping) return;
    scan = db
      .orgs()
      .then((ids) => ids.forEach(wake))
      .catch(() => console.error('[queue] unavailable'))
      .finally(() => {
        scan = null;
      });
  }
  const timer = setInterval(poll, Math.max(250, delay * 2));
  timer.unref();
  poll();

  async function enqueue(q, b, action, payload, nonce, caseId = null) {
    check(b?.actions.includes(action), 403, '没有此操作的授权。');
    check(!['order', 'refund'].includes(action) || b.mode === 'sandbox', 403, '试用交易不能发送到生产渠道。');
    // A public user can never initiate an unsolicited production message or ticket.
    check(
      b.mode !== 'production' || q.actor || (action === 'reply' && b.kind === 'message'),
      403,
      '需要已认证的操作员。'
    );
    // Serialize creation of this one logical operation. A replay reads a
    // committed row without waiting on an in-flight receipt writer while
    // holding the connector's share lock. The unique index remains the guard.
    await q.one('SELECT pg_advisory_xact_lock(hashtext($1))', ['job:' + q.org + ':' + b.kind + ':' + nonce]);
    const old = await q.one(
      'SELECT id,action,status,payload,case_id,receipt FROM jobs WHERE kind=$1 AND nonce=$2',
      [b.kind, nonce]
    );
    if (old) {
      check(
        old.action === action && old.case_id === caseId && isDeepStrictEqual(old.payload, payload),
        409,
        '重复操作参数不一致。'
      );
      return { id: old.id, status: old.status, receipt: old.receipt, replay: true };
    }
    const row = await q.one(
      `INSERT INTO jobs(kind,action,revision,payload,nonce,case_id,actor)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,status`,
      [b.kind, action, b.revision, payload, nonce, caseId, q.actor]
    );
    await q.audit('job.create', row.id, { kind: b.kind, action, mode: b.mode });
    q.after(() => wake(q.org));
    q.notify('admin');
    return row;
  }

  async function claim(org) {
    return db.tx(org, null, async (q) => {
      const old = await q.one(`SELECT * FROM jobs WHERE status IN ('queued','processing') AND next_at<=now()
        ORDER BY next_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`);
      if (!old) return;
      const job = await q.one(
        `UPDATE jobs SET status='processing',lease=$2,next_at=now()+interval '90 seconds',
        attempts=attempts+1,updated_at=now() WHERE id=$1 RETURNING *`,
        [old.id, randomUUID()]
      );
      let b;
      // The previous worker may have committed upstream. An expired lease
      // permits a read only, even when the read itself fails or times out.
      job.recoverOnly = old.status === 'processing';
      try {
        b = await connections.active(q, job.kind, job.action, { revision: job.revision });
        if (job.recoverOnly) {
          if (!canRecover(b) || b.kind === 'zendesk')
            throw new RemoteFailure('上次请求中断，需先核对外部记录。', false, true);
          return { job, b };
        }
        if (job.actor) {
          const m = await q.one('SELECT role FROM members WHERE org=$1 AND actor=$2 AND enabled FOR SHARE', [
            org,
            job.actor,
          ]);
          const right =
            job.action === 'ticket' && job.nonce.startsWith('it:')
              ? 'staff'
              : job.action === 'reply' && !job.nonce.startsWith('reply:')
                ? 'integrate'
                : actionRole[job.action];
          check(m && can(m.role, right), 403, '操作人权限已变更。');
        }
        check(!['order', 'refund'].includes(job.action) || b.mode === 'sandbox', 403, '交易仅限沙盒。');
        await preflight?.(q, b, job);
      } catch (e) {
        if (!(e instanceof Problem || e instanceof RemoteFailure)) throw e;
        return { job, error: e };
      }
      return { job, b };
    });
  }

  async function settle(org, job, receipt, error) {
    await db.tx(org, null, async (q) => {
      const pending =
        error &&
        (job.recoverOnly || !(error instanceof RemoteFailure || error instanceof Problem) || error.pending);
      const again =
        error instanceof RemoteFailure && error.retry && !pending && job.attempts < transientLimit;
      const status = !error ? 'succeeded' : pending ? 'uncertain' : again ? 'queued' : 'failed';
      const issue = error ? brief(error) : null;
      // Match enqueue's connector -> job order. Only a previously unverified
      // robot needs a connector state transition on first acknowledgement.
      if (receipt?.status === 'acknowledged')
        await q.one(
          "SELECT 1 FROM connectors WHERE kind=$1 AND revision=$2 AND status='declared' FOR NO KEY UPDATE",
          [job.kind, job.revision]
        );
      const changed = await q.run(
        `UPDATE jobs SET status=$2,receipt=$3,issue=$4,lease=null,updated_at=now(),
        next_at=now()+($5::integer * interval '1 millisecond') WHERE id=$1 AND lease=$6 AND status='processing'`,
        [job.id, status, receipt || null, issue, again ? delay * 2 ** (job.attempts - 1) : 0, job.lease]
      );
      if (!changed) return;
      await q.audit('job.' + status, job.id, {
        kind: job.kind,
        action: job.action,
        attempt: job.attempts,
        receipt: receipt?.id,
      });
      if (receipt) await q.event('integration', job.id, job.action, { kind: job.kind, mode: receipt.mode });
      if (receipt?.status === 'acknowledged')
        await q.run(
          "UPDATE connectors SET status='authorized',detail=$3,checked_at=now() WHERE kind=$1 AND revision=$2 AND status='declared'",
          [job.kind, job.revision, '机器人接口已接受消息，未返回单条消息编号。']
        );
      if (!again && job.case_id && job.action === 'sms' && error) {
        await q.run('UPDATE cases SET result=result||$2::jsonb,updated_at=now() WHERE id=$1', [
          job.case_id,
          { notificationIssue: issue },
        ]);
      } else if (!again && job.case_id) {
        const entry = await q.one(
          `UPDATE cases SET status=$2,result=$3,updated_at=now() WHERE id=$1
          RETURNING author,thread,kind`,
          [job.case_id, error ? 'attention' : 'done', { job: job.id, receipt, issue }]
        );
        if (entry?.thread) q.notify('thread.' + entry.thread);
        if (entry?.author) q.notify('staff.' + entry.author);
        if (receipt && (!job.recoverOnly || job.action === 'sms'))
          await afterReceipt?.(q, job, entry, receipt);
      }
      q.notify('admin');
    });
  }
  async function drain(org) {
    for (let i = 0; i < 12 && !stopping; i++) {
      const item = await claim(org);
      if (!item) return;
      let { job, b, error } = item,
        receipt;
      if (!error) {
        try {
          receipt = await dispatch(b, org, job);
          if (job.recoverOnly) receipt.reconciledAt = new Date().toISOString();
        } catch (err) {
          error = err;
        }
      }
      // A rolled-back PostgreSQL write can be retried without dispatching
      // the request again. Never repeat network I/O on a database deadlock.
      for (let attempt = 1; ; attempt++) {
        try {
          await settle(org, job, receipt, error);
          break;
        } catch (e) {
          if (!['40P01', '40001'].includes(e.code) || attempt >= 4) throw e;
          await delayFor(20 * attempt);
        }
      }
    }
    if (!stopping) waiting.add(org);
  }

  async function readReceipt(q, b, job) {
    const receipt = await remote(() => reconcile(b, q.org, job));
    if (job.case_id && job.action === 'ticket' && receipt.provider) {
      const linked = await q.one(
        `UPDATE cases SET result=jsonb_set(result,'{receipt}',$2::jsonb),updated_at=now()
        WHERE id=$1 AND result->>'job'=$3 RETURNING thread,author`,
        [job.case_id, receipt, job.id]
      );
      check(linked, 409, '工单关联已变动，需重新核对。');
      if (linked.thread) q.notify('thread.' + linked.thread);
      if (linked.author) q.notify('staff.' + linked.author);
    }
    return receipt;
  }

  // A support agent may read this case only. No arbitrary external number,
  // binding, recipient, delivery or job retry is accepted on this route.
  api.post(
    '/tickets/:id/refresh',
    authorize('support', async (q, _u, req) => {
      const job = await q.one(
        `SELECT j.* FROM jobs j JOIN cases c ON c.id=j.case_id AND c.tenant_id=j.tenant_id
      WHERE c.id=$1 AND c.kind='ticket' AND j.action='ticket' AND j.status='succeeded'
        AND j.kind IN ('gitea','zendesk') AND c.result->>'job'=j.id::text FOR UPDATE OF j`,
        [uuid(req.params.id)]
      );
      check(job, 404, '没有可回读的工单。');
      const b = await connections.active(q, job.kind, job.action, { revision: job.revision });
      check(b.driver === 'native', 409, '此连接不提供工单状态。');
      const receipt = await readReceipt(q, b, job);
      await q.run('UPDATE jobs SET receipt=$2,updated_at=now() WHERE id=$1', [job.id, receipt]);
      await q.audit('ticket.refresh', job.case_id, { kind: job.kind, state: receipt.externalState });
      q.notify('admin');
      return { externalState: receipt.externalState, checkedAt: receipt.reconciledAt };
    })
  );

  api.post(
    '/jobs/:id/:op',
    authorize('integrate', async (q, _u, req) => {
      const op = pick(req.params.op, ['retry', 'manual', 'reconcile']);
      const job = await q.one('SELECT * FROM jobs WHERE id=$1 FOR UPDATE', [uuid(req.params.id)]);
      check(job, 404, '任务不存在。');
      check(!isPending(job), 409, '任务正在处理中。');
      const result = { id: job.id };
      if (op === 'manual') {
        check(['failed', 'uncertain'].includes(job.status), 409, '只能转交待核实或失败任务。');
        const reason = clean(req.body.reason, 140);
        await q.run("UPDATE jobs SET status='manual',issue=$2,updated_at=now() WHERE id=$1", [
          job.id,
          reason,
        ]);
        if (job.case_id && job.action !== 'sms')
          await q.run("UPDATE cases SET status='manual',reason=$2,updated_at=now() WHERE id=$1", [
            job.case_id,
            reason,
          ]);
        result.status = 'manual';
      } else {
        const b = await connections.active(q, job.kind, job.action, { revision: job.revision });
        if (op === 'retry') {
          check(
            job.status === 'failed' && job.attempts < 6,
            409,
            '状态不明或尝试次数过多，请先对账或转人工。'
          );
          await q.run("UPDATE jobs SET status='queued',next_at=now(),updated_at=now() WHERE id=$1", [job.id]);
          if (job.case_id && job.action !== 'sms')
            await q.run("UPDATE cases SET status='queued',updated_at=now() WHERE id=$1", [job.case_id]);
          q.after(() => wake(q.org));
          result.status = 'queued';
        } else {
          let receipt;
          if (job.status === 'uncertain' && canRecover(b)) {
            const externalNumber = Number(req.body?.externalNumber);
            if (b.kind === 'zendesk')
              check(Number.isSafeInteger(externalNumber) && externalNumber > 0, 400, '请填入外部工单编号。');
            receipt = {
              ...(await remote(() => dispatch(b, q.org, { ...job, recoverOnly: true, externalNumber }))),
              reconciledAt: new Date().toISOString(),
            };
            await q.event('integration', job.id, job.action, { kind: job.kind, mode: receipt.mode });
            if (job.case_id) {
              const entry =
                job.action === 'sms'
                  ? await q.one('SELECT author,thread,kind FROM cases WHERE id=$1', [job.case_id])
                  : await q.one(
                      "UPDATE cases SET status='done',result=$2,updated_at=now() WHERE id=$1 RETURNING author,thread,kind",
                      [job.case_id, { job: job.id, receipt }]
                    );
              if (entry?.thread) q.notify('thread.' + entry.thread);
              if (entry?.author) q.notify('staff.' + entry.author);
              // A reconciliation never triggers a new send, including a late reminder.
              if (job.action === 'sms') await afterReceipt?.(q, job, entry, receipt);
            }
          } else {
            check(job.status === 'succeeded', 409, '暂时没有可核对的回执。');
            receipt = await readReceipt(q, b, job);
          }
          await q.run(
            "UPDATE jobs SET receipt=$2,status='succeeded',issue=null,updated_at=now() WHERE id=$1",
            [job.id, receipt]
          );
          result.receipt = receipt;
        }
      }
      await q.audit('job.' + op, job.id);
      q.notify('admin');
      return result;
    })
  );

  // Explicitly selected fixed recipients only. No customer text or address
  // can be injected through this endpoint, even by a signed-in operator.
  api.post(
    '/connectors/:kind/notify/ticket',
    authorize('integrate', async (q, _u, req) => {
      const kind = pick(req.params.kind, ['wecom', 'feishu', 'dingtalk']);
      const { confirm, mode, revision } = req.body;
      check(confirm === true && Number.isSafeInteger(revision), 400, '请确认投递目标。');
      const b = await connections.active(q, kind, 'reply', { revision });
      check(b.mode === mode, 409, '环境已更换，请重新核对。');
      const row = await q.one("SELECT id FROM cases WHERE id=$1 AND kind='ticket'", [uuid(req.body.ticket)]);
      check(row, 404, '没有此服务工单。');
      return enqueue(
        q,
        b,
        'reply',
        { text: ticketNotice(row.id), replyTo: row.id },
        'notice:' + revision + ':' + row.id
      );
    })
  );

  // The console can exercise a pre-authorized sandbox peer. It never accepts
  // target URLs, account credentials or arbitrary message recipients.
  api.post(
    '/connectors/:kind/exercise/send',
    authorize('integrate', async (q, _u, req) => {
      const b = await connections.active(
        q,
        pick(req.params.kind, ['wecom', 'feishu', 'dingtalk', 'message']),
        'reply'
      );
      check(isLab(b), 403, '试发仅允许本机消息沙盒。');
      const id = uuid(req.body.nonce);
      return enqueue(
        q,
        b,
        'reply',
        { text: clean(req.body.text, 300), replyTo: 'workspace-demo' },
        'exercise:' + id
      );
    })
  );
  return {
    enqueue,
    wake,
    async close() {
      stopping = true;
      clearInterval(timer);
      await scan;
      await Promise.all(active.values());
    },
  };
}
