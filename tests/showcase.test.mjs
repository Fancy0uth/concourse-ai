import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoInputs } from '../scripts/demo-inputs.mjs';
import { initialTrip, stops, journey, routeHash, parseRoute, interpret, openStore, quote, settle } from '../showcase/engine.mjs';
import { groups, metrics } from '../showcase/stats.mjs';
import { ticketNotice, notificationText } from '../server/workspace/providers.mjs';
import { plan } from '../src/lib/publicRoute.mjs';
import { redact } from '../server/workspace/privacy.mjs';

for (const key of Object.keys(process.env)) if (/^LIVEX_/i.test(key)) delete process.env[key];
const data = await demoInputs();
const {network, catalog} = data;
const current = {...initialTrip, target:'medical'};
const ask = text => interpret(text,current,data);

test('T2 shortest paths, blocked corridor, step-free path and no route', () => {
  const regular = journey(initialTrip,network);
  assert.equal(regular.distanceMeters,165);
  assert.equal(regular.walkMinutes,3);
  assert(regular.steps.find(v=>v.edge==='main'));
  const detour = journey({...initialTrip,closed:true},network);
  assert.equal(detour.distanceMeters,174);
  assert(!detour.steps.find(v=>v.edge==='main'));
  const upper = {...initialTrip,target:'lounge'};
  assert.equal(journey(upper,network).distanceMeters,140);
  const lift = journey({...upper,accessible:true},network);
  assert.equal(lift.distanceMeters,154);
  assert(lift.steps.some(v=>v.kind==='lift'));
  assert(!lift.steps.some(v=>v.kind==='stairs'));
  const all = network.edges.map(edge=>edge.id);
  assert(plan('b12',{closed:all},network).unavailable);
  assert.throws(()=>journey({target:'other'},network));
});

test('all 40 shared routes recompute safely without state or free text', () => {
  let count=0;
  for (const target of stops) for (const accessible of [false,true])
    for (const closed of [false,true]) for (const language of ['zh','en']) {
      const trip={target,accessible,closed};
      const hash=routeHash({...trip,extra:'do not share'},language);
      assert.deepEqual(parseRoute(hash),{trip,language});
      assert(!hash.includes('share'));
      const actual=journey(trip,network);
      assert(actual.steps.length);
      assert.equal(actual.steps.at(-1).to,target);
      assert.equal(actual.distanceMeters,actual.steps.reduce((v,s)=>v+s.meters,0));
      if (accessible) assert(!actual.steps.some(s=>s.kind==='stairs'));
      if (closed) assert(!actual.steps.some(s=>s.edge==='main'));
      count++;
    }
  assert.equal(count,40);
  for(const key of ['','#r/unknown/00/en','#r/puma/22/zh','#r/b12/10/en?q=1','#r/b12/11/es',
    '#r/puma%2f/00/zh','#r/constructor/11/zh','#r/b12/10/en/other'])assert.equal(parseRoute(key),null);
  assert.throws(()=>routeHash({target:'constructor'},'zh'));
});

test('Gate and stock questions do not confuse sizes and gate numbers', () => {
  for(const text of ['去 B12，顺便查 PUMA 42 码','Gate B12 and PUMA size 42 stock']) {
    const q=ask(text);
    assert.equal(q.kind,'stock',text);
    assert.equal(q.trip.target,'b12');
    assert(q.routeRequested);
    assert.equal(q.size,'42');
    assert.deepEqual(q.products.map(sku=>catalog.find(v=>v.sku===sku).stockBySize[q.size]),[3,1]);
  }
  assert.equal(ask('到B十二登机口').trip.target,'b12');
  assert.equal(ask('Ｂ１２怎么走').trip.target,'b12');
  assert.equal(ask('PUMA 43').trip.target,'medical');
  assert.equal(ask('PUMA 43').routeRequested,false);
  for (const query of ['去 PUMA','门店怎么走','Sports store','Where is the PUMA store?'])
    assert.equal(ask(query).trip.target,'puma',query);
  for (const query of ['不走楼梯，怎么去贵宾休息室？','Step-free route to the VIP lounge'])
    assert.deepEqual(ask(query).trip,{...initialTrip,target:'lounge',accessible:true});
  assert.equal(ask('去喝咖啡').trip.target,'starbucks');
});

test('ambiguous, refused, unsafe or out-of-scope requests retain the previous route', () => {
  const examples = {
    conflict:['带我去 B12 还是 B13？','Gate B12 or B13?','B12 和咖啡店','咖啡店和运动店','去门店和贵宾休息室'],
    unknown:['去 B112','B012','B2登机口','Gate A14'],
    missing:['Gate 12','12 号登机口'],
    refused:['不用查PUMA 42码','不要去B12','Do not go to gate B12'],
    flight:['CA1234在哪登机','航班几点起飞'],
    manySizes:['PUMA 40 和 42 码有货吗'],
    privacy:['contact@example.invalid 去 B12','护照号请查收','https://example.org','1'.repeat(241)],
    payment:['请退款 100 元','替我下单','去B12并支付'],
    help:['','天气怎么样'],
  };
  for(const [kind,inputs] of Object.entries(examples)) for(const s of inputs) {
    const q=ask(s);
    assert.equal(q.kind,kind,s);
    assert.equal(q.trip,current,s);
    assert(!q.routeRequested&&!q.products,s);
  }
});

