import { publication } from './entry';
import { useCallback, useEffect, useRef, useState } from 'react';

export type SpeechLanguage = 'zh' | 'en' | 'ja' | 'ko';
export interface MediaStatus {
  relay?: boolean;
  languages?: SpeechLanguage[];
  interpret?: Array<'ja' | 'ko'>;
  video: boolean;
  speech: boolean;
  embeddings: boolean;
  translation: boolean;
  face: boolean;
  device?: string;
  engine?: string;
  ttsDevice?: string;
  englishAsr?: boolean;
  contextAsr?: boolean;
  reviewAsr?: boolean;
  videoBufferMs?: number;
  engines?: { id: string; name: string; device: string }[];
}

type State = 'idle' | 'connecting' | 'video' | 'audio' | 'offline';
type Options = {
  getSecret?: () => Promise<string>;
  interpreter?: boolean;
  reviewProducts?: boolean;
  reviewGates?: boolean;
  gateVoice?: 'zh' | 'en';
  onText: (text: string, lang: SpeechLanguage) => void;
  onInterrupt?: () => void;
  onActivity?: () => void;
};
type Connection = {
  key: string;
  id?: string;
  pc: RTCPeerConnection;
  channel: RTCDataChannel;
  sender: RTCRtpSender;
  audio: HTMLAudioElement;
  timer?: number;
  watchdog?: number;
  video: boolean;
  mic?: MediaStream;
};
const sleep = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms));
export async function mediaRequest<T>(path: string, key: string, data?: object): Promise<T> {
  const res = await fetch(publication + '/api/media/' + path, {
    method: data ? 'POST' : 'GET', cache: 'no-store', keepalive: path === 'close',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(path === 'offer' ? 15000 : 12500),
  });
  if (!res.ok) throw Error((await res.json().catch(() => ({}))).error || '暂时无法建立媒体连接。');
  return res.status === 204 ? undefined as T : res.json();
}

function send(conn: Connection | undefined, data: object) {
  if (conn?.channel.readyState === 'open') conn.channel.send(JSON.stringify(data));
}

function release(conn?: Connection) {
  if (!conn) return;
  window.clearInterval(conn.timer);
  window.clearTimeout(conn.watchdog);
  conn.mic?.getTracks().forEach(t => t.stop());
  conn.audio.pause();
  conn.audio.srcObject = null;
  conn.channel.close();
  conn.pc.close();
  if (conn.id) void mediaRequest('close', conn.key, { id: conn.id }).catch(() => {});
}

