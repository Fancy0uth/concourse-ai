import { argon2, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { check, str, clean, uuid, token, digest, same, rights, can, limiter, pick, route } from './base.mjs';

const hash = promisify(argon2);
const passwordHash = async (password, salt = token(16)) => {
  check(
    typeof password === 'string' && password.length >= 12 && password.length <= 192,
    400,
    '密码请使用 12 至 192 个字符。'
  );
  const bytes = await hash('argon2id', {
    message: Buffer.from(password),
    nonce: Buffer.from(salt, 'base64url'),
    memory: 32768,
    passes: 3,
    parallelism: 1,
    tagLength: 32,
  });
  return ['argon2id-v1', salt, bytes.toString('base64url')].join('.');
};
function username(value) {
  const user = str(value, 50, 3).toLowerCase();
  check(
    /^[a-z][a-z0-9_.-]{2,49}$/.test(user) && !user.startsWith('trial-'),
    400,
    '账号须以字母开头，使用 3 至 50 个字母、数字、点、横线或下划线。'
  );
  return user;
}

const joined = `SELECT l.org,l.actor,l.digest,l.expires_at AS expires, a.display_name AS name,a.login,
  a.trial AS temporary,m.role,m.version,o.name AS workspace,o.trial
  FROM logins l JOIN members m ON m.org=l.org AND m.actor=l.actor
  JOIN accounts a ON a.id=l.actor JOIN orgs o ON o.id=l.org
  WHERE l.digest=$1 AND l.expires_at>now() AND m.enabled AND l.membership=m.version`;
const requireLogin = (row) => check(row, 401, '登录已过期或权限发生变化，请重新登录。');
// Serialize session creation with password rotation across all memberships.
const accountLock = (q, actor) => q.one('SELECT pg_advisory_xact_lock(hashtext($1))', ['account:' + actor]);
async function addWorkspace(q, name, trial, seed) {
  await q.run('INSERT INTO orgs(id,name,trial) VALUES($1,$2,$3)', [q.org, name, trial]);
  await q.run("INSERT INTO members(org,actor,role) VALUES($1,$2,'admin')", [q.org, q.actor]);
  await seed(q, { trial, name });
  await q.audit('workspace.create', q.org, { trial });
}
export async function provisionWorkspace(db, body, seed) {
  const login = username(body.login);
  const name = clean(body.name, 36);
  const workspace = clean(body.workspace, 42);
  const verifier = await passwordHash(body.password);
  return db.tx(randomUUID(), randomUUID(), async (q) => {
    check(
      await q.run(
        `INSERT INTO accounts(id,login,display_name,verifier) VALUES($1,$2,$3,$4)
      ON CONFLICT(login) DO NOTHING`,
        [q.actor, login, name, verifier]
      ),
      409,
      '账号已注册，未创建新空间。'
    );
    await addWorkspace(q, workspace, false, seed);
    await q.audit('identity.provision', q.actor);
    return { org: q.org, role: 'admin' };
  });
}
const info = async (q, row, raw) => ({
  actor: row.actor,
  name: row.name,
  login: row.login,
  temporary: row.temporary,
  workspace: row.workspace,
  org: row.org,
  trial: row.trial,
  role: row.role,
  expires: row.expires,
  permissions: rights[row.role],
  csrf: digest('csrf-v1-' + raw),
  memberships: await q.all(
    `SELECT m.org,m.role,o.name FROM members m JOIN orgs o ON o.id=m.org
    WHERE m.actor=$1 AND m.enabled ORDER BY o.created_at,o.id`,
    [row.actor]
  ),
});

export function installIdentity(api, { db, origin, sandbox, allowSignup, oidc, seed }) {
  const secure = origin.startsWith('https://');
  const cookie = secure ? '__Host-lx_staff' : 'lx_staff_' + new URL(origin).port;
  const rawToken = (req) =>
    req.headers.cookie
      ?.split(';')
      .map((s) => s.trim())
      .find((s) => s.startsWith(cookie + '='))
      ?.slice(cookie.length + 1) || '';
  const cookies = { httpOnly: true, secure, sameSite: 'strict', path: secure ? '/' : '/api/workspace' };
  const loginLimit = limiter(75, 60000);
  const attempts = limiter(12, 300000);
  const createLimit = limiter(8, 60000);
  const joinLimit = limiter(40, 60000);
  const clientId = (req) => req.socket.remoteAddress;
  const features = { sandbox, allowSignup, ...(oidc ? { sso: true } : {}) };
  // A change to the trusted issuer or its mappings invalidates existing browser sessions.
  const sessionKey = (raw) => digest(oidc ? 'issuer:' + oidc.scope + ':' + raw : raw);
  const idle = setInterval(() => {
    db.first('DELETE FROM logins WHERE expires_at<now()').catch(() => {});
  }, 300000);
  idle.unref();

  api.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (req.get('Origin') && req.get('Origin') !== origin) return res.sendStatus(403);
    if (!['GET', 'HEAD'].includes(req.method)) {
      if (req.get('X-LiveX-Client') !== 'studio') return res.sendStatus(403);
      if (
        !req.is(['application/json', 'application/pdf', 'application/octet-stream']) &&
        !(req.path === '/knowledge' && req.is('multipart/form-data'))
      )
        return res.sendStatus(415);
    }
    next();
  });
  async function identity(req, allowSwitch = false) {
    const raw = rawToken(req);
    const row = raw && (await db.first(joined, [sessionKey(raw)]));
    requireLogin(row);
    check(allowSwitch || req.get('X-LiveX-Org') === row.org, 409, '工作空间已切换，请刷新此页面。');
    if (!['GET', 'HEAD'].includes(req.method))
      check(same(req.get('X-LiveX-CSRF'), digest('csrf-v1-' + raw)), 403, '登录状态已改变，请刷新。');
    return row;
  }
  function authorize(permission, handler) {
    return route(async (req, res) => {
      const user = await identity(req);
      const work = async (q) => {
        const current = await q.one(joined + ' AND l.org=$2 FOR SHARE OF m,l', [user.digest, user.org]);
        requireLogin(current);
        check(!permission || can(current.role, permission), 403, '当前角色无此权限。');
        return handler(q, current, req);
      };
      const result = await db.tx(user.org, user.actor, work);
      if (result?.file && Buffer.isBuffer(result.file)) {
        res.type(result.type).attachment(result.name).send(result.file);
      } else res.json(result ?? { ok: true });
    });
  }
  async function issue(q, actor, org, req, res) {
    const previous = rawToken(req);
    if (previous) {
      const removed = await q.one('DELETE FROM logins WHERE digest=$1 RETURNING org,digest', [
        sessionKey(previous),
      ]);
      if (removed) q.after(() => db.events.emit(removed.org + ':logout', removed.digest));
    }
    const raw = token();
    const ttl = (oidc?.linked(actor) ? 1 : 8) * 60 * 60 * 1000;
    const inserted = await q.run(
      `INSERT INTO logins(digest,org,actor,membership,expires_at)
      SELECT $1,org,actor,version,now()+($4::int * interval '1 second') FROM members
      WHERE enabled AND org=$2 AND actor=$3 FOR SHARE`,
      [sessionKey(raw), org, actor, ttl / 1000]
    );
    check(inserted, 403, '没有访问该工作空间的权限。');
    const current = await q.one(joined, [sessionKey(raw)]);
    q.after(() => res.cookie(cookie, raw, { ...cookies, maxAge: ttl }));
    await q.audit('identity.open', actor, { role: current.role });
    return { ...features, user: await info(q, current, raw) };
  }

  if (oidc) {
    const cookieName = secure ? '__Host-lx_flow' : 'lx_flow_' + new URL(origin).port;
    const opts = { httpOnly: true, secure, sameSite: 'lax', path: secure ? '/' : '/api/workspace/sso' };
    api.post(
      '/sso/start',
      route(async (req, res) => {
        loginLimit(clientId(req));
        check(req.get('Origin') === origin, 403);
        const { entry, target } = req.body;
        check(entry == null || (typeof entry === 'string' && /^[\w-]{24}$/.test(entry)), 400);
        check(['employee', 'subscription'].includes(target), 400);
        const next = entry ? (target === 'employee' ? '/employee' : '/desk') + '?entry=' + entry : '/';
        const flow = await oidc.begin(next).catch(() => null);
        check(flow, 503, '企业登录暂不可用，请稍后再试。');
        res.cookie(cookieName, flow.id, { ...opts, maxAge: 240000 }).json({ url: flow.url });
      })
    );
    api.get(
      '/sso/return',
      route(async (req, res) => {
        const id = req.headers.cookie
          ?.split(';')
          .map((x) => x.trim())
          .find((x) => x.startsWith(cookieName + '='))
          ?.slice(cookieName.length + 1);
        if (req.method !== 'GET' || !id) return res.redirect(303, '/?sso=denied');
        res.clearCookie(cookieName, opts);
        try {
          const { actor, next } = await oidc.end(id, req.originalUrl);
          const target = await db.first(
            `SELECT org FROM members WHERE actor=$1 AND enabled ORDER BY created_at,org LIMIT 1`,
            [actor]
          );
          check(target, 403);
          await db.tx(target.org, actor, async (q) => {
            await accountLock(q, actor);
            check(await q.one('SELECT 1 FROM accounts WHERE id=$1 AND NOT trial FOR SHARE', [actor]), 403);
            await issue(q, actor, target.org, req, res);
            await q.audit('identity.sso', actor);
          });
          return res.redirect(303, next);
        } catch {
          // Do not log authorization codes, claims, subject identifiers, or upstream errors.
          return res.redirect(303, '/?sso=denied');
        }
      })
    );
  }

  api.get(
    '/me',
    route(async (req, res) => {
      const raw = rawToken(req);
      const row = raw && (await db.first(joined, [sessionKey(raw)]));
      const user = row ? await db.tx(row.org, row.actor, (q) => info(q, row, raw)) : null;
      res.json({ ...features, user });
    })
  );

  api.post(
    ['/trial', '/register', '/join'],
    route(async (req, res) => {
      const trial = req.path === '/trial',
        join = req.path === '/join';
      check(join || (trial ? sandbox : allowSignup), 403, '此环境仅允许受邀注册。');
      if (join) joinLimit(clientId(req));
      else createLimit(clientId(req));
      const { login, password, name, invitation, workspace } = req.body;
      const existing = join && req.body.useCurrent === true ? await identity(req) : null;
      const actor = existing?.actor || randomUUID();
      const [org, code] = join ? str(invitation, 94).split('.') : [randomUUID()];
      uuid(org);
      const handle = existing ? null : trial ? 'trial-' + token(12) : username(login);
      const label = existing ? null : trial ? '体验管理员' : clean(name, 36);
      const verifier = existing || trial ? null : await passwordHash(password);
      const data = await db.tx(org, actor, async (q) => {
        if (existing) {
          await accountLock(q, actor);
          requireLogin(await q.one(joined + ' FOR SHARE OF m,l', [existing.digest]));
        } else {
          check(
            await q.run(
              `INSERT INTO accounts(id,login,display_name,verifier,trial) VALUES($1,$2,$3,$4,$5)
          ON CONFLICT(login) DO NOTHING`,
              [actor, handle, label, verifier, trial]
            ),
            409,
            '该账号已注册，请登录后再加入。'
          );
        }
        if (join) {
          check(/^[\w-]{43}$/.test(code || ''), 410, '邀请码已过期或不可用。');
          const item = await q.one(
            `UPDATE invitations SET used_by=$1 WHERE digest=$2 AND NOT revoked
          AND expires_at>now() AND used_by IS NULL RETURNING id, role`,
            [actor, digest(code)]
          );
          check(item, 410, '邀请码已过期或不可用。');
          check(
            await q.run(
              `INSERT INTO members(org,actor,role) VALUES($1,$2,$3)
          ON CONFLICT DO NOTHING`,
              [org, actor, item.role]
            ),
            409,
            '此账号已是成员，请管理员检查角色和停用状态。'
          );
          await q.audit('member.join', item.id, { role: item.role });
          q.notify('admin');
        } else await addWorkspace(q, trial ? '云港旅客服务' : clean(workspace, 42), trial, seed);
        return issue(q, actor, org, req, res);
      });
      res.json(data);
    })
  );

  api.post(
    '/login',
    route(async (req, res) => {
      const login = username(req.body.login);
      loginLimit(clientId(req));
      attempts(digest(clientId(req) + ':' + login));
      const account = await db.first('SELECT id,verifier FROM accounts WHERE login=$1 AND NOT trial', [
        login,
      ]);
      const proof = await passwordHash(req.body.password, account?.verifier.split('.')[1]);
      check(
        same(proof, account?.verifier) && !oidc?.required(account?.id),
        401,
        '账号或密码不正确，或此账号需企业单点登录。'
      );
      const target = await db.first(
        `SELECT org FROM members WHERE actor=$1 AND enabled ORDER BY created_at,org LIMIT 1`,
        [account.id]
      );
      check(target, 403, '没有启用中的工作空间。');
      res.json(
        await db.tx(target.org, account.id, async (q) => {
          await accountLock(q, account.id);
          check(
            await q.one('SELECT 1 FROM accounts WHERE id=$1 AND verifier=$2 FOR SHARE', [
              account.id,
              account.verifier,
            ]),
            401,
            '登录凭据已经变更，请重新登录。'
          );
          return issue(q, account.id, target.org, req, res);
        })
      );
    })
  );
  api.post(
    '/password',
    route(async (req, res) => {
      const u = await identity(req);
      check(!u.temporary, 409, '请先设置登录账号。');
      attempts('rotate:' + u.actor);
      const { current, password } = req.body;
      check(current !== password, 400, '新密码与原密码相同。');
      const { verifier } = await db.first('SELECT verifier FROM accounts WHERE id=$1', [u.actor]);
      const proof = await passwordHash(current, verifier.split('.')[1]);
      check(same(proof, verifier), 403, '当前密码不正确。');
      const next = await passwordHash(password);
      const result = await db.tx(u.org, u.actor, async (q) => {
        await accountLock(q, u.actor);
        requireLogin(await q.one(joined + ' FOR SHARE OF m,l', [u.digest]));
        check(
          await q.run('UPDATE accounts SET verifier=$1 WHERE id=$2 AND verifier=$3', [
            next,
            u.actor,
            verifier,
          ]),
          409,
          '密码已经变更，请重新登录。'
        );
        const old = await q.all('DELETE FROM logins WHERE actor=$1 RETURNING org,digest', [u.actor]);
        const access = await issue(q, u.actor, u.org, req, res);
        for (const row of old) q.after(() => db.events.emit(row.org + ':logout', row.digest));
        await q.audit('identity.password', u.actor, { revoked: old.length });
        return access;
      });
      res.json(result);
    })
  );
  api.post(
    '/logout',
    route(async (req, res) => {
      const u = await identity(req);
      await db.tx(u.org, u.actor, async (q) => {
        await q.run('DELETE FROM logins WHERE digest=$1', [u.digest]);
        await q.audit('identity.close', u.actor);
        q.notify('logout', u.digest);
      });
      res.clearCookie(cookie, cookies).json({ ok: true });
    })
  );
  api.post(
    ['/switch', '/organizations'],
    route(async (req, res) => {
      const u = await identity(req);
      const create = req.path === '/organizations';
      const org = create ? randomUUID() : uuid(req.body.org);
      if (create) createLimit(clientId(req));
      const result = await db.tx(org, u.actor, async (q) => {
        await accountLock(q, u.actor);
        const current = await q.one(joined + ' AND l.org=$2 FOR SHARE OF m,l', [u.digest, u.org]);
        requireLogin(current);
        if (create) {
          check(current.role === 'admin' && (allowSignup || sandbox), 403, '无权创建新工作空间。');
          await addWorkspace(q, clean(req.body.name, 42), false, seed);
        }
        return issue(q, u.actor, org, req, res);
      });
      res.json(result);
    })
  );
  api.post(
    '/activate',
    authorize(null, async (q, u, req) => {
      check(u.temporary, 409, '已经设置过登录账号。');
      const verifier = await passwordHash(req.body.password);
      const changed = await q.run(
        `UPDATE accounts SET login=$1,display_name=$2,trial=false,verifier=$3
      WHERE id=$4 AND trial`,
        [username(req.body.login), clean(req.body.name, 36), verifier, u.actor]
      );
      check(changed, 409, '其他页面已完成设置。');
      await q.audit('identity.activate', u.actor);
    })
  );

  api.get(
    '/members',
    authorize('manage', async (q) => ({
      members: await q.all(
        `SELECT m.actor,m.role,m.version,m.enabled,a.display_name AS name,a.login,m.created_at
      FROM members m JOIN accounts a ON m.actor=a.id WHERE m.org=$1 ORDER BY m.created_at`,
        [q.org]
      ),
      invites: await q.all(`SELECT id,role,expires_at FROM invitations WHERE NOT revoked AND used_by IS NULL
      AND expires_at>now() ORDER BY created_at DESC LIMIT 60`),
      matrix: rights,
    }))
  );
  api.post(
    '/invites',
    authorize('manage', async (q, u, req) => {
      const role = pick(req.body.role, Object.keys(rights));
      const code = token();
      const item = await q.one(
        `INSERT INTO invitations(digest,role,issued_by,expires_at)
      VALUES($1,$2,$3,now()+interval '24 hours') RETURNING id,expires_at`,
        [digest(code), role, u.actor]
      );
      await q.audit('member.invite', item.id, { role });
      return { ...item, invitation: u.org + '.' + code };
    })
  );
  api.post(
    '/invites/:id/revoke',
    authorize('manage', async (q, _u, req) => {
      const id = uuid(req.params.id);
      check(
        await q.run('UPDATE invitations SET revoked=true WHERE id=$1 AND used_by IS NULL AND NOT revoked', [
          id,
        ]),
        410,
        '邀请已结束。'
      );
      await q.audit('member.revoke', id);
    })
  );
  api.post(
    '/members/:actor',
    authorize('manage', async (q, u, req) => {
      const actor = uuid(req.params.actor);
      check(actor !== u.actor, 409, '请由另一位管理员修改自己的权限。');
      const role = pick(req.body.role, Object.keys(rights));
      const { enabled, version } = req.body;
      check(typeof enabled === 'boolean' && Number.isSafeInteger(version));
      await q.one('SELECT pg_advisory_xact_lock(hashtext($1))', [u.org]);
      const before = await q.one('SELECT role,enabled,version FROM members WHERE org=$1 AND actor=$2', [
        u.org,
        actor,
      ]);
      check(before, 404, '成员不存在。');
      check(
        await q.run(
          `UPDATE members SET role=$1,enabled=$2,version=version+1
      WHERE org=$3 AND actor=$4 AND version=$5`,
          [role, enabled, u.org, actor, version]
        ),
        409,
        '角色已改变，请刷新。'
      );
      const sessions = await q.all('DELETE FROM logins WHERE org=$1 AND actor=$2 RETURNING digest', [
        u.org,
        actor,
      ]);
      for (const s of sessions) q.notify('logout', s.digest);
      const waiting = await q.all(
        `UPDATE threads SET status='waiting',assignee=null,updated_at=now()
      WHERE assignee=$1 AND status='human' RETURNING id`,
        [actor]
      );
      for (const { id } of waiting) q.notify('thread.' + id);
      await q.audit('member.update', actor, { before, role, enabled });
      q.notify('admin');
    })
  );
  return { authorize, identity, joined, close: () => clearInterval(idle) };
}
