import { handoffRequested } from '../contact-intent.mjs';
import { suggest } from './semantic.mjs';
import {
  productMatches,
  unresolvedItem,
  itemClarification,
  asksForRunningGear,
  runningChoices,
  askedSize,
  coatQuery,
  variety,
  categoryTitle,
  branchQuestion,
  branchAnswer,
  purchaseRefused,
  measurementQuestion,
  measurementAnswer,
  uncertainApparelQuery,
  severalSizes,
  askOneSize,
} from '../products.mjs';
import { check, str, clean, integer, uuid, fundsGuard } from './base.mjs';
import { answerFromHit } from '../knowledge.mjs';
import { guidance, confirmedSteps } from './guidance.mjs';
import { selectSlot, clearOffer } from './phone/availability.mjs';
import { COUPON, offerSummary } from '../commerce.mjs';

export const button = (label, action, args = {}) => ({ type: 'action', label, action, args });
const transfer = button('转人工', 'handoff');
const support = [button('提交工单', 'ticket'), transfer];
const note = (text, cards = [], source) => ({ text, cards, source });
function askGroup(list) {
  const groups = [...new Set(list.map((i) => categoryTitle(i.category)))].slice(0, 8);
  if (!groups.length) return note('门店尚未导入商品。可以联系人工核实。', [transfer]);
  return note(
    '您想比较哪类商品？也可以告诉我预算和需要的规格。',
    groups.map((label) => button(label, 'ask', { text: '比较' + label }))
  );
}
const display = (n) => '¥' + (n / 100).toFixed(2);
function enabled(config, tool, agent) {
  check(config.tools.includes(tool) && config.agents.includes(agent), 403, '发布版本未开放这项操作。');
}
export function allow(config, agent) {
  check(config.agents.includes(agent), 403, '此服务暂未开放。');
  return agent;
}
function findGroup(text) {
  if (coatQuery(text) || /衣服|服装|卫衣|外套|球衣|夹克|试穿|hoodie|jacket/i.test(text)) return 'apparel';
  if (/puma|跑步|鞋|球鞋|慢跑|竞速|运动/i.test(text)) return 'shoe';
  if (/摄像|相机|wyze|监控|夜视|宠物摄像|云台/i.test(text)) return 'camera';
  if (/太阳镜|镜框|墨镜|眼镜/.test(text)) return 'eyewear';
  if (/沙发|灯|桌|椅|边几|家居|家具/.test(text)) return 'home';
}
const categories = {
  apparel: ['Apparel'],
  shoe: ['Running', 'Racing'],
  camera: ['Smart Home'],
  eyewear: ['Eyewear'],
  home: ['Spaces'],
};
const titles = { apparel: '服装', shoe: '跑鞋', camera: '摄像机', eyewear: '太阳镜', home: '家居' };
export const focusedSku = ({ agent, state }) =>
  agent === 'support' && state.issue ? state.supportSku : state.sku;
