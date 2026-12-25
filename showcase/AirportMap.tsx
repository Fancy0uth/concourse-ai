import { useEffect, useRef, useState } from 'react';
import { ArrowUpDown, Armchair, Coffee, Cross, Maximize2, Minus, Plane, Plus, ShoppingBag, Waypoints } from 'lucide-react';
import venue from 'virtual:venue';
import { useWords, place, type Stop, type Trip, type Route } from './ui';

// A schematic display, deliberately independent of the edge lengths used by
// the shared route solver. Changing a shape here never changes travel times.
type Point = [number, number];
const xy: Record<string, Point> = {
  kiosk:[128,412], south:[280,412], atrium:[280,318], cross:[280,182],
  starbucks:[413,318], puma:[518,182], east:[697,182], north:[697,87], b12:[799,87],
  west:[128,101], medical:[198,101], bypass:[518,318], lift1:[697,273], lift2:[697,273],
  stairs1:[518,412], stairs2:[518,412], upper:[518,273], upperEast:[796,273], lounge:[796,372],
};
const centers:Record<string,Point[]> = {side:[[280,101]], liftPath:[[697,318]]};
const icons = {b12:Plane,starbucks:Coffee,medical:Cross,puma:ShoppingBag,lounge:Armchair};
const level = new Map(venue.network.nodes.map(n => [n.id, n.floor]));
function points(edge:typeof venue.network.edges[number], forward:boolean) {
  const list=[xy[edge.from],...(centers[edge.id]||[]),xy[edge.to]];
  return (forward?list:list.reverse()).map(p=>p.join(',')).join(' ');
}

function Aircraft({ x,y,angle,scale=1 }: { x:number; y:number; angle:number; scale?:number }) {
  return <g transform={'translate('+x+' '+y+') rotate('+angle+') scale('+scale+')'} className="airplane">
    <path d="M-11 -53Q-10 -84 0 -87Q10 -84 11 -53L11 41L5 76H-5L-11 41Z" fill="#fcfeff" stroke="#b8cbd9"/>
    <g fill="#a2b9c9">
      <rect x="-43" y="-17" width="12" height="27" rx="5"/><rect x="31" y="-17" width="12" height="27" rx="5"/>
    </g>
    <path d="M-8 -24L-83 17L-84 29L-9 8M8 -24L83 17L84 29L9 8M-5 46L-32 62V68L-3 64M5 46L32 62V68L3 64" fill="#f8fcff" stroke="#b9cedc" strokeLinejoin="round" />
    <path d="M0 37V78M-83 17V26M83 17V26" stroke="#4889c6" strokeWidth="4" strokeLinecap="round" />
    <path d="M-7 -68L0 -73L7 -68M-9 -54V-28M9 -54V-28" fill="none" stroke="#9bb9cc" strokeWidth="2.5"/>
  </g>;
}
function Seats({x,y,n=4,vertical=false}:{x:number;y:number;n?:number;vertical?:boolean}){
  return <g transform={'translate('+x+' '+y+') rotate('+(vertical?90:0)+')'}>
    {Array.from({length:n},(_,i)=><g key={i} transform={'translate('+i*12+' 0)'}>
      <rect x="0" y="0" width="10" height="8" rx="2" fill="#c8d9e6"/>
      <rect x="0" y="11" width="10" height="8" rx="2" fill="#c8d9e6"/>
    </g>)}
    <path d={'M-2 9.5h'+(12*n+1)} stroke="#a8c0d0" strokeWidth="2"/>
  </g>;
}
function Planters({x,y,n=3}:{x:number;y:number;n?:number}){
  return <g transform={'translate('+x+' '+y+')'}>
    <rect x="-10" y="-7" width={20*n} height="18" rx="7" fill="#d2e5e1"/>
    {Array.from({length:n},(_,i)=><g key={i} transform={'translate('+i*20+' 0)'}>
      <circle cx="1" cy="2" r="9" fill="#8cc8b2"/><circle cx="-2" cy="-1" r="7" fill="#a5d7ba"/>
      <path d="M0 2l-3 -6m3 6l4 -5" stroke="#f3fff7" strokeWidth="1.2" fill="none"/>
    </g>)}
  </g>;
}
const building = 'M80 470L80 72L106 44L292 44L327 80L327 126L638 126L638 39L663 15L832 15L865 46L865 108L830 144L762 144L762 344L636 344L636 379L604 410L604 468Z';
const gallery = 'M126 436V205H316V142H603V190H830L858 217V439H607L579 467H436V421H360V436Z';

