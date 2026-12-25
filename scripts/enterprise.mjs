import { calendarLab, hasCalendar } from './calendar-lab.mjs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { existsSync, watchFile, unwatchFile } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { project, runtime } from './runtime.mjs';
import { localDatabase } from './workspace-postgres.mjs';
import { issueLab } from './issue-lab.mjs';
import { hasTryton, trytonLab } from './tryton-lab.mjs';
import { partnerProcess } from './partner-process.mjs';
import { database, migrate } from '../server/workspace/database.mjs';
import { workspaceHttp } from '../server/workspace/http.mjs';
import { registry } from '../server/workspace/adapters.mjs';
import { installWorkspace } from '../server/workspace/install.mjs';
import { readOidc } from '../server/workspace/oidc.mjs';
import { readTurn } from '../server/workspace/turn.mjs';
import { originOf } from '../server/workspace/studio.mjs';
import { check, integer } from '../server/workspace/base.mjs';
import { workspaceHome, lockHome, bindExternalHome } from './workspace-home.mjs';
import { invalidateRestore } from './workspace-snapshot.mjs';

const host = '127.0.0.1';
const home = workspaceHome();
const control = join(home, '.workspace-service');
const controlState = () => readFile(control, 'utf8').catch(() => '');
const writeState = (state) => writeFile(control, state, { mode: 0o600 });
const configPort = (key, fallback) => integer(Number(process.env[key] || fallback), 1024, 65535);

async function shutdownRequest() {
  const active = (await controlState()).match(/^running ([\da-f-]{36})$/);
  if (!active) {
    console.log('此目录没有运行中的 M4 服务。');
    return;
  }
  await writeState('stop ' + active[1]);
  for (let i = 0; i < 160; i++) {
    await wait(200);
    if ((await controlState()) === 'stopped ' + active[1]) {
      console.log('已关闭工作台、媒体、电话和本机数据服务。');
      return;
    }
  }
  throw Error('关闭尚未确认，请检查启动终端。');
}

