import { qualityMetrics, normalized } from './quality-metrics.mjs';
import { join, resolve } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const stamp = '<!doctype html>\n<!-- LiveX quality v2.6 -->';
const esc = (v) =>
  String(v)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const percent = (v, precision = 2) => (100 * v).toFixed(precision) + '%';
const arrow = (title, a, b, foot) =>
  `<div><dt>${esc(title)}</dt><dd>${esc(a)} <b>→ ${esc(b)}</b></dd><small>${esc(foot)}</small></div>`;
const table = (
  name,
  rows,
  titles = ['原路径', '本次']
) => `<table aria-label="${esc(name)}"><thead><tr><th scope="col">${esc(name)}</th>${titles.map((h) => '<th scope="col">' + esc(h) + '</th>').join('')}</tr></thead>
<tbody>${rows.map(([title, a, b]) => '<tr><th scope="row">' + esc(title) + '</th><td>' + esc(a) + '</td><td>' + esc(b) + '</td></tr>').join('')}</tbody></table>`;
const thumb = (name, text) =>
  `<figure><a href="./${name}.png" aria-label="放大${esc(text)}"><img src="./${name}.png" alt="${esc(text)}"></a><figcaption>${esc(text)}</figcaption></figure>`;
const video = (name, title, note) =>
  `<figure><video aria-label="${esc(title)}" controls playsinline preload="metadata" src="./${name}.mp4" poster="./${name}.png"></video><figcaption><strong>${esc(title)}</strong> · ${esc(note)}</figcaption></figure>`;
const files = (...items) =>
  '<div class="links">' +
  items.map(([name, text]) => `<a href="./${name}.json">${esc(text)} ↗</a>`).join('') +
  '</div>';
