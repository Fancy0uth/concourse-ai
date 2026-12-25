import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { visualCatalog } from './references.mjs';
import { catalogStore, fault, handler } from './catalog.mjs';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const isUUID = (value) => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
const MEMBER_DAYS = 30;
export const COUPON = 'WELCOME30';
export const MEMBER_CENTS = 3000;
export const MEMBER_MINIMUM = 20000;
export const offerSummary =
  '测试会员每份会籍可享一次满 ¥' +
  MEMBER_MINIMUM / 100 +
  ' 减 ¥' +
  MEMBER_CENTS / 100 +
  '。手机结算时须单独同意入会，能否使用以复核结果为准。';
export function canOffer(cents, limits) {
  return cents >= MEMBER_MINIMUM && limits.maxAutonomousDiscountPct >= (MEMBER_CENTS * 100) / cents;
}

export function createCommerce({ state, dataDir, persist, onChange, recordOrder, now = Date.now }) {
  const { db, tx, update, sync, take, readCatalog, profile } = catalogStore(dataDir, state);
  const iso = () => new Date(now()).toISOString();
  const memberById = db.prepare(
    'SELECT id,joined,expires,consumed FROM members WHERE id=? AND revoked IS NULL AND expires>?'
  );
  const orderFor = db.prepare('SELECT receipt FROM orders WHERE quote=? AND owner=?');
  const charge = db.prepare('INSERT INTO payments VALUES(?,?,?,?,?,?,?,?)');

  function phone(v) {
    if (v.kind === 'screen') fault('请在个人手机上确认。', 403);
  }
  function invalidate(v) {
    delete v.purchaseHash;
    delete v.purchaseUntil;
    delete v.purchaseLocation;
    delete v.quote;
  }
  function member(v) {
    if (!v.memberId || v.kind === 'screen') return null;
    const row = memberById.get(v.memberId, now());
    return row ? { id: row.id, expires: row.expires, eligible: !row.consumed } : null;
  }
  function recover(v) {
    if (!v.quote) return;
    const row = orderFor.get(v.quote.id, v.session.id);
    if (row) {
      v.lastReceipt = JSON.parse(row.receipt);
      v.cart = [];
      invalidate(v);
    }
  }
  function validJersey(item, jersey) {
    return (
      jersey === undefined ||
      (item?.category === 'Apparel' &&
        item.family === 'JERSEY' &&
        typeof jersey === 'string' &&
        /^[0-9]{1,2}$/.test(jersey))
    );
  }
  // Printed numbers identify distinct order lines, never a second pool of stock.
  function sameVariant(line, sku, size) {
    return line.sku === sku && line.size === size;
  }
  function otherQuantity(cart, sku, size, jersey) {
    return cart.reduce(
      (sum, line) => (sameVariant(line, sku, size) && line.jersey !== jersey ? sum + line.qty : sum),
      0
    );
  }
  function calculate(v, catalog, strict = false) {
    const cart = v.cart || [];
    const lines = cart.map(({ sku, size, qty, jersey }) => {
      const item = catalog.find((i) => i.sku === sku);
      const stock = item && Object.hasOwn(item.stockBySize, size) ? item.stockBySize[size] : 0;
      const reserved = otherQuantity(cart, sku, size, jersey);
      const available = Math.max(0, stock - reserved);
      if (strict && (!item || available < qty || reserved + qty > 9))
        fault('库存不足或规格已下架，请调整购物车。', 409);
      if (strict && !validJersey(item, jersey)) fault('定制选项已失效，请移除后重新选购。', 409);
      return {
        sku,
        size,
        qty,
        ...(jersey ? { jersey } : {}),
        name: item?.name || sku,
        available,
        ...(reserved ? { reserved } : {}),
        price: Math.round((item?.price || 0) * 100),
        aisle: item?.aisle || '',
      };
    });
    const subtotal = lines.reduce((sum, line) => sum + line.qty * line.price, 0);
    const account = member(v);
    const available = !!account?.eligible && canOffer(subtotal, state.guardrails);
    return { lines, subtotal, member: account, couponAvailable: available };
  }
  function snapshot(v) {
    recover(v);
    const totals = calculate(v, readCatalog());
    return {
      ...totals,
      store: profile().name,
      currency: 'CNY',
      sandbox: true,
      quote: v.quote?.until > now() && v.quote.locationVersion === profile().locationVersion ? v.quote : null,
      receipt: v.lastReceipt || null,
    };
  }

  function changeLine(v, body) {
    recover(v);
    const { sku, size, qty, jersey } = body;
    const item = state.inventory.find((i) => i.sku === sku);
    if (!item || typeof size !== 'string' || !Object.hasOwn(item.stockBySize, size))
      fault('没有此商品或规格。', 404);
    if (!Number.isInteger(qty) || qty < 0 || qty > 9) fault('每个规格限购 9 件。');
    if (qty && !validJersey(item, jersey)) fault('该商品暂不支持此号码。请选球衣并输入 1 至 2 位数字。', 422);
    const cart = v.cart || [];
    const matches = (line) => sameVariant(line, sku, size) && line.jersey === jersey;
    const current = cart.find(matches);
    const others = otherQuantity(cart, sku, size, jersey);
    // Legacy callers used only SKU and size. Never silently replace the print.
    if (others && !current && body.separatePrints !== true) fault('请指定要修改的印号或另加一件。', 409);
    if (qty + others > 9) fault('每个规格的所有印号合计限购 9 件。');
    // When stock shrinks, still allow the owner to reduce an existing line.
    if (qty > (current?.qty || 0) && item.stockBySize[size] < qty + others)
      fault('该规格库存不足，请调整所有印号的总数量。', 409);
    const lines = cart.filter((l) => !matches(l));
    if (qty) lines.push({ sku, size, qty, ...(jersey ? { jersey } : {}) });
    if (lines.length > 10) fault('每次最多购买 10 种规格与印号组合。');
    v.cart = lines;
    invalidate(v);
    persist();
    return snapshot(v);
  }

  function membership(v, { action, consent, credential }) {
    phone(v);
    recover(v);
    let newKey;
    if (action === 'enroll') {
      if (consent !== true) fault('加入测试会员需要单独同意。', 403);
      if (!member(v)) {
        const id = 'LX-' + randomBytes(6).toString('hex').toUpperCase();
        newKey = token();
        db.prepare('INSERT INTO members VALUES(?,?,?,?,NULL,NULL)').run(
          id,
          digest(newKey),
          now(),
          now() + MEMBER_DAYS * 86400000
        );
        v.memberId = id;
      }
    } else if (action === 'restore') {
      if (typeof credential !== 'string' || credential.length !== 43) fault('无效会员凭证。', 403);
      const m = db
        .prepare('SELECT id FROM members WHERE credential=? AND revoked IS NULL AND expires>?')
        .get(digest(credential), now());
      if (!m) fault('会员凭证无效或已过期。', 403);
      v.memberId = m.id;
    } else if (action === 'leave') {
      if (v.memberId)
        db.prepare('UPDATE members SET revoked=?, credential=NULL WHERE id=?').run(now(), v.memberId);
      delete v.memberId;
    } else fault('未知会员操作。');
    invalidate(v);
    persist();
    return { ...snapshot(v), credential: newKey };
  }

  function issue(v) {
    recover(v);
    if (v.kind !== 'screen') fault('请直接在手机确认。', 403);
    if (!calculate(v, readCatalog(), true).lines.length) fault('购物车为空。');
    const code = token();
    // A purchase cannot be recovered with a route code or vice versa.
    v.purchaseHash = digest(code);
    v.purchaseLocation = profile().locationVersion;
    v.purchaseUntil = now() + 5 * 60 * 1000;
    v.expiresAt = now() + 45000;
    persist();
    return { code, until: v.purchaseUntil };
  }
  function quote(v, { coupon }) {
    phone(v);
    recover(v);
    const { lines, subtotal, couponAvailable } = calculate(v, readCatalog(), true);
    if (!lines.length) fault('购物车为空。');
    if (coupon && (coupon !== COUPON || !couponAvailable)) fault('优惠不适用、已使用或已过期。', 409);
    const discount = coupon ? MEMBER_CENTS : 0;
    const source = v.purchaseSource || (v.kind === 'product' ? 'product' : 'handoff');
    const { name: store, locationVersion } = profile();
    v.quote = {
      id: randomUUID(),
      until: now() + 5 * 60 * 1000,
      channel: source,
      store,
      locationVersion,
      lines,
      subtotal,
      discount,
      amount: subtotal - discount,
      coupon: discount ? COUPON : null,
      currency: 'CNY',
    };
    persist();
    return snapshot(v);
  }

  // A payment event and the matching inventory, order and attribution rows are
  // committed in one SQLite transaction. A replay only returns the saved receipt.
  function confirm(v, { quoteId, eventId, outcome }, erpRevision) {
    phone(v);
    if (!isUUID(quoteId) || !isUUID(eventId) || !['approved', 'declined', 'canceled'].includes(outcome)) {
      fault('确认信息无效。');
    }
    const owner = v.session.id;
    const result = tx(() => {
      const existing = orderFor.get(quoteId, owner);
      if (existing) return { status: 'approved', receipt: JSON.parse(existing.receipt), replay: true };
      const previous = db.prepare('SELECT * FROM payments WHERE id=?').get(eventId);
      if (previous) {
        if (previous.quote !== quoteId || previous.owner !== owner || previous.status !== outcome)
          fault('回执编号已被使用。', 409);
        return { status: previous.status, replay: true };
      }
      const q = v.quote;
      if (!q || q.id !== quoteId || q.until <= now()) fault('结算单已失效，请重新核价。', 409);
      const location = profile();
      if (q.store !== location.name || q.locationVersion !== location.locationVersion)
        fault('门店已变更，请核对自提门店并重新核价。', 409);
      const { lines, subtotal, couponAvailable } = calculate(v, readCatalog(), true);
      if (
        q.lines.length !== lines.length ||
        q.subtotal !== subtotal ||
        lines.some((l, i) =>
          ['price', 'sku', 'size', 'qty', 'jersey', 'name'].some((k) => l[k] !== q.lines[i][k])
        )
      )
        fault('商品价格或规格已变更，请重新核价。', 409);
      if (q.discount && (!couponAvailable || q.coupon !== COUPON || q.discount !== MEMBER_CENTS))
        fault('优惠已失效，请重新核价。', 409);
      if (q.amount !== subtotal - q.discount || q.currency !== 'CNY') fault('金额或币种不一致。', 409);
      if (outcome !== 'approved') {
        charge.run(eventId, quoteId, owner, outcome, q.amount, 'CNY', null, iso());
        return { status: outcome };
      }
      const id = 'LX-' + randomBytes(8).toString('hex').toUpperCase();
      if (q.discount) {
        const redeemed = db
          .prepare(
            'UPDATE members SET consumed=? WHERE id=? AND consumed IS NULL AND revoked IS NULL AND expires>?'
          )
          .run(id, v.memberId, now());
        if (redeemed.changes !== 1) fault('优惠不可重复使用。', 409);
      }
      for (const line of lines) take(line, id);
      const receipt = {
        id,
        payment: 'TEST-' + eventId,
        channel: q.channel,
        store: q.store,
        lines,
        subtotal,
        discount: q.discount,
        amount: q.amount,
        currency: 'CNY',
        created: iso(),
        sandbox: true,
      };
      db.prepare('INSERT INTO orders VALUES(?,?,?,?,?,?,?,?)').run(
        id,
        quoteId,
        owner,
        JSON.stringify(receipt),
        q.amount,
        q.discount,
        q.channel,
        receipt.created
      );
      charge.run(eventId, quoteId, owner, outcome, q.amount, 'CNY', id, receipt.created);
      db.prepare('INSERT INTO attribution VALUES(?,?,?,?)').run(
        id,
        q.channel,
        receipt.store,
        receipt.created
      );
      recordOrder?.(db, receipt, erpRevision);
      return { status: 'approved', receipt };
    });
    recover(v);
    sync();
    persist();
    if (result.status === 'approved' && !result.replay) onChange();
    return { ...snapshot(v), ...result };
  }

  function report() {
    const totals = db
      .prepare(
        'SELECT COUNT(*) AS orders, IFNULL(SUM(amount),0) AS sales, IFNULL(SUM(discount),0) AS discount FROM orders'
      )
      .get();
    const payments = db
      .prepare(
        "SELECT COUNT(*) AS paid, IFNULL(SUM(amount),0) AS receipts FROM payments WHERE status='approved'"
      )
      .get();
    const { attributed } = db.prepare('SELECT COUNT(*) AS attributed FROM attribution').get();
    const { mismatch } = db
      .prepare(
        'SELECT COUNT(*) AS mismatch FROM orders o LEFT JOIN payments p ON o.id=p.order_id LEFT JOIN attribution a ON o.id=a.order_id ' +
          "WHERE p.id IS NULL OR p.amount!=o.amount OR p.status!='approved' OR p.currency!='CNY' OR a.order_id IS NULL OR a.channel!=o.channel"
      )
      .get();
    const { drift } = db
      .prepare(
        'SELECT COUNT(*) AS drift FROM stock AS s WHERE qty!=(SELECT SUM(delta) FROM inventory_log i WHERE i.sku=s.sku AND i.size=s.size)'
      )
      .get();
    const recent = db
      .prepare('SELECT receipt FROM orders ORDER BY rowid DESC LIMIT 30')
      .all()
      .map((o) => JSON.parse(o.receipt));
    const failures = db
      .prepare(
        "SELECT id,status,amount,created FROM payments WHERE status!='approved' ORDER BY rowid DESC LIMIT 15"
      )
      .all();
    const { failureCount } = db
      .prepare("SELECT COUNT(*) AS failureCount FROM payments WHERE status!='approved'")
      .get();
    return {
      store: profile().name,
      ...totals,
      ...payments,
      attributed,
      mismatch,
      drift,
      recent,
      failures,
      failureCount,
      balanced:
        !mismatch &&
        !drift &&
        totals.sales === payments.receipts &&
        totals.orders === payments.paid &&
        payments.paid === attributed,
    };
  }

  function visits(app) {
    app.get(
      '/api/visit/visual',
      handler(() => visualCatalog(db, readCatalog()))
    );
    app.get(
      '/api/visit/shop',
      handler((req, { visit }) => ({
        ...snapshot(visit),
        catalog: readCatalog(),
        hasBranches: req.hasBranches,
      }))
    );
    app.post(
      '/api/visit/cart',
      handler((req, { visit }) => changeLine(visit, req.body))
    );
    app.post(
      '/api/visit/member',
      handler((req, { visit }) => membership(visit, req.body))
    );
    app.post(
      '/api/visit/buy-code',
      handler((_req, { visit }) => issue(visit))
    );
    app.post(
      '/api/visit/quote',
      handler((req, { visit }) => quote(visit, req.body))
    );
    app.post(
      '/api/visit/confirm',
      handler((req, { visit }) => confirm(visit, req.body, req.lx?.erpRevision))
    );
  }

  function studio(app) {
    app.get(
      '/api/shop/report',
      handler(() => ({ ...report(), inventory: readCatalog() }))
    );
    app.post(
      '/api/shop/stock',
      handler((req) => {
        tx(() => update({ ...req.body, source: undefined }));
        const inventory = sync();
        persist();
        onChange();
        return { inventory, ...report() };
      })
    );
  }
  return {
    visits,
    studio,
    report,
    db,
    profile,
    sync,
    tx,
    snapshot,
    changeLine,
    membership,
    quote,
    confirm,
    adjust(input) {
      tx(() => update(input));
      const items = sync();
      persist();
      onChange();
      return items;
    },
  };
}
