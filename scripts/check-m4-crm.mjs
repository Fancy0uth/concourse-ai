import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { lab, guest, endpointMap, eventually } from './m4-lab-kit.mjs';
import { ledgerPath } from './tryton-lab.mjs';

const f = await lab({ tryton: true });
const a = f.client(),
  b = f.client();
const entry = {
  contact: 'example@example.invalid',
  consent: true,
  policy: 'request-contact-v1',
  purpose: 'visit',
  kind: 'email',
  crm: true,
  proof: randomUUID(),
};
async function privacy(path, body, status = 200) {
  const res = await fetch(f.origin + '/privacy/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: f.origin },
    body: JSON.stringify(body),
  });
  const result = await res.json();
  assert.equal(res.status, status, result.error);
  return result;
}
function ledger(ref, active) {
  const db = new DatabaseSync(ledgerPath(f.home, a.user.org), { readOnly: true });
  try {
    const rows = db.prepare('SELECT id,name,active FROM party_party WHERE name=?').all('LX-LEAD-' + ref);
    assert.equal(rows.length, 1);
    assert.equal(Boolean(rows[0].active), active);
    const notes = db.prepare('SELECT message FROM ir_note WHERE resource=?').all('party.party,' + rows[0].id);
    assert.equal(notes.length, active ? 1 : 2);
    assert(
      notes.every((n) => n.message.endsWith(' visit')) &&
        !JSON.stringify({ rows, notes }).includes(entry.contact)
    );
  } finally {
    db.close();
  }
}
async function terminal(id) {
  return eventually(async () => {
    const item = (await a.request('integrations')).jobs.find((r) => r.id === id);
    if (!item || ['queued', 'processing'].includes(item.status)) return;
    assert.equal(item.status, 'succeeded', item.issue);
    return item;
  }, 60);
}
try {
  await a.request('trial', {});
  await b.request('trial', {});
  const op = await f.member(a, 'ops'),
    desk = await f.member(a, 'agent'),
    auditor = await f.member(a, 'auditor');
  const studio = await a.request('studio');
  const old = guest(f.origin, endpointMap(studio).web);
  await old.start();
  await old.request('lead', entry, 403);
  await a.request('draft', { revision: 1, draft: { ...studio.draft, leadCapture: true } });
  await a.request('preview', { revision: 2, query: '试用' });
  await a.request('publish', {
    revision: 2,
    note: '授权留资',
    channels: ['web', 'widget'],
    generations: { web: 1, widget: 1 },
  });
  const ep = endpointMap(await a.request('studio'));
  const web = guest(f.origin, ep.web);
  await web.start();
  await web.request('lead', { ...entry, consent: false }, 422);
  await web.request('lead', { ...entry, contact: 'invalid' }, 422);
  const result = await web.request('lead', entry);
  const id = result.id;
  assert.equal((await web.request('lead', entry)).id, id);
  await web.request('lead', { ...entry, purpose: 'product' }, 409);
  await web.request('lead', { ...entry, proof: randomUUID() }, 409);
  const inspect = () =>
    f.db.tx(a.user.org, null, (q) => q.one('SELECT sealed,status FROM leads WHERE id=$1', [id]));
  const raw = await inspect();
  assert(Buffer.isBuffer(raw.sealed) && !raw.sealed.includes(Buffer.from(entry.contact)));
  await desk.request('leads', null, 403);
  await auditor.request('leads', null, 403);
  assert.deepEqual((await b.request('leads')).rows, []);
  const path = 'leads/' + id + '/';
  const access = { accept: true, revision: 1, purpose: 'visit' };
  await b.request(path + 'reveal', access, 404);
  await op.request(path + 'reveal', access, 403);
  assert.equal((await a.request(path + 'reveal', access)).contact, entry.contact);
  await op.request(path + 'update', { revision: 1, status: 'scheduled' }, 422);
  await op.request(path + 'update', { revision: 1, status: 'qualified' });
  await a.request(path + 'update', { revision: 1, status: 'new' }, 409);
  assert.equal((await op.request(path + 'reveal', { ...access, revision: 2 })).contact, entry.contact);
  await a.request(path + 'sync', { revision: 2, binding: 1 }, 409);
  const ack = await a.request('connectors/crm/bind', { revision: 0, binding: 'lab-contacts' });
  assert.equal(ack.status, 'authorized');
  const command = { revision: 2, binding: 1 };
  const job = await op.request(path + 'sync', command);
  const again = await op.request(path + 'sync', command);
  assert.equal(job.id, again.id);
  const receipt = (await terminal(job.id)).receipt;
  assert.match(receipt.id, /^TRYTON-PARTY-/);
  ledger(id, true);
  for (const endpoint of ['leads', 'audit', 'integrations', 'threads']) {
    const result = await a.request(endpoint);
    assert(!JSON.stringify(result).includes(entry.contact) && !JSON.stringify(result).includes(entry.proof));
  }
  console.log(
    'Consent: explicit purpose, role, version, isolated encrypted field, separate CRM opt-in, actual Tryton party and single write passed.'
  );
  await privacy('withdraw', { org: result.org, id, proof: randomUUID() }, 404);
  const revoke = { org: result.org, id, proof: entry.proof };
  await privacy('withdraw', revoke);
  await privacy('withdraw', revoke);
  assert.equal((await inspect()).sealed, null);
  await a.request(path + 'reveal', { ...access, revision: 3 }, 410);
  const archive = await eventually(async () =>
    (await a.request('integrations')).jobs.find((r) => r.action === 'archive')
  );
  const ended = await terminal(archive.id);
  assert.equal(ended.receipt.id, receipt.id);
  assert.equal(ended.receipt.active, false);
  ledger(id, false);
  const widget = guest(f.origin, ep.widget, { from: f.partner().site });
  await widget.start();
  await widget.request('lead', entry, 403);
  const { ticket } = await widget.request('contact', {});
  const independent = { ...entry, crm: false, proof: randomUUID(), ticket };
  const next = await privacy('contact', independent);
  await privacy('contact', independent, 410);
  await a.request('leads/' + next.id + '/update', {
    revision: 1,
    status: 'scheduled',
    next: new Date(Date.now() + 360000).toISOString(),
  });
  await a.request('leads/' + next.id + '/sync', command, 409);
  await f.db.tx(a.user.org, null, (q) =>
    q.run("UPDATE leads SET expires_at=now()-interval '1 second' WHERE id=$1", [next.id])
  );
  await a.request('leads/' + next.id + '/reveal', { ...access, revision: 2 }, 410);
  await f.ctx().leads.expire();
  assert.equal((await a.request('leads?state=expired')).rows[0].id, next.id);
  const second = guest(f.origin, ep.web);
  await second.start();
  const fresh = await second.request('lead', { ...entry, proof: randomUUID() });
  await f.stop();
  await f.start();
  assert.equal((await a.request('leads/' + fresh.id + '/reveal', access)).contact, entry.contact);
  const org = a.user.org;
  await f.db.tx(org, null, (q) => q.run("UPDATE leads SET purpose='demo' WHERE id=$1", [fresh.id]));
  await a.request('leads/' + fresh.id + '/reveal', { ...access, purpose: 'demo' }, 409);
  console.log(
    'Withdrawal and expiry: Tryton record inactive after readback, independent form proof, opt-out, expiration, restart and changed purpose verified.'
  );
} finally {
  await f.close();
}
