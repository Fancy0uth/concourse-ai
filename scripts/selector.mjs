import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, createReadStream, readFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { join } from 'node:path';
import { project, runtime } from './runtime.mjs';
import { freePort } from './workspace-postgres.mjs';
import { redact } from '../server/workspace/privacy.mjs';
import { translatePrompt, checkedTranslation } from '../server/interpreter.mjs';

const lock = JSON.parse(readFileSync(join(project, 'media/models.lock.json'), 'utf8'));
export const config = lock.selector;
export const vulkan = lock.vulkan;
export async function verified(path, spec) {
  if (!existsSync(path) || (await stat(path)).size !== spec.bytes) return false;
  const hash = createHash('sha256');
  for await (const part of createReadStream(path)) hash.update(part);
  return hash.digest('hex') === spec.sha256;
}
export async function checkSelector(spec = config, backend = config.engine) {
  const dir = join(runtime, backend.path);
  const exe = join(dir, 'llama-server.exe');
  if (!existsSync(exe) || !(await verified(join(runtime, spec.file), spec)))
    throw Error('本地语义匹配模型缺失或校验失败。');
  if (spec.license && !(await verified(join(runtime, 'models/hy-mt2', spec.license.path), spec.license)))
    throw Error('本地翻译模型许可文件缺失或校验失败。');
  const hash = createHash('sha256');
  for (const file of (await readdir(dir)).filter((x) => /\.dll$|^llama-server\.exe$/i.test(x)).sort()) {
    hash.update(file);
    for await (const part of createReadStream(join(dir, file))) hash.update(part);
  }
  if (hash.digest('hex') !== backend.binaries) throw Error('本地语义匹配程序校验失败。');
}

const promptText = (s, n) =>
  redact(String(s))
    .sanitized.replace(/[\p{Cc}<>|]/gu, ' ')
    .slice(0, n);
