import { useEffect, useRef, useState } from 'react';
import { ArrowUp, ArrowUpRight, Box, BookOpen, ChevronRight, CircleHelp, FileText, MapPinned, RotateCcw, ShoppingBag, Umbrella, Waypoints } from 'lucide-react';
import portrait from '../public/lx-guide-lan.webp';
import venue from 'virtual:venue';
import { interpret } from './engine.mjs';
import { arrival, isShoe, itemName, useWords, walk, type Choice, type Question, type Trip, type Store, type T } from './ui';
import { Guide } from './Guide';
import { Modal } from './Modal';

const prompts = (t:T) => [
  { icon:ShoppingBag, label:t('去 B12，顺便查 PUMA 42 码','Gate B12 and PUMA size 42 stock') },
  { icon:Umbrella, label:t('借伞柜的解锁口令是什么？','What is the umbrella code?') },
  { icon:Waypoints, label:t('不走楼梯，怎么去贵宾休息室？','Step-free route to the VIP lounge') },
  { icon:CircleHelp, label:t('带我去 B12 还是 B13？','Gate B12 or B13?') },
];
const summaries = [
  'Baggage storage',
  'Umbrella lockers',
  'Lost and found',
];
function Manual({current,close}:{current:number;close:()=>void}) {
  const t=useWords();
  const [page,select]=useState(current);
  const chunk=venue.manual.chunks.find(c=>c.page===page);
  return <Modal title={t(venue.manual.title,'T2 passenger handbook')} close={close}>
    <div className="manual-pages" role="group" aria-label={t('页码','Pages')}>
      {[1,2,3,4].map(n=><button key={n} aria-pressed={n===page} onClick={()=>select(n)}>
        {t('第 '+n+' 页','Page '+n)}
      </button>)}
    </div>
    <div className="paper">
      <span>PDF / T2-guide.pdf</span>
      <h3>{chunk ? t('第 '+page+' 页原文',summaries[page-1]+' · Chinese source') : t('扫描页','Scanned page')}</h3>
      <p lang="zh-CN">{chunk?.text}</p>
      {!chunk&&<p>{t('这一页只有图片，未提取到文字。请在完整版启用本地 OCR 后核对，或咨询服务台。','This page contains only an image. Check it with local OCR in the full app or ask the service desk.')}</p>}
    </div>
    <p className="hint">{t('此处展示构建时从示例 PDF 提取的文字。在线检索只使用前 3 页。','Text extracted from the sample PDF at build time. Only the first three pages are searchable here.')}</p>
  </Modal>;
}

type Turn = { id:number; text:string; answer:Question; stock:Store['catalog'] };
function reply(t:T,q:Question) {
  if(q.kind==='route')return arrival(t,walk(q.trip));
  if(q.kind==='stock')return (q.routeRequested?arrival(t,walk(q.trip))+' ':'')+
    (q.size ? t('找到以下款式，已按 '+q.size+' 码查库存。','Here’s the stock for size '+q.size+'.') :
      t('点开款式，选择尺码可查余量。','Pick a product and size to see the stock.'));
  const lines:Record<string,string>={
    manual:t('手册里有这条记录。','I found this in the handbook.'),
    privacy:t('请勿输入个人信息或密钥。这条输入已隐藏。','Please avoid private data or credentials. Your input is hidden.'),
    payment:t('这里不会收款、退款或改价。门店里可以手动确认一次模拟订单。','I can’t take payments, refund or change prices. You can confirm a demo order in the store.'),
    scan:t('手册第 4 页是扫描件，演示版无法核实其中的条款，请向服务台确认。','Page 4 is a scan. I can’t verify its contents here. Please ask the service desk.'),
    flight:t('我没有接入实时航班数据。请以机场显示屏为准，确认登机口后再告诉我。','I don’t have live flight data. Please check the airport board and tell me the gate.'),
    unknown:t('这座示例航站楼只收录了 B12 登机口。我会保留当前路线。','Only gate B12 is in this sample. Your route stays unchanged.'),
    conflict:t('听起来有多个可能的地点。请只告诉我一个目的地，确认前我会保留原路线。','That could mean several places. Pick one destination. I’ll leave the route as it is.'),
    missing:t('请确认登机口的字母和数字，例如 B12。当前路线未变。','Please confirm the gate letter and number, for example B12. Your route is unchanged.'),
    refused:t('好的，保留当前路线和库存。','OK. I’ll leave the route and stock unchanged.'),
    manySizes:t('请指定一个尺码，例如“PUMA 42 码”。','Please choose one size, e.g. PUMA size 42.'),
    help:t('我可以查示例路线、旅客手册和门店库存。试试“咖啡店怎么走”或“行李寄存几点关门”。','Try asking for directions, the handbook or stock. For example, “Where is the coffee shop?” or “Baggage storage hours?”.'),
  };
  return lines[q.kind]||lines.help;
}