export function useLiveMedia(options: Options) {
  const callbacks = useRef(options);
  callbacks.current = options;
  const [status, setStatus] = useState<MediaStatus>();
  const [selection, selectEngine] = useState('');
  const engine = status?.engines?.find(e => e.id === selection) || status?.engines?.[0];
  const [mode, setMode] = useState<State>('idle');
  const [notice, setNotice] = useState('');
  const [mic, setMic] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [hearing, setHearing] = useState(false);
  const [stats, setStats] = useState({ frames: 0, fps: 0, firstMs: 0 });
  const video = useRef<HTMLVideoElement>(null);
  const current = useRef<Connection>();
  const opening = useRef<Promise<Connection | undefined>>();
  const epoch = useRef(0);
  const turn = useRef(0);
  const permission = useRef(0);
  const active = useRef(false);
  const [canPlay, setCanPlay] = useState(true);
  const [proposal, setProposal] = useState<{
    text: string; until: number; matched: string; options: string[]; bySound: boolean; sizeCheck: boolean;
  }>();
  const pending = useRef<typeof proposal>();
  const [productChoice, setProductChoice] = useState<{ card: NonNullable<typeof proposal>; name: string }>();
  const selected = useRef<typeof productChoice>();
  const [gateDraft, setGateDraft] = useState<{ text: string; until: number }>();
  const gate = useRef<typeof gateDraft>();
  const expires = useRef<number>();
  const gateAnnouncement = useRef<number>();
  const stopPlayback = useCallback(() => {
    gateAnnouncement.current = undefined;
    turn.current++;
    const conn = current.current;
    if (conn) {
      conn.audio.muted = true;
      window.clearTimeout(conn.watchdog);
      send(conn, { type: 'interrupt' });
    }
    setSpeaking(false);
  }, []);

  const clearProposal = useCallback(() => {
    if (gateAnnouncement.current === turn.current) stopPlayback();
    window.clearTimeout(expires.current);
    pending.current = undefined;
    selected.current = undefined;
    gate.current = undefined;
    setGateDraft(undefined);
    setProductChoice(undefined);
    setProposal(undefined);
  }, [stopPlayback]);

  function canReview(card: NonNullable<typeof proposal>) {
    return current.current?.mic && callbacks.current.reviewProducts && !interpreterMode.current &&
      !document.hidden && performance.now() < card.until;
  }

  // A similar-sounding item might belong to a different shop. Preview
  // the substitution without sending a query or extending its lifetime.
  function chooseProduct(name: string) {
    const card = pending.current;
    if (!card?.bySound || card !== proposal || !card.options.includes(name)) return;
    if (!canReview(card)) return clearProposal();
    const choice = { card, name };
    selected.current = choice;
    setProductChoice(choice);
  }

  function confirmProduct(name: string) {
    const next = pending.current;
    if (!next || next !== proposal || !next.options.includes(name)) return;
    if (next.bySound && (!productChoice || productChoice !== selected.current ||
        productChoice.card !== next || productChoice.name !== name)) return;
    clearProposal();
    if (canReview(next))
      callbacks.current.onText(next.text.replace(next.matched, name), 'zh');
  }

  function takeProductDraft() {
    const card = pending.current;
    if (!card || card !== proposal) return;
    if (!canReview(card)) {
      clearProposal();
      return;
    }
    stopMic();
    setNotice('');
    return card.text;
  }

  // A separate tap only places the original words in the editor. Turn
  // off capture before editing. Never call onText with a disputed gate.
  function takeGateDraft() {
    const card = gate.current;
    if (!card || card !== gateDraft) return;
    if (!callbacks.current.reviewGates || !current.current?.mic || interpreterMode.current ||
        document.hidden || performance.now() >= card.until) {
      clearProposal();
      return;
    }
    stopMic();
    setNotice('');
    return card.text;
  }

  useEffect(() => {
    if ((!options.reviewProducts && pending.current) || (!options.reviewGates && gate.current)) clearProposal();
  }, [options.reviewProducts, options.reviewGates, clearProposal]);

  function disconnect(reason = '') {
    clearProposal();
    epoch.current++;
    permission.current++;
    turn.current++;
    const conn = current.current;
    opening.current = undefined;
    current.current = undefined;
    release(conn);
    if (video.current) video.current.srcObject = null;
    setMode(reason ? 'offline' : 'idle');
    setSpeaking(false);
    setMic(false);
    setHearing(false);
    setRequesting(false);
    setCanPlay(true);
    setStats({ frames: 0, fps: 0, firstMs: 0 });
    setNotice(reason);
  }

  useEffect(() => {
    active.current = true;
    let canceled = false;
    void mediaRequest<MediaStatus>('status', '').then(data => {
      if (!canceled) {
        setStatus(data);
        if (!data.speech) setMode('offline');
      }
    }).catch(() => { if (!canceled) setMode('offline'); });
    const leave = () => disconnect();
    const hide = () => { if (document.hidden) stopMic(); };
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', hide);
    return () => {
      canceled = true;
      active.current = false;
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', hide);
      disconnect();
    };
  }, []);

  const interpreterMode = useRef(false);
  const setInterpreterMode = useCallback((enabled: boolean) => {
    if (interpreterMode.current === enabled) return;
    clearProposal();
    interpreterMode.current = enabled;
    if (current.current?.mic) send(current.current, { type: 'mic', enabled: true, interpret: enabled });
  }, [clearProposal]);

  function stopMic() {
    clearProposal();
    permission.current++;
    const conn = current.current;
    send(conn, { type: 'mic', enabled: false });
    if (conn?.mic) {
      conn.mic.getTracks().forEach(t => t.stop());
      conn.mic = undefined;
      void conn.sender.replaceTrack(null).catch(() => {});
    }
    setRequesting(false);
    setMic(false);
    setHearing(false);
  }

  function interrupt() {
    stopPlayback();
    clearProposal();
  }

  function resume() {
    const audio = current.current?.audio;
    if (!audio) return;
    audio.muted = false;
    void audio.play().then(() => setCanPlay(true)).catch(() => setCanPlay(false));
  }

  async function connect(sequence: number, soundOnly: boolean) {
    if (!active.current) return;
    setMode('connecting');
    setNotice('');
    const stale = () => !active.current || sequence !== epoch.current;
    try {
      const capabilities = await mediaRequest<MediaStatus>('status', '');
      if (stale()) return;
      setStatus(capabilities);
      if (!capabilities.speech || !window.RTCPeerConnection) throw Error('offline');
      const secret = callbacks.current.getSecret;
      const key = secret ? await secret() : '';
      if (stale()) return;
      if (secret && !key) throw Error('expired');
      const iceConfig = capabilities.relay ? await mediaRequest<RTCConfiguration>('ice', key, {}) : { iceServers: [] };
      if (stale()) return;
      if (capabilities.relay && (iceConfig.iceTransportPolicy !== 'relay' || !iceConfig.iceServers?.length))
        throw Error('中继服务暂不可用。');
      const pc = new RTCPeerConnection(iceConfig);
      const channel = pc.createDataChannel('livex');
      const sender = pc.addTransceiver('audio', { direction: 'sendrecv' }).sender;
      const wantVideo = capabilities.video && !soundOnly;
      if (wantVideo) pc.addTransceiver('video', { direction: 'recvonly' });
      const audio = new Audio();
      audio.autoplay = true;
      const conn: Connection = { key, pc, sender, channel, audio, video: wantVideo };
      current.current = conn;
      let lastPong = Date.now();
      let firstVideo = false;
      let lastSample: { at: number; frames: number; received: number; lost: number } | undefined;
      let stalled = 0, impaired = 0;
      const started = performance.now();

      function audioMode(reason: string) {
        if (stale()) return;
        conn.video = false;
        if (video.current) video.current.srcObject = null;
        send(conn, { type: 'video', enabled: false });
        setMode('audio');
        setNotice(reason);
      }
      function fail() {
        if (!stale()) disconnect('媒体连接已中断，可继续使用文字或重新连接。');
      }
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') fail();
      };
      channel.onclose = fail;
      channel.onmessage = event => {
        if (stale()) return;
        const msg = JSON.parse(event.data);
        if (msg.type === 'pong') lastPong = Date.now();
        if (msg.type === 'playing' && String(msg.turn) === String(turn.current)) {
          window.clearTimeout(conn.watchdog);
          setSpeaking(true);
        }
        if (msg.type === 'ended' && String(msg.turn) === String(turn.current)) {
          gateAnnouncement.current = undefined;
          setSpeaking(false);
        }
        if (msg.type === 'interrupted' && msg.reason === 'vad') {
          audio.muted = true;
          window.clearTimeout(conn.watchdog);
          setSpeaking(false);
          callbacks.current.onInterrupt?.();
        }
        if (msg.type === 'hearing' && conn.mic) {
          clearProposal();
          setHearing(true);
          callbacks.current.onActivity?.();
        }
        if (msg.type === 'order_notice' && conn.mic) {
          setHearing(false);
          clearProposal();
          setNotice('未更改选品或提交交易。可输入商品名查货，购买或退换请在手机上核对。');
          return;
        }
        if (msg.type === 'catalog_review' && conn.mic) {
          setHearing(false);
          clearProposal();
          if (callbacks.current.reviewProducts && !interpreterMode.current && !document.hidden &&
              msg.language === 'zh' && typeof msg.text === 'string' && msg.text.trim() && msg.text.length <= 40) {
            const span = msg.matched;
            const sizeCheck = msg.sizeCheck === true || msg.timing?.acoustic === 'size_review';
            const bySound = msg.bySound === true && msg.timing?.acoustic === 'homophone';
            const valid = !sizeCheck && typeof span === 'string' && /^[\u4e00-\u9fff]{3,9}$/.test(span) &&
              msg.text.split(span).length === 2 && Array.isArray(msg.options) &&
              msg.options.length <= 3 && msg.options.length > 0 && new Set(msg.options).size === msg.options.length &&
              (bySound ? !msg.options.includes(span) : msg.options.includes(span)) &&
              msg.options.every((v: unknown) => typeof v === 'string' && /^[\u4e00-\u9fff]{3,9}$/.test(v) &&
                v.length === span.length && (!bySound || Array.from(v).filter((c, i) => c === span[i]).length >= 2));
            const suggestion = { text: msg.text, sizeCheck, until: performance.now() + 20000,
              matched: valid ? span : '', options: valid ? msg.options : [], bySound: valid && bySound };
            setNotice('');
            pending.current = suggestion;
            setProposal(suggestion);
            expires.current = window.setTimeout(() => {
              if (pending.current === suggestion) clearProposal();
            }, 20000);
          } else setNotice('请重说商品全名或输入商品编号。');
          return;
        }
        if (msg.type === 'transcript' && conn.mic) {
          clearProposal();
          setHearing(false);
          if ((msg.language === 'ja' || msg.language === 'ko') && !callbacks.current.interpreter) {
            setNotice('当前问答支持中文和英文。日语或韩语请使用已启用的多语互译。');
          } else callbacks.current.onText(msg.text, msg.language);
        }
        if (msg.type === 'degraded') audioMode('视频渲染中断，已切换到语音与字幕。');
        if (msg.type === 'error') {
          if (msg.reason === 'gate' && (!conn.mic || interpreterMode.current || document.hidden)) return;
          clearProposal();
          setHearing(false);
          setSpeaking(false);
          if (msg.reason === 'microphone') stopMic();
          if (msg.reason === 'gate' && callbacks.current.reviewGates &&
              typeof msg.draft === 'string' && msg.draft.length <= 24 &&
              /^(?:请问|请带我去|带我去|带我到|我要去|到|去)? ?[A-Za-z] ?(?:[0-9]{1,4}|[零〇一幺二三四五六七八九]{1,4})号?登机[口门](?:怎么[走去]|在哪[儿里]?|在几楼|还有多远|有多远|远吗)?[。？?]?$/.test(msg.draft)) {
            const card = { text: msg.draft, until: performance.now() + 20000 };
            gate.current = card;
            setGateDraft(card);
            expires.current = window.setTimeout(() => {
              if (gate.current === card) clearProposal();
            }, 20000);
          }
          // A disputed code stays outside chat, inventory and routing. Only
          // a fixed instruction can be spoken, never an unconfirmed digit.
          const { gateVoice, reviewGates } = callbacks.current;
          if (msg.reason === 'gate' && reviewGates && gateVoice && conn.mic) {
            const n = ++turn.current;
            gateAnnouncement.current = n;
            playTurn(conn, n, gateVoice === 'en'
              ? 'Say the letter, pause briefly, then say the full number.'
              : '请先说字母，停一下，再说完整号码。', gateVoice);
          }
          setNotice(msg.reason === 'gate' ? '门号需要核对，路线未变。请说字母，停一下再报完整号码。数字 1 可以读作“幺”，也可手动输入。'
            : msg.reason === 'product' ? '请重说商品全名或输入商品编号。'
            : msg.reason === 'language' ? '未识别当前语言，请重说或输入文字。' : '语音处理失败，请重试或输入文字。');
        }
      };
      pc.ontrack = e => {
        if (stale()) return;
        const stream = new MediaStream([e.track]);
        if (e.track.kind === 'audio') {
          audio.srcObject = stream;
          audio.muted = true;
          void audio.play().catch(() => {});
        } else if (video.current && wantVideo) {
          if ('jitterBufferTarget' in e.receiver && capabilities.videoBufferMs) {
            try { e.receiver.jitterBufferTarget = capabilities.videoBufferMs; }
            catch { /* Browser controls its own playout delay. */ }
          }
          const el = video.current;
          el.srcObject = stream;
          const rendered = () => {
            if (stale() || !conn.video || firstVideo || !el.videoWidth) return;
            firstVideo = true;
            setMode('video');
            setStats(s => ({ ...s, frames: 1, firstMs: Math.round(performance.now() - started) }));
          };
          if (el.requestVideoFrameCallback) el.requestVideoFrameCallback(rendered);
          else el.onplaying = rendered;
          void el.play().catch(() => audioMode('无法播放视频，已切换到语音。'));
        }
      };
      await pc.setLocalDescription(await pc.createOffer());
      const ice = performance.now();
      while (!stale() && pc.iceGatheringState !== 'complete' && performance.now() - ice < (capabilities.relay ? 6500 : 1500)) await sleep(25);
      if (stale()) return;
      const result = await mediaRequest<{ id: string; sdp: string; video: boolean; engine?: string }>('offer', key,
        { sdp: pc.localDescription!.sdp, engine: wantVideo ? engine?.id : undefined });
      conn.id = result.id;
      if (stale()) { release(conn); return; }
      if (result.engine) selectEngine(result.engine);
      await pc.setRemoteDescription({ type: 'answer', sdp: result.sdp });
      const connecting = performance.now();
      while (!stale() && channel.readyState !== 'open' && performance.now() - connecting < 8500) await sleep(25);
      if (stale()) return;
      if (channel.readyState !== 'open') throw Error('timeout');
      lastPong = Date.now();
      if (!result.video) audioMode(soundOnly ? '' : '已接通双向语音，数字人视频暂不可用。');
      conn.timer = window.setInterval(async () => {
        if (stale()) return;
        if (Date.now() - lastPong > 10000 || pc.connectionState === 'failed') { fail(); return; }
        send(conn, { type: 'ping' });
        if (!conn.video) return;
        if (document.hidden) {
          lastSample = undefined;
          impaired = stalled = 0;
          return;
        }
        const report = await pc.getStats().catch(() => null);
        if (stale() || !conn.video || document.hidden) return;
        let frames = 0, fps = 0, received = 0, lost = 0;
        report?.forEach(row => {
          if (row.type === 'inbound-rtp' && row.kind === 'video') {
            frames = row.framesDecoded || 0;
            fps = row.framesPerSecond || 0;
            received = row.packetsReceived || 0;
            lost = row.packetsLost || 0;
          }
        });
        setStats(s => ({ ...s, frames, fps }));
        // Low bitrate can still mean smooth video. Decide from decoder progress
        // and packet loss over consecutive visible windows, not the link label.
        const at = performance.now();
        if (lastSample && at > lastSample.at) {
          const played = frames - lastSample.frames;
          const rate = played * 1000 / (at - lastSample.at);
          const dropped = Math.max(0, lost - lastSample.lost);
          const total = dropped + received - lastSample.received;
          const poor = total >= 10 && (rate < 9 || (rate < 20 && dropped / total >= 0.05));
          impaired = firstVideo && played >= 0 && poor ? impaired + 1 : 0;
          stalled = played === 0 || !firstVideo ? stalled + 1 : 0;
        }
        lastSample = { at, frames, received, lost };
        if (stalled >= 3) audioMode('视频未收到新帧，已切换到语音与字幕。');
        else if (impaired >= 2) audioMode('视频持续卡顿，已切换到语音与字幕。');
      }, 1200);
      return conn;
    } catch {
      if (!stale()) disconnect('实时语音暂不可用。请使用文字，也可以稍后重连。');
      return undefined;
    }
  }

  function start(soundOnly = false) {
    if (opening.current) return opening.current;
    if (current.current?.channel.readyState === 'open') return Promise.resolve(current.current);
    const seq = ++epoch.current;
    const promise = connect(seq, soundOnly).finally(() => {
      if (opening.current === promise) opening.current = undefined;
    });
    opening.current = promise;
    return promise;
  }

  async function toggleMic() {
    callbacks.current.onActivity?.();
    if (current.current?.mic || requesting) { stopMic(); return; }
    const intent = ++permission.current;
    setRequesting(true);
    setNotice('');
    let stream: MediaStream | undefined;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw Error('需要 HTTPS 或 localhost 才能使用麦克风。');
      const channel = start();
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
        video: false,
      });
      const conn = await channel;
      if (!conn || intent !== permission.current || conn !== current.current || document.hidden) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      const track = stream.getAudioTracks()[0];
      if (!track || track.readyState !== 'live') throw Error('麦克风已关闭，请重新授权。');
      conn.mic = stream;
      await conn.sender.replaceTrack(track);
      if (intent !== permission.current || conn !== current.current) return;
      if (track.readyState !== 'live') throw Error('麦克风已关闭，请重新授权。');
      track.onended = () => { if (intent === permission.current) stopMic(); };
      send(conn, { type: 'mic', enabled: true, interpret: interpreterMode.current });
      setMic(true);
    } catch (err) {
      stream?.getTracks().forEach(t => t.stop());
      if (intent === permission.current) {
        stopMic();
        setNotice(err instanceof DOMException ? '麦克风未授权或不可用，可继续文字对话。' : (err as Error).message);
      }
    } finally {
      if (intent === permission.current) setRequesting(false);
    }
  }

  async function speak(text: string, language?: SpeechLanguage) {
    if (!text.trim() || !active.current || (mode === 'offline' && !current.current && !opening.current)) return false;
    const n = ++turn.current;
    const conn = await start();
    if (!conn || conn !== current.current || n !== turn.current) return false;
    setNotice('');
    playTurn(conn, n, text, language);
    return true;
  }

  function playTurn(conn: Connection, n: number, text: string, language?: SpeechLanguage) {
    resume();
    window.clearTimeout(conn.watchdog);
    conn.watchdog = window.setTimeout(() => {
      if (current.current === conn && turn.current === n) {
        stopPlayback();
        setNotice('播报超时，可阅读文字或重试。');
      }
    }, 11000);
    send(conn, { type: 'speak', language, turn: String(n), text: text.replace(/\*+/g, '').slice(0, 420) });
  }

  return { status, selection, engine, selectEngine, mode, notice, video, mic, requesting, hearing, speaking, canPlay, start, disconnect,
    proposal: options.reviewProducts ? proposal : undefined, clearProposal, chooseProduct, confirmProduct, takeProductDraft,
    gateDraft: options.reviewGates ? gateDraft : undefined, takeGateDraft,
    chosenProduct: options.reviewProducts && productChoice?.card === proposal ? productChoice?.name : undefined,
    interrupt, stopPlayback, resume, toggleMic, stopMic, setInterpreterMode, speak, stats, connected: mode === 'video' || mode === 'audio' };
}

export type LiveMedia = ReturnType<typeof useLiveMedia>;
