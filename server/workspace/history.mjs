import { agents, can, check, clean, integer, pick, redact } from './base.mjs';
import { encodeCSV } from './sheets.mjs';

const day = 86400000;
const statuses = ['live', 'self', 'assisted', 'unresolved', 'unconfirmed'];
const captions = {
  live: '接待中',
  self: '自主解决',
  assisted: '人工解决',
  unresolved: '未解决',
  unconfirmed: '未确认',
};
const visible = ['web', 'app', 'widget', 'phone', 'message'];
const pageSize = 20;
const text = (value) => redact(String(value ?? '')).sanitized;
const dayAt = (value) => new Date(value + 8 * 3600000).toISOString().slice(0, 10);

function parse(d) {
  check(typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d), 400, '请提供有效的起止日期。');
  const value = Date.parse(d + 'T00:00:00+08:00');
  check(Number.isFinite(value) && dayAt(value) === d, 400, '无效的日期。');
  return value;
}
function query(input, details) {
  const start = parse(input.from),
    end = parse(input.to) + day;
  check(end > start && end - start <= 366 * day, 400, '每次可查看 1 至 366 天。');
  const channel = pick(input.channel || 'all', ['all', ...visible]);
  const agent = pick(input.agent || 'all', ['all', ...agents.filter((k) => k !== 'hr')]);
  const result = pick(input.result || 'all', ['all', ...statuses]);
  const flag = pick(input.flag || 'all', ['all', 'handed', 'low', 'unreviewed', 'cited', 'gap']);
  const words = input.words ? clean(input.words, 120, 0) : '';
  check(!words || details, 403, '查看对话内容需要坐席权限。');
  const args = [new Date(start), new Date(end), visible];
  const where = ['t.created_at >= $1 AND t.created_at < $2', 't.channel=ANY($3::text[])'];
  if (channel !== 'all') where.push('t.channel=$' + args.push(channel));
  if (agent !== 'all') where.push('t.agent=$' + args.push(agent));
  if (words)
    where.push(`EXISTS (SELECT 1 FROM messages m WHERE m.thread=t.id AND m.sender<>'system'
    AND position(lower($${args.push(words)}) in lower(m.body))>0)`);
  if (flag === 'handed') where.push('t.handed');
  if (flag === 'low') where.push('t.rating<=2');
  if (flag === 'unreviewed') where.push('t.reviewed IS NULL');
  if (flag === 'cited')
    where.push('EXISTS(SELECT 1 FROM messages m WHERE m.thread=t.id AND m.reference IS NOT NULL)');
  if (flag === 'gap')
    where.push(
      `EXISTS(SELECT 1 FROM messages m JOIN gaps g ON g.question=m.body AND g.resolved IS NULL WHERE m.thread=t.id AND m.sender='visitor')`
    );
  const base = `WITH src AS (
    SELECT t.id,t.agent,t.channel,t.created_at,t.version,t.handed,t.rating,t.reviewed IS NOT NULL AS reviewed,
      to_char(t.created_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') AS day,
      CASE WHEN t.status<>'closed' AND t.expires_at>now() AND t.generation=d.generation AND d.version IS NOT NULL THEN 'live'
      WHEN t.resolved AND NOT t.handed THEN 'self' WHEN t.resolved THEN 'assisted'
      WHEN NOT t.resolved THEN 'unresolved' ELSE 'unconfirmed' END AS result
    FROM threads t JOIN deployments d USING(tenant_id,channel)
    WHERE ${where.join(' AND ')}
  ), selected AS (SELECT * FROM src ${result === 'all' ? '' : ' WHERE result=$' + args.push(result)}) `;
  return {
    base,
    args,
    filters: { from: input.from, to: input.to, channel, agent, result, flag, hasSearch: !!words },
  };
}