type Props={trip:Trip;setTrip:(v:Trip)=>void;store:Store;shop:(c:Choice)=>void};
export function Assistant({trip,setTrip,store,shop}:Props){
  const t=useWords();
  const [turns,update]=useState<Turn[]>([]);
  const [draft,type]=useState('');
  const [page,showPage]=useState(0);
  const [guide,withGuide]=useState(false);
  const thread=useRef<HTMLDivElement>(null);
  const sequence=useRef(0);
  const composer=useRef<HTMLInputElement>(null);
  const [showMore,more]=useState(false);
  const suggestions=prompts(t);
  function ask(question:string) {
    if(!question.trim())return;
    const answer=interpret(question,trip,{...venue,catalog:store.catalog}) as Question;
    const next:Turn={id:++sequence.current,answer,text:answer.kind==='privacy'?'':question.trim(),
      stock:store.catalog.filter(i=>answer.products?.includes(i.sku))};
    update(old=>[...old.slice(-11),next]);
    if(answer.routeRequested)setTrip(answer.trip);
    more(false);
    type('');
  }
  useEffect(()=>{
    const el=thread.current;
    if(el)el.scrollTop=turns.length?el.scrollHeight:0;
  },[turns,showMore]);
  function reset() { update([]);type('');more(false);composer.current?.focus(); }
  const shortcuts=<div className="questions">
    {suggestions.map(({icon:Icon,label})=><button key={label} onClick={()=>ask(label)}>
      <Icon size={17}/><span>{label}</span><ArrowUpRight size={15}/>
    </button>)}
  </div>;
  return <section className="assistant-card" aria-label={t('与小岚对话','Chat with Lan')}>
    <div className="assistant-top">
      <button className="open-guide" onClick={()=>withGuide(true)} aria-label={t('打开小岚三维导览','Open 3D guide')}>
      <span className="portrait"><img src={portrait} alt=""/></span>
      <span className="assistant-name"><strong>{t('小岚','Lan')}<span><Box size={13}/>3D</span></strong>
        <span>{t('智能航站助手','Terminal assistant')}</span></span></button>
      <button className="square" aria-label={t('打开旅客手册','Open handbook')} title={t('旅客手册','Handbook')} onClick={()=>showPage(1)}><BookOpen size={19}/></button>
      {turns.length>0&&<button className="square" title={t('清空对话','Clear chat')} aria-label={t('清空对话','Clear chat')} onClick={reset}><RotateCcw size={17}/></button>}
    </div>
    <div className="thread" role="log" tabIndex={0} ref={thread} aria-label={t('对话记录','Messages')} aria-relevant="additions">
      {!turns.length&&<div className="welcome">
        <h3>{t('你好，想去哪儿？','Where are you headed?')}</h3>
        <p>{t('我可以帮你找路、查旅客手册，也能帮你看看门店里有没有合适的尺码。','I can plan a walk, look up airport services or check a size in the store.')}</p>
      </div>}
      {!turns.length&&<div className="try"><span>{t('试着问我','Try asking')}</span>{shortcuts}</div>}
      {turns.map(({id,text,answer:q,stock})=><div key={id} className="exchange">
        <div className="sent">{text||t('输入已隐藏','Input hidden')}</div>
        <div className="received">
          <p>{reply(t,q)}</p>
          {q.routeRequested&&<button className="result-link" onClick={()=>{
            setTrip(q.trip);
            document.querySelector('.map-card')?.scrollIntoView({block:'nearest'});
          }}><MapPinned size={16}/>{t('在地图上查看','Show on map')}<ChevronRight size={15}/></button>}
          {q.citation&&<blockquote>
            <p lang="zh-CN">{q.citation.quote}</p>
            <button onClick={()=>showPage(q.citation!.page)} className="result-link"><FileText size={16}/>
              {t('旅客手册 · 第 '+q.citation.page+' 页','Handbook · Page '+q.citation.page)}<ChevronRight size={15}/></button>
          </blockquote>}
          {q.kind==='scan'&&<button className="result-link" onClick={()=>showPage(4)}><FileText size={16}/>{t('查看来源','View source')}</button>}
          {stock.slice(0,3).map(item=>{
            const known=q.size&&Object.hasOwn(item.stockBySize,q.size);
            const present=store.catalog.find(r=>r.sku===item.sku)!;
            const count=known?present.stockBySize[q.size!]:undefined;
            const changed=known&&count!==item.stockBySize[q.size!];
            const label=!q.size?t('选择尺码','Choose size'):count===undefined?t('无此码','No such size'):count?t('余 '+count+' 件',count+' left'):t('售罄','Sold out');
            return <button className="stock-result" key={item.sku} onClick={()=>shop({sku:item.sku,size:known?q.size:undefined})}>
              <span>{itemName(t,item)}
                <small>{changed?t('已更新 · ','Updated · '):''}{isShoe(item)&&known?'EU ':''}{known?q.size+' · ':''}{label} · ¥{item.price}</small>
              </span><ChevronRight size={16}/></button>;
          })}
          {stock.length>3&&<button className="result-link" onClick={()=>shop({sku:stock[0].sku})}>{t('浏览全部款式','Browse all models')}<ArrowUpRight size={15}/></button>}
        </div>
      </div>)}
      {showMore&&!!turns.length&&shortcuts}
    </div>
    <div className="compose">
      {turns.length>0&&<div className="more">
        <button aria-expanded={showMore} onClick={()=>more(!showMore)}>{showMore?t('收起示例','Hide examples'):t('示例问题','Examples')}</button>
        <span>{t('库存与本页门店同步','Stock synced with this store')}</span>
      </div>}
      <form onSubmit={e=>{e.preventDefault();ask(draft);}} autoComplete="off">
        <input value={draft} autoComplete="off" maxLength={240} ref={composer} onChange={e=>type(e.target.value)}
          aria-label={t('向小岚提问','Ask Lan')} placeholder={t('输入地点、服务或商品…','Place, service or product…')}/>
        <button type="submit" disabled={!draft.trim()} aria-label={t('发送','Send')}><ArrowUp size={21} strokeWidth={2.5}/></button>
      </form>
      <small>{t('本页处理 · 请勿输入个人信息','Runs on this page · Avoid personal data')}</small>
    </div>
    {guide&&<Guide trip={trip} close={()=>withGuide(false)}/>}
    {!!page&&<Manual current={page} close={()=>showPage(0)}/>}
  </section>;
}
