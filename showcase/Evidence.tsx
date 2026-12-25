import { useState } from 'react';
import { ArrowUpRight, ChevronRight, FileCode2, GitCompareArrows } from 'lucide-react';
import { metrics, groups } from './stats.mjs';
import { useWords, source, type T } from './ui';

function links(t:T){
  return [
    [t('图搜索与封路重算','Route planning'), 'src/lib/publicRoute.mjs'],
    [t('PDF 引用与检索','PDF passage ranking'), 'server/passage-search.mjs'],
    [t('提前识别与撤销','Speculative decoding'), 'media/early_decode.py'],
    [t('WebRTC 媒体调度','WebRTC media'), 'media/peer.py'],
    [t('多租户与权限','Multi-tenancy'), 'docs/WORKSPACE.md'],
    [t('交付版验收方法','Verification guide'), 'docs/VERIFICATION.md'],
  ];
}
export function Evidence(){
  const t=useWords();
  const [metric,measure]=useState('sound');
  const [quantile,percentile]=useState(.95);
  const [group,pick]=useState(groups[0]);
  const labels:Record<string,string>={lam:'LAM',liteAvatar:'LiteAvatar',workspace:t('工作台','Workspace')};
  const options=[
    ['sound',t('首音','First audio')],['video',t('画面变化','First motion')],
    ['stop',t('打断停播','Stop time')],['gap',t('音画起始差','A/V gap')],
  ];
  const data=groups.map(name=>({name,...metrics(name,metric,quantile)}));
  const max=Math.max(...data.flatMap(g=>[g.before,g.after]));
  const chosen=data.find(v=>v.name===group)!;
  const limit=Math.max(...chosen.pairs.flat());
  const label=options.find(v=>v[0]===metric)![1];
  const def:Record<string,string>={
    sound:t('从输入音频结束，到 Chrome 收到可听语音。包含澄清提示。','From end of input to audible playback in Chrome, including clarification prompts.'),
    video:t('从输入结束到接收端首次可见动作。','From end of input to the first visible movement at the receiver.'),
    stop:t('只计发生打断后测得停播用时的轮次。','Only turns with a measured interruption are included.'),
    gap:t('画面首次变化与首音的绝对时差。数值越小，起始时间越接近。','Absolute difference between first motion and first sound. Lower means closer.'),
  };
  return <section className="evidence">
    <div className="benchmark">
      <div className="tagline"><GitCompareArrows size={17}/> R12 → R13 / WebRTC</div>
      <h1>{t('74 轮对话，首音有 71 轮更快','First audio arrived sooner in 71 of 74 turns')}</h1>
      <p>{t('同机回放相同输入，分别记录三种入口。结果来自已连接的本机 WebRTC 会话，当前网页不运行数字人推理。','Historical playback on one machine, paired by input. These were connected local WebRTC sessions. This page does not run avatar inference.')}</p>
      <div className="chart-controls">
        <div className="chart-choices">{options.map(([key,title])=><button aria-pressed={key===metric} key={key} onClick={()=>measure(key)}>{title}</button>)}</div>
        <select value={quantile} onChange={e=>percentile(Number(e.target.value))} aria-label={t('统计方式','Statistic')}>
          <option value="0.5">P50</option><option value="0.95">P95</option><option value="1">{t('最大值','Max')}</option>
        </select>
      </div>
      <div className="chart-legend"><b>{label} · ms</b><span>R12</span><span>R13</span></div>
      <div className="bar-chart" aria-live="polite">{data.map(row=>
        <div className="chart-row" key={row.name}>
          <div><b>{labels[row.name]}</b><small>n = {row.count}</small></div>
          <div className="bar-pair">{[row.before,row.after].map((v,i)=>
            <div key={i} className="bar"><span style={{width:v/max*100+'%'}}/><b>{v}</b></div>)}</div>
        </div>)}</div>
      <p className="hint">{def[metric]} {t('每组单独排序，取向上取整的对应名次。','Nearest-rank percentile within each group.')}</p>
      <details className="raw">
        <summary>{t('查看逐轮数据','Inspect paired measurements')}<ChevronRight size={16}/></summary>
        <div className="manual-pages">{data.map(g=><button key={g.name} aria-pressed={group===g.name} onClick={()=>pick(g.name)}>{labels[g.name]}</button>)}</div>
        <div className="raw-list"><table>
          <caption>{labels[group]} · {label} (ms)</caption><thead><tr><th>#</th><th>R12</th><th>R13</th><th>Δ</th></tr></thead>
          <tbody>{chosen.pairs.map(([old,now],i)=><tr key={i}><td>{i+1}</td>
            <td><span style={{width:old/limit*85+'%'}}/>{old}</td><td><span style={{width:now/limit*85+'%'}}/>{now}</td><td>{now-old}</td></tr>)}</tbody>
        </table></div>
      </details>
      <div className="machine">Core i9-12950HX · 32 GB · RTX 3070 Ti Laptop 8 GB · {t('中文识别以 CPU 为主','ASR primarily on CPU')}</div>
    </div>
    <aside className="notes">
      <h2>{t('结果里的取舍','What changed')}</h2>
      <h3>{t('提前识别，断句后再确认','Decode early, verify after the pause')}</h3>
      <p>{t('短暂停顿时先计算，收音改变或撤销即丢弃。LAM 与 LiteAvatar 的首音更快，但音画起始差 P95 从 49 和 44 ms 增至 67 和 58 ms。','Work starts during a short pause and is discarded if input changes. Audio arrived sooner, but P95 A/V gaps rose from 49 and 44 ms to 67 and 58 ms.')}</p>
      <h3>{t('听不清时保留路线','Keep the last safe route')}</h3>
      <p>{t('八个易混门号的合成回放里，误导航从 192 次降到 0。684 条明确要求中，正确直达也从 282 次降到 249 次，旅客更常需要核对。','In a synthetic replay with eight similar gates, wrong routes fell from 192 to 0. Correct direct actions fell too, from 282 to 249 on 684 clear requests. More travelers need to confirm.')}</p>
      <div className="source-links">
        <h3><FileCode2 size={18}/>{t('沿着代码看','Explore the code')}</h3>
        {links(t).map(([title,path])=><a key={path} href={source+path} target="_blank" rel="noreferrer">{title}<ArrowUpRight size={16}/></a>)}
      </div>
    </aside>
  </section>;
}