function supportModel(state, sku) {
  if (state.supportSku !== sku) {
    delete state.steps;
    delete state.guidance;
    delete state.confirmed;
  }
  state.supportSku = sku;
  delete state.models;
}
function product(item, size) {
  const sizes = Object.entries(item.stockBySize).filter(([, n]) => n > 0);
  const selected = sizes.find(([s]) => s === size) || sizes[0];
  return {
    type: 'product',
    sku: item.sku,
    name: item.name,
    highlight: item.highlight,
    price: Math.round(item.price * 100),
    aisle: item.aisle,
    source:
      [
        ...new Set(
          (size ? [selected] : sizes).map(([s]) => item.stockSources?.[s] || item.source || 'T2 样例目录')
        ),
      ].join(' / ') +
      ' · v' +
      item.version,
    sizes: size ? [selected] : sizes,
    preferred: selected[0],
    updated: (size ? [selected] : sizes).map(([s]) => item.stockTimes?.[s] || item.updatedAt).sort()[0],
  };
}
function compare(config, row, t, text) {
  enabled(config, 'catalog', 'discovery');
  row.agent = 'discovery';
  const state = row.state;
  const list = t.state.inventory;
  const hits = productMatches(list, text);
  if (unresolvedItem(text, hits)) return note(itemClarification(), [transfer]);
  if (severalSizes(text)) return note(askOneSize(), [transfer]);
  const own = hits.length
    ? Object.keys(categories).find((g) => categories[g].includes(hits[0].category))
    : null;
  const group = own || (hits.length ? 'category:' + hits[0].category : findGroup(text)) || state.group;
  if (!group) return askGroup(list);
  const title = titles[group] || group.slice(9);
  const reset = state.group !== group || /重选|不限|重来/.test(text);
  if (reset) {
    delete state.size;
    delete state.budget;
    delete state.selectedSkus;
  }
  state.group = group;
  if (hits.length || coatQuery(text) || /球衣|\bjerseys?\b/i.test(text)) {
    state.selectedSkus = hits.slice(0, 2000).map((i) => i.sku);
  }
  const size = askedSize(text);
  if (size) state.size = size;
  const budget = text.match(
    /(?:不超过|预算|以内|低于|最多|¥)[约为在：: ]*(\d{1,6})|(\d{2,6})\s*元?(?:内|以内|以下|左右)/
  );
  if (budget) state.budget = Number(budget[1] || budget[2]);
  const restricted = state.selectedSkus && new Set(state.selectedSkus);
  const matches = list.filter(
    (i) =>
      (restricted ? restricted.has(i.sku) : (categories[group] || [title]).includes(i.category)) &&
      (!state.budget || i.price <= state.budget)
  );
  const options = matches.filter((i) =>
    state.size ? i.stockBySize[state.size] > 0 : Object.values(i.stockBySize).some((n) => n > 0)
  );
  let choices = options.sort((a, b) => a.price - b.price);
  if (group === 'eyewear') {
    const color = t.state.inventory.find(
      (i) => i.category === 'Eyewear' && i.color && text.includes(i.color)
    )?.color;
    if (color) choices = choices.filter((item) => item.color === color);
    choices = choices.filter(
      (item, index) =>
        choices.findIndex((other) => (other.family || other.sku) === (item.family || item.sku)) === index
    );
  }
  const cards = variety(choices)
    .slice(0, 4)
    .map((i) => product(i, state.size));
  state.choices = cards.map((c) => c.sku);
  if (!cards.length)
    return note(
      !matches.length
        ? '没有匹配的商品，请调整预算或品类。'
        : state.size && !matches.some((i) => Object.hasOwn(i.stockBySize, state.size))
          ? '没有 ' + state.size + ' 这个规格的记录，请更换规格。'
          : '匹配的商品暂时无货，请更换规格或联系人工。',
      [button('重选' + title, 'ask', { text: '重选' + title + '，不限预算' }), transfer]
    );
  const count = cards.length;
  const lead = count === 1 ? '当前只有一款符合条件。' : '有 ' + count + ' 款可以比较。';
  const extra =
    group === 'shoe' && !state.size ? '告诉我尺码，我会再核对库存。' : '选中一款后可以继续询问或加购。';
  return note(
    (state.budget ? '预算 ¥' + state.budget + '，' : '') +
      (state.size ? state.size + ' 码，' : '') +
      lead +
      extra,
    cards
  );
}

async function search(q, knowledge, c, agent, text, sku, fallback) {
  const [hit] = await knowledge.search(q, text, c, { agent, sku: sku || 'ALL' });
  if (hit) return note(answerFromHit(hit), [], hit);
  const offer = await fallback?.();
  if (offer) return note(offer.text, [button(offer.label, 'ask', { text: offer.question }), transfer], null);
  await q.run(
    `INSERT INTO gaps(question) VALUES($1) ON CONFLICT(tenant_id,question)
    DO UPDATE SET occurrences=gaps.occurrences+1,resolved=null`,
    [text]
  );
}
const pin = (row) =>
  (row.state.basket ??= { kind: 'phone', session: { id: 'digital-' + row.id }, purchaseSource: row.channel });
export function cart(row, t) {
  if (!row.state.basket) return;
  const { member, quote, receipt, lines, couponAvailable, subtotal } = t.shop.snapshot(row.state.basket);
  return { lines, subtotal, couponAvailable, member: !!member, quote, receipt, sandbox: true };
}

