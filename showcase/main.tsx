import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BookText, Github, Languages, MapPinned, RotateCcw, ShoppingBag } from 'lucide-react';
import venue from 'virtual:venue';
import { initialTrip, openStore, parseRoute } from './engine.mjs';
import { LanguageContext, words, repo, type Choice, type Store, type Trip, type Language } from './ui';
import { ConcourseMark } from '../src/components/ConcourseMark';
import { Journey } from './Journey';
import { Assistant } from './Assistant';
import { Shop } from './Shop';
import { Evidence } from './Evidence';
import { Modal } from './Modal';

type Area='guide'|'shop'|'notes';
const shared=parseRoute(location.hash) as {language:Language;trip:Trip}|null;
const startTrip=initialTrip as Trip;
function Brand(){
  return <span className="brand">
    <ConcourseMark/>Concourse<span>AI</span>
  </span>;
}
function App(){
  const [lang,language]=useState<Language>(shared?.language||'zh');
  const [area,setArea]=useState<Area>('guide');
  const [trip,setTrip]=useState<Trip>(shared?.trip||startTrip);
  const [store,setStore]=useState<Store>(()=>openStore(venue.catalog) as Store);
  const [choice,choose]=useState<Choice>({sku:venue.catalog[0].sku});
  const [generation,reset]=useState(0);
  const [modal,show]=useState<'licenses'|'reset'|null>(null);
  const t=words(lang);
  function navigate(key:Area){
    setArea(key);
    window.scrollTo(0,0);
  }
  function shop(c:Choice){choose(c); navigate('shop');}
  function restart(){
    setTrip(startTrip);setStore(openStore(venue.catalog) as Store);choose({sku:venue.catalog[0].sku});
    show(null);reset(g=>g+1);navigate('guide');
    if(location.hash)history.replaceState(null,'',location.href.split('#')[0]);
  }
  useEffect(()=>{
    document.documentElement.lang=lang==='zh'?'zh-CN':'en';
    document.title='Concourse AI · '+t('航站助手','Airport concierge');
  },[lang]);
  useEffect(()=>{
    function hashChanged(){
      const link=parseRoute(location.hash);
      if(link){
        setTrip(link.trip as Trip);language(link.language as Language);navigate('guide');
      }
    }
    window.addEventListener('hashchange',hashChanged);
    return ()=>window.removeEventListener('hashchange',hashChanged);
  },[]);
  const nav=[
    {key:'guide',icon:MapPinned,title:t('航站助手','Guide')},
    {key:'shop',icon:ShoppingBag,title:t('门店体验','Store')},
    {key:'notes',icon:BookText,title:t('工程笔记','Engineering')},
  ] as const;
  return <LanguageContext.Provider value={lang}>
    <a className="skip" href="#main">{t('跳到主要内容','Skip to content')}</a>
    <header className="topbar">
      <div className="top-inner wrap">
        <button className="home" aria-label="Concourse AI" onClick={()=>navigate('guide')}><Brand/></button>
        <nav aria-label={t('主导航','Navigation')}>
          {nav.map(({key,icon:Icon,title})=><button key={key} aria-current={area===key?'page':undefined}
            onClick={()=>navigate(key)}><Icon size={17}/>{title}</button>)}
        </nav>
        <div className="utilities">
          <button onClick={()=>language(lang==='zh'?'en':'zh')} title={t('Switch to English','切换到中文')}><Languages size={18}/>{t('EN','中文')}</button>
          <a aria-label="GitHub" href={repo} target="_blank" rel="noreferrer"><Github size={18}/><span>GitHub</span></a>
        </div>
      </div>
    </header>
    <main className="wrap" id="main" key={generation} tabIndex={-1}>
      <div className="guide-grid" hidden={area!=='guide'}>
        <Journey trip={trip} setTrip={setTrip} lang={lang} fromShare={!!shared&&generation===0}/>
        <Assistant trip={trip} setTrip={setTrip} store={store} shop={shop}/>
      </div>
      {area==='shop'&&<Shop selected={choice} choose={choose} store={store} setStore={setStore} lang={lang} back={()=>navigate('guide')}/>}
      {area==='notes'&&<Evidence/>}
    </main>
    <footer className="wrap foot">
      <span><i/>{t('本地计算 · 示例数据','In-browser · Sample data')}</span>
      <button onClick={()=>show('reset')}><RotateCcw size={14}/>{t('重置体验','Reset demo')}</button>
      <button onClick={()=>show('licenses')}>{t('开源组件声明','Notices')}</button>
    </footer>
    {modal==='reset'&&<Modal title={t('重置体验？','Reset this demo?')} close={()=>show(null)}>
      <p>{t('清空本页对话和模拟订单，恢复初始路线和库存。','Clear this tab’s chat and orders, and restore the starting route and stock.')}</p>
      <div className="modal-actions">
        <button className="outline-button" onClick={()=>show(null)}>{t('保留','Cancel')}</button>
        <button className="solid-button" onClick={restart}>{t('确认重置','Reset')}</button>
      </div>
    </Modal>}
    {modal==='licenses'&&<Modal title={t('开源组件声明','Third-party notices')} close={()=>show(null)} wide>
      <p>{t('本页面打包的开源组件及其原始声明。示例数据与品牌方、机场无隶属关系。','Libraries distributed in this page. No affiliation with any airport or retailer.')}</p>
      <pre>{document.querySelector<HTMLTemplateElement>('#notices')?.content.textContent}</pre>
    </Modal>}
  </LanguageContext.Provider>;
}
createRoot(document.getElementById('root')!).render(<App/>);
