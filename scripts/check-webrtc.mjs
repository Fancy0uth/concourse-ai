import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { chrome, runPython, testServer, runtime } from './test-server.mjs';

const app = await testServer();
export let alsoTestLam = false;
let browser;
try {
  await app.start();
  const status = await app.api('media/status');
  console.log('Service', status);
  assert.equal(status.speech, true);
  if (!process.argv.includes('--audio')) assert.equal(status.video, true);
  if (status.translation) {
    for (const text of ['咖啡店在哪里？', 'Where is the nearest airport?']) {
      const result = await app.api('media/translate', { text, source: 'auto' });
      console.log('Translation', result);
      assert.match(result.text, result.source === 'zh' ? /coffee|cafe/i : /机场/);
    }
  }
  const file = join(app.dir, 'voice.wav');
  await runPython(['-c', 'import sys;sys.path.insert(0,sys.argv[1]);from pathlib import Path;from speech import Speech;import soundfile as sf;s=Speech(Path("models"));sf.write(sys.argv[2],s.synthesize("请问咖啡店在哪里？"),16000)', join(process.cwd(), 'media'), file], runtime);
  browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  page.on('console', msg => console.log('RTC', msg.text().slice(0, 180)));
  page.on('pageerror', err => console.error('Browser', err.message));
  await page.route('**/test-client', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<body><video autoplay playsinline muted width="480"></video></body>' }));
  await page.route('**/voice.wav', r => r.fulfill({ path: file, contentType: 'audio/wav' }));
  await page.goto(app.base + '/test-client');
  const engine = process.argv.includes('--lam') ? 'lam_audio' : status.engines?.[0]?.id;
  alsoTestLam = engine !== 'lam_audio' && !!status.engines?.some(e => e.id === 'lam_audio');
  if (engine) assert.ok(status.engines.some(e => e.id === engine), 'Missing installed engine: ' + engine);
  const evidence = process.env.LIVEX_EVIDENCE;
  const record = !!evidence && process.argv.includes('--record') && status.video;
  const summary = await page.evaluate(async ({ withVideo, engine, record, videoBufferMs }) => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    async function until(test, detail, max = 15000) {
      const start = performance.now();
      while (!test()) {
        if (performance.now() - start > max) throw new Error('Timeout ' + detail);
        await sleep(10);
      }
    }
    const context = new AudioContext({ sampleRate: 48000 });
    await context.resume();
    const fixture = await context.decodeAudioData(await (await fetch('/voice.wav')).arrayBuffer());
    const mic = context.createMediaStreamDestination();
    const pc = new RTCPeerConnection({ iceServers: [] });
    pc.onconnectionstatechange = () => console.log('PC', pc.connectionState);
    pc.oniceconnectionstatechange = () => console.log('ICE', pc.iceConnectionState);
    const remote = document.querySelector('video');
    const received = new MediaStream();
    const analyzer = context.createAnalyser();
    analyzer.fftSize = 512;
    const waveform = new Float32Array(analyzer.fftSize);
    const volume = () => {
      analyzer.getFloatTimeDomainData(waveform);
      return Math.max(...waveform.map(Math.abs));
    };
    let source;
    pc.ontrack = e => {
      if (e.track.kind === 'video' && 'jitterBufferTarget' in e.receiver) {
        e.receiver.jitterBufferTarget = videoBufferMs;
        console.log('video buffer', e.receiver.jitterBufferTarget);
      }
      received.addTrack(e.track);
      console.log('received', e.track.kind);
      const stream = new MediaStream([e.track]);
      if (e.track.kind === 'video') remote.srcObject = stream;
      else {
        const playback = new Audio();
        playback.srcObject = stream;
        playback.muted = true;
        playback.play();
        source = context.createMediaStreamSource(stream);
        source.connect(analyzer);
      }
    };
    pc.addTrack(mic.stream.getAudioTracks()[0], mic.stream);
    if (withVideo) pc.addTransceiver('video', { direction: 'recvonly' });
    const channel = pc.createDataChannel('livex');
    const messages = [];
    const traces = window.traces = { audio: [], video: [] };
    channel.onmessage = event => {
      const m = JSON.parse(event.data);
      if (m.type === 'measurement') { traces[m.track].push([m.timeMs, m.value]); return; }
      console.log(m.type, m.reason || m.text || m.firstPacketMs || '');
      messages.push({ ...m, time: performance.now() });
    };
    const send = payload => channel.send(JSON.stringify(payload));
    const started = performance.now();
    await pc.setLocalDescription(await pc.createOffer());
    await until(() => pc.iceGatheringState === 'complete', 'ICE gathering');
    const post = async (name, body) => fetch('/api/media/' + name, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const r = await post('offer', { sdp: pc.localDescription.sdp, engine });
    if (!r.ok) throw new Error('Offer failed ' + r.status);
    const answer = await r.json();
    if (withVideo && answer.engine !== engine) throw Error('Unexpected engine');
    await pc.setRemoteDescription(answer);
    await until(() => channel.readyState === 'open', 'data channel');
    if (withVideo) await until(() => remote.videoWidth > 0 && remote.currentTime > 0, 'video frame');
    const firstFrameMs = Math.round(performance.now() - started);
    if (record) {
      const epoch = performance.now();
      const display = window.observed = { audio: [], video: [] };
      const audioTrace = context.createAnalyser();
      audioTrace.fftSize = 1024;
      source.connect(audioTrace);
      const waveform = new Float32Array(audioTrace.fftSize);
      const offset = audioTrace.fftSize * 1000 / context.sampleRate;
      const timer = setInterval(() => {
        audioTrace.getFloatTimeDomainData(waveform);
        let energy = 0;
        for (const x of waveform) energy += x*x;
        display.audio.push([performance.now() - epoch - offset, Math.sqrt(energy / waveform.length)]);
      }, 7);
      const stage = document.createElement('canvas');
      stage.width = 112;
      stage.height = 58;
      const pixels = stage.getContext('2d', { willReadFrequently: true });
      const face = engine === 'lam_audio' ? 330 : 264;
      let token;
      const observe = (_now, meta) => {
        pixels.drawImage(remote, 193, face-29, 112, 58, 0, 0, 112, 58);
        const rgba = pixels.getImageData(0, 0, 112, 58).data;
        let g = 0;
        for (let i=1; i<rgba.length; i+=4) g += rgba[i];
        display.video.push([meta.expectedDisplayTime - epoch, g / (112*58)]);
        token = remote.requestVideoFrameCallback(observe);
      };
      token = remote.requestVideoFrameCallback(observe);
      const chunks = [];
      const recorder = new MediaRecorder(received, { mimeType: 'video/webm;codecs=vp8,opus', videoBitsPerSecond: 2400000 });
      recorder.ondataavailable = e => chunks.push(e.data);
      const recorded = new Promise(resolve => { recorder.onstop = resolve; });
      recorder.start();
      send({ type: 'speak', turn: 'demo', text: '您好，欢迎来到二号航站楼。请问您想去哪个登机口？' });
      await until(() => messages.some(m => m.type === 'ended' && m.turn === 'demo'), 'recording', 30000);
      await sleep(430);
      recorder.stop();
      await recorded;
      clearInterval(timer);
      remote.cancelVideoFrameCallback(token);
      source.disconnect(audioTrace);
      window.clip = await new Promise(resolve => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result.split(',')[1]);
        reader.readAsDataURL(new Blob(chunks));
      });
    }
    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 620;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const samples = [];
    const sample = () => {
      ctx.drawImage(remote, 0, 0);
      const data = ctx.getImageData(180, 237, 140, 100).data;
      let count = 0;
      for (let i = 0; i < data.length; i += 4) count += data[i];
      samples.push(Math.round(count / 14000 * 100));
    };
    const start = performance.now();
    send({ type: 'speak', turn: 'manual', text: '欢迎来到旅客服务中心。咖啡店在右手边，前方还有休息室。' });
    await until(() => volume() > 0.012, 'decoded speech');
    const firstAudioMs = Math.round(performance.now() - start);
    for (let i = 0; i < 13; ++i) {
      if (withVideo) sample();
      await sleep(34);
    }
    const manualStart = performance.now();
    send({ type: 'interrupt' });
    await until(() => messages.some(m => m.reason === 'manual'), 'manual interrupt ack');
    let quietSince = null;
    await until(() => {
      if (volume() > 0.003) quietSince = null;
      else quietSince ??= performance.now();
      return quietSince && performance.now() - quietSince > 150;
    }, 'audio silence');
    const manualStopMs = Math.round(quietSince - manualStart);
    send({ type: 'mic', enabled: true });
    send({ type: 'speak', turn: 'vad', text: '这里是二号航站楼旅客服务中心，您可以查找登机口，查询门店商品和路线。' });
    await until(() => volume() > 0.012, 'second speech');
    await sleep(250);
    const voice = context.createBufferSource();
    voice.buffer = fixture;
    voice.connect(mic);
    const barge = performance.now();
    voice.start();
    await until(() => messages.some(m => m.reason === 'vad'), 'automatic interruption');
    const vadAckMs = Math.round(performance.now() - barge);
    await until(() => messages.some(m => m.type === 'transcript'), 'recognized mic input');
    const stats = [...(await pc.getStats()).values()].filter(e => e.type === 'inbound-rtp');
    const report = {
      engine: answer.engine, firstFrameMs, firstAudioMs, manualStopMs, vadAckMs,
      micText: messages.find(m => m.type === 'transcript')?.text,
      videoSamples: new Set(samples).size,
      tracks: stats.map(({ kind, framesDecoded, framesPerSecond, packetsReceived, packetsLost, frameWidth, frameHeight }) =>
        ({ kind, framesDecoded, framesPerSecond, packetsReceived, packetsLost, frameWidth, frameHeight })),
    };
    await post('close', { id: answer.id });
    pc.close();
    await context.close();
    return report;
  }, { withVideo: status.video, engine, record, videoBufferMs: status.videoBufferMs });
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    const name = join(evidence, (engine || 'audio') + '-rtc');
    if (record) {
      await writeFile(name + '.webm', Buffer.from(await page.evaluate(() => window.clip), 'base64'));
      await writeFile(name + '.trace', JSON.stringify(await page.evaluate(() => ({ ...window.traces, observed: window.observed }))));
      await runPython(['scripts/measure-sync.py', name]);
    }
    await writeFile(name + '.json', JSON.stringify(summary, null, 2));
  }
  console.log(JSON.stringify(summary, null, 2));
  if (status.video) assert.equal(summary.engine, engine, 'Unexpected renderer');
  assert.match(summary.micText, /咖啡/);
  assert.ok(summary.tracks.find(x => x.kind === 'audio').packetsReceived > 50);
  if (status.video) {
    assert.ok(summary.videoSamples > 4);
    assert.ok(summary.tracks.find(x => x.kind === 'video').framesDecoded > 15);
  }
} finally {
  await browser?.close();
  await app.close();
}
