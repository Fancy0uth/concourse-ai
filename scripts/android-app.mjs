import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, mkdir, rm, copyFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { zipSync, unzipSync } from 'fflate';
import { setupKit } from './setup-hosts.mjs';
import { project } from './runtime.mjs';

const site = process.env.LIVEX_MOBILE_ORIGIN || 'http://127.0.0.1:3211';
const origin = new URL(site);
if (
  origin.origin !== site ||
  !(origin.protocol === 'https:' || site === 'http://127.0.0.1:3211') ||
  !/^[a-z0-9.-]+$/.test(origin.hostname)
)
  throw Error('请使用 HTTPS 站点来源。');
const kit = await setupKit('android-kit');
const src = join(project, 'scripts/hosts/android');
const bin = join(kit, 'jdk/jdk-17.0.21.1+2/bin');
const platform = join(kit, 'android.jar'),
  signer = join(kit, 'apksig.jar');
const work = await mkdtemp(join(kit, 'build-'));
const resultDir = join(kit, 'app');
const file = 'LiveX-Guest-test.apk';
const aapt = join(kit, 'aapt2/aapt2.exe');
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    /^(path|comspec|pathext|temp|tmp|systemroot|windir|systemdrive|userprofile|home|programfiles|appdata|localappdata)$/i.test(
      key
    )
  )
);
function run(cmd, args, quiet = false, extra = {}) {
  const task = spawnSync(cmd === aapt ? aapt : join(bin, cmd + '.exe'), args, {
    cwd: work,
    encoding: 'utf8',
    windowsHide: true,
    env: { ...env, ...extra },
  });
  if (task.status !== 0) throw Error((task.error?.message || '') + task.stdout + task.stderr);
  if (!quiet && task.stdout.trim()) console.log(task.stdout.trim());
  return task.stdout;
}

