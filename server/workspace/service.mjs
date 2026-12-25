import { calendarSlots } from './calendar.mjs';
import { remote } from './connections.mjs';
import { digest, check, str, clean, uuid, pick } from './base.mjs';
import { listPage } from './pages.mjs';
import { saveCase, view } from './billing.mjs';
import { vacant } from './resources.mjs';
import { confirmedSteps } from './guidance.mjs';
import { current } from './studio.mjs';

export function services({ connections, queue, api, authorize }) {
  async function forward(q, b, entry) {
    const { channel, sku, steps = [], body } = entry.data;
    const job = await queue.enqueue(
      q,
      b,
      'ticket',
      {
        subject: entry.subject,
        body: [
          '服务编号 ' + entry.id,
          '渠道 ' + channel,
          sku && '商品 ' + sku,
          body,
          ...steps.map((s) => '已尝试 ' + s),
        ]
          .filter(Boolean)
          .join('\n')
          .slice(0, 1750),
      },
      entry.nonce,
      entry.id
    );
    await q.run("UPDATE cases SET status='queued',updated_at=now() WHERE id=$1", [entry.id]);
    if (entry.thread) q.notify('thread.' + entry.thread);
    return { ...view(entry), status: 'queued', job: job.id };
  }
  async function ticket(q, release, { subject, body, thread, nonce, sku, channel, steps = [] }) {
    check(release.config.tools.includes('ticket'), 403, '此版未开启工单。');
    const identifier = thread ? 'ticket:' + thread + (sku ? ':' + sku : '') : 'visit:' + nonce;
    const existing = await q.one("SELECT * FROM cases WHERE kind='ticket' AND nonce=$1", [identifier]);
    if (existing) return view(existing);
    const notes = steps.map((x) => clean(x, 280)).slice(-5);
    const entry = await saveCase(q, {
      kind: 'ticket',
      subject: clean(subject, 110),
      data: { body: clean(body, 1200), sku, channel, steps: notes },
      nonce: identifier,
      thread,
      status: 'manual',
    });
    const b =
      (await connections.active(q, 'zendesk', 'ticket', { optional: true })) ||
      (await connections.active(q, 'gitea', 'ticket', { optional: true }));
    if (b && b.mode !== 'production') return forward(q, b, entry);
    return view(entry);
  }
  async function available(q, binding) {
    const b = binding || (await connections.active(q, 'phone', 'book'));
    const slots = await vacant(q, 'appointment');
    if (b.driver !== 'native' || !slots.length) return slots;
    // Capacity is shared across all labels on this desk. Ignore a rejected
    // request, but hold an outstanding or uncertain booking until resolved.
    const held = await q.all(`SELECT data->>'slot' AS slot FROM cases WHERE kind='appointment'
      AND status NOT IN ('rejected','canceled') AND created_at>=now()-interval '9 days'`);
    return remote(() =>
      calendarSlots(
        b,
        slots,
        held.map((x) => x.slot)
      )
    );
  }

  async function appointment(q, release, row, { slot, consent, sms }) {
    check(
      release.channel === 'phone' &&
        release.config.agents.includes('phone') &&
        release.config.tools.includes('appointment'),
      403,
      '当前渠道不可预约。'
    );
    check(consent === true && typeof sms === 'boolean', 400, '请确认预约及短信偏好。');
    const previous = await q.one('SELECT * FROM cases WHERE nonce=$1', ['phone:' + row.id]);
    if (previous) {
      check(previous.data.slot === slot && previous.data.sms === sms, 409, '已有预约，请转人工核对。');
      return view(previous);
    }
    check(row.state.slot === slot && Date.now() < row.state.slotUntil, 409, '请先选择可预约的时段。');
    const b = await connections.active(q, 'phone', 'book', { revision: row.state.bindingRevision });
    await q.run('SELECT pg_advisory_xact_lock(hashtext($1))', [
      q.org + ':appointment:' + (b.calendarPath ? 'desk' : slot),
    ]);
    if (!(await available(q, b)).includes(slot) || Date.now() >= row.state.slotUntil) return null;
    check(b.mode === 'sandbox', 403, '本机预约只允许沙盒。');
    check(!sms || b.actions.includes('sms'), 409, '未授权短信，请重新选择。');
    const item = await saveCase(q, {
      kind: 'appointment',
      subject: '到店咨询',
      data: { slot, consent: true, sms, lead: row.state.lead || '未指定' },
      thread: row.id,
      nonce: 'phone:' + row.id,
      status: 'queued',
    });
    await queue.enqueue(
      q,
      b,
      'book',
      { reference: item.id, slot, lead: item.data.lead },
      'book:' + item.id,
      item.id
    );
    return view(item);
  }

  async function physical(q, release, visit, input) {
    const asset = visit.product;
    check(asset && release.channel === 'qr', 403, '请使用包装码进入此服务。');
    check(
      await q.one('SELECT id FROM tags WHERE enabled AND id=$1 AND sku=$2 FOR SHARE', [asset.id, asset.sku]),
      410,
      '包装码已停用。'
    );
    const key = visit.session.id;
    const get = () =>
      q.all(
        `SELECT id,kind,status,subject,result,created_at FROM cases WHERE nonce=ANY($1::text[]) ORDER BY created_at DESC`,
        [['visit:' + key, 'warranty:' + key]]
      );
    if (!input) return { cases: (await get()).map(publicCase) };
    if (input.action === 'warranty') {
      check(release.config.tools.includes('warranty'), 403, '此版未开通质保登记。');
      check(input.consent === true, 403, '登记质保需单独授权。');
      const serial = str(input.serial, 48, 6).toUpperCase();
      check(/^[A-Z0-9-]+$/.test(serial), 400, '序列号使用 6 至 48 个字母、数字或横线。');
      const hash = digest(q.org + '/' + asset.sku + '/' + serial);
      const old = await q.one('SELECT * FROM cases WHERE nonce=$1', ['warranty:' + key]);
      if (old) check(old.data.serial === hash, 409, '此会话已登记其他序列号。');
      else {
        const known = await q.one("SELECT 1 FROM cases WHERE kind='warranty' AND data->>'serial'=$1", [hash]);
        check(!known, 409, '该序列号已登记，请联系门店核实。');
        await saveCase(q, {
          kind: 'warranty',
          subject: '质保登记 · ' + asset.sku,
          nonce: 'warranty:' + key,
          status: 'registered',
          data: {
            serial: hash,
            sku: asset.sku,
            batch: asset.batch,
            asset: asset.id,
            consent: true,
            channel: 'qr',
          },
        });
      }
    } else {
      check(input.action === 'ticket');
      const history = await confirmedSteps(q, asset.sku, visit.session.guidance, input.steps);
      await ticket(q, release, {
        subject: '包装码支持 · ' + asset.sku,
        body: '批次 ' + asset.batch + '\n' + clean(input.note, 650),
        nonce: key,
        sku: asset.sku,
        channel: 'qr',
        steps: history,
      });
    }
    return { cases: (await get()).map(publicCase) };
  }

  api.get(
    '/tickets',
    authorize('support', async (q, _u, req) => {
      const targets = [];
      for (const kind of ['zendesk', 'gitea']) {
        const b = await connections.active(q, kind, 'ticket', { optional: true });
        if (b) targets.push({ kind, mode: b.mode, revision: b.revision });
      }
      const { tickets, page } = await listPage(
        q,
        req,
        'tickets',
        `SELECT id,kind,thread,subject,status,reason,data,result,created_at,
      (kind='ticket' AND status='manual' AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.case_id=cases.id)) AS unsent
      FROM cases WHERE kind IN ('ticket','appointment') ORDER BY created_at DESC,id DESC`
      );
      return { tickets, targets, page };
    })
  );
  api.post(
    '/tickets/:id/forward',
    authorize('support', async (q, _u, req) => {
      const { kind, revision, confirm, mode } = req.body;
      const entry = await q.one(`SELECT * FROM cases WHERE id=$1 AND kind='ticket' FOR UPDATE`, [
        uuid(req.params.id),
      ]);
      check(entry, 404, '工单不存在。');
      check(
        entry.status === 'manual' && !(await q.one('SELECT id FROM jobs WHERE case_id=$1', [entry.id])),
        409,
        '此单已发起投递。请在原任务核对结果。'
      );
      check(confirm === true && Number.isSafeInteger(revision), 400, '请核对脱敏后的工单内容和目标。');
      const release = await current(q, entry.data.channel, true);
      check(release.config.tools.includes('ticket'), 403, '此渠道已关闭工单。');
      const b = await connections.active(q, pick(kind, ['zendesk', 'gitea']), 'ticket', { revision });
      check(b.mode === mode, 409, '目标环境已发生变化。');
      await q.audit('ticket.forward', entry.id, { kind, mode, revision });
      return forward(q, b, entry);
    })
  );
  api.post(
    '/tickets/:id/resolve',
    authorize('support', async (q, u, req) => {
      const id = uuid(req.params.id);
      const reason = clean(req.body.reason, 200);
      const item = await q.one(
        `UPDATE cases SET status='resolved',reason=$2,reviewer=$3,updated_at=now()
      WHERE id=$1 AND kind='ticket' AND status IN ('manual','done')
      RETURNING thread`,
        [id, reason, u.actor]
      );
      check(item, 409, '仅可结案手动处理或已同步的工单。');
      await q.audit('ticket.resolve', id);
      q.notify('admin');
      if (item.thread) q.notify('thread.' + item.thread);
    })
  );

  return { ticket, appointment, available, physical };
}

