import { randomInt } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { mediaCall } from '../../media.mjs';
import { redact } from '../base.mjs';

export const loop = '127.0.0.1';
export const samples = 160; // 20 ms G.711 mu-law frames with an 8 kHz clock
export async function socket(port = 0) {
  const udp = createSocket('udp4');
  udp.bind(port, loop);
  await once(udp, 'listening');
  udp.on('error', () => {});
  return udp;
}
export function muLaw(sample) {
  const negative = sample < 0;
  const value = Math.min(32635, Math.abs(sample)) + 132;
  const exponent = Math.max(0, 31 - Math.clz32(value) - 7);
  const mantissa = (value >> (exponent + 3)) & 15;
  return ((negative ? 128 : 0) | (exponent << 4) | mantissa) ^ 255;
}
export function linear(code) {
  const u = code ^ 255;
  const n = (((u & 15) * 8 + 132) << ((u >> 4) & 7)) - 132;
  return u & 128 ? -n : n;
}
export function pcm(bytes) {
  const data = Buffer.alloc(bytes.length * 2);
  for (let i = 0; i < bytes.length; i++) data.writeInt16LE(linear(bytes[i]), i * 2);
  return data;
}
export function encode(data) {
  const bytes = Buffer.alloc(Math.floor(data.length / 2));
  for (let i = 0; i < bytes.length; i++) bytes[i] = muLaw(data.readInt16LE(i * 2));
  return bytes;
}
export async function speech(text, voice = 'auto') {
  const audio = await mediaCall(
    'telephone',
    { direction: 'speak', voice, text: redact(text).sanitized.slice(0, 235) },
    15000
  );
  const bytes = Buffer.from(audio.pcm, 'base64');
  if (bytes.length < samples * 2 || bytes.length > 480000) throw Error('No telephony audio');
  return bytes;
}
export async function recognize(bytes) {
  const result = await mediaCall('telephone', { direction: 'listen', pcm: bytes.toString('base64') }, 12000);
  return redact(result.text || '')
    .sanitized.trim()
    .slice(0, 500);
}

export function packets() {
  let seq = randomInt(65536),
    stamp = randomInt(0x100000000);
  const source = randomInt(0x100000000);
  function make(pt, body, start, advance) {
    const buf = Buffer.alloc(12 + body.length);
    buf[0] = 0x80;
    buf[1] = (start ? 128 : 0) + pt;
    buf.writeUInt16BE(seq, 2);
    buf.writeUInt32BE(stamp, 4);
    buf.writeUInt32BE(source, 8);
    seq = (seq + 1) & 65535;
    stamp = (stamp + advance) >>> 0;
    body.copy(buf, 12);
    return buf;
  }
  return {
    sound: (body, start) => make(0, body, start, body.length),
    digit: (digit, pt = 101) => {
      const items = [];
      for (let i = 0; i < 6; i++) {
        const body = Buffer.from([digit, i < 3 ? 10 : 138, 0, 0]);
        body.writeUInt16BE(Math.min(i + 1, 4) * samples, 2);
        items.push(make(pt, body, i === 0, i === 5 ? samples * 4 : 0));
      }
      return items;
    },
  };
}
export function parsePacket(buf) {
  if (buf.length < 13 || buf.length > 1024 || buf[0] >>> 6 !== 2) return;
  let offset = 12 + (buf[0] & 15) * 4;
  if (buf[0] & 16) {
    if (buf.length < offset + 4) return;
    offset += 4 + buf.readUInt16BE(offset + 2) * 4;
  }
  const end = buf.length - (buf[0] & 32 ? buf.at(-1) : 0);
  if (offset >= end) return;
  const pt = buf[1] & 127;
  return {
    pt,
    marker: !!(buf[1] & 128),
    seq: buf.readUInt16BE(2),
    stamp: buf.readUInt32BE(4),
    source: buf.readUInt32BE(8),
    bytes: buf.subarray(offset, end),
  };
}
export function sounder(send) {
  let id,
    offset = 0,
    version = 0;
  function stop() {
    version++;
    clearTimeout(id);
    id = undefined;
    offset = 0;
  }
  function play(data, done) {
    stop();
    const bytes = encode(data);
    const begin = performance.now(),
      own = version;
    function next() {
      if (version !== own) return;
      if (offset >= bytes.length) {
        stop();
        done?.();
        return;
      }
      const frame = Buffer.alloc(samples, 255);
      bytes.copy(frame, 0, offset, offset + samples);
      send(frame, offset === 0);
      offset += samples;
      id = setTimeout(next, Math.max(1, begin + offset / 8 - performance.now()));
    }
    next();
  }
  return {
    play,
    stop,
    get playing() {
      return !!id;
    },
  };
}

// A local 8 kHz endpoint detector. Interrupt before the relatively slow ASR
// request returns. No audio is retained when the call is closed.
export function detector(interrupt, onVoice) {
  let frames = [],
    loud = 0,
    silent = 0,
    voiced = false,
    tail;
  function reset() {
    clearTimeout(tail);
    frames = [];
    loud = silent = 0;
    voiced = false;
  }
  function end() {
    const data = Buffer.concat(frames);
    const ready = voiced && data.length >= 3600;
    reset();
    if (ready) onVoice(data.subarray(0, 144000));
  }
  function add(bytes) {
    if (bytes.length !== samples) return;
    const decoded = pcm(bytes);
    let power = 0;
    for (let i = 0; i < samples; i++) power += decoded.readInt16LE(2 * i) ** 2;
    const signal = power / samples > 380 ** 2;
    frames.push(decoded);
    if (signal) {
      loud++;
      silent = 0;
    } else {
      loud = 0;
      silent++;
    }
    if (!voiced && loud >= 3) {
      voiced = true;
      interrupt();
    }
    if (!voiced && frames.length > 10) frames.shift();
    if (voiced && (silent >= 29 || frames.length >= 450)) return end();
    if (voiced) {
      clearTimeout(tail);
      tail = setTimeout(end, 680);
    }
  }
  return { add, reset };
}
