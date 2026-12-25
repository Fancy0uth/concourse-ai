/* Concourse standalone external-site embed. No framework, third party cookie or parent document HTML required. */
(() => {
  'use strict';
  const script = document.currentScript;
  const key = script?.dataset.channel;
  if (!/^[\w-]{24}$/.test(key || '') || !script.src) return;
  const origin = new URL(script.src).origin;
  const base = origin + '/p/' + key + '/api/';
  const prefix = 'livex:' + key + ':';
  if (document.querySelector('livex-support[data-channel="' + key + '"]')) return;
  const memory = new Map();
  function get(k, tab = false) {
    try {
      return (tab ? sessionStorage : localStorage).getItem(prefix + k);
    } catch {
      return memory.get(k) || null;
    }
  }
  function put(k, val, tab = false) {
    try {
      const place = tab ? sessionStorage : localStorage;
      if (!val) place.removeItem(prefix + k);
      else place.setItem(prefix + k, String(val));
    } catch {
      if (val) memory.set(k, String(val));
      else memory.delete(k);
    }
  }
  const host = document.createElement('livex-support');
  host.dataset.channel = key;
  const root = host.attachShadow({ mode: 'open' });
  const tag = (name, text, cls) => {
    const node = document.createElement(name);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const btn = (text, fn, cls = '') => {
    const el = tag('button', text, cls);
    el.type = 'button';
    el.onclick = fn;
    return el;
  };
  const money = (amount) => '¥' + (amount / 100).toFixed(2);
  const style = tag(
    'style',
    `
    :host{all:initial;color:#182825;--brand:#145d49;--fg:white;--muted:#526861;font:14px/1.52 'Segoe UI','Microsoft YaHei UI',sans-serif}
    *{box-sizing:border-box}button,input,select,a{font:inherit}button,a,select{cursor:pointer}
    [hidden]{display:none!important}button{border:1px solid #d6e3de;background:white;color:#184437;border-radius:10px;font-weight:520;padding:8px 11px}
    button:not(:disabled):hover{filter:brightness(.96)}button:disabled{opacity:.45;cursor:default}button:focus-visible,a:focus-visible{outline:3px solid #65a9ee;outline-offset:2px}
    .open,section{position:fixed;z-index:2147483000;right:23px;bottom:23px;box-shadow:0 12px 52px #102d2736}
    .open{background:var(--brand);color:var(--fg);padding:8px 18px 8px 8px;display:flex;align-items:center;gap:10px;border:0;border-radius:80px;font-weight:600;max-width:calc(100vw - 36px)}
    .open img{width:41px;height:41px;border-radius:50%;object-fit:cover;object-position:50% 14%;border:1px solid #fff5}
    section{border-radius:22px;overflow:hidden;background:white;display:flex;flex-direction:column;width:min(387px,calc(100vw - 32px));height:min(635px,calc(100dvh - 42px));border:1px solid #142c2519}
    header,footer,.line,form,.tools{display:flex;align-items:center;gap:9px}header{background:var(--brand);color:var(--fg);padding:15px 16px}
    header strong{flex:1;min-width:0;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;font-size:16px}header button{background:none;border:none;color:inherit;font-size:23px;padding:1px 7px}
    header span{font-size:12px;opacity:.9}main{flex:1;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;padding:15px}
    article{display:flex;flex-direction:column;align-items:flex-start;gap:5px;margin-bottom:15px}article:last-child{margin-bottom:0}
    article>p{margin:0;white-space:pre-wrap;background:#f1f5f3;max-width:95%;border-radius:4px 14px 14px;padding:10px 12px;overflow-wrap:anywhere}
    article.visitor{align-items:flex-end}article.visitor>p{background:var(--brand);color:var(--fg);border-radius:14px 4px 14px 14px}
    article.operator p{background:#e0f4eb}small{font-size:12px;color:var(--muted)}
    .choices{display:flex;flex-wrap:wrap;width:100%;gap:6px;margin-top:4px}.choices button,.choices a,.choices select{font-size:12px}
    .item{width:100%;border:1px solid #dce7e1;border-radius:13px;padding:11px;display:grid;gap:6px}
    .item .line{flex-wrap:wrap}.item select{padding:6px;border:1px solid #dbe8e2;border-radius:9px;max-width:52%}
    .choices a{color:#155949;padding:9px}form{padding:11px 13px 4px;border-top:1px solid #e0e9e5}
    input{flex:1;min-width:0;padding:10px 12px;border-radius:10px;background:#f1f5f4;border:1px solid #e8f0eb;color:#102c24;font-size:15px}
    form button,.primary{background:var(--brand);color:var(--fg);border:1px solid transparent}
    footer{padding:5px 12px 9px;justify-content:space-between;gap:4px;flex-wrap:wrap}
    footer button,.tools button{background:none;border:0;padding:6px 3px;font-size:12px;color:#325849}
    .warn{padding:9px 13px;margin:0;background:#fff3e2;color:#663d12;font-size:12px}
    .tools{flex-wrap:wrap;padding:5px 13px;border-top:1px solid #e7eeea;background:#fbfcfb;font-size:12px}
    .tools span{flex:1}.tools button{font-weight:600}
    @media(max-width:480px){section{inset:auto 8px max(8px,env(safe-area-inset-bottom));width:calc(100vw - 16px);height:calc(100dvh - 24px)}.open{right:14px;bottom:16px}input{font-size:16px}}
  `
  );
  const opening = btn('', () => open('manual'), 'open');
  opening.setAttribute('aria-label', '打开在线顾问');
  const panel = tag('section');
  panel.hidden = true;
  panel.setAttribute('aria-label', '在线顾问');
  panel.setAttribute('role', 'dialog');
  const header = tag('header'),
    title = tag('strong'),
    status = tag('span');
  const dismiss = btn('×', close);
  dismiss.setAttribute('aria-label', '收起对话');
  header.append(title, status, dismiss);
  const main = tag('main');
  main.setAttribute('role', 'log');
  main.setAttribute('aria-label', '访客消息');
  const warning = tag('p', '', 'warn');
  warning.hidden = true;
  warning.setAttribute('role', 'status');
  const tools = tag('div', '', 'tools');
  const form = tag('form'),
    input = tag('input'),
    send = tag('button', '发送');
  let draftRevision = 0;
  input.addEventListener('input', () => {
    draftRevision++;
  });
  input.maxLength = 1000;
  input.placeholder = '请输入你的问题';
  input.autocomplete = 'off';
  input.setAttribute('aria-label', '向顾问提问');
  form.append(input, send);
  const footer = tag('footer');
  panel.append(header, main, tools, warning, form, footer);
  root.append(style, opening, panel);
  let config,
    thread,
    keyValue = get('session', true),
    busy = false,
    epoch = 0,
    abort,
    blockTimer,
    backoff,
    disposed = false;
  const notify = (text) => {
    warning.textContent = text;
    warning.hidden = !text;
  };
  async function request(path, body, secret = keyValue) {
    const response = await fetch(base + path, {
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal: AbortSignal.timeout(26000),
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
      headers: {
        ...(secret ? { Authorization: 'Bearer ' + secret } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
    const value = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = Error(value.error || '服务暂时不可用');
      error.status = response.status;
      throw error;
    }
    return value;
  }
  const attachments = new Set();
  function clearAttachments() {
    for (const release of attachments) release();
    attachments.clear();
  }
  function mediaLink(line, ref) {
    if (!ref?.media || !/^kb-[a-f0-9-]{36}$/.test(ref.id)) return;
    const clip = ref.media.kind === 'video';
    const open = btn(clip ? '查看讲解视频' : '查看步骤图', async () => {
      open.disabled = true;
      const controller = new AbortController();
      let url, node;
      const release = () => {
        controller.abort();
        if (url) URL.revokeObjectURL(url);
        if (node) {
          if (clip) node.pause();
          node.removeAttribute('src');
          node.remove();
        }
        open.disabled = false;
      };
      attachments.add(release);
      try {
        const res = await fetch(base + 'answer/' + ref.id, {
          headers: { Authorization: 'Bearer ' + keyValue },
          credentials: 'omit',
          mode: 'cors',
          cache: 'no-store',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          signal: controller.signal,
        });
        if (
          !res.ok ||
          res.headers.get('content-type')?.split(';')[0] !== (clip ? 'video/webm' : 'image/jpeg')
        )
          throw Error();
        const body = await res.blob();
        if (controller.signal.aborted || !line.isConnected || panel.hidden) return;
        node = tag(clip ? 'video' : 'img');
        node.setAttribute('aria-label', ref.media.alt);
        if (clip) {
          node.controls = true;
          node.playsInline = true;
        } else node.alt = ref.media.alt;
        node.src = url = URL.createObjectURL(body);
        node.style.cssText = 'width:100%;height:auto;max-height:240px;object-fit:contain;border-radius:9px';
        const reveal = () => line.scrollIntoView({ block: 'nearest' });
        if (clip) node.onloadedmetadata = reveal;
        else node.onload = reveal;
        line.append(node);
      } catch {
        if (!controller.signal.aborted) {
          notify('附件已撤回或暂不可用。');
          open.disabled = false;
        }
      }
    });
    line.append(open, tag('small', ref.media.alt));
  }
  function forget() {
    clearAttachments();
    epoch++;
    abort?.abort();
    clearTimeout(backoff);
    keyValue = null;
    thread = undefined;
    put('session', null, true);
  }
  function invalid() {
    forget();
    main.replaceChildren();
    tools.replaceChildren();
    form.hidden = true;
    status.textContent = '已断开';
    notify('渠道已更新或会话已结束，请重新连接。');
    footer.replaceChildren(
      btn('重新连接', () => start('manual')),
      btn('关闭', close)
    );
  }
  function richText(text) {
    const paragraph = tag('p');
    for (const segment of text.split(/(\*\*[^*]+\*\*)/g)) {
      if (segment.startsWith('**') && segment.endsWith('**'))
        paragraph.append(tag('strong', segment.slice(2, -2)));
      else paragraph.append(document.createTextNode(segment));
    }
    return paragraph;
  }
  function draw(row, force = false) {
    if (disposed) return;
    if (!force && thread && (row.id !== thread.id || new Date(row.updated_at) < new Date(thread.updated_at)))
      return;
    const bottom = main.scrollHeight - main.scrollTop - main.clientHeight < 65;
    const old = main.scrollTop;
    clearAttachments();
    thread = row;
    const closed = row.status === 'closed',
      bot = row.status === 'bot';
    status.textContent = { human: '人工接待', waiting: '等待坐席', bot: '智能接待', closed: '已结束' }[
      row.status
    ];
    main.replaceChildren();
    tools.replaceChildren();
    footer.replaceChildren();
    for (const m of row.messages) {
      const line = tag('article', null, m.sender);
      line.append(
        tag('small', m.sender === 'visitor' ? '我' : m.sender === 'operator' ? '人工坐席' : config.name),
        richText(m.body)
      );
      if (!closed) mediaLink(line, m.reference);
      if (bot && m.cards?.length) {
        const cards = tag('div', null, 'choices');
        for (const c of m.cards) {
          if (c.type === 'action') {
            if (c.action === 'quote') continue; // The fixed cart uses the current contents and coupon.
            const b = btn(c.label, () => act(c.action, c.args));
            b.disabled = ['confirm', 'decline'].includes(c.action) && c.args.quoteId !== row.cart?.quote?.id;
            cards.append(b);
          } else if (c.type === 'account') {
            const a = tag('a', c.label);
            a.href = origin + '/?entry=' + key + '#subscription';
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            cards.append(a);
          } else if (c.type === 'product') {
            const item = tag('div', null, 'item'),
              group = tag('div', null, 'line');
            item.append(
              tag(
                'small',
                c.source + ' · ' + (c.updated ? new Date(c.updated).toLocaleString('zh-CN') : '时间待核对')
              ),
              tag(
                'small',
                [c.sku, c.aisle, c.sizes.map(([s, n]) => s + ' 余' + n).join(' / ')]
                  .filter(Boolean)
                  .join(' · ')
              ),
              tag('strong', c.name),
              tag('small', c.highlight),
              tag('strong', money(c.price))
            );
            group.append(btn('选中此款', () => act('select', { sku: c.sku })));
            if (config.tools.includes('checkout') && config.agents.includes('sales')) {
              const size = tag('select');
              size.setAttribute('aria-label', c.name + '规格');
              for (const [s, n] of c.sizes) {
                const option = tag('option', s + ' · 余 ' + n);
                option.value = s;
                size.append(option);
              }
              size.value = c.preferred;
              group.append(
                size,
                btn('加购', () => act('line', { sku: c.sku, size: size.value, qty: 1 }), 'primary')
              );
            }
            item.append(group);
            cards.append(item);
          }
        }
        line.append(cards);
      }
      main.append(line);
    }
    for (const c of row.cases) {
      const progress = {
        new: '新建',
        open: '处理中',
        pending: '等待回复',
        hold: '暂挂',
        solved: '已解决',
        closed: '已关闭',
      }[c.externalState];
      const state = c.status === 'resolved' ? ' · 内部已结案' : '';
      main.append(
        tag(
          'small',
          '服务单 ' +
            c.id.slice(0, 8) +
            (c.external ? ' · 外部工单 #' + c.external : ' · 已登记') +
            (progress ? ' · ' + progress : '') +
            state
        )
      );
    }
    if (row.cart?.lines.length && bot) {
      tools.append(
        tag('span', '试用购物车 · ' + money(row.cart.subtotal)),
        btn(row.cart.couponAvailable ? '使用优惠并核价' : '核价结账', () =>
          act('quote', { coupon: row.cart.couponAvailable })
        )
      );
    }
    if (config.leadCapture && !closed) {
      const contact = btn('申请联系', async () => {
        contact.disabled = true;
        try {
          const { ticket } = await request('contact', {});
          if (!contact.isConnected || panel.hidden) return;
          const link = tag('a', '前往独立页面填写（5 分钟内有效）');
          link.href = origin + '/#contact=' + encodeURIComponent(ticket);
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          contact.replaceWith(link);
        } catch {
          notify('请重新进入对话。');
          contact.disabled = false;
        }
      });
      tools.append(contact);
    }
    tools.hidden = !tools.childNodes.length;
    form.hidden = closed;
    if (closed) {
      footer.append(
        btn('新会话', () => {
          forget();
          void start('manual');
        })
      );
      if (!row.rating)
        for (let i = 1; i <= 5; i++) footer.append(btn(i + ' 星', () => act('rate', { rating: i })));
      else footer.append(tag('small', '谢谢你的评价'));
    } else {
      if (bot) footer.append(btn('转人工', () => act('handoff')));
      footer.append(
        btn('已解决', () => act('finish', { resolved: true })),
        btn('结束', () => act('finish'))
      );
    }
    footer.append(
      btn(get('optout') ? '恢复主动接待' : '不再主动弹出', () => {
        put('optout', get('optout') ? null : '1');
        clearTimeout(blockTimer);
        draw(row);
      })
    );
    main.scrollTop = bottom || force ? main.scrollHeight : old;
  }
  async function act(action, args = {}, submitted) {
    if (busy || !keyValue) return;
    busy = true;
    send.disabled = true;
    notify('');
    const seq = epoch,
      body = { action, args, nonce: crypto.randomUUID() };
    try {
      const row = await request('action', body).catch((e) => {
        if (e.status || seq !== epoch) throw e;
        return request('action', body);
      });
      if (seq !== epoch) return;
      if (submitted === draftRevision) {
        input.value = '';
        draftRevision++;
      }
      draw(row, true);
      return true;
    } catch (e) {
      if ([401, 410].includes(e.status)) invalid();
      else notify(e.status ? e.message : '请求未确认，请检查网络并重新连接。');
    } finally {
      busy = false;
      send.disabled = false;
    }
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    if (input.value.trim()) void act('ask', { text: input.value.trim() }, draftRevision);
  };
  panel.onkeydown = (e) => {
    if (e.key === 'Escape') close();
  };
  async function watch() {
    abort?.abort();
    clearTimeout(backoff);
    abort = new AbortController();
    const { signal } = abort,
      seq = epoch;
    try {
      const res = await fetch(base + 'events', {
        headers: { Authorization: 'Bearer ' + keyValue },
        signal,
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
      });
      if ([401, 410, 403].includes(res.status)) {
        invalid();
        return;
      }
      if (!res.ok || !res.body) throw Error();
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = '';
      while (!signal.aborted && seq === epoch) {
        const { value, done } = await reader.read();
        if (done) break;
        const frames = (buf + value).split('\n\n');
        buf = frames.pop() || '';
        if (frames.includes('data: revoked')) return invalid();
        if (frames.some((v) => v === 'data: ready' || v === 'data: refresh')) {
          const fresh = await request('current');
          if (seq === epoch && !signal.aborted) draw(fresh);
        }
      }
    } catch (e) {
      if ([401, 410, 403].includes(e.status)) return invalid();
    }
    if (!signal.aborted && seq === epoch && !panel.hidden) backoff = setTimeout(watch, 1600);
  }
  function close() {
    clearAttachments();
    if (config?.leadCapture && thread) draw(thread);
    panel.hidden = true;
    opening.hidden = false;
    opening.focus({ preventScroll: true });
    abort?.abort();
    clearTimeout(backoff);
    clearTimeout(blockTimer);
    put('last', Date.now());
  }
  function open(reason) {
    if (!panel.hidden || disposed) return;
    if (
      reason !== 'manual' &&
      (get('optout') || Date.now() - Number(get('last')) < config.trigger.cooldown * 1000)
    )
      return;
    put('last', Date.now());
    panel.hidden = false;
    opening.hidden = true;
    if (reason === 'manual') input.focus({ preventScroll: true });
    if (thread) void watch();
    else return start(reason);
  }
  function contextual(type, sku) {
    if (!config.trigger.enabled || disposed) return;
    if (type === 'checkout') {
      clearTimeout(blockTimer);
      blockTimer = setTimeout(() => open('checkout'), config.trigger.checkoutSeconds * 1000);
    } else if (type === 'cancel' && config.trigger.cancellation) open('cancel');
    else if (type === 'product' && /^[a-zA-Z0-9_-]{1,60}$/.test(sku || '')) {
      const name = 'visits:' + sku;
      const hits = Number(get(name, true) || 0) + 1;
      put(name, hits % config.trigger.views, true);
      if (hits >= config.trigger.views) open('repeat');
    } else if (type === 'leave') clearTimeout(blockTimer);
  }
  function context(e) {
    contextual(e.detail?.type, e.detail?.sku);
  }
  async function start(reason) {
    if (busy) return;
    const seq = ++epoch;
    busy = true;
    send.disabled = true;
    notify('');
    try {
      config = await request('config', null, null);
      title.textContent = config.name;
      let row;
      if (keyValue) {
        try {
          row = await request('current');
        } catch (e) {
          if (![410, 401].includes(e.status)) throw e;
          keyValue = null;
          put('session', null, true);
        }
      }
      if (!row) {
        const result = await request('start', { generation: config.generation, trigger: reason }, null);
        keyValue = result.secret;
        put('session', keyValue, true);
        row = result.thread;
      }
      if (seq !== epoch || disposed) return;
      draw(row, true);
      if (!panel.hidden) void watch();
    } catch {
      invalid();
    } finally {
      busy = false;
      send.disabled = false;
    }
  }
  let searchBox;
  function installSearch() {
    const id = script.dataset.search;
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(id || '')) return;
    const point = document.getElementById(id);
    if (!point) return;
    searchBox = tag('div');
    const area = searchBox.attachShadow({ mode: 'open' });
    const localStyle = tag(
      'style',
      `:host{display:block;width:100%}form{font:15px/1.5 system-ui,sans-serif;color:#223833;margin:16px 0}label{font-weight:600}
    div{display:flex;gap:6px;flex-wrap:wrap;border:1px solid #a8bdb7;background:#fff;border-radius:12px;padding:6px;margin-top:6px}
    div:focus-within{outline:2px solid var(--brand);outline-offset:3px}
    input{font:inherit;flex:1 1 150px;padding:8px;min-width:0;width:0;outline:0;border:0;background:white;color:#102820}
    button{font:inherit;cursor:pointer;color:var(--fg);background:var(--brand);border:none;border-radius:8px;padding:10px 14px}
    small{font-size:12px}button:disabled{opacity:.65;cursor:progress}`
    );
    for (const name of ['--brand', '--fg'])
      searchBox.style.setProperty(name, host.style.getPropertyValue(name));
    const form = tag('form'),
      label = tag('label', '搜索帮助中心'),
      row = tag('div'),
      field = tag('input'),
      submit = tag('button', '向顾问提问');
    form.setAttribute('role', 'search');
    field.type = 'search';
    field.required = true;
    field.id = 'lx-search';
    label.htmlFor = field.id;
    field.autocomplete = 'off';
    field.maxLength = 500;
    field.placeholder = '输入问题，查询服务资料';
    const hint = tag('small', '提交后将开启客服对话。请勿填写个人隐私信息。');
    hint.setAttribute('role', 'status');
    row.append(field, submit);
    form.append(label, row, hint);
    area.append(localStyle, form);
    point.append(searchBox);
    let revision = 0;
    field.oninput = () => revision++;
    form.onsubmit = async (e) => {
      e.preventDefault();
      const text = field.value.trim(),
        sent = revision;
      if (!e.isTrusted || !text || submit.disabled || disposed) return;
      submit.disabled = true;
      try {
        if (panel.hidden) await open('manual');
        if (disposed || panel.hidden) return;
        if (thread?.status === 'closed' && !busy) {
          forget();
          await start('manual');
        }
        if (!thread || busy || !keyValue) {
          hint.textContent = '顾问正在连接，请稍后再试。';
          return;
        }
        const ok = await act('ask', { text });
        if (ok && revision === sent) {
          field.value = '';
          revision++;
        }
        hint.textContent = ok ? '已提交，可在对话窗口继续追问。' : '未确认发送，请检查顾问窗口。';
      } finally {
        submit.disabled = false;
      }
    };
  }
  function dispose() {
    clearAttachments();
    searchBox?.remove();
    disposed = true;
    abort?.abort();
    clearTimeout(blockTimer);
    clearTimeout(backoff);
    window.removeEventListener('livex:context', context);
    host.remove();
  }
  script.addEventListener('livex:destroy', dispose, { once: true });
  void request('config', null, null)
    .then((value) => {
      if (value.channel !== 'widget' || disposed) return;
      config = value;
      const img = tag('img');
      if (config.portrait.startsWith('/p/')) img.crossOrigin = 'anonymous';
      img.src = origin + config.portrait;
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      opening.append(img, tag('span', '在线顾问'));
      host.style.setProperty('--brand', config.accent);
      const [r, g, b] = [1, 3, 5]
        .map((i) => parseInt(config.accent.slice(i, i + 2), 16) / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      host.style.setProperty('--fg', 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.183 ? '#091716' : 'white');
      document.body.append(host);
      installSearch();
      window.addEventListener('livex:context', context);
      const url = new URL(location.href);
      if (config.widget === 'open') open('open');
      if (url.searchParams.has('product')) contextual('product', url.searchParams.get('product'));
      if (/\/checkout\/?$/.test(url.pathname) || url.searchParams.has('checkout')) contextual('checkout');
      if (/\/cancel\/?$/.test(url.pathname) || url.searchParams.has('cancel')) contextual('cancel');
    })
    .catch(() => {
      script.dispatchEvent(new Event('livex:unavailable'));
    });
})();