export function publicCase(row) {
  const result = row.result?.receipt;
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    subject: row.subject,
    created_at: row.created_at,
    external: result?.id,
    mode: result?.mode,
    externalState: result?.provider ? result.externalState : undefined,
    ...(row.kind === 'appointment' && typeof row.sms === 'boolean' ? { sms: row.sms, slot: row.slot } : {}),
    notification: row.result?.notification,
  };
}
export async function afterReceipt(q, job, entry, receipt, connections, queue) {
  if (!entry) return;
  if (entry.kind === 'appointment' && job.action === 'book') {
    const record = await q.one('SELECT data FROM cases WHERE id=$1', [job.case_id]);
    if (record?.data.sms !== true) return;
    const b = await connections.active(q, 'phone', 'sms', { optional: true, revision: job.revision });
    if (b?.mode === 'sandbox') {
      await queue.enqueue(
        q,
        b,
        'sms',
        { reference: job.case_id, slot: job.payload.slot, booking: receipt.id },
        'sms:' + job.case_id,
        job.case_id
      );
    }
  }
  if (entry.kind === 'appointment' && job.action === 'sms') {
    const main = await q.one(
      "SELECT id,receipt FROM jobs WHERE case_id=$1 AND action='book' AND status='succeeded'",
      [job.case_id]
    );
    const result = { job: main.id, receipt: main.receipt, notification: receipt.id };
    await q.run('UPDATE cases SET result=$2 WHERE id=$1', [job.case_id, result]);
  }
}
