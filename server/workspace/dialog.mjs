import { check, can, uuid, clean, fundsGuard, redact, pick, integer, token, digest } from './base.mjs';
import { current } from './studio.mjs';
import { listPage } from './pages.mjs';
import { answerFromHit } from '../knowledge.mjs';
import { revokeMedia } from '../media.mjs';
import { cart, button, digital, focusedSku } from './digital.mjs';
import { publicCase } from './service.mjs';

const options = [
  'ask',
  'handoff',
  'finish',
  'ticket',
  'select',
  'model',
  'next',
  'member',
  'line',
  'quote',
  'confirm',
  'decline',
  'book',
  'rate',
];
const labels = {
  handoff: '请求人工协助',
  ticket: '提交工单',
  select: '选择商品',
  model: '确认型号',
  next: '尝试后仍未解决',
  member: '变更测试会员',
  line: '更新购物车',
  quote: '请求核价',
  confirm: '确认试用订单',
  decline: '取消试用结算',
  book: '确认预约',
  finish: '结束会话',
  rate: '提交评价',
};
const resultView = (r) => ({
  id: r.id,
  channel: r.channel,
  generation: r.generation,
  version: r.version,
  agent: r.agent,
  status: r.status,
  resolved: r.resolved,
  rating: r.rating,
  created_at: r.created_at,
  updated_at: r.updated_at,
  expires_at: r.expires_at,
});
export const phoneGreeting = '您好，欢迎致电。请说出您的需求。预约请按一，转人工请按零。'.normalize('NFKC');
const greeting = (release) => (release.channel === 'phone' ? phoneGreeting : release.config.welcome);
export const secretOf = (req) => req.get('Authorization')?.match(/^Bearer ([\w-]{43})$/)?.[1];

function replyText(text, cards) {
  const plain = cards
    .filter((c) => c.type === 'product')
    .map((c, i) =>
      [
        `${i + 1}. ${c.name} (${c.sku})`,
        '¥' + (c.price / 100).toFixed(2),
        c.sizes
          .slice(0, 8)
          .map(([s, n]) => s + ' 余' + n)
          .join(' / '),
        c.aisle,
        c.source,
        c.updated,
      ]
        .filter(Boolean)
        .join(' · ')
    );
  return redact([text, ...plain].join('\n')).sanitized.slice(0, 1900);
}

export async function validateReply(q, b, job) {
  if (b.kind !== 'message' || job.action !== 'reply') return;
  if (job.nonce.startsWith('exercise:')) {
    check(b.lab && b.mode === 'sandbox' && job.actor && job.payload.replyTo === 'workspace-demo', 403);
    return;
  }
  const id = /^reply:(\d+)$/.exec(job.nonce)?.[1];
  check(id, 409, '没有找到原始回复。');
  const release = await current(q, 'message', true);
  const row = await q.one(
    `SELECT m.sender,m.body,m.cards,m.nonce,t.generation,t.version,t.status,t.assignee,
      (t.state->>'bindingRevision')::int AS binding_revision,
      EXISTS(SELECT 1 FROM messages z WHERE z.thread=t.id AND z.id>m.id AND z.sender='system') AS changed
     FROM messages m JOIN threads t ON t.id=m.thread AND t.tenant_id=m.tenant_id
     JOIN callbacks c ON c.kind='message' AND c.remote_id=$2 AND c.result->'reply'->>'thread'=t.id::text
     WHERE m.id=$1 AND t.channel='message' AND t.expires_at>now() FOR SHARE OF t`,
    [id, job.payload.replyTo]
  );
  check(
    row &&
      row.generation === release.generation &&
      row.version === release.version &&
      row.binding_revision === b.revision &&
      !row.changed &&
      replyText(row.body, row.cards) === job.payload.text,
    409,
    '回复的会话、内容或发布版本已失效。'
  );
  check(
    row.sender === 'operator'
      ? row.status === 'human' &&
          job.actor &&
          row.assignee === job.actor &&
          row.nonce?.startsWith('staff:' + job.actor + ':')
      : row.sender === 'assistant' && !job.actor && ['bot', 'waiting'].includes(row.status),
    409,
    '坐席状态已变化，停止发送原回复。'
  );
}

