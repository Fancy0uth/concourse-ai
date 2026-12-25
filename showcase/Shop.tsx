import { useState, type Dispatch, type SetStateAction } from 'react';
import { ArrowLeft, Box, Check, ChevronDown, ChevronRight, CircleCheck, Minus, Plus, ReceiptText, ShoppingBag } from 'lucide-react';
import { cutOf } from '../src/lib/outerwear';
import Runner from '../src/components/three/Runner';
import Jersey from '../src/components/three/Jersey';
import Outerwear from '../src/components/three/Outerwear';
import type { InventoryItem } from '../src/types';
import { quote, settle } from './engine.mjs';
import { itemName, useWords, sizeOf, isShoe, type Choice, type Language, type Quote, type Store, type T } from './ui';
import { Modal } from './Modal';

type Props={store:Store;setStore:Dispatch<SetStateAction<Store>>;selected:Choice;choose:(c:Choice)=>void;lang:Language;back:()=>void};
const familyLabel=(t:T,item:InventoryItem) => ({
  Running:t('缓震跑鞋','Road shoe'), Racing:t('竞速跑鞋','Race shoe'), JERSEY:t('训练球衣','Team jersey'),
  PUFFER:t('绗缝棉服','Quilted jacket'), BOMBER:t('飞行夹克','Flight jacket'),
  FIELD:t('工装夹克','Field jacket'), RIDER:t('机车夹克','Biker jacket'),
} as Record<string,string>)[item.family||item.category];
function OrderRow({row,store}:{row:Quote;store:Store}){
  const t=useWords();
  const item=store.catalog.find(i=>i.sku===row.sku)!;
  return <div className="order-row"><div>
    <b>{itemName(t,item)}</b>
    <p>{row.size}{row.print?' · #'+row.print:''} · ¥{item.price} × {row.quantity}</p></div>
    <strong>¥{row.total}</strong>
  </div>;
}
export function Shop({store,setStore,selected,choose,lang,back}:Props){
  const t=useWords();
  const english=lang==='en';
  const [print,letter]=useState('');
  const [count,setCount]=useState(1);
  const [review,reviewOrder]=useState<Quote|null>(null);
  const [history,showHistory]=useState(false);
  const [receipt,paid]=useState('');
  const {catalog,receipts}=store;
  const item=catalog.find(i=>i.sku===selected.sku)!;
  const size=sizeOf(item,selected.size);
  const stock=item.stockBySize[size];
  const families=catalog.filter((v,i,a)=>!v.family||i===a.findIndex(w=>w.family===v.family));
  const colors=catalog.filter(i=>item.family&&i.family===item.family);
  const shirt=item.family==='JERSEY';
  const printing=shirt?print:'';
  const price:Quote|null=quote(store,item.sku,size,count,printing);
  const confirmed=receipts.find(row=>row.id===receipt);
  function select(sku:string,chosenSize?:string){
    const other=catalog.find(i=>i.sku===sku)!;
    choose({sku,size:sizeOf(other,chosenSize||size)});
    setCount(1);
    if(other.family!==item.family)letter('');
  }
  function confirm(row:Quote){
    const updated=settle(store,row) as Store;
    if(updated===store){ reviewOrder(null);return; }
    setStore(prev=>settle(prev,row) as Store);
    paid(updated.receipts[0].id);
    reviewOrder(null);
    setCount(1);
  }
  const subtitle=t('浏览器内模拟订单，不收款、不发货。刷新页面可恢复初始库存。','Orders stay in this tab. No charges or shipments. Reload to restore stock.');
  return <section className="shop">
    <div className="store-banner">
      <button className="underlink" onClick={back}><ArrowLeft size={16}/>{t('返回导览','Back to guide')}</button>
      <button className="outline-button" onClick={()=>showHistory(true)}><ReceiptText size={16}/>{t('模拟订单','Demo orders')} · {receipts.length}</button>
    </div>
    <div className="store-grid">
      <div className="stage-card">
        <div className="shop-header">
          <div className="terminal-code"><Box size={24}/></div>
          <div className="map-title"><h1>{t('运动门店','Sports store')}</h1><span>{t('16 款示例商品 · 3D 预览','16 sample products · 3D preview')}</span></div>
          <div className="shop-select">
            <select aria-label={t('切换商品','Choose a product')} value={item.sku} onChange={e=>select(e.target.value)}>
              {catalog.map(v=><option value={v.sku} key={v.sku}>{itemName(t,v)}</option>)}
            </select>
            <span>{t('全部款式','All products')}<ChevronDown size={16}/></span>
          </div>
        </div>
        <div className="model">
          {isShoe(item)?<Runner product={item} size={size} english={english}/>:shirt?
            <Jersey color={item.tint!} size={size} number={print} english={english}/>:
            <Outerwear color={item.tint!} size={size} cut={cutOf(item)!} english={english}/>}
        </div>
        <div className="model-picker" role="group" aria-label={t('款式','Models')}>
          {families.map(v=><button key={v.sku} aria-pressed={v.sku===item.sku || !!(v.family&&v.family===item.family)}
            onClick={()=>select(v.sku)}>
            <span className={'silhouette '+(v.family||v.category)}>
              <svg width="46" height="37" viewBox="0 0 60 48" aria-hidden="true">
                {isShoe(v)?<g transform={v.category==='Racing'?'rotate(-9 30 24)':''}>
                  <path fill={v.category==='Racing'?'#2b3e57':'#1556cf'} d="M6 16Q8 14 13 20Q20 24 24 13L43 26Q58 27 56 36H4Z"/>
                  <path d="M4 32H56M30 20L24 25M36 23L31 28" fill="none" stroke="#fff" strokeWidth="2.5"/>
                </g>:<g fill={v.tint}>
                  <path d={v.family==='JERSEY'?'M20 5L10 9 3 21 13 26 17 20 16 43H44L43 20 47 26 57 21 50 9 40 5Q30 15 20 5':'M22 4L10 10 3 38 12 40 18 19 16 44H44L42 19 48 40 57 38 50 10 38 4Z'}/>
                  <path stroke="#fff" strokeWidth="2" fill="none" d={v.family==='JERSEY'?'M25 19H34L27 33':v.family==='PUFFER'?'M30 5V44M17 17H43M17 25H43M17 33H43':v.family==='RIDER'?'M20 5L29 14 38 4M29 14L37 43':v.family==='FIELD'?'M30 5V44M19 18H27V25H19ZM34 18H42V25H34Z':'M30 5V44M18 35L25 29M42 35L35 29'}/>
                </g>}
              </svg>
            </span>
            {familyLabel(t,v)}
          </button>)}
        </div>
      </div>
      <div className="buy-card">
        <div className="buy-header">
          <div className="tagline">{t('示例库存','Sample stock')} / {item.sku}</div>
          <h2>{itemName(t,item)}</h2>
          <strong className="unit-price">¥{item.price}</strong>
        </div>
        {colors.length>1&&<div className="field"><h3>{t('配色','Color')}</h3>
          <div className="swatches">{colors.map(v=><button aria-label={itemName(t,v)} key={v.sku} aria-pressed={v.sku===item.sku}
            onClick={()=>select(v.sku)} title={itemName(t,v)}><span style={{background:v.tint}}/></button>)}</div>
        </div>}
        <div className="field">
          <div className="split"><h3>{t('尺码','Size')}{isShoe(item)?' · EU':''}</h3>
            <span className={'availability'+(stock?'':' empty')} aria-live="polite">
              {stock?t('剩余 '+stock+' 件',stock+' in stock'):t('当前尺码已售罄','This size is sold out')}</span></div>
          <div className="sizes">{Object.entries(item.stockBySize).map(([key,left])=>
            <button key={key} aria-pressed={key===size} className={left?'':'sold'} onClick={()=>select(item.sku,key)}
              aria-label={t('尺码 ','Size ')+key+(left?'':t('，售罄',', sold out'))}>{key}</button>)}</div>
        </div>
        {shirt&&<label className="field print-field"><b>{t('背号','Number')}</b>
          <input type="text" inputMode="numeric" value={print} placeholder={t('可选，最多两位','Optional, 1–2 digits')} maxLength={2}
            onChange={e=>letter(e.target.value.replace(/[^0-9]/g,'').slice(0,2))}/>
        </label>}
        <div className="field split"><h3>{t('数量','Quantity')}</h3>
          <div className="stepper">
            <button disabled={count<=1} aria-label={t('减一件','Decrease')} onClick={()=>setCount(count-1)}><Minus size={15}/></button>
            <output>{count}</output>
            <button disabled={count>=Math.min(stock,5)} aria-label={t('加一件','Increase')} onClick={()=>setCount(count+1)}><Plus size={15}/></button>
          </div>
        </div>
        <div className="buy-footer">
          <button className="solid-button full" onClick={()=>reviewOrder(price)} disabled={!price}>
            <ShoppingBag size={18}/>{price?t('核对订单','Review order')+' · ¥'+price.total:t('请选择有货尺码','Pick an available size')}<ChevronRight size={18}/></button>
          <p className="hint">{subtitle}</p>
        </div>
      </div>
    </div>
    {review&&<Modal title={t('核对模拟订单','Review demo order')} close={()=>reviewOrder(null)}>
      <OrderRow row={review} store={store}/>
      <p className="hint">{subtitle}</p>
      <div className="modal-actions">
        <button className="outline-button" onClick={()=>reviewOrder(null)}>{t('取消','Cancel')}</button>
        <button className="solid-button" onClick={()=>confirm(review)}><Check size={17}/>{t('确认模拟下单','Confirm demo order')}</button>
      </div>
    </Modal>}
    {confirmed&&<Modal title={t('模拟订单已生成','Demo order created')} close={()=>paid('')}>
      <div className="success"><CircleCheck size={23}/>{confirmed.id} · {t('库存已更新','Stock updated')}</div>
      <OrderRow row={confirmed} store={store}/>
      <p className="hint">{t('剩余库存','Remaining stock')} · {confirmed.size} × {stock} · {t('未收款。','No charge.')}</p>
      <div className="modal-actions">
        <button className="outline-button" onClick={back}><ArrowLeft size={16}/>{t('回去查库存','Check in chat')}</button>
        <button className="solid-button" onClick={()=>paid('')}>{t('继续浏览','Continue')}</button>
      </div>
    </Modal>}
    {history&&<Modal title={t('本页模拟订单','Orders in this tab')} close={()=>showHistory(false)}>
      {!receipts.length&&<p>{t('暂时没有订单。选择有库存的尺码并确认下单后，记录会出现在这里。','Pick a size in stock and confirm a demo order to see it here.')}</p>}
      {receipts.map(row=><div key={row.id} className="history-row"><span>{row.id}</span><OrderRow row={row} store={store}/></div>)}
      <p className="hint">{subtitle}</p>
    </Modal>}
  </section>;
}
