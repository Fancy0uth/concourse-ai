import { calendarLab } from './calendar-lab.mjs';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { fixture } from './m4-test-kit.mjs';
import { registry } from '../server/workspace/adapters.mjs';
import { installWorkspace } from '../server/workspace/install.mjs';
import { issueLab } from './issue-lab.mjs';
import { trytonLab } from './tryton-lab.mjs';
import { partnerProcess } from './partner-process.mjs';

export async function lab({
  issues = false,
  tryton = false,
  caldav = false,
  expose,
  prepare,
  afterStop,
  port,
} = {}) {
  let partner, desk, ctx, erp, calendar;
  const f = await fixture({
    async prepare(deps) {
      const { home, origin, cluster } = deps;
      partner = await partnerProcess({
        home,
        origin,
        port: partner ? Number(new URL(partner.site).port) : port,
      });
      if (issues) desk = await issueLab(home, cluster);
      if (tryton) erp = await trytonLab(home);
      if (caldav) calendar = await calendarLab(home);
      const extra = await prepare?.({ ...deps, partner, desk, erp, calendar });
      return {
        ...registry({ partner, desk, erp, calendar }),
        site: partner.site,
        install: (value) =>
          installWorkspace(value, {
            home,
            delay: 200,
            expose: (s) => {
              ctx = s;
              expose?.(s);
            },
          }),
        ...extra,
      };
    },
    async afterStop() {
      await afterStop?.();
      await calendar?.stop();
      await erp?.stop();
      await partner?.stop();
      await desk?.stop();
    },
  });
  async function member(admin, role, login = 'm4-' + role + '-' + randomUUID().slice(0, 6)) {
    const account = f.client();
    const invite = await admin.request('invites', { role });
    await account.request('join', {
      invitation: invite.invitation,
      name: '测试成员 ' + role,
      login,
      password: 'Clean-' + randomUUID(),
    });
    return account;
  }
  return Object.assign(f, {
    member,
    ctx: () => ctx,
    partner: () => partner,
    desk: () => desk,
    erp: () => erp,
    calendar: () => calendar,
  });
}
export function guest(origin, endpoint, { from, secret } = {}) {
  const base = origin + '/p/' + endpoint.token;
  let key = secret;
  const headers = (body) => ({
    ...(from ? { Origin: from } : {}),
    ...(key ? { Authorization: 'Bearer ' + key } : {}),
    ...(body ? { 'Content-Type': 'application/json' } : {}),
  });
  async function request(path, body, status = 200, extras = {}) {
    const res = await fetch(base + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { ...headers(body), ...extras },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    });
    const out = (res.headers.get('content-type') || '').includes('json')
      ? await res.json()
      : await res.text();
    assert.equal(
      res.status,
      status,
      endpoint.channel + ' ' + path + ' ' + res.status + ' ' + (out.error || '')
    );
    if (out.secret) key = out.secret;
    return out;
  }
  return {
    base,
    request,
    get key() {
      return key;
    },
    headers,
    async start() {
      return (await request('start', { generation: endpoint.generation })).thread;
    },
    act: (action, args = {}, status = 200, nonce = randomUUID()) =>
      request('action', { action, args, nonce }, status),
    ask: (text, status = 200) =>
      request('action', { action: 'ask', args: { text }, nonce: randomUUID() }, status),
  };
}
export const endpointMap = (studio) => Object.fromEntries(studio.deployments.map((d) => [d.channel, d]));
export async function eventually(fn, seconds = 15) {
  const until = Date.now() + seconds * 1000;
  let value;
  do {
    value = await fn();
    if (value) return value;
    await wait(125);
  } while (Date.now() < until);
  throw Error('No expected state: ' + fn.toString().slice(0, 135));
}

export async function importFixture(actor) {
  const { profile, inventory } = await actor.request('catalog');
  assert.equal(inventory.length, 0, 'new workspace contains unexpected seeds');
  const data = {
    revision: profile.revision,
    store: '展厅测试店',
    sample: true,
    source:
      'sku,name,category,price,size,qty,aisle,highlight\nPUMA-VN3-42,PUMA 跑鞋,Running,889,42,8,A6,联调测试',
  };
  const review = await actor.request('catalog/import', data);
  assert.equal(review.added, 1);
  await actor.request('catalog/import', { ...data, preview: review.preview, confirm: true });
}
