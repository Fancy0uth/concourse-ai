import { auditSources, mapAudit, fieldChecklist } from './parity-audit.mjs';
import { existsSync } from 'node:fs';
import { readFile, writeFile, lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { checks } from './parity-steps.mjs';

if (!process.env.LIVEX_EVIDENCE) throw Error('请指定隔离测试的 LIVEX_EVIDENCE 目录。');
const dir = resolve(process.env.LIVEX_EVIDENCE);
const dest = join(dir, 'index.html');
const withQuality = existsSync(join(dir,'quality.json'));
const stamp = '<!DOCTYPE html>\n<!-- LiveX M4 evidence -->';
if (existsSync(dest) && (!(await lstat(dest)).isFile() || !(await readFile(dest, 'utf8')).startsWith(stamp)))
  throw Error('目录已有其他首页，请使用独立证据目录。');
const esc = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
const read = async (name) => JSON.parse(await readFile(join(dir, name + '.json'), 'utf8'));
const suite = await read('suite');
const special = existsSync(join(dir, 'special-suite.json')) ? await read('special-suite') : undefined;
function requireComplete(report, rows, file, keys) {
  const failed = rows.filter((r) => r.passed !== true).map((r) => r.key);
  if (
    !report.finished ||
    report.passed !== keys.length ||
    failed.length ||
    !isDeepStrictEqual(
      rows.map((r) => r.key),
      keys
    )
  ) {
    throw Error(file + ' 未完整通过，已停止汇总以免误用上轮文件。请复查 ' + (failed.join('、') || file));
  }
}
if (special && special.expected !== checks.length) throw Error('专项清单和运行记录数量不一致。');
if (special)
  requireComplete(
    special,
    special.steps,
    'special-suite.json',
    checks.map(([key]) => key)
  );
const [load, priv, recovery, external, media, phone, weak] = await Promise.all(
  ['load', 'privacy', 'recovery', 'external-dr', 'm4-media', 'phone-metrics', 'weak'].map(read)
);
const names = {
  identity: '账号与租户边界',
  catalog: '空白空间、商品与排班',
  spaces: '空间搭配与材质导入',
  branches: '多店查货与库存时效',
  venue: '多层路网和动态消息',
  offline: '断网指引与重连',
  privacy: '敏感信息与资金承诺',
  knowledge: '知识索引与撤回',
  expert: '专家答复和视频审核',
  help: '站外搜索与草稿隔离',
  history: '历史筛选和脱敏导出',
  crm: '客户档案和回读',
  optin: '联系授权与撤回',
  retention: '取消路径和提醒',
  channels: '渠道授权与回调',
  mobile: 'App 接入与移动视口',
  physical: '大屏、包装码与接力',
  governance: '审批与员工自助',
  connections: '投递与幂等',
  providers: '原生接口合约',
  merchants: '国内商户只读合约',
  directory: '酒店配置与设施目录',
  erp: 'Tryton 销售与贷项',
  phone: 'SIP 与预约',
  portraits: '形象审核与授权',
  recovery: '本机备份恢复',
  cli: '启停与托管建号',
  edge: 'TLS 代理和网关联调',
  pages: '分页和队列',
  load: '四租户并发',
  browser: '浏览器全流程',
  'cover-browser': '多媒体封面导入',
  field: '知识与现场触点',
  entry: '跨入口访问控制',
};
for (const record of suite.suites)
  if (!Object.hasOwn(names, record.key)) throw Error('请补充验收项目名称 ' + record.key);
requireComplete(suite, suite.suites, 'suite.json', Object.keys(names));
const rows = Object.entries(names).map(([key, label]) => {
  const record = suite.suites.find((row) => row.key === key);
  const text = record?.passed ? '通过' : record ? '失败' : '未记录';
  const name = existsSync(join(dir, key + '.log')) ? `<a href="./${key}.log">${label}</a>` : label;
  return `<li><span>${name}</span><small>${record ? (record.ms / 1000).toFixed(1) + ' s' : ''}</small><b class="${record?.passed ? 'ok' : 'warn'}">${text}</b></li>`;
});
const browsersPath = join(dir, 'browsers.json');
const browsers = existsSync(browsersPath) ? await read('browsers') : undefined;
if (
  browsers &&
  (!browsers.finished ||
    !isDeepStrictEqual(
      browsers.clients.map((row) => row.engine),
      ['webkit', 'firefox']
    ) ||
    browsers.clients.some((row) => row.checks.length !== 3))
)
  throw Error('browsers.json 未完整通过，请复查跨浏览器结果。');
const groups = [
  [
    '团队与发布',
    [
      ['publish', '渠道发布总览'],
      ['publish-narrow', '窄屏发布管理'],
      ['studio', '角色与工具配置'],
      ['sign-in', '账号入口'],
      ['sso-login', '独立身份服务登录'],
      ['switch', '空间切换'],
      ['permissions', '成员与权限'],
      ['link-switch', '受邀身份与目标空间'],
      ['cover-import', '上传授权素材'],
      ['cover-review', '形象审核'],
      ['compat/pilot-frame', '独立演示 · 静态取帧授权'],
    ],
  ],
  [
    '服务与接管',
    [
      ['widget', '独立商城挂件'],
      ['web', '网页服务台'],
      ['app', 'App 内嵌页'],
      ['inbox', '在线会话与坐席'],
      ['employee', '员工自助'],
      ['report', '运营报表'],
      ['library', '知识检索'],
      ['field-pdf', '上传旅客手册'],
      ['field-reference', '访客引用来源'],
      ['field-category', '确认跑步装备品类'],
    ],
  ],
  [
    '订单与连接',
    [
      ['erp', 'Tryton 查询'],
      ['receipts', '业务回执'],
      ['connectors', '连接器目录'],
      ['directory', '设施编号只读核对 · 合成目录'],
      ['sip', '本机电话联调'],
      ['follow-up', '任务跟进'],
      ['field-ticket', '报修工单'],
    ],
  ],
  [
    '场馆与商品',
    [
      ['field-kiosk', '场馆大屏'],
      ['field-handoff', '扫码后继续服务'],
      ['field-product', '商品支持'],
      ['field-tag', '产品包装码'],
      ['compat/pilot-label', '独立演示 · 包装码计数'],
      ['compat/pilot-feedback', '独立演示 · 指引与解决确认'],
      ['compat/pilot-boarding', '独立演示 · 登机牌改道'],
      ['space-room', '陈设换款与材质颜色'],
    ],
  ],
  [
    '实时音视频',
    [
      ['live-web', '网页实时接待'],
      ['live-app', '移动视口接待'],
      ['live-phone', '软电话语音'],
      ['webview', 'Windows 内嵌页'],
      ['webview-video', 'WebView2 视频解码'],
      ['weak-audio', '弱网降为语音'],
      ['weak-text', '中断后保留文字'],
      ['interpret-ja', '中日互译与日语界面'],
      ['interpret-ko', '中韩互译与韩语界面'],
    ],
  ],
  [
    '门店与离线服务',
    [
      ['branch-preview', '分店库存预览'],
      ['branch-mobile', '手机版分店管理'],
      ['branch-screen', '跨店查货与过期状态'],
      ['offline-guide', '大屏断网指引'],
      ['offline-phone', '窄屏无障碍路线'],
      ['route-update', '手机收到封路与恢复通知'],
      ['product-reference', '门店商品特征'],
      ['product-matching', '图片匹配后手工确认'],
      ['product-scan', '条码核对'],
      ['shoe-everyday', '日常跑鞋三维预览'],
      ['shoe-race', '竞速跑鞋三维预览'],
      ['jersey-design', '三维球衣正面印号'],
      ['jersey-back', '三维球衣背面印号'],
      ['jersey-receipt', '定制印号测试回执'],
      ['coat-select', '大屏款色和尺码选择'],
      ['coat-short', '1366 × 768 首屏预览'],
      ['coat-compact', '360 像素宽屏幕选色试穿'],
      ['coat-puffer', '立领绗缝棉服'],
      ['coat-field', '工装夹克和翻盖袋'],
      ['coat-bomber', '短版飞行夹克'],
      ['coat-rider', '斜拉链机车夹克'],
      ['coat-orange', '同款换色换码'],
      ['coat-order', '手机所选冬装的沙盒订单'],
    ],
  ],
  [
    '三维向导',
    [
      ['guide-sheet', '12 套向导的实际渲染'],
      ['guide-editor', '向导选择与预览'],
      ['voice-editor', '中英文音色试听与发布'],
      ['look-designer', '独立授权和造型定制'],
      ['look-review', '第二名管理员复核'],
      ['look-rtc', '已发布的实时造型'],
      ['guide-rtc-chen', '浏览器解码画面一'],
      ['guide-rtc-mi', '浏览器解码画面二'],
      ['guide-halo', 'Halo 模式黑底'],
    ],
  ],
  [
    '知识与接入',
    [
      ['expert-review', '审核专家内容'],
      ['expert-inbox', '引用图文答复'],
      ['expert-mobile', '窄屏知识答复'],
      ['help-search', '帮助中心搜索框'],
      ['wordpress', '独立 WordPress 站点'],
      ['mobile-app', 'App 渠道的移动视口'],
    ],
  ],
  [
    '跨浏览器接力',
    browsers
      ? [
          ['webkit-route', 'WebKit · 接力与追问'],
          ['webkit-order', 'WebKit · 测试回执'],
          ['webkit-app', 'WebKit · App 渠道手册'],
          ['firefox-route', 'Firefox · 接力与追问'],
          ['firefox-order', 'Firefox · 测试回执'],
          ['firefox-app', 'Firefox · App 渠道手册'],
        ]
      : [],
  ],
  [
    '联系与运营',
    [
      ['contact-form', '独立联系授权'],
      ['leads', 'CRM 档案回读'],
      ['history', '历史搜索与明细'],
      ['history-mobile', '移动端历史会话'],
      ['history-chart-mobile', '移动端趋势图'],
      ['retention-offer', '用户自主选择留存方案'],
      ['retention-report', '取消原因与结果'],
    ],
  ],
];
const available = groups
  .map(([title, items]) => [title, items.filter(([id]) => existsSync(join(dir, id + '.png')))])
  .filter(([, items]) => items.length);
const buttons = available
  .map(
    ([label, items], i) =>
      `<button data-filter="${i}" aria-pressed="${i === 0}">${label} <small>${items.length}</small></button>`
  )
  .join('');
const cards = available
  .map(([, items], i) =>
    items
      .map(
        ([id, label]) =>
          `<a href="./${id}.png" data-group="${i}" ${i === 0 ? '' : 'hidden'}><div><img loading="lazy" alt="${label}" src="./${id}.png"></div><span>${label}<b aria-hidden="true">↗</b></span></a>`
      )
      .join('')
  )
  .join('');
const passed = Object.keys(names).filter((key) =>
  suite.suites.some((row) => row.key === key && row.passed)
).length;
const dist = media.distribution;
const timings = [
  ['audio', '首音 · 合并', 'msToFirstSound', 1200, 'p95'],
  ['web', '首音 · 网页', 'msToFirstSound', 1200, 'p95'],
  ['app', '首音 · App 视口', 'msToFirstSound', 1200, 'p95'],
  ['visible', '新动作可见', 'newPoseMs', 2000, 'max'],
  ['interrupt', '插话至本地静音', 'msToMute', 300, 'max'],
]
  .map(([id, label, prop, limit, test]) => {
    const summary = dist[id];
    const relevant = ['web', 'app'].includes(id)
      ? media.turns.filter((turn) => turn.channel === id)
      : media.turns;
    const values = relevant
      .map((turn) => turn[prop])
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    const percentile = (percent) => values[Math.ceil(values.length * percent) - 1] ?? null;
    if (
      summary.n !== values.length ||
      summary.p50 !== percentile(0.5) ||
      summary.p95 !== percentile(0.95) ||
      summary.max !== percentile(1)
    )
      throw Error('计时分布与逐轮数据不一致 ' + id);
    const count = values.filter((v) => v > limit).length;
    const within = summary[test] <= limit;
    const target = test === 'p95' ? 'P95' : '单次';
    return `<tr data-timing="${id}"><td>${label}</td><td>${summary.n}</td><td>${summary.p50 ?? '—'}</td><td>${summary.p95 ?? '—'}</td><td>${summary.max ?? '—'}</td><td>${target} ≤ ${limit}</td><td>${count}</td><td class="${!summary.n ? '' : within ? 'met' : 'miss'}">${!summary.n ? '未测' : within ? '达标' : '超出'}</td></tr>`;
  })
  .join('');
const questions = new Map([
  ['cafe', '咖啡店'],
  ['lounge', '休息室'],
  ['manual', '手册'],
  ['manual-noise', '手册（加噪）'],
  ['stock', '库存'],
]);
const breakdown = media.turns
  .map((turn, i) => {
    const r = turn.recognition;
    const label =
      (turn.channel === 'web' ? '网页' : 'App') +
      ' ' +
      (i + 1) +
      ' · ' +
      (questions.get(turn.clip) || turn.clip);
    const metrics = [
      turn.asrMs,
      r?.tailMs,
      r?.idleMs,
      r?.queueMs,
      r?.decodeMs,
      turn.logicMs,
      turn.synthesisMs,
      turn.playbackMs,
    ];
    return `<tr data-turn="${i}"><td>${esc(label)}</td>${metrics.map((n) => '<td>' + esc(n ?? '—') + '</td>').join('')}<td class="${turn.msToFirstSound > 1200 ? 'miss' : ''}">${esc(turn.msToFirstSound)}</td></tr>`;
  })
  .join('');
const connects = media.samples
  .map(
    (row) =>
      `${row.channel === 'web' ? '网页' : 'App 视口'} ${esc(row.firstFrameMs)} / ${esc(row.firstSoundMs)} ms`
  )
  .join('，');
const nops = load.results.reduce((n, v) => n + v.summary.all.count, 0);
const errs = load.results.reduce((n, v) => n + v.errors.length, 0);
const invites = phone
  .filter((v) => v.type === 'invite-to-voice-ms')
  .map((v) => v.value)
  .sort((a, b) => a - b);
const p95 = (arr) => arr[Math.ceil(arr.length * 0.95) - 1];
const privateErrors = [priv, priv.extra]
  .flatMap((row) => Object.values(row).filter(Array.isArray))
  .reduce((n, v) => n + v.length, 0);
const saved = isDeepStrictEqual(recovery.before, recovery.after) && !recovery.unrelayedSends;
const money = (n) => '¥' + Number(n / 100).toLocaleString('zh-CN');
const evidenceLinks = [
  'suite',
  'load',
  'm4-media',
  'weak',
  'phone-metrics',
  'privacy',
  'recovery',
  'external-dr',
];
for (const key of [
  'special-suite',
  'guide-rtc',
  'guides',
  'selector',
  'outerwear',
  'apk',
  'sso',
  'turn',
  'looks',
  'voices',
  'languages',
  'language-samples',
  'translation',
  'directory',
  'directory-public',
  'browsers',
])
  if (existsSync(join(dir, key + '.json'))) evidenceLinks.push(key);
const links = evidenceLinks.map((key) => `<a href="./${key}.json">${key}.json</a>`).join('');
const optional = (key) => (evidenceLinks.includes(key) ? read(key) : undefined);
const [sso, relay, looks, languages, translation, voices] = await Promise.all(
  ['sso', 'turn', 'looks', 'languages', 'translation', 'voices'].map(optional)
);
const listening =
  languages?.turns
    ?.map((t) => t.firstAudioMs)
    .filter(Number.isFinite)
    .sort((a, b) => a - b) || [];
const distribution = translation?.groups;
const speechQuality = (await optional('language-samples'))?.stats;
const publicDirectory = await optional('directory-public');
const details = mapAudit(
  await auditSources(),
  new Set([...Object.keys(names), ...checks.map(([key]) => key)])
);
const { simulations, replacements, requirements, fixes, tasks } = details;
const track = (entry, phase) => ({ ...entry, phase });
const countIds = (list) => list.reduce((sum, row) => sum + row.source.length, 0);
const sections = [
  '模拟数据',
  'M1 接力',
  'M2 媒体与交易',
  'M3 现场体验',
  'M4 企业工作台',
  '审查修复',
  '官网对照',
  '替换样例',
];
const entries = [
  ...simulations.map((entry) => track(entry, 0)),
  ...requirements.map((entry) => track(entry, entry.title.startsWith('G') ? 1 : Number(entry.title[1]))),
  ...fixes.map((entry) => track(entry, 5)),
  ...tasks.map((entry) => track(entry, 6)),
  ...replacements.map((entry) => track(entry, 7)),
];
if (entries.some((row) => !sections[row.phase])) throw Error('缺少对应阶段，请检查 PRD 编号。');
const ran = new Set([...suite.suites, ...(special?.steps || [])].map((row) => row.key));
const logFiles = new Set();
for (const key of ran) {
  const file = join(dir, key + '.log');
  const info = existsSync(file) ? await lstat(file) : null;
  if (info?.isFile() && info.size > 0) logFiles.add(key);
  else if (special) throw Error('缺少本轮检查日志 ' + key);
}
const logRefs = (logs) => ({
  logs: logs.filter((key) => logFiles.has(key)).map((key) => key + '.log'),
  missing: logs.filter((key) => !logFiles.has(key)),
});
const manifest = {
  source: 'PRD.md / PARITY_AUDIT.md / PRODUCT_PARITY.md / VERIFICATION_PARITY.md',
  suiteFinished: suite.finished,
  specialFinished: special?.finished || null,
  simulations,
  replacements,
  publicTasks: tasks.map(({ title, scope, check, source, logs }) => ({
    title,
    scope,
    check,
    requirements: source.map((row) => row.id),
    ...logRefs(logs),
  })),
  cases: [...requirements, ...fixes].flatMap(({ source, scope, check, logs }) =>
    source.map((entry) => ({
      ...entry,
      scope,
      check,
      ...logRefs(logs),
    }))
  ),
};
function auditRow({ phase, title, scope, check, source, logs }) {
  const context = source
    ? source
        .map(
          ({ id, scenario, expected }) => `<p><b>${esc(id)}</b>　${esc(scenario)}</p><p>${esc(expected)}</p>`
        )
        .join('')
    : '';
  const links =
    logs
      ?.map((key) =>
        logFiles.has(key)
          ? `<a href="./${key}.log" target="_blank" rel="noopener">${esc(key)}.log</a>`
          : `<span>未提供 ${esc(key)}.log</span>`
      )
      .join('') || '';
  const evidence = source
    ? `<details><summary>${phase === 5 ? '原问题与复测日志' : '验收条件与日志'}</summary>${context}<p class="files">${links}</p></details>`
    : '';
  return `<div data-phase="${phase}" ${phase ? 'hidden' : ''}><dt>${esc(title)}</dt><dd>${esc(scope)}</dd><dd>${esc(check)}${evidence}</dd></div>`;
}
const checklist = Buffer.from(fieldChecklist(manifest), 'utf8').toString('base64');
const review = `<section id="audit"><h2 id="product">官网对照与模拟数据</h2>
<p class="muted">可按官网名称、${countIds(requirements)} 个 PRD 编号和 ${countIds(fixes)} 项审查发现查找。官网三类终端、七项体验和六类智能体有交集，分别对照，不能相加计算完成率。展开条目查看验收条件与本机日志。选择「替换样例」核对数据来源与配置方法。<a href="./audit.json">查看逐项索引</a></p>
<p><a download="LiveX-现场复核表.csv" href="data:text/csv;charset=utf-8;base64,${checklist}">下载现场复核表</a>　按官网入口和 PRD 编号分列。现场结果留空，只填写脱敏证据编号。</p>
<div class="actions" role="group" aria-label="按来源或阶段查看">
${sections.map((title, i) => `<button data-audit="${i}" aria-pressed="${i === 0}">${title}</button>`).join('')}
<label class="lookup">检索全部<input id="audit-find" type="search" placeholder="TryOn、G08、退款或电话" autocomplete="off"></label></div>
<p id="audit-total" role="status">模拟数据 · ${simulations.length} 条</p>
<dl id="audit-rows">${entries.map(auditRow).join('')}</dl></section>`;
const boundary = `<section id="coverage"><h2>哪些结果可以复现</h2>
<div class="twins"><article><h3>M1　现场接力</h3>
<p>大屏与手机各自持有访问凭据。路线、库存和商品码在隔离浏览器中流转。测试识别截图中的二维码，未使用印刷品或真实手机相机。</p>
</article><article><h3>M2　数字人与知识</h3>
<p>合成访客提问，浏览器实际解码语音与视频，核对手册引用。${looks ? '定制造型收到 ' + esc(looks.frames) + ' 帧，' + (looks.closed && looks.cleared ? '撤销后断开、清理。' : '撤销状态需复查。') : ''}造型色卡用于验证渲染，真人形象、音色和商用许可另验。</p>
</article><article><h3>M3　门店与场馆</h3>
<p>导入测试商品、场馆、动态消息和库存。试戴与服装跟随使用受控输入。结算只进测试账本。货位、现场测距、真实收款与印制发货待验。</p>
</article><article><h3>M4　业务与外部系统</h3>
<p>独立软件使用本机测试账套。真实工单、销售与贷项按外部编号查回。支付、消息与短信合约使用本机服务。生产权限、线路和回执待验。</p>
</article></div>
</section>`;
const host = await optional('apk');
const selector = await optional('selector');
const differences = (selector?.results || []).filter((row) => !row.ok);
const mismatches = differences.length
  ? `<details><summary>查看 ${differences.length} 条偏差</summary>${differences.map((row) => `<p>“${esc(row.text)}”　预期 ${esc(row.expected)}，实际 ${esc(row.actual)}。</p>`).join('')}</details>`
  : '';
const clarification = selector?.clarification;
const choiceResult =
  clarification?.selectorCalls === 0 && existsSync(join(dir, 'field-category.png'))
    ? `<p><a href="./field-category.png">查看实际澄清对话</a>。询问跑步装备时按当前库存给出${clarification.labels.map(esc).join('、')}，等待访客选择。这条规则单独测试，未修改单候选成绩。</p>`
    : '';
const coats = await optional('outerwear');
const winter = coats?.order;
if (
  special &&
  (!winter?.sandbox ||
    winter.externalState !== 'confirmed' ||
    winter.currency !== 'CNY' ||
    !Number.isInteger(winter.amount) ||
    !Number.isInteger(winter.before) ||
    winter.after !== winter.before - 1 ||
    winter.movements !== 1 ||
    !coats.multiPaused ||
    coats.shapes?.length !== 4 ||
    !coats.initialPreview ||
    !coats.compactPreview ||
    !coats.imported?.sizes ||
    !coats.pose ||
    !coats.shifted ||
    !(
      Date.parse(special.started) <= Date.parse(coats.time) &&
      Date.parse(coats.time) <= Date.parse(special.finished)
    ))
) {
  throw Error('缺少本轮冬装试穿检查或独立账套回读证据。');
}
const guides = await optional('guide-rtc');
const steps = checks
  .map(([key, label], i) => {
    const log = key + '.log';
    const link = existsSync(join(dir, log)) ? `<a href="./${log}">${label}</a>` : label;
    const record = special?.steps[i];
    if (!record) return '';
    return `<li><span>${link}</span><small>${(record.ms / 1000).toFixed(1)} s</small><b class="ok">已通过</b></li>`;
  })
  .join('');
const oldMedia = existsSync(join(dir, 'compat-media', 'index.html'))
  ? '<p><a href="./compat-media/index.html">查看 M1–M3 实时问答和双引擎记录</a></p>'
  : '';
const specialSummary = special
  ? `<h3>专项回归 · ${esc(special.steps.filter((v) => v.passed).length)} / ${esc(special.expected)} 通过</h3>
<p class="muted">${special.finished ? '本机运行结束于 ' + esc(special.finished) : '记录尚未完成'}。工作台、录屏、协议与媒体分开计数。通过表示脚本完成相应检查，模型用例的命中数单列。<a href="./special-suite.json">查看专项状态和耗时</a></p><ul class="summary breakdown">${steps}</ul>`
  : '';
const extended = [
  browsers &&
    `<article><h3>跨浏览器接力 · 独立测试</h3><p>${esc(browsers.display)} 大屏出码。WebKit ${esc(browsers.clients[0].version)} 与 Firefox ${esc(browsers.clients[1].version)} 分别测试接力、追问、横竖屏、拒付重试、回执恢复、旧码拦截、手册引用和下线。${browsers.clients.every((c) => c.map === '3D') ? '两者均完成三维地图缩放、复位和切换平面图。' : '地图显示方式见 browsers.json。'}接收端使用桌面测试内核与手机尺寸，不代表原生客户端或手机实测。</p></article>`,
  winter?.sandbox &&
    winter.system &&
    `<article><h3>冬装试穿与销售单</h3><p>预览 ${esc(coats.shapes.length)} 款、导入 ${esc(coats.imported.sizes)} 个规格。受控相机中外套横移 ${Math.abs(coats.pose.x - coats.shifted.x)} 像素。多人入镜暂停合成与留影。${esc(winter.system)} 测试账套回读 ${esc(winter.sku)}，${esc(winter.size)} 码，${money(winter.amount)}，出库 ${esc(winter.movements)} 件。两边库存均从 ${esc(winter.before)} 变为 ${esc(winter.after)}。未实际收款或发货。</p></article>`,
  selector &&
    `<article><h3>语义选品 · 人工确认</h3><p>${esc(selector.model)} 在 ${esc(selector.device)} 上匹配 ${esc(selector.passed)} / ${esc(selector.total)} 条，模型响应 P95 为 ${esc(selector.msP95)} ms。命中后仍需访客确认。未命中时不自动选款，测试语料不能替代真实顾客盲测。</p>${mismatches}${choiceResult}</article>`,
  guides?.records?.length &&
    `<article><h3>三维向导 · 浏览器解码</h3><p>${guides.records.filter((v) => v.id === v.closest?.[0]?.id).length} / ${guides.records.length} 款实收画面与所选预置最接近。使用原创模型和本机表情驱动。此项不能证明真人复刻精度或实物全息效果。</p></article>`,
  host?.transportTest &&
    host.workspace?.app &&
    host.workspace.webDistinct &&
    host.workspace.withdrawn &&
    `<article><h3>Android · 测试包与配置请求</h3><p>APK 清单与签名${host.verified ? '已核验' : '待核验'}。桌面 JDK 运行包内的 Java 请求代码，读取独立 App 和网页配置，检查 App 下线。尚未安装到真机。</p></article>`,
  publicDirectory?.publicTest &&
    publicDirectory.checks?.length === 2 &&
    publicDirectory.checks.every((entry) => entry.matched) &&
    `<article><h3>公开测试系统 · 只读</h3><p>工作台按登记编号读回 Mews 演示酒店设置和 SMART 开放 FHIR R4 设施。校验于 ${esc(publicDirectory.time)}。未读取旅客、患者资料，未操作订单。接入方生产权限需另验。</p></article>`,
  voices &&
    `<article><h3>音色试听和发布</h3><p>固定样句 ${esc(voices.samples.length)} 段，发布与回滚后 ${esc(voices.sessions.length)} 次浏览器实收。对比相同欢迎语的音量变化，${voices.sessions.filter((row) => row.voice === row.matches?.[0]?.id).length} 次与所选声线最吻合。此项验证配置生效，不能证明音质和商业许可。</p></article>`,
  sso &&
    `<article><h3>独立身份服务</h3><p>${esc(sso.issuer)}，${esc(sso.grants)} 次授权登录。未绑定、禁用、重放、跨空间与受限本地登录${[sso.unlinked, sso.disabled, sso.replay, sso.crossTenant, sso.localPasswordForMappedActor].every((v) => v === 'denied') ? '全部被拒绝。' : '请查看原始记录。'}正式目录需另行联调。</p></article>`,
  relay &&
    `<article><h3>本机 TURN 中继</h3><p>实际候选为 ${esc(relay.pair.local)} / ${esc(relay.pair.remote)}，服务端完成 ${esc(relay.lab.allocations)} 次分配，浏览器解码 ${esc(relay.pair.frames)} 帧。未经过公网防火墙或运营商网络。</p></article>`,
  listening.length
    ? `<article><h3>大屏口译 · 单独计时</h3><p>${esc(languages.model || '本机翻译')} · ${esc(languages.device || '本机')}。中日、中韩 ${listening.length} 句语音结束到听到译文为 ${esc(listening[0])}–${esc(listening.at(-1))} ms。${listening.filter((n) => n <= 1200).length} 句在 1.2 秒内。仅核对受控语句的语言与地点。</p></article>`
    : '',
  speechQuality &&
    `<article><h3>日、韩语合成复听</h3><p>选速用例 ${esc(speechQuality.development.both)}/${esc(speechQuality.development.n)}，额外用例 ${esc(speechQuality.additional.both)}/${esc(speechQuality.additional.n)}。每句对本机合成原声与 Opus 解码音频分别核对语种和关键词。仅反映这组样本，未测试真人口音或整句准确率。<a href="./language-samples.json">查看逐句复听</a></p></article>`,
  distribution &&
    `<article><h3>场馆词句检查</h3><p>开发用例 ${esc(distribution.development.anchors)}/${esc(distribution.development.count)}，另加场馆用例 ${esc(distribution.venue.anchors)}/${esc(distribution.venue.count)}。按译文中的指定词、设施、数字检查，漏译和语气仍需人工复核。模型处理 P95 为 ${esc(translation.p95)} ms，未计录音与合成。</p></article>`,
]
  .filter(Boolean)
  .join('');
const demo =
  existsSync(join(dir, 'm4-conversation.mp4')) && existsSync(join(dir, 'm4-conversation.json'))
    ? await read('m4-conversation')
    : null;
const chapterLabels = ['接通数字人', '语音提问与手册引用', '转交人工坐席', '坐席回复与评价'];
const at = (ms) => Math.max(0, Math.floor(ms / 1000));
const playtime = (t) => String(Math.floor(t / 60)) + ':' + String(t % 60).padStart(2, '0');
const fieldReport = existsSync(join(dir, 'field-tours.json')) ? await read('field-tours') : null;
const films = fieldReport
  ? fieldReport.clips
      .map((film, i) => {
        const key = ['airport-tour', 'expo-tour'][i];
        if (
          !key ||
          film.name !== key ||
          !existsSync(join(dir, key + '.webm')) ||
          !existsSync(join(dir, key + '.png')) ||
          !film.chapters.every((c) => Number.isFinite(c.at) && c.at >= 0 && c.at < film.duration * 1000)
        )
          throw Error('请重新运行 npm run record:field。');
        return `<section id="${key}"><h2>${esc(film.title)}</h2>
<div class="film"><video aria-label="${esc(film.title)}" preload="metadata" controls muted playsinline poster="./${key}.png" src="./${key}.webm"></video><aside>
<h3>大屏实录 · ${playtime(Math.round(film.duration))}</h3>
<p class="muted">独立试用空间。使用样例路网、预置商品和测试操作。无录音。</p>
${film.chapters.map((ch) => `<button data-seek="${at(ch.at)}"><small>${playtime(at(ch.at))}</small>${esc(ch.label)}</button>`).join('')}
<div class="files"><a href="./${key}.webm">单独播放</a><a href="./field-tours.json">录制检查</a></div>
</aside></div></section>`;
      })
      .join('')
  : '';
const clip = demo
  ? `<section id="demo"><h2>一次旅客咨询的完整过程</h2>
<div class="film"><video id="movie" aria-label="发布后的网页服务台演示" preload="metadata" controls playsinline poster="./live-web.png" src="./m4-conversation.mp4"></video><aside>
<h3>网页实录 · ${playtime(Math.round(demo.durationSeconds))}</h3>
<p class="muted">独立 Chrome 会话，合成旅客提问。助手使用本机 LAM 和语音合成，坐席通过授权接口回复。</p>
${demo.turns.map((turn, i) => `<button data-seek="${at(turn.at)}"><small>${playtime(at(turn.at))}</small>${chapterLabels[i]}</button>`).join('')}
<div class="files"><a href="./m4-conversation.mp4">单独播放</a><a href="./m4-conversation.json">录制检查</a></div>
</aside></div>
<details><summary>查看问题和播报文字</summary>
<p>旅客问“雨伞借还柜的解锁口令是什么？” 转人工后继续询问手册页码。</p>
${demo.turns.map((t, i) => `<p><b>${chapterLabels[i]}</b>&emsp;${esc(t.text)}</p>`).join('')}</details></section>`
  : '';
const page = `${stamp}
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';script-src 'unsafe-inline';img-src 'self' file:;media-src 'self' file:;base-uri 'none';form-action 'none'">
<title>Concourse AI · 现场与工作台验收</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f5f6f4;color:#182820;font:15px/1.65 "Segoe UI","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
main,nav,header>div{width:min(1180px,91%);margin:auto}a{color:#096857;text-underline-offset:4px}a:hover{color:#05463a}button{font:inherit;cursor:pointer}
nav,.bar,.actions,#preview div{display:flex;align-items:center;gap:20px;flex-wrap:wrap}nav{padding:20px 0;justify-content:space-between}.bar{font-size:14px}nav strong{font-size:18px;letter-spacing:-.4px}
nav a{text-decoration:none;color:#425148}nav strong b{margin-left:8px;color:#096857;font-size:13px}
header{background:#103e34;color:white;padding:46px 0 36px}h1{font-size:clamp(28px,4.6vw,46px);margin:7px 0 0;letter-spacing:-1px}h2{font-size:24px;letter-spacing:-.5px;margin:0 0 18px}h3{margin:0 0 10px;font-size:17px}p{margin:6px 0 15px}
header p,header small{color:#c8e3d9}header small,.mono{font-family:Consolas,monospace;letter-spacing:.25px}
.stats,.cards,.twins,.summary{display:grid;gap:18px}.stats{grid-template-columns:repeat(4,1fr);border-top:1px solid #ffffff3d;margin-top:34px;padding-top:26px}.stats span{display:block;font-size:14px;color:#cce9de}.stats strong{font-size:32px;line-height:1.4;font-weight:600}
.stats i{font-size:17px;font-weight:400;font-style:normal;margin-left:6px;color:#d2f7e8}
section{margin:40px 0}.actions{gap:8px;margin-bottom:16px}button{border:1px solid #ced7d2;background:white;color:#425148;padding:7px 14px;border-radius:9px}button[aria-pressed=true]{background:#096857;color:white;border-color:#096857}button:hover{border-color:#096857}small{font-size:13px}
.cards{grid-template-columns:repeat(3,minmax(0,1fr))}.cards a,article,.summary,.block{background:white;border:1px solid #d9e0db;border-radius:13px;overflow:hidden}
.cards a{color:inherit;text-decoration:none}.cards a:hover{border-color:#096857}.cards div{background:#ebefec;aspect-ratio:16/10;display:flex;align-items:center;justify-content:center;overflow:hidden}
.cards img{height:100%;width:100%;object-fit:contain}
.cards span{padding:11px 16px;font-size:14px;font-weight:600;display:flex;justify-content:space-between}.cards b{color:#096857}
article,.block,.summary{padding:22px}.twins,.summary{grid-template-columns:1fr 1fr}.twins{gap:14px}article{min-width:0}article p,.muted{color:#52645b;margin-bottom:6px;font-size:14px}
.met{color:#08644f}.miss{color:#a34009;font-weight:650}.block{margin-bottom:14px}table{border-collapse:collapse;width:100%}td,th{text-align:right;padding:10px;font-weight:400;white-space:nowrap}th{font-size:13px;color:#60726a;background:#f4f7f5}tr+tr td{border-top:1px solid #e7ebe8}td:first-child,th:first-child{text-align:left}.scroll{overflow:auto}
.summary{margin:0;list-style:none;gap:0 32px}.summary li{display:flex;gap:12px;padding:9px 0;align-items:baseline;border-bottom:1px solid #eef1ef}.summary small{margin-left:auto;color:#62716a}.summary b{font-size:13px}.ok{color:#006955}.warn{color:#903000}.files{margin:20px 0;display:flex;gap:6px 16px;flex-wrap:wrap}
.summary li span{min-width:0}.summary li b,.summary li small{white-space:nowrap}.files a{overflow-wrap:anywhere}dialog{border:0;background:#0e211c;padding:12px;border-radius:12px;max-width:97vw;color:#fff}dialog::backdrop{background:#0d1816db}dialog img{display:block;max-width:92vw;max-height:78vh;object-fit:contain;margin:auto}#preview div{justify-content:center;margin-top:10px;gap:8px}dialog button{font-size:14px}dialog span{margin-right:6px}
.film{display:grid;grid-template-columns:minmax(0,2.1fr) minmax(280px,1fr);background:#fff;align-items:center;border-radius:14px;overflow:hidden;border:1px solid #d9e0db}.film video{display:block;width:100%;aspect-ratio:8/5;background:#112f29}.film aside{padding:20px 24px;min-width:0}.film button{display:flex;align-items:baseline;gap:1em;width:100%;border-radius:0;border:none;border-top:1px solid #e6ebe7;padding:12px 0;text-align:left;color:#16392c}.film button small{font:14px Consolas,monospace;color:#096857}.film button:hover,.film button[aria-current=true]{background:#eaf6f1;color:#096857}.film .files{margin:10px 0 0;font-size:14px}details{margin-top:14px;font-size:14px}summary{cursor:pointer;color:#096857}
#audit .actions{margin-top:18px;margin-bottom:10px}#audit-total{font-size:14px;color:#496259;margin-bottom:10px}
.lookup{margin-left:auto;display:flex;gap:10px;align-items:center;color:#496259;font-size:14px;max-width:100%;min-width:0}
.lookup input{font:inherit;color:#16392c;padding:9px 12px;min-width:0;flex:1;border-radius:9px;border:1px solid #bdcdc4}
#audit-rows{background:#fff;margin:0;border-radius:13px;border:1px solid #d9e0db;overflow:hidden}
#audit-rows div:not([hidden]){display:grid;grid-template-columns:minmax(120px,1fr) 2fr 2.2fr;gap:20px;padding:18px 22px;box-shadow:0 -1px #e0e9e5}
#audit-rows dd,#audit-rows dt{font-size:14px;line-height:1.75;margin:0;overflow-wrap:anywhere;min-width:0}
#audit-rows details{margin-top:7px}#audit-rows summary{cursor:pointer;color:#065e50;font-weight:600;padding:5px 0}
#audit-rows details p{font-size:14px;line-height:1.6;margin:8px 0}#audit-rows details .files{gap:5px 12px}
#audit-rows summary:focus-visible{outline:2px solid #086d59;outline-offset:2px}
#audit-rows dt{font-weight:650;color:#0b5a49}#audit-rows dd:last-child{color:#486259}
@media(max-width:970px){.lookup{width:100%}#audit-rows div:not([hidden]){grid-template-columns:1fr;gap:7px;padding:14px 16px}}
@media(max-width:870px){.film{grid-template-columns:1fr}.film aside{padding:16px}.cards{grid-template-columns:repeat(2,minmax(0,1fr))}.stats{grid-template-columns:1fr 1fr}.summary,.twins{grid-template-columns:1fr}.stats strong{font-size:28px}header{padding:30px 0}.bar{gap:14px}}
@media(max-width:540px){.cards{grid-template-columns:minmax(0,1fr);gap:12px}nav{gap:9px}section{margin:30px 0}.summary,.block,article{padding:14px}.summary li{gap:8px;font-size:14px}.actions button{font-size:14px;padding:7px 10px}.stats{gap:14px}.stats span{font-size:13px}.stats i{font-size:15px}.bar{font-size:13px}#preview span{width:100%;text-align:center}dialog img{max-width:86vw;max-height:68vh}}
</style></head><body>
<nav><strong>Concourse AI <b>STUDIO</b></strong><div class="bar">${demo ? '<a href="#demo">实录</a>' : ''}${films ? '<a href="#airport-tour">大屏导览</a>' : ''}<a href="#coverage">覆盖范围</a><a href="#product">官网对照</a><a href="#audit">模拟与差距</a><a href="#screens">界面</a><a href="#metrics">性能与恢复</a><a href="#checks">回归记录</a></div></nav>
<header><div><small>M1–M4 &nbsp; / &nbsp; 本机实测 &nbsp; / &nbsp; ${esc(suite.finished.slice(0, 10))} UTC</small>
<h1>现场与工作台验收记录</h1>
<p>按任务核对大屏接力、门店与场馆、数字人、八个渠道及外部回执。数据来自独立测试环境。商户查询采用回环合约，未连接生产商户或公网电话。</p>
<div class="stats">
<div><span>隔离套件通过</span><strong>${passed}<i>/ ${rows.length}</i></strong></div>
<div><span>混合 HTTP 请求</span><strong>${nops.toLocaleString('en-US')}<i>${errs} 异常</i></strong></div>
<div><span>网页与 App 问答首音 P95</span><strong>${esc(dist.audio.p95)}<i>ms</i></strong></div>
<div><span>语音问答符合预期</span><strong>${esc(dist.correct)}<i>/ ${esc(dist.total)} 轮</i></strong></div>
</div></div></header>
<main>${withQuality?'<section class="block" id="quality"><h2>语音、数字人与试穿</h2><p>查看同输入的新旧版视频、真人朗读、门号误识、动作遮挡和外部接口回读。</p><a href="./quality.html">打开 2.6 专项对照与原始记录 →</a></section>':''}${clip}${films}${boundary}${review}<section id="screens"><h2>从发布到会话结束</h2>
<p class="muted">${available.length} 组共 ${available.reduce((n, [, items]) => n + items.length, 0)} 张界面。手机尺寸截图来自浏览器。Android 编译、iOS 语法检查与真机运行分开验收。</p>
<div class="actions" aria-label="按业务筛选">${buttons}</div>
<div class="cards">${cards}</div>
</section>
<section id="metrics"><h2>性能与恢复</h2>
<div class="block"><h3>已接通的工作台问答 · PRD 目标对照</h3>
<p class="muted">单位为毫秒。网页与 App 视口各测一组，合并行使用全部原始轮次。首音按 P95 比较，动作与静音按单次上限比较。单次超限列统计超过对应毫秒数的次数。</p>
<div class="scroll" tabindex="0" role="region" aria-label="实时问答目标对照"><table><thead><tr><th>指标</th><th>样本数</th><th>P50</th><th>P95</th><th>最大值</th><th>目标</th><th>单次超限</th><th>本轮</th></tr></thead><tbody>${timings}</tbody></table></div>
<details id="voice-detail"><summary>展开 ${media.turns.length} 轮首音耗时</summary>
<p class="muted">转写列从输入结束算到浏览器收到文字，包含断句、识别和网络。尾部缓存按检测器保留的音频时长估算，断流等待只在收不到音频帧时记录。排队和识别由服务端计时。这四列用于定位转写延迟，不能与转写总时长相加。合成列算到开始发出语音，播放列算到浏览器有声。各端时钟与取整方式有差异。</p>
<div class="scroll" tabindex="0" role="region" aria-label="分轮首音耗时"><table><thead><tr><th>入口与问题</th><th>转写</th><th>尾部缓存</th><th>断流等待</th><th>排队</th><th>识别</th><th>回答</th><th>合成</th><th>播放</th><th>首音</th></tr></thead><tbody>${breakdown}</tbody></table></div></details>
<p class="muted">首次连接另列，每个入口各一次。点击视频至第一帧画面 / 欢迎语首音，${connects}。App 视口使用浏览器。<a href="./m4-media.json">查看逐轮数据</a></p></div>
<div class="block"><h3>${esc(load.tenants)} 个租户共用一个应用实例</h3>
<div class="scroll"><table><thead><tr><th>并发</th><th>请求量</th><th>请求 / 秒</th><th>中位数</th><th>P95</th><th>问答 P95</th><th>异常</th></tr></thead><tbody>
${load.results.map((v) => `<tr>${[v.parallel, v.summary.all.count, v.requestsPerSecond, v.summary.all.p50 + ' ms', v.summary.all.p95 + ' ms', v.summary.answer.p95 + ' ms', v.errors.length].map((x) => '<td>' + esc(x) + '</td>').join('')}</tr>`).join('')}
</tbody></table></div>
<p class="muted">${esc(load.cpu)} · Node ${esc(load.node)} · 回环 HTTP。已预热的 PostgreSQL 与关键词索引，含预期拒绝，不含音视频推理。</p></div>
<div class="twins">
<article><h3>实时数字人 · LAM</h3><p>${esc(dist.total)} 轮合成语音。从输入结束到浏览器远端音频有声计首音。动作和静音由浏览器记录，未校准物理屏幕和扬声器。口译、电话、LiteAvatar 与独立 LAM 问答另列。</p><p>限速丢包测试${weak.pass ? '通过' : '未通过'}。视频降为语音用时 ${(weak.downgradeMs / 1000).toFixed(2)} 秒，完全断流后 ${(weak.disconnectMs / 1000).toFixed(2)} 秒切换到文字。</p></article>
<article><h3>本机电话与数据保护</h3><p>${invites.length} 次 SIP 呼叫从 INVITE 到收到有声 RTP，P95 为 ${esc(p95(invites))} ms。仅测本机预热问候语，不能代表运营商通话或实时回答耗时。</p><p>脱敏及资金意图固定样本的异常记录共 ${privateErrors} 条。样本已用于规则调整，未做独立泛化验证。</p></article>
<article><h3>本机冷备份 · ${saved ? '关键统计一致' : '需检查'}</h3><p>${esc(recovery.tenants)} 个空间、${esc(recovery.files)} 个文件，核对 ${esc(recovery.after.orders)} 笔沙盒订单，共 ${money(recovery.after.paid)}。保留 ${esc(recovery.held)} 项待人工核实。</p><p>备份 ${esc(recovery.backupMs)} ms，复制恢复 ${esc(recovery.restoreMs)} ms，启动就绪 ${esc(recovery.readyMs)} ms。</p></article>
<article><h3>外部 PostgreSQL · 跨库恢复</h3><p>${esc(external.counts.orgs)} 个空间、${esc(external.counts.routes)} 条路由、${esc(external.orders)} 笔订单。恢复后 ${esc(external.offlineAtFirstStart)} 个渠道保持下线。旧会话${external.oldSessionsRejected ? '已拒绝' : '待复查'}。</p><p>备份 ${esc(external.backupMs)} ms，恢复 ${esc(external.restoreMs)} ms，启动就绪 ${esc(external.readyMs)} ms。单机临时库不代表生产灾备时限。</p></article>
${extended}</div></section>
<section id="checks"><h2>隔离回归记录</h2>${specialSummary}${oldMedia}<h3>工作台分项</h3><ul class="summary main-results">${rows.join('')}</ul>
<p class="muted">本轮套件结束于 ${esc(suite.finished)}。音视频、弱网、原生宿主和外部库恢复另行执行。页面只读取本地样例，不会连接工作台。</p>
<div class="files mono">${links}${[
  'live',
  'weak',
  'webview-live',
  'external-dr',
  'compat/suite',
  'compat-media/suite',
  'compat-media/lam',
  'guide-render',
  'field-tours',
  'guides',
  'looks',
  'voices',
  'sso',
  'turn',
  'model',
  'languages',
  'translation',
  'vision',
  'garment',
  'footwear',
  'wp',
  'android',
]
  .filter((k) => !special && existsSync(join(dir, k + '.log')))
  .map((k) => '<a href="./' + k + '.log">' + k + '.log</a>')
  .join('')}</div></section></main>
<dialog id="preview" aria-labelledby="caption"><img alt=""><div><span id="caption"></span><button id="prev">上一张</button><button id="next">下一张</button><button id="close">关闭</button></div></dialog>
<script>
const get=id=>document.getElementById(id),modal=get('preview'),filters=[...document.querySelectorAll('[data-filter]')],cards=[...document.querySelectorAll('[data-group]')];
const lookup=get('audit-find'),auditTabs=Array.from(document.querySelectorAll('[data-audit]')),allRows=Array.from(document.querySelectorAll('[data-phase]'));
let activeTab=auditTabs[0];
function updateAudit(){
 const query=lookup.value.trim().toLowerCase();
 for(const tab of auditTabs)tab.setAttribute('aria-pressed',String(!query && tab===activeTab));
 let count=0;
 for(const row of allRows){
   row.hidden=query ? !row.textContent.toLowerCase().includes(query) : row.dataset.phase!==activeTab.dataset.audit;
   if(!row.hidden)count++;
 }
 get('audit-total').textContent=count ? (query?'全部匹配':activeTab.textContent)+' · '+count+' 条':'没有匹配条目，请更换关键词或选择阶段。';
 get('audit-rows').hidden=!count;
}
function selectSection(tab) {
 lookup.value='';activeTab=tab;updateAudit();
}
for(const tab of auditTabs)tab.onclick=()=>selectSection(tab);
function showSection(hash) {
 const phase = hash === '#product' ? '6' : hash === '#audit' ? '0' : null;
 if (!phase) return;
 selectSection(auditTabs.find(tab=>tab.dataset.audit===phase));
 get('audit').scrollIntoView();
}
for(const link of document.querySelectorAll('nav a[href="#product"],nav a[href="#audit"]')){
 link.addEventListener('click',()=>showSection(link.hash));
}
window.addEventListener('hashchange',()=>showSection(location.hash));
showSection(location.hash);
lookup.addEventListener('input',updateAudit);
updateAudit();
for(const group of document.querySelectorAll('.film')){
 const movie=group.querySelector('video'),chapters=[...group.querySelectorAll('[data-seek]')];
 movie.addEventListener('play',()=>document.querySelectorAll('.film video').forEach(v=>{if(v!==movie)v.pause()}));
 for(const chapter of chapters)chapter.onclick=()=>{movie.currentTime=Number(chapter.dataset.seek);movie.play().catch(()=>{});};
 movie.addEventListener('timeupdate',()=>{
   const current=chapters.filter(c=>Number(c.dataset.seek)<=movie.currentTime).pop();
   for(const item of chapters)item.setAttribute('aria-current',String(item===current));
 });
}
let position=0;
for(const button of filters)button.onclick=()=>{
 for(const item of filters)item.setAttribute('aria-pressed',String(item===button));
 for(const item of cards)item.hidden=item.dataset.group!==button.dataset.filter;
};
function show(index){
 const visible=cards.filter(card=>!card.hidden);
 position=(index+visible.length)%visible.length;
 const original=visible[position].querySelector('img'),img=modal.querySelector('img');
 img.src=original.src;img.alt=original.alt;
 get('caption').textContent=original.alt+' · '+(position+1)+' / '+visible.length;
 if(!modal.open)modal.showModal();
}
for(const card of cards)card.onclick=e=>{
 if(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
 e.preventDefault();show(cards.filter(c=>!c.hidden).indexOf(card));
};
get('prev').onclick=()=>show(position-1);get('next').onclick=()=>show(position+1);get('close').onclick=()=>modal.close();
modal.addEventListener('keydown',e=>{if(e.key==='ArrowLeft')show(position-1);if(e.key==='ArrowRight')show(position+1)});
</script></body></html>`;
const indexFile = join(dir, 'audit.json');
if (existsSync(indexFile) && !(await lstat(indexFile)).isFile()) throw Error('验收索引路径无效');
await writeFile(indexFile, JSON.stringify(manifest, null, 2), 'utf8');
await writeFile(dest, page, 'utf8');
if (withQuality) {
  const {buildQuality} = await import('./quality-page.mjs');
  await buildQuality(dir);
}
console.log(
  'M4 evidence',
  dest,
  passed + '/' + rows.length,
  'screens',
  available.reduce((sum, [, items]) => sum + items.length, 0)
);
