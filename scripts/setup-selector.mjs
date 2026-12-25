import { existsSync } from 'node:fs';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { unzipSync } from 'fflate';
import { config, vulkan, checkSelector, verified } from './selector.mjs';
import { runtime } from './runtime.mjs';

async function take(path, spec) {
  await mkdir(dirname(path), { recursive: true });
  if (await verified(path, spec)) return;
  if (existsSync(path)) throw Error('已有文件与清单不符，请核对并另外保存旧版本。');
  const part = path + '.download';
  for (const url of spec.urls || [spec.url]) {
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
        '2100',
        '--max-filesize',
        String(spec.bytes),
        '--output',
        part,
        url,
      ],
      { windowsHide: true, stdio: 'inherit' }
    );
    if (result.status === 0 && (await verified(part, spec))) {
      await rename(part, path);
      return;
    }
  }
  throw Error('下载或摘要检查未通过。请核对网络及版本清单。');
}
if (process.platform !== 'win32' || process.arch !== 'x64')
  throw Error('当前锁定的本地语义运行时适用于 Windows x64。');
const gpu = process.argv.includes('--vulkan');
const backend = gpu ? vulkan : config.engine;
if (!process.argv.includes('--verify')) {
  const bin = join(runtime, backend.path);
  const zip = join(bin, gpu ? 'win-vulkan-x64.zip' : 'win-cpu-x64.zip');
  await take(zip, backend);
  if (!existsSync(join(bin, 'llama-server.exe'))) {
    const files = unzipSync(new Uint8Array(await readFile(zip)));
    for (const [name, data] of Object.entries(files)) {
      if (!/^([\w+.-]+\.dll|llama-server\.exe|LICENSE[\w+.-]*)$/i.test(name)) continue;
      await writeFile(join(bin, name), data, { flag: 'wx' });
    }
  }
  await take(join(runtime, config.file), config);
}
await checkSelector(config, backend);
console.log('[M4] 已核对 Qwen3-1.7B Q8_0 和 llama.cpp Windows ' + (gpu ? 'Vulkan' : 'CPU') + ' 的完整性。');
