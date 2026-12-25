import express from 'express';
import { graph, validate } from '../wayfinding.mjs';
import { createDefaultState } from '../seed.mjs';
import { check, clean, digest, integer, pick, route, str, uuid, limiter } from './base.mjs';
import { valid } from './signing.mjs';
import { isLab } from './connections.mjs';

const types = ['dining', 'retail', 'gate', 'lounge', 'medical'];
const idOf = (value) => {
  const id = str(value, 40);
  check(/^[a-zA-Z0-9_-]+$/.test(id), 400, '地点与路段编号只可使用字母、数字、下划线或短横。');
  return id;
};
function number(n, min = 0, max = 100) {
  check(
    typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max,
    400,
    '坐标、尺寸或距离超出范围。'
  );
  return n;
}
function list(items, max, min = 0) {
  check(
    Array.isArray(items) &&
      items.length <= max &&
      items.length >= min &&
      items.every((i) => i && typeof i === 'object' && !Array.isArray(i)),
    400,
    '请检查楼层、节点、通道与动态列表。'
  );
  return items;
}
const unique = (ls) => check(new Set(ls.map((i) => i.id)).size === ls.length, 400, '列表中的编号不能重复。');
const flag = (v) => {
  check(v === undefined || typeof v === 'boolean', 400, '通行开关只能填写 true 或 false。');
  return v === true;
};
const previewKey = (q, revision, value) => digest(JSON.stringify([q.org, q.actor, revision, value]));
function notices(input, nodes) {
  const permitted = new Set(nodes.filter((p) => p.destination).map((p) => p.id));
  const items = list(input ?? [], 160).map((i) => {
    const kind = pick(i.kind, ['flight', 'event', 'queue', 'notice']);
    const target = idOf(i.target);
    check(permitted.has(target), 400, '动态项目的目的地不存在。');
    const expires = Date.parse(str(i.expires, 45));
    check(
      Number.isFinite(expires) && expires > Date.now() && expires < Date.now() + 366 * 86400000,
      400,
      '请填写一年内的有效截止时间，包含时区。'
    );
    const time = i.time ? Date.parse(str(i.time, 45)) : null;
    check(
      (time === null || (Number.isFinite(time) && time <= expires)) &&
        (time !== null || !['flight', 'event'].includes(kind)),
      400,
      '航班与活动需要开始时间，且不能晚于截止时间。'
    );
    return {
      id: idOf(i.id),
      kind,
      target,
      name: clean(i.name, 65),
      status: clean(i.status, 100),
      time: time === null ? null : new Date(time).toISOString(),
      expires: new Date(expires).toISOString(),
      ...(kind === 'queue' ? { minutes: integer(i.minutes, 0, 1440) } : {}),
    };
  });
  unique(items);
  return items;
}

function topology(data) {
  check(data?.version === 1, 400, '请使用版本 1 的 JSON 路网。');
  const floors = list(data.floors, 12, 1).map((i) => ({ id: integer(i.id, 1, 12), name: clean(i.name, 48) }));
  unique(floors);
  const nodes = list(data.nodes, 500, 2).map((i) => {
    const aliases = i.aliases || [];
    check(Array.isArray(aliases) && aliases.length <= 16, 400, '每个地点最多 16 个别名。');
    const name = clean(i.name, 64);
    const id = idOf(i.id);
    return {
      id,
      name,
      enName: i.enName ? clean(i.enName, 80) : name,
      x: number(i.x),
      y: number(i.y),
      floor: integer(i.floor, 1, 12),
      zone: i.zone ? clean(i.zone, 60) : i.floor + 'F',
      destination: id !== 'kiosk' && flag(i.destination),
      type: id === 'kiosk' ? 'origin' : pick(i.type || 'gate', types),
      aliases: aliases.map((x) => clean(x, 42)),
    };
  });
  unique(nodes);
  const targets = nodes.filter((n) => n.destination);
  check(
    targets.length && targets.length <= 160 && floors.every((f) => nodes.some((n) => n.floor === f.id)),
    400,
    '请标出 1 至 160 个目的地，每一层至少设置一个点。'
  );
  const edges = list(data.edges, 2000, 1).map((e) => ({
    id: idOf(e.id),
    from: idOf(e.from),
    to: idOf(e.to),
    meters: number(e.meters, 1, 10000),
    kind: pick(e.kind || 'walk', ['walk', 'stairs', 'lift']),
    oneWay: flag(e.oneWay),
    closed: flag(e.closed),
    accessible: e.accessible === undefined || flag(e.accessible),
  }));
  const zones = list(data.zones ?? [], 180).map((r) => {
    const zone = {
      floor: integer(r.floor, 1, 12),
      x: number(r.x),
      y: number(r.y),
      width: number(r.width, 1),
      depth: number(r.depth, 1),
      height: number(r.height ?? 3, 0.5, 8),
      name: clean(r.name, 42),
    };
    check(
      zone.x + zone.width <= 100 && zone.y + zone.depth <= 100 && floors.some((f) => f.id === zone.floor),
      400,
      '区域超出平面或楼层不存在。'
    );
    return zone;
  });
  const network = {
    version: 1,
    name: clean(data.name, 70),
    nodes,
    edges,
    floors,
    zones,
    custom: true,
    sample: data.sample === true,
    notices: notices(data.notices, nodes),
  };
  try {
    validate(network);
  } catch {
    check(false, 400, '请核对 kiosk 起点、编号、楼层、边端点和跨层连接类型。');
  }
  const reached = new Set(['kiosk']);
  for (let i = 0; i < nodes.length; i++) {
    const n = reached.size;
    for (const e of edges) {
      if (reached.has(e.from)) reached.add(e.to);
      if (!e.oneWay && reached.has(e.to)) reached.add(e.from);
    }
    if (n === reached.size) break;
  }
  check(
    targets.every((t) => reached.has(t.id)),
    400,
    '存在从起点无法抵达的目的地，请补全通道。'
  );
  return network;
}

