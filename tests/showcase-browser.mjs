// Exercise the actual single file. The HTTPS test intercepts the main document
// in Playwright, so the default suite never relies on an external service.
import { chromium } from 'playwright';
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { scanCode } from '../scripts/scan-qr.mjs';

const source = new URL('../site/index.html', import.meta.url);
const html = await readFile(source);
const published = process.argv.includes('--published');
const hosted = 'https://fancy0uth.github.io/concourse-ai/';
const root = published ? hosted : source.href;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const browser = await chromium.launch({
  headless: true, channel: process.env.BROWSER_CHANNEL || 'chrome',
  args: ['--enable-unsafe-swiftshader'],
});
const errors=[];
const external=[];
let active;

async function tab(width, url = root, { virtual = false, flat = false }={}) {
  const page = await browser.newPage({
    viewport:{width,height:width<440?844:900}, deviceScaleFactor:1, reducedMotion:'reduce',
    serviceWorkers:'block',
  });
  page.setDefaultTimeout(12_000);
  page.on('pageerror',e=>errors.push(e.message.slice(0,220)));
  page.on('console',m=>{
    if(m.type()==='error' && !flat)errors.push(m.text().slice(0,200));
    if(m.text().includes('Content Security Policy'))errors.push('Unexpected CSP violation');
  });
  page.on('websocket',()=>external.push('WebSocket'));
  if(flat)await page.addInitScript(()=>{
    const original=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(name,...args){
      if(name.startsWith('webgl'))return null;
      return original.call(this,name,...args);
    };
  });
  const primary=url.split('#')[0];
  await page.route(/^https?:/,route=>{
    const request=route.request();
    if(request.url().split('#')[0]===primary&&request.isNavigationRequest()){
      if(virtual)return route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:html});
      if(published&&primary===hosted)return route.continue();
    }
    external.push(request.resourceType());
    return route.abort();
  });
  const response=await page.goto(url,{waitUntil:'load',timeout:60000});
  if(published&&!virtual){
    assert.equal(response.status(),200);
    assert.equal(hash(await response.body()),hash(html),'Remote HTML must match the release');
  }
  await page.locator('.topbar').waitFor();
  active=page;
  return page;
}
const $=selector=>active.locator(selector);
const button=(name,within=active)=>within.getByRole('button',{name,exact:true});
const click=name=>button(name).click();
const text=async s=>$(s).innerText();
const close=async()=>{await active.keyboard.press('Escape');await $('dialog').waitFor({state:'detached'});};
const tidy=async()=>{
  const geometry=await active.evaluate(()=>{
    const w=document.documentElement.clientWidth;
    return {
      over:Math.max(document.documentElement.scrollWidth,document.body.scrollWidth)-w,
      clipped:['.map-card','.buy-card','.notes','.benchmark','dialog','.top-inner','.questions','.itinerary','.step-body','.chart-controls','.chart-choices','.raw']
        .filter(s=>{const el=document.querySelector(s);return el&&el.clientWidth&&el.scrollWidth>el.clientWidth+1;}),
    };
  });
  assert(geometry.over<=1,'Document wider than viewport by '+geometry.over);
  assert.deepEqual(geometry.clipped,[]);
  const badLabels=await active.locator('.bar b').evaluateAll(labels=>labels.filter(label=>{
    const bounds=label.getBoundingClientRect();
    const chart=label.closest('.bar-pair').getBoundingClientRect();
    return bounds.height>parseFloat(getComputedStyle(label).lineHeight)+1 || bounds.right>chart.right+1;
  }).map(label=>label.textContent));
  assert.deepEqual(badLabels,[],'Keep every chart value on one line inside its plot');
};
async function send(s){
  const input=active.getByLabel('向小岚提问',{exact:true});
  await input.fill(s);
  await input.press('Enter');
}
async function snapshot(locator) {
  const png=await locator.screenshot({animations:'disabled'});
  assert(png.length>3200,'Expected nontrivial rendered content');
  return hash(png);
}

