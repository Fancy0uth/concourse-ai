import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { runtime, runPython } from './test-server.mjs';
import { freePort } from './workspace-postgres.mjs';

const folder = join(runtime, 'idp');
export async function keycloakLab(root, origin) {
  await runPython(['scripts/idp-assets.py', folder, root]);
  const dir = join(root, 'keycloak-26.8.4'),
    port = await freePort();
  const clientId = 'livex-test',
    clientSecret = randomBytes(32).toString('hex');
  const realm = 'workbench',
    issuer = 'http://127.0.0.1:' + port + '/realms/' + realm;
  const people = ['lin', 'xia', 'guest'].map((username) => ({
    username,
    id: randomUUID(),
    password: randomBytes(22).toString('hex'),
  }));
  const spec = {
    realm,
    enabled: true,
    sslRequired: 'external',
    registrationAllowed: false,
    resetPasswordAllowed: false,
    users: people.map(({ username, id, password }) => ({
      username,
      id,
      enabled: true,
      firstName: 'Demo',
      lastName: 'Member',
      email: username + '@example.invalid',
      emailVerified: true,
      credentials: [{ type: 'password', value: password, temporary: false }],
    })),
    clients: [
      {
        clientId,
        secret: clientSecret,
        enabled: true,
        protocol: 'openid-connect',
        publicClient: false,
        standardFlowEnabled: true,
        directAccessGrantsEnabled: false,
        implicitFlowEnabled: false,
        serviceAccountsEnabled: false,
        redirectUris: [origin + '/api/workspace/sso/return'],
        attributes: { 'pkce.code.challenge.method': 'S256' },
      },
    ],
  };
  await mkdir(join(dir, 'data', 'import'), { recursive: true });
  await writeFile(join(dir, 'data', 'import', realm + '-realm.json'), JSON.stringify(spec), {
    flag: 'wx',
    mode: 0o600,
  });
  const java = join(folder, 'jdk-25.0.5.1+2', 'bin', 'java.exe');
  const opts = [
    '-Xms128m',
    '-Xmx768m',
    '-XX:ActiveProcessorCount=4',
    '-Dfile.encoding=UTF-8',
    '-Djava.util.concurrent.ForkJoinPool.common.threadFactory=io.quarkus.bootstrap.forkjoin.QuarkusForkJoinWorkerThreadFactory',
    ...['java.util', 'java.util.concurrent', 'java.security', 'java.lang'].map(
      (p) => '--add-opens=java.base/' + p + '=ALL-UNNAMED'
    ),
    '-Dkc.home.dir=' + dir,
    '-Djboss.server.config.dir=' + join(dir, 'conf'),
    '-Dkeycloak.theme.dir=' + join(dir, 'themes'),
    '-Djava.util.logging.manager=org.jboss.logmanager.LogManager',
    '-Dpicocli.disable.closures=true',
    '-cp',
    join(dir, 'lib', 'quarkus-run.jar'),
    'io.quarkus.bootstrap.runner.QuarkusEntryPoint',
    'start-dev',
    '--http-host=127.0.0.1',
    '--http-port=' + port,
    '--db=dev-mem',
    '--cache=local',
    '--hostname=http://127.0.0.1:' + port,
    '--import-realm',
    '--log-level=WARN',
  ];
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(SystemRoot|WINDIR|PATH|TEMP|TMP|APPDATA|LOCALAPPDATA|USERPROFILE|ProgramFiles|CommonProgramFiles)$/i.test(
        k
      )
    )
  );
  let child,
    output = '';
  const launch = (built = false) => {
    child = spawn(java, [...(built ? ['-Dkc.config.built=true'] : []), ...opts], {
      cwd: dir,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (x) => {
        output = (output + x).slice(-4500);
      });
  };
  const kill = () => {
    if (child?.pid && child.exitCode === null && !child.killed) child.kill();
  };
  const close = async () => {
    process.off('exit', kill);
    if (!child?.pid || child.exitCode !== null || child.killed) return;
    const done = once(child, 'close').catch(() => {});
    kill();
    await done;
  };
  process.once('exit', kill);
  try {
    launch();
    await once(child, 'spawn');
    const deadline = Date.now() + 135000;
    let rebuilt = false;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        if (!rebuilt && child.exitCode === 10) {
          launch(true);
          await once(child, 'spawn');
          rebuilt = true;
          continue;
        }
        break;
      }
      const response = await fetch(issuer + '/.well-known/openid-configuration', {
        redirect: 'error',
        signal: AbortSignal.timeout(2000),
      }).catch(() => null);
      if (response?.ok && (await response.json()).issuer === issuer)
        return { issuer, clientId, clientSecret, people, close };
      await wait(400);
    }
    throw Error(
      'Keycloak lab did not start. Exit ' +
        child.exitCode +
        ' ' +
        output.replace(/[A-Za-z0-9_-]{22,}/g, '[redacted]').slice(-980)
    );
  } catch (e) {
    await close();
    throw e;
  }
}
if (process.argv.includes('--setup')) await runPython(['scripts/idp-assets.py', folder]);
