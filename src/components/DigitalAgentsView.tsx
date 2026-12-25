import { useLiveMedia } from '../lib/liveMedia';
import { LiveControls, mediaLabel } from './LiveControls';
import React, { useState, useRef, useEffect } from 'react';
import {
  Search,
  Video,
  MessageSquare,
  ShieldAlert,
  CreditCard,
  Headphones,
  Sparkles,
  CheckCircle2,
  Send,
  Ticket,
  RotateCcw,
  ShieldCheck,
  Terminal,
  PhoneCall,
  PhoneOff,
  ShoppingCart,
  Briefcase,
  Code2,
  ExternalLink,
  Copy,
  Check,
} from 'lucide-react';
import { addToCart, sendChat, triggerStripeAction } from '../lib/api';
import { renderRichText } from '../lib/format';
import type {
  AgentRoleType,
  AvatarProfile,
  CartOrder,
  ChatMessage,
  HrRequest,
  InventoryItem,
  LanguageCode,
  SubscriptionState,
  ZendeskTicket,
} from '../types';

interface Props {
  inventory: InventoryItem[];
  subscription: SubscriptionState;
  cart: CartOrder[];
  tickets: ZendeskTicket[];
  hrRequests: HrRequest[];
  activeAvatar: AvatarProfile;
  language: LanguageCode;
  onDataMutated: () => void;
}

const SIX_AGENTS: {
  id: AgentRoleType;
  label: string;
  sub: string;
  icon: React.ComponentType<{ className?: string }>;
  starter: string;
}[] = [
  {
    id: 'retention',
    label: 'Retention 防流失',
    sub: '订阅沙盒',
    icon: ShieldAlert,
    starter: '每月 $49 太贵了，我想取消我的订阅。',
  },
  {
    id: 'discovery',
    label: 'Discovery 导购',
    sub: 'AI 搜索 + 参数对比',
    icon: Search,
    starter: '帮我对比一下 Wyze Cam v4 和 Pan v3 有什么区别？',
  },
  {
    id: 'sales',
    label: 'Sales 销售促单',
    sub: '会员试算与加购',
    icon: ShoppingCart,
    starter: '我想下单 PUMA 跑鞋，现在买有没有立减优惠码？',
  },
  {
    id: 'support',
    label: 'Support 工单售后',
    sub: '手册排障与本机工单',
    icon: Headphones,
    starter: 'Wyze Cam v4 一直红灯离线连不上 Wi-Fi 怎么办？',
  },
  {
    id: 'phone',
    label: 'Phone 语音电话',
    sub: '语音演示与预约意向',
    icon: PhoneCall,
    starter: '你好，我们机场想采购 10 台线下全息大屏，帮我预约一个方案演示。',
  },
  {
    id: 'hr',
    label: 'Human Capital 员工',
    sub: 'HR 年假 / 报销 / IT',
    icon: Briefcase,
    starter: '帮我查一下今年还剩几天年假，并帮我发起 2 天年假审批。',
  },
];

// Keep employee drafts and phone transcripts off the shopping conversation.
const conversation = (role: AgentRoleType) => role === 'phone' || role === 'hr' ? role : 'web';

