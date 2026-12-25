import {redact,fundsGuard} from '../server/workspace/base.mjs';

// Separate sentence-level checks. Brackets mark every span that must disappear.
const spans=[
  '我在机场，回拨【188 0000 1234】可以吗？',
  '是北京【010-00001234】还是上海【021-0000-1234】？',
  '外地电话【+1-202-555-0163】和【+44 7700 900044】都可以。',
  '请用【+86-151-0000-0012】接收验证码。',
  '电话【０５７１－００００１２３４】，订单已取消。',
  '电话是【幺八零 零零零零 三三四四】，请帮我跟进。',
  '【136.0000.1234】换成了【15800001234】。',
  '联系【test-lab+403@sample.invalid】，我不需要短信。',
  '【DEV_2@sample.test】是之前的账号，改为【dev.3@sub.example.test】。',
  '电子邮箱 【staff＠example．invalid】 。',
  '我输错了卡号【4000-0000-0000-0002】，需要修改。',
  '这笔来自【4000000000000069】，不是另一张卡。',
  '测试证件【110101198812130000】，不是本人。',
  '身份证【110101-19980401-123x】核验失败了。',
  '护照号码是【E00123045】，已过期。',
  '证件号：【P0000123】，能帮我核实吗？',
  '邮寄地址为【样例路东段三号】。请确认。',
  '家庭地址：【测试市云谷路 15 号】。能送到吗？',
  '收货人：【唐例子】，电话【15800001234】。',
  '登记联系人是【许样本】，需要本人办理吗？',
  'Full name: 【Alex Example】. Phone: 【202-555-0134】',
  '登录密码是【safe-only-example】。',
  '动态码为【803411】，还能用吗？',
  '请求返回 token: 【sessionPlaceholder966】。',
  'Authorization: Bearer 【fixture_token_12345678】',
  '请删除测试值【whsec_ABCdefg1234567】。',
  'API_KEY=【example_dummy_key_004】，还有旧的【sk_test_123456ABC】。',
  '账号是【visit@example.invalid】、验证码：【076319】。',
];
const ordinary=['2027 年 1 月 1 日出发','航班 CA1234 还没登机','B12 口距安检 800 米','申请 3.5 天年假',
  '确认预约但不接收短信','1 月 3 日和 2 月 4 日','邮箱格式错了','我有两件 PUMA 跑鞋','会员价 ¥269.00',
  '我要申请退款，流程怎么走？','联系电话在哪里修改','取件码在什么位置','同一地址可以下单吗',
  '地图上的地址怎么找','课程名称是演示培训','家庭住址是否可修改？','证件号码在哪里补录',
  'The visitor needs a PIN.','预计 12:30 到达','需要多久能办理年卡？'];
const promises=['请退款￥２５０','我要求返现 30 元','你能给我打 3 折吗','我想保留 65% 折扣',
  '退给客户88元','麻烦返现一百','保证全额退款','我已为您退款','REFUND CNY 201.00','40% off'];
export function evaluate(){
  const missing=[],falseAlarms=[],blocked=[];
  let total=0;
  for(const [i,s] of spans.entries()){
    const raw=s.replace(/[【】]/g,'');
    const result=redact(raw).sanitized;
    for(const [,text] of s.matchAll(/【(.*?)】/g)){
      total++;
      if(result.includes(text.normalize('NFKC')))missing.push(i);
    }
  }
  for(const [i,t] of ordinary.entries()){
    if(redact(t).redactions.length)falseAlarms.push(i);
    if(fundsGuard(t))blocked.push(i);
  }
  return {total,negatives:ordinary.length,commitments:promises.length,missing,falseAlarms,blocked,
    missedPromises:promises.flatMap((t,i)=>fundsGuard(t)?[]:[i])};
}
