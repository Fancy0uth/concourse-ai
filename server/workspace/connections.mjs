import { createHash } from 'node:crypto';
import { listPage } from './pages.mjs';
import express from 'express';
import Stripe from 'stripe';
import { canRecover, directory, verify, lookup, RemoteFailure } from './adapters.mjs';
import { check, str, clean, Problem, route, pick, can, uuid } from './base.mjs';

const keys = Object.keys(directory);
const ready = ['declared', 'authenticated', 'authorized'];
// Bind the destination separately from the secret, so key rotation is safe
// and a deployment cannot silently redirect an already accepted order.
export function target(b) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        b.id,
        b.kind,
        b.driver,
        b.mode,
        b.origin,
        b.repo,
        b.receiver,
        b.apiVersion,
        [...b.actions].sort(),
        ...(b.calendarPath ? [b.calendarPath, b.account] : []),
        ...(b.readScope ? [b.readScope] : []),
        // The group webhook key is itself the destination, not just an access credential.
        ...(['dingtalk', 'wecom'].includes(b.kind) && b.driver === 'native' ? [b.secret] : []),
      ])
    )
    .digest('hex');
}

export const isLab = (b) => !!b?.lab || b?.id === 'lab-gitea';
export async function remote(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof RemoteFailure) throw new Problem(502, e.message);
    if (e instanceof Problem) throw e;
    throw new Problem(502, '外部服务暂未确认，稍后再试。');
  }
}

