import { randomUUID } from 'node:crypto';
import { check, token, digest } from '../base.mjs';
import { current } from '../studio.mjs';
import { phoneGreeting } from '../dialog.mjs';
import { socket, loop, packets, parsePacket, sounder, detector, recognize, speech } from './rtp.mjs';

const addr = (port) => loop + ':' + port;
const send = (s, buf, port) => {
  try {
    s.send(buf, port, loop, () => {});
  } catch {
    /* closed */
  }
};
const bodySize = (s) => 'Content-Length: ' + Buffer.byteLength(s);
let prerecorded;
export function sdp(port, dtmf = 101) {
  const n = Date.now();
  return [
    'v=0',
    'o=livex ' + n + ' ' + n + ' IN IP4 ' + loop,
    's=Concourse AI voice',
    'c=IN IP4 ' + loop,
    't=0 0',
    'm=audio ' + port + ' RTP/AVP 0' + (dtmf ? ' ' + dtmf : ''),
    'a=rtpmap:0 PCMU/8000',
    ...(dtmf ? ['a=rtpmap:' + dtmf + ' telephone-event/8000', 'a=fmtp:' + dtmf + ' 0-15'] : []),
    'a=ptime:20',
    'a=sendrecv',
    '',
  ].join('\r\n');
}
export function parseSip(raw) {
  if (raw.length > 12000) return;
  const [top, body = ''] = raw.toString('utf8').split('\r\n\r\n');
  const [first, ...lines] = top.split('\r\n');
  const headers = Object.create(null);
  for (const line of lines) {
    const cut = line.indexOf(':');
    if (cut <= 0 || /[\0\r\n]/.test(line)) return;
    const key = line.slice(0, cut).trim().toLowerCase();
    if (headers[key]) return;
    headers[key] = line.slice(cut + 1).trim();
  }
  if (
    !headers.via ||
    !headers.from ||
    !headers.to ||
    !headers['call-id'] ||
    !headers.cseq ||
    Number(headers['content-length'] || 0) !== Buffer.byteLength(body)
  )
    return;
  return { first, headers, body, call: headers['call-id'] };
}
function offer(body) {
  const host = body.match(/^c=IN IP4 ([^\s]+)\r?$/m)?.[1];
  const line = body.match(/^m=audio (\d{1,5}) RTP\/AVP ([\d ]+)\r?$/m);
  if (
    host !== loop ||
    !line ||
    Number(line[1]) < 1024 ||
    Number(line[1]) > 65535 ||
    !line[2].split(' ').includes('0')
  )
    return;
  const code = Number(body.match(/^a=rtpmap:(\d+) telephone-event\/8000\r?$/im)?.[1]);
  return {
    port: Number(line[1]),
    dtmf: code >= 96 && code <= 127 && line[2].split(' ').includes(String(code)) ? code : 0,
  };
}

