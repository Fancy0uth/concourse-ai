import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { project, runtime } from './runtime.mjs';

const dir = join(runtime, 'webview');
const build = join(dir, 'app');
const binary = join(build, 'LiveX.App.exe');
const marker = join(build, 'build.sha256');
const source = join(project, 'scripts', 'webview');
const files = ['LiveX.App.csproj', 'packages.lock.json', 'Program.cs', 'NuGet.Config'];
// Connector secrets may use deployment-specific names. An allowlist is safer
// than trying to identify every provider's credential by prefix.
const hostEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([name]) =>
      /^(?:PATH|PATHEXT|COMSPEC|TEMP|TMP|SystemRoot|WINDIR|SystemDrive|APPDATA|LOCALAPPDATA|USERPROFILE|HOME|HOMEDRIVE|HOMEPATH|ProgramData|ALLUSERSPROFILE|CommonProgramFiles(?:\(x86\))?|ProgramFiles(?:\(x86\))?|ProgramW6432|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|DOTNET_ROOT(?:_X64)?|LANG)$/i.test(
        name
      )
    )
  );

export function buildApp(force = false) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('独立 App 宿主需要 Windows x64。');
  const id = files
    .reduce((h, file) => h.update(readFileSync(join(source, file))), createHash('sha256'))
    .digest('hex');
  if (!force && existsSync(binary) && existsSync(marker) && readFileSync(marker, 'utf8') === id) return binary;
  const env = {
    ...hostEnv(),
    DOTNET_CLI_HOME: join(dir, 'cli'),
    NUGET_PACKAGES: join(dir, 'packages'),
    NUGET_HTTP_CACHE_PATH: join(dir, 'cache'),
    DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DOTNET_NOLOGO: '1',
  };
  const dotnet = (command, args) => {
    const result = spawnSync(
      'dotnet',
      [command, 'LiveX.App.csproj', '-p:BaseIntermediateOutputPath=' + join(dir, 'obj') + '/', ...args],
      { cwd: source, stdio: 'inherit', windowsHide: true, env, timeout: 180000 }
    );
    if (result.error || result.status !== 0) throw Error('请安装 .NET 10 SDK 并确认能够从 NuGet 恢复锁定版本。');
  };
  dotnet('restore', ['--configfile', 'NuGet.Config', '--locked-mode']);
  dotnet('build', ['--no-restore', '-c', 'Release', '-p:UseSharedCompilation=false', '--output', build]);
  writeFileSync(marker, id);
  return binary;
}

export async function launch(url, { probe = false, live = false, verify } = {}) {
  if (!/^https?:\/\/[^/?#@]+\/p\/[\w-]{24}$/.test(url || '')) throw Error('请传入工作台的 App 内嵌页完整地址。');
  const parsed = new URL(url);
  if ((parsed.protocol !== 'https:' || probe) && parsed.hostname !== '127.0.0.1')
    throw Error('仅支持本机回环或 HTTPS。');
  const exe = buildApp();
  const base = resolve(tmpdir());
  const temp = await mkdtemp(join(base, 'livex-app-'));
  if (dirname(resolve(temp)) !== base || !basename(temp).startsWith('livex-app-'))
    throw Error('临时目录校验失败。');
  try {
    // A new profile per launch keeps the OS browser, staff login and previous
    // visitor separate. Nothing in the host needs database or connector keys.
    const env = hostEnv();
    const proc = spawn(exe, [parsed.href, temp, ...(probe ? [live ? '--probe-live' : '--probe'] : [])], {
      env,
      windowsHide: true,
      stdio: ['ignore', probe ? 'pipe' : 'inherit', 'inherit'],
      timeout: probe ? 115000 : 0,
    });
    const end = once(proc, 'close');
    try {
      if (verify) await verify(proc, temp);
      const [code] = await end;
      if (code !== 0) throw Error('原生窗口未完成运行。请检查 WebView2 运行时、服务状态和链接类型。');
    } finally {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill();
      await end.catch(() => {});
    }
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 12, retryDelay: 350 });
  }
}
if (fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  if (process.argv[2] === '--build') buildApp(true);
  else await launch(process.argv[2]);
}