function example() {
  const venues = createDefaultState().venues;
  const nodes = graph.nodes.map((n) => {
    const v = venues.find((v) => v.id === n.id);
    return {
      ...n,
      destination: !!v && n.id !== 'kiosk',
      type: v?.type || 'gate',
      enName: v?.enName || n.name,
      zone: v?.zone || n.floor + 'F',
    };
  });
  return { ...graph, nodes, sample: true, zones: [], notices: [] };
}
const read = async (q, lock = '') => {
  const { value } = await q.one("SELECT settings->'venue' AS value FROM studio " + lock);
  return value;
};
export function activeNotices(network) {
  return (network?.notices || []).filter((n) => Date.parse(n.expires) > Date.now());
}
export function setVenue(store, value) {
  if (!value || value.revision <= (store.state.network?.revision || 0)) return;
  const venues = value.nodes
    .filter((n) => n.id === 'kiosk' || n.destination)
    .map((n) => ({ ...n, walkMinutes: 0, distanceMeters: 0 }));
  store.state.venues = venues;
  store.state.network = { ...value, venues };
  store.visits.refreshNetwork();
}
export async function ensureVenue(store, db, org) {
  if (!store.venueReady) {
    const row = await db.tx(org, null, (q) => read(q));
    setVenue(store, row);
    store.venueReady = true;
  }
}
function feed(current, body) {
  check(current, 409, '请先发布场馆路网。');
  const result = { ...current, notices: notices(body.notices ?? activeNotices(current), current.nodes) };
  if (body.closed !== undefined) {
    check(
      Array.isArray(body.closed) &&
        body.closed.length <= current.edges.length &&
        body.closed.every((id) => current.edges.some((e) => e.id === id)),
      400,
      '封路清单包含未知路段。'
    );
    result.edges = current.edges.map((e) => ({ ...e, closed: body.closed.includes(e.id) }));
  }
  return result;
}

export function venueRoutes({ db, api, app, authorize, connections, stores }) {
  async function commit(q, body, type) {
    const current = await read(q, 'FOR UPDATE');
    const revision = current?.revision || 0;
    check(revision === body.revision, 409, '场馆数据已更新，请重新读取。');
    const value = type === 'publish' ? topology(body.network) : feed(current, body);
    if (type === 'publish')
      check(body.preview === previewKey(q, revision, value), 409, '预览已失效，请重新检查。');
    value.revision = revision + 1;
    value.updated = new Date().toISOString();
    value.source = type === 'hook' ? '地图网关推送' : value.sample ? '样例路网' : '场馆维护';
    await q.run("UPDATE studio SET settings=jsonb_set(settings,'{venue}',$1::jsonb)", [value]);
    await q.audit('venue.' + type, String(value.revision), {
      destinations: value.nodes.filter((n) => n.destination).length,
      notices: value.notices.length,
      closed: value.edges.filter((e) => e.closed).length,
    });
    q.after(() => setVenue(stores.get(q.org), value));
    q.notify('admin');
    return { revision: value.revision, updated: value.updated };
  }
  api.get(
    '/venue',
    authorize('publish', async (q) => {
      const current = await read(q);
      return {
        network: current && { ...current, notices: activeNotices(current) },
        revision: current?.revision || 0,
        example: example(),
      };
    })
  );
  api.post(
    '/venue/preview',
    authorize('publish', async (q, _u, { body }) => {
      const row = await read(q);
      check(body.revision === (row?.revision || 0), 409, '场馆已有更新。');
      const network = topology(body.network);
      return { network, preview: previewKey(q, body.revision, network) };
    })
  );
  for (const op of ['publish', 'feed'])
    api.post(
      '/venue/' + op,
      authorize('publish', (q, _u, { body }) => commit(q, body, op))
    );

  const limit = limiter(60, 60000);
  app.post(
    '/hooks/venue/:org',
    express.raw({ type: 'application/json', limit: '256kb' }),
    route(async (req, res) => {
      const org = uuid(req.params.org);
      limit(org + ':' + req.socket.remoteAddress);
      const result = await db.tx(org, null, async (q) => {
        const binding = await connections.active(q, 'maps', 'lookup');
        const key = isLab(binding) ? binding.secret : binding.hook;
        check(
          binding.driver === 'gateway' &&
            key &&
            Buffer.isBuffer(req.body) &&
            valid(key, 'venue/' + org, req.get('x-lx-time'), req.body, req.get('x-lx-signature')),
          401,
          '场馆数据源未通过授权。'
        );
        let input;
        try {
          input = JSON.parse(req.body.toString('utf8'));
        } catch {
          check(false, 400, '场馆事件格式有误。');
        }
        check(
          input?.mode === binding.mode && input.binding === binding.revision,
          409,
          '数据源或环境已改变。'
        );
        const event = uuid(input.event),
          mark = digest(req.body);
        const fresh = await q.run(
          "INSERT INTO callbacks(kind,remote_id) VALUES('venue',$1) ON CONFLICT DO NOTHING",
          [event]
        );
        if (!fresh) {
          const old = await q.one("SELECT result FROM callbacks WHERE kind='venue' AND remote_id=$1", [
            event,
          ]);
          check(old.result.mark === mark, 409, '事件编号重复且内容不一致。');
          return { ...old.result.receipt, replay: true };
        }
        const receipt = await commit(q, input, 'hook');
        await q.run("UPDATE callbacks SET result=$2 WHERE kind='venue' AND remote_id=$1", [
          event,
          { mark, receipt },
        ]);
        return receipt;
      });
      res.json(result);
    })
  );
}
