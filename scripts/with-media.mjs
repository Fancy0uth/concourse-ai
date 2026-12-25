import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { project, python, runtime } from './runtime.mjs';

const pilot = process.argv[2] === '--demo' ? await import('./pilot.mjs') : null;
const workspace = process.argv[2] === '--workspace';
const workspaceTest = [
  'scripts/check-m4-live.mjs',
  'scripts/check-m4-webview.mjs',
  'scripts/check-m4-weak.mjs',
  'scripts/check-m4-video.mjs',
  'scripts/check-m4-guides.mjs',
  'scripts/check-m4-looks.mjs',
  'scripts/check-m4-voices.mjs',
  'scripts/check-m4-languages.mjs',
  'scripts/check-m4-turn.mjs',
  'scripts/check-m4-spoken-routes.mjs',
].includes(process.argv[2]);
if (workspace || workspaceTest) process.env.LIVEX_ENGINE ||= 'lam_audio';
if (pilot) await pilot.configure(process.argv.includes('--stop'));
if (!existsSync(python)) {
  console.error('请先按 README 配置本地推理环境，或用 npm start 启动文字版。');
  process.exit(1);
}
const key = randomBytes(32).toString('base64url');
const instrument =
  (process.argv.includes('--record') || process.argv.includes('--bench')) &&
  [
    'scripts/check-webrtc.mjs',
    'scripts/check-media.mjs',
    'scripts/check-conversation.mjs',
    'scripts/check-m4-live.mjs',
  ].includes(process.argv[2]);
const modelEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) =>
    /^(?:PATH|TEMP|TMP|SystemRoot|WINDIR|SystemDrive|APPDATA|LOCALAPPDATA|USERPROFILE|HOME|ProgramFiles(?:\(x86\))?|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|CUDA_PATH|CUDA_VISIBLE_DEVICES|CUDA_MODULE_LOADING|LIVEX_(?:AUDIO_ONLY|ASR_CONTEXT|ASR_REVIEW|EARLY_ASR|LOCAL_AUDIO|TTS_DEVICE|TTS_TUNING|LITE_REPO|DEVICE|ENGINE)|PYTHONDONTWRITEBYTECODE|OMP_NUM_THREADS|LANG)$/i.test(
      name
    )
  )
);
const child = spawn(python, ['-u', instrument ? 'scripts/measure-media.py' : 'media/service.py'], {
  cwd: project,
  windowsHide: true,
  stdio: ['pipe', 'pipe', 'inherit'],
  env: {
    ...(workspace || workspaceTest ? modelEnv : process.env),
    LIVEX_VOICE_PACK: (workspace || workspaceTest) && process.env.LIVEX_VOICE_PACK !== '0' ? '1' : '0',
    LIVEX_MEDIA_KEY: key,
    LIVEX_RUNTIME: runtime,
    PYTHONUTF8: '1',
    HF_HUB_OFFLINE: '1',
    TOKENIZERS_PARALLELISM: 'false',
  },
});
let started = false;
const script = pilot ? undefined : process.argv[2];
let mediaPort;
let closing = false;
function cleanup() {
  closing = true;
  child.stdin.end();
}
if (!workspace)
  for (const signal of ['SIGTERM', 'SIGINT'])
    process.once(signal, () => {
      cleanup();
      process.exit(0);
    });
process.once('exit', cleanup);
child.once('error', () => {
  console.error('[LiveX] 本地推理进程启动失败。');
  process.exitCode = 1;
});
child.once('exit', (code) => {
  if (!closing) {
    console.warn('[LiveX] 推理进程已退出。文字与关键词检索仍可用。', code);
    if (!started) process.exitCode = 1;
  }
});
const input = createInterface({ input: child.stdout });
input.on('line', async (line) => {
  if (line.startsWith('LIVEX_MEDIA ')) {
    mediaPort = Number(line.split(' ')[1]);
    return;
  }
  if (line !== 'LIVEX_READY') {
    console.log('[推理]', line);
    return;
  }
  if (started || !mediaPort) return;
  started = true;
  Object.assign(process.env, {
    LIVEX_MEDIA_KEY: key,
    LIVEX_MEDIA_PORT: String(mediaPort),
    LIVEX_RUNTIME: runtime,
  });
  try {
    if (workspace) {
      const { enterprise } = await import('./enterprise.mjs');
      await enterprise(cleanup);
      return;
    }
    if (!script) {
      const { server } = await import('../server/index.mjs');
      if (pilot) await pilot.prepare(server);
      return;
    }
    if (!/^scripts\/check-[a-z0-9-]+\.mjs$/.test(script)) throw Error('Expected local check script');
    process.argv.splice(1, 1);
    await import('../' + script);
    cleanup();
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
    cleanup();
  }
});