export function historyRoutes({ api, authorize }) {
  api.post(
    '/history',
    authorize('report', async (q, u, req) => {
      const details = can(u.role, 'inbox');
      const { base, args } = query(req.body, details);
      const page = integer(req.body.page ?? 1, 1, 100000);
      const top = details
        ? `(SELECT coalesce(json_agg(x),'[]'::json) FROM (
      SELECT left(m.body,160) AS question,count(*)::int AS times,count(DISTINCT m.thread)::int AS sessions,
      bool_or(g.id IS NOT NULL) AS gap FROM messages m JOIN selected t ON t.id=m.thread
      LEFT JOIN gaps g ON g.question=m.body AND g.resolved IS NULL
      WHERE m.sender='visitor' AND length(m.body)>=3
      GROUP BY m.body ORDER BY sessions DESC,times DESC,m.body LIMIT 8
    )x)`
        : "'[]'::json";
      const list = details
        ? `(SELECT coalesce(json_agg(x),'[]'::json) FROM (
      SELECT t.*,(SELECT left(m.body,140) FROM messages m WHERE m.thread=t.id AND m.sender='visitor' ORDER BY id LIMIT 1) AS first
      FROM selected t ORDER BY t.created_at DESC,t.id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
    )x)`
        : "'[]'::json";
      // Compute totals and page from a single MVCC snapshot, including under new arrivals.
      const info = await q.one(
        base +
          `SELECT
      (SELECT count(*)::int FROM selected) AS total,
      (SELECT coalesce(json_agg(x),'[]'::json) FROM (
        SELECT day,count(*)::int AS sessions,count(*) FILTER(WHERE handed)::int AS handed,
          count(*) FILTER(WHERE result='self')::int AS self,count(*) FILTER(WHERE result='assisted')::int AS assisted,
          count(*) FILTER(WHERE result='unresolved')::int AS unresolved,count(*) FILTER(WHERE result='unconfirmed')::int AS unconfirmed,
          count(rating)::int AS rated,round(avg(rating),2)::float AS rating
        FROM selected GROUP BY day ORDER BY day
      )x) AS days,
      ${top} AS topics, ${list} AS rows`,
        args
      );
      return {
        ...info,
        page,
        pageSize,
        details,
        topics: info.topics.map((x) => ({ ...x, question: text(x.question) })),
        rows: info.rows.map((x) => ({ ...x, first: text(x.first) })),
      };
    })
  );
  api.post(
    '/history/export',
    authorize('report', async (q, u, req) => {
      check(can(u.role, 'inbox'), 403, '导出对话还需要坐席权限。');
      const { base, args, filters } = query(req.body, true);
      const rows = await q.all(
        base +
          `SELECT s.id,s.channel,s.agent,s.version,s.result,s.handed,s.rating,s.reviewed,
      s.created_at,m.created_at AS sent,m.sender,m.body,m.reference->>'title' AS title
      FROM selected s JOIN messages m ON m.thread=s.id
      ORDER BY s.created_at,s.id,m.id LIMIT 5001`,
        args
      );
      check(rows.length <= 5000, 422, '超过 5000 条消息，请缩小日期或筛选范围。');
      const date = (v) => new Date(v).toISOString();
      const file = Buffer.from(
        encodeCSV([
          [
            '会话',
            '发起时间 UTC',
            '渠道',
            '发布版本',
            '末次角色',
            '结果',
            '转人工',
            '评分',
            '已质检',
            '消息时间 UTC',
            '发言方',
            '文本',
            '引用标题',
          ],
          ...rows.map((r) => [
            r.id,
            date(r.created_at),
            r.channel,
            r.version,
            r.agent,
            captions[r.result],
            r.handed ? '是' : '否',
            r.rating,
            r.reviewed ? '是' : '否',
            date(r.sent),
            r.sender,
            text(r.body),
            text(r.title),
          ]),
        ])
      );
      await q.audit('history.export', 'conversations', { ...filters, messages: rows.length });
      return { file, name: 'conversations-' + filters.from + '-' + filters.to + '.csv', type: 'text/csv' };
    })
  );
}
