// Safe default for a freshly cloned portfolio. The advanced m4 command keeps
// its existing deployment settings. This entry point never opens those stores.
import { mkdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function configureWorkspace(root, port, partner) {
  if (![port, partner].every(n=>Number.isInteger(n)&&n>=1024&&n<=65535) || port===partner)
    throw Error('Use two different CONCOURSE_WORKSPACE_PORT and CONCOURSE_PARTNER_PORT values (1024–65535).');
  for (const key of Object.keys(process.env)) {
    if (/^LIVEX_/i.test(key) && key.toUpperCase() !== 'LIVEX_PG_BIN') delete process.env[key];
  }
  Object.assign(process.env, {
    LIVEX_RUNTIME: root, LIVEX_WORKSPACE_HOME: join(root,'workspace'),
    LIVEX_WORKSPACE_PORT: String(port), LIVEX_PARTNER_PORT: String(partner), LIVEX_SIP_PORT: '0',
    LIVEX_SKIP_ISSUES: '1', LIVEX_SKIP_TRYTON: '1', LIVEX_SKIP_CALENDAR: '1', LIVEX_AIRPORT_DATA: '0',
  });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runtime = fileURLToPath(new URL('../.runtime',import.meta.url));
  const home = join(runtime,'workspace-demo');
  const port = Number(process.env.CONCOURSE_WORKSPACE_PORT || 3290);
  const partner = Number(process.env.CONCOURSE_PARTNER_PORT || 3291);
  configureWorkspace(home,port,partner);
  if (process.argv.length===2 || (process.argv.length===3 && process.argv[2]==='--stop')) {
    for (const dir of [runtime, home, process.env.LIVEX_WORKSPACE_HOME]) {
      await mkdir(dir,{recursive:true,mode:0o700});
      if (await realpath(dir) !== dir) throw Error('Use an unlinked workspace directory.');
    }
    const { enterprise } = await import('./enterprise.mjs');
    if (!process.argv.includes('--stop'))
      console.log('Concourse AI · 独立本机工作台 · PostgreSQL 18 · 本机队列及签名网关沙盒');
    await enterprise();
  } else {
    throw Error('Use npm run workspace or npm run workspace:stop.');
  }
}
