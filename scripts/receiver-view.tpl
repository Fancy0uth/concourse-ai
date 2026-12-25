<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'unsafe-inline';style-src 'unsafe-inline';media-src 'self' file:">
<title>浏览器收到的数字人口型 · LiveX 本机验收</title>
<style>
:root{color-scheme:dark;--bg:#0a1b25;--card:#102934;--line:#29505b;--light:#e8f6f8;--secondary:#b0cad2;--aqua:#7be4d0;--yellow:#ffbd76}
*{box-sizing:border-box}
body{margin:0;font:15px/1.6 system-ui,"Microsoft YaHei",sans-serif;color:var(--light);background:var(--bg);font-variant-numeric:tabular-nums}
header{border-bottom:1px solid var(--line)}
main,nav{max-width:1170px;margin:auto;padding:0 22px}
nav,.bar,.controls,.legend,.buttons,.metrics{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
nav{min-height:58px;padding-block:9px;justify-content:space-between}
nav b{font-size:22px;letter-spacing:-.4px}nav b span{color:var(--aqua);font:500 13px system-ui;letter-spacing:1px}
a{color:#b2ebe1;text-decoration-thickness:1px;text-underline-offset:3px}
h1{font-size:clamp(25px,3vw,35px);letter-spacing:-1px;margin:24px 0 4px;line-height:1.3}p{margin:6px 0 14px;color:var(--secondary)}
h2{font-size:19px;margin:0}h3{font-size:15px;margin:15px 0 2px}
.bar{justify-content:space-between;align-items:flex-end;margin-bottom:19px}
.bar p{margin-bottom:0}.controls{gap:9px}
.buttons{gap:0;flex-wrap:nowrap;padding:3px;border:1px solid var(--line);border-radius:10px;background:var(--card)}
button{font:inherit;font-size:14px;font-weight:650;background:transparent;color:var(--light);border:0;padding:6px 12px;cursor:pointer;border-radius:7px}
button[aria-pressed=true]{background:var(--aqua);color:#002628}
button:hover:not([aria-pressed=true]){background:#244553}
button:focus-visible,a:focus-visible,video:focus-visible{outline:3px solid var(--yellow);outline-offset:3px}
.grid{display:grid;grid-template-columns:minmax(265px,.55fr) minmax(0,1fr);gap:22px}
.movie,article{border:1px solid var(--line);border-radius:15px;overflow:hidden;background:var(--card)}
.movie{display:flex;flex-direction:column}
video{width:100%;min-height:0;aspect-ratio:480/620;display:block;background:#06131a;flex:1;max-height:496px;object-fit:contain}
figcaption{color:var(--secondary);padding:12px 15px;margin:0;font-size:13px}
figure{margin:0;min-width:0}
article{padding:20px 22px}.caption{display:flex;justify-content:space-between;align-items:baseline;gap:9px;flex-wrap:wrap}
.caption span{color:var(--secondary);font-size:13px}
#warning{color:var(--yellow);margin:0 0 10px}
#status{color:var(--aqua)}
.metrics{display:grid;grid-template-columns:repeat(3,1fr);margin:17px 0 20px;border-block:1px solid var(--line);padding:14px 0;gap:6px}
.metrics small{color:var(--secondary);font-size:13px}
.metrics b{display:block;font-size:clamp(18px,2.3vw,27px);font-weight:620;line-height:1.3}
.legend{font-size:13px}.legend span{white-space:nowrap}
.legend span:before{content:'';display:inline-block;width:15px;height:3px;vertical-align:middle;margin-right:5px;background:var(--aqua)}
.legend span+span:before{background:var(--yellow)}
#clock{margin-left:auto;color:var(--secondary)}
svg{width:100%;height:173px;display:block;margin-top:5px;overflow:visible}
.ticks{display:flex;justify-content:space-between;color:var(--secondary);font-size:12px}
#dist{color:var(--light);font-size:14px;line-height:1.8;margin-top:14px}
.desc{font-size:13px;color:var(--secondary);margin:8px 0 0}
section{margin:24px 0 0;padding:20px 0 12px;border-top:1px solid var(--line)}
table{width:100%;font-size:14px;text-align:right;border-collapse:collapse;margin-top:12px}
th,td{padding:10px 9px;border-block:1px solid var(--line)}
th{color:var(--secondary);font-weight:500}td:first-child,th:first-child{text-align:left}
tr.selected{background:#133b44;color:var(--aqua)}
footer{padding:15px 0 32px;color:var(--secondary);font-size:13px;line-height:1.9}
footer p{margin:4px 0}
@media(max-width:850px){.grid{gap:12px;grid-template-columns:minmax(222px,.65fr) minmax(0,1fr)}article{padding:15px}.bar{gap:14px}th,td{padding:10px 4px}svg{height:145px}}
@media(max-width:710px){main,nav{padding-inline:13px}nav{font-size:13px;gap:5px}h1{margin:14px 0 5px}body{font-size:14px}.grid{grid-template-columns:1fr}video{max-height:310px;width:100%;flex:none}.controls{width:100%;justify-content:space-between;gap:5px}button{font-size:13px;padding:7px 10px}.bar{margin-bottom:12px}figure figcaption{font-size:12px;padding:9px 10px}.metrics{margin:10px 0 13px}.metrics small{font-size:12px}#clock{margin-left:0}table,tbody{display:block}thead{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}tr{display:grid;grid-template-columns:repeat(3,1fr);border-radius:10px;border:1px solid var(--line);padding:12px;margin-bottom:9px;text-align:left}td{display:block;border:0;padding:4px 0}td:first-child{grid-column:1/-1;font-weight:650}td:not(:first-child)::before{content:attr(data-label);display:block;color:var(--secondary);font-size:12px}h2{font-size:17px}}
@media(max-width:370px){button{padding:6px}.caption{gap:3px}article{padding:12px}.metrics small{font-size:11px}.metrics{gap:3px}td:not(:first-child)::before{font-size:11px}.legend{font-size:12px;gap:7px}.buttons{padding:2px}.controls{gap:3px}}
</style></head><body><header><nav><b>LiveX <span> / 本机验收</span></b><a href="quality.html">质量对照</a></nav></header>
<main>
<div class="bar"><div><h1>浏览器收到的声音与口型</h1><p>同一句问候，经 WebRTC 传输。播放录像，查看接收端的变化。</p></div>
<div class="controls">
<div class="buttons" role="group" aria-label="引擎"><button data-model="lam_audio">LAM</button><button data-model="lite_avatar">LiteAvatar</button></div>
<div class="buttons" role="group" aria-label="版本"><button data-version="2.4">2.4 版</button><button data-version="2.6">2.6 版</button></div>
</div></div>
<div class="grid"><figure class="movie"><video aria-label="接收端录像" controls playsinline preload="metadata"></video><figcaption>播报原文　__DEMO_LINE__</figcaption></figure>
<article><div class="caption"><h2 id="choice" aria-live="polite"></h2><span id="status"></span></div>
<div class="metrics"><div><small>配对帧 / 解码帧</small><b id="valid"></b></div><div><small>全段相关系数</small><b id="r"></b></div><div><small>句内相关系数</small><b id="inside"></b></div></div>
<p id="warning" role="status"></p><div class="legend"><span>声音强度</span><span>唇间距</span><output id="clock"></output></div>
<svg viewBox="0 0 600 180" preserveAspectRatio="none" role="img" aria-label="按接收时间绘制的声音与唇间距。两条曲线各自以峰值为一。">
<path d="M0 5H600M0 47.5H600M0 90H600M0 132.5H600M0 175H600" stroke="#234752" stroke-width="1"/>
<path id="audio" fill="none" stroke="#7be4d0" stroke-width="2.2" vector-effect="non-scaling-stroke"/>
<path id="mouth" fill="none" stroke="#ffbd76" stroke-width="2" vector-effect="non-scaling-stroke"/>
<path id="cursor" d="M0 0V180" stroke="#fff" stroke-opacity=".9" stroke-width="1.4" vector-effect="non-scaling-stroke"/>
</svg>
<div class="ticks" id="ticks"></div>
<p class="desc">横轴为录像时间。每条曲线按各自峰值缩放，缺测或相隔达到 0.1 秒时断开。播放指针只用于定位。</p>
<p id="dist"></p>
<p class="desc">口部开合取两唇间距除以眼距。相关系数衡量它与声音强弱同向起伏的程度。句内仅取首个至最后一个较响的采样点，减少片头片尾安静时段的影响。</p>
</article></div>
<section><h2>四段接收实录</h2>
<table><thead><tr><th>引擎和版本</th><th>配对帧</th><th>全段相关</th><th>句内相关</th><th>响段开合</th><th>静段开合</th><th>响 / 静帧数</th></tr></thead><tbody></tbody></table>
<p class="desc">响段和静段分别取音频均方根高于本片峰值的 20% 和低于 1% 的帧。开合值为对应帧的平均相对唇间距。“—”表示没有足够数据。</p>
</section>
<footer><h2>如何理解结果</h2><p>四次运行使用同一段演示文案，收录时间和编解码情况不同。每段录像都独立测量。请在同一引擎内查看变化，不宜用这四段录像对两种引擎排名。</p>
<p>模型逐帧读取 WebM 解码后的嘴部关键点，声音取每帧时间戳前后各 1/60 秒的音频。同一时间戳有多帧时只用最后一帧计分。相关性用均方根的平方根计算。卡通脸和压缩会影响关键点估计。短句的相关性不能证明每个发音都正确、音画物理同步或达到真人观感。</p>
<p><a href="receiver.json">逐帧记录</a>　<a href="compat-media/lam_audio-rtc.sync.json">LAM 传输记录</a>　<a href="compat-media/lite_avatar-rtc.sync.json">LiteAvatar 传输记录</a>　旧版录像保留在本机 2.4 验收目录。仅限本机评估。</p></footer></main>
<script>
const data=__LIVE_RECEIVER__;
const get=id=>document.getElementById(id), video=document.querySelector('video');
const label=t=>(t.engine==='lam_audio'?'LAM':'LiteAvatar')+'　'+t.edition+' 版';
const fmt=(v,n=4)=>Number.isFinite(v)?v.toFixed(n):'—';
let engine='lite_avatar',edition='2.6',end=0,token=0;
function clock(){
 const t=Math.max(0,Math.min(end,video.currentTime*1000));
 get('clock').textContent=(t/1000).toFixed(2)+' 秒';
 get('cursor').setAttribute('transform','translate('+(600*t/end)+',0)');
 cancelAnimationFrame(token);if(!video.paused&&!video.ended)token=requestAnimationFrame(clock);
}
for(const ev of ['play','pause','seeked','ended','timeupdate'])video.addEventListener(ev,clock);
function choose(){
 const t=data.find(x=>x.engine===engine&&x.edition===edition);
 const s=t.summary;
 document.querySelectorAll('[data-model]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.model===engine)));
 document.querySelectorAll('[data-version]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.version===edition)));
 video.pause();video.src=t.url;video.load();
 video.onerror=()=>get('warning').textContent='未找到本机录像或当前浏览器无法播放。仍可查看下方数据。';
 get('choice').textContent=label(t);get('status').textContent='接收端 · 480 × 620'+(s.duplicateTimestamps?' · 同时间戳多出 '+s.duplicateTimestamps+' 帧':'');
 get('warning').textContent=s.matched<s.frames*.9?'部分画面或音频未能配对，请结合原片查看。':'';
 get('valid').textContent=s.matched+' / '+s.frames;
 get('r').textContent=fmt(s.r);get('inside').textContent=fmt(s.innerR);
 get('dist').textContent='相对唇间距　响段 '+fmt(s.meanActive)+'（'+s.active+' 帧）　静段 '+fmt(s.meanSilent)+'（'+s.silent+' 帧）';
 end=t.pts.at(-1);
 end=Math.ceil(end/100)*100;clock();
 for(const key of ['sound','mouth']){
  const x=t[key],peak=Math.max(.0001,...x.filter(v=>v!==null));
  const path=x.map((v,i)=>v==null?'':((i&&x[i-1]!=null&&t.pts[i]-t.pts[i-1]<100)?'L':'M')+(t.pts[i]*600/end).toFixed(2)+' '+(175-170*v/peak).toFixed(2)).join(' ');
  get(key==='sound'?'audio':'mouth').setAttribute('d',path);
 }
 get('ticks').replaceChildren(...Array.from({length:5},(_,i)=>{const span=document.createElement('span');span.textContent=(i*end/4000).toFixed(1)+' s';return span}));
 document.querySelectorAll('tbody tr').forEach((r,i)=>r.classList.toggle('selected',data[i]===t));
}
for(const t of data){
 const s=t.summary,row=document.querySelector('tbody').insertRow();
 [label(t),s.matched+' / '+s.frames,fmt(s.r),fmt(s.innerR),fmt(s.meanActive),fmt(s.meanSilent),s.active+' / '+s.silent].forEach((value,i)=>{const cell=row.insertCell();cell.textContent=value;cell.dataset.label=document.querySelectorAll('th')[i].textContent});
}
document.querySelectorAll('[data-model]').forEach(b=>b.onclick=()=>{engine=b.dataset.model;choose()});
document.querySelectorAll('[data-version]').forEach(b=>b.onclick=()=>{edition=b.dataset.version;choose()});
choose();
</script></body></html>
