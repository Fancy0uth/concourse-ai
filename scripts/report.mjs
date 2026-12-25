// Build a local evidence page only from recorded fixtures. No server or CDN.
import { existsSync } from 'node:fs';
import { readFile, writeFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { strict as assert } from 'node:assert';

if (!process.env.LIVEX_EVIDENCE) throw Error('请先将 LIVEX_EVIDENCE 设置为本次回归证据目录。');
const root = resolve(process.env.LIVEX_EVIDENCE);
const path = name => join(root, name);
const has = name => existsSync(path(name));
const json = async file => JSON.parse(await readFile(path(file), 'utf8'));
const esc = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const refs = has('voice/speech.json') ? await json('voice/speech.json') : {};
const pilot = has('pilot-results.json') ? await json('pilot-results.json') : null;
const renderOnly = has('render-only.json') ? await json('render-only.json') : [];
const list = [];
for (const [name,title,tech] of [
  ['lite_avatar','LiteAvatar','官方样例 · 音频驱动人像'],
  ['lam_audio','LAM','Audio2Expression · 原创 3D 模型']
]) {
  const clip = name + '-rtc';
  const log = 'voice-' + name + '.json';
  if (!has(log) || !has(clip + '.json')) continue;
  const voice = await json(log), rtc = await json(clip + '.json');
  const sync = has(clip + '.sync.json') ? await json(clip + '.sync.json') : null;
  assert.equal(voice.engine, name);
  assert.equal(rtc.engine, name);
  assert.ok(voice.all.n > 0 && voice.all.n === voice.samples.length);
  const fps = rtc.tracks.find(track => track.kind === 'video')?.framesPerSecond;
  const stamp = (await stat(path(log))).mtime;
  list.push({ name, title, tech, clip, log, voice, rtc, sync, fps, stamp });
}
if (!list.length) throw Error('未找到同一引擎的 RTC 和对话记录。先运行 npm run test:live -- --record --bench。');
const hasAudio = has('voice/speech.json');
const hasVideo = list.some(e => has(e.clip + '.webm'));
const marker = '<!-- livex-evidence-v1 -->';
const target = 'index.html';
if (has(target) && !(await readFile(path(target), 'utf8')).startsWith(marker)) {
  throw Error('该目录的 index.html 属于其他项目，请换用独立证据目录。');
}
const count = list.reduce((n, e) => n + e.voice.all.n, 0);
const stamp = new Date(Math.max(...list.map(item => +item.stamp))).toLocaleDateString('zh-CN');
const video = (file, text, muted = false) => has(file) ?
  `<video src="${file}" aria-label="${esc(text)}" preload="auto" controls playsinline ${muted ? 'muted' : ''}></video>` : '';
const link = (file, text) => has(file) ? `<a target="_blank" rel="noopener" href="${file}">${text} ↗</a>` : '';
const metric = (n, goal, higher = false) => {
  if (typeof n !== 'number') return '未测';
  const ok = higher ? n >= goal : n <= goal;
  return `<span class="${ok?'ok':'miss'}" title="${ok?'本轮达标':'本轮超出目标范围'}">${n}${ok?'':' *'}</span>`;
};
function engine(e) {
  const { clip, title, tech, voice, rtc, sync, fps, log } = e;
  return `<article class="engine">
    <div class="poster">${video(clip+'.webm', title+' 浏览器收流录制')}</div>
    <div class="measure">
      <h3>${title}</h3><small>${tech}</small>
      <div class="speed">${metric(voice.all.p95, 1200)}<span> ms</span></div>
      <div class="label">首音 P95 · ${voice.all.n} 次问答</div>
      <dl>
        <dt>画面变化最大值</dt><dd>${metric(voice.visible?.max, 2000)} ms</dd>
        <dt>插话停播最大值</dt><dd>${metric(voice.interruption.max, 300)} ms</dd>
        <dt>浏览器音画偏差</dt><dd>${metric(sync?.browser?.absoluteSkewMs, 40)} ms</dd>
        <dt>接收帧率</dt><dd>${metric(fps, 25, true)} FPS</dd>
      </dl>
      <div class="links">${link(log,'逐轮数据')} ${link(clip+'.json','收流')} ${link(clip+'.sync.json','同步')}</div>
    </div>
  </article>`;
}
const categories = [
 ['数字人与知识',[
   ['pilot-pdf','试用大屏 · 手册第 2 页'],['pilot-ocr','试用大屏 · 扫描件第 4 页'],['pilot-cafe','问路后切回导航'],
   ['studio-pdf','Studio 发布与试问'],['speech-lite_avatar-manual','语音查手册 · LiteAvatar'],['speech-lam_audio-manual','语音查手册 · LAM'],['avatar-studio','引擎切换与预览'],['audio-fallback','仅语音'],['text-fallback','断开后继续打字']
 ]],
 ['路网与选购',[
   ['t2-reroute','主通道关闭后改道'],['t2-lift','无障碍与电梯'],['t2-mobile','手机继续导航'],['shop-cart','购物车与规格'],['shop-mobile','手机确认应付金额'],['shop-receipt','沙盒订单回执'],['shop-ledger','库存与对账']
 ]],
 ['互动体验',[
   ['eyewear-3d','商品 3D 预览'],['try-on','单人关键点试戴'],['lounge-day','休息室日景'],['lounge-night','夜景与家具位置'],['moments-preview','旅途留影预览'],['moments-mobile','手机端解密领取'],['bilingual','中英文字幕'],['speech-lam_audio-en-price','英语询价转中文']
 ]],
 ['设备视口',[
   ['device-halo','Halo · 1440 × 1024'],['device-gateway','Gateway · 1080 × 1920'],['device-portal','Portal · 1280 × 800'],['device-tablet','平板 · 768 × 1024'],['device-compact','触屏 · 390 × 844'],['device-small','窄屏 · 360 × 800'],['device-compact-store','窄屏商品'],['device-compact-camera','窄屏相机']
 ]],
].map(([title, rows])=>[title,rows.filter(([file])=>has(file+'.png'))]).filter(([,rows])=>rows.length);


const panels = categories.map(([title, rows],index) => `<div class="gallery" id="set${index}" aria-label="${title}" ${index?'hidden':''}>
  ${rows.map(([file,caption]) => `<a class="photo" href="${file}.png" target="_blank" rel="noopener">
    <img loading="lazy" width="512" height="320" alt="${esc(caption)}" src="${file}.png"><span>${esc(caption)} ↗</span></a>`).join('')}</div>`).join('');
const gateLabels = { routed: '直接导航', confirm: '等待确认', repeat: '请重新说明门号', held: '门号存疑，保留原路线' };
function gateSummary(voice) {
  const rows = voice.samples.filter(s => s.name === 'gate');
  if (!rows.length || !rows.every(s => Object.hasOwn(gateLabels, s.gateOutcome))) return voice.clarifications + ' 次门号澄清';
  return Object.entries(gateLabels).map(([key, label]) =>
    label + ' ' + rows.filter(s => s.gateOutcome === key).length + ' 次'
  ).join(' · ');
}
const trials = list.map(({voice,title}) => `<details><summary>${title} · ${voice.all.n} 轮问答 · ${gateSummary(voice)}</summary>
  <div class="scroll"><table><thead><tr><th>轮次</th><th>麦克风输入 / 识别文本</th><th>播报内容</th><th>首音</th><th>画面</th><th>插话</th></tr></thead><tbody>
  ${voice.samples.map((s,i) => {
    const key = /^[a-z-]+$/.test(s.name) ? s.name : '';
    const wav = 'voice/'+key+'.wav';
    const q = refs[key.replace(/-noise$/,'')]?.reference;
    const review = s.translationCheck && (!s.translationCheck.matchesInput || !s.translationCheck.matchesOutput);
    return `<tr>
      <td>${String(i+1).padStart(2,'0')}<small>${s.translate?'互译':''}${key.endsWith('-noise')?' 加噪':''}</small></td>
      <td class="input">${q?`<small>${esc(q)}</small>`:''}${s.held?'未提交，等待核对':esc(s.transcript)}${has(wav)?`<audio controls preload="none" src="${wav}" aria-label="第 ${i+1} 轮的合成输入"></audio>`:''}</td>
      <td class="spoken">${Object.hasOwn(gateLabels, s.gateOutcome) ? `<small data-gate="${s.gateOutcome}">${gateLabels[s.gateOutcome]}</small>` : ''}${review?`<strong class="miss">请复核原句与译意</strong><br>`:""}${esc(s.spoken)}</td>
      <td>${s.firstAudioMs}</td><td>${s.firstPoseMs??'—'}</td><td>${s.bargeMs??'—'}</td>
    </tr>`;
  }).join('')}</tbody></table></div></details>`).join('');
const stats = list.map(({title,voice,rtc,sync}) => `<tr>
 <th>${title}</th><td>${rtc.firstFrameMs}</td><td>${voice.all.p50} / ${voice.all.p95} / ${voice.all.max}</td>
 <td>${voice.visible?.p50??'—'} / ${voice.visible?.p95??'—'} / ${voice.visible?.max??'—'}</td><td>${voice.interruption.n} 次 · ${voice.interruption.p50} / ${voice.interruption.p95} / ${voice.interruption.max??'—'}</td>
 <td>${rtc.manualStopMs}</td><td>${rtc.vadAckMs}</td><td>${sync?.absoluteSkewMs??'—'}</td>
 </tr>`).join('');
const pilotAnswers = pilot ? `<section id="manual"><div class="bar"><h2>四页手册复查</h2>${link('pilot-results.json','检索记录')}</div>
 <p>${esc(pilot.manual)} · 试用实例逐页查询。前三页提取文字，第 4 页在本地用 OCR 识别。</p>
 <div class="answers">${pilot.pages.map(row => `<article><small>第 ${row.page} 页 · ${row.ocr?'扫描图':'文本'}</small>
   <h4>${esc(row.query)}</h4><p>${esc(row.answer.split('\n')[0])}</p></article>`).join('')}</div></section>` : '';


const page = `${marker}
<!doctype html><html lang="zh-CN"><head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>LiveX · T2 本机验收记录</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#152a3c;background:#f5f7f8;font:15px/1.65 "Segoe UI","Microsoft YaHei UI","PingFang SC",sans-serif;font-variant-numeric:tabular-nums}
main,header{max-width:1250px;margin:auto;padding:0 clamp(16px,4vw,52px)}
header,.bar,nav,.brand,.links,.tabs{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
header,.bar{justify-content:space-between}header{padding-top:24px;padding-bottom:22px;border-bottom:1px solid #dce3e6}
.brand{font-weight:740;letter-spacing:-.6px;font-size:24px;gap:12px}.brand:before{content:"";width:24px;height:24px;border:6px solid #0c7965;border-radius:50%;border-right-color:#abddc8;transform:rotate(-30deg)}
.brand b{padding-left:14px;border-left:1px solid #b6c0c9;letter-spacing:.07em;font-size:13px;font-weight:600;color:#627687}
a{color:#145693;text-decoration-thickness:1px;text-underline-offset:4px}a:hover{color:#027659}
nav a{font-size:14px;font-weight:600;text-decoration:none}.cta{background:#102e44;color:white;padding:10px 18px;border-radius:9px}.cta:hover{background:#096957;color:white}
.headline{padding:40px 0 22px}h1,h2,h3,h4,p,dl{margin:0}h1{font-size:clamp(29px,3.5vw,46px);line-height:1.3;letter-spacing:-.04em;margin:7px 0 11px}h2{font-size:24px;letter-spacing:-.4px}h3{line-height:1.15;font-size:24px;letter-spacing:-.5px}h4{font-size:15px;margin:6px 0}
.label,small,.links{font-size:13px;color:#5b6f7f}small{display:block}.eyebrow{font-size:13px;color:#036a58;font-weight:650;letter-spacing:.1em}
p{color:#516575}.deck{max-width:74ch}.duo{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,485px),1fr));gap:18px}
.engine,.answers article,details,.gallery a,.scroll.box,.film{background:white;border:1px solid #dce4e6;border-radius:16px}
.engine{display:grid;grid-template-columns:46% minmax(0,1fr);padding:12px;min-width:0;gap:5%;align-items:center}
.poster{overflow:hidden;background:#102e44;border-radius:10px;aspect-ratio:480/620}.poster:empty{display:none}.engine:has(.poster:empty){display:block;padding:25px}
video{display:block;width:100%;height:100%;object-fit:contain;background:#102e44}audio{display:block;max-width:230px;width:100%;height:30px;margin-top:7px}
.measure{padding:7px 10px 7px 0;min-width:0}.measure small{margin-top:4px}.speed{font-weight:700;font-size:42px;line-height:1.1;letter-spacing:-1px;margin-top:17px}.speed span+span{color:#657987;letter-spacing:0;font-size:17px;font-weight:500}
.ok{color:#096955}.miss{color:#ab461f}dl{margin:13px 0;display:grid;grid-template-columns:1fr auto;gap:5px 4px;border-top:1px solid #e3eaed;padding-top:12px;font-size:14px}dt{color:#476072}dd{margin:0;text-align:right;font-weight:600}.links{gap:10px}
.note{font-size:13px;margin-top:15px;max-width:105ch}section{margin-top:38px;scroll-margin-top:20px}section>.bar,section>h2{margin-bottom:11px}
.answers,.gallery{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-top:16px}.answers article{padding:20px}.answers small{font-weight:600;color:#096955}.answers p{font-size:14px}
.film{margin:18px 0 22px;padding:16px;display:grid;gap:26px;grid-template-columns:1.8fr minmax(230px,1fr);align-items:center}
.film video{border:1px solid #e4eaed;border-radius:10px;height:auto;max-height:440px;background:#edf2f6}.film p{margin:10px 0 14px;max-width:32ch}
.tabs button{background:none;border:none;color:#43586b;padding:9px 15px;border-radius:8px;cursor:pointer;font:inherit}
.tabs button[aria-pressed=true]{color:white;background:#193c52}.tabs{gap:2px}
.gallery a{display:block;padding:6px;border-radius:12px;font-size:14px;text-decoration:none;transition:border-color .15s}.gallery a:hover{border-color:#077459}.gallery img{display:block;width:100%;height:auto;aspect-ratio:16/10;object-fit:contain;background:#eff3f6;border-radius:7px}
.gallery span{display:block;padding:7px 6px 4px}
.scroll{overflow:auto;max-width:100%;max-height:65vh;scrollbar-color:#a6b7c2 transparent}
table{width:100%;border-collapse:collapse;font-size:14px;text-align:left}thead{position:sticky;top:0;z-index:1}th,td{padding:13px 15px;border-bottom:1px solid #e6ebed;white-space:nowrap}
thead th{background:#e9eef1;font-size:13px;color:#365168;font-weight:600}.box td{font-family:Consolas,monospace}
td.input{width:28%;min-width:240px;white-space:normal}td.spoken{width:50%;min-width:240px;white-space:pre-line}
details{margin-top:13px;overflow:hidden}summary{padding:16px 18px;cursor:pointer;font-weight:600}summary:hover{background:#f0f6f5}footer{margin:36px 0 48px;padding:20px 0;border-top:1px solid #d5dfe4;font-size:14px;color:#516575}
[hidden]{display:none!important}:focus-visible{outline:3px solid #4096cc;outline-offset:4px}
@media(max-width:1070px){.duo{grid-template-columns:1fr 1fr}.engine{display:block;padding:15px}.poster{max-width:260px;margin:auto}.measure{padding:18px 4px 4px}.gallery,.answers{grid-template-columns:1fr 1fr}.speed{font-size:36px}.film{grid-template-columns:1.5fr 1fr}}
@media(max-width:720px){.film{grid-template-columns:1fr;gap:14px}.film p{max-width:100%}.duo{grid-template-columns:1fr}.engine{display:grid;gap:4%}.poster{margin:0;width:100%}.headline{padding-top:25px}.measure{padding:4px}.brand{font-size:22px}.tabs button{font-size:14px;padding:8px}h3{font-size:21px}.answers{grid-template-columns:1fr}.answers article{padding:15px}.gallery span{font-size:13px}.links{gap:8px}header{padding-top:16px;padding-bottom:17px}section{margin-top:30px}}
@media(max-width:510px){.engine{display:block}.poster{margin:auto;max-width:100%;aspect-ratio:auto}.poster video{height:300px}.measure{padding:17px 5px 4px}.speed{margin-top:12px}.gallery{gap:7px}nav{gap:12px}.brand b{font-size:12px}.gallery img{aspect-ratio:4/3}.cta{padding:9px 13px}.film{padding:12px}h2{font-size:22px}}
</style>
</head>

<body>
<header><div class="brand">LiveX <b>T2 &nbsp;/&nbsp; M2 + M3</b></div>
<nav><a href="#samples">逐轮测量</a>${categories.length?'<a href="#gallery">体验截图</a>':''}<a class="cta" target="_blank" rel="noopener" href="http://127.0.0.1:3111/?kiosk">打开试用大屏 ↗</a></nav></header>
<main>
<div class="headline">
 <div class="eyebrow">LOCAL TEST &nbsp; / &nbsp; ${esc(stamp)} &nbsp; / &nbsp; WebRTC</div>
 <h1>旅客问答与数字人实测</h1>
 <p class="deck">${count} 次合成语音提问，分别统计从说完到听见回答、看到表情变化和打断播报的时间。${hasVideo?'视频来自浏览器接收的音视频轨，可打开声音核对。':'本轮没有录制视频。'}</p>
</div>
<div class="duo">${list.map(engine).join('')}</div>
<p class="note">本机单路、模型已预热。画面变化与插话按最大值判断。PRD 目标为首音 P95 ≤ 1200 ms，表情首帧 ≤ 2000 ms，插话至静音 ≤ 300 ms，音画偏差 ≤ 40 ms，视频 ≥ 25 FPS。橙色星号表示此轮超出范围，未测值不参与判断。音画偏差为传输与播放的相对估计。</p>
${has('guide-webrtc.mp4')?`<section id="guide"><h2>语音查手册 · 全程回放</h2>
<div class="film">${video('guide-webrtc.mp4','数字人回答手册问题和问路')}
<div><div class="eyebrow">T2 &nbsp; / &nbsp; 有声录制</div><h3 style="margin-top:10px">借伞、托运和问路</h3>
<p>合成麦克风先问借伞口令。第二次点选宠物托运，核对第 4 页扫描图。第三次用语音问咖啡店，转回路线导航。录制保留了识别结果和浏览器收到的回答。</p>
<div class="links">${link('guide-webrtc.mp4','单独播放')} ${link('guide-webrtc.json','录制明细')}</div></div></div></section>`:''}
${pilotAnswers}
${categories.length||has('m3-t2.webm')?`<section id="gallery">
 <h2>体验回放</h2>
 ${has('m3-t2.webm')?`<div class="film">${video('m3-t2.webm','M3 测试操作录像',true)}
 <div><div class="eyebrow">T2 &nbsp; / &nbsp; 无声录屏</div><h3 style="margin-top:10px">试戴、空间、留影与互译</h3>
 <p>观察换款和试戴、移动家具与切换灯光、合影倒计时与撤销，以及中英文字幕。相机输入使用样例素材。截图中的二维码仅属于已结束的测试。</p>
 ${link('m3-t2.webm','单独播放录屏')}</div></div>`:''}
 ${categories.length?`<div class="tabs" role="group" aria-label="截图类别">${categories.map(([title],i)=>`<button type="button" aria-controls="set${i}" aria-pressed="${!i}">${title}</button>`).join('')}</div>`:''}
 ${panels}</section>`:''}
<section id="samples"><h2>逐轮测量</h2>
 <div class="scroll box"><table>
 <thead><tr><th>引擎</th><th>连接首帧</th><th>首音 P50 / P95 / 最大</th><th>画面 P50 / P95 / 最大</th><th>插话 P50 / P95 / 最大</th><th>手动停播</th><th>VAD 回执</th><th>录像偏差</th></tr></thead>
 <tbody>${stats}</tbody></table></div>
 <p class="note">单位为毫秒。连接首帧、手动停播、VAD 回执与录像音画偏差来自独立收流检查。插话从合成语音起点算到播放元素静音，没有正在播报的轮次记为“—”。展开可核对逐条转写、回答和耗时。双语样本会标出偏离预期表达的轮次供复核，不把人工修正计入自动结果。${hasAudio?'音频控件播放的是合成的提问。':''}</p>
 ${trials}
${has('english-review.json') ? `<p class="note">英语方向词另做了两组离线对照，使用经浏览器与 WebRTC 传输后的合成语音。同一句的重复录制分别计数。${link('english-review.json','原始对照')}</p>` : ''}
${renderOnly.length?`<h2 style="margin-top:28px">单独渲染测试</h2>
<div class="scroll box"><table><thead><tr><th>引擎</th><th>后端</th><th>有效帧</th><th>总用时</th><th>渲染 FPS</th><th>单帧 P50 / P95</th></tr></thead>
<tbody>${renderOnly.map(r=>`<tr><th>${esc(list.find(e=>e.name===r.engine)?.title||r.engine)}</th><td>${esc(r.backend)}</td><td>${Number(r.frames)}</td><td>${Number(r.seconds)} s</td><td>${Number(r.renderFps)}</td><td>${Number(r.renderP50Ms)} / ${Number(r.renderP95Ms)} ms</td></tr>`).join('')}</tbody></table></div>
<p class="note">使用实际音频生成的表情序列，预热后逐帧绘制并读回像素。这里不计合成、推理、编码和网络，不能视作接收帧率。${link('render-only.json','渲染数据')}</p>`:''}
</section>
<footer>${pilot?'Chrome '+esc(pilot.browser)+' · ':''}本地回环测试使用独立数据目录。合成麦克风、样例相机和浏览器视口无法替代实体设备、现场网络和真实顾客测试。目录、会员和收款均在测试环境，未连接外部支付。数字人素材和模型分发须按授权清单独立核对。</footer>
</main>
<script>
const tabs = document.querySelectorAll('.tabs button');
for(const tab of tabs) tab.addEventListener('click',()=>{
 for(const b of tabs){
    b.setAttribute('aria-pressed', String(b===tab));
    document.getElementById(b.getAttribute('aria-controls')).hidden = b!==tab;
 }
});
const media=document.querySelectorAll('audio,video');
media.forEach(m=>m.addEventListener('play',()=>media.forEach(x=>{if(m!==x && !x.paused)x.pause()})));
</script></body></html>`;
await writeFile(path(target), page, { flag: has(target) ? 'w' : 'wx' });
console.log(path(target), count, 'turns,', list.length, 'engines,', categories.flatMap(([,rows])=>rows).length, 'screenshots');
