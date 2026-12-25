import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { check, token, uuid } from '../base.mjs';
import { loop, packets, parsePacket, pcm, encode, sounder, speech, socket } from './rtp.mjs';
import { parseSip, sdp } from './sip.mjs';

// The studio's calling side owns independent signaling and audio sockets.
// Every digit and voice sample must traverse UDP, including in automated tests.
export async function dial(server, channel) {
  check(/^[\w-]{24}$/.test(channel));
  const signal = await socket();
  const media = await socket().catch((e) => {
    signal.close();
    throw e;
  });
  const host = loop + ':' + signal.address().port;
  const call = randomUUID() + '@' + loop;
  const dest = 'sip:' + channel + '@' + loop + ':' + server.port;
  const source = '<sip:demo@' + host + '>;tag=' + token(10);
  const offer = sdp(media.address().port);
  const events = new EventEmitter();
  let target = '<' + dest + '>',
    port,
    thread,
    done = false,
    active = false,
    stopping = false,
    key = 0;
  let ok, bad, finish;
  const opened = new Promise((resolve, reject) => {
    ok = resolve;
    bad = reject;
  });
  const closed = new Promise((resolve) => {
    finish = resolve;
  });
  const transport = packets();
  function send(data) {
    if (!done && active) media.send(data, port, loop, () => {});
  }
  const voice = sounder((data, first) => send(transport.sound(data, first)));
  function write(method, body = '') {
    if (done) return;
    const msg = [
      method + ' ' + dest + ' SIP/2.0',
      'Via: SIP/2.0/UDP ' + host + ';branch=z9hG4bK' + token(12),
      'Max-Forwards: 8',
      'From: ' + source,
      'To: ' + target,
      'Call-ID: ' + call,
      'CSeq: ' + (method === 'BYE' ? 2 : 1) + ' ' + method,
      'Contact: <sip:demo@' + host + '>',
      ...(body ? ['Content-Type: application/sdp'] : []),
      'Content-Length: ' + Buffer.byteLength(body),
      '',
      body,
    ];
    signal.send(msg.join('\r\n'), server.port, loop, () => {});
  }
  const clear = () => {
    if (done) return;
    done = true;
    active = false;
    voice.stop();
    key++;
    clearTimeout(timer);
    signal.close();
    media.close();
    finish();
    events.emit('close');
  };
  const timer = setTimeout(() => {
    bad(Error('SIP 呼叫超时。'));
    clear();
  }, 6000);
  signal.on('message', (raw, peer) => {
    if (done || peer.port !== server.port || peer.address !== loop) return;
    const m = parseSip(raw);
    if (!m || m.call !== call) return;
    if (m.first.startsWith('BYE ')) {
      const h = m.headers;
      signal.send(
        [
          'SIP/2.0 200 OK',
          'Via: ' + h.via,
          'To: ' + h.to,
          'From: ' + h.from,
          'Call-ID: ' + call,
          'CSeq: ' + h.cseq,
          'Content-Length: 0',
          '',
          '',
        ].join('\r\n'),
        server.port,
        loop,
        clear
      );
      return;
    }
    if (!m.first.startsWith('SIP/2.0 ')) return;
    const status = Number(m.first.split(' ')[1]);
    if (status >= 300) {
      bad(Error('SIP ' + status));
      clear();
      return;
    }
    if (status !== 200) return;
    if (m.headers.cseq === '2 BYE') {
      clear();
      return;
    }
    if (m.headers.cseq !== '1 INVITE') return;
    const match = m.body.match(/^m=audio (\d+) RTP\/AVP 0 101\r?$/m);
    if (!match || !m.body.includes('c=IN IP4 ' + loop)) return;
    target = m.headers.to;
    port = Number(match[1]);
    try {
      thread = uuid(m.headers['x-livex-thread']);
    } catch {
      return;
    }
    write('ACK');
    active = true;
    clearTimeout(timer);
    ok();
  });
  media.on('message', (buf, peer) => {
    if (done || peer.port !== port || peer.address !== loop || !active) return;
    const packet = parsePacket(buf);
    if (packet?.pt !== 0 || packet.bytes.length !== 160) return;
    events.emit('pcm', pcm(packet.bytes), packet);
  });
  write('INVITE', offer);
  await opened;
  return {
    call,
    thread,
    events,
    closed,
    get active() {
      return active && !done;
    },
    async digit(n) {
      check(Number.isInteger(n) && n >= 0 && n <= 9 && active && !done);
      key++;
      voice.stop();
      for (const bytes of transport.digit(n)) {
        send(bytes);
        await wait(20);
      }
    },
    audio(data) {
      if (!active || done || data.length !== 320) return;
      key++;
      voice.stop();
      send(transport.sound(encode(data), false));
    },
    async say(text) {
      const version = ++key;
      const data = await speech(text);
      if (!active || done || key !== version) return false;
      voice.play(Buffer.concat([data, Buffer.alloc(10400)]));
      return true;
    },
    async end() {
      if (!done && !stopping) {
        stopping = true;
        voice.stop();
        key++;
        write('BYE');
        setTimeout(clear, 1200).unref();
      }
      return closed;
    },
  };
}
