import { check, pick, uuid, clean, integer, fundsGuard } from './base.mjs';
import { listPage } from './pages.mjs';
import { memberCan, view, replay, saveCase, feature } from './billing.mjs';
import { answerFromHit } from '../knowledge.mjs';

const names = { leave: '年假申请', expense: '报销申请', it: 'IT 服务', room: '预约会议室' };
import { vacant, days, resources } from './resources.mjs';
export function staff({ api, authorize, knowledge, connections, queue, billing }) {
  resources(api, authorize);
  api.get(
    '/employee',
    authorize('staff', async (q, u) => {
      await feature(q, 'hr', 'hr');
      const recent = await q.all(
        `SELECT id,kind,subject,status,data,reason,result,created_at FROM cases
      WHERE author=$1 AND kind IN ('it','leave','expense','room') ORDER BY created_at DESC LIMIT 50`,
        [u.actor]
      );
      return { days: await days(q, u.actor), rooms: await vacant(q, 'room'), recent, sandbox: true };
    })
  );
  api.post(
    '/employee/ask',
    authorize('staff', async (q, u, req) => {
      const config = await feature(q, 'hr', 'hr');
      const question = clean(req.body.question, 500);
      check(!req.body.actor || req.body.actor === u.actor, 403, '只可查询本人信息。');
      const guard = fundsGuard(question);
      if (guard) return { answer: guard.reason, blocked: true };
      if (/(同事|其他|别人|他人|全员|所有人|名单|工资|薪资|工资单)/.test(question))
        return { answer: '员工自助仅能查询本人年假、公共会议室和获准的制度。', blocked: true };
      let answer, source;
      if (/年假|假期|假还剩|休假余额/.test(question))
        answer = '您在此工作空间还剩 ' + (await days(q, u.actor)) + ' 天年假。待审申请不会提前扣除。';
      else if (/会议室|开会|会场/.test(question)) {
        const options = await vacant(q, 'room');
        answer = options.length
          ? '以下时段仍可约，您可以在申请区确认。\n' + options.slice(0, 4).join('\n')
          : '暂时没有可用会议室，请联系管理员核对排班。';
      } else {
        const [hit] = await knowledge.search(q, question, config, { agent: 'hr', employee: true });
        answer = hit ? answerFromHit(hit) : '获准的员工资料中没有相应说明，请咨询人事或提交 IT 工单。';
        if (hit) source = hit;
      }
      await q.audit('staff.query', u.actor, { source: source?.id });
      return { answer, source };
    })
  );
  api.post(
    '/employee/apply',
    authorize('staff', async (q, u, req) => {
      await feature(q, 'hr', 'hr');
      const body = req.body;
      check(!body.actor || body.actor === u.actor, 403, '只可操作本人的申请。');
      const kind = pick(body.kind, Object.keys(names));
      const data = { kind, note: clean(body.note, 500) };
      if (kind === 'leave') {
        data.days = integer(body.days, 1, 30);
        const date = String(body.start);
        const day = new Date(date + 'T00:00:00Z');
        check(
          /^\d{4}-\d\d-\d\d$/.test(date) &&
            Number.isFinite(+day) &&
            day.toISOString().startsWith(date) &&
            date >= new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10),
          400,
          '请选择有效的开始日期。'
        );
        data.start = date;
      }
      if (kind === 'room') data.slot = clean(body.slot, 100);
      if (kind === 'expense') {
        data.amount = integer(body.amount, 1, 1e8);
        data.reference = clean(body.reference, 80);
        check(body.currency === 'CNY', 400, '报销目前仅支持人民币。');
        data.currency = 'CNY';
      }
      if (body.draft !== undefined) data.draft = uuid(body.draft);
      const nonce = 'staff:' + u.actor + ':' + uuid(body.nonce);
      const old = await replay(q, nonce, data);
      if (old) return old;
      if (data.draft) {
        check(
          await q.run(
            `UPDATE cases SET status='superseded',updated_at=now()
        WHERE id=$1 AND author=$2 AND kind=$3 AND status='draft'`,
            [data.draft, u.actor, kind]
          ),
          409,
          '只能重新提交本人同一类型的有效草稿。'
        );
      }
      if (kind === 'room') check((await vacant(q, 'room')).includes(data.slot), 409, '该时段已不可选。');
      if (kind === 'leave') check(data.days <= (await days(q, u.actor)), 409, '申请超过可用年假。');
      const row = await saveCase(q, { kind, subject: names[kind], data, nonce });
      if (data.draft) await q.audit('case.resubmitted', row.id, { draft: data.draft });
      if (kind === 'room') {
        const result = { id: 'ROOM-' + row.id, slot: data.slot };
        await q.run("UPDATE cases SET status='done',result=$2 WHERE id=$1", [row.id, result]);
        return { ...view(row), status: 'done', result };
      }
      if (kind === 'it') {
        const b = await connections.active(q, 'gitea', 'ticket', { optional: true });
        if (b && b.mode !== 'production') {
          // An HR note must never be copied into a general customer support repo.
          const job = await queue.enqueue(
            q,
            b,
            'ticket',
            { subject: '内部 IT 协助', body: '员工申请编号 ' + row.id + '，详情仅在员工工作区可见。' },
            'it:' + row.id,
            row.id
          );
          await q.run("UPDATE cases SET status='queued' WHERE id=$1", [row.id]);
          return { ...view(row), status: 'queued', job: job.id };
        }
      }
      return view(row);
    })
  );
  api.get(
    '/reviews',
    authorize('review', (q, _u, req) =>
      listPage(
        q,
        req,
        'rows',
        `SELECT c.id,c.kind,c.subject,c.author,a.display_name AS name,c.status,c.data,c.reason,c.created_at,c.reviewer,c.result
      FROM cases c JOIN accounts a ON c.author=a.id WHERE c.kind IN ('refund','subscription','leave','expense','it')
      AND (NOT $1::boolean OR c.status='pending')
      ORDER BY (c.status='pending') DESC,c.created_at DESC,c.id DESC`,
        [req.query.queue === 'pending']
      )
    )
  );
  api.post(
    '/reviews/:id',
    authorize('review', async (q, u, req) => {
      const row = await q.one(
        `SELECT * FROM cases WHERE id=$1 AND kind IN ('refund','subscription','leave','expense','it') FOR UPDATE`,
        [uuid(req.params.id)]
      );
      check(row, 404, '申请不存在。');
      check(row.author !== u.actor, 403, '不可审批自己的申请。');
      check(row.status === 'pending', 409, '当前申请不在待审状态。');
      const reason = clean(req.body.reason, 250);
      const accepted = pick(req.body.decision, ['approve', 'reject']) === 'approve';
      const status = accepted
        ? 'approved'
        : ['it', 'expense', 'leave'].includes(row.kind)
          ? 'draft'
          : 'rejected';
      await q.run('UPDATE cases SET reason=$2,status=$3,reviewer=$4,updated_at=now() WHERE id=$1', [
        row.id,
        reason,
        status,
        u.actor,
      ]);
      row.status = status;
      row.reviewer = u.actor;
      row.reason = reason;
      await q.audit('case.' + status, row.id, { kind: row.kind });
      q.notify('admin');
      q.notify('staff.' + row.author);
      if (!accepted) return view(row);
      if (row.kind === 'subscription') return billing.apply(q, row);
      if (row.kind === 'refund') return billing.refund(q, row);
      await feature(q, 'hr', 'hr');
      await memberCan(q, row.author, 'staff');
      if (row.kind === 'leave') {
        const count = integer(row.data.days, 1, 30);
        check(
          await q.run(
            'UPDATE employee_records SET annual_days=annual_days-$2 WHERE actor=$1 AND annual_days>=$2',
            [row.author, count]
          ),
          409,
          '余额不足，请退回修改。'
        );
        const overlap = await q.one(
          `SELECT 1 FROM cases WHERE author=$1 AND kind='leave' AND status='done'
        AND daterange((data->>'start')::date,(data->>'start')::date+(data->>'days')::int)
          && daterange($2::date,$2::date+$3::int)`,
          [row.author, row.data.start, count]
        );
        check(!overlap, 409, '与已批准的假期重叠，请退回修改。');
      }
      const result = { id: row.kind.toUpperCase() + '-' + row.id, review: 'approved', sandbox: true };
      await q.run("UPDATE cases SET status='done',result=$2 WHERE id=$1", [row.id, result]);
      return { ...view(row), status: 'done', result };
    })
  );
}
