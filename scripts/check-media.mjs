// Keep a single inference process warm across isolated HTTP / browser runs.
const names = new Set(process.argv.slice(2).filter(v => !v.startsWith('--')));
const valid = ['knowledge', 'rtc', 'ui', 'experiences', 'devices', 'conversation'];
for (const name of names) if (!valid.includes(name)) throw Error('Unknown suite: ' + name);
if (process.env.LIVEX_EVIDENCE) {
  const { mkdir } = await import('node:fs/promises');
  await mkdir(process.env.LIVEX_EVIDENCE, { recursive: true });
}
const run = name => !names.size || names.has(name);
for (const flag of ['--live']) if (!process.argv.includes(flag)) process.argv.push(flag);
if (run('knowledge')) await import('./check-knowledge.mjs');
if (run('rtc')) {
  const { alsoTestLam } = await import('./check-webrtc.mjs');
  if (alsoTestLam) {
    process.argv.push('--lam');
    await import('./check-webrtc.mjs?lam');
    process.argv.pop();
  }
}
if (run('ui')) await import('./check-live-ui.mjs');
if (run('experiences')) await import('./check-experiences.mjs');
if (run('devices')) await import('./check-devices.mjs');
if (run('conversation')) await import('./check-conversation.mjs');
