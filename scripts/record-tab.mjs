// These functions are used only with headless test tabs and a synthetic microphone.
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

export function setup() {
  const audio = new AudioContext({ sampleRate: 48000 });
  const mic = audio.createMediaStreamDestination();
  const mix = audio.createMediaStreamDestination();
  const recorder = new MediaRecorder(mix.stream, {
    mimeType: 'audio/webm;codecs=opus',
    audioBitsPerSecond: 128000,
  });
  const parts = [];
  recorder.ondataavailable = (e) => parts.push(e.data);
  const stopped = new Promise((resolve) => {
    recorder.onstop = resolve;
  });
  const constant = audio.createConstantSource();
  constant.offset.value = 0.000001;
  constant.connect(mic);
  constant.connect(mix);
  constant.start();
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    if (!constraints.audio || constraints.video) throw Error('Test microphone only');
    return mic.stream;
  };
  const nodes = [];
  const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject');
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    ...src,
    set(stream) {
      src.set.call(this, stream);
      if (this.tagName !== 'AUDIO' || !stream?.getAudioTracks().length) return;
      const input = audio.createMediaStreamSource(stream);
      const gain = audio.createGain();
      input.connect(gain).connect(mix);
      const sync = () => {
        gain.gain.value = this.paused || this.muted ? 0 : this.volume;
      };
      for (const e of ['play', 'playing', 'pause', 'volumechange', 'emptied']) this.addEventListener(e, sync);
      sync();
      nodes.push(input, gain);
    },
  });
  window.capture = {
    async start() {
      await audio.resume();
      const start = Date.now();
      recorder.start(500);
      return start;
    },
    async say(name) {
      const file = await fetch('/virtual-voice/' + name + '.wav');
      const player = audio.createBufferSource();
      player.buffer = await audio.decodeAudioData(await file.arrayBuffer());
      player.connect(mic);
      player.connect(mix);
      player.start();
      nodes.push(player);
    },
    async stop() {
      recorder.stop();
      await stopped;
      const data = new Uint8Array(await new Blob(parts).arrayBuffer());
      let result = '';
      for (let i = 0; i < data.length; i += 16384) result += String.fromCharCode(...data.subarray(i, i + 16384));
      return btoa(result);
    },
  };
}

export async function startCapture(page, dir, { workspace = false } = {}) {
  const channel = await page.context().newCDPSession(page);
  const frames = [],
    writes = [],
    turns = [],
    captured = new Set();
  channel.on('Page.screencastFrame', ({ sessionId, data, metadata }) => {
    void channel.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    const stamp = Math.round(metadata.timestamp * 1000);
    const slot = Math.floor(stamp / 16);
    if (captured.has(slot)) return;
    captured.add(slot);
    const id = frames.length;
    frames.push(stamp);
    writes.push(writeFile(join(dir, id + '.jpg'), Buffer.from(data, 'base64')));
  });
  const start = await page.evaluate(() => window.capture.start());
  await channel.send('Page.startScreencast', { format: 'jpeg', quality: 90, everyNthFrame: 1 });
  async function finish() {
    await channel.send('Page.stopScreencast');
    const audio = await page.evaluate(() => window.capture.stop());
    await Promise.all(writes);
    assert.ok(frames.length > 100);
    assert.ok(Math.abs(Math.min(...frames) - start) < 1000, 'Unexpected frame clock');
    await writeFile(join(dir, 'mix.webm'), Buffer.from(audio, 'base64'));
    await writeFile(join(dir, 'frames.json'), JSON.stringify({ start, frames, turns, workspace }));
  }
  return { start, turns, finish };
}