function Building({upper}:{upper:boolean}){
  return <>
    <defs>
      <pattern id="pave" x="0" y="0" width="57" height="57" patternUnits="userSpaceOnUse">
        <path d="M0 57V0H57" fill="none" stroke="#d2e0e9" strokeWidth="1.4"/>
      </pattern>
      <pattern id="glass" x="0" y="0" width="12" height="9" patternUnits="userSpaceOnUse">
        <rect width="11" height="8" fill="#c3d7e3"/>
      </pattern>
      <pattern id="tiles" x="0" y="0" width="18" height="18" patternUnits="userSpaceOnUse">
        <rect width="18" height="18" fill="#fafcfe"/>
        <path d="M0 18V0H18" fill="none" stroke="#f0f4f7"/>
      </pattern>
      <pattern id="zebra" width="9" height="5" patternUnits="userSpaceOnUse"><rect width="6" height="5" fill="#f6fafc"/></pattern>
      <filter id="shadow" x="-12%" y="-20%" width="130%" height="148%">
        <feDropShadow dx="0" dy="7" stdDeviation="6" floodColor="#63869e" floodOpacity=".24"/>
      </filter>
    </defs>
    <rect width="900" height="500" fill="#e4edf3"/><rect width="900" height="500" fill="url(#pave)"/>
    <g fill="none" strokeLinecap="round">
      <path d="M20 495H662L843 317V136M-28 170L74 9H272" stroke="#cbdbe6" strokeWidth="40"/>
      <path d="M20 493H662L845 316V136M-28 170L74 9H272" stroke="#fff" strokeDasharray="15 14" strokeWidth="3"/>
      <path d="M370 0V81Q370 94 383 94H589Q606 94 606 78V-9M492 89V-5M864 370V499" stroke="#e2c27e" strokeWidth="2"/>
      <path d="M414 -5V98M562 0V98" stroke="#fff" strokeDasharray="6 8" strokeWidth="2"/>
    </g>
    <rect x="152" y="472" width="56" height="28" fill="url(#zebra)"/>
    <path d="M436 127V98L470 80M570 127V92L515 74M761 87H900M78 286H34" fill="none" stroke="#b4c9d7" strokeWidth="15"/>
    <path d="M436 127V98L470 80M570 127V92L515 74M761 87H900M78 286H34" fill="none" stroke="#f6fbff" strokeWidth="10"/>
    <Aircraft x={492} y={27} angle={180} scale={0.91}/>
    <Aircraft x={-8} y={278} angle={90} scale={0.81}/>
    <Aircraft x={849} y={461} angle={-43} scale={0.86}/>
    <g transform="translate(0 8)">
      <path d={upper?gallery:building} fill="url(#glass)" stroke="#bbcddc" strokeWidth="5" strokeLinejoin="round"/>
    </g>
    <path d={upper?gallery:building} fill="url(#tiles)" stroke="#fff" strokeWidth="6" strokeLinejoin="round" filter="url(#shadow)"/>
    {upper?<Upper/>:<Concourse/>}
  </>;
}
function Concourse(){
  return <>
    <g stroke="#c3d5e2" strokeWidth="1.8" strokeLinejoin="round" fill="#dde7f0">
      <path d="M151 141H244V209H151Z"/><path d="M151 220H244V283H151Z" fill="#fae7d0"/>
      <path d="M156 302H244V371H156Z"/><rect x="87" y="159" width="16" height="89" rx="5"/>
      <path d="M340 213H456V267H340Z" fill="#f8e6d1"/>
      <path d="M565 214H638V270H565Z"/>
      <path d="M317 353H471V382H317Z"/><path d="M344 444H448V465H344Z"/>
      <path d="M100 52H174V67H100Z M202 52H286V67H202Z M702 22H816V43H702Z"/>
      <path d="M165 145V206 M225 222V281 M210 301V371M404 217V264M594 217V269M382 356V381 M428 357V381" fill="none"/>
      <rect x="555" y="353" width="40" height="48" rx="6" fill="#c9e4dd"/>
    </g>
    <g stroke="#bad4e1" strokeWidth="5.5" fill="none" strokeLinecap="round">
      <path d="M85 81V168M85 265V349M111 465H174M214 465H302M461 465H577M342 133H462M565 133H632M757 152V239M645 42V124"/>
    </g>
    <g fill="#eff3f9"><rect x="348" y="142" width="59" height="21" rx="5"/><rect x="467" y="207" width="81" height="66" rx="5"/><rect x="175" y="390" width="70" height="52" rx="9"/></g>
    <path d="M173 375H241M346 273H449M568 275H633" stroke="#f2c181" strokeWidth="4"/>
    <Seats x={605} y={153} n={5}/><Seats x={359} y={145} n={6}/>
    <Seats x={769} y={114} n={5}/><Seats x={723} y={52} n={6}/>
    <Seats x={742} y={177} vertical n={5}/><Seats x={317} y={220} vertical/>
    <Seats x={190} y={439} n={5}/><Seats x={124} y={304} vertical n={5}/>
    <Seats x={478} y={220} vertical n={4}/><Seats x={630} y={297} n={4}/>
    <Planters x={320} y={290}/><Planters x={318} y={446} n={2}/>
    <Planters x={585} y={233} n={2}/><Planters x={192} y={172} n={2}/>
    <Planters x={472} y={154} n={2}/><Planters x={194} y={399} n={2}/>
    <Planters x={665} y={70} n={1}/><Planters x={368} y={235} n={3}/>
  </>;
}
function Upper(){
  return <>
    <path d="M180 246H459V365H180Z M345 158H568V216H345Z M552 316H644V400H552Z" fill="#dce8f1" stroke="#c6d6e2" strokeWidth="2"/>
    <rect x="686" y="311" width="151" height="109" rx="17" fill="#faecd9"/>
    {[231,275,319,363].map(y=><Seats key={y} x={361} y={y} n={6}/>)}
    {[165,212,258,303,350].map(x=><Seats key={x} x={x} y={381} n={3}/>)}
    <Seats x={710} y={219} n={8}/><Planters x={595} y={230}/>
    <Planters x={210} y={293} n={5}/><Planters x={588} y={343} n={2}/>
    <Planters x={731} y={402} n={4}/>
  </>;
}
type MapProps = { trip: Trip; route: Route; onSelect: (id: Stop) => void; floor: number; onFloor: (n:number)=>void };
function RouteLines({ trip, route, floor }: Pick<MapProps,'trip'|'route'|'floor'>) {
  const edges = venue.network.edges.filter(e=>level.get(e.from)===floor && level.get(e.to)===floor);
  const lines = route.steps.flatMap(step=>{
    const edge=edges.find(e=>e.id===step.edge);
    return edge?[points(edge,edge.to===step.to)]:[];
  });
  const active = lines.join(' ');
  return <>
    {edges.map(e=><polyline key={e.id} points={points(e,true)} fill="none" stroke={trip.closed&&e.id==='main'?'#e79959':'#cfdae5'} strokeLinecap="round" strokeLinejoin="round" strokeWidth="5" strokeDasharray="2 10"/>)}
    {active && <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      <polyline points={active} stroke="#fff" strokeWidth="19"/>
      <polyline points={active} stroke="#1a56de" strokeWidth="11" pathLength="1" className="trace-line" key={active}/>
      <polyline points={active} stroke="#e6f2ff" strokeWidth="3" strokeDasharray="1 23"/>
    </g>}
    {floor===1&&trip.closed&&<g transform="translate(280 246)">
      <circle r="17" fill="#fff" stroke="#e2772a" strokeWidth="3"/>
      <path d="M-8 -8L8 8M-8 8L8 -8" stroke="#d76a1d" strokeWidth="5" strokeLinecap="round"/>
    </g>}
  </>;
}
function position(id:string) { return { left: (xy[id][0]/9)+'%',top: (xy[id][1]/5)+'%' }; }
export function AirportMap({trip,route,onSelect,floor,onFloor}:MapProps){
  const t=useWords();
  const [zoom,setZoom]=useState(1);
  const frame=useRef<HTMLDivElement>(null);
  const last=useRef(1);
  const upper=floor===2;
  const viaLift=route.steps.some(s=>s.kind==='lift');
  useEffect(()=>{
    const el=frame.current;
    if (!el) return;
    const ratio=zoom/last.current;
    el.scrollLeft=(el.scrollLeft+el.clientWidth/2)*ratio-el.clientWidth/2;
    el.scrollTop=(el.scrollTop+el.clientHeight/2)*ratio-el.clientHeight/2;
    last.current=zoom;
  },[zoom]);
  useEffect(()=>{ setZoom(1); },[floor,trip.target]);
  return <div className={upper?'atlas upper':'atlas'}>
    <div className="atlas-scroll" ref={frame} tabIndex={0} aria-label={t('航站示意图，可选择地点','Interactive terminal plan')}>
      <div className="blueprint" style={{width:zoom*100+'%'}}>
        <svg viewBox="0 0 900 500" aria-hidden="true" className="plan">
          <Building upper={upper}/>
          <RouteLines trip={trip} route={route} floor={floor}/>
        </svg>
        {(Object.keys(icons) as Stop[]).filter(k=>level.get(k)===floor).map(k=>{
          const Icon = icons[k], hot = trip.target===k;
          return <button key={k} data-stop={k} aria-pressed={hot}
            className={'poi poi-'+k+(hot?' hot':'')} style={position(k)}
            onClick={()=>onSelect(k)} aria-label={place(t,k)}>
            <span className="marker"><Icon size={19} strokeWidth={2.25}/></span>
            <span className="marker-title">{k==='b12'?t('B12 登机口','Gate B12'):place(t,k)}</span>
          </button>;
        })}
        {!upper&&<div className="you" style={position('kiosk')}><i/><b>{t('你在这里','You are here')}</b></div>}
        {['stairs','lift'].map(id=>{
          const isLift=id==='lift', used=trip.target==='lounge'&&isLift===viaLift;
          return <button key={id} className={'transfer '+(used?'used':'')} style={position(id+floor)}
            onClick={()=>onFloor(upper?1:2)} title={t('切换楼层','Switch floor')}
            aria-label={(isLift?t('电梯','Lift'):t('楼梯','Stairs'))+t('，查看',' to ')+(upper?'1F':'2F')}>
            {isLift?<ArrowUpDown size={17}/>:<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M0 14H5V10H9V6H13V2H16"/></svg>}
            {used&&<span>{upper?'1F':'2F'}</span>}
          </button>;
        })}
        {upper&&<span className="plan-caption">{t('二层休息区','Upper lounge')}</span>}
      </div>
    </div>
    <div className="zoom">
      <button onClick={()=>setZoom(Math.min(2,zoom+.5))} disabled={zoom===2} aria-label={t('放大地图','Zoom map in')}><Plus/></button>
      <button onClick={()=>setZoom(Math.max(1,zoom-.5))} disabled={zoom===1} aria-label={t('缩小地图','Zoom map out')}><Minus/></button>
      {zoom!==1&&<button onClick={()=>setZoom(1)} aria-label={t('适合窗口','Fit map')}><Maximize2/></button>}
    </div>
    {upper&&trip.target!=='lounge'&&<button className="floor-return" onClick={()=>onFloor(1)}><Waypoints size={16}/>{t('返回一层路线','Back to 1F route')}</button>}
  </div>;
}
