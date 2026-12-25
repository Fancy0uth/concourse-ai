import { useEffect, useRef, useState } from 'react';
import { Headset, Mic, MicOff, PhoneCall, PhoneOff, Radio, Volume2 } from 'lucide-react';
import { Badge, Copy, Empty, err, Field, Heading, label, Loading, useData, useDesk, values } from './core';
import { Transcript } from './Inbox';
import type { Thread } from './Visitor';
type Info = {
  enabled: boolean;
  sms: boolean;
  calendar: boolean;
  localCalendar: boolean;
  listener: boolean;
  speech: boolean;
  uri?: string;
  version?: number;
};
type Peer = {
  socket?: WebSocket;
  audio: AudioContext;
  cursor: number;
  playing: Set<AudioBufferSourceNode>;
  stream?: MediaStream;
  source?: MediaStreamAudioSourceNode;
  node?: AudioWorkletNode;
  loaded?: boolean;
};
function stopMic(peer: Peer) {
  peer.stream?.getTracks().forEach((t) => t.stop());
  peer.node?.port.close();
  peer.node?.disconnect();
  peer.source?.disconnect();
  peer.stream = peer.source = peer.node = undefined;
}
function stopSound(peer: Peer) {
  for (const source of peer.playing) {
    source.stop();
    source.disconnect();
  }
  peer.playing.clear();
  peer.cursor = 0;
}
function sound(peer: Peer, raw: ArrayBuffer) {
  const { audio } = peer;
  if (audio.state === 'closed' || raw.byteLength !== 320) return;
  const pcm = new Int16Array(raw);
  const buffer = audio.createBuffer(1, pcm.length, 8000);
  buffer.copyToChannel(
    Float32Array.from(pcm, (x) => x / 32768),
    0
  );
  const node = audio.createBufferSource();
  node.buffer = buffer;
  if (peer.cursor - audio.currentTime > 0.7) stopSound(peer);
  if (peer.cursor < audio.currentTime) peer.cursor = audio.currentTime + 0.055;
  node.connect(audio.destination);
  node.onended = () => {
    peer.playing.delete(node);
    node.disconnect();
  };
  peer.playing.add(node);
  node.start(peer.cursor);
  peer.cursor += buffer.duration;
}