export function choicePrompt(text, rows) {
  const choices = [];
  const options = [];
  for (const row of rows.slice(0, 16)) {
    let name = promptText(row.title || row.label.split(' · ')[0], 10).replace(
      /[^A-Za-z0-9\u4e00-\u9fff]/g,
      ''
    );
    if (!name || choices.includes(name) || name === '无关') name = '项目' + (choices.length + 1);
    choices.push(name);
    const label = promptText(row.label, 45);
    options.push(label === name ? name : name + '：' + label.replace(name, '').replace(/^ · /, ''));
  }
  return {
    names: choices,
    messages: [
      {
        role: 'system',
        content:
          '你是商场服务员，顾客正在寻找某类商品或某个场所。请根据用途推测顾客需要什么，只回答最相关的选项名称。如果没有匹配项，回答无关。',
      },
      {
        role: 'user',
        content: '需求：' + promptText(text, 150) + '\n可选项目：\n' + options.join('\n') + '\n无关',
      },
    ],
    grammar: 'root ::= ' + [...choices, '无关'].map((x) => JSON.stringify(x)).join(' | '),
    temperature: 0,
    max_tokens: 18,
    seed: 42,
    stream: false,
    cache_prompt: false,
    chat_template_kwargs: { enable_thinking: false },
  };
}
export async function startSelector({ required = false, timeout = 4500, interpret = false } = {}) {
  const engine = process.env.LIVEX_INTERPRETER_ENGINE || 'qwen';
  if (interpret && !['hy', 'qwen'].includes(engine)) throw Error('未识别的翻译模型配置。');
  const spec = interpret ? (engine === 'hy' ? lock.fastInterpreter : lock.interpreter) : config;
  const device =
    (interpret ? process.env.LIVEX_INTERPRETER_DEVICE : process.env.LIVEX_SELECTOR_DEVICE) || 'cpu';
  if (!/^(?:cpu|Vulkan[0-9])$/.test(device)) throw Error('未识别的本地推理设备。');
  const gpu = device !== 'cpu';
  const backend = gpu ? vulkan : config.engine;
  const dir = join(runtime, backend.path);
  const exe = join(dir, 'llama-server.exe');
  const model = join(runtime, spec.file);
  if (!required && (!existsSync(exe) || !existsSync(model))) return null;
  await checkSelector(spec, backend);
  const port = await freePort(),
    base = 'http://127.0.0.1:' + port;
  const key = randomBytes(32).toString('hex');
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(SystemRoot|WINDIR|TEMP|TMP|PATH|NUMBER_OF_PROCESSORS)$/i.test(k)
    )
  );
  const child = spawn(
    exe,
    [
      '--model',
      model,
      '--alias',
      'local-selector',
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--threads',
      '6',
      '--threads-batch',
      '8',
      '--ctx-size',
      '2048',
      '--parallel',
      '1',
      ...(gpu ? ['--device', device, '--n-gpu-layers', 'all'] : ['--n-gpu-layers', '0']),
      '--reasoning',
      'off',
      '--no-cache-prompt',
      '--no-cache-idle-slots',
      '--cache-ram',
      '0',
      '--log-disable',
      '--no-ui',
      '--no-slots',
      '--no-ui-mcp-proxy',
    ],
    { cwd: dir, env: { ...env, LLAMA_API_KEY: key }, windowsHide: true, stdio: 'ignore' }
  );
  let stopped = false,
    busy = false,
    calls = 0,
    errors = 0;
  const alive = () => !stopped && child.exitCode === null && !child.killed;
  child.once('exit', () => {
    stopped = true;
  });
  child.once('error', () => {
    stopped = true;
  });
  const terminate = () => {
    if (alive()) child.kill();
  };
  process.once('exit', terminate);
  async function close() {
    process.off('exit', terminate);
    if (!alive()) return;
    const done = once(child, 'exit').catch(() => {});
    terminate();
    await done;
  }
  const headers = { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' };
  try {
    const limit = Date.now() + 90000;
    for (;;) {
      if (!alive() || Date.now() > limit) throw Error('本机语义服务启动失败。');
      const ok = await fetch(base + '/health', {
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(2500),
      })
        .then((r) => r.ok)
        .catch(() => false);
      if (ok) break;
      await wait(250);
    }
    const allowed = await fetch(base + '/v1/models', {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    });
    const denied = await fetch(base + '/v1/models', { redirect: 'error', signal: AbortSignal.timeout(3000) });
    if (!allowed.ok || denied.status !== 401) throw Error('本机推理服务的身份校验未通过。');
  } catch (e) {
    await close();
    throw e;
  }
  async function choose(text, rows) {
    if (!rows.length || busy || !alive()) return;
    busy = true;
    calls++;
    const begin = performance.now();
    try {
      const { names, ...prompt } = choicePrompt(text, rows);
      const res = await fetch(base + '/v1/chat/completions', {
        method: 'POST',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(timeout),
        body: JSON.stringify({ ...prompt, model: 'local-selector' }),
      });
      if (!res.ok) throw Error('model status ' + res.status);
      const value = await res.json();
      const letter = value.choices?.[0]?.message?.content?.trim();
      const i = names.indexOf(letter);
      if (i < 0 && letter !== '无关') throw Error('invalid model response');
      return {
        match: rows[i],
        ms: Math.round(performance.now() - begin),
        model: spec.name,
        tokens: value.usage?.prompt_tokens,
      };
    } catch (error) {
      errors++;
      if (required && process.env.LIVEX_SELECTOR_DIAGNOSTIC === '1')
        console.warn('selector', error.name, error.message.slice(0, 55));
    } finally {
      busy = false;
    }
  }
  async function translate(request) {
    if (busy || !alive()) return;
    busy = true;
    calls++;
    try {
      const res = await fetch(base + '/v1/chat/completions', {
        method: 'POST',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(11500),
        body: JSON.stringify({ ...translatePrompt(request, engine), model: 'local-selector' }),
      });
      if (!res.ok) throw Error('Translation unavailable');
      return { ...checkedTranslation(request, await res.json()), model: spec.name };
    } catch {
      errors++;
    } finally {
      busy = false;
    }
  }
  let warmupMs = 0;
  if (gpu) {
    // Compile shaders before advertising availability. No customer inputs or
    // shared prompts are retained. Report setup time apart from service calls.
    const start = performance.now();
    try {
      const warmup = interpret
        ? translatePrompt(
            { text: '欢迎光临。请将随身物品放在指定区域。', source: 'zh', target: 'ja' },
            engine
          )
        : choicePrompt('图书在哪里', [
            { title: '书店', label: '书店' },
            { title: '餐厅', label: '餐厅' },
          ]);
      const { names: _names, ...request } = warmup;
      const res = await fetch(base + '/v1/chat/completions', {
        method: 'POST',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify({ ...request, max_tokens: 4, model: 'local-selector' }),
      });
      if (!res.ok || !(await res.json()).choices?.length) throw Error('本机设备预热未通过。');
      warmupMs = Math.ceil(performance.now() - start);
    } catch (error) {
      await close();
      throw error;
    }
  }
  return {
    name: spec.name,
    warmupMs,
    device: gpu ? device : 'CPU',
    choose,
    translate,
    close,
    alive,
    stats: () => ({ calls, errors }),
  };
}
