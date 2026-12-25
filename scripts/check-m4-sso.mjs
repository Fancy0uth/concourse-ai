import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { identityProvider, readOidc } from '../server/workspace/oidc.mjs';
import { browserLab, btn, click, has, noOverflow, capture } from './m4-browser-kit.mjs';
import { endpointMap } from './m4-lab-kit.mjs';
import { keycloakLab } from './idp-lab.mjs';

let oidc, idp;
await browserLab(
  async ({ f, page }) => {
    const admin = f.client(),
      other = f.client(),
      sample = f.client(),
      worker = f.client();
    const password = randomUUID();
    await admin.request('register', {
      login: 'org-ops',
      name: '云港管理员',
      workspace: '云港行政',
      password,
    });
    await other.request('register', {
      login: 'org-site',
      name: '海湾管理员',
      workspace: '海湾接待',
      password,
    });
    await sample.request('trial', {});
    const release = endpointMap(await sample.request('studio')).employee;
    const invited = await admin.request('invites', { role: 'employee' });
    await worker.request('join', {
      login: 'bound-worker',
      name: '行政成员',
      invitation: invited.invitation,
      password,
    });
    const peer = await f.member(sample, 'employee', 'lab-member');
    const actor = worker.user.actor;
    const first = admin.user.org;
    const second = sample.user.org;
    await f.stop();
    idp = await keycloakLab(f.root, f.origin);
    const [one, two, unlinked] = idp.people;
    const config = {
      issuer: idp.issuer,
      clientId: idp.clientId,
      clientSecret: idp.clientSecret,
      requireSso: true,
      bindings: [
        { subject: one.id, actor },
        { subject: two.id, actor: peer.user.actor },
      ],
    };
    const env = { origin: f.origin, sandbox: true };
    assert.throws(() => identityProvider(config, { ...env, sandbox: false }));
    assert.throws(() =>
      identityProvider({ ...config, bindings: [...config.bindings, config.bindings[0]] }, env)
    );
    const file = join(f.root, 'identity.json');
    await writeFile(file, JSON.stringify(config), { mode: 0o600 });
    oidc = readOidc(file, env);
    await f.start();
    console.log(
      'Keycloak discovery ready, issuer pinned to loopback, app restarted with two explicit actor bindings.'
    );
    assert.equal((await worker.request('me')).user, null);
    const staff = f.client();
    await staff.request('login', { login: 'bound-worker', password }, 401);
    await staff.request('login', { login: 'org-ops', password });
    await staff.request('sso/start', { entry: '//other.invalid', target: 'employee' }, 400, {
      origin: f.origin,
    });
    await staff.request('sso/start', { entry: null, target: 'employee' }, 403, {
      origin: 'http://unrelated.invalid',
    });
    const employeeURL = f.origin + '/employee?entry=' + release.token;
    const me = async (p) => p.evaluate(async () => (await (await fetch('/api/workspace/me')).json()).user);
    const enter = async (p, person, path = f.origin, allow = true) => {
      await p.goto(path);
      await btn(p, '企业单点登录').waitFor();
      const urlPromise = p.waitForResponse((r) => r.url() === f.origin + '/api/workspace/sso/start');
      await click(p, '企业单点登录');
      const response = await urlPromise;
      assert.equal(response.status(), 200);
      await p.waitForURL((u) => u.origin === new URL(idp.issuer).origin && u.pathname.endsWith('/auth'));
      const auth = new URL(p.url());
      assert.equal(auth.origin, new URL(idp.issuer).origin);
      assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
      assert.equal(auth.searchParams.get('response_type'), 'code');
      assert(auth.searchParams.get('state') && auth.searchParams.get('nonce'));
      assert(!auth.href.includes(idp.clientSecret));
      await p.locator('#username').fill(person.username);
      await p.locator('#password').fill(person.password);
      const callback = p.waitForResponse((r) => r.url().startsWith(f.origin + '/api/workspace/sso/return?'));
      await p.locator('#kc-login').click();
      const exchange = await callback;
      assert.equal(exchange.status(), 303);
      await p.waitForURL((u) => u.origin === f.origin && !u.pathname.startsWith('/api/'));
      if (!allow) await has(p, /企业登录未完成/);
      return exchange.url();
    };
    const lin = await page('员工', 1380, 880);
    lin.setDefaultTimeout(20000);
    await lin.goto(f.origin);
    await btn(lin, '企业单点登录').waitFor();
    await capture(lin, 'sso-login');
    const exchange = await enter(lin, one);
    await has(lin, /这个渠道已下线/);
    const studio = await staff.request('studio');
    await staff.request('preview', { revision: studio.revision, query: '出差怎么办理？' });
    await staff.request('publish', {
      revision: studio.revision,
      channels: ['employee'],
      generations: { employee: 0 },
      note: '员工自助首次发布',
    });
    await lin.reload();
    await has(lin, '制度与资源问答');
    const user = await me(lin);
    assert.equal(user.actor, actor);
    assert.equal(user.role, 'employee');
    assert.equal(user.org, first);
    assert(Date.parse(user.expires) - Date.now() <= 3600000);
    const replay = await fetch(exchange, { redirect: 'manual' });
    assert.equal(replay.headers.get('location'), '/?sso=denied');
    assert(!replay.headers.has('set-cookie'));
    const unauthorized = await lin.evaluate(
      async (u) => (await fetch('/api/workspace/members', { headers: { 'x-livex-org': u.org } })).status,
      user
    );
    assert.equal(unauthorized, 403);
    await lin.goto(employeeURL);
    await has(lin, /此账号无法使用该入口/);
    const xia = await page('员工跳转', 390, 844);
    await enter(xia, two, employeeURL);
    await has(xia, '制度与资源问答');
    assert.equal((await me(xia)).org, second);
    await noOverflow(xia, 'OIDC narrow');
    const denied = await page('未绑定');
    await enter(denied, unlinked, f.origin, false);
    assert.equal(await me(denied), null);
    await staff.request('members/' + actor, { role: 'employee', version: 1, enabled: false });
    assert.equal(await me(lin), null);
    const disabled = await page('已停用');
    await enter(disabled, one, f.origin, false);
    assert.equal(await me(disabled), null);
    const audit = await staff.request('audit');
    assert(audit.rows.some((x) => x.action === 'identity.sso' && x.subject === actor));
    for (const value of [one.id, config.clientSecret, 'access_token', 'id_token', 'code_verifier'])
      assert(!JSON.stringify(audit).includes(value));
    if (process.env.LIVEX_EVIDENCE)
      await writeFile(
        join(process.env.LIVEX_EVIDENCE, 'sso.json'),
        JSON.stringify(
          {
            issuer: 'Keycloak 26.8.4 (local only)',
            flow: 'Authorization code + PKCE S256',
            grants: 2,
            unlinked: 'denied',
            disabled: 'denied',
            replay: 'denied',
            crossTenant: 'denied',
            localPasswordForMappedActor: 'denied',
          },
          null,
          2
        )
      );
    console.log(
      'Keycloak 26.8.4: 2 accounts, two spaces, login + scoped entry + audit. Wrong workspace, replay, unmapped subject, password override and disabled member denied.'
    );
  },
  { prepare: () => ({ oidc }), afterStop: () => idp?.close() }
);