export default function Telephone() {
  const { post, go } = useDesk();
  const { data, issue, again } = useData<Info>('phone', false);
  const [id, set] = useState('');
  const { data: row } = useData<Thread>(id ? 'threads/' + id : undefined);
  const [phase, status] = useState<'idle' | 'calling' | 'active' | 'ended'>('idle');
  const [mic, record] = useState(false),
    [paused, mute] = useState(false);
  const [notice, warn] = useState('');
  const [audio, heard] = useState(0);
  const [loading, spin] = useState(false);
  const peer = useRef<Peer>();
  const active = phase === 'active';
  function stop() {
    const p = peer.current;
    peer.current = undefined;
    if (p) {
      stopMic(p);
      stopSound(p);
      p.socket?.close();
      void p.audio.close().catch(() => {});
      status('ended');
      record(false);
      mute(false);
      spin(false);
    }
  }
  useEffect(() => {
    const hidden = () => {
      if (document.hidden && peer.current) {
        stopMic(peer.current);
        record(false);
      }
    };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', stop);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, []);
  async function call() {
    status('calling');
    warn('');
    set('');
    heard(0);
    try {
      const audio = new AudioContext({ sampleRate: 8000 });
      const p: Peer = { audio, cursor: 0, playing: new Set() };
      peer.current = p;
      await audio.resume();
      const result = await post<{ pass: string }>('phone/pass');
      if (p !== peer.current) return;
      const uri = new URL('/api/workspace/phone-live', location.href);
      uri.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(uri);
      ws.binaryType = 'arraybuffer';
      p.socket = ws;
      ws.onopen = () => ws.send(JSON.stringify(result));
      ws.onmessage = ({ data: value }) => {
        if (peer.current !== p) return;
        if (value instanceof ArrayBuffer) {
          sound(p, value);
          heard((n) => n + 1);
          return;
        }
        const message = JSON.parse(value);
        if (message.type === 'connected') {
          set(message.thread);
          status('active');
        } else if (message.type === 'interrupted') stopSound(p);
        else if (message.type === 'keypad') warn('暂时没有实时语音，请使用按键并查看右侧文字。');
        else if (message.type === 'error') warn('接入被拒绝，请确认电话渠道、绑定和登录状态。');
      };
      ws.onclose = () => {
        if (peer.current === p) stop();
      };
      ws.onerror = () => warn('音频连接中断，请重新呼入。');
    } catch (e) {
      warn(err(e));
      stop();
      status('ended');
    }
  }
  async function microphone() {
    const p = peer.current;
    if (!p || loading) return;
    if (p.stream) {
      stopMic(p);
      record(false);
      return;
    }
    spin(true);
    warn('');
    try {
      if (!p.loaded) {
        await p.audio.audioWorklet.addModule('/sdk/phone-uplink.js');
        p.loaded = true;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { noiseSuppression: true, echoCancellation: true, channelCount: 1 },
        video: false,
      });
      if (p !== peer.current || document.hidden) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      p.stream = stream;
      p.node = new AudioWorkletNode(p.audio, 'lx-phone', { numberOfInputs: 1, numberOfOutputs: 0 });
      p.node.port.onmessage = ({ data }) => {
        if (p.socket?.readyState === WebSocket.OPEN && p.socket.bufferedAmount < 32768) p.socket.send(data);
      };
      p.source = p.audio.createMediaStreamSource(stream);
      p.source.connect(p.node);
      stream.getAudioTracks()[0].onended = () => {
        stopMic(p);
        record(false);
      };
      record(true);
    } catch {
      stopMic(p);
      warn('未能使用麦克风。可通过按键或合成语音继续。');
    } finally {
      spin(false);
    }
  }
  if (!data) return <Loading issue={issue} again={again} />;
  return (
    <>
      <Heading
        title="电话联调"
        help={
          data.calendar
            ? '本机 SIP 呼入，' +
              (data.localCalendar ? '本机 Radicale' : 'CalDAV 测试日历') +
              '按北京时间查询空档，预约占用 30 分钟。' +
              (data.sms ? '短信仅返回本机测试回执。' : '短信未开通。')
            : '本机 SIP 呼入，使用 8 kHz PCMU 音频。预约和短信使用签名沙盒，无真实外线费用。'
        }
      >
        <button className="lx-btn" onClick={() => go('integrations')}>
          管理连接器
        </button>
      </Heading>
      <div className="lx-call-layout">
        <section className="lx-panel lx-stack">
          <div className="lx-between">
            <h2>呼叫终端</h2>
            <Badge value={active ? 'yes' : 'absent'}>
              {active ? '已接通' : phase === 'calling' ? '呼叫中' : phase === 'ended' ? '已挂断' : '待机'}
            </Badge>
          </div>
          {data.enabled ? (
            <div className="lx-between">
              <div className="lx-code lx-grow">{data.uri}</div>
              <Copy value={data.uri || ''} title="复制本机 SIP 地址" mini />
            </div>
          ) : (
            <p className="lx-warn">
              {data.listener
                ? '请先发布电话渠道，并绑定允许预约的电话沙盒。'
                : '电话接入未启用。请由部署人员开启本机 SIP 监听。'}
            </p>
          )}
          <div className="lx-row">
            <Radio size={16} />
            <small>
              {data.speech ? '识别与播报服务已连接' : '当前仅支持按键和字幕'} · 已收 {audio} 个音频包
            </small>
          </div>
          {active || phase === 'calling' ? (
            <button className="lx-btn danger large" onClick={stop}>
              <PhoneOff />
              挂断
            </button>
          ) : (
            <button className="lx-btn primary large" disabled={!data.enabled} onClick={call}>
              <PhoneCall />
              发起本机呼入
            </button>
          )}
          <div className="lx-grid3 lx-keypad">
            {['转人工', '询问预约', '确认并同意短信', '下一时段', '只预约', '上一时段', '放弃本次选择'].map(
              (title, n) => (
                <button
                  key={n}
                  disabled={!active || (n === 2 && !data.sms)}
                  onClick={() => {
                    const call = peer.current;
                    if (call) stopSound(call);
                    call?.socket?.send(JSON.stringify({ type: 'digit', value: n }));
                  }}
                >
                  <strong>{n}</strong>
                  <small>{title}</small>
                </button>
              )
            )}
          </div>
          <div className="lx-info">
            按 1 查询空位，3、5 切换时段。选好后按 4 只预约。
            {data.sms ? '按 2 预约并接收测试短信。' : '当前未开通短信。'}按 6
            放弃未提交的选择，已提交的预约请按 0 转人工。
          </div>
          {data.speech && (
            <>
              <div className="lx-row">
                <button disabled={!active || loading} className="lx-btn" onClick={microphone}>
                  {mic ? <MicOff /> : <Mic />}
                  {mic ? '关闭麦克风' : '启用麦克风'}
                </button>
                <button
                  disabled={!active}
                  className="lx-btn"
                  onClick={() => {
                    const p = peer.current;
                    if (p) {
                      void (paused ? p.audio.resume() : p.audio.suspend());
                      mute(!paused);
                    }
                  }}
                >
                  <Volume2 />
                  {paused ? '恢复声音' : '暂停声音'}
                </button>
              </div>
              <small>启用后，声音将用于当前本机通话识别。切到后台会关闭麦克风。</small>
              <form
                className="lx-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const input = values(e.currentTarget);
                  peer.current?.socket?.send(JSON.stringify({ type: 'speak', text: input.text }));
                }}
              >
                <Field title="合成来电语音" help="把文字合成为来电音频，经过 RTP 传输后再识别。">
                  <input name="text" defaultValue="您好，我想预约到店咨询跑鞋。" maxLength={90} required />
                </Field>
                <button className="lx-btn" disabled={!active || mic}>
                  播放来电语音
                </button>
              </form>
            </>
          )}
          {notice && (
            <div className="lx-warn" role="alert">
              {notice}
            </div>
          )}
        </section>
        <section className="lx-panel flush lx-thread">
          <div className="lx-between lx-pad lx-border">
            <h2>实时通话记录</h2>
            {row && <Badge value={row.status} />}
          </div>
          {row ? (
            <>
              <Transcript row={row} />
              {row.lead && <div className="lx-case-item">来访需求 · {row.lead}</div>}
              {row.cases.map((c) => (
                <div className="lx-case-item" key={c.id}>
                  {label(c.kind)} · {label(c.status)}
                  {c.slot && <p>{c.slot}</p>}
                  <p>预约回执 {c.external || '等待确认'}</p>
                  <p>
                    {c.sms === false
                      ? '按来电人选择，不发送短信'
                      : '短信回执 ' + (c.notification || '等待确认')}
                  </p>
                </div>
              ))}
            </>
          ) : (
            <Empty icon={Headset} title="呼入后显示通话记录" />
          )}
        </section>
      </div>
    </>
  );
}