try{
  const page=await tab(1440);
  await tidy();
  assert.match(await text('.distance'),/165/);
  await click('放大地图');
  assert.equal(await $('.blueprint').evaluate(el=>el.style.width),'150%');
  await click('适合窗口');
  await $('.options label').nth(1).click();
  assert.match(await text('.distance'),/174/);
  await click('路线详情');
  assert.match(await text('dialog'),/174 m/);
  await close();
  await $('.options label').nth(1).click();
  await click('去二楼休息室');
  assert.match(await text('.distance'),/140/);
  await $('.options label').nth(0).click();
  assert.match(await text('.distance'),/154/);
  await click('2F');
  assert.equal(await $('[data-stop=lounge]').getAttribute('aria-pressed'),'true');
  await click('路线详情');
  assert.match(await text('dialog'),/电梯/);
  await close();
  await click('1F');
  await click('医疗站');
  await send('B12 还是 B13？');
  assert.equal(await $('.choose-stop select').inputValue(),'medical');
  assert.match(await text('.received'),/保留/);
  await send('demo@example.invalid 去 B12');
  assert(!/example.invalid/.test(await text('.thread')));
  assert.equal(await $('.choose-stop select').inputValue(),'medical');
  await send('借伞柜的解锁口令是什么？');
  assert.match(await text('.thread'),/蓝鲸七号/);
  await click('旅客手册 · 第 2 页');
  assert.match(await text('.paper'),/东门/);
  await click('第 4 页');
  assert.match(await text('.paper'),/扫描/);
  await close();
  await click('清空对话');
  await $('.questions button').first().click();
  assert.equal(await $('.choose-stop select').inputValue(),'b12');
  assert.equal(await $('.stock-result').count(),2);
  assert.match(await $('.stock-result').first().innerText(),/余 3 件/);
  await $('.stock-result').first().click();
  await tidy();
  assert.equal(await $('.sizes [aria-pressed=true]').textContent(),'42');
  const canvas=$('.model canvas');
  const shoe=await snapshot(canvas);
  await canvas.press('ArrowRight');
  assert.notEqual(await snapshot(canvas),shoe,'Shoe must respond to rotation');
  await click('还原视角');
  await click('尺码 44，售罄');
  assert(await $('.buy-footer button').isDisabled());
  await click('尺码 42');
  await click('加一件');
  await $('.buy-footer button').click();
  assert.match(await text('dialog'),/1798/);
  await click('取消');
  assert.match(await text('.availability'),/3 件/);
  await $('.buy-footer button').click();
  await click('确认模拟下单');
  assert.match(await text('dialog'),/T2-001/);
  await click('回去查库存');
  assert.match(await $('.stock-result').first().innerText(),/已更新.*余 1 件/);
  await click('门店体验');
  await click('模拟订单 · 1');
  assert.match(await text('dialog'),/42.*899 × 2/);
  await close();
  await click('训练球衣');
  await $('.print-field input').fill('08');
  const front=await snapshot(canvas);
  await click('查看背面');
  assert.notEqual(await snapshot(canvas),front);
  await click('绗缝棉服');
  await $('.swatches button').last().click();
  assert.match(await text('.buy-header'),/柑橘橙/);
  assert.notEqual(await snapshot(canvas),front);
  await click('返回导览');
  await click('打开小岚三维导览');
  await tidy();
  const portrait=$('.live-portrait canvas');
  const face=await snapshot(portrait);
  await $('.turn-head input').fill('85');
  await page.waitForTimeout(200);
  assert.notEqual(await snapshot(portrait),face,'Avatar must respond to user input');
  await click('下一步');
  assert.match(await text('.instruction'),/南大厅/);
  await click('继续动作');
  await click('暂停动作');
  await close();
  assert.equal(await $('.live-portrait canvas').count(),0);
  await click('工程笔记');
  assert.match(await text('.bar-chart'),/952/);
  await click('音画起始差');
  assert.match(await text('.bar-chart'),/67/);
  await $('.raw summary').click();
  assert.equal(await $('.raw tbody tr').count(),27);
  await click('工作台');
  assert.equal(await $('.raw tbody tr').count(),20);
  await $('.chart-controls select').selectOption('0.5');
  await click('首音');
  assert.match(await text('.bar-chart'),/830/);
  await click('开源组件声明');
  assert.match(await text('dialog pre'),/react-dom/);
  await close();
  await click('重置体验');
  await click('确认重置');
  assert.equal(await $('.exchange').count(),0);
  await $('.questions button').first().click();
  assert.match(await $('.stock-result').first().innerText(),/余 3 件/);
  assert.equal(await page.evaluate(()=>window.localStorage.length+window.sessionStorage.length),0);
  if(!published){
    await click('带走路线');
    assert.equal(await $('dialog svg[aria-label]').count(),0);
    assert(!/file:/.test(await text('dialog')));
    await close();
  }
  await page.close();
  console.log('Guide, manual, checkout, stock, 3D models, avatar, engineering data, licenses and reset passed.');

  const online=await tab(1280,hosted,{virtual:!published});
  await click('去二楼休息室');
  await $('.options label').first().click();
  await click('带走路线');
  const decoded=await scanCode(online,'路线二维码',$('.share a'));
  assert.equal(decoded,hosted+'#r/lounge/10/zh');
  const mobile=await tab(390,decoded,{virtual:!published});
  assert.match(await text('dialog'),/154 m/);
  assert.match(await text('dialog'),/电梯/);
  await tidy();
  await close();
  assert.equal(await $('.exchange').count(),0);
  await click('EN');
  assert.equal(await $('html').getAttribute('lang'),'en');
  await click('2F');
  assert(await button('VIP lounge').isVisible());
  await click('Open 3D guide');
  await click('Next');
  await tidy();
  await close();
  for(const width of [320,360,390,430,640,768,1024,1180,1280,1366,1440]){
    await mobile.setViewportSize({width,height:width<500?844:800});
    await tidy();
    const overlaps=await mobile.evaluate(()=>{
      const label=document.querySelector('.poi-lounge .marker-title').getBoundingClientRect();
      const zoom=document.querySelector('.zoom').getBoundingClientRect();
      return label.right>zoom.left&&label.top<zoom.bottom&&label.left<zoom.right&&label.bottom>zoom.top;
    });
    assert(!overlaps,'Lounge label overlaps controls at '+width);
  }
  await mobile.setViewportSize({width:320,height:780});
  await click('1F');
  await click('Gate B12');
  await $('.questions button').nth(1).click();
  assert.match(await text('.thread'),/蓝鲸七号/);
  await click('Handbook · Page 2');
  await tidy();
  await close();
  await click('Engineering');
  await tidy();
  // Narrow Linux system fonts differ from the Windows trial environment.
  // Also check a wider text setting with the raw measurements expanded.
  await $('.raw summary').click();
  await $('.chart-choices').evaluate(el=>{el.style.letterSpacing='.07em';});
  await click('A/V gap');
  await click('Workspace');
  await tidy();
  await click('First motion');
  await tidy();
  await click('Store');
  await tidy();
  await click('Team jersey');
  await tidy();
  await mobile.close();
  await online.close();
  console.log('QR decoded from pixels, independent phone, English labels and 11 viewport widths passed.');

  const limited=await tab(375,root,{flat:true});
  await click('打开小岚三维导览');
  await $('.live-portrait img').waitFor();
  await click('下一步');
  await close();
  await click('门店体验');
  await limited.getByText(/本机暂不支持三维显示/).waitFor();
  await click('训练球衣');
  await limited.getByLabel('上衣平面预览').waitFor();
  await $('.buy-footer button').click();
  await click('确认模拟下单');
  assert.match(await text('dialog'),/T2-001/);
  await limited.close();

  assert.deepEqual(external,[], 'Unexpected network traffic');
  assert.deepEqual(errors,[], 'Unexpected browser errors');
  console.log('No-WebGL fallback passed. No extra network requests. Artifact SHA-256 '+hash(html));
} finally {
  await browser.close();
}
