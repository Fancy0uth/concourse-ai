import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { freePort } from './workspace-postgres.mjs';
import { token } from '../server/workspace/base.mjs';

export async function partnerProcess({ home, origin, port, failures = false }) {
  const file = join(home, 'partner-key');
  const master = await readFile(file, 'utf8').catch(async (err) => {
    if (err.code !== 'ENOENT') throw err;
    const value = token(40);
    await writeFile(file, value, { mode: 0o600, flag: 'wx' });
    return value;
  });
  if (master.length < 40) throw Error('本机联调密钥缺失。');
  port = port || (await freePort());
  const child = fork(new URL('./partner-lab.mjs', import.meta.url), [], {
    silent: true,
    execArgv: [],
    windowsHide: true,
    env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, LANG: 'C' },
  });
  child.stderr.resume();
  child.stdout.resume();
  const done = once(child, 'exit');
  child.send({ home, port, master, base: origin, failures });
  const ready = await Promise.race([once(child, 'message'), done]);
  if (!ready[0]?.ready) throw Error('外站进程没有启动，请检查端口。');
  return {
    site: 'http://127.0.0.1:' + port,
    master,
    async stop() {
      if (child.connected) child.send('close');
      await done;
    },
  };
}