export async function startWorkspace(onClose = () => {}) {
  if (!existsSync(join(project, 'dist', 'index.html'))) throw Error('请先执行 npm run build。');
  check(home !== project && !existsSync(join(home, 'livex-db.json')), 409, '请指定独立的 M4 数据目录。');
  await mkdir(home, { recursive: true, mode: 0o700 });
  const external = !!process.env.LIVEX_DATABASE_URL;
  const port = configPort('LIVEX_WORKSPACE_PORT', 3211);
  const origin = originOf(process.env.LIVEX_WORKSPACE_ORIGIN || 'http://' + host + ':' + port);
  const sandbox = !external;
  const oidc = readOidc(process.env.LIVEX_OIDC_FILE, { origin, sandbox });
  const relay = readTurn(process.env.LIVEX_TURN_FILE);
  check(!sandbox || origin === 'http://' + host + ':' + port, 400, '本机接入实验仅可使用 127.0.0.1。');
  const id = randomUUID();
  let selector, interpreter, cluster, db, desk, erp, calendar, partner, http, server, sip, stopping, release;
  async function finish() {
    unwatchFile(control);
    if (server?.listening) {
      server.close();
      server.closeAllConnections();
    }
    const safe = async (action) => {
      try {
        await action();
      } catch {
        process.exitCode = 1;
        console.error('[M4] 有服务未正常退出，请检查运行状态。');
      }
    };
    await safe(() => http?.close());
    await safe(() => selector?.close());
    await safe(() => interpreter?.close());
    await safe(() => calendar?.stop());
    await safe(() => erp?.stop());
    await safe(() => db?.end());
    await safe(() => partner?.stop());
    await safe(() => desk?.stop());
    await safe(() => cluster?.stop());
    onClose();
    if ((await controlState()).endsWith(id) && !process.exitCode) await writeState('stopped ' + id);
    await safe(() => release?.());
  }
  const stop = () => (stopping ??= finish());
  try {
    release = await lockHome(home, 'service');
    check(
      external ? !existsSync(join(home, 'cluster.json')) : !existsSync(join(home, '.external-installation')),
      409,
      '本机和外部数据库请使用各自独立的数据目录。'
    );
    // Reserve the loopback port before starting any database or third party service.
    server = createServer();
    server.listen(port, host);
    await once(server, 'listening');
    if (external) {
      db = await database(process.env.LIVEX_DATABASE_URL, {
        exclusive: true,
        onDisconnect: () => {
          if (stopping) return;
          console.error('[M4] 外部数据库租约已断开，正在停止当前工作台。');
          process.exitCode = 1;
          void stop();
        },
      });
      await bindExternalHome(home, db);
      await invalidateRestore(home, db, { external: true });
    } else {
      cluster = await localDatabase(home);
      await migrate(cluster.owner);
      db = await database(cluster.app);
      await invalidateRestore(home, db);
      if (process.env.LIVEX_SKIP_ISSUES !== '1' && existsSync(join(runtime, 'issues', 'gitea-1.27.3.exe'))) {
        desk = await issueLab(home, cluster);
      } else console.log('[M4] 未启用本机 Gitea，支持请求可在工单队列手动处理。');
      if (process.env.LIVEX_SKIP_TRYTON !== '1') {
        if (hasTryton()) erp = await trytonLab(home);
        else
          console.warn(
            '[M4] Tryton 或当前样例模板未就绪。首次安装运行 npm run setup:m4，更新模板运行 npm run setup:m4:tryton。'
          );
      }
      if (process.env.LIVEX_SKIP_CALENDAR !== '1' && hasCalendar()) calendar = await calendarLab(home);
      partner = await partnerProcess({ home, origin, port: configPort('LIVEX_PARTNER_PORT', 3212) });
    }
    const required = process.env.LIVEX_LOCAL_MODEL === 'on';
    if (required || (process.env.LIVEX_MEDIA_PORT && process.env.LIVEX_LOCAL_MODEL !== 'off')) {
      try {
        const { startSelector } = await import('./selector.mjs');
        selector = await startSelector({ required });
      } catch (error) {
        if (required) throw error;
        console.warn('[M4] 本地语义模型未就绪。继续使用目录和文档检索。');
      }
    }
    const requireInterpreter = process.env.LIVEX_INTERPRETER === 'on';
    if (requireInterpreter || (selector && process.env.LIVEX_INTERPRETER !== 'off')) {
      try {
        const { startSelector } = await import('./selector.mjs');
        interpreter = await startSelector({ required: requireInterpreter, interpret: true });
      } catch (error) {
        if (requireInterpreter) throw error;
        console.warn('[M4] 日语与韩语本机翻译未就绪。');
      }
    }
    const providers = registry({ partner, desk, erp, calendar, file: process.env.LIVEX_CONNECTORS_FILE });
    http = workspaceHttp({
      db,
      origin,
      ...providers,
      selector,
      interpreter,
      relay,
      oidc,
      site: partner?.site,
      sandbox,
      allowSignup: sandbox || process.env.LIVEX_ALLOW_SIGNUP === '1',
      install: (ctx) =>
        installWorkspace(ctx, {
          home,
          // 0 delegates UDP allocation to the OS and keeps the chosen port bound.
          sipPort: process.env.LIVEX_SIP_PORT === '0' ? 0 : configPort('LIVEX_SIP_PORT', 3213),
          loopbackSip: sandbox || process.env.LIVEX_SIP_LOOPBACK === '1',
        }),
    });
    sip = await http.listen(server);
    server.on('request', http.app);
    await writeState('running ' + id);
    watchFile(control, { interval: 350, persistent: false }, async () => {
      if ((await controlState()) === 'stop ' + id) await stop();
    });
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    console.log('[M4] 工作台 ' + origin + ' / PostgreSQL ' + (sandbox ? '本机独立集群' : '外部数据库'));
    if (oidc) console.log('[M4] 企业单点登录已配置');
    if (relay) console.log('[M4] 已启用受限 TURN 中继模式');
    if (interpreter?.alive())
      console.log('[M4] 日语与韩语本机翻译 ' + interpreter.name + ' / ' + interpreter.device);
    console.log(
      '[M4] 语义选项匹配 ' + (selector?.alive() ? selector.name + ' / ' + selector.device : '未启用')
    );
    if (!sandbox && sip) console.log('[M4] 电话沙盒联调 SIP 127.0.0.1:' + sip);
    if (sandbox)
      console.log(
        '[M4] 外站 ' +
          partner.site +
          ' / SIP 127.0.0.1:' +
          sip +
          ' / 工单 ' +
          (desk ? 'Gitea' : '本地队列') +
          ' / ERP ' +
          (erp ? 'Tryton 7.8' : '签名网关沙盒') +
          ' / 预约选项 ' +
          (calendar ? 'Radicale · CalDAV' : '签名网关沙盒')
      );
    return { origin, server, sipPort: sip, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}
export async function enterprise(onClose) {
  try {
    if (process.argv.includes('--stop')) return await shutdownRequest();
    if (process.argv.includes('--migrate')) {
      check(process.env.LIVEX_MIGRATION_URL, 400, '缺少 LIVEX_MIGRATION_URL。');
      await migrate(process.env.LIVEX_MIGRATION_URL);
      console.log('M4 数据库结构已同步。');
      return;
    }
    return await startWorkspace(onClose);
  } catch (e) {
    console.error('[M4] 启动或关闭失败。', e.status ? e.message : e.code || e.name);
    process.exitCode = 1;
    onClose?.();
  }
}
if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await enterprise();
