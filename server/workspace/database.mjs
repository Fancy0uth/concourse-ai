import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { check, uuid } from './base.mjs';
import { postgresOptions, postgresTarget } from './postgres-url.mjs';

const options = (config) => ({
  ...(typeof config === 'string' ? postgresOptions(postgresTarget(config)) : config),
  application_name: 'livex_workspace',
  connectionTimeoutMillis: 7000,
  statement_timeout: 20000,
  options: '-c search_path=lx,pg_catalog -c idle_in_transaction_session_timeout=45000',
});

export async function migrate(owner) {
  const c = new pg.Client(options(owner));
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT pg_advisory_xact_lock(hashtext('livex-workspace-migrate'))");
    await c.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
    await c.query('COMMIT');
  } catch (error) {
    await c.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await c.end();
  }
}

export async function database(config, { exclusive = false, onDisconnect } = {}) {
  const pool = new pg.Pool({ ...options(config), max: 16, idleTimeoutMillis: 10000 });
  pool.on('error', (err) => console.error('[DB]', err.code || 'connection closed'));
  const events = new EventEmitter().setMaxListeners(0);
  const first = async (sql, values) => (await pool.query(sql, values)).rows[0];
  let guard,
    closing = false;
  const end = async () => {
    closing = true;
    try {
      await pool.end();
    } finally {
      await guard?.end().catch(() => {});
    }
  };
  try {
    const r = await first(`SELECT current_user AS actor, current_setting('row_security') AS rls,
      rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication OR
      has_schema_privilege('lx','CREATE') OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member=pg_roles.oid) AS excessive,
      (SELECT max(version) FROM schema_version) AS version FROM pg_roles WHERE rolname=current_user`);
    check(
      r.actor === 'lx_console' && !r.excessive && r.rls === 'on' && r.version === 4,
      500,
      '运行账号必须是启用行级隔离的 lx_console，请先完成初始化。'
    );
    // One permissive policy per tenant table. Checking only the RLS flags would
    // miss another policy widening access or drift in WITH CHECK.
    const guarded = [
      'invitations',
      'studio',
      'portraits',
      'releases',
      'deployments',
      'documents',
      'gaps',
      'threads',
      'messages',
      'employee_records',
      'cases',
      'connectors',
      'jobs',
      'callbacks',
      'charges',
      'leads',
      'subscriptions',
      'tags',
      'events',
      'audit',
    ];
    const policy = await first(
      `SELECT count(DISTINCT c.oid) AS tables,count(*) AS policies,
      every(c.relrowsecurity AND c.relforcerowsecurity AND p.policyname IS NOT NULL AND p.policyname='org_only'
        AND p.cmd='ALL' AND p.permissive='PERMISSIVE' AND p.roles=ARRAY['public']::name[]
        AND p.qual IS NOT NULL AND p.with_check IS NOT NULL AND p.qual='(tenant_id = current_org())' AND p.with_check=p.qual
        AND NOT has_table_privilege(c.oid,'TRUNCATE')
        AND (c.relname NOT IN ('audit','events','releases','charges','messages')
          OR NOT (has_any_column_privilege(c.oid,'UPDATE') OR has_table_privilege(c.oid,'DELETE')))) IS TRUE AS guarded
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      LEFT JOIN pg_policies p ON p.schemaname=n.nspname AND p.tablename=c.relname
      WHERE n.nspname='lx' AND relkind='r' AND relname=ANY($1::name[])`,
      [guarded]
    );
    check(
      policy.guarded &&
        Number(policy.tables) === guarded.length &&
        Number(policy.policies) === guarded.length,
      500,
      '租户表隔离配置不完整。'
    );
    if (exclusive) {
      // Physical visits, SIP and the event bus are process-local. An external
      // cluster must not be paired with two simultaneous application writers.
      guard = new pg.Client({ ...options(config), keepAlive: true, keepAliveInitialDelayMillis: 10000 });
      let held = false;
      const lost = () => {
        if (held && !closing) onDisconnect?.();
      };
      guard.on('error', lost);
      guard.on('end', lost);
      await guard.connect();
      const { rows } = await guard.query("SELECT pg_try_advisory_lock(hashtext('livex.workspace')) AS held");
      check(rows[0].held, 409, '这个数据库已有运行中的工作台。');
      held = true;
    }
  } catch (error) {
    await end();
    throw error;
  }

  // Borrow exactly one connection for each scoped transaction. SET LOCAL lasts
  // only until commit / rollback, even when another tenant reuses the socket.
  async function tx(org, actor, operation) {
    const c = await pool.connect();
    const after = [];
    let result, broken;
    const db = {
      org,
      actor,
      one: async (sql, values) => (await c.query(sql, values)).rows[0],
      all: async (sql, values) => (await c.query(sql, values)).rows,
      run: async (sql, values) => (await c.query(sql, values)).rowCount,
      after: (fn) => after.push(fn),
      notify: (name, value) => after.push(() => events.emit(org + ':' + name, value)),
      audit: (action, subject, detail = {}) =>
        db.run('INSERT INTO audit(actor,action,subject,detail) VALUES($1,$2,$3,$4)', [
          actor,
          action,
          subject,
          detail,
        ]),
      event: (channel, subject, event, detail = {}) =>
        db.run(
          'INSERT INTO events(channel,subject,event,detail) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
          [channel, subject, event, detail]
        ),
    };
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('livex.org',$1,true)", [org ? uuid(org) : '']);
      result = await operation(db);
      await c.query('COMMIT');
    } catch (error) {
      try {
        await c.query('ROLLBACK');
      } catch {
        broken = true;
      }
      throw error;
    } finally {
      c.release(broken);
    }
    for (const fn of after) {
      try {
        await fn();
      } catch (err) {
        console.error('[after commit]', err.code || 'notification skipped');
      }
    }
    return result;
  }
  return {
    tx,
    first,
    events,
    end,
    orgs: async () => (await pool.query('SELECT id FROM orgs ORDER BY id')).rows.map((r) => r.id),
    resolve: (token) => first('SELECT org,channel FROM routes WHERE token=$1', [token]),
  };
}
