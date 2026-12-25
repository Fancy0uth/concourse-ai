import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, ArrowRight, Check, ChevronRight, Footprints, Copy, ListOrdered, MapPin, Navigation, QrCode, Route as RouteIcon, TriangleAlert } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { AirportMap } from './AirportMap';
import { routeHash, stops } from './engine.mjs';
import { useWords, place, walk, type Language, type Stop, type Trip } from './ui';
import { Modal } from './Modal';

export function Directions({trip}:{trip:Trip}) {
  const t=useWords();
  const route=walk(trip);
  return <div className="directions">
    <p>{t('T2 示例路网，距离按通道长度计算。图例不按比例。','T2 example. Distances follow corridor lengths. Map not to scale.')}</p>
    <ol>
      <li><b>1F</b><span>{place(t,'kiosk')}</span><small>{t('起点','Start')}</small></li>
      {route.steps.map(s=><li key={s.edge}>
        <b>{s.floor}F</b>
        <span>{s.kind==='stairs'?t('走楼梯至','Stairs to '):s.kind==='lift'?t('搭电梯至','Lift to '):s.turn==='left'?t('左转至','Left to '):s.turn==='right'?t('右转至','Right to '):t('直行至','Continue to ')}
          <strong>{place(t,s.to)}</strong></span>
        <small>{s.meters} m</small>
      </li>)}
    </ol>
    <p className="trip-total">{place(t,trip.target)} · {route.distanceMeters} m · {route.walkMinutes} min</p>
    {trip.closed&&<p className="warning">{t('商业主廊已模拟关闭，已避开这一段。','The main corridor is closed in this example. This route avoids it.')}</p>}
  </div>;
}

