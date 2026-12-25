import { guides } from './looks.mjs';
import { mediaCall } from '../media.mjs';
import {
  check,
  pick,
  token,
  integer,
  clean,
  channels,
  toolsAllowed,
  agents,
  can,
  venueCode,
} from './base.mjs';
import { createDefaultState } from '../seed.mjs';
import { answerFromHit } from '../knowledge.mjs';
import {
  choices,
  coverUrl,
  portraitId,
  requireCover,
  neutral,
  effectiveCover,
  portraitLibrary,
} from './portraits.mjs';

const guideFor = (c) => guides.find((g) => g.id === c.guide) || guides[0];
const portraits = createDefaultState().avatars.map(({ id, name, image }) => ({ id, name, image }));
const collections = ['service', 'product', 'policy'];
export const names = {
  web: '网页服务台',
  widget: '外站挂件',
  app: 'App 内嵌页',
  message: '消息渠道',
  phone: '语音电话',
  employee: '员工入口',
  kiosk: '场馆大屏',
  qr: '包装码',
};
export function draft(name, site) {
  return {
    name: name.slice(0, 30),
    welcome: '您好，我能帮您查手册、比较商品，也可以为您联系人工服务。',
    questions: [],
    fieldAnswers: [],
    leadCapture: false,
    accent: '#096857',
    portrait: portraits[0].id,
    guide: guides[0].id,
    engine: 'lam_audio',
    voice: 'auto',
    device: 'halo',
    defaultAgent: 'support',
    agents,
    tools: toolsAllowed,
    collections,
    origins: site ? [site] : [],
    trigger: { enabled: true, checkoutSeconds: 45, views: 3, cooldown: 3600, cancellation: true },
    widget: 'bubble',
    venue: 'T2',
  };
}
function subset(value, available) {
  check(Array.isArray(value) && value.length <= available.length);
  return [...new Set(value.map((x) => pick(x, available)))];
}
export function originOf(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    check(false, 400, '请输入完整来源地址。');
  }
  check(
    url.origin === value &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))),
    400,
    '来源须为 HTTPS 域名或本机地址，不含路径和末尾斜杠。'
  );
  return value;
}
export function validateConfig(raw) {
  check(raw && raw.trigger && Array.isArray(raw.origins) && raw.origins.length <= 12);
  const enabled = subset(raw.agents, agents);
  const primary = pick(raw.defaultAgent, ['sales', 'discovery', 'support']);
  check(enabled.includes(primary), 400, '默认角色必须启用。');
  const trigger = raw.trigger;
  const questions = raw.questions ?? [];
  check(Array.isArray(questions) && questions.length <= 6, 400, '欢迎问题最多六个。');
  const unique = new Set(questions.map((x) => clean(x, 80)));
  check(unique.size === questions.length, 400, '请删除重复的欢迎问题。');
  const fieldAnswers = raw.fieldAnswers ?? [];
  check(Array.isArray(fieldAnswers) && fieldAnswers.length <= 8, 400, '离线问答最多八组。');
  const tips = fieldAnswers.map((x) => ({ question: clean(x?.question, 64), answer: clean(x?.answer, 256) }));
  check(new Set(tips.map((x) => x.question)).size === tips.length, 400, '请删除重复的离线问题。');
  check(typeof raw.accent === 'string' && /^#[0-9a-f]{6}$/i.test(raw.accent), 400, '主题色需为六位色值。');
  return {
    name: clean(raw.name, 36),
    welcome: clean(raw.welcome, 240),
    questions: [...unique],
    fieldAnswers: tips,
    leadCapture: raw.leadCapture === true,
    accent: raw.accent,
    portrait: portraitId(raw.portrait),
    guide: pick(
      raw.guide ?? guides[0].id,
      guides.map((g) => g.id)
    ),
    engine: pick(raw.engine, ['lam_audio', 'lite_avatar', 'audio', 'text']),
    voice: pick(raw.voice, [...voiceIds, 'mute']),
    device: pick(raw.device, ['halo', 'gateway', 'portal']),
    defaultAgent: primary,
    agents: enabled,
    tools: subset(raw.tools, toolsAllowed),
    collections: subset(raw.collections, collections),
    origins: [...new Set(raw.origins.map(originOf))],
    widget: pick(raw.widget, ['bubble', 'open']),
    trigger: {
      enabled: trigger.enabled === true,
      cancellation: trigger.cancellation === true,
      checkoutSeconds: integer(trigger.checkoutSeconds, 1, 600),
      views: integer(trigger.views, 2, 20),
      cooldown: integer(trigger.cooldown, 30, 86400),
    },
    venue: venueCode(raw.venue),
  };
}

function validChannel(config, channel) {
  if (channel === 'widget') check(config.origins.length, 422, '外站挂件至少需要一个允许的来源。');
  if (channel === 'employee')
    check(
      config.agents.includes('hr') && config.tools.includes('hr'),
      422,
      '员工入口需要人事角色和员工工具。'
    );
  if (channel === 'phone') check(config.agents.includes('phone'), 422, '电话渠道需要启用电话角色。');
  if (channel === 'qr')
    check(
      config.tools.includes('catalog') || config.agents.includes('support'),
      422,
      '包装码需启用售后支持或商品目录。'
    );
}

// Apply dependencies again on every read, including old releases restored by rollback.
const requiresRole = {
  checkout: 'sales',
  ticket: 'support',
  warranty: 'support',
  subscription: 'retention',
  appointment: 'phone',
  hr: 'hr',
};
function effectiveConfig(c) {
  const tools = c.tools.filter(
    (tool) =>
      (!requiresRole[tool] || c.agents.includes(requiresRole[tool])) &&
      (tool !== 'checkout' || c.tools.includes('catalog'))
  );
  return { ...c, tools };
}
// The client can only select a published pair. No upload, custom prompt or numeric speaker ID.
const voiceIds = ['auto', 'mist', 'reed', 'amber'];
const samples = new Map();
async function voices() {
  const status = await mediaCall('status', {}, 1800).catch(() => ({}));
  return voiceIds.filter((v) => status.speech && status.voiceIds?.includes(v));
}
async function requireVoice(config) {
  if (config.voice && !['mute', 'auto'].includes(config.voice) && config.engine !== 'text')
    check((await voices()).includes(config.voice), 409, '所选音色在本机不可用。请恢复语音包或选择自动播报。');
}

export function publicConfig(release) {
  const c = effectiveConfig(release.config);
  return {
    channel: release.channel,
    version: release.version,
    generation: release.generation,
    name: c.name,
    welcome: c.welcome,
    questions: c.questions || [],
    leadCapture: c.leadCapture === true && ['web', 'app', 'widget'].includes(release.channel),
    accent: c.accent,
    widget: c.widget,
    trigger: c.trigger,
    device: c.device,
    engine: c.engine,
    ...(c.engine === 'lam_audio'
      ? {
          guide: release.motion?.look.base || guideFor(c).id,
          guideName: release.motion?.name || guideFor(c).name,
        }
      : {}),
    voice: c.voice,
    portrait: coverUrl(release),
    agents: c.agents.filter((s) => ['sales', 'support', 'discovery'].includes(s)),
    defaultAgent: c.defaultAgent,
    tools: c.tools.filter((t) => ['catalog', 'checkout', 'ticket', 'warranty'].includes(t)),
  };
}

export async function current(q, channel, lock = false) {
  const row = await q.one(
    `SELECT d.channel,d.version,d.generation,r.config
    FROM deployments d JOIN releases r ON d.tenant_id=r.tenant_id AND d.version=r.version
    WHERE d.channel=$1` + (lock ? ' FOR SHARE OF d' : ''),
    [channel]
  );
  check(row, 410, '这个渠道已下线，请联系运营人员。');
  return effectiveCover(q, { ...row, config: effectiveConfig(row.config) });
}

export async function initStudio(q, { trial, name }, { site, prepare, bindings }) {
  const config = draft(name, trial ? site : null);
  if (trial)
    config.fieldAnswers = [
      {
        question: '断网期间如何查看路线？',
        answer: '选择目的地查看上次同步的出发路线。请以现场标识为准，临时封路和实时消息可能有变化。',
      },
      {
        question: '恢复后能接着购买吗？',
        answer: '重新确认门店与库存。若刚才已提交订单，请先核对回执或联系工作人员，避免重复下单。',
      },
    ];
  if (!trial) {
    config.tools = config.tools.filter(tool => tool !== 'hkTravel');
    config.portrait = neutral.id;
    config.venue = 'ALL';
    config.welcome = '您好，有什么可以帮您的？';
  }
  await q.run('INSERT INTO studio(draft,previewed) VALUES($1,$2)', [config, trial ? 1 : null]);
  if (trial)
    await q.run(`INSERT INTO releases(version,config,author,note) VALUES(1,$1,$2,'独立试用空间的初始版本')`, [
      config,
      q.actor,
    ]);
  for (const channel of channels) {
    await q.run('INSERT INTO routes(token,org,channel) VALUES($1,$2,$3)', [token(18), q.org, channel]);
    const on = trial && (channel !== 'widget' || site);
    await q.run('INSERT INTO deployments(channel,version,generation) VALUES($1,$2,$3)', [
      channel,
      on ? 1 : null,
      on ? 1 : 0,
    ]);
  }
  if (trial) {
    await prepare(q);
    for (const binding of bindings(q.org).filter((b) => b.auto)) {
      await q.run(`INSERT INTO connectors(kind,binding,mode,status) VALUES($1,$2,$3,'configured')`, [
        binding.kind,
        binding.id,
        binding.mode,
      ]);
    }
  }
}

export async function deployments(q) {
  return q.all(`SELECT d.channel,d.version,d.previous,d.generation,d.updated_at,p.token,r.config->>'name' AS name
    FROM deployments d JOIN routes p ON d.tenant_id=p.org AND d.channel=p.channel
    LEFT JOIN releases r ON d.tenant_id=r.tenant_id AND d.version=r.version ORDER BY d.channel`);
}

export function installStudio(
  api,
  { authorize, knowledge, origin, site, changed, db, sandbox, selector, channelStatus }
) {
  // The entry token identifies a publication, never a login. Disclose only
  // memberships already held by the signed-in actor. A switch always needs a
  // separate, authenticated POST before the destination can be opened.
  api.get(
    '/entry/:token',
    authorize(null, async (q, u, req) => {
      const link = await q.one(
        `SELECT r.org,r.channel,o.name,m.role FROM routes r JOIN members m ON m.org=r.org
      JOIN orgs o ON o.id=r.org WHERE r.token=$1 AND m.actor=$2 AND m.enabled`,
        [req.params.token, u.actor]
      );
      const target = pick(req.query.target, ['employee', 'subscription']);
      check(
        link &&
          can(link.role, 'staff') &&
          (target === 'employee'
            ? link.channel === 'employee'
            : ['web', 'widget', 'app'].includes(link.channel)),
        403,
        '此账号无法使用该入口。请核对工作空间和邀请信息。'
      );
      if (u.org !== link.org) return { org: link.org, name: link.name, switchRequired: true };
      const release = await current(q, link.channel, true);
      if (target === 'subscription') {
        const internal = await current(q, 'employee', true);
        check(
          release.config.tools.includes('subscription') && internal.config.tools.includes('subscription'),
          403,
          '该空间未开放个人订阅。'
        );
      } else check(release.config.tools.includes('hr'), 403, '该空间未开放员工自助。');
      return { org: u.org, name: link.name, switchRequired: false };
    })
  );
  api.get(
    '/studio',
    authorize('publish', async (q) => ({
      ...(await q.one('SELECT draft,revision,updated_at,previewed FROM studio')),
      selector: selector?.alive() ? 'Qwen3-1.7B' : null,
      voices: await voices(),
      portraits: await choices(q, sandbox),
      guides,
      origin,
      site,
      deployments: await deployments(q),
      transport: await channelStatus?.(q),
      history: await q.all(`SELECT version,created_at,note,author,config FROM releases WHERE version IN
      (SELECT version FROM releases ORDER BY version DESC LIMIT 30) OR version IN
      (SELECT version FROM deployments UNION SELECT previous FROM deployments) ORDER BY version DESC`),
    }))
  );
  api.post(
    '/voice-preview',
    authorize('publish', async (_q, _u, req) => {
      const voice = pick(req.body.voice, voiceIds);
      const language = pick(req.body.language, ['zh', 'en']);
      check(Object.keys(req.body).length === 2, 400, '只能试听固定示例。');
      check((await voices()).includes(voice), 409, '音色暂不可用，请刷新。');
      // At most eight immutable samples, all generated from local stock phrases.
      const key = voice + '/' + language;
      if (!samples.has(key))
        samples.set(
          key,
          mediaCall('preview-voice', { voice, language }, 15000).catch(() => {
            samples.delete(key);
            check(false, 503, '试听生成失败，请稍后重试。');
          })
        );
      return samples.get(key);
    })
  );
  api.post(
    '/draft',
    authorize('publish', async (q, _u, req) => {
      const config = validateConfig(req.body.draft);
      const saved = await q.one(
        `UPDATE studio SET draft=$1,revision=revision+1,previewed=null,updated_at=now()
      WHERE revision=$2 RETURNING draft,revision`,
        [config, integer(req.body.revision, 1, 1e9)]
      );
      check(saved, 409, '草稿已被同事修改，请重新载入后合并。');
      await requireCover(q, config.portrait, [], sandbox);
      await q.audit('draft.save', String(saved.revision));
      q.notify('admin');
      return saved;
    })
  );
  api.post(
    '/preview',
    authorize('publish', async (q, _u, req) => {
      const revision = integer(req.body.revision, 1, 1e9);
      const row = await q.one('SELECT draft FROM studio WHERE revision=$1 FOR UPDATE', [revision]);
      check(row, 409, '草稿已经更新，请重新预览。');
      const query = clean(req.body.query, 500);
      const cover = await requireCover(q, row.draft.portrait, [], sandbox);
      const hits = await knowledge.search(q, query, row.draft, { agent: row.draft.defaultAgent });
      await q.run('UPDATE studio SET previewed=$1', [revision]);
      await q.audit('draft.preview', String(revision));
      return {
        revision,
        config: publicConfig({
          config: row.draft,
          channel: 'web',
          version: revision,
          generation: 0,
          ...cover,
        }),
        answer: hits[0] ? answerFromHit(hits[0]) : '公开知识没有命中。可补充资料或转人工。',
        hits,
      };
    })
  );
  api.post(
    '/publish',
    authorize('publish', async (q, u, req) => {
      const { revision, generations } = req.body;
      const targets = subset(req.body.channels, channels).sort();
      check(targets.length && generations, 400, '请选择渠道。');
      const row = await q.one('SELECT draft,previewed FROM studio WHERE revision=$1 FOR UPDATE', [
        integer(revision, 1, 1e9),
      ]);
      check(row && row.previewed === revision, 409, '请保存并预览最新草稿。');
      const config = validateConfig(row.draft);
      await requireVoice(config);
      await requireCover(q, config.portrait, targets, sandbox);
      for (const c of targets) validChannel(config, c);
      const { version } = await q.one('SELECT COALESCE(MAX(version),0)+1 AS version FROM releases');
      await q.run('INSERT INTO releases(version,config,author,note) VALUES($1,$2,$3,$4)', [
        version,
        config,
        u.actor,
        clean(req.body.note, 140),
      ]);
      for (const channel of targets) {
        const generation = integer(generations[channel], 0, 1e9);
        const count = await q.run(
          `UPDATE deployments SET previous=coalesce(version,previous),version=$1,
        generation=generation+1,updated_at=now() WHERE channel=$2 AND generation=$3`,
          [version, channel, generation]
        );
        check(count, 409, '渠道已被其他人修改，这次未发布任何渠道。');
      }
      await q.audit('release.publish', String(version), { channels: targets, revision });
      for (const c of targets) invalidate(q, c);
      return { version, deployments: await deployments(q) };
    })
  );
  api.post(
    '/channels/:channel/:action',
    authorize('publish', async (q, _u, req) => {
      const channel = pick(req.params.channel, channels);
      const action = pick(req.params.action, ['rollback', 'offline']);
      await q.run('SELECT revision FROM studio FOR UPDATE');
      const old = await q.one('SELECT * FROM deployments WHERE channel=$1 FOR UPDATE', [channel]);
      check(old.generation === req.body.generation, 409, '版本已变更，请刷新。');
      const target = action === 'rollback' ? old.previous : null;
      if (action === 'rollback') {
        check(target, 409, '暂时没有可回滚的版本。');
        const previous = await q.one('SELECT config FROM releases WHERE version=$1', [target]);
        await requireVoice(previous.config);
        await requireCover(q, previous.config.portrait, [channel], sandbox);
      } else check(old.version, 409, '该渠道已经下线。');
      await q.run(
        `UPDATE deployments SET version=$1,previous=version,
      generation=generation+1,updated_at=now() WHERE channel=$2`,
        [target, channel]
      );
      await q.audit('release.' + action, channel, { from: old.version, to: target });
      invalidate(q, channel);
      return { channel, version: target, generation: old.generation + 1 };
    })
  );
  function invalidate(q, channel) {
    q.notify('release', channel);
    q.notify('admin');
    q.after(() => changed(q.org, channel));
  }
  return portraitLibrary(api, { authorize, db, invalidate });
}
