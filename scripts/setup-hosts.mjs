import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { join, resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { runtime } from './runtime.mjs';

const android = 'https://dl.google.com/dl/android/maven2/com/android/tools/';
const kits = {
  'android-kit': [
    [
      'jdk.zip',
      'eafba0944f777abdc74d5aad16049c9b5a1275b6ce99e2939ba9f7f3e6f08c87',
      'https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21.1%2B2/OpenJDK17U-jdk_x64_windows_hotspot_17.0.21.1_2.zip',
      'jdk',
    ],
    [
      'aapt2.jar',
      '5dc730c3dc454b76d779a46036c06fd9c874039a31e22214434ecdbe64c3300a',
      android + 'build/aapt2/8.13.2-14304508/aapt2-8.13.2-14304508-windows.jar',
      'aapt2',
    ],
    [
      'r8.jar',
      '0d4f2f68c4fcbc9434eff122f41feb6fb1d98efd2faa530cec1abacab1cea03d',
      android + 'r8/8.13.25/r8-8.13.25.jar',
    ],
    [
      'apksig.jar',
      'c070ed1394629d74641aa0906f60b2ffa1ee77e6366a1f93437f59717b1aeb89',
      android + 'build/apksig/8.13.2/apksig-8.13.2.jar',
    ],
    [
      'android.jar',
      'ee568219aa3754977207a8fd849fdbf3a299658dd26dd0907d39ca830587f8aa',
      'https://android.googlesource.com/platform/prebuilts/sdk/+/refs/heads/main/35/public/android.jar?format=TEXT',
    ],
  ],
  'wp-lab': [
    [
      'php.zip',
      'ed349675f2a8d34dd19867285465ee594e24157c4969c1fe7538366892f0eaa6',
      'https://windows.php.net/downloads/releases/php-8.4.29-nts-Win32-vs17-x64.zip',
      'php',
    ],
    [
      'core.zip',
      '1c2cc8b25bf47aedc0bf5efcdd3188280cadab326ef40f2f90f84940517889a7',
      'https://downloads.wordpress.org/release/wordpress-7.2.zip',
      'core',
    ],
    [
      'sqlite.zip',
      '931fb6767b8296e69eb6e681725f4b194cc7faabb9b0976150553d14277bf798',
      'https://downloads.wordpress.org/plugin/sqlite-database-integration.3.2.1.zip',
      'sqlite',
    ],
  ],
};
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
export async function setupKit(name, verify = true) {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !Object.hasOwn(kits, name))
    throw Error('请选择 Windows x64 的 android-kit 或 wp-lab。');
  const folder = join(runtime, name);
  await mkdir(folder, { recursive: true });
  for (const [file, sha, url, directory] of kits[name]) {
    const path = join(folder, file);
    if (!existsSync(path) && !verify) {
      const part = path + '.fetch';
      const result = spawnSync(
        'curl.exe',
        [
          '--proto',
          '=https',
          '--proto-redir',
          '=https',
          '--fail',
          '--location',
          '--retry',
          '2',
          '--max-time',
          '900',
          '--max-filesize',
          '245000000',
          '--output',
          part,
          url,
        ],
        { windowsHide: true, stdio: 'inherit' }
      );
      if (result.status !== 0) throw Error('无法获取 ' + file);
      if (file === 'android.jar') await writeFile(part, Buffer.from(await readFile(part, 'ascii'), 'base64'));
      if (hash(await readFile(part)) !== sha) throw Error('文件摘要不符 ' + file);
      await rename(part, path);
    }
    if (!existsSync(path)) throw Error('缺少 ' + file + '，请先安装外置测试依赖。');
    const bytes = await readFile(path);
    if (hash(bytes) !== sha) throw Error('文件摘要不符 ' + file);
    let count = 0;
    if (directory) {
      const root = join(folder, directory);
      const files = unzipSync(bytes);
      for (const [entry, content] of Object.entries(files)) {
        const clean = entry.replaceAll('\\', '/');
        if (clean.endsWith('/')) continue;
        const dest = resolve(root, clean);
        if (!dest.startsWith(root + sep) || clean.includes(':') || clean.split('/').includes('..'))
          throw Error('归档路径无效。');
        if (!existsSync(dest) && !verify) {
          await mkdir(dirname(dest), { recursive: true });
          await writeFile(dest, content, { flag: 'wx' });
        }
        if (!existsSync(dest) || !(await readFile(dest)).equals(content))
          throw Error('解压后文件不一致 ' + entry);
        count++;
      }
    }
    console.log('[host]', file, 'SHA-256 OK', count ? count + ' files compared' : '');
  }
  return folder;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await setupKit(process.argv[2], process.argv.includes('--verify'));
