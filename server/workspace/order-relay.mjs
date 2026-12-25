import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { check } from './base.mjs';
import { verifyStores } from './store-identity.mjs';

export const orderChannel = (channel) =>
  channel === 'product' ? 'qr' : channel === 'handoff' ? 'kiosk' : channel;
export const orderLines = (r) =>
  r.lines.map(({ sku, size, qty, price, jersey }) => ({
    sku,
    size,
    qty,
    price,
    ...(jersey ? { jersey } : {}),
  }));
const payloadFor = (r) => ({
  orderId: r.id,
  amount: r.amount,
  currency: r.currency,
  lines: orderLines(r),
});

// Restoring an older point in time differs from restarting the same ledger.
// The external party might already have received this order after the snapshot.
// Record a hold before the normal relay starts, even if no PG job existed yet.
export async function holdRestoredOrders(home, q) {
  const path = join(home, 'stores', q.org, 'livex-sandbox.sqlite');
  if (!existsSync(path)) return;
  const local = new DatabaseSync(path, { readOnly: true });
  try {
    if (!local.prepare("SELECT 1 FROM sqlite_schema WHERE name='erp_pending'").get()) return;
    const pending = local.prepare(`SELECT p.revision,o.receipt FROM erp_pending p
      JOIN orders o ON o.id=p.order_id WHERE p.revision>0`);
    for (const item of pending.iterate()) {
      const r = JSON.parse(item.receipt);
      const added = await q.run(
        `INSERT INTO jobs(kind,action,revision,payload,nonce,status,issue)
        VALUES('erp','order',$1,$2,$3,'uncertain','从备份恢复的门店订单，需先核对外部记录。')
        ON CONFLICT DO NOTHING`,
        [item.revision, payloadFor(r), 'order:' + r.id]
      );
      if (added) await q.audit('order.hold', r.id);
    }
  } finally {
    local.close();
  }
}

// Commit the handoff record in the very same SQLite transaction as payment,
// inventory and attribution. Delete it only after the PostgreSQL job commits.
// A crash between those two commits is safe because the order nonce is unique.
export function orderRelay(ctx) {
  const { db, stores, connections, queue, home } = ctx;
  const running = new Map(),
    dirty = new Set();
  let stopping = false;
  const remaining = new Set();
  function initialize(local) {
    local.exec(
      'CREATE TABLE IF NOT EXISTS erp_pending (order_id TEXT PRIMARY KEY REFERENCES orders(id),revision INTEGER NOT NULL)'
    );
  }
  async function revision(q) {
    const b = await connections.active(q, 'erp', 'order', { optional: true });
    return b?.mode === 'sandbox' ? b.revision : 0;
  }
  function record(local, org, receipt, revision) {
    check(Number.isInteger(revision) && revision >= 0, 409, '订单缺少门店同步配置。');
    local.prepare('INSERT INTO erp_pending(order_id,revision) VALUES(?,?)').run(receipt.id, revision);
    queueMicrotask(() => schedule(org));
  }
  async function drain(org) {
    const local = stores.get(org).shop.db;
    const next = local.prepare(`SELECT p.revision,o.receipt,o.owner FROM erp_pending p
      JOIN orders o ON o.id=p.order_id ORDER BY p.rowid LIMIT 1`);
    const delivered = local.prepare('DELETE FROM erp_pending WHERE order_id=?');
    for (let i = 0; i < 50; i++) {
      const item = next.get();
      if (!item) return;
      const r = JSON.parse(item.receipt);
      await db.tx(org, null, async (q) => {
        const channel = orderChannel(r.channel);
        await q.event(channel, r.id, 'paid-test', {
          amount: r.amount,
          discount: r.discount,
          ...(item.owner.startsWith('digital-') ? { thread: item.owner.slice(8) } : {}),
        });
        if (item.revision > 0) {
          // Never substitute a new binding for the one present at checkout.
          // A retired revision is rejected by the worker and visible to staff.
          const binding = await connections.active(q, 'erp', 'order', {
            revision: item.revision,
            optional: true,
          });
          const payload = payloadFor(r);
          if (binding?.mode === 'sandbox') await queue.enqueue(q, binding, 'order', payload, 'order:' + r.id);
          else if (
            await q.run(
              `INSERT INTO jobs(kind,action,revision,payload,nonce,status,issue)
            VALUES('erp','order',$1,$2,$3,'manual','成交时使用的连接已失效，请核对原订单。') ON CONFLICT DO NOTHING`,
              [item.revision, payload, 'order:' + r.id]
            )
          )
            await q.audit('order.manual', r.id, { channel });
        } else await q.audit('order.local', r.id, { channel });
        q.notify('admin');
      });
      delivered.run(r.id);
    }
    dirty.add(org);
  }
  function schedule(org) {
    if (stopping) return;
    if (running.has(org)) {
      dirty.add(org);
      return;
    }
    remaining.delete(org);
    const task = drain(org)
      .catch((e) => {
        remaining.add(org);
        console.error('[order relay]', e.code || 'will retry');
      })
      .finally(() => {
        running.delete(org);
        if (dirty.delete(org) && !remaining.has(org)) schedule(org);
      });
    running.set(org, task);
  }
  const timer = setInterval(() => {
    for (const id of remaining) schedule(id);
  }, 3500);
  timer.unref();
  async function start() {
    const orgs = await db.orgs();
    verifyStores(home, orgs);
    for (const org of orgs) {
      const file = join(home, 'stores', org, 'livex-sandbox.sqlite');
      if (!existsSync(file)) continue;
      const local = new DatabaseSync(file, { readOnly: true });
      try {
        if (
          local.prepare("SELECT 1 FROM sqlite_schema WHERE name='erp_pending'").get() &&
          local.prepare('SELECT 1 FROM erp_pending LIMIT 1').get()
        )
          schedule(org);
      } finally {
        local.close();
      }
    }
  }
  return {
    initialize,
    record,
    revision,
    start,
    async close() {
      clearInterval(timer);
      stopping = true;
      await Promise.all(running.values());
    },
  };
}
