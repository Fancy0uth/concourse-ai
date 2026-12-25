import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { lab, guest, endpointMap } from './m4-lab-kit.mjs';
import { namespace, sign, unix } from '../server/workspace/signing.mjs';

const f = await lab();
try {
  const a = f.client(),
    b = f.client();
  await a.request('trial', {});
  await b.request('trial', {});
  const desk = await f.member(a, 'agent');
  await desk.request('venue', null, 403);
  const { example } = await a.request('venue');
  await a.request('venue/preview', { revision: 0, network: example });
  const input = JSON.parse(await readFile(new URL('../docs/samples/venue.json', import.meta.url), 'utf8'));
  const review = (network, status = 200) => a.request('venue/preview', { revision: 0, network }, status);
  for (const network of [
    { ...input, nodes: input.nodes.slice(1) },
    { ...input, edges: input.edges.slice(0, 4) },
    { ...input, edges: [...input.edges, input.edges[1]] },
    { ...input, edges: input.edges.map((e) => ({ ...e, kind: 'walk' })) },
    { ...input, notices: [{ id: 'event', kind: 'event', name: '错误', target: 'missing', status: '错误' }] },
    { ...input, floors: [...input.floors, input.floors[0]] },
  ])
    await review(network, 400);
  const { network, preview } = await review(input);
  const payload = { network, revision: 0, preview };
  await a.request('venue/publish', { ...payload, network: { ...network, name: '篡改' } }, 409);
  await b.request('venue/publish', payload, 409);
  await a.request('venue/publish', payload);
  await a.request('venue/publish', payload, 409);
  const device = async (client) => guest(f.origin, endpointMap(await client.request('studio')).kiosk);
  const screen = await device(a),
    phone = await device(a);
  const display = await screen.request('visit/display');
  assert.equal(display.venueName, input.name);
  assert(!JSON.stringify(display.venues).includes('B12'));
  assert.notEqual((await (await device(b)).request('visit/network')).name, input.name);
  await screen.request('visit/start', { generation: 1 });
  const ask = async (message) => (await screen.request('visit/chat', { message })).session;
  assert.match((await ask('展厅怎么走')).messages.at(-1).text, /请选择目的地/);
  const route = await ask('主论坛怎么走');
  assert.equal(route.navigation.target, 'forum');
  assert(route.navigation.steps.some((s) => s.kind === 'stairs'));
  assert(route.navigation.steps.some((s) => s.turn === 'left'));
  const accessible = await ask('无障碍路线');
  assert.equal(accessible.navigation.steps.find((s) => s.kind === 'lift').edge, 'elevator');
  const expires = new Date(Date.now() + 3600000).toISOString();
  const info = {
    id: 'slot',
    kind: 'event',
    name: '开源开发者大会',
    time: new Date().toISOString(),
    target: 'forum',
    expires,
    status: '开放入场',
  };
  await a.request('venue/feed', { revision: 1, notices: [{ ...info, expires: '2001-01-01Z' }] }, 400);
  await a.request('venue/feed', {
    revision: 1,
    notices: [info, { ...info, id: 'wait', name: '北馆排队', kind: 'queue', target: 'north', minutes: 9 }],
  });
  assert.match((await ask('北馆排队')).messages.at(-1).text, /9 分钟/);
  const event = await ask('开源开发者大会在哪');
  assert.match(event.messages.at(-1).text, /开放入场/);
  const second = await device(a);
  await second.request('visit/start', { generation: 1 });
  await second.request('visit/chat', { message: '主论坛无障碍路线' });
  const key = await screen.request('visit/issue', {});
  await phone.request('visit/claim', key);
  const current = async (d) => (await d.request('visit/current')).session.navigation;
  assert.equal((await current(phone)).target, 'forum');
  await a.request('connectors/maps/bind', { revision: 0, binding: 'lab-maps' });
  const org = a.user.org;
  const secret = namespace(f.partner().master, org);
  const post = async (data, expected = 200, credential = secret) => {
    const time = unix(),
      bytes = JSON.stringify(data);
    const res = await fetch(f.origin + '/hooks/venue/' + org, {
      method: 'POST',
      body: bytes,
      headers: {
        'Content-Type': 'application/json',
        'X-LX-Time': time,
        'X-LX-Signature': sign(credential, 'venue/' + org, time, bytes),
      },
    });
    const body = await res.json();
    assert.equal(res.status, expected, JSON.stringify(body));
    return body;
  };
  const close = {
    event: randomUUID(),
    revision: 2,
    closed: ['elevator'],
    binding: 1,
    mode: 'sandbox',
    notices: [info],
  };
  await post(close, 401, namespace(f.partner().master, b.user.org));
  await post({ ...close, mode: 'production' }, 409);
  assert.equal((await post(close)).revision, 3);
  assert((await post(close)).replay);
  await post({ ...close, closed: [] }, 409);
  for (const d of [second, phone]) assert((await current(d)).unavailable);
  await post({
    ...close,
    event: randomUUID(),
    revision: 3,
    closed: [],
    notices: [{ ...info, kind: 'flight', name: 'LX897', status: '开始登机' }],
  });
  for (const d of [second, phone]) assert((await current(d)).steps.some((s) => s.kind === 'lift'));
  await f.stop();
  await f.start();
  assert.equal((await current(phone)).revision, 4);
  const flight = await phone.request('visit/chat', { message: 'LX897 航班' });
  assert.match(flight.session.messages.at(-1).text, /开始登机/);
  console.log(
    'Two tenant maps, validation, aliases, event and queue lookup, accessible turn directions, kiosk + phone live reroute, signed closures and flight feed, replay + restart passed.'
  );
} finally {
  await f.close();
}
