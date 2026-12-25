import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { stdin, stderr } from 'node:process';
import { bindExternalHome, lockHome, workspaceHome } from './workspace-home.mjs';
import { database } from '../server/workspace/database.mjs';
import { check } from '../server/workspace/base.mjs';
import { provisionWorkspace } from '../server/workspace/auth.mjs';
import { initStudio } from '../server/workspace/studio.mjs';
import { createStore } from '../server/workspace/store-identity.mjs';

// Called by a database operator, offline. No public invitation, temporary
// login, default password, verifier or secret on the command line.
async function input() {
  if (!stdin.isTTY) {
    let text = '';
    stdin.setEncoding('utf8');
    for await (const chunk of stdin) {
      text += chunk;
      check(text.length <= 4096, 400, '建号资料过长。');
    }
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  }
  let mute = false;
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!mute) stderr.write(chunk);
      done();
    },
  });
  const rl = createInterface({ input: stdin, output, terminal: true, historySize: 0 });
  rl.on('SIGINT', () => rl.close());
  try {
    const workspace = await rl.question('工作空间名称 > ');
    const login = await rl.question('管理员账号 > ');
    const name = await rl.question('显示名称 > ');
    stderr.write('登录密码，至少 12 个字符，输入隐藏 > ');
    mute = true;
    const password = await rl.question('');
    stderr.write('\n请再次输入密码 > ');
    const repeat = await rl.question('');
    stderr.write('\n');
    check(password === repeat, 400, '两次密码不一致。');
    return { workspace, login, name, password };
  } finally {
    rl.close();
  }
}

async function provision() {
  const home = workspaceHome();
  check(
    process.env.LIVEX_DATABASE_URL && process.env.LIVEX_WORKSPACE_HOME,
    400,
    '请设置独立的 LIVEX_DATABASE_URL 与 LIVEX_WORKSPACE_HOME。'
  );
  const body = await input();
  check(body && typeof body === 'object' && !Array.isArray(body), 400, '需要工作空间和管理员信息。');
  const unlock = await lockHome(home, 'provision');
  let db;
  try {
    check(
      !['cluster.json', '.reset-on-open', 'livex-db.json'].some((name) => existsSync(join(home, name))),
      409,
      '请选择外部工作台专用目录。恢复后请先正常启动和停止一次。'
    );
    db = await database(process.env.LIVEX_DATABASE_URL, { exclusive: true });
    await bindExternalHome(home, db);
    return await provisionWorkspace(db, body, async (q, details) => {
      await initStudio(q, details, {});
      createStore(home, q.org, details);
    });
  } finally {
    try {
      await db?.end();
    } finally {
      await unlock();
    }
  }
}
try {
  console.log(JSON.stringify(await provision()));
} catch (error) {
  console.error('[M4] 未完成建号。', error.status ? error.message : error.code || error.name);
  process.exitCode = 1;
}