export function digital({ knowledge, sales, services, selector }) {
  async function speak(q, release, row, t, text, keypad, selectedModel) {
    const c = release.config;
    const guard = fundsGuard(text);
    if (guard) {
      if (row.channel === 'phone') clearOffer(row.state);
      return note(guard.reason, [transfer]);
    }
    if (handoffRequested(text)) return take(row);
    if (row.channel === 'phone') return phone(q, release, row, text, keypad);
    if (purchaseRefused(text)) return note('已保留原来的选择，没有提交购买请求。');
    // Measurement follow-ups are read-only. They must not authorize a cart
    // action, change the selected SKU or add a product to the list of offers.
    const measured = row.state.lastMeasured;
    delete row.state.lastMeasured;
    const uncertainty = c.tools.includes('catalog') && c.agents.includes('discovery') &&
      uncertainApparelQuery(text, [
        ...productMatches(t.state.inventory, text),
        ...t.state.inventory.filter(item => item.sku === row.state.sku),
      ]);
    if (uncertainty) return note(uncertainty, [transfer]);
    if (measurementQuestion(text) && !branchQuestion(text)) {
      enabled(c, 'catalog', 'discovery');
      row.agent = 'discovery';
      const last = measured?.sku || row.state.sku;
      const result = measurementAnswer(t.state.inventory, text, last ? [last] : row.state.choices,
        measured ? measured.size : row.state.size);
      if (result.item) row.state.lastMeasured = { sku: result.item.sku, size: result.size };
      return note(result.reply, [transfer]);
    }
    if (branchQuestion(text)) {
      enabled(c, 'catalog', 'discovery');
      row.agent = 'discovery';
      const last = row.state.sku ? [row.state.sku] : row.state.choices;
      return note(branchAnswer(t.state.inventory, t.branches, text, last, row.state.size), [transfer]);
    }
    if (/退订|取消订阅|订阅|续费|流失/.test(text)) {
      allow(c, 'retention');
      check(c.tools.includes('subscription'), 403, '未开通订阅管理。');
      row.agent = 'retention';
      return note('请登录后管理本人的订阅。您可以暂停、降级、申请折扣，也可以直接取消。', [
        { type: 'account', label: '登录管理订阅' },
        transfer,
      ]);
    }
    const technical =
      /排障|无法|连不上|报错|故障|指示灯|失败|没反应|坏了|重置|不亮|接入|保修|维修|安装|配网|离线|红灯|断网|\boffline\b|won['’]t connect|can(?:not|['’]t) connect/i.test(
        text
      );
    if (
      !technical &&
      !row.state.issue &&
      c.agents.includes('discovery') &&
      c.tools.includes('catalog') &&
      asksForRunningGear(t.state.inventory, text)
    ) {
      const gear = runningChoices(t.state.inventory);
      row.agent = 'discovery';
      return note(
        gear.message,
        gear.groups.map((label) => button('查看' + label, 'ask', { text: '重选' + label }))
      );
    }
    if (
      !technical &&
      (findGroup(text) ||
        productMatches(t.state.inventory, text).length ||
        (row.state.group && askedSize(text)) ||
        /对比|比较|推荐|款式|预算|\d{2}\s*码|选购|挑选/.test(text)) &&
      c.agents.includes('discovery') &&
      c.tools.includes('catalog')
    )
      return compare(c, row, t, text);
    if (
      /折扣|优惠|入会|会员|领券|购物车|结账|结算|下单|支付|配送|物流|快递|运费|搭配/.test(text) &&
      c.agents.includes('sales') &&
      c.tools.includes('checkout')
    ) {
      row.agent = 'sales';
      if (/配送|物流|快递|运费/.test(text)) {
        const match = await search(q, knowledge, c, 'sales', text, row.state.sku);
        return match || note('目前仅支持门店自提试用订单。配送范围请向人工核实。', [transfer]);
      }
      if (/搭配/.test(text) && c.tools.includes('catalog')) {
        const suggestions = t.state.inventory
          .filter((i) => i.sku !== row.state.sku && Object.values(i.stockBySize).some((n) => n > 0))
          .sort((a, b) => Number(b.category === 'Eyewear') - Number(a.category === 'Eyewear'))
          .slice(0, 2);
        row.state.choices = suggestions.map((i) => i.sku);
        return note(
          suggestions.length ? '这些商品可以一起选购。' : '没有可搭配的在售商品。',
          suggestions.map((i) => product(i))
        );
      }
      const basket = cart(row, t);
      return note(
        offerSummary.replace('手机结算', '结算'),
        [
          !basket?.member && button('同意加入测试会员', 'member', { consent: true }),
          basket?.lines.length && button('核价结账', 'quote', { coupon: !!basket.couponAvailable }),
          c.agents.includes('discovery') && button('比较商品', 'ask', { text: '帮我比较商品' }),
        ].filter(Boolean)
      );
    }
    if (technical && !c.agents.includes('support'))
      return note('当前入口未启用排障服务，可以联系人工核实。', [transfer]);
    const agent = technical || row.state.issue ? 'support' : c.defaultAgent;
    row.agent = agent;
    if (technical) {
      // The basket and support task can refer to different products. Never
      // use a previously purchased shoe as the scope of a camera manual.
      const camera = /摄像|镜头|相机|wyze|配网|云台|camera|\bpan[\s-]*v?3\b/i.test(text);
      const group = camera ? 'camera' : findGroup(text.replaceAll('指示灯', ''));
      const inventory = t.state.inventory;
      const mentioned = inventory.filter((i) => text.toLowerCase().includes(i.sku.toLowerCase()));
      const variants = camera
        ? [
            ...new Set(
              [...text.matchAll(/(?:pan[\s-]*v?|v)\s*(\d{1,3})\b/gi)].map((m) =>
                m[0].toLowerCase().startsWith('pan') ? 'WYZE-CAM-PAN' + m[1] : 'WYZE-CAM-V' + m[1]
              )
            ),
          ]
        : [];
      const explicit =
        mentioned.length === 1
          ? mentioned[0].sku
          : variants.length === 1
            ? inventory.find((i) => i.sku === variants[0])?.sku
            : undefined;
      const relevant = (sku) =>
        sku && (!group || inventory.some((i) => i.sku === sku && categories[group].includes(i.category)));
      // A newly mentioned unknown or ambiguous version invalidates the previous
      // model. Only a deliberate choice from the current list can disambiguate.
      const ambiguous =
        mentioned.length > 1 ||
        variants.length > 1 ||
        (!explicit &&
          (variants.length || (camera && /其他型号|另一款|另外一台|不同型号|different model/i.test(text))));
      const sku =
        selectedModel ||
        (ambiguous ? undefined : explicit || [row.state.supportSku, row.state.sku].find(relevant));
      if (row.state.issue !== text) {
        delete row.state.guidance;
        delete row.state.confirmed;
      }
      supportModel(row.state, sku);
      if (!sku && camera && c.tools.includes('catalog')) {
        row.state.issue = text;
        row.state.models = inventory.filter((i) => i.category === 'Smart Home').map((i) => i.sku);
        if (!row.state.models.length) return note('门店暂无对应的设备型号。请联系人工核实。', [transfer]);
        return note(
          '先确认设备型号，我会按对应的手册排查。',
          row.state.models.map((s) => button(s, 'model', { sku: s }))
        );
      }
      row.state.issue = text;
    }
    const result = await search(
      q,
      knowledge,
      c,
      agent,
      text,
      focusedSku(row),
      technical || row.state.issue
        ? null
        : async () => {
            const offer = await suggest(selector, t.state, c, text);
            if (!offer) return;
            if (
              !(await q.one("SELECT 1 FROM threads WHERE id=$1 AND expires_at>now() AND status='bot'", [
                row.id,
              ]))
            )
              return;
            await q.event(row.channel, row.id + ':' + row.state.turns, 'semantic', {
              kind: offer.kind,
              model: offer.model,
              ms: offer.ms,
            });
            return offer;
          }
    );
    if (result) {
      if (technical || row.state.issue) {
        const steps = guidance(result.source, row.state.supportSku);
        row.state.guidance = steps;
        row.state.confirmed = [];
        result.cards = [
          ...steps.map((s, i) =>
            button('已试第' + (i + 1) + '步 · ' + s.text.slice(0, 24), 'next', { step: s.id })
          ),
          button('已解决', 'finish', { resolved: true }),
          ...(c.tools.includes('ticket') ? support : [transfer]),
        ];
      }
      return result;
    }
    return note(
      '获准的资料里没有找到可靠的答案。我已把问题记入知识缺口，可继续说明或联系人工。',
      c.tools.includes('ticket') ? support : [transfer]
    );
  }
  function take(row) {
    if (row.channel === 'phone') clearOffer(row.state);
    row.status = 'waiting';
    row.handed = true;
    return note('已请求人工协助，当前会话和已尝试步骤会一起转交。');
  }
  async function phone(q, release, row, text, keypad) {
    const c = release.config,
      state = row.state;
    allow(c, 'phone');
    row.agent = 'phone';
    const reply = text.normalize('NFKC').replace(/[，。！、.,!\s]/g, '');
    if (reply === '0') return take(row);
    if (
      (keypad && reply === '6') ||
      /不预约|取消预约|不确认|不同意|不要预约|暂不预约|先不约|取消这次|不想预约|算了/.test(reply)
    ) {
      clearOffer(state);
      return note('没有提交新预约。已预约的时段请按零联系人工核对。');
    }
    const only =
      (keypad && reply === '4') || /^(?:我)?(?:确认|同意)?只预约(?:不要短信|不发短信|就好)?$/.test(reply);
    const both =
      (keypad && reply === '2') ||
      /^(?:我)?(?:同意|确认)预约(?:并|并且|和|与)(?:同意)?(?:接收|接受|收)?(?:测试)?短信$/.test(reply);
    const step =
      (keypad && reply === '3') || /^(?:请)?(?:换|下)(?:一)?(?:个)?(?:时间|时段)?$/.test(reply)
        ? 1
        : (keypad && reply === '5') || /^(?:请)?上(?:一)?个(?:时间|时段)?$/.test(reply)
          ? -1
          : 0;
    const booking = /预约|来店|到店|^1$/.test(reply);
    if (state.booked && (only || both || step || booking))
      return note('本通话已提交预约。需要核对或更改请按零转人工。');
    if (only || both) {
      if (!state.slot || !(Date.now() < state.slotUntil)) {
        clearOffer(state);
        return note('没有待确认的有效时段，请按一重新选择。');
      }
      if (both && state.smsAllowed === false) return note('测试短信未开通。只预约请按四，转人工按零。');
      const item = await services.appointment(q, release, row, {
        slot: state.slot,
        consent: true,
        sms: both,
      });
      clearOffer(state);
      if (!item) return note('该时间已不可预约，请按一重选。');
      state.booked = true;
      return note(
        '预约已提交，服务编号末四位为 ' +
          item.id.slice(-4) +
          '。' +
          (only ? '不发送短信。' : '短信回执待核实。')
      );
    }
    if (state.slot && /确认预约|同意预约|^[24二四]$/.test(reply))
      return note(
        '只预约请说“只预约”或按四。' + (state.smsAllowed === false ? '' : '同意预约并接收测试短信请按二。')
      );
    const need = findGroup(reply);
    const filter = /明天|后天|上午|下午|晚上|\d:\d|[0-9一二三四五六七八九十两]点/.test(reply);
    if (booking || step || (state.slot && (filter || need))) {
      if (!c.tools.includes('appointment')) return take(row);
      if (need) state.lead = { shoe: '运动鞋', eyewear: '眼镜' }[need] || titles[need];
      state.lead ||= '到店咨询';
      const slots = await services.available(q);
      if (!slots.length) return take(row);
      const offer = selectSlot(slots, reply, state, step);
      if (offer.error) {
        clearOffer(state);
        return note(offer.error);
      }
      state.slot = offer.slot;
      state.timeFilter = offer.pref;
      state.slotUntil = Date.now() + 120000;
      const move = offer.next ? '换时段按三。' : offer.prev ? '上一时段按五。' : '';
      const choices = state.smsAllowed === false ? '只预约按四。' : '只预约按四，同意预约和测试短信按二。';
      return note('可预约' + offer.slot + '。' + move + choices + '转人工按零。');
    }
    clearOffer(state);
    const answer = await search(q, knowledge, c, 'phone', text);
    return answer || note('您可以说出到店需求，预约按一，转人工请按零。');
  }

  async function act(q, release, row, t, { action, args, nonce, keypad }) {
    const c = release.config;
    if (action === 'handoff') return take(row);
    if (action !== 'ask') delete row.state.lastMeasured;
    if (action === 'ask') return speak(q, release, row, t, clean(args.text, 1000), keypad);
    if (action === 'book') {
      const item = await services.appointment(q, release, row, args);
      check(item, 409, '该时间已不可预约。');
      clearOffer(row.state);
      row.state.booked = true;
      return note('预约申请已提交。编号 ' + item.id);
    }
    if (action === 'next') {
      await confirmedSteps(q, row.state.supportSku, row.state.guidance, [args.step]);
      row.state.confirmed = [...new Set([...(row.state.confirmed || []), args.step])];
      row.agent = allow(c, 'support');
      return note(
        '已记录 ' + row.state.confirmed.length + ' 个确认步骤。可以继续尝试手册中的其他步骤，或提交工单。',
        c.tools.includes('ticket') ? support : [transfer]
      );
    }
    if (action === 'ticket') {
      check(row.channel !== 'phone', 403);
      if (row.state.issue) row.agent = allow(c, 'support');
      const sku = focusedSku(row);
      const recent = row.state.issue
        ? []
        : await q.all(
            "SELECT body FROM messages WHERE thread=$1 AND sender='visitor' ORDER BY id DESC LIMIT 6",
            [row.id]
          );
      const item = await services.ticket(q, release, {
        thread: row.id,
        subject: '客户支持 · ' + (sku || row.channel),
        channel: row.channel,
        sku,
        steps: await confirmedSteps(q, sku, row.state.guidance, row.state.confirmed),
        body:
          row.state.issue ||
          recent
            .reverse()
            .map((m) => m.body)
            .join('\n')
            .slice(0, 1100) ||
          '需要人工协助',
      });
      return note('已登记服务单 ' + item.id + '。外部编号以回执为准。', [transfer]);
    }
    if (['select', 'model'].includes(action)) {
      const available = action === 'model' ? row.state.models : row.state.choices;
      check(c.tools.includes('catalog') && available?.includes(args.sku), 403, '请从当前推荐中选择。');
      const item = t.state.inventory.find((i) => i.sku === args.sku);
      check(item, 404);
      await q.event(row.channel, row.id + ':' + item.sku, 'selected', { sku: item.sku, thread: row.id });
      if (action === 'model' && row.state.issue) {
        supportModel(row.state, item.sku);
        return speak(q, release, row, t, row.state.issue, undefined, item.sku);
      }
      row.agent = allow(c, 'discovery');
      row.state.sku = item.sku;
      return note(
        '已选择 ' + item.name + '。需要我核对优惠或说明使用方法吗？',
        c.tools.includes('checkout') && c.agents.includes('sales')
          ? [button('查看优惠', 'ask', { text: '有什么优惠' })]
          : []
      );
    }
    enabled(c, 'checkout', 'sales');
    check(
      c.tools.includes('catalog') && ['web', 'app', 'widget'].includes(row.channel),
      403,
      '请使用个人结账入口。'
    );
    row.agent = 'sales';
    const v = pin(row);
    if (action === 'line') {
      const sku = str(args.sku, 64);
      check(
        row.state.choices?.includes(sku) || row.state.sku === sku || v.cart?.some((i) => i.sku === sku),
        409,
        '请先选中商品。'
      );
      const snapshot = t.checkout((shop) =>
        shop.changeLine(v, { sku, size: str(args.size, 42), qty: integer(args.qty, 0, 9) })
      );
      row.state.sku = sku;
      await q.event(row.channel, row.id, 'cart');
      return note(
        '购物车已更新，合计 ' + display(snapshot.subtotal) + '。',
        snapshot.lines.length
          ? [
              button('查看会员优惠', 'ask', { text: '会员优惠' }),
              button('核价结账', 'quote', { coupon: false }),
            ]
          : []
      );
    }
    if (action === 'member') {
      const join = args.consent === true;
      const result = t.checkout((shop) =>
        shop.membership(v, { action: join ? 'enroll' : 'leave', consent: join })
      );
      return note(
        join ? '已加入 30 天测试会员。满 ¥200 可减 ¥30。' : '测试会员已撤销。',
        result.couponAvailable ? [button('使用优惠并核价', 'quote', { coupon: true })] : []
      );
    }
    if (action === 'quote') {
      const snapshot = t.checkout((shop) => shop.quote(v, { coupon: args.coupon === true ? COUPON : null }));
      const { quote } = snapshot;
      return note(
        '试用结算 · ' +
          display(quote.amount) +
          (quote.discount ? '，已减 ' + display(quote.discount) : '') +
          '。自提门店为' +
          quote.store +
          '。确认后扣减试用库存，不会产生真实扣款。',
        [
          button('确认试用订单', 'confirm', { quoteId: quote.id, confirm: true }),
          button('放弃结算', 'decline', { quoteId: quote.id }),
        ]
      );
    }
    if (action === 'confirm' || action === 'decline') {
      if (action === 'confirm') check(args.confirm === true, 400);
      const revision = action === 'confirm' ? await sales.revision(q) : 0;
      const order = t.checkout((shop) =>
        shop.confirm(
          v,
          {
            quoteId: uuid(args.quoteId),
            eventId: uuid(nonce),
            outcome: action === 'confirm' ? 'approved' : 'canceled',
          },
          revision
        )
      );
      if (order.status !== 'approved') {
        delete v.quote;
        return note('已取消本次结算，购物车仍为您保留。');
      }
      const r = order.receipt;
      return note('试用订单 ' + r.id + '，订单金额 ' + display(r.amount) + '，可在' + r.store + '模拟自提。');
    }
    check(false);
  }
  return { act };
}