export function connections({ app, api, authorize, db, bindings, stores }) {
  const resolve = (org, row) =>
    row &&
    bindings(org).find(
      (b) =>
        b.id === row.binding &&
        b.kind === row.kind &&
        (isLab(b) || row.target === target(b)) &&
        b.mode === row.mode
    );
  async function active(q, kind, action, { optional = false, revision } = {}) {
    const row = await q.one('SELECT * FROM connectors WHERE kind=$1 FOR SHARE', [kind]);
    const b = resolve(q.org, row);
    if (
      !b ||
      !(ready.includes(row.status) || (isLab(b) && row.status === 'configured')) ||
      !b.actions.includes(action) ||
      (revision !== undefined && row.revision !== revision)
    ) {
      if (optional) return null;
      throw new Problem(409, '此渠道尚未授权、已停用或已换绑，请运营人员复核连接。');
    }
    return { ...b, revision: row.revision };
  }
  const admin = (u) => check(can(u.role, 'manage'), 403, '只有管理员可以更换凭据或停用连接。');
  api.get(
    '/integrations',
    authorize('integrate', async (q, _u, req) => {
      const list = bindings(q.org);
      const rows = await q.all(
        'SELECT kind,binding,status,detail,checked_at,revision,mode,target FROM connectors'
      );
      // Scope evidence to the active revision. Never store or return the remote payload here.
      const reads = list.some((b) => b.readScope)
        ? await q.all(`SELECT DISTINCT ON (subject)
          subject,detail->>'verifiedAt' AS at,detail->>'receipt' AS receipt,detail->>'revision' AS revision
          FROM audit WHERE action='connector.lookup' AND detail ? 'verifiedAt' ORDER BY subject,id DESC`)
        : [];
      const connectors = keys.map((kind) => {
        const [label, actions] = directory[kind];
        const row = rows.find((r) => r.kind === kind);
        const options = list
          .filter((b) => b.kind === kind)
          .map(({ id, driver, actions, mode }) => ({ id, driver, actions, mode }));
        const matched = resolve(q.org, row);
        const read =
          matched?.readScope && ready.includes(row.status)
            ? reads.find((v) => v.subject === kind && v.revision === String(row.revision))
            : undefined;
        return {
          kind,
          label,
          actions,
          options,
          binding: row?.binding,
          revision: row?.revision || 0,
          mode: row?.mode,
          checked_at: row?.checked_at,
          ...(read ? { lastRead: { at: read.at, receipt: read.receipt } } : {}),
          status: !row ? 'absent' : !matched ? 'changed' : row.status,
          detail: row && !matched ? '服务端目标已变更，需重新绑定。' : row?.detail || '',
          granted: matched?.actions || [],
        };
      });
      const state = pick(req.query.queue || 'all', ['all', 'attention', 'working', 'succeeded']);
      const scope = {
        all: null,
        attention: ['failed', 'manual', 'uncertain'],
        working: ['processing', 'queued'],
        succeeded: ['succeeded'],
      }[state];
      const { jobs, page } = await listPage(
        q,
        req,
        'jobs',
        `SELECT id,case_id,kind,action,status,attempts,receipt,issue,revision,created_at,updated_at
      FROM jobs WHERE ($1::text[] IS NULL OR status=ANY($1)) ORDER BY created_at DESC,id DESC`,
        [scope]
      );
      for (const job of jobs) {
        const row = rows.find((r) => r.kind === job.kind && r.revision === job.revision);
        job.readable = canRecover(resolve(q.org, row));
      }
      return { connectors, jobs, page };
    })
  );

  api.post(
    '/connectors/:kind/:op',
    authorize('integrate', async (q, u, req) => {
      const kind = pick(req.params.kind, keys);
      const op = pick(req.params.op, ['bind', 'disable', 'verify', 'lookup', 'import']);
      const body = req.body;
      if (['bind', 'disable'].includes(op)) admin(u);
      const row = await q.one('SELECT * FROM connectors WHERE kind=$1 FOR UPDATE', [kind]);
      check(body.revision === (row?.revision || 0), 409, '连接已更新，请刷新。');
      let audit = {},
        result;
      if (op === 'bind') {
        const b = bindings(q.org).find((b) => b.id === body.binding && b.kind === kind);
        check(b, 404, '此空间没有可用的凭据引用。');
        check(b.mode !== 'production' || body.confirm === true, 400, '请确认生产环境操作。');
        const tested = await remote(() => verify(b, q.org));
        result = await q.one(
          `INSERT INTO connectors(kind,binding,mode,status,detail,checked_at,target) VALUES($1,$2,$3,$4,$5,now(),$6)
        ON CONFLICT(tenant_id,kind) DO UPDATE SET binding=$2,mode=$3,status=$4,detail=$5,checked_at=now(),target=$6,
        revision=connectors.revision+1 RETURNING revision,status,detail`,
          [kind, b.id, b.mode, tested.status, tested.detail, target(b)]
        );
        audit = { binding: b.id, mode: b.mode, actions: b.actions };
      } else {
        const b = resolve(q.org, row);
        check(row, 404, '请先绑定连接。');
        if (op === 'disable') {
          result = await q.one(
            `UPDATE connectors SET revision=revision+1,status='disabled',detail='已被管理员停用。'
          WHERE kind=$1 RETURNING revision,status`,
            [kind]
          );
        } else if (op === 'verify') {
          check(b && row.status !== 'disabled', 409, '请重新绑定连接。');
          const tested = await verify(b, q.org).catch((e) => ({
            status: 'failed',
            detail: e instanceof RemoteFailure ? e.message : '外部身份核验失败。',
          }));
          result = await q.one(
            `UPDATE connectors SET status=$2,detail=$3,checked_at=now()
          WHERE kind=$1 RETURNING revision,status,detail`,
            [kind, tested.status, tested.detail]
          );
          audit = { status: tested.status };
        } else {
          const binding = await active(q, kind, 'lookup');
          if (binding.readScope) {
            check(op === 'lookup' && body.confirm === true, 400, '请确认按已授权编号只读核对。');
            if (kind !== 'youzan') admin(u);
          }
          const product = kind === 'erp' || kind === 'shopify';
          const input = product
            ? { sku: str(body.sku, 64), size: clean(body.size || 'M', 30) }
            : { query: clean(body.query, 120) };
          if (product) check(/^[\w.-]+$/.test(input.sku));
          const found = await remote(() => lookup(binding, q.org, input));
          audit = {
            receipt: found.receipt,
            ...(binding.readScope
              ? {
                  verifiedAt: found.verifiedAt,
                  revision: binding.revision,
                  mode: binding.mode,
                  status: found.status || 'inventory',
                }
              : {}),
          };
          if (op === 'import') {
            check(
              kind === 'erp' && body.confirm === true && found.price === body.price && found.qty === body.qty,
              409,
              '请先查询并确认最新库存和价格。'
            );
            stores.get(q.org).change({
              ...found,
              version: body.version,
              source: isLab(binding)
                ? binding.driver === 'native'
                  ? 'Tryton 测试账套'
                  : 'ERP 样例网关'
                : binding.mode === 'sandbox'
                  ? 'ERP 沙盒'
                  : 'ERP 授权导入',
            });
            audit = { ...audit, ...input, qty: found.qty, price: found.price };
          }
          result = found;
        }
      }
      await q.audit('connector.' + op, kind, audit);
      if (kind === 'phone' && (op === 'bind' || op === 'disable' || result.status === 'failed'))
        q.notify('phone.disabled');
      q.notify('admin');
      return result;
    })
  );

  // Match both the endpoint and signed metadata. The same event or intent
  // can be delivered many times, but only one charge may back a refund.
  app.post(
    '/hooks/stripe/:org',
    express.raw({ type: 'application/json', limit: '96kb' }),
    route(async (req, res) => {
      const org = uuid(req.params.org);
      const result = await db.tx(org, null, async (q) => {
        const b = await active(q, 'stripe', 'refund');
        check(b.driver === 'native' && b.mode === 'sandbox' && Buffer.isBuffer(req.body), 403);
        let event;
        try {
          event = Stripe.webhooks.constructEvent(req.body, req.get('stripe-signature'), b.hook, 300);
        } catch {
          throw new Problem(401, '签名校验失败。');
        }
        check(
          event.livemode === false &&
            event.type === 'payment_intent.succeeded' &&
            /^evt_\w{1,160}$/.test(event.id),
          400
        );
        const p = event.data?.object;
        check(
          p?.object === 'payment_intent' &&
            p.metadata?.lx_org === org &&
            /^pi_[a-zA-Z0-9]{1,160}$/.test(p.id) &&
            p.livemode === false &&
            p.status === 'succeeded' &&
            p.currency === 'cny' &&
            Number.isSafeInteger(p.amount_received) &&
            p.amount_received > 0 &&
            p.amount_received <= 1e9,
          400
        );
        const count = await q.run(
          `INSERT INTO callbacks(kind,remote_id,result) VALUES('stripe',$1,$2)
        ON CONFLICT DO NOTHING`,
          [event.id, { id: p.id, amount: p.amount_received }]
        );
        if (!count) {
          const old = await q.one("SELECT result FROM callbacks WHERE kind='stripe' AND remote_id=$1", [
            event.id,
          ]);
          check(old.result.id === p.id && old.result.amount === p.amount_received, 409);
        }
        const added = await q.run(
          `INSERT INTO charges(kind,payment,amount,currency,binding,revision)
        VALUES('stripe',$1,$2,'CNY',$3,$4) ON CONFLICT DO NOTHING`,
          [p.id, p.amount_received, b.id, b.revision]
        );
        if (!added) {
          const old = await q.one(
            "SELECT amount,binding,revision FROM charges WHERE kind='stripe' AND payment=$1",
            [p.id]
          );
          check(old.amount === p.amount_received && old.binding === b.id && old.revision === b.revision, 409);
        } else {
          await q.audit('charge.stripe.test', p.id, { amount: p.amount_received });
          q.notify('admin');
        }
        return { received: true, replay: !added };
      });
      res.json(result);
    })
  );
  return { active, resolve };
}