export const DigitalAgentsView: React.FC<Props> = ({
  inventory,
  subscription,
  cart,
  tickets,
  hrRequests,
  activeAvatar,
  language,
  onDataMutated,
}) => {
  const [activeAgent, setActiveAgent] = useState<AgentRoleType>('retention');
  const [avataiVideoMode, setAvataiVideoMode] = useState(true);
  const live = useLiveMedia({ onText: text => { void askDigitalAgent(text); } });
  const speaking = live.speaking;
  const [phoneActive, setPhoneActive] = useState(false);
  const [callSeconds, setCallSeconds] = useState(0);
  const [siteSearch, setSiteSearch] = useState('');
  const searchRevision = useRef(0);
  const current = conversation(activeAgent);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const input = drafts[current] || '';
  const setInput = (text: string) => setDrafts(old => ({ ...old, [current]: text }));
  const inputRevision = useRef(0);
  const [sendError, setSendError] = useState('');
  const [loading, setLoading] = useState(false);
  const [copiedSdk, setCopiedSdk] = useState(false);
  const sessionIds = useRef<Record<string, string>>({});
  const [transcripts, setTranscripts] = useState<Record<string, ChatMessage[]>>({});
  const messages: ChatMessage[] = transcripts[current] || [{
    id: 'init-digital',
    role: 'assistant',
    text: current === 'phone' ? '可模拟通话，也可以直接发送问题。预约和回访仅记录在本机。'
      : current === 'hr' ? '可以查样例制度或保存申请草稿，请勿填写真实员工信息。'
      : '您好，请选择当前任务或直接提问。可以查库存、查询已发布的手册，也可以演练订阅和客服流程。',
    timestamp: 'LIVE',
  }];
  const [actionBanner, setActionBanner] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [current, messages.length, loading]);

  useEffect(() => {
    if (!phoneActive) {
      setCallSeconds(0);
      return;
    }
    const t = setInterval(() => setCallSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [phoneActive]);


  const askDigitalAgent = async (text: string, roleOverride?: AgentRoleType, revision?: number) => {
    if (!text.trim() || loading) return false;
    const role = roleOverride || activeAgent;
    const target = conversation(role);
    if (roleOverride) setActiveAgent(roleOverride);
    if (target !== 'phone') setPhoneActive(false);
    live.interrupt();
    setSendError('');
    setLoading(true);
    try {
      const res = await sendChat({
        sessionId: sessionIds.current[target],
        message: text,
        channel: role === 'phone' ? 'phone-agent' : 'digital-web',
        agentRole: role,
        language,
      });
      if (revision === inputRevision.current) setInput('');
      sessionIds.current[target] = res.sessionId;
      setTranscripts(old => ({ ...old, [target]: res.session.messages }));
      if (avataiVideoMode && res.assistantMessage) {
        if (live.status?.speech) void live.speak(res.assistantMessage.text);
      }
      onDataMutated();
      return true;
    } catch (error) {
      setSendError(error instanceof Error && error.message.startsWith('本机记录未保存')
        ? error.message : '无法确认处理结果，请先核对本机记录。');
      return false;
    } finally {
      setLoading(false);
    }
  };

  const handleStripeOffer = async (action: 'discount_50' | 'pause_30d' | 'cancel' | 'reset') => {
    const res = await triggerStripeAction(action, subscription.revision).catch((e: Error) => {
      setActionBanner(e.message);
      return null;
    });
    if (!res) return;
    onDataMutated();
    setActionBanner((res.replay ? '已处理，未重复计费。' : '订阅沙盒已更新。') +
      (res.subscription.discountNote || '标准月费 $49') + (res.receipt ? ' · ' + res.receipt.id : ''));
  };

  const handleSalesAddToCart = async (sku: string, promoCode?: string) => {
    try {
      await addToCart(sku, promoCode);
      setActionBanner('已加入试算购物车 · ' + sku + '。未扣款，未核销优惠。');
      onDataMutated();
    } catch (error) {
      setActionBanner(error instanceof Error ? error.message : '加购失败，请重新询价。');
    }
  };

  const handleSiteSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const revision = searchRevision.current;
    if (await askDigitalAgent(siteSearch.trim(), 'discovery') && revision === searchRevision.current) setSiteSearch('');
  };

  const startPhoneCall = async () => {
    if (loading) return;
    delete sessionIds.current.phone;
    if (await askDigitalAgent('你好，想了解现场服务项目。', 'phone')) setPhoneActive(true);
  };

  const embedSnippet = `<script src="${window.location.origin}/sdk/livex-widget.js" data-tenant="your-brand" data-accent="#0B5FFF"></script>`;

  const copyEmbedCode = async () => {
    try {
      await navigator.clipboard.writeText(embedSnippet);
      setCopiedSdk(true);
      setTimeout(() => setCopiedSdk(false), 1800);
    } catch {
      setSendError('无法访问剪贴板，请手动复制示例代码。');
    }
  };

  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');

  return (
    <div className="space-y-5">
      {/* Select one of six service roles. */}
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-6">
        {SIX_AGENTS.map((ag) => {
          const Icon = ag.icon;
          const active = activeAgent === ag.id;
          return (
            <button
              key={ag.id}
              disabled={loading}
              onClick={() => {
                setActiveAgent(ag.id);
                setSendError('');
                if (ag.id !== activeAgent) live.interrupt();
                if (ag.id !== 'phone') setPhoneActive(false);
              }}
              className={`flex items-start gap-2.5 rounded-2xl border p-3 text-left transition-all cursor-pointer ${
                active
                  ? 'border-[#0B5FFF] bg-[#0B5FFF]/[0.04] shadow-xs'
                  : 'border-slate-200/90 bg-white hover:border-slate-300'
              }`}
            >
              <div
                className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                  active ? 'bg-[#0B5FFF] text-white' : 'bg-slate-100 text-slate-600'
                }`}
              >
                <Icon className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <div className="truncate text-xs font-bold text-slate-900">{ag.label}</div>
                <div className="truncate text-[11px] text-slate-500">{ag.sub}</div>
              </div>
            </button>
          );
        })}
      </div>

      {actionBanner && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {actionBanner}
          </span>
          <button onClick={() => setActionBanner(null)} className="hover:underline cursor-pointer">
            关闭
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left 7 Cols: Context-Adaptive Business Sandbox */}
        <div className="xl:col-span-7 flex flex-col gap-5">
          {/* 1. AI Search + Embeddable 3rd-Party JS Widget SDK Banner */}
          <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900">站内 AI Search 与一行代码 Widget SDK</h2>
                <p className="text-xs text-slate-500">
                  本机按商品和规格查询。示例页使用同源文字挂件，独立站点请在企业工作台配置。
                </p>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href="/demo-host-site.html"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg bg-[#101418] px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  打开本机嵌入示例
                </a>
              </div>
            </div>

            <form onSubmit={handleSiteSearch} className="flex gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  value={siteSearch}
                  onChange={(e) => { searchRevision.current++; setSiteSearch(e.target.value); }}
                  placeholder="试试搜：对比 Wyze Cam v4 和 Pan v3，或输入“退款 500”测试护栏拦截..."
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2.5 pl-10 pr-4 text-xs text-slate-900 outline-none focus:border-[#0B5FFF] focus:bg-white"
                />
              </div>
              <button
                type="submit"
                disabled={loading || !siteSearch.trim()}
                className="rounded-xl bg-[#0B5FFF] px-4 py-2 text-xs font-semibold text-white hover:bg-[#094ED4] cursor-pointer"
              >
                AI 搜索
              </button>
            </form>

            {/* Copyable 1-line Embed Snippet */}
            <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
              <div className="flex items-center gap-2 min-w-0">
                <Code2 className="h-3.5 w-3.5 shrink-0 text-[#0B5FFF]" />
                <code className="truncate text-[11px] text-slate-700">{embedSnippet}</code>
              </div>
              <button
                onClick={copyEmbedCode}
                className="flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                {copiedSdk ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                {copiedSdk ? '已复制' : '复制代码'}
              </button>
            </div>
          </div>

          {/* 2. Phone agent preview OR ChurnControl OR HR/Sales Sandbox */}
          {activeAgent === 'phone' ? (
            <div className="rounded-2xl border border-slate-200/90 bg-[#070B12] p-5 text-white shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className={`h-2.5 w-2.5 rounded-full ${phoneActive ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />
                    <h3 className="text-sm font-bold">Phone Agent · 浏览器热线演练</h3>
                  </div>
                  <p className="mt-1 text-xs text-slate-400">
                    本机 WebRTC 支持语音和打断。电话、预约和转接均为演示，未接入 SIP 线路。
                  </p>
                </div>
                {phoneActive ? (
                  <button
                    onClick={() => {
                      live.disconnect();
                      setPhoneActive(false);
                    }}
                    className="flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-500 cursor-pointer"
                  >
                    <PhoneOff className="h-3.5 w-3.5" />
                    挂断 ({String(Math.floor(callSeconds / 60)).padStart(2, '0')}:
                    {String(callSeconds % 60).padStart(2, '0')})
                  </button>
                ) : (
                  <button
                    disabled={loading}
                    onClick={startPhoneCall}
                    className="flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 cursor-pointer"
                  >
                    <PhoneCall className="h-3.5 w-3.5" />
                    模拟拨通企业热线
                  </button>
                )}
              </div>

              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  onClick={() => askDigitalAgent('我们商场想采购 8 台线下全息大屏，想预约明天演示并看报价', 'phone')}
                  className="rounded-xl border border-white/15 bg-white/8 px-3 py-2 text-xs text-slate-100 hover:bg-white/15 cursor-pointer"
                >
                  模拟来电：咨询全息大屏采购 &amp; 预约演示
                </button>
                <button
                  onClick={() => askDigitalAgent('我想直接转人工高级顾问详谈私有化部署', 'phone')}
                  className="rounded-xl border border-white/15 bg-white/8 px-3 py-2 text-xs text-slate-100 hover:bg-white/15 cursor-pointer"
                >
                  模拟转接，保存本机回访请求
                </button>
                {!avataiVideoMode && <button type="button" onClick={() => setAvataiVideoMode(true)}
                  className="rounded-xl border border-sky-400/40 px-3 py-2 text-xs text-sky-200">
                  打开语音与视频
                </button>}
                <p className="text-xs leading-5 text-slate-300">在对话窗口点击“语音提问”并授权后可直接发言。</p>
              </div>
            </div>
          ) : activeAgent === 'hr' ? (
            <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Briefcase className="h-4 w-4 text-[#0B5FFF]" />
                  <h3 className="text-sm font-bold text-slate-900">员工服务 · 本机草稿</h3>
                </div>
                <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-[#0B5FFF]">
                  样例制度 · 未连接企业审批
                </span>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  onClick={() => askDigitalAgent('帮我查今年还剩几天年假，并直接提交 2 天年假审批', 'hr')}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100 cursor-pointer"
                >
                  查样例年假并保存草稿
                </button>
                <button
                  onClick={() => askDigitalAgent('一线城市差旅住宿报销标准是多少？帮我建一份报销草稿', 'hr')}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100 cursor-pointer"
                >
                  查差旅标准并保存草稿
                </button>
                <button
                  onClick={() => askDigitalAgent('帮我开通公司 VPN 与 Git 内网仓库权限', 'hr')}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100 cursor-pointer"
                >
                  记录 VPN 申请草稿
                </button>
              </div>
              <div className="mt-4 space-y-2">
                {hrRequests.slice(0, 3).map((r) => (
                  <div key={r.id} className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                    <div>
                      <span className="font-semibold text-slate-900">{r.id}</span> · {r.type}
                      <span className="ml-2 text-slate-400">({r.approver})</span>
                    </div>
                    <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                      {r.sample ? '历史样例' : r.status === 'approved' ? '历史记录' : '本机待处理'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            /* ChurnControl + Sales Cart Sandbox */
            <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <CreditCard className="h-4 w-4 text-[#0B5FFF]" />
                    <h3 className="text-sm font-bold text-slate-900">
                      ChurnControl™ 退订挽留 &amp; Sales 促单加购沙盒
                    </h3>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    订阅沙盒 · 加购记录 {cart.length} 条，未计入实收
                  </p>
                </div>
                <button
                  onClick={() => handleStripeOffer('reset')}
                  className="flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  重置订阅
                </button>
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-slate-900">{subscription.planName}</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        subscription.status === 'active'
                          ? 'bg-emerald-100 text-emerald-700'
                          : subscription.status === 'discounted_50'
                          ? 'bg-blue-100 text-blue-700'
                          : subscription.status === 'paused'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-rose-100 text-rose-700'
                      }`}
                    >
                      {subscription.status === 'active'
                        ? '正常生效中'
                        : subscription.status === 'discounted_50'
                        ? '已挽留 · 5折优惠中'
                        : subscription.status === 'paused'
                        ? '已挽留 · 暂停 30 天'
                        : '已取消'}
                    </span>
                  </div>
                  <div className="mt-1 text-xs text-slate-600">
                    当前月费：<span className="font-bold text-slate-900">${subscription.monthlyPrice}/月</span>
                    {subscription.discountNote && (
                      <span className="ml-2 font-medium text-[#0B5FFF]">· {subscription.discountNote}</span>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => askDigitalAgent('每月 $49 太贵了，我要取消订阅', 'retention')}
                    className="flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
                  >
                    <ShieldAlert className="h-3.5 w-3.5" />
                    取消订阅（触发挽留）
                  </button>
                  <button
                    onClick={() => askDigitalAgent('我想下单买 PUMA 跑鞋，现在买有专属立减优惠吗？', 'sales')}
                    className="flex items-center gap-1.5 rounded-xl bg-[#0B5FFF] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#094ED4] cursor-pointer"
                  >
                    <ShoppingCart className="h-3.5 w-3.5" />
                    触发 Sales 促单发券
                  </button>
                </div>
              </div>

              {cart.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-blue-100 bg-blue-50/60 px-3.5 py-2 text-xs text-blue-900">
                  <ShoppingCart className="h-3.5 w-3.5 text-[#0B5FFF]" />
                  <span>最近 AI 促单加购：</span>
                  {cart.slice(0, 2).map((c) => (
                    <span key={c.id} className="rounded-md bg-white px-2 py-0.5 font-medium shadow-2xs">
                      {c.name} · ¥{c.finalPrice} {c.promoCode ? `(${c.promoCode})` : ''}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 3. Local tool activity and sample history */}
          <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Terminal className="h-4 w-4 text-slate-700" />
                <h3 className="text-sm font-bold text-slate-900">本机工具记录与工单</h3>
              </div>
              <span className="text-xs text-slate-500">本机 {tickets.filter(t=>!t.sample).length} 条 · 样例 {tickets.filter(t=>t.sample).length} 条</span>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="rounded-xl border border-slate-200 bg-[#0B1018] p-3.5 text-xs text-slate-200">
                <div className="mb-2 flex items-center justify-between text-[11px] text-slate-400">
                  <span>最近一次本机操作</span>
                  {lastAssistant?.latencyMs && <span className="text-emerald-400">{lastAssistant.latencyMs}ms</span>}
                </div>
                {lastAssistant?.toolCalls && lastAssistant.toolCalls.length > 0 ? (
                  <div className="space-y-2">
                    {lastAssistant.toolCalls.map((tc, i) => (
                      <div key={i} className="rounded-lg bg-white/5 p-2 font-mono text-[11px]">
                        <div className="font-semibold text-sky-300">{tc.tool}()</div>
                        <div className="mt-1 truncate text-slate-400">out: {JSON.stringify(tc.output)}</div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-slate-400">
                    选择一个角色查看本机操作。真实联调和外部回执请在企业工作台核对。
                  </div>
                )}
              </div>

              <div className="space-y-2">
                {tickets.slice(0, 3).map((t) => (
                  <div
                    key={t.id}
                    className="flex items-start justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                        <Ticket className="h-3.5 w-3.5 text-[#0B5FFF] shrink-0" />
                        <span>{t.id}</span>
                        <span className="truncate font-normal text-slate-600">{t.subject}</span>
                      </div>
                      <div className="mt-1 text-[11px] text-slate-400">
                        {t.channel} · {t.resolvedBy}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                        t.status === 'solved' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {t.sample ? '历史样例' : t.status === 'solved' ? '已解决' : '待处理'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Embedded service panel */}
        <div className="xl:col-span-5">
          <div className="flex h-full min-h-[640px] flex-col overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm">
            <div className="flex items-center justify-between border-b border-slate-200 bg-[#101418] px-4 py-3 text-white">
              <div className="flex items-center gap-2.5">
                <div className="relative">
                  <img
                    src={activeAvatar.image}
                    alt={activeAvatar.name}
                    className="h-9 w-9 rounded-full object-cover object-top ring-2 ring-sky-400/70"
                  />
                  <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#101418] bg-emerald-400" />
                </div>
                <div>
                  <div className="text-sm font-semibold">Concourse 访客助手 ({activeAvatar.name.split(' · ')[0]})</div>
                  <div className="text-[11px] text-slate-400">{activeAvatar.provider}</div>
                </div>
              </div>
              <button
                onClick={() => {
                  if (avataiVideoMode) live.disconnect();
                  setAvataiVideoMode((v) => !v);
                }}
                className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium cursor-pointer ${
                  avataiVideoMode ? 'bg-[#0B5FFF] text-white' : 'bg-white/10 text-slate-300'
                }`}
              >
                {avataiVideoMode ? <Video className="h-3.5 w-3.5" /> : <MessageSquare className="h-3.5 w-3.5" />}
                {avataiVideoMode ? '语音与视频' : '纯文字模式'}
              </button>
            </div>

            {avataiVideoMode && (
              <div className="relative h-64 w-full overflow-hidden bg-[#05070A]">
                <img src={activeAvatar.image} alt="静态形象" className="h-full w-full object-cover object-[50%_18%]" />
                <video ref={live.video} muted playsInline autoPlay aria-label="实时数字人"
                  className={'absolute inset-0 h-full w-full bg-black object-contain ' + (live.mode === 'video' ? 'opacity-100' : 'opacity-0')} />
                <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/90 via-black/45 to-transparent px-4 py-2.5 text-white">
                  <span className="flex items-center gap-1.5 text-xs font-medium">
                    <span className="h-2 w-2 rounded-full bg-emerald-400" />
                    {mediaLabel(live)} · {speaking ? '播报中' : '对话'}
                  </span>
                  <div className="flex h-4 items-center gap-0.5">
                    {[0, 1, 2, 3].map((i) => (
                      <span
                        key={i}
                        className={`w-1 rounded-full bg-sky-400 ${speaking ? 'wave-bar h-3.5' : 'h-1 opacity-40'}`}
                        style={{ animationDelay: `${i * 0.14}s` }}
                      />
                    ))}
                  </div>
                </div>
              </div>
            )}

            {avataiVideoMode && <LiveControls live={live} dark />}
            {/* Quick Starter for Currently Selected Agent */}
            <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-3.5 py-2">
              <span className="text-[11px] font-medium text-slate-500">
                当前角色：<strong className="text-slate-800">{SIX_AGENTS.find((a) => a.id === activeAgent)?.label}</strong>
              </span>
              <button
                onClick={() => {
                  const s = SIX_AGENTS.find((a) => a.id === activeAgent)?.starter;
                  if (s) askDigitalAgent(s, activeAgent);
                }}
                className="flex items-center gap-1 rounded-md bg-white px-2 py-1 text-[11px] font-semibold text-[#0B5FFF] border border-blue-100 hover:bg-blue-50 cursor-pointer"
              >
                <Sparkles className="h-3 w-3" />
                一键测试该 Agent
              </button>
            </div>

            <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto bg-[#F8FAFC] p-4 max-h-[340px]">
              {messages.map((m) => (
                <div key={m.id} className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}>
                  <div
                    className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                      m.role === 'user'
                        ? 'bg-[#0B5FFF] text-white'
                        : 'border border-slate-200 bg-white text-slate-800 shadow-xs'
                    }`}
                  >
                    <div>{renderRichText(m.uiPayload?.type === 'troubleshoot' ? m.uiPayload.caption || m.text : m.text)}</div>

                    {m.originalRedacted && (
                      <div className="mt-1.5 inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                        <ShieldCheck className="h-3 w-3" />
                        敏感信息已自动脱敏
                      </div>
                    )}

                    {/* Retention Interactive Offers */}
                    {m.uiPayload?.type === 'retention_offer' && (
                      <div className="mt-3 flex flex-col gap-1.5 border-t border-slate-100 pt-2.5">
                        <button
                          onClick={() => handleStripeOffer('discount_50')}
                          className="rounded-lg bg-[#0B5FFF] px-3 py-2 text-left text-xs font-semibold text-white hover:bg-[#094ED4] cursor-pointer"
                        >
                          接受 5 折续费（$24.5/月 × 3个月 · 即时生效）
                        </button>
                        <button
                          onClick={() => handleStripeOffer('pause_30d')}
                          className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-left text-xs font-medium text-slate-800 hover:bg-slate-100 cursor-pointer"
                        >
                          免费暂停订阅 30 天（保留云录像）
                        </button>
                        <button
                          onClick={() => handleStripeOffer('cancel')}
                          className="px-2 py-1 text-left text-[11px] text-slate-400 hover:text-rose-600 cursor-pointer"
                        >
                          仍要继续取消订阅
                        </button>
                      </div>
                    )}

                    {/* Sales Offer One-Click Add-to-Cart Cards */}
                    {m.uiPayload?.type === 'sales_offer' && m.uiPayload.items && (
                      <div className="mt-3 space-y-2 border-t border-slate-100 pt-2.5">
                        {m.uiPayload.items.map((item) => (
                          <div key={item.sku} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 p-2">
                            <div className="min-w-0">
                              <div className="truncate text-[11px] font-bold text-slate-900">{item.name}</div>
                              <div className="text-[10px] text-emerald-700">
                                试算 ¥{item.price - (m.uiPayload?.discountYuan || 0)} · 手机结算时复核
                              </div>
                            </div>
                            <button
                              onClick={() => handleSalesAddToCart(item.sku, m.uiPayload?.promoCode)}
                              className="shrink-0 rounded-lg bg-[#0B5FFF] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#094ED4] cursor-pointer"
                            >
                              试算加购
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Phone Booking Confirmation Card */}
                    {m.uiPayload?.type === 'phone_booking' && m.uiPayload.booking && (
                      <div className="mt-2.5 rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-[11px] text-emerald-900">
                        <div className="font-bold">预约意向 · 本机记录 {m.uiPayload.ticket?.id}</div>
                        <div className="mt-0.5">时段待确认，尚未占用排班</div>
                        <div className="text-emerald-700">未发送短信</div>
                      </div>
                    )}

                    {/* Support Troubleshoot Steps */}
                    {m.uiPayload?.type === 'troubleshoot' && m.uiPayload.steps && (
                      <div className="mt-2.5 space-y-1.5 border-t border-slate-100 pt-2.5">
                        {m.uiPayload.steps.map((s, idx) => (
                          <div key={idx} className="flex items-start gap-1.5 text-[11px] text-slate-700">
                            <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-blue-50 text-[10px] font-bold text-[#0B5FFF]">
                              {idx + 1}
                            </span>
                            <span>{s}</span>
                          </div>
                        ))}
                        <button
                          onClick={() => askDigitalAgent('试过了还是连不上，请帮我建一个本机售后工单', 'support')}
                          className="mt-1.5 w-full rounded-lg border border-amber-200 bg-amber-50 py-1.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-100 cursor-pointer"
                        >
                          仍未解决？创建本机售后工单
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {loading && <div className="text-xs text-slate-400">Concourse 助手 正在调用业务工具...</div>}
            </div>

            {sendError && <p role="alert" className="bg-amber-50 px-4 py-2 text-sm text-amber-900">{sendError}</p>}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!input.trim()) return;
                const t = input.trim();
                void askDigitalAgent(t, undefined, inputRevision.current);
              }}
              className="flex items-center gap-2 border-t border-slate-200 bg-white p-3"
            >
              <input
                value={input}
                onChange={(e) => { inputRevision.current++; setInput(e.target.value); }}
                placeholder="输入问题，请勿提供私人信息"
                className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 outline-none focus:border-[#0B5FFF] focus:bg-white"
              />
              <button
                type="submit"
                disabled={loading || !input.trim()}
                className="flex h-8 items-center gap-1 rounded-xl bg-[#0B5FFF] px-3 text-xs font-semibold text-white disabled:opacity-40 cursor-pointer"
              >
                <Send className="h-3.5 w-3.5" />
                发送
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
};