export function dialog(ctx) {
  const { db, api, authorize, knowledge, stores, queue, connections } = ctx;
  const bot = digital(ctx);
  function touched(q, id) {
    q.notify('thread.' + id);
    q.notify('admin');
  }
  async function message(q, row, sender, body, cards = [], source = null, nonce = null, fingerprint = null) {
    const text = redact(body).sanitized;
    const { id } = await q.one(
      `INSERT INTO messages(thread,sender,body,cards,reference,nonce,fingerprint)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [row.id, sender, text, JSON.stringify(cards), source, nonce, fingerprint]
    );
    if (row.channel === 'message' && ['assistant', 'operator'].includes(sender)) {
      const b = await connections.active(q, 'message', 'reply', { revision: row.state.bindingRevision });
      await queue.enqueue(
        q,
        b,
        'reply',
        { text: replyText(text, cards), replyTo: row.state.replyTo },
        'reply:' + id
      );
    }
    return id;
  }
  async function create(q, release, opts = {}) {
    const { channel, config } = release;
    const secret = opts.peer ? null : token();
    const agent = channel === 'phone' ? 'phone' : config.defaultAgent;
    const state = opts.bindingRevision ? { bindingRevision: opts.bindingRevision } : {};
    if (channel === 'phone' && opts.smsAllowed != null) state.smsAllowed = opts.smsAllowed;
    if (opts.origin) state.origin = opts.origin;
    const row = await q.one(
      `INSERT INTO threads(channel,version,generation,agent,token_hash,peer,expires_at,state)
      VALUES($1,$2,$3,$4,$5,$6,now()+interval '30 minutes',$7) RETURNING *`,
      [
        channel,
        release.version,
        release.generation,
        agent,
        secret && digest(secret),
        opts.peer || null,
        state,
      ]
    );
    if (channel !== 'message') {
      const cards = [];
      if (channel !== 'phone') {
        if (config.questions?.length) {
          for (const text of config.questions) cards.push(button(text, 'ask', { text }));
        } else {
          if (config.agents.includes('discovery') && config.tools.includes('catalog'))
            cards.push(button('帮我选商品', 'ask', { text: '比较商品' }));
          if (config.collections.length && config.venue === 'T2')
            cards.push(button('查服务手册', 'ask', { text: '行李寄存在哪里？' }));
        }
        cards.push(button('找人工', 'handoff'));
      }
      await message(q, row, 'system', greeting(release), cards);
    }
    await q.event(channel, row.id, 'started', {
      agent,
      version: row.version,
      trigger: opts.trigger || 'manual',
    });
    touched(q, row.id);
    return { row, secret };
  }
  async function mine(q, release, req, lock = false) {
    const key = secretOf(req);
    check(key, 401, '此入口需要会话凭证。');
    const row = await q.one(
      `SELECT * FROM threads WHERE token_hash=$1 AND channel=$2 AND generation=$3 AND expires_at>now()` +
        (lock ? ' FOR UPDATE' : ''),
      [digest(key), release.channel, release.generation]
    );
    check(
      row && (!row.state.origin || row.state.origin === req.get('origin')),
      410,
      '会话已失效，或渠道已更新。'
    );
    return row;
  }
  async function findPeer(q, release, peer, bindingRevision) {
    await q.run('SELECT pg_advisory_xact_lock(hashtext($1))', [q.org + ':' + peer]);
    const old = await q.one(
      `SELECT * FROM threads WHERE channel=$1 AND generation=$2 AND peer=$3
      AND expires_at>now() AND status<>'closed' ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [release.channel, release.generation, peer]
    );
    if (old && old.state.bindingRevision === bindingRevision) return old;
    return (await create(q, release, { peer, bindingRevision })).row;
  }
  async function save(q, row) {
    const time = await q.one(
      `UPDATE threads SET agent=$2,status=$3,state=$4,assignee=$5,resolved=$6,handed=$7,rating=$8,
      reviewed=$9,expires_at=CASE WHEN status='closed' THEN expires_at ELSE now()+interval '30 minutes' END,
      updated_at=now() WHERE id=$1 RETURNING updated_at,expires_at`,
      [
        row.id,
        row.agent,
        row.status,
        row.state,
        row.assignee,
        row.resolved,
        row.handed,
        row.rating,
        row.reviewed,
      ]
    );
    Object.assign(row, time);
    touched(q, row.id);
  }
  async function view(q, row, internal = false) {
    const messages = await q.all(
      `SELECT * FROM (SELECT id,sender,body,cards,reference,created_at FROM messages
      WHERE thread=$1 ORDER BY id DESC LIMIT 100) page ORDER BY id`,
      [row.id]
    );
    const refs = await q.all(
      `SELECT id,kind,subject,result,status,created_at,
        CASE WHEN kind='appointment' THEN data->'sms' END AS sms,
        CASE WHEN kind='appointment' THEN data->>'slot' END AS slot
       FROM cases WHERE thread=$1 ORDER BY created_at`,
      [row.id]
    );
    const r = { ...resultView(row), messages, cases: refs.map(publicCase), sku: focusedSku(row) };
    if (internal) {
      Object.assign(r, {
        assignee: row.assignee,
        reviewed: row.reviewed,
        steps: row.state.steps || [],
        lead: row.state.lead,
      });
    } else if (row.state.basket) r.cart = cart(row, stores.get(q.org));
    return r;
  }
  async function finish(q, row, resolved) {
    if (row.status === 'closed') return;
    row.status = 'closed';
    row.resolved = resolved;
    await q.event(row.channel, row.id, 'ended', { resolved, handed: row.handed });
    if (row.token_hash) q.after(() => revokeMedia(row.token_hash));
  }
  async function repeat(q, row, nonce, fp) {
    const old = await q.one('SELECT fingerprint FROM messages WHERE thread=$1 AND nonce=$2', [row.id, nonce]);
    check(!old || old.fingerprint === fp, 409, '同一操作不能带入不同的参数。');
    return !!old;
  }
  // Keypad provenance is passed by the SIP transport, never read from an HTTP payload.
  async function post(q, release, row, body, keypad = false) {
    check(
      body &&
        typeof body === 'object' &&
        (!body.args || (typeof body.args === 'object' && !Array.isArray(body.args)))
    );
    const action = pick(body.action, options);
    const args = body.args || {};
    const nonce = uuid(body.nonce);
    const visitor = action === 'ask' ? clean(args.text, 1000) : labels[action];
    const fp = digest(
      JSON.stringify({
        action,
        args: action === 'ask' ? { text: visitor, ...(keypad ? { keypad: true } : {}) } : args,
      })
    );
    if (await repeat(q, row, nonce, fp)) return;
    if (action === 'rate') {
      check(row.status === 'closed' && !row.rating, 409, '只能在服务结束后评价一次。');
      row.rating = integer(args.rating, 1, 5);
      await q.event(row.channel, row.id, 'rating', { rating: row.rating });
      await message(q, row, 'system', '本次评价 ' + row.rating + ' 星', [], null, nonce, fp);
      return save(q, row);
    }
    check(row.status !== 'closed', 410, '服务已结束。');
    if (action === 'finish') {
      check(args.resolved == null || typeof args.resolved === 'boolean');
      await message(q, row, 'system', args.resolved ? '访客确认已解决' : '会话已结束', [], null, nonce, fp);
      await finish(q, row, args.resolved ?? null);
      return save(q, row);
    }
    check(row.status === 'bot' || action === 'ask', 409, '人工服务期间只支持发送文字。');
    if (row.state.turns >= 160) check(false, 429, '本次会话轮次已达上限，请开启新会话。');
    row.state.turns = (row.state.turns || 0) + 1;
    await message(q, row, 'visitor', visitor, [], null, nonce, fp);
    if (row.status === 'bot') {
      const result = await bot.act(q, release, row, stores.get(q.org), { action, args, nonce, keypad });
      if (result) {
        await message(q, row, 'assistant', result.text, result.cards, result.source);
        if (row.status === 'waiting') await q.event(row.channel, row.id, 'handoff');
      }
    }
    await q.event(row.channel, row.id + ':' + nonce, 'interaction', {
      agent: row.agent,
      action,
      thread: row.id,
    });
    await save(q, row);
  }

  api.get(
    '/threads',
    authorize('inbox', async (q, u, req) => {
      const queue = pick(req.query.queue || 'all', ['all', 'waiting', 'mine', 'bot', 'closed']);
      const live =
        "t.generation=d.generation AND d.version IS NOT NULL AND t.expires_at>now() AND t.status<>'closed'";
      const criteria = {
        all: 'true',
        waiting: live + " AND t.status='waiting'",
        mine: live + " AND t.status='human' AND t.assignee=$1",
        closed: 'NOT (' + live + ')',
        bot: live + " AND t.status='bot'",
      };
      const totals =
        await q.one(`SELECT count(*)::int AS total,count(*) FILTER(WHERE ${live} AND t.status='waiting')::int AS waiting
      FROM threads t JOIN deployments d ON t.tenant_id=d.tenant_id AND t.channel=d.channel WHERE t.channel<>'employee'`);
      const page = await listPage(
        q,
        req,
        'rows',
        `SELECT t.id,t.channel,t.agent,t.version,t.status,t.assignee,t.rating,t.created_at,t.updated_at,t.expires_at,
      t.resolved,t.reviewed, a.display_name AS operator,t.generation=d.generation AND d.version IS NOT NULL AND t.expires_at>now() AS active,
      (SELECT m.body FROM messages m WHERE m.thread=t.id ORDER BY m.id DESC LIMIT 1) AS last
      FROM threads t JOIN deployments d ON t.tenant_id=d.tenant_id AND t.channel=d.channel
      LEFT JOIN accounts a ON a.id=t.assignee WHERE t.channel<>'employee' AND (${criteria[queue]})
      ORDER BY (t.status='waiting' AND t.expires_at>now() AND t.generation=d.generation) DESC,t.updated_at DESC,t.id DESC`,
        queue === 'mine' ? [u.actor] : [],
        150
      );
      return { ...page, ...totals };
    })
  );
  const get = async (q, id, lock = false) => {
    const row = await q.one(
      "SELECT * FROM threads WHERE id=$1 AND channel<>'employee'" + (lock ? ' FOR UPDATE' : ''),
      [uuid(id)]
    );
    check(row, 404, '会话不存在。');
    return row;
  };
  api.get(
    '/threads/:id',
    authorize('inbox', async (q, _u, req) => {
      const row = await get(q, req.params.id);
      const presence = await q.one(
        `SELECT d.version IS NOT NULL AND d.generation=$1 AND $2::timestamptz>now() AS active,
      a.display_name AS operator FROM deployments d LEFT JOIN accounts a ON a.id=$3 WHERE d.channel=$4`,
        [row.generation, row.expires_at, row.assignee, row.channel]
      );
      return { ...(await view(q, row, true)), ...presence };
    })
  );
  api.post(
    '/threads/:id/:op',
    authorize('support', async (q, u, req) => {
      const op = pick(req.params.op, ['claim', 'reply', 'release', 'close', 'review', 'suggest']);
      const row = await get(q, req.params.id, true);
      const input = req.body;
      if (op === 'review') {
        check(can(u.role, 'report'), 403, '仅运营或管理员可质检。');
        check(row.status === 'closed' || +row.expires_at < Date.now(), 409, '请先结束会话。');
        row.reviewed = { score: integer(input.score, 1, 5), note: clean(input.note, 400), by: u.actor };
        await q.run('UPDATE threads SET reviewed=$2 WHERE id=$1', [row.id, row.reviewed]);
        await q.audit('thread.review', row.id, { score: row.reviewed.score });
        q.notify('admin');
        return view(q, row, true);
      }
      const release = await current(q, row.channel, true);
      check(
        release.generation === row.generation && +row.expires_at > Date.now() && row.status !== 'closed',
        410,
        '当前会话已结束或已换版。'
      );
      if (op === 'claim') {
        check(['bot', 'waiting'].includes(row.status), 409, '已有坐席接管。');
        row.status = 'human';
        row.assignee = u.actor;
        row.handed = true;
        await q.event(row.channel, row.id, 'handoff');
        await message(q, row, 'system', '人工坐席已接入。');
      } else {
        check(row.status === 'human' && row.assignee === u.actor, 403, '仅接管本会话的坐席可操作。');
        if (op === 'reply') {
          const text = clean(input.text, 1000);
          check(!fundsGuard(text), 403, '涉及资金的承诺请先提交审批。');
          const nonce = 'staff:' + u.actor + ':' + uuid(input.nonce);
          if (await repeat(q, row, nonce, digest(text))) return view(q, row, true);
          await message(q, row, 'operator', text, [], null, nonce, digest(text));
        } else if (op === 'suggest') {
          const last = await q.one(
            "SELECT body FROM messages WHERE thread=$1 AND sender='visitor' ORDER BY id DESC LIMIT 1",
            [row.id]
          );
          check(last, 409, '暂无访客问题。');
          if (fundsGuard(last.body)) return { text: '请先在正式服务入口提交订单信息，由授权人员核对。' };
          const hits = await knowledge.search(q, last.body, release.config, {
            agent: 'support',
            sku: focusedSku(row),
          });
          return {
            text: hits[0] ? answerFromHit(hits[0]) : '收到您的问题，我将核实后回复您。',
            source: hits[0],
          };
        } else if (op === 'release') {
          row.status = 'bot';
          row.assignee = null;
          await message(q, row, 'system', '已交回智能助手。');
        } else {
          await finish(q, row, null);
          await message(q, row, 'system', '坐席已结束服务。');
        }
      }
      await q.audit('thread.' + op, row.id);
      await save(q, row);
      return view(q, row, true);
    })
  );
  async function changed(org, channel) {
    const hashes = await db.tx(org, null, async (q) => {
      const updated = await q.all(
        `UPDATE threads SET status='closed',updated_at=now() WHERE channel=$1 AND status<>'closed' AND
        generation<>(SELECT generation FROM deployments WHERE channel=$1) RETURNING token_hash`,
        [channel]
      );
      if (updated.length) q.notify('admin');
      return updated;
    });
    for (const r of hashes) if (r.token_hash) revokeMedia(r.token_hash);
  }
  return { create, post, view, mine, changed, findPeer, finish, save };
}
