import { cutOf } from '../lib/outerwear';
import {useFieldGuide} from './OfflineGuide';
import { Presence } from './Presence';
import { TryOn } from './TryOn';
import { Spaces } from './Spaces';
import { Moments } from './Moments';
import { partnerTitle, quickPhrase, type PartnerLanguage } from '../lib/interpreter';
import { TranslatePanel, type ConversationControl } from './TranslatePanel';
import { publicAddress } from '../lib/entry';
import { ShopPanel } from './ShopPanel';
import type { Picked } from '../lib/shop';
import React, { useEffect, useRef, useState } from 'react';
import {
  Volume2,
  VolumeX,
  ShoppingBag,
  Send,
  Camera,
  Languages,
  Armchair,
  Glasses,
  MapPin,
  Package,
  Smartphone,
  ShieldCheck,
  Monitor,
  Cylinder,
  Tablet,
  Hand,
  Cpu,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { request, watchVisit } from '../lib/visit';
import { useLiveMedia } from '../lib/liveMedia';
import { LiveControls, mediaLabel } from './LiveControls';
import { renderRichText } from '../lib/format';
import { GateEntry } from './GateEntry';
import { SizeGuide } from './SizeGuide';
import { RoutePanel } from './RoutePanel';
import {ExpertMedia} from './ExpertMedia';
import { TaskCards } from './TaskCards';
import { RouteUpdate } from './RouteUpdate';
import type {
  AvatarProfile,
  LiveSession,
  ChatMessage,
  LanguageCode,
  PromptSuggestion,
  Venue,
} from '../types';

interface Props {
  fixedDevice?: HardwareForm;
  guideName?:string;
  mapRevision?:number;
  checkoutEnabled?: boolean;
  venueName?:string;
  welcome?:string;
  configuredPrompts?: {label:string;text:string}[];
  catalogEnabled?: boolean;
  generation?: number;
  publicQuestions?: PromptSuggestion[];
  venues: Venue[];
  activeAvatar: AvatarProfile;
  language: LanguageCode;
  onDataMutated?: () => void;
  onOpenAvatarStudio?: () => void;
}

const tools = [
  { id: 'map', label: '导航', icon: MapPin },
  { id: 'inventory', label: '门店选购', icon: Package },
  { id: 'try', label: '虚拟试戴', icon: Glasses },
  { id: 'spaces', label: '空间搭配', icon: Armchair },
  { id: 'moments', label: '旅途留影', icon: Camera },
  { id: 'translate', label: '中英互译', icon: Languages },
  { id: 'cart', label: '购物车', icon: ShoppingBag },
] as const;
type Tool = (typeof tools)[number]['id'] | 'qr';
type HardwareForm = 'halo' | 'gateway' | 'portal';

const QUICK_PROMPTS: Record<LanguageCode, { label: string; text: string }[]> = {
  'zh-CN': [
    { label: 'B12 路线 + 42 码库存', text: 'B12 登机口怎么走，顺便查 PUMA 42码' },
    { label: 'B12 登机口怎么走', text: '请问 B12 登机口怎么走？要走多久？' },
    { label: '查 PUMA 42 码库存', text: 'PUMA 跑鞋 42 码店里现在有货吗？帮我对比下款式' },
    { label: '附近星巴克在哪', text: '星巴克在哪里？帮我规划一下路线' },
    { label: '扫码发到手机', text: '把路线和对话发到我手机上' },
  ],
  'en-US': [
    { label: 'Directions to Gate B12', text: 'How do I get to Gate B12 from here?' },
    { label: 'PUMA Size 42 Stock', text: 'Do you have PUMA running shoes in size 42 in stock?' },
    { label: 'Find Starbucks Reserve', text: 'Where is the nearest Starbucks?' },
    { label: 'Send to my phone', text: 'Send this route to my phone via QR handoff' },
  ],
  'ja-JP': [
    { label: 'B12ゲート案内', text: 'B12ゲートへの行き方を教えてください' },
    { label: 'PUMA在庫確認', text: 'PUMAランニングシューズ42サイズの在庫はありますか？' },
    { label: 'スターバックスの場所', text: '一番近いスターバックスはどこですか？' },
    { label: 'スマホに引き継ぐ', text: 'QRコードでスマホに送ってください' },
  ],
  'es-ES': [
    { label: 'Ruta a Puerta B12', text: '¿Cómo llego a la puerta B12?' },
    { label: 'Stock PUMA talla 42', text: '¿Tienen zapatillas PUMA talla 42 en stock?' },
    { label: 'Buscar Starbucks', text: '¿Dónde está Starbucks?' },
    { label: 'Enviar al móvil', text: 'Envíame esta ruta al teléfono con QR' },
  ],
};

export function PhysicalKioskView(props: Props) {
  const [epoch, setEpoch] = useState(0);
  // A device profile belongs to the terminal and survives visitor resets.
  const [hardware, setHardware] = useState<HardwareForm>(() => {
    const device = props.fixedDevice || new URLSearchParams(location.search).get('device');
    return device === 'gateway' || device === 'portal' ? device : 'halo';
  });
  const guide=useFieldGuide(props.generation,props.mapRevision);
  if(guide.offline)return guide.view;
  return <Screen key={epoch} {...props} retire={guide.retire} hardware={hardware} setHardware={setHardware} reset={() => setEpoch(n => n + 1)} />;
}

function Screen({retire,guideName,fixedDevice, generation, venueName, welcome, configuredPrompts, catalogEnabled = true, checkoutEnabled = true, venues, activeAvatar, publicQuestions, language, onDataMutated, onOpenAvatarStudio, reset, hardware, setHardware}: Props & {
  retire:(secret:string)=>void;
  reset: () => void;
  hardware: HardwareForm;
  setHardware: (device: HardwareForm) => void;
}) {
  const questions = language === 'zh-CN' ? publicQuestions ?? [] : [];
  // The permanent "生成接力码" action is available beside the tools.
  const prompts = configuredPrompts ?? (questions.length ? QUICK_PROMPTS[language].slice(0, 4) : QUICK_PROMPTS[language]);
  const secret = useRef('');
  const closed = useRef(false);
  const starting = useRef<Promise<string>>();
  const replyEpoch = useRef(0);
  const [session, setSession] = useState<LiveSession>();
  const [handoffUrl, setHandoffUrl] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome-kiosk',
      role: 'assistant',
      text: welcome || (questions.length
        ? '您好，我是 T2 向导。可以问路、查库存，也可以点选下方的手册问题，查看答案和页码。'
        : '您好，我是 T2 向导。可以同时问我怎么去 B12 和 PUMA 42 码还有多少库存。'),
      timestamp: 'LIVE',
    },
  ]);
  const [input, setInput] = useState('');
  const [sizeGuide, openSizeGuide] = useState(false);
  const questionField = useRef<HTMLInputElement>(null);
  const [loading, setLoading] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [picked, setPicked] = useState<Picked>();
  const [rightTab, setRightTab] = useState<Tool>('map');
  const [pairLanguage, setPairLanguage] = useState<PartnerLanguage>('en');
  const conversation = useRef<ConversationControl>(null);
  const [voiceTip, setVoiceTip] = useState<string | null>(null);
  const [caption, setCaption] = useState<{ ask: string; answer: string }>();
  const [interruptFlash, setInterruptFlash] = useState(false);
  const chatScrollRef = useRef<HTMLDivElement>(null);

  const idle = useRef<number>(0);
  const lastTouch = useRef(0);
  const unsubscribe = useRef<() => void>(() => {});
  const live = useLiveMedia({
    getSecret: ensureScreen,
    interpreter: rightTab === 'translate',
    reviewProducts: catalogEnabled && !sizeGuide && !loading && !handoffUrl && rightTab !== 'translate' && rightTab !== 'spaces',
    reviewGates: !input && !loading && !handoffUrl && rightTab !== 'translate' && rightTab !== 'spaces',
    gateVoice: voiceEnabled && (language === 'zh-CN' || language === 'en-US')
      ? language === 'en-US' ? 'en' : 'zh'
      : undefined,
    onActivity: activity,
    onInterrupt: () => { replyEpoch.current++; setVoiceTip('已停止上一段播报，正在听。'); },
    onText: (text, lang) => { void handleAsk(text, false, lang === 'en' ? 'en-US' : 'zh-CN'); },
  });
  const speaking = live.speaking;
  const listening = live.hearing;

  function editDraft(text: string, kind: 'gate' | 'size' | 'item') {
    const field = questionField.current;
    if (!field || field.value || closed.current) return;
    activity();
    setInput(text);
    setVoiceTip(kind === 'gate' ? '请核对门号的字母和数字，再发送。'
      : kind === 'size' ? '请按商品标签核对完整尺码，再发送。' : null);
    field.focus();
    // Only select text the visitor explicitly copied. No guessed replacement.
    // Do not change the caret after a keystroke, a tab change or a reset.
    const disputed = kind === 'gate' ? /[a-z] ?[0-9零〇一幺二三四五六七八九]{1,4}/gi
      : kind === 'size' ? /(?<![a-z0-9])(?:[0-9一二两三四五六七八九儿耳尔而似式衫散山伞自][，、, ]*)?[xsml]{1,5}(?=\s*(?:码|号|马|的|有货|库存|胸|衣|袖))/gi
      : null;
    const found = disputed && Array.from(text.matchAll(disputed));
    if (found?.length !== 1) return;
    const start = found[0].index!;
    requestAnimationFrame(() => {
      if (questionField.current === field && document.activeElement === field &&
          !closed.current && field.value === text && field.selectionStart === text.length &&
          field.selectionEnd === text.length)
        field.setSelectionRange(start, start + found[0][0].length);
    });
  }

  function detach() {
    if (closed.current) return;
    closed.current = true;
    window.clearTimeout(idle.current);
    unsubscribe.current();
    replyEpoch.current++;
    live.disconnect();
    if (secret.current) retire(secret.current);
  }
  function finish() {
    if (closed.current) return;
    detach();
    reset();
  }
  function activity() {
    window.clearTimeout(idle.current);
    if (secret.current && Date.now() - lastTouch.current >= 2000) {
      lastTouch.current = Date.now();
      void request('touch', secret.current, {}).catch(() => {});
    }
    idle.current = window.setTimeout(finish, 45000);
  }
  function sync(next: LiveSession | null) {
    if (closed.current) return;
    if (!next) { secret.current = ''; finish(); return; }
    setSession(next);
    if (next.messages.length) setMessages(next.messages);
  }
  async function ensureScreen(): Promise<string> {
    if (secret.current) return secret.current;
    if (!starting.current) {
      starting.current = request('start', undefined, {generation}).then(data => {
        if (closed.current) {
          if(data.secret)retire(data.secret);
          return '';
        }
        secret.current = data.secret!;
        unsubscribe.current = watchVisit(secret.current, sync);
        return secret.current;
      }).finally(() => { starting.current = undefined; });
    }
    return starting.current;
  }

  useEffect(() => {
    closed.current = false;
    window.addEventListener('pagehide', finish);
    return () => { window.removeEventListener('pagehide', finish); detach(); };
  }, []);
  useEffect(() => {
    chatScrollRef.current?.scrollTo({ top: chatScrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages.length, loading]);

  function choose(value: Picked) {
    live.clearProposal();
    setPicked(value);
    setCaption(undefined);
    if (catalogEnabled) setRightTab('inventory');
  }
  function switchTool(tool: Tool) {
    replyEpoch.current++;
    live.interrupt();
    setInput('');
    setVoiceTip(null);
    setCaption(undefined);
    if (tool !== 'translate') setPairLanguage('en');
    setRightTab(tool);
  }

  const handleDuplexInterrupt = () => {
    replyEpoch.current++;
    live.interrupt();
    setInterruptFlash(true);
    setTimeout(() => setInterruptFlash(false), 1200);
    setVoiceTip('已停止播报，可直接输入新问题。');
  };

  const handleAsk = async (text: string, direct = false, responseLanguage = language) => {
    if (closed.current || !text.trim() || loading) return;
    if (!direct && (rightTab === 'translate' || rightTab === 'spaces') && conversation.current) {
      activity();
      setVoiceTip(null);
      conversation.current.say(text);
      return;
    }
    activity();
    if (/发到.*手机|手机上看|二维码|扫码|带走|handoff|qr|send.*phone|スマホ|móvil/i.test(text)) {
      await openMobileHandoff();
      return;
    }
    const currentReply = ++replyEpoch.current;
    live.interrupt();
    if (voiceEnabled && live.status?.speech && live.mode === 'idle') void live.start();
    setLoading(true);
    setVoiceTip(null);
    try {
      const key = await ensureScreen();
      if (!key || closed.current) return;
      const data = await request('chat', key, { message: text, language: responseLanguage });
      if (closed.current) return;
      sync(data.session);
      const last = data.session.messages.at(-1);
      // An earlier selection survives a clarification. Do not present it
      // as the answer, or infer a map change from “咖啡” in a product name.
      const product = data.task && !data.task.inventory ? undefined : data.session.activeProducts[0];
      if (product) setPicked({ sku: product.sku, size: data.session.selectedSize || '' });
      const routed = data.task?.routed ?? /怎么去|去|路线|登机口|导航|coffee|咖啡|b12|无障碍|电梯|gate/i.test(text);
      if (data.session.activeRouteId && (data.session.activeRouteId !== session?.activeRouteId || routed)) setRightTab('map');
      else if (catalogEnabled && product && cutOf(product) &&
          /棉服|试穿|外套|夹克|冬装|冬季|防风衣|换成|[SML]\s*码|coat|jacket|puffer|winter|try on/i.test(text)) {
        setRightTab('try');
      }
      else if (catalogEnabled && product && (data.task?.inventory || /有货|库存|码|puma|跑鞋|wyze|stock|size/i.test(text))) setRightTab('inventory');
      if (voiceEnabled && currentReply === replyEpoch.current && last?.role === 'assistant' &&
          ['zh-CN', 'en-US'].includes(responseLanguage)) {
        void live.speak(last.text);
      }
      onDataMutated?.();
    } catch (e) { setVoiceTip((e as Error).message); }
    finally { setLoading(false); }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || handoffUrl || !input.trim()) return;
    const text = input.trim();
    setInput('');
    handleAsk(text);
  };

  const openMobileHandoff = async () => {
    if (loading || closed.current) return;
    setLoading(true);
    activity();
    try {
      const key = await ensureScreen();
      if (!key || closed.current) return;
      const { code } = await request<{code: string}>('issue', key, {});
      if (closed.current) return;
      setHandoffUrl(publicAddress + '#claim=' + code);
      live.interrupt();
      setCaption(undefined);
      setRightTab('qr');
    } catch (e) { setVoiceTip((e as Error).message); }
    finally { setLoading(false); }
  };
  const localTool = rightTab === 'translate' || rightTab === 'spaces';
  const lastAssistantMsg = localTool ? undefined : [...messages].reverse().find((m) => m.role === 'assistant');
  const shortcuts = rightTab === 'translate' ? ['电梯在哪里？', quickPhrase[pairLanguage]] :
    rightTab === 'spaces' ? ['椅子往右移', '打开夜景', '恢复上一步'] : [];

  return (
    <div data-hardware={hardware} onPointerDown={activity} onKeyDown={activity} className="grid grid-cols-1 gap-6 xl:grid-cols-12">
      {/* Left 7 Cols: Physical AI Hardware Totem / Hologram Viewport */}
      <div className="min-w-0 xl:col-span-7 flex flex-col gap-4">
        {/* Form Factor & Open-Source Engine Selector Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white px-4 py-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-slate-500">终端形态</span>
            <div className="flex max-w-full rounded-xl bg-slate-100 p-1">
              {[
                { id: 'halo' as const, label: 'Halo 全息舱', icon: Cylinder },
                { id: 'gateway' as const, label: 'Gateway 7ft', icon: Monitor },
                { id: 'portal' as const, label: 'Portal 32"', icon: Tablet },
              ].filter(item => !fixedDevice || item.id === fixedDevice).map((item) => {
                const Icon = item.icon;
                const active = hardware === item.id;
                return (
                  <button
                    key={item.id}
                    aria-pressed={active}
                    disabled={!!fixedDevice} onClick={() => setHardware(item.id)}
                    className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-all cursor-pointer ${
                      active ? 'bg-white text-[#101418] shadow-xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {rightTab === 'map' && <Presence canStart={!session && !loading && !input && !sizeGuide}
              onWake={async()=>{
                await ensureScreen();
                if(closed.current)return;
                activity();
                setVoiceTip('欢迎，请选择问题或输入需求。相机仅用于本次感应。');
              }} onLeave={finish} />}
            <button onClick={finish} className="rounded-lg border border-slate-200 px-3 py-2 text-xs">结束并清屏</button>
            {onOpenAvatarStudio && <button
              onClick={onOpenAvatarStudio}
              className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <Cpu className="h-3.5 w-3.5 text-[#0B5FFF]" />
              切换形象
            </button>}
            <button
              onClick={() => {
                if (voiceEnabled) { replyEpoch.current++; live.interrupt(); }
                setVoiceEnabled((v) => !v);
              }}
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                voiceEnabled
                  ? 'border-[#0B5FFF]/30 bg-[#0B5FFF]/5 text-[#0B5FFF]'
                  : 'border-slate-200 bg-white text-slate-500'
              }`}
            >
              {voiceEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
              {voiceEnabled ? '播报开' : '已静音'}
            </button>
          </div>
        </div>

        {/* Optical-Black Kiosk Hardware Frame */}
        <div
          className={`relative overflow-hidden bg-[#05070A] text-white transition-all duration-300 ${
            hardware === 'halo'
              ? 'rounded-[32px] border-[6px] border-[#1A2230] shadow-[0_24px_60px_-20px_rgba(5,7,10,0.65)]'
              : hardware === 'gateway'
              ? 'rounded-2xl border-[8px] border-[#11161F] shadow-xl'
              : 'rounded-3xl border-[10px] border-[#1E242E] shadow-lg'
          }`}
        >
          {hardware === 'halo' && (
            <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
              <div className="animate-holo-sweep h-28 w-full bg-gradient-to-b from-transparent via-sky-400/10 to-transparent" />
              <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-sky-400/50 to-transparent" />
              <div className="absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-sky-400/40 to-transparent" />
            </div>
          )}

          {/* Top Telemetry Strip */}
          <div className="relative z-20 flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#070A10]/85 px-5 py-3 backdrop-blur-md">
            <div className="flex items-center gap-2">
              <span className="flex h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#34D399]" />
              <span className="text-xs font-semibold tracking-tight text-white">
                {venueName || 'T2 · 场馆助手'}
              </span>
              <span className="rounded-md bg-white/8 px-2 py-0.5 text-[10px] text-sky-300">
                {mediaLabel(live)}
              </span>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-slate-300">
              <span>{live.mic ? '麦克风已开启' : '麦克风已关闭'}</span>
            </div>
          </div>

          {/* Main Split Stage */}
          <div className="kiosk-stage grid grid-cols-1 md:grid-cols-12">
            {/* Avatar Portrait Stage */}
            <div className="relative md:col-span-5 flex flex-col justify-end overflow-hidden bg-[#05070A] min-h-[320px] md:min-h-[440px]">
              <div
                className={`pointer-events-none absolute inset-0 transition-opacity duration-500 ${
                  speaking ? 'opacity-100' : 'opacity-45'
                }`}
                style={{
                  background:
                    'radial-gradient(circle at 50% 38%, rgba(11, 95, 255, 0.22), transparent 64%)',
                }}
              />

              <img src={activeAvatar.image} alt={activeAvatar.name}
                className="absolute inset-0 h-full w-full object-cover object-top select-none" />
              <video ref={live.video} muted playsInline autoPlay aria-label="实时数字人"
                className={'absolute inset-0 h-full w-full bg-black object-cover object-[50%_18%] ' + (live.mode === 'video' ? 'opacity-100' : 'opacity-0')} />

              {/* Duplex Interrupt Floating Action when Speaking */}
              {speaking && (
                <button
                  onClick={handleDuplexInterrupt}
                  className="absolute left-3 top-3 z-20 flex items-center gap-1.5 rounded-full border border-rose-400/50 bg-rose-500/85 px-3 py-1.5 text-[11px] font-semibold text-white shadow-lg backdrop-blur-sm hover:bg-rose-500 cursor-pointer"
                >
                  <Hand className="h-3.5 w-3.5" />
                  立即打断
                </button>
              )}

              {interruptFlash && (
                <div className="absolute inset-x-3 top-3 z-20 rounded-xl bg-amber-500/90 px-3 py-1.5 text-center text-[11px] font-semibold text-black">
                  已停止播报
                </div>
              )}

              {/* Bottom Speech Waveform & Status Overlay */}
              <div className="absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-[#05070A] via-[#05070A]/88 to-transparent p-4 pt-12">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-white">{live.mode === 'video' ? (guideName?guideName+' · '+activeAvatar.name:venueName?activeAvatar.name:'小岚 · T2 向导') : activeAvatar.name}</div>
                    <div className="truncate text-[11px] text-slate-400">
                      {loading
                        ? '正在查询…'
                        : speaking
                        ? 'MeloTTS · 播报中'
                        : live.mode === 'video' ? (live.engine?.id === 'lam_audio' ? 'LAM · 原创向导' : 'LiteAvatar 官方示例') : '静态形象'}
                    </div>
                  </div>
                  <div className="flex h-6 shrink-0 items-center gap-1">
                    {[0, 1, 2, 3, 4].map((i) => (
                      <span
                        key={i}
                        className={`w-1 rounded-full bg-sky-400 transition-all ${
                          speaking || listening ? 'wave-bar h-5' : 'h-1.5 opacity-40'
                        }`}
                        style={{ animationDelay: `${i * 0.12}s` }}
                      />
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Interactive Kiosk Dialog */}
            <div className="min-w-0 md:col-span-7 flex flex-col border-t md:border-t-0 md:border-l border-white/10 bg-[#0A0F17]">
              <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-white/10 px-4 py-3 text-xs">
                <span className="font-semibold text-white">{rightTab === 'translate' ? '双语字幕' : rightTab === 'spaces' ? '空间对话' : '旅客问答'}</span>
                {rightTab === 'map' && venues.some(v => v.type === 'gate') && (
                  <GateEntry mic={live.mic} english={language === 'en-US'} disabled={loading || !!input || !!handoffUrl}
                    onOpen={() => {
                      activity();
                      replyEpoch.current++;
                      live.stopMic();
                      live.interrupt();
                      setVoiceTip(null);
                    }}
                    onQuery={code => void handleAsk(language === 'en-US' ? 'How do I get to Gate ' + code + '?' : code + ' 登机口怎么走', true)} />
                )}
                <span className="text-slate-400">{live.hearing ? '正在听…' : rightTab==='translate' ? '中文 / '+partnerTitle[pairLanguage] : '中文 / English'}</span>
              </div>

              <div
                ref={chatScrollRef}
                className="kiosk-dialog flex-1 space-y-3 overflow-y-auto p-4 max-h-[300px] md:max-h-[320px]"
              >
                {localTool && <div className="space-y-3 text-[13px] leading-relaxed text-white" aria-live="polite">
                  {caption?.ask && <p className="ml-auto w-fit max-w-[95%] rounded-2xl bg-blue-600 px-3.5 py-2.5">{caption.ask}</p>}
                  <p className="w-fit max-w-[95%] rounded-2xl border border-white/10 bg-white/[.06] px-3.5 py-2.5">
                    {caption?.answer || (rightTab === 'translate' ? '先选择语种，再说出或输入一句话。' : '告诉我想怎样布置休息室。可以换椅子、调灯光或撤销。')}
                  </p>
                </div>}
                {!localTool && messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[95%] whitespace-pre-line break-words rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed ${
                        msg.role === 'user'
                          ? 'bg-[#0B5FFF] text-white'
                          : 'border border-white/10 bg-white/[0.06] text-slate-100'
                      }`}
                    >
                      {renderRichText(msg.text)}
                      {msg.ragHits?.[0]?.media&& <ExpertMedia hit={msg.ragHits[0]} secret={secret.current}/>}
                      {msg.originalRedacted && (
                        <div className="mt-1.5 inline-flex items-center gap-1 rounded-md bg-amber-500/20 px-2 py-0.5 text-[10px] text-amber-200">
                          <ShieldCheck className="h-3 w-3" />
                          PII 隐私护栏已自动脱敏
                        </div>
                      )}
                    </div>
                    {msg.toolCalls && msg.toolCalls.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1.5 px-1">
                        {msg.toolCalls.map((tc, idx) => (
                          <span
                            key={idx}
                            className="rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10px] text-emerald-300"
                          >
                            Tool: {tc.tool} ({tc.durationMs}ms)
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
                {loading && (
                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <span className="h-2 w-2 animate-ping rounded-full bg-sky-400" />
                    正在查询…
                  </div>
                )}
              </div>

              {session && !localTool && <RouteUpdate session={session} dark />}
              <div className="flex flex-wrap gap-1.5 border-t border-white/10 px-4 py-2.5">
                {!localTool && session?.confirmTarget === 'b12' && <>
                  <button type="button" disabled={loading}
                    className="min-h-11 rounded-lg border border-sky-300/50 bg-sky-400/10 px-3 py-2 text-sm font-medium text-sky-100 disabled:opacity-60"
                    onClick={() => {
                      activity();
                      live.interrupt();
                      questionField.current?.focus();
                    }}>补充字母</button>
                  <button type="button" disabled={loading}
                    className="min-h-11 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-60"
                    onClick={() => void handleAsk('B12 登机口怎么走', true)}>确认去 B12</button>
                </>}
                {(lastAssistantMsg?.suggestion ? [lastAssistantMsg.suggestion] : lastAssistantMsg?.options)?.map(({ question, label }) => (
                  <button key={question} type="button" disabled={loading}
                    className="min-h-11 rounded-lg bg-teal-700 px-3 py-2 text-sm font-medium text-white disabled:opacity-60"
                    onClick={() => void handleAsk(question, true)}>{label}</button>
                ))}
                {!localTool && questions.map(item => (
                  <button key={item.label} type="button" title={item.text} disabled={loading}
                    className="min-h-9 rounded-lg border border-teal-300/25 bg-teal-400/10 px-2.5 py-1 text-xs text-teal-100 hover:bg-teal-400/20 disabled:opacity-60 cursor-pointer"
                    onClick={() => void handleAsk(item.text, true)}>
                    手册 · {item.label}
                  </button>
                ))}
                {(localTool ? shortcuts.map(text => ({ label: text, text })) : prompts).map((item) => (
                  <button
                    key={item.label}
                    onClick={() => handleAsk(item.text, !localTool)}
                    className="min-h-9 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs text-slate-300 hover:border-white/25 hover:bg-white/10 hover:text-white cursor-pointer"
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {live.gateDraft && (
                <section aria-label="核对门号" className="flex shrink-0 flex-wrap items-center gap-2 border-t border-amber-200/20 bg-[#211f1b] px-3 py-2 text-sm">
                  <div className="min-w-0 flex-1 basis-36" role="status">
                    <p className="text-xs text-amber-200">识别有分歧 · 未发送</p>
                    <p className="mt-1 break-words">{live.gateDraft.text}</p>
                  </div>
                  <button type="button" className="min-h-11 rounded-lg bg-amber-100 px-3 font-medium text-slate-950 hover:bg-amber-50"
                    onClick={() => {
                      if (input || questionField.current?.value) return;
                      const text = live.takeGateDraft();
                      if (!text) return;
                      editDraft(text, 'gate');
                    }}>关麦并编辑</button>
                  <button type="button" className="min-h-11 px-2 text-amber-50" onClick={live.clearProposal}>取消</button>
                </section>
              )}
              {live.proposal && (
                <section aria-label="核对商品" className="shrink-0 border-t border-sky-300/25 bg-[#112236] px-3 py-2.5">
                  <div role="status">
                    <p className="text-xs text-sky-200">{live.proposal.sizeCheck
                      ? '请重说完整尺码，或按标签选款。原话尚未发送。'
                      : live.proposal.bySound
                      ? '没找到同名商品。请先选店内同音款，核对后再查询。'
                      : live.proposal.options.length > 1
                      ? '有同音商品，请选出要查的那款'
                      : live.proposal.options.length ? '请核对店内商品名，名称不符可编辑' : '没听清要查什么，请补充商品名和问题'}</p>
                    <p className="mt-1 break-words text-sm font-medium text-white">{live.proposal.text}</p>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                    {live.proposal.options.map(name => (
                      <button key={name} type="button" aria-pressed={live.proposal?.bySound ? live.chosenProduct === name : undefined}
                        onClick={() => live.proposal?.bySound ? live.chooseProduct(name) : live.confirmProduct(name)}
                        className={`min-h-10 max-w-full rounded-lg px-3 font-semibold ${live.chosenProduct === name
                          ? 'bg-sky-100 text-slate-950 ring-2 ring-sky-400'
                          : 'bg-[#0B5FFF] text-white hover:bg-[#094ED4]'}`}>
                        {live.proposal?.bySound ? '选' : '查'}{name}
                      </button>
                    ))}
                    {live.proposal.sizeCheck && catalogEnabled && !input && (
                      <button type="button" className="min-h-11 rounded-lg bg-sky-100 px-3 font-semibold text-slate-950 hover:bg-sky-200" onClick={() => {
                        if (input || questionField.current?.value || !live.takeProductDraft()) return;
                        activity();
                        // Close the active tool, including any camera, before
                        // showing a manual lookup. Don't carry the ASR draft over.
                        switchTool('map');
                        openSizeGuide(true);
                      }}>关麦选款查码</button>
                    )}
                    <button type="button" onClick={() => {
                      if (input || questionField.current?.value) live.clearProposal();
                      else {
                        const draft = live.takeProductDraft();
                        if (!draft) return;
                        editDraft(draft, live.proposal?.sizeCheck ? 'size' : 'item');
                      }
                      questionField.current?.focus();
                    }} className="min-h-10 rounded-lg border border-sky-200/40 px-3 text-sky-100 hover:bg-white/10">
                      {input ? '继续输入' : live.proposal.sizeCheck ? '关麦编辑尺码' : '编辑文字'}
                    </button>
                    <button type="button" onClick={live.clearProposal} className="min-h-10 px-2 text-slate-200 hover:text-white">取消</button>
                  </div>
                  {live.proposal.bySound && (
                    <div className="mt-2 flex items-center gap-2 border-t border-sky-200/20 pt-2 text-sm">
                      {/* Keep the actions in place even on a second tap. All names have the same length. */}
                      <div role="status" className="min-w-0 flex-1 text-sky-100">
                        <p className="break-all">听到「{live.proposal.matched}」</p>
                        <p className="grid break-all">
                          <span aria-hidden="true" className="invisible col-start-1 row-start-1">将查「{live.proposal.matched}」</span>
                          <strong className="col-start-1 row-start-1 text-white">
                            {live.chosenProduct ? `将查「${live.chosenProduct}」` : '尚未选择'}
                          </strong>
                        </p>
                      </div>
                      <button type="button" disabled={!live.chosenProduct}
                        onClick={() => live.chosenProduct && live.confirmProduct(live.chosenProduct)}
                        className="min-h-11 shrink-0 rounded-lg bg-[#0B5FFF] px-3 font-semibold text-white hover:bg-[#094ED4] disabled:cursor-default disabled:bg-slate-700 disabled:text-slate-300">
                        确认查询
                      </button>
                    </div>
                  )}
                </section>
              )}
              {catalogEnabled && sizeGuide && (
                <SizeGuide getKey={ensureScreen} onClose={() => {
                  openSizeGuide(false);
                  requestAnimationFrame(() => {
                    if (!document.hidden && !closed.current && document.activeElement === document.body)
                      questionField.current?.focus({ preventScroll: true });
                  });
                }} />
              )}
              <form onSubmit={handleSubmit} className="flex items-center gap-2 border-t border-white/10 bg-[#070B12] p-3">
                <input ref={questionField}
                  aria-label="输入问题" autoComplete="off"
                  value={input}
                  onChange={(e) => { live.clearProposal(); setInput(e.target.value); }}
                  placeholder={rightTab === 'translate' ? '输入句子开始翻译' : rightTab === 'spaces' ? '输入空间调整指令' : '输入目的地、商品或手册问题'}
                  className="min-w-0 flex-1 rounded-xl border border-white/12 bg-white/[0.05] px-3.5 py-2 text-xs text-white placeholder-slate-400 outline-none focus:border-sky-400"
                />
                <button
                  type="submit"
                  disabled={loading || !input.trim()}
                  className="flex h-9 items-center gap-1.5 rounded-xl bg-[#0B5FFF] px-3.5 text-xs font-semibold text-white hover:bg-[#094ED4] disabled:opacity-40 cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" />
                  发送
                </button>
              </form>
              {voiceTip && (
                <div className="bg-amber-500/15 px-4 py-1.5 text-[11px] text-amber-200">{voiceTip}</div>
              )}
            </div>
          </div>
          <LiveControls live={live} onStart={activity} dark showStats interpreting={rightTab==='translate'?pairLanguage:undefined} />
        </div>
      </div>

      {/* Right 5 Cols: Real-time Companion Screen */}
      <div className="min-w-0 xl:col-span-5 flex flex-col gap-4">
        <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs">
          <div className="mb-4 space-y-3 border-b border-slate-100 pb-3">
            <nav aria-label={venueName?venueName+' 服务':'T2 服务'} className="grid grid-cols-4 gap-1.5">
              {tools.filter(t => t.id==='cart' ? checkoutEnabled : catalogEnabled || !['inventory','try','spaces'].includes(t.id)).map(t => <button type="button" key={t.id} aria-pressed={rightTab === t.id} onClick={() => switchTool(t.id)}
                className={'flex min-h-[58px] flex-col items-center justify-center gap-1.5 rounded-xl px-1 py-2 text-xs font-semibold transition-colors ' +
                (rightTab === t.id ? 'bg-[#112d46] text-white' : 'bg-slate-50 text-slate-700 hover:bg-blue-50 hover:text-blue-800')}>
                <t.icon size={18} strokeWidth={1.8} />{t.id === 'translate' && live.status?.interpret?.length ? '多语互译' : t.label}
              </button>)}
            <button
              onClick={openMobileHandoff}
              className="flex flex-col items-center justify-center gap-1.5 rounded-xl bg-blue-50 px-1 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100"
            >
              <Smartphone size={18} strokeWidth={1.8} />
              生成接力码
            </button>
            </nav>
          </div>

          {session && ['map', 'qr'].includes(rightTab) && <div className="mb-3"><TaskCards session={session} venues={venues} /></div>}
          {rightTab === 'map' && (
            <RoutePanel venues={venues} session={session} getKey={ensureScreen} onSession={sync}
              onSelectVenue={v => void handleAsk('怎么去' + v.name)} />
          )}

          {(rightTab === 'inventory' || rightTab === 'cart') && <ShopPanel readOnly={!checkoutEnabled} key={rightTab} checkout={rightTab === 'cart'} getKey={ensureScreen} initial={picked}
            tryOn={v => { setPicked(v); switchTool('try'); }} />}
          {rightTab === 'try' && <TryOn key={picked ? JSON.stringify([picked.sku, picked.size]) : 'all'} getKey={ensureScreen} initial={picked} select={choose} />}
          {rightTab === 'spaces' && <Spaces getKey={ensureScreen} select={choose} ref={conversation} onReply={answer => setCaption({ ask: '', answer })}
            speak={text => { if (voiceEnabled && live.status?.speech) void live.speak(text); }} />}
          {rightTab === 'moments' && <Moments getKey={ensureScreen} place={generation ? (venueName&&venueName!=='尚未配置场馆'?venueName:activeAvatar.name) : undefined} />}
          {rightTab === 'translate' && <TranslatePanel onPair={setPairLanguage} getKey={ensureScreen} live={live} voice={voiceEnabled} ref={conversation}
            onReply={pair => setCaption(pair && { ask: pair.original, answer: pair.text })} />}

          {rightTab === 'qr' && (
            <div className="flex flex-col items-center rounded-xl border border-slate-200 bg-slate-50/80 p-5 text-center">
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                <QRCodeSVG aria-label="路线接力二维码" value={handoffUrl} size={196} minVersion={6} marginSize={4} level="M" fgColor="#101418" />
              </div>
              <div className="mt-3 text-sm font-semibold text-slate-900">
                扫码领取路线和库存，领取后大屏将清空
              </div>
              <p className="mt-1 text-xs text-slate-500">
                一次有效 · 无操作 45 秒后清屏。重新出码将作废旧码。
                {['127.0.0.1', 'localhost'].includes(location.hostname) && ' 当前地址仅支持本机，请用新标签页测试。'}
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <a
                  href={handoffUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  新标签页独立打开
                </a>
              </div>
            </div>
          )}
        </div>

        {/* Live Telemetry / Context Verification Card */}
        <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-800">{lastAssistantMsg?.ragHits?.length ? '回答依据' : '隐私提示'}</span>
            {lastAssistantMsg?.latencyMs && (
              <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                {lastAssistantMsg.latencyMs} ms
              </span>
            )}
          </div>
          {lastAssistantMsg?.ragHits && lastAssistantMsg.ragHits.length > 0 ? (
            <div className="space-y-1.5">
              {lastAssistantMsg.ragHits.map((hit) => (
                <div key={hit.id + '-' + hit.page} className="rounded-lg bg-slate-50 px-3 py-2 text-xs">
                  <div className="flex items-center justify-between font-medium text-slate-800">
                    <span>{hit.title}{hit.page && ' · 第 ' + hit.page + ' 页'}</span>
                    <span className="text-[#0B5FFF]">{hit.method === 'hybrid' ? '混合检索' : '关键词'}</span>
                  </div>
                  <p className="mt-1 break-words leading-5 text-slate-600">{hit.quote || hit.content}</p>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              45 秒无操作后清屏。开启麦克风后可直接插话。请勿输入个人信息。
            </p>
          )}
        </div>
      </div>

    </div>
  );
};