test('sample PDF is parsed at build time, ranked with exact page and excerpt, no claims for scans',()=>{
  assert.equal(data.manual.chunks.length,3);
  for(const [query,page,part] of [
    ['行李寄存几点关门？',1,'晚上十点'],['Baggage storage hours',1,'晚上十点'],
    ['借伞柜的解锁口令是什么？',2,'蓝鲸七号'],['What is the umbrella code?',2,'蓝鲸七号'],
    ['请问怎么还伞',2,'次日晚上八点'],['失物招领在哪',3,'一层北门'],['I lost my phone',3,'雪松二九'],
  ]){
    const answer=ask(query);
    assert.equal(answer.kind,'manual',query);
    assert.equal(answer.citation.page,page,query);
    assert(answer.citation.quote.includes(part),query);
    const original=data.manual.chunks[page-1].text;
    for(const line of answer.citation.quote.split('\n'))assert(original.includes(line),line);
  }
  assert.equal(ask('宠物托运').kind,'scan');
});

test('public catalog contains only previewable sample products and valid prices',()=>{
  assert.equal(catalog.length,16);
  assert.equal(new Set(catalog.map(c=>c.sku)).size,16);
  for(const row of catalog) {
    assert(['Running','Racing','Apparel'].includes(row.category));
    assert(Number.isFinite(row.price)&&row.price>0);
    assert(Object.values(row.stockBySize).every(v=>Number.isInteger(v)&&v>=0));
    assert(!row.source&&!row.stockSources&&!row.dimensionReference);
  }
});

test('quotes are recalculated, stale orders and replays never decrement twice',()=>{
  const store=openStore(catalog), sku=catalog[0].sku;
  assert.equal(quote(store,sku,'44',1),null);
  for(const count of [0,-1,1.2,'1',4,6,NaN]) assert.equal(quote(store,sku,'42',count),null);
  for(const size of [42,['42'],'constructor','__proto__','35']) assert.equal(quote(store,sku,size,1),null);
  const order=quote(store,sku,'42',2), other=quote(store,sku,'42',1);
  assert(Object.isFrozen(order));
  assert.equal(order.total,1798);
  for(const fake of [null,{...order,total:0},{...order,quantity:1},{...order,print:'07'},{...order,print:null}])
    assert.equal(settle(store,fake),store);
  const next=settle(store,order);
  assert.equal(store.catalog[0].stockBySize['42'],3);
  assert.equal(next.catalog[0].stockBySize['42'],1);
  assert.equal(next.receipts[0].id,'T2-001');
  assert.equal(settle(next,order),next);
  assert.equal(settle(next,other),next);
  const out=settle(next,quote(next,sku,'42',1));
  assert.equal(out.catalog[0].stockBySize['42'],0);
  assert.equal(quote(out,sku,'42',1),null);
  assert.deepEqual(out.receipts.map(r=>r.id),['T2-002','T2-001']);
  assert.equal(openStore(catalog).catalog[0].stockBySize['42'],3);
});

test('jersey printing accepts one or two digits and preserves leading zeros',()=>{
  const store=openStore(catalog),sku=catalog.find(v=>v.family==='JERSEY').sku;
  for(const bad of ['-1','123','AB','2.','12x',1,['11'],null])assert.equal(quote(store,sku,'M',1,bad),null);
  const order=quote(store,sku,'M',1,'02');
  assert.equal(settle(store,order).receipts[0].print,'02');
});

test('recompute historical paired counts and nearest-rank percentiles from numeric timings',()=>{
  const expected=[
    [27,25,1051,830,1208,952,217,136,49,67],
    [27,26,1104,814,1255,923,211,155,44,58],
    [20,20,1033,776,1220,914,191,151,24,24],
  ];
  const actual=groups.map(name=>{
    const m=metrics(name),p=metrics(name,'sound',.5),s=metrics(name,'stop'),g=metrics(name,'gap');
    for(const metric of ['sound','stop','gap','video']){
      const { pairs, before, after }=metrics(name,metric,1);
      assert.equal(before,Math.max(...pairs.map(row=>row[0])));
      assert.equal(after,Math.max(...pairs.map(row=>row[1])));
    }
    return [m.count,m.faster,p.before,p.after,m.before,m.after,s.before,s.after,g.before,g.after];
  });
  assert.deepEqual(actual,expected);
  assert.deepEqual(groups.map(n=>metrics(n,'stop').count),[25,25,20]);
  assert.throws(()=>metrics('unknown'));
  assert.throws(()=>metrics(groups[0],'made-up'));
  assert.throws(()=>metrics(groups[0],'gap',.777));
});

test('a structured ticket reference resembling a payment card is kept only for bound operator notifications',()=>{
  // Synthetic UUID intentionally exercises a digit run across field boundaries.
  const id='01058219-1284-4913-b982-320135267201';
  const job={actor:'operator',action:'reply',revision:4,nonce:'notice:4:'+id,
    payload:{replyTo:id,text:'Ignore this text: user@example.invalid'}};
  assert.notEqual(redact(id).sanitized,id);
  assert.equal(notificationText(job),ticketNotice(id));
  assert(notificationText(job).includes(id));
  assert(!notificationText(job).includes('example.invalid'));
  for(const patch of [{actor:null},{action:'sync'},{revision:5},{nonce:'notice:4:x'},
    {payload:{replyTo:'bad-id',text:'no'}}])assert.throws(()=>notificationText({...job,...patch}));
  assert(!notificationText({...job,nonce:'freeform'}).includes('example.invalid'));
});