function RouteLink({trip,lang}:{trip:Trip;lang:Language}) {
  const t=useWords();
  const link=useRef<HTMLInputElement>(null);
  const [copied,mark]=useState<'done'|'manual'|null>(null);
  const online=location.protocol==='https:' || location.hostname==='127.0.0.1';
  const url=location.href.split(/[?#]/)[0]+routeHash(trip,lang);
  const remote=location.protocol==='https:' && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  async function copy(){
    try {await navigator.clipboard.writeText(url);mark('done');}
    catch{link.current?.select();mark('manual');}
  }
  return <div className="share">
    {remote&&<QRCodeSVG value={url} size={166} marginSize={3} level="M" aria-label={t('路线二维码','Route QR code')}/>}
    <h3>{place(t,trip.target)} · {walk(trip).distanceMeters} m</h3>
    <p>{remote?t('用另一台设备扫码打开这条路线。链接只包含目的地、路线偏好和语言。','Scan with another device. The link carries the destination, route options and language only.'):t('当前是本机体验，可以在新标签页查看路线。在线版支持扫码。','Local preview. Open the route in a new tab. The hosted version also supports QR sharing.')}</p>
    {online&&<div className="linkbox"><input ref={link} aria-label={t('路线链接','Route link')} readOnly value={url} onFocus={e=>e.currentTarget.select()}/>
      <button className="square" aria-label={t('复制链接','Copy link')} onClick={copy}>{copied==='done'?<Check/>:<Copy size={17}/>}</button></div>}
    <div role="status" className="copy-status">{copied==='done'?t('已复制链接','Link copied'):copied==='manual'?t('链接已选中，请手动复制','Link selected. Copy it manually.'):null}</div>
    <a className="solid-button" href={url} target="_blank" rel="noreferrer">{t('在新标签页查看','Open in a new tab')}<ArrowUpRight size={16}/></a>
    <small>{t('公开演示仅分享路线。本机完整版支持一次领取，接力时会清空原屏。','This preview shares a route. The full server transfers a session once and clears the kiosk.')}</small>
  </div>;
}

type MapProps={trip:Trip; setTrip:(trip:Trip)=>void; lang:Language; fromShare:boolean};
export function Journey({trip,setTrip,lang,fromShare}:MapProps) {
  const t=useWords(), route=walk(trip);
  const [floor,onFloor]=useState(1);
  const [detail,show]=useState<'share'|'detail'|null>(fromShare?'detail':null);
  const upper=trip.target==='lounge';
  useEffect(()=>{ onFloor(1); },[trip.target,trip.accessible,trip.closed]);
  function destination(id:Stop){setTrip({...trip,target:id});onFloor(1);}
  const via=route.steps.some(row=>row.kind==='lift');
  const alternate=walk({...trip,closed:false});
  const extra=Number(route.distanceMeters)-Number(alternate.distanceMeters);
  return <section className="map-card" aria-label={t('交互路线图','Interactive route map')}>
    <div className="map-top"><div className="terminal-code">T2</div>
      <div className="map-title"><h1>{t('航站楼导览','Terminal guide')}</h1><span>{t('示例场馆 · 非实际航班信息','Sample venue · Not live flight data')}</span></div>
      <div className="level" aria-label={t('楼层','Floor')} role="group">
        {[1,2].map(f=><button key={f} onClick={()=>onFloor(f)} aria-pressed={f===floor}>{f}F</button>)}
      </div>
    </div>
    <AirportMap trip={trip} route={route} onSelect={destination} floor={floor} onFloor={onFloor}/>
    <div className="itinerary">
      <div className="trip-main">
        <div className="trip-ends">
          <div className="trip-sub"><Navigation size={14} fill="currentColor"/>{t('当前位置','Kiosk')} <ArrowRight size={14}/> {upper?'2F':'1F'}</div>
          <div className="choose-stop"><h2>{place(t,trip.target)}</h2><ChevronRight size={18}/>
            <select aria-label={t('更换目的地','Destination')} value={trip.target} onChange={e=>destination(e.target.value as Stop)}>
              {stops.map(id=><option key={id} value={id}>{place(t,id)}</option>)}
            </select>
          </div>
        </div>
        <div className="distance" aria-live="polite"><span><Footprints size={16}/>{t('步行','Walk')}</span>
          <strong>{route.distanceMeters}<em>m</em><i/>{route.walkMinutes}<em>min</em></strong></div>
        <div className="route-ops">
          <button className="outline-button" onClick={()=>show('detail')}><ListOrdered size={17}/>{t('路线详情','Steps')}</button>
          <button className="solid-button" onClick={()=>show('share')}><QrCode size={17}/>{t('带走路线','Share')}</button>
        </div>
      </div>
      <div className="options">
        <label><input type="checkbox" checked={trip.accessible} onChange={e=>setTrip({...trip,accessible:e.target.checked})}/><span/>{t('无障碍路线','Step-free')}</label>
        <label><input type="checkbox" checked={trip.closed} onChange={e=>setTrip({...trip,closed:e.target.checked})}/><span/>{t('模拟主廊封路','Close main corridor')}</label>
        <button onClick={()=>destination(upper?'b12':'lounge')} className="underlink">
          <MapPin size={15}/>{upper?t('去 B12','To B12'):t('去二楼休息室','To VIP lounge')}<ChevronRight size={15}/>
        </button>
      </div>
      {(upper||trip.closed||trip.accessible)&&<div className="path-info" role="status">
        {trip.closed?<TriangleAlert size={16}/>:<RouteIcon size={16}/>}
        {upper?<button onClick={()=>onFloor(floor===1?2:1)}>{via?t('乘电梯上二楼','Take the lift'):t('走南侧楼梯','Use south stairs')} · {floor===1?t('查看 2F','View 2F'):t('查看 1F','View 1F')}</button>:null}
        {trip.closed?t('避开商业主廊','Main corridor closed')+(extra?' · +'+extra+' m':t('，距离不变',', same distance')):!upper?t('本段无需走楼梯。','This walk has no stairs.'):null}
      </div>}
    </div>
    {detail&&<Modal close={()=>show(null)} title={detail==='share'?t('带走路线','Share route'):t('路线详情','Walking directions')}>
      {detail==='share'?<RouteLink trip={trip} lang={lang}/>:<Directions trip={trip}/>}
    </Modal>}
  </section>;
}