// Reuse the Java transport included in the APK. The desktop host does not
// emulate Android's WebView, lifecycle or media permissions.
async function workspaceCheck() {
  const { lab, endpointMap } = await import('./m4-lab-kit.mjs');
  const fixture = await lab();
  try {
    const owner = fixture.client();
    await owner.request('trial', {});
    const { app, web } = endpointMap(await owner.request('studio'));
    const config = async (endpoint) => {
      try {
        const { stdout } = await promisify(execFile)(
          join(bin, 'java.exe'),
          ['-cp', 'classes', 'ai.livekit.guestdemo.HostTest', fixture.origin, endpoint.token],
          { cwd: work, env, windowsHide: true, timeout: 15000, encoding: 'utf8' }
        );
        return JSON.parse(stdout);
      } catch {
        throw Error('Java host could not read the isolated workspace configuration.');
      }
    };
    const opened = await config(app);
    assert.equal(opened.channel, 'app');
    assert.equal(opened.generation, app.generation);
    assert.equal((await config(web)).channel, 'web');
    await owner.request('channels/app/offline', { generation: app.generation });
    assert.equal(await config(app), null);
    console.log('JDK transport read the published App and Web channels, then rejected the offline App.');
    return { app: true, webDistinct: true, withdrawn: true };
  } finally {
    await fixture.close();
  }
}
try {
  await mkdir(join(work, 'classes'));
  const java = ['-encoding', 'UTF-8', '-d', 'classes'];
  const policy = join(src, 'src/AppLink.java');
  await writeFile(
    join(work, 'BuildSite.java'),
    'package ai.livekit.guestdemo; final class BuildSite{static final String ORIGIN="' + site + '";}'
  );
  run('javac', [
    ...java,
    '--release',
    '8',
    '-classpath',
    platform,
    policy,
    join(src, 'src/GuestActivity.java'),
    'BuildSite.java',
  ]);
  run('jar', ['cf', 'input.jar', '-C', 'classes', '.']);
  run('javac', [
    ...java,
    '-classpath',
    signer + ';classes',
    join(src, 'SignTestBuild.java'),
    join(src, 'HostTest.java'),
  ]);
  run('java', ['-cp', 'classes', 'ai.livekit.guestdemo.HostTest']);
  const workspace = process.argv.includes('--workspace') ? await workspaceCheck() : undefined;
  run('java', [
    '-classpath',
    join(kit, 'r8.jar'),
    'com.android.tools.r8.D8',
    '--min-api',
    '28',
    '--lib',
    platform,
    '--output',
    'dex.zip',
    'input.jar',
  ]);
  run(aapt, ['compile', '--dir', join(src, 'res'), '-o', 'resources.zip']);
  run(aapt, [
    'link',
    '--manifest',
    join(src, 'AndroidManifest.xml'),
    '-I',
    platform,
    '-o',
    'base.apk',
    'resources.zip',
  ]);
  const base = unzipSync(await readFile(join(work, 'base.apk')));
  const dex = unzipSync(await readFile(join(work, 'dex.zip')));
  assert(dex['classes.dex'] && base['resources.arsc'] && base['AndroidManifest.xml']);
  const raw = base['resources.arsc'];
  delete base['resources.arsc'];
  // First ZIP member starts on a four-byte boundary (30 + 14).
  const bundle = zipSync({ 'resources.arsc': [raw, { level: 0 }], ...base, ...dex });
  await writeFile(join(work, 'test.apk'), bundle);
  const sign = { LIVEX_TEST_SIGN: randomBytes(32).toString('hex') };
  run(
    'keytool',
    [
      '-genkeypair',
      '-keystore',
      'ephemeral.p12',
      '-alias',
      'preview',
      '-storetype',
      'PKCS12',
      '-storepass:env',
      'LIVEX_TEST_SIGN',
      '-keyalg',
      'RSA',
      '-keysize',
      '2048',
      '-validity',
      '90',
      '-dname',
      'CN=Local test only',
    ],
    false,
    sign
  );
  run('java', ['-cp', signer + ';classes', 'SignTestBuild', 'ephemeral.p12', 'test.apk', file], false, sign);
  const report = run(aapt, ['dump', 'badging', file], true);
  console.log(
    report
      .split('\n')
      .filter((row) => /sdk|launchable|permission|package:/i.test(row))
      .join('\n')
  );
  for (const part of [
    "package: name='ai.livekit.guestdemo'",
    "launchable-activity: name='ai.livekit.guestdemo.GuestActivity'",
    "minSdkVersion:'28'",
    "targetSdkVersion:'35'",
    'android.permission.RECORD_AUDIO',
    'android.permission.CAMERA',
  ])
    assert(report.includes(part), part);
  const bytes = await readFile(join(work, file));
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  assert.equal(bytes.readUInt16LE(8), 0);
  assert.equal((30 + bytes.readUInt16LE(26) + bytes.readUInt16LE(28)) % 4, 0);
  assert(bytes.subarray(30, 44).equals(Buffer.from('resources.arsc')));
  const sha = createHash('sha256').update(bytes).digest('hex');
  const summary = {
    file,
    sha256: sha,
    bytes: bytes.length,
    minimum: 28,
    target: 35,
    signed: true,
    verified: true,
    transportTest: true,
    workspace,
    installed: false,
    origin: site === 'http://127.0.0.1:3211' ? 'loopback' : 'https',
  };
  await mkdir(resultDir, { recursive: true });
  await copyFile(join(work, file), join(resultDir, file));
  await writeFile(join(resultDir, 'apk.json'), JSON.stringify(summary, null, 2));
  if (process.env.LIVEX_EVIDENCE) {
    const out = resolve(process.env.LIVEX_EVIDENCE);
    await mkdir(out, { recursive: true });
    await writeFile(join(out, 'apk.json'), JSON.stringify(summary, null, 2));
  }
  console.log('Android test APK', join(resultDir, file), sha);
} finally {
  if (dirname(work) === kit && basename(work).startsWith('build-'))
    await rm(work, { recursive: true, force: true, maxRetries: 4 });
}