const paired = (label, v, field = 'equivalent') => [
  label,
  v.primary[field] + ' / ' + v.n,
  v.visitor[field] + ' / ' + v.n,
];
function combined(rows) {
  return {
    n: rows.reduce((s, r) => s + r.n, 0),
    ...Object.fromEntries(
      ['primary', 'visitor'].map((k) => [k, { equivalent: rows.reduce((s, r) => s + r[k].equivalent, 0) }])
    ),
  };
}
const counts = (title, record, key) => [
  title,
  ...[record.previous, record.current].map((m) => percent(m[key + 'Hidden'] / m[key + 'Pixels'], 1)),
];
function streamTable(summary) {
  if (!summary) return '';
  const { quiet, station } = summary;
  const item = (name, fn) => [name, fn(quiet), fn(station)];
  return `<h3>真人录音经过浏览器后</h3>
<p>从同一测试集按编号摘要选出 ${quiet.n} 条不同文稿各一段，原声与加 10 dB 车站声的版本各回放一次。Chrome 通过 Web Audio 和本机 WebRTC 发送，服务端只做识别。逐句合并转写再计分，保留没收到文字的录音。这是两组实际回放，不增加独立录音数。</p>
${table(
  '本机语音链路',
  [
    item('字符错误率', (a) => percent(a.errors / a.chars, 3)),
    item('编辑次数 / 参考字数', (a) => a.errors + ' / ' + a.chars),
    item('整段正确', (a) => a.exact + ' / ' + a.n),
    item('无转写', (a) => a.empty + ' / ' + a.n),
    item('转写片段', (a) => a.transcripts),
    item('常规断句 / 持续静音 / 断包', (a) => [a.vad, a.silence, a.gap].join(' / ')),
    item('识别报错事件', (a) => a.speechErrors),
  ],
  ['原声', '车站声 10 dB']
)}
<p>连续收到接近零的音频至少 352 毫秒时，已通过人声检测的片段可提前收尾。静音不会单独开启识别。浏览器不同于整段音频解码，也没有模拟现场远讲、物理麦克风和声学回声。</p>
${files(['asr-stream', '真人 WebRTC 逐条计数'])}`;
}
function retryTable(group) {
  if (!group) return '';
  const item = (name, fn) => [name, ...group.map(fn)];
  return `<h3>让访客再说一遍门号</h3>
<p>当系统没有听清时，提示访客先说字母、稍停、再说完整号码。六组音色各读“B一二登机口怎么去”和“B，一二登机口怎么去”。前者复用原始提问，后者是同一音色重新合成的录音。收到提示后再命中单独统计。另测 B2、A12、B123 和拒绝导航。</p>
${table(
  '重说门号',
  [
    item('连读直接导航', (a) => a.firstDirect + ' / ' + a.pairs),
    item('字母后停顿直接导航', (a) => a.pausedDirect + ' / ' + a.pairs),
    item('按提示重说后命中', (a) => a.recoveredAfterPrompt + ' / ' + a.promptedToPause),
    item('其他输入误导航', (a) => a.wrongRoute + ' / ' + a.other),
    item('其他输入出现确认', (a) => a.controlsPrompted + ' / ' + a.other),
    item('其他输入提示重说', (a) => a.controlsReviewed + ' / ' + a.other),
    item('明确拒绝保留原路线', (a) => a.retained + ' / ' + a.refusals),
    item('多段转写或回复', (a) => a.split + ' / ' + (a.pairs * 2 + a.other)),
    item('意外查货', (a) => a.shopping + ' / ' + (a.pairs * 2 + a.other)),
  ],
  ['LAM', 'LiteAvatar']
)}
<p>此表不合并到首次识别的命中率。合成朗读的语速与音高也可能随标点改变。听到 B2 时不自动改成 B12。</p>
${files(['retry-routes', 'LAM 重说测试'], ['retry-routes-lite', 'LiteAvatar 重说测试'])}`;
}
export async function buildQuality(dir) {
  const target = join(dir, 'quality.html');
  const replay = existsSync(join(dir, 'motion-frames.json'));
  const station = existsSync(join(dir, 'station.html'));
  const receiver = existsSync(join(dir, 'receiver.html')) && existsSync(join(dir, 'receiver-browser.json'));
  if (existsSync(target) && !(await readFile(target, 'utf8')).startsWith(stamp))
    throw Error('Unrelated file at quality.html');
  const { records: r, receipt } = await qualityMetrics(dir);
  const css = await readFile(new URL('./quality-page.css', import.meta.url), 'utf8');
  const pub = r['asr-public'].summary,
    syn = r['asr-benchmark'].summary,
    legacy = r['asr-benchmark'].legacy.summary;
  const gates = r['asr-gates'],
    guard = gates.routes.visitor,
    live = receipt.browserGate,
    liveLite = receipt.browserGateLite;
  const { lam, lite, seconds } = r.presence,
    mouth = r['lip-motion'];
  const mov = r['fitting-motion'],
    [body] = r.fitting.samples,
    geo = r.fitting.geometry;
  const cal = r.calendar,
    publicSize = r['chart-public'],
    air = r['airport-public'].publication;
  const fit = body.baseline;
  const before = pub.primary,
    after = pub.visitor;
  const distinct = new Map();
  for (const row of gates.rows)
    if (normalized(row.reference) !== normalized(row.visitor) && !distinct.has(row.reference))
      distinct.set(row.reference, row);
  const misses = [...distinct.values()].slice(0, 5);
  const html = `${stamp}
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; media-src 'self' file:; img-src 'self' file:; base-uri 'none'">
<title>LiveX · 语音、数字人与试穿实测</title><style>${css}</style></head>
<body id="top"><header><div class="wrap">
<div class="top"><span>LiveX　/　实测 2.6</span><nav aria-label="对照项目">
<a href="#speech">语音</a><a href="#host">数字人</a><a href="#wear">试穿</a><a href="#services">接口</a>
${existsSync(join(dir, 'index.html')) ? '<a href="./index.html">全部验收 ↗</a>' : ''}</nav></div>
<h1>同样的输入，效果差多少</h1>
<p>语音用同一份解码音频，数字人用相同语音与模型输出，试穿用同一组姿态。下方分开列出真人朗读、合成问句、视频测试与外部接口，所有对照可离线查看。</p>
<dl class="stats">
${arrow('真人朗读字错率', percent(before.cer), percent(after.cer), pub.n + ' 段普通话 · 越低越好')}
${arrow('嘴部开合与音量相关性', mouth.previous.r.toFixed(3), mouth.current.r.toFixed(3), 'LiteAvatar · ' + mouth.frames + ' 帧 · 辅助指标')}
${arrow('前臂区域被球衣遮挡', ...counts('', mov, 'arm').slice(1), mov.ready + ' 帧 · 固定取样 · 越低越好')}
</dl></div></header><main class="wrap">
<section id="speech"><h2><span>01</span>语音识别</h2>
${station ? '<p><a href="./station.html">查看车站噪声下的真人朗读和大屏问路 →</a></p>' : ''}
<p>本组主识别函数版本为 ${receipt.primaryVersion}。${receipt.primarySource.matchesV24 ? '五项指纹与 v2.4 一致。' : 'R13 的语言判断同时接受全角英文字母，另四项指纹与 v2.4 一致。'}下面两列使用本组主识别和访客识别，均取同一批录音。</p>
<p>用 Google FLEURS 普通话测试集的全部 ${pub.n} 段朗读，经过 Opus 编解码和本机语音活动检测，共得到 ${pub.clips} 个片段。两个路径逐段使用同一份音频，再按原录音拼回。计分忽略标点、空白和大小写，保留数字写法差异。</p>
${table(
  '真人朗读 · ' + pub.chars.toLocaleString('zh-CN') + ' 字符',
  [
    ['字错率', percent(before.cer, 3), percent(after.cer, 3)],
    ['插入、替换与删除总数', before.errors, after.errors],
    ['整段一致', before.exact, after.exact],
  ],
  ['SenseVoice', '访客识别']
)}
<p>${pub.changed} 段文本有变化，其中 ${pub.better} 段错误减少、${pub.worse} 段错误增加，其余变化没有减少编辑次数。本项目没有用这批录音训练模型。朗读和现场问路的噪声、距离与口音不同。</p>
<p>这批录音包含 ${pub.byReference.n} 条不同的标准化文稿，分别朗读 1 至 3 次。将同一文稿的错误与字符数分别相加、相除，再对所有文稿取平均，字错率从 ${percent(pub.byReference.primary, 3)} 变为 ${percent(pub.byReference.visitor, 3)}。其中 ${pub.byReference.better} 条文稿错误减少，${pub.byReference.worse} 条增加。</p>
${streamTable(receipt.stream)}
<h3>门号与业务词</h3>
<p>主测用 3 组 Kokoro 音色，36 条固定问题分别测原声与 20 dB 加噪。下表的等价口径只统一登机口前的中英文数字写法，字母、顺序、额外数字都必须匹配。原始一致率只忽略标点、空白和大小写。</p>
${table('合成问句', [
  paired('原始整句一致', syn.all, 'exact'),
  paired('门号归一后整句一致', syn.all),
  paired('原声', syn.clean),
  paired('20 dB 加噪', syn['20dB']),
  paired('场馆与服务词', syn.terms),
  paired('含门号', syn.codes),
  paired('对照问句', syn.controls),
  ['单段识别 P95', syn.all.primary.p95Ms + ' ms', syn.all.visitor.p95Ms + ' ms'],
])}
<p>识别耗时包含复核等待。说完到数字人首音还包括断句、业务处理、合成与网络，另见工作台首音分布。合成输入的发音可能吞掉字母和数字。</p>
<aside class="callout"><p><strong>仍需确认完整门号。</strong> 另用 6 组音色、16 个说法共 ${gates.rows.length} 次。${gates.summary.B12.n} 个目标 B12 中，${guard.matched} 次直接命中，${guard.confirmed} 次要求确认，${guard.missed} 次未命中。其余 ${gates.rows.length - gates.summary.B12.n} 次中，${guard.unexpected} 次误导航到 B12，${guard.unexpectedConfirm} 次多余确认。${guard.refusals} 条明确拒绝均保留原路线。</p></aside>
<details><summary>独立门号测试、旧样本与识别偏差</summary>
${table('合成补测', [
  paired('独立门号 · 归一', gates.summary.all),
  paired('旧样本切分 · 归一', legacy.all),
  ...['gate', 'lounge', 'manual'].map((id, i) =>
    paired(['旧 B12', '旧休息室', '旧手册'][i], combined([legacy[id], legacy[id + '-noise']]))
  ),
])}
<p>旧样本来自 6 份固定音频，每份以 16 个起点复测。不能当成 96 个独立说话者。以下取独立组中仍未正确识别的原始问句与新版转写。</p>
${table(
  '示例',
  misses.map((v) => [v.condition === 'clean' ? '原声' : '加噪', v.reference, v.visitor]),
  ['合成原文', '实际转写']
)}
</details>
<h3>接通大屏后，路线真的变了吗？</h3>
<p>复用上面 96 段未加噪的合成录音，通过 Chrome 的测试麦克风送进已发布的 M4 大屏。两种引擎各测 96 次。每次从咖啡店路线开始，核对 WebRTC 字幕、服务端任务、屏幕目的地、确认按钮和有声回传。原稿全部用汉字记数，B 十二与 B12 在原始口径下会判为不同。触发确认后，另外用键盘补充一个字母，检查路线和任务。键盘答复不计为语音命中。</p>
<p>语音补答另测 18 次。先键入“去十二号登机口”，待大屏追问后播放“字母 B”“字母 A”或“不是字母 B”。三种答复各用 6 个音色。这些补答不计入前 96 次命中率和延迟。</p>
<p>门号有疑问时，系统可只播固定的重说提示，保持原路线和选品。单列这类轮次。未转写时整句按缺字计入等价字错率，提示可听不算直接导航。全组首音包含重说，另列确实导航和提示重说各自的首音。</p>
${[
  [live, 'LAM'],
  [liveLite, 'LiteAvatar'],
]
  .map(([flow, engine]) =>
    table(
      engine + ' 大屏',
      [
        [
          '转写',
          flow.exact + ' / ' + flow.n + ' 原始整句一致',
          flow.equivalent + ' / ' + flow.n + ' 门号等价整句一致',
        ],
        ['等价字错率', percent(flow.cer, 2), flow.errors + ' 处编辑 / ' + flow.characters + ' 字'],
        [
          '目标 B12',
          flow.direct + ' / ' + flow.requested + ' 直接导航',
          flow.confirm + ' 次确认，' + flow.missed + ' 次未命中',
        ],
        [
          '非目标输入',
          flow.wrongRoute + ' / ' + flow.other + ' 误导航',
          flow.partialConfirm + ' 次缺字母确认，' + flow.extraConfirm + ' 次多余确认',
        ],
        [
          '保留原路线',
          flow.refusalsKept + ' / ' + flow.refusals + ' 否定请求',
          flow.ambiguousKept + ' / ' + flow.ambiguous + ' 多目标请求',
        ],
        ['键盘补充字母', flow.navigated + ' 次补 B 后导航', flow.preserved + ' 次补 A 后保留原路线'],
        [
          '语音补答 B',
          flow.letters.direct + ' / ' + flow.letters.requested + ' 次补 B 后导航',
          flow.letters.wrongRoute + ' / ' + flow.letters.other + ' 次补 A 或否认后误导航',
        ],
        [
          '语音补答 A 与否认',
          flow.letters.understoodA + ' / 6 次提示 A12',
          flow.letters.refused + ' / 6 次否认后保留原路线',
        ],
        ['全组首音', flow.audioP50 + ' 毫秒（P50）', flow.audioP95 + ' 毫秒（P95）'],
        ['直接导航首音', flow.direct + ' 次', flow.directP95 + ' 毫秒（P95）'],
        ['提示重说首音', flow.reviews + ' 次暂缓提交', flow.promptP95 === null ? '无此情况' : flow.promptP95 + ' 毫秒（P95）'],
      ],
      ['观察值', '补充记录']
    )
  )
  .join('')}
${retryTable(receipt.retry)}
${files(['asr-public', '真人逐条计数'], ['asr-benchmark', '主测与旧音频'], ['asr-gates', '门号及导航结果'], ['spoken-routes', 'LAM 大屏'], ['spoken-routes-lite', 'LiteAvatar 大屏'])}
</section>
<section id="host"><h2><span>02</span>数字人表现</h2>
${receiver ? '<p><a href="./receiver.html">播放浏览器实际收到的四段 WebRTC 录像，对照声音和口型曲线 →</a></p>' : ''}
<p>两段视频用同一段 ${seconds} 秒的合成语音。每段左侧为 2.4，右侧为 2.6。可以暂停、拖动进度或全屏比较。样例仅限本机评估。</p>
<div class="col">${video('portrait-compare', 'LAM 立体向导', '保留 52 个模型通道，新增语音节拍、目光、停顿和头部响应。')}${video('lite-compare', 'LiteAvatar 样例', '保留 32 个模型通道，调整面部合成范围、纹理和静音过渡。')}</div>
${table(
  '逐帧核对',
  [
    ['嘴部周边平均像素变化', lite.oldOuterMAE, lite.outerMAE],
    ['嘴部中心平均像素变化', lite.oldCoreMAE, lite.coreMAE],
    ['静音开口均值', mouth.previous.meanSilent, mouth.current.meanSilent],
    ['有声开口均值', mouth.previous.meanActive, mouth.current.meanActive],
    ['六秒前后待机画面平均变化 · LAM', lam.oldIdle6sMAE, lam.idle6sMAE],
  ],
  ['2.4', '2.6']
)}
<p>用 Face Landmarker 独立测量成片的内唇间距，并按双眼外角间距归一。开合与音量的相关性只衡量同步变化。视频帧数、封装时长差和开合指标都不能证明逐音素准确、网络同步或真人观感。LiteAvatar 仍使用 ${lite.sourceFrames} 帧本机样例循环。</p>
<details><summary>查看 12 位向导的造型</summary>${thumb('portrait-lineup', '12 位程序化三维形象，共用语音和表情驱动。')}</details>
${files(['presence', '表情和合成数据'], ['lip-motion', '口型测量'])}
</section>
<section id="wear"><h2><span>03</span>真人动作下的试穿</h2>
${replay ? '<p><a href="./motion.html">逐帧对比球衣、外套和跑鞋，或拖动分隔线检查细节 →</a></p>' : ''}
<p>TensorFlow 姿态测试视频共 ${mov.frames} 帧，每秒 5 帧。本机模型检出单人 ${mov.tracked} 帧，连续确认后有 ${mov.ready} 帧可试穿。两版渲染分别使用同一组检测结果。上方为原始画面，中间为 2.4，下方为 2.6。点击图片可放大。</p>
<div class="col">${thumb('move-jersey', '球衣 · 检查前臂与号码的前后关系。')}${thumb('move-coat', '外套 · 检查转身、领口和手腕位置。')}</div>
${table(
  '动作测试',
  [
    ['显示球衣的帧数', mov.previous.jersey, mov.current.jersey],
    ['显示外套的帧数', mov.previous.coat, mov.current.coat],
    ['显示跑鞋的帧数', mov.previous.shoes, mov.current.shoes],
    counts('前臂采样区被球衣遮挡', mov, 'arm'),
    counts('原上衣色块被新衣覆盖', mov, 'shirt'),
    ['球衣改变的浅灰区域', mov.previous.shirtBeyond, mov.current.shirtBeyond],
    ['外套改变的浅灰区域', mov.previous.coatBeyond, mov.current.coatBeyond],
    counts('面部中心被外套遮挡', mov, 'head'),
    counts('原鞋浅色采样区被覆盖', mov, 'feet'),
  ],
  ['2.4', '2.6']
)}
<p>前臂和鞋用参考坐标附近的固定颜色范围，面部中心用鼻尖附近区域，上衣用原衣颜色。宽松版型和立体袖子会改变原有轮廓，所以也列出浅灰背景像素的变化。这些都是针对该视频的可重复测量。分割图可用 ${mov.masks} 帧。其他帧按当帧关节深度和局部边缘恢复前臂。参考坐标为模型输出，未测实物合身度、布料受力或多人运动。</p>
<h3>衣服边缘还露出多少原衣？</h3>
<p>再用同一组姿态和 2.6 的三维模型，仅切换领口和侧缝补边。以下为所有有效帧的采样像素总数。原衣、前臂与浅灰背景分开看。浅灰区域会包含阴影和部分其他物体，不能作为精确的人体轮廓。</p>
${table(
  '试穿补边',
  [
    ['球衣露出的原衣', ...[mov.meshOnly, mov.current].map((m) => m.shirtPixels - m.shirtHidden)],
    ['外套露出的原衣', ...[mov.meshOnly, mov.current].map((m) => m.shirtPixels - m.coatHidden)],
    ['球衣遮挡的前臂', mov.meshOnly.armHidden, mov.current.armHidden],
    ['球衣改变的浅灰区域', mov.meshOnly.shirtBeyond, mov.current.shirtBeyond],
    ['外套改变的浅灰区域', mov.meshOnly.coatBeyond, mov.current.coatBeyond],
  ],
  ['关闭补边', '开启补边']
)}
<p>分割可用时仅补衣物类。其余帧必须满足原衣颜色集中、与周围背景区分明显等条件。侧身、宽松衣和低照度下仍可能露底。手腕和面部保护另用固定色块测试。</p>
<h3>同一张照片，三维贴合与遮挡</h3>
${thumb('fit-compare-top', '球衣和棉服各一组对照。棉服挡住的面部中心像素从 ' + fit.face.before.covered + ' 降至 ' + fit.face.after.covered + '，采样区共 ' + fit.face.before.region + ' 像素。')}
${thumb('fit-compare-shoes', '两只脚分别比较。鞋底低于脚跟与脚尖参考线的距离由 ' + fit.oldFeet.map((f) => f.belowLandmarksPx).join('、') + ' 降至 ' + body.footwear.map((f) => f.belowLandmarksPx).join('、') + ' 像素。参考线不代表实际地面。')}
<details><summary>查看镜框与静止抖动测试</summary>${thumb('fit-glasses', '眼镜 · 静态样例的平面和三维叠加。')}<p>输入肩部位置交替偏移 ${geo.rawPx.toFixed(2)} 像素。滤波后平均偏移 ${geo.smoothedPx.toFixed(2)} 像素。模型缺失、多人与空镜均单独验过。</p></details>
${files(['fitting-motion', '动作逐帧记录'], ['fitting', '相机、灯光和几何'])}
</section>
<section id="services"><h2><span>04</span>真实接口与测试数据</h2>
<h3>商品尺寸</h3>
<p>已核验 SanMar 的 BC3001 与 5000 两份规格表。BC3001 的 M 码胸宽 ${publicSize.sizeM.widthMm} 毫米，衣长 ${publicSize.sizeM.lengthMm} 毫米。固定动作换 S、L 码后，实测三维衣服图层覆盖 ${esc(publicSize.renderedPixels.join('、'))} 像素。价格和库存仍来自隔离门店文件。</p>
${publicSize.outerwear ? '<p>第二家隔离门店从 JST56 和 JST70 规格表读取 18 档、54 项测量值。逐档核对胸宽、衣长、后领中心至袖口距离和大屏商品答复。厂商规格不包含门店库存。</p>' : ''}
<h3>香港机场交通与天气</h3>
<p>下列内容是测试时的公开只读快照，不可用作实时出行建议。大屏从本站读取，号码在本机筛选。历史航班没有登机口，不能用于导航。数据来源及适用条件见记录。</p>
${table(
  '公开数据',
  [
    ['港铁机场快线', air.rail.asOf, air.rail.trips.length + ' 条'],
    ['香港天文台机场气温', air.temperature.asOf, air.temperature.celsius + ' °C'],
    ['香港机场离港记录', air.history.date, air.history.total + ' 条'],
  ],
  ['香港时间', '读取结果']
)}
<h3>电话预约</h3>
<p>${esc(cal.provider)} 通过 CalDAV 独立回读。${cal.accounts} 个测试租户、${cal.calls} 通本机 SIP 通话、${cal.bookings} 个预约，竞争同一时段仅 ${cal.concurrentReceipts} 个回执。重启后只读核对，并验证取消、时段变化和额外重叠。短信仍为签名沙盒，未接运营商、真实门店或客户日历。</p>
${files(['chart', '门店尺码'], ['chart-public', '公开尺码'], ['airport-public', '公开接口'], ['airport-guards', '离线与错误处理'], ['calendar', '日历回读'])}
</section>
<section id="sources"><h2><span>05</span>复测范围与来源</h2>
<ol>
<li>朗读来自 <a href="https://huggingface.co/datasets/google/fleurs">Google FLEURS</a> 普通话测试集，Conneau 等，2022，<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>。本机重采样、编码、切分并统计，报告不含原录音。</li>
<li>动作来自 <a href="https://github.com/tensorflow/tfjs-models/tree/6a9a5e8a7f50421ff6310bd1db566b5929ba1ec3/pose-detection/test_data">TensorFlow 模型测试数据</a>。姿态图、参考动作与本机人物样例只用于本地演示复核。不可据此认定商业肖像、模型或分发许可。</li>
<li>交通、温度、历史航班来自香港铁路有限公司、香港天文台、香港机场管理局及 <a href="https://data.gov.hk/sc/terms-and-conditions">资料一线通</a>。规格表由商户主动选择后读取。访问外部来源需要联网，报告打开时不联网。</li>
</ol>
${files(['quality', '原始结果、视频与截图的 SHA-256'])}
</section>
</main><footer><div class="wrap"><a href="#top">回到页首 ↑</a></div></footer></body></html>`;
  if (/NaN|undefined/.test(html)) throw Error('Incomplete output');
  await writeFile(join(dir, 'quality.json'), JSON.stringify(receipt, null, 2) + '\n');
  await writeFile(target, html + '\n');
  if (replay) {
    const { buildReplay } = await import('./motion-review.mjs');
    await buildReplay(dir);
  }
  return receipt;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.LIVEX_EVIDENCE) throw Error('Set LIVEX_EVIDENCE');
  const proof = await buildQuality(resolve(process.env.LIVEX_EVIDENCE));
  console.log('Quality report verified', Object.keys(proof.files).length, 'inputs');
}
