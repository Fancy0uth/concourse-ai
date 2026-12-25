export function monitor() {
  // The only substituted browser resource is the test microphone. Everything
  // else passes through the shipped UI, PeerConnection and HTTP handlers.
  const state = (window.probe = { events: [], volumes: [], mutes: [], sent: [], frames: [] });
  state.pose = (turn) => {
    const marker = state.events.find((m) => m.type === 'pose_frame' && m.turn === turn);
    if (!marker) return;
    // Use the first presented frame at or after the marker, including
    // wraparound and dropped frames. Never infer display time from a packet.
    const frame = state.frames.find((f) => (f.rtp - marker.rtp) >>> 0 < 90000);
    if (frame) return { at: frame.at, skip: Math.round(((frame.rtp - marker.rtp) >>> 0) / 3000) };
  };
  const context = new AudioContext({ sampleRate: 48000 });
  const mic = context.createMediaStreamDestination();
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  const waveform = new Float32Array(analyser.fftSize);
  const nodes = [];
  const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject');
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    ...src,
    set(stream) {
      src.set.call(this, stream);
      if (this.tagName === 'VIDEO' && stream?.getVideoTracks().length) {
        const capture = (_now, meta) => {
          if (this.srcObject !== stream) return;
          state.frames.push({ at: meta.expectedDisplayTime, rtp: meta.rtpTimestamp });
          this.requestVideoFrameCallback(capture);
        };
        this.requestVideoFrameCallback(capture);
      }
      if (!stream || this.tagName !== 'AUDIO' || !stream.getAudioTracks().length) return;
      const input = context.createMediaStreamSource(stream);
      input.connect(analyser);
      nodes.push(input);
      state.playback = this;
      this.addEventListener('volumechange', () => {
        state.mutes.push({ muted: this.muted, at: performance.now() });
      });
    },
  });
  const create = RTCPeerConnection.prototype.createDataChannel;
  RTCPeerConnection.prototype.createDataChannel = function (...args) {
    const channel = create.apply(this, args);
    state.pc = this;
    channel.addEventListener('message', (event) =>
      state.events.push({ ...JSON.parse(event.data), at: performance.now() })
    );
    const send = channel.send.bind(channel);
    channel.send = (data) => {
      state.sent.push({ ...JSON.parse(data), at: performance.now() });
      return send(data);
    };
    return channel;
  };
  navigator.mediaDevices.getUserMedia = async (options) => {
    if (!options.audio || options.video) throw Error('Expected microphone only');
    state.constraints = options.audio;
    await context.resume();
    // Real permission grants return a fresh live track each time.
    return mic.stream.clone();
  };
  const feeder = context.createConstantSource();
  feeder.offset.value = 0.000001;
  feeder.connect(mic);
  feeder.start();
  setInterval(() => {
    if (!state.playback || state.playback.muted || state.playback.paused) return;
    analyser.getFloatTimeDomainData(waveform);
    let peak = 0;
    for (const value of waveform) peak = Math.max(peak, Math.abs(value));
    if (peak >= 0.012) state.volumes.push(performance.now());
  }, 6);
  state.say = async (name) => {
    const read = async (id) =>
      context.decodeAudioData(await (await fetch('/fixture/' + id + '.wav')).arrayBuffer());
    const audio = await read(name);
    // Clean and noisy fixtures share the exact same sample timeline. Use the
    // clean reference for both markers so noise cannot change the denominator.
    const reference = name.endsWith('-noise') ? await read(name.slice(0, -6)) : audio;
    const player = context.createBufferSource();
    player.buffer = audio;
    player.connect(mic);
    nodes.push(player);
    const start = performance.now();
    player.start();
    const data = reference.getChannelData(0);
    let last = data.length - 1,
      first = 0;
    const threshold = 0.012;
    while (last > 0 && Math.abs(data[last]) < threshold) last--;
    while (first < data.length && Math.abs(data[first]) < threshold) first++;
    return {
      start,
      onset: start + (first * 1000) / audio.sampleRate,
      end: start + (last * 1000) / audio.sampleRate,
    };
  };
}