// Restricted loopback user agent server, single dialog per Call-ID. There is
// no proxy, registrar, arbitrary egress, PSTN trunk or public UDP listener.
export async function telephoneServer({ db, dialog, connections }, { port = 0, maxCalls = 4, onEvent } = {}) {
  const signal = await socket(port);
  // Only the fixed, public welcome line may be shared. Never cache names,
  // customer replies, appointments or recordings across conversations.
  if (process.env.LIVEX_MEDIA_KEY && !prerecorded)
    prerecorded = await speech(phoneGreeting).catch(() => undefined);
  const listen = signal.address().port;
  const dialogMap = new Map(),
    opening = new Set();
  const report = (c, type, detail = {}) =>
    onEvent?.({ thread: c.id, org: c.org, call: c.call, type, ...detail });
  let draining = false;
  function response(peer, m, status, tag, body = '', more = []) {
    const h = m.headers;
    const to = h.to + (tag && !h.to.includes(';tag=') ? ';tag=' + tag : '');
    const lines = [
      'SIP/2.0 ' + status,
      'Via: ' + h.via,
      'From: ' + h.from,
      'To: ' + to,
      'Call-ID: ' + m.call,
      'CSeq: ' + h.cseq,
      ...more,
      ...(body ? ['Contact: <sip:studio@' + addr(listen) + '>', 'Content-Type: application/sdp'] : []),
      bodySize(body),
      '',
      body,
    ];
    send(signal, lines.join('\r\n'), peer.port);
  }
  function accepted(c) {
    response(c.peer, c.message, '200 OK', c.tag, c.answer, ['X-LiveX-Thread: ' + c.id]);
  }
  async function within(c, op) {
    if (c.ending) return;
    return db.tx(c.org, null, async (q) => {
      const release = await current(q, 'phone', true);
      check(release.generation === c.generation, 410);
      await connections.active(q, 'phone', 'book', { revision: c.binding });
      const row = await q.one('SELECT * FROM threads WHERE id=$1 AND expires_at>now() FOR UPDATE', [c.id]);
      check(row && row.status !== 'closed' && !c.ending, 410);
      return op(q, release, row);
    });
  }
  async function hangup(c, remote = false) {
    if (c.ending) return c.ending;
    const work = async () => {
      dialogMap.delete(c.call);
      clearTimeout(c.ring);
      clearInterval(c.expires);
      db.events.off(c.org + ':release', c.changed);
      db.events.off(c.org + ':thread.' + c.id, c.refresh);
      db.events.off(c.org + ':phone.disabled', c.disabled);
      c.output.stop();
      c.detector.reset();
      c.turn++;
      c.media.close();
      if (!remote && c.confirmed) {
        const h = c.message.headers;
        send(
          signal,
          [
            'BYE sip:client@' + addr(c.peer.port) + ' SIP/2.0',
            'Via: SIP/2.0/UDP ' + addr(listen) + ';branch=z9hG4bK' + token(9),
            'Max-Forwards: 10',
            'From: ' + h.to + ';tag=' + c.tag,
            'To: ' + h.from,
            'Call-ID: ' + c.call,
            'CSeq: 2 BYE',
            'Content-Length: 0',
            '',
            '',
          ].join('\r\n'),
          c.peer.port
        );
      }
      report(c, 'end');
      await db
        .tx(c.org, null, async (q) => {
          const row = await q.one('SELECT * FROM threads WHERE id=$1 FOR UPDATE', [c.id]);
          if (row && row.status !== 'closed') {
            await dialog.finish(q, row, null);
            await dialog.save(q, row);
          }
        })
        .catch(() => {});
    };
    c.ending = work();
    return c.ending;
  }
  function interrupt(c) {
    c.turn++;
    if (c.output.playing) report(c, 'interrupted');
    c.output.stop();
  }
  async function speak(c, text) {
    interrupt(c);
    if (!c.voice) {
      report(c, 'keypad');
      return;
    }
    const turn = c.turn;
    try {
      const spoken = text
        .replace(/\b\d{4}-(\d{2})-(\d{2}) (\d{2}):00\b/g, '$1月$2日$3点')
        .replaceAll(' · ', '，');
      const data =
        spoken === phoneGreeting && prerecorded && c.profile === 'auto'
          ? prerecorded
          : await speech(spoken, c.profile);
      if (c.ending || c.turn !== turn) return;
      c.output.play(data);
      report(c, 'firstPacket');
    } catch {
      if (!c.ending && c.turn === turn) report(c, 'keypad');
    }
  }
  async function update(c) {
    if (c.ending || !c.confirmed) return;
    try {
      const result = await within(c, async (q, _release, row) => {
        const last = await q.one(
          `SELECT id,body,sender FROM messages WHERE thread=$1 AND sender IN ('assistant','operator','system')
          ORDER BY id DESC LIMIT 1`,
          [row.id]
        );
        return { last, status: row.status };
      });
      if (!result || c.ending) return;
      const { last, status } = result;
      report(c, 'changed', { status });
      if (last && BigInt(last.id) > c.seen) {
        c.seen = BigInt(last.id);
        void speak(c, last.body);
      }
    } catch {
      void hangup(c);
    }
  }
  function listenTo(c, op, keypad = false) {
    c.inbound = c.inbound
      .then(async () => {
        if (c.ending) return;
        const text = await op();
        if (!text || c.ending) return;
        await within(c, (q, release, row) =>
          dialog.post(q, release, row, { action: 'ask', args: { text }, nonce: randomUUID() }, keypad)
        );
      })
      .catch((e) => {
        if (c.ending) return;
        if (e.status === 409) void speak(c, '该时间已不可预约，请按一重选。');
        else if (e.status === 502) void speak(c, '预约服务暂时无法核对，请稍后再试，转人工按零。');
        else if ([410, 403].includes(e.status)) void hangup(c);
        else report(c, 'keypad');
      });
  }
  async function setup(peer, m, link, rtp) {
    const org = link.org;
    const media = await socket();
    let ready;
    try {
      ready = await db.tx(org, null, async (q) => {
        const release = await current(q, 'phone', true);
        const b = await connections.active(q, 'phone', 'book');
        check(
          (b.driver === 'gateway' || (b.driver === 'native' && !!b.calendarPath)) && b.mode === 'sandbox',
          403
        );
        const { row } = await dialog.create(q, release, {
          peer: digest(org + ':sip:' + m.call),
          bindingRevision: b.revision,
          smsAllowed: b.actions.includes('sms'),
        });
        await q.audit('phone.accept', row.id, { codec: 'PCMU', dtmf: !!rtp.dtmf });
        return {
          id: row.id,
          generation: release.generation,
          binding: b.revision,
          profile: release.config.voice || 'auto',
          voice: release.config.voice !== 'mute' && release.config.engine !== 'text',
        };
      });
    } catch (e) {
      media.close();
      throw e;
    }
    const out = packets();
    const c = {
      ...ready,
      peer,
      message: m,
      call: m.call,
      tag: token(12),
      org,
      media,
      turn: 0,
      seen: 0n,
      started: Date.now(),
      last: Date.now(),
      answer: sdp(media.address().port, rtp.dtmf),
      inbound: Promise.resolve(),
      confirmed: false,
      dtmf: new Set(),
      audio: [],
      output: sounder((bytes, first) => send(media, out.sound(bytes, first), rtp.port)),
    };
    dialogMap.set(m.call, c);
    c.detector = detector(
      () => interrupt(c),
      (bytes) => {
        const turn = c.turn;
        listenTo(c, async () => {
          const text = await recognize(bytes);
          if (turn !== c.turn) return;
          if (!text) {
            void speak(c, '没有听清，请再说一次或按一预约，按零转人工。');
            return;
          }
          return text;
        });
      }
    );
    c.changed = (name) => {
      if (name === 'phone') void hangup(c);
    };
    c.disabled = () => {
      void hangup(c);
    };
    c.refresh = () => {
      void update(c);
    };
    db.events.on(c.org + ':release', c.changed);
    db.events.on(c.org + ':phone.disabled', c.disabled);
    db.events.on(c.org + ':thread.' + c.id, c.refresh);
    c.expires = setInterval(() => {
      if (Date.now() - c.last > 90000 || Date.now() - c.started > 600000) void hangup(c);
    }, 1000);
    media.on('message', (bytes, rinfo) => {
      if (!c.confirmed || c.ending || rinfo.address !== loop || rinfo.port !== rtp.port) return;
      const p = parsePacket(bytes);
      if (!p) return;
      c.last = Date.now();
      if (p.pt === 0 && p.bytes.length === 160) {
        if (!c.voice) return;
        if ((c.seq !== undefined && ((p.seq - c.seq) & 65535) > 32767) || p.seq === c.seq) return;
        c.seq = p.seq;
        c.detector.add(p.bytes);
      } else if (
        rtp.dtmf &&
        p.pt === rtp.dtmf &&
        p.bytes.length === 4 &&
        p.bytes[0] < 10 &&
        p.bytes[1] & 128 &&
        p.bytes.readUInt16BE(2) >= 320
      ) {
        const id = p.source + ':' + p.stamp + ':' + p.bytes[0];
        if (c.dtmf.has(id) || c.dtmf.size >= 80) return;
        c.dtmf.add(id);
        interrupt(c);
        c.detector.reset();
        report(c, 'digit');
        listenTo(c, () => String(p.bytes[0]), true);
      }
    });
    if (draining) {
      await hangup(c);
      return;
    }
    accepted(c);
    let count = 0;
    const retry = () => {
      if (c.confirmed || c.ending) return;
      if (++count === 7) {
        void hangup(c);
        return;
      }
      accepted(c);
      c.ring = setTimeout(retry, Math.min(4000, 500 * 2 ** count));
    };
    c.ring = setTimeout(retry, 500);
  }
  async function incoming(raw, peer) {
    if (draining || peer.address !== loop) return;
    const m = parseSip(raw);
    if (!m || m.call.length > 180 || m.first.startsWith('SIP/2.0')) return;
    const match = m.first.match(/^([A-Z]+) sip:([\w-]+)@127\.0\.0\.1(?::\d+)? SIP\/2\.0$/);
    if (!match || !m.headers.cseq.endsWith(' ' + match[1])) return response(peer, m, '400 Bad Request');
    const [, method, route] = match;
    const found = dialogMap.get(m.call);
    if (found && (found.peer.port !== peer.port || found.message.headers.from !== m.headers.from))
      return response(peer, m, '481 Call Does Not Exist');
    if (method === 'INVITE') {
      if (found)
        return found.message.headers.cseq === m.headers.cseq
          ? accepted(found)
          : response(peer, m, '488 Not Acceptable Here');
      if (opening.has(m.call)) return response(peer, m, '100 Trying');
      if (dialogMap.size + opening.size >= maxCalls) return response(peer, m, '486 Busy Here');
      const rtp = offer(m.body);
      if (!rtp || m.headers['content-type'] !== 'application/sdp')
        return response(peer, m, '488 Not Acceptable Here');
      if (!/^[\w-]{24}$/.test(route)) return response(peer, m, '404 Not Found');
      opening.add(m.call);
      try {
        response(peer, m, '100 Trying');
        const link = await db.resolve(route);
        if (link?.channel !== 'phone') return response(peer, m, '404 Not Found');
        await setup(peer, m, link, rtp);
      } catch {
        return response(peer, m, '480 Temporarily Unavailable');
      } finally {
        opening.delete(m.call);
      }
    } else if (method === 'OPTIONS')
      response(peer, m, '200 OK', undefined, '', ['Allow: INVITE, ACK, BYE, OPTIONS']);
    else if (!found || !m.headers.to.includes(';tag=' + found.tag))
      return response(peer, m, '481 Call Does Not Exist');
    else if (method === 'ACK') {
      if (!found.confirmed) {
        found.confirmed = true;
        clearTimeout(found.ring);
        report(found, 'connected');
        void update(found);
      }
    } else if (method === 'BYE') {
      response(peer, m, '200 OK');
      await hangup(found, true);
    } else response(peer, m, '405 Method Not Allowed');
  }
  signal.on('message', (raw, peer) => void incoming(raw, peer).catch(() => {}));
  return {
    port: listen,
    active: () => dialogMap.size,
    async close() {
      draining = true;
      await Promise.all([...dialogMap.values()].map((c) => hangup(c)));
      signal.close();
    },
  };
}
