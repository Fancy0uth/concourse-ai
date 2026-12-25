import { randomUUID } from 'node:crypto';
import { fault, handler } from './catalog.mjs';

const targets = { discount_50: 'discounted_50', pause_30d: 'paused', cancel: 'canceled', reset: 'active' };
const notes = { discount_50: '连续 3 个月享 5 折', pause_30d: '暂停 30 天', cancel: '本期结束后取消', reset: null };

// Local billing sandbox. Existing clients may omit revision for their first operation.
export function installBilling(app, { db, state, persist, log }) {
  db.exec('CREATE TABLE IF NOT EXISTS billing (customer TEXT PRIMARY KEY, revision INTEGER, cycle INTEGER, data TEXT);' +
    'CREATE TABLE IF NOT EXISTS billing_events (event TEXT PRIMARY KEY, customer TEXT, cycle INTEGER, action TEXT, receipt TEXT, UNIQUE(customer,cycle,action));');
  const customer = state.subscription.customerId;
  const initial = { ...state.subscription, revision: 0, cycle: 1, currency: 'USD', sandbox: true };
  db.prepare('INSERT OR IGNORE INTO billing VALUES(?,?,?,?)').run(customer, 0, 1, JSON.stringify(initial));
  const read = () => JSON.parse(db.prepare('SELECT data FROM billing WHERE customer=?').get(customer).data);
  function reload() {
    const current = read();
    state.subscription = current;
    const discounted = current.status === 'discounted_50';
    state.analytics.billing = {
      discountCost: discounted ? 73.5 : 0,
      projectedRetention: discounted ? 73.5 : 0,
      captured: 0,
      monthlyRecurring: current.status === 'active' || discounted ? current.monthlyPrice : 0,
      operations: db.prepare("SELECT COUNT(*) AS count FROM billing_events WHERE customer=? AND action!='reset'").get(customer).count,
    };
  }
  reload();
  app.post('/api/stripe/action', handler(req => {
    const { action, revision, operationId } = req.body || {};
    if (typeof action !== 'string' || !Object.hasOwn(targets, action) ||
        (operationId !== undefined && !/^[a-zA-Z0-9_-]{8,80}$/.test(operationId))) fault('订阅操作无效。');
    const respond = (receipt, replay) => {
      reload();
      return { subscription: state.subscription, analytics: state.analytics, receipt, replay };
    };
    const current = read();
    if (operationId) {
      const old = db.prepare('SELECT * FROM billing_events WHERE event=?').get(operationId);
      if (old) {
        if (old.customer !== customer || old.action !== action) fault('操作编号冲突。', 409);
        return respond(JSON.parse(old.receipt), true);
      }
    }
    if (action === 'discount_50' && (!Number.isFinite(state.guardrails.maxAutonomousDiscountPct) ||
        state.guardrails.maxAutonomousDiscountPct < 50)) fault('折扣超过自主审批额度。', 403);
    if (current.status === targets[action]) {
      const saved = db.prepare('SELECT receipt FROM billing_events WHERE customer=? AND cycle=? AND action=?')
        .get(customer, current.cycle, action);
      return respond(saved ? JSON.parse(saved.receipt) : null, true);
    }
    if (revision !== undefined && revision !== current.revision) fault('订阅状态已更新，请刷新后再确认。', 409);
    if (current.status !== 'active' && action !== 'cancel' && action !== 'reset') fault('当前订阅已处理，不能重复授权。', 409);
    if (current.revision > 0 && action !== 'reset' && revision === undefined) fault('请刷新后提交最新订阅版本。', 409);
    const event = operationId || randomUUID();
    const next = {
      ...current, revision: current.revision + 1, cycle: current.cycle + (action === 'reset' ? 1 : 0),
      status: targets[action], discountNote: notes[action], monthlyPrice: action === 'discount_50' ? 24.5 : 49,
    };
    const receipt = {
      id: 'SUB-' + randomUUID(), action, revision: next.revision, cycle: next.cycle,
      status: next.status, sandbox: true, currency: 'USD', captured: 0, created: new Date().toISOString(),
    };
    db.exec('BEGIN IMMEDIATE');
    try {
      const updated = db.prepare('UPDATE billing SET revision=?,cycle=?,data=? WHERE customer=? AND revision=?')
        .run(next.revision, next.cycle, JSON.stringify(next), customer, current.revision);
      if (!updated.changes) fault('请刷新后再确认。', 409);
      db.prepare('INSERT INTO billing_events VALUES(?,?,?,?,?)').run(event, customer, next.cycle, action, JSON.stringify(receipt));
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    const result = respond(receipt, false);
    log('订阅沙盒', action + ' · ' + receipt.id, 'Sandbox');
    persist();
    return result;
  }));
}
