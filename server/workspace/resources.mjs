import { check, clean, integer, uuid } from './base.mjs';

async function load(q, lock = 'FOR SHARE') {
  const { resources, trial } = await q.one(
    `SELECT s.settings->'resources' AS resources,o.trial
    FROM studio s JOIN orgs o ON s.tenant_id=o.id WHERE o.id=$1 ${lock} OF s`,
    [q.org]
  );
  return (
    resources || {
      revision: 0,
      rooms: trial ? ['海棠 6 人间', '松涛 10 人间'] : [],
      appointments: trial ? ['到店咨询'] : [],
      times: trial ? ['10:00', '14:00', '16:00'] : [],
      days: [0, 1, 2, 3, 4, 5, 6],
      sample: trial,
    }
  );
}
function list(input, max, parse) {
  check(Array.isArray(input) && input.length <= max, 400, '请检查资源数量。');
  const values = input.map(parse);
  check(values.length === new Set(values).size, 400, '配置中有重复项。');
  return values;
}
export async function vacant(q, kind) {
  const settings = await load(q);
  const prefixes = kind === 'room' ? settings.rooms : settings.appointments;
  const keys = [];
  const now = Date.now() + 8 * 3600000;
  for (let i = 1; i <= 7 && keys.length < 150; i++) {
    const date = new Date(now + i * 86400000);
    if (!settings.days.includes(date.getUTCDay())) continue;
    for (const time of settings.times)
      for (const prefix of prefixes) keys.push(prefix + ' · ' + date.toISOString().slice(0, 10) + ' ' + time);
    if (settings.sample && i === 3) break;
  }
  if (!keys.length) return [];
  const taken = await q.all(
    `SELECT data->>'slot' AS slot FROM cases WHERE kind=$1
    AND status NOT IN ('rejected','canceled') AND data->>'slot'=ANY($2::text[])`,
    [kind, keys]
  );
  const used = new Set(taken.map((x) => x.slot));
  return keys.filter((k) => !used.has(k)).slice(0, 150);
}
export async function days(q, id) {
  // New organizations start at zero. Do not overwrite a migrated balance.
  await q.run(
    `INSERT INTO employee_records(actor,annual_days) SELECT $1,CASE WHEN trial THEN 10 ELSE 0 END
    FROM orgs WHERE id=$2 ON CONFLICT DO NOTHING`,
    [id, q.org]
  );
  return (await q.one('SELECT annual_days FROM employee_records WHERE actor=$1', [id])).annual_days;
}
export function resources(api, authorize) {
  api.get(
    '/resources',
    authorize('manage', async (q) => {
      const limits = await q.all(
        `SELECT m.actor,a.display_name AS name,coalesce(e.annual_days,CASE WHEN o.trial THEN 10 ELSE 0 END) AS days
      FROM members m JOIN accounts a ON a.id=m.actor JOIN orgs o ON o.id=m.org
      LEFT JOIN employee_records e ON e.actor=m.actor AND e.tenant_id=m.org
      WHERE m.org=$1 AND m.enabled AND m.role<>'auditor' ORDER BY a.display_name,m.actor`,
        [q.org]
      );
      return { ...(await load(q)), limits };
    })
  );
  api.post(
    '/resources',
    authorize('manage', async (q, _u, { body }) => {
      const old = await load(q, 'FOR UPDATE');
      check(body.revision === old.revision, 409, '排班已更新，请重新打开。');
      const name = (s) => clean(s, 36);
      const settings = {
        revision: old.revision + 1,
        rooms: list(body.rooms, 30, name),
        appointments: list(body.appointments, 12, name),
        times: list(body.times, 24, (t) => {
          check(
            typeof t === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t),
            400,
            '请使用 24 小时制时刻。'
          );
          return t;
        }).sort(),
        days: list(body.days, 7, (d) => integer(d, 0, 6)),
        sample: body.sample === true,
      };
      if (settings.rooms.length || settings.appointments.length)
        check(settings.times.length && settings.days.length, 400, '已配置资源，请选择开放日和开始时间。');
      await q.run("UPDATE studio SET settings=jsonb_set(settings,'{resources}',$1::jsonb)", [settings]);
      await q.audit('resources.schedule', String(settings.revision), {
        rooms: settings.rooms.length,
        appointments: settings.appointments.length,
      });
      q.notify('admin');
      return settings;
    })
  );
  api.post(
    '/resources/leave',
    authorize('manage', async (q, _u, { body }) => {
      const actor = uuid(body.actor),
        balance = integer(body.days, 0, 366);
      const reason = clean(body.reason, 140);
      check(
        await q.one(
          "SELECT 1 FROM members WHERE org=$1 AND actor=$2 AND enabled AND role<>'auditor' FOR SHARE",
          [q.org, actor]
        ),
        404,
        '该成员当前不可用。'
      );
      await days(q, actor);
      check(
        await q.run('UPDATE employee_records SET annual_days=$2 WHERE actor=$1 AND annual_days=$3', [
          actor,
          balance,
          integer(body.previous, 0, 366),
        ]),
        409,
        '余额已变化，请重新核对。'
      );
      await q.audit('resources.leave', actor, { days: balance, previous: body.previous, reason });
      q.notify('admin');
      q.notify('staff.' + actor);
      return { days: balance };
    })
  );
}
