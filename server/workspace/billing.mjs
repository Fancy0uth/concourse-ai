import { isDeepStrictEqual } from 'node:util';
import { listPage, pageNumber } from './pages.mjs';
import { check, pick, uuid, str, can, integer, clean } from './base.mjs';
import { current } from './studio.mjs';

export const limits = { refund: 20000, discount: 50, currency: 'CNY' };
export async function feature(q, tool, agent) {
  const { config } = await current(q, 'employee', true);
  check(config.tools.includes(tool) && config.agents.includes(agent), 403, '当前版本没有开通此服务。');
  return config;
}
export const view = ({ id, kind, subject, status, result, reason, created_at, updated_at }) => ({
  id,
  kind,
  subject,
  status,
  result,
  reason,
  created_at,
  updated_at,
});
export const memberCan = async (q, actor, right) => {
  const row = await q.one('SELECT role FROM members WHERE org=$1 AND actor=$2 AND enabled FOR SHARE', [
    q.org,
    actor,
  ]);
  check(row && can(row.role, right), 403, '申请人或审批人的权限已发生变化。');
};

export async function replay(q, nonce, data) {
  await q.run('SELECT pg_advisory_xact_lock(hashtext($1))', [q.org + ':' + nonce]);
  const old = await q.one('SELECT * FROM cases WHERE nonce=$1', [nonce]);
  if (!old) return;
  check(old.author === q.actor && isDeepStrictEqual(old.data, data), 409, '同一操作编号不能用于不同参数。');
  return { ...view(old), replay: true };
}
export async function saveCase(
  q,
  { kind, subject, data, nonce, status = 'pending', thread = null, author = q.actor }
) {
  const row = await q.one(
    `INSERT INTO cases(kind,subject,data,nonce,status,thread,author)
    VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [kind, subject, data, nonce, status, thread, author]
  );
  await q.audit('case.' + kind, row.id, { status });
  q.notify('admin');
  if (author) q.notify('staff.' + author);
  return row;
}

const getSubscription = (q, actor, lock = '') =>
  q.one(`SELECT status,price,revision,discount,updated_at FROM subscriptions WHERE actor=$1 ${lock}`, [
    actor,
  ]);
export const net = (s) => (s.status === 'active' ? Math.round((s.price * (100 - s.discount)) / 100) : 0);
const names = {
  discount: '保留折扣',
  pause: '暂停续订',
  resume: '恢复续订',
  downgrade: '改为基础版',
  cancel: '取消订阅',
};
const motives = ['price', 'frequency', 'features', 'quality', 'alternative', 'other'];
function canApply(sub, data) {
  check(sub && sub.revision === data.revision, 409, '订阅状态已经改变，请重新确认。');
  check(
    sub.status !== 'canceled' &&
      (data.action === 'resume'
        ? sub.status === 'paused'
        : data.action === 'cancel' || sub.status === 'active'),
    409,
    '当前状态不支持这项操作。'
  );
  if (data.action === 'discount') check(sub.discount === 0, 409, '本订阅已经享受折扣，不可叠加。');
  if (data.action === 'downgrade') check(sub.price > 4900, 409, '已经是基础版。');
}

export function billing({ api, authorize, stores, connections, getQueue }) {
  async function apply(q, row) {
    await feature(q, 'subscription', 'retention');
    await memberCan(q, row.author, 'staff');
    const { data, author } = row;
    const { action } = data;
    const sub = await getSubscription(q, author, 'FOR UPDATE');
    canApply(sub, data);
    if (action === 'discount') {
      integer(data.discount, 1, 90);
      if (data.discount > limits.discount) {
        check(row.reviewer && row.reviewer !== author, 403, '超额折扣需要另一位管理员批准。');
        await memberCan(q, row.reviewer, 'review');
      }
      sub.discount = data.discount;
    } else if (action === 'downgrade') sub.price = 4900;
    else sub.status = { pause: 'paused', cancel: 'canceled', resume: 'active' }[action];
    const result = {
      sandbox: true,
      id: 'SUB-' + row.id,
      actor: author,
      action,
      status: sub.status,
      price: sub.price,
      discount: sub.discount,
      monthly: net(sub),
      revision: sub.revision + 1,
      currency: 'CNY',
    };
    if (action === 'pause' && data.reminder === true) {
      const { due } = await q.one("SELECT now()+interval '7 days' AS due");
      result.checkIn = { due, state: 'waiting' };
    }
    if (sub.status !== 'paused') {
      await q.run(
        `UPDATE cases SET result=jsonb_set(result,'{checkIn,state}','"closed"'),updated_at=now()
        WHERE kind='subscription' AND author=$1 AND result->'checkIn'->>'state'='waiting'`,
        [author]
      );
    }
    check(
      await q.run(
        `UPDATE subscriptions SET price=$2,discount=$3,status=$4,revision=revision+1,updated_at=now()
      WHERE actor=$1 AND revision=$5`,
        [author, sub.price, sub.discount, sub.status, sub.revision]
      ),
      409,
      '订阅状态已改变。'
    );
    await q.run("UPDATE cases SET status='done',result=$2,updated_at=now() WHERE id=$1", [row.id, result]);
    await q.event('employee', row.id, 'subscription', {
      action,
      monthly: result.monthly,
      discount: sub.discount,
    });
    await q.audit('subscription.' + action, row.id, { revision: result.revision, monthly: result.monthly });
    q.notify('admin');
    q.notify('staff.' + author);
    return { ...view(row), status: 'done', result };
  }

  api.get(
    '/subscription',
    authorize('staff', async (q, u) => {
      await feature(q, 'subscription', 'retention');
      const sub = await getSubscription(q, u.actor);
      const recent = await q.all(
        `SELECT id,subject,status,result,reason,created_at FROM cases
      WHERE author=$1 AND kind='subscription' ORDER BY created_at DESC LIMIT 15`,
        [u.actor]
      );
      const reminder =
        sub?.status === 'paused'
          ? await q.one(
              `SELECT id,result->'checkIn'->>'due' AS due,
        (result->'checkIn'->>'due')::timestamptz<=now() AS ready FROM cases
        WHERE author=$1 AND kind='subscription' AND status='done' AND result->'checkIn'->>'state'='waiting'
        AND (result->>'revision')::int=$2 ORDER BY created_at DESC LIMIT 1`,
              [u.actor, sub.revision]
            )
          : null;
      return { subscription: sub && { ...sub, monthly: net(sub) }, recent, reminder, limits, sandbox: true };
    })
  );
  api.post(
    '/subscription/reminder',
    authorize('staff', async (q, u, req) => {
      await feature(q, 'subscription', 'retention');
      const id = uuid(req.body.id);
      const row = await q.one(
        `SELECT id,result FROM cases
      WHERE id=$1 AND author=$2 AND kind='subscription' AND status='done' FOR UPDATE`,
        [id, u.actor]
      );
      check(row?.result.checkIn, 404, '没有这条提醒。');
      const state = row.result.checkIn.state;
      if (state !== 'waiting') return { state, replay: true };
      await q.run(
        `UPDATE cases SET result=jsonb_set(result,'{checkIn,state}','"dismissed"'),updated_at=now()
      WHERE id=$1`,
        [id]
      );
      await q.audit('subscription.reminder.dismiss', id);
      q.notify('staff.' + u.actor);
      return { state: 'dismissed' };
    })
  );
  api.post(
    '/subscription/enroll',
    authorize('staff', async (q, u, req) => {
      await feature(q, 'subscription', 'retention');
      check(req.body.confirm === true, 400, '请确认仅启用个人试用订阅。');
      const first = await q.run('INSERT INTO subscriptions(actor) VALUES($1) ON CONFLICT DO NOTHING', [
        u.actor,
      ]);
      if (first) await q.audit('subscription.start', u.actor);
      q.notify('admin');
      return { subscription: await getSubscription(q, u.actor), sandbox: true };
    })
  );
  api.post(
    '/subscription',
    authorize('staff', async (q, u, req) => {
      await feature(q, 'subscription', 'retention');
      const body = req.body;
      check(body.confirm === true && body.currency === 'CNY', 400, '请先确认并核对币种。');
      const action = pick(body.action, Object.keys(names));
      const reason = body.reason === undefined ? '' : clean(body.reason, 180, 0);
      const data = { action, revision: integer(body.revision, 1, 1e9), reason };
      if (body.motive) data.motive = pick(body.motive, motives);
      if (body.reminder === true) {
        check(action === 'pause', 400, '只有暂停时可以选择站内提醒。');
        data.reminder = true;
      }
      if (action === 'discount') data.discount = integer(body.discount, 1, 90);
      const nonce = 'subscription:' + u.actor + ':' + uuid(body.nonce);
      const old = await replay(q, nonce, data);
      if (old) return old;
      const sub = await getSubscription(q, u.actor, 'FOR UPDATE');
      canApply(sub, data);
      const review = data.discount > limits.discount;
      const row = await saveCase(q, { kind: 'subscription', subject: names[action], data, nonce });
      if (review) {
        check(
          !(await q.one(
            `SELECT 1 FROM cases WHERE author=$1 AND kind='subscription' AND status='pending' AND id<>$2`,
            [u.actor, row.id]
          )),
          409,
          '已经提交过折扣申请。'
        );
        return view(row);
      }
      // Declining an offer or canceling remains available while approval is pending.
      await q.run(
        `UPDATE cases SET status='superseded',reason='订阅状态已变更',updated_at=now()
      WHERE kind='subscription' AND author=$1 AND status='pending' AND id<>$2`,
        [u.actor, row.id]
      );
      return apply(q, row);
    })
  );

  // A locally paid order is never proof of an external sale. Use exactly
  // the same proof for the ledger, approval and the final dispatch.
  async function erpSales(q, ids, revision) {
    if (!ids.length || !revision) return new Map();
    const rows = await q.all(
      `SELECT id,nonce,payload,receipt FROM jobs WHERE kind='erp' AND action='order'
       AND status='succeeded' AND revision=$1 AND nonce=ANY($2::text[])`,
      [revision, ids.map((id) => 'order:' + id)]
    );
    const proofs = new Map();
    for (const { id, nonce, payload: p, receipt: r } of rows) {
      if (
        r?.action === 'order' &&
        r.mode === 'sandbox' &&
        r.id &&
        ((r.status === 'verified' && r.job === id && r.externalState === 'confirmed') ||
          r.status === 'accepted') &&
        nonce === 'order:' + p.orderId &&
        r.orderId === p.orderId &&
        r.currency === 'CNY' &&
        p.currency === 'CNY' &&
        p.amount === r.amount
      )
        proofs.set(p.orderId, r.amount);
    }
    return proofs;
  }
  async function refundBalance(q, data, exclude) {
    const { orderId, kind, amount, currency } = data;
    check(
      currency === limits.currency && /^(?:LX-[A-F0-9]{16}|pi_[A-Za-z0-9]{1,160})$/.test(orderId),
      400,
      '订单号或币种不正确。'
    );
    integer(amount, 1, 1e9);
    await q.run('SELECT pg_advisory_xact_lock(hashtext($1))', [q.org + ':funds:' + orderId]);
    let paid;
    if (kind === 'stripe' && orderId.startsWith('pi_')) {
      paid = (
        await q.one(
          `SELECT amount FROM charges WHERE payment=$1 AND currency=$2 AND kind='stripe' AND binding=$3 AND revision=$4`,
          [orderId, currency, data.binding, data.revision]
        )
      )?.amount;
    } else if (kind === 'erp' && orderId.startsWith('LX-')) {
      paid = stores
        .get(q.org)
        .shop.db.prepare(
          `SELECT o.amount FROM orders o JOIN payments p ON o.id=p.order_id
        WHERE o.id=? AND p.status='approved' AND p.currency='CNY' AND o.amount=p.amount AND o.owner=p.owner`
        )
        .get(orderId)?.amount;
      if (paid) {
        const proofs = await erpSales(q, [orderId], data.revision);
        check(
          proofs.get(orderId) === paid,
          409,
          '当前 ERP 尚无匹配原付款的成功订单回执，请先核对原连接与订单。'
        );
      }
    }
    check(paid, 404, '当前租户没有可核对的已付订单。');
    const { reserved } = await q.one(
      `SELECT coalesce(sum((data->>'amount')::integer),0) AS reserved FROM cases
      WHERE kind='refund' AND status NOT IN ('rejected','canceled') AND data->>'orderId'=$1 AND id IS DISTINCT FROM $2`,
      [orderId, exclude || null]
    );
    check(amount <= paid - Number(reserved), 409, '超过订单的可退余额，待处理申请也会占用余额。');
  }
  async function validateRefund(q, row, b) {
    const d = row.data;
    check(
      b.kind === d.kind && b.id === d.binding && b.mode === 'sandbox' && b.revision === d.revision,
      409,
      '退款目标已变更。'
    );
    await memberCan(q, row.author, 'billing');
    if (d.amount > limits.refund) {
      check(row.reviewer && row.reviewer !== row.author, 403, '超额退款需要另一位管理员审批。');
      await memberCan(q, row.reviewer, 'review');
    }
    await refundBalance(q, d, row.id);
  }
  const refundPayload = (d) => ({ orderId: d.orderId, currency: d.currency, amount: d.amount });
  async function refund(q, row) {
    const data = row.data;
    const b = await connections.active(q, data.kind, 'refund', { revision: data.revision });
    await validateRefund(q, row, b);
    const job = await getQueue().enqueue(q, b, 'refund', refundPayload(data), 'refund:' + row.id, row.id);
    await q.run("UPDATE cases SET status='queued',updated_at=now() WHERE id=$1", [row.id]);
    return { ...view(row), status: 'queued', job: job.id };
  }
  api.get(
    '/billing',
    authorize('billing', async (q, _u, req) => {
      const number = pageNumber(req);
      const offset = (number - 1) * 50;
      const db = stores.get(q.org).shop.db;
      // Each source has an independent stable order; keep the same per-source
      // limit across pages so a very busy store cannot hide all Stripe tests.
      const orders = db
        .prepare(
          `SELECT o.id,o.amount,o.created,'erp' AS kind FROM orders o JOIN payments p ON o.id=p.order_id
          WHERE p.status='approved' AND p.currency='CNY' AND o.amount=p.amount AND o.owner=p.owner
          ORDER BY o.rowid DESC LIMIT 51 OFFSET ?`
        )
        .all(offset);
      const erp = await connections.active(q, 'erp', 'refund', { optional: true });
      const card = await connections.active(q, 'stripe', 'refund', { optional: true });
      const proofs = await erpSales(
        q,
        orders.map((o) => o.id),
        erp?.mode === 'sandbox' && erp.revision
      );
      for (const o of orders) o.verified = proofs.get(o.id) === o.amount;
      const stripe = await q.all(
        `SELECT payment AS id,amount,kind,created_at AS created,
          coalesce(binding=$2 AND revision=$3,false) AS verified FROM charges
          WHERE kind='stripe' ORDER BY created_at DESC,payment DESC LIMIT 51 OFFSET $1`,
        [offset, card?.id || null, card?.mode === 'sandbox' ? card.revision : null]
      );
      const page = { number, more: orders.length > 50 || stripe.length > 50 };
      const shown = [...stripe.slice(0, 50), ...orders.slice(0, 50)];
      const reserved = await q.all(
        `SELECT data->>'orderId' AS id,sum((data->>'amount')::integer)::bigint AS total
      FROM cases WHERE kind='refund' AND status NOT IN ('rejected','canceled') AND data->>'orderId'=ANY($1::text[]) GROUP BY data->>'orderId'`,
        [shown.map((o) => o.id)]
      );
      const refunds = await listPage(
        q,
        req,
        'recent',
        "SELECT id,status,data,subject,result,reason,created_at FROM cases WHERE kind='refund' ORDER BY created_at DESC,id DESC",
        [],
        50,
        'refundPage'
      );
      return {
        orders: shown.map((o) => ({
          ...o,
          available: o.verified
            ? Math.max(0, o.amount - Number(reserved.find((r) => r.id === o.id)?.total || 0))
            : 0,
        })),
        page,
        limits,
        ...refunds,
        sandbox: true,
      };
    })
  );
  api.post(
    '/refunds',
    authorize('billing', async (q, u, req) => {
      const body = req.body;
      check(body.confirm === true && body.currency === 'CNY', 400, '请确认付款来源和人民币金额。');
      const orderId = str(body.orderId, 170);
      const kind = orderId.startsWith('pi_') ? 'stripe' : 'erp';
      const b = await connections.active(q, kind, 'refund');
      check(b.mode === 'sandbox', 403, '仅允许测试环境退款。');
      const data = {
        orderId,
        kind,
        amount: integer(body.amount, 1, 1e9),
        currency: body.currency,
        reason: clean(body.reason, 180),
        binding: b.id,
        revision: b.revision,
      };
      const nonce = 'refund:' + u.actor + ':' + uuid(body.nonce);
      const old = await replay(q, nonce, data);
      if (old) return old;
      await refundBalance(q, data);
      const row = await saveCase(q, { kind: 'refund', subject: '订单退款 ' + orderId, data, nonce });
      return data.amount > limits.refund ? view(row) : refund(q, row);
    })
  );
  async function preflight(q, b, job) {
    if (job.action !== 'refund') return;
    const row = await q.one(
      "SELECT * FROM cases WHERE kind='refund' AND id=$1 AND status='queued' FOR SHARE",
      [job.case_id]
    );
    check(
      row && job.nonce === 'refund:' + row.id && isDeepStrictEqual(job.payload, refundPayload(row.data)),
      409,
      '退款依据与任务不一致。'
    );
    await validateRefund(q, row, b);
  }
  return { apply, refund, preflight };
}
