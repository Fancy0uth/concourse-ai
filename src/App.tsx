/// <reference types="vite/client" />
import { ConcourseMark } from './components/ConcourseMark';
import studioMark from '/lx-studio-mark.svg?raw';
import { MomentReceiver } from './components/Moments';
import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  MonitorSmartphone,
  MessageSquareCode,
  QrCode,
  SlidersHorizontal,
  Globe,
  RefreshCw,
  UserSquare2,
} from 'lucide-react';
import { fetchBootstrap } from './lib/api';
import { PhysicalKioskView } from './components/PhysicalKioskView';
import { DigitalAgentsView } from './components/DigitalAgentsView';
import { QrConnectView } from './components/QrConnectView';
import { AvatarStudioView } from './components/AvatarStudioView';
import { AgentStudioView } from './components/AgentStudioView';
import { MobileHandoffView } from './components/MobileHandoffModal';
import { request } from './lib/visit';
import type { AvatarProfile, Venue, BootstrapData, LanguageCode, PromptSuggestion } from './types';

type TabKey = 'physical' | 'digital' | 'qr' | 'avatars' | 'studio';

const LANGUAGES: { code: LanguageCode; label: string }[] = [
  { code: 'zh-CN', label: '中文' },
  { code: 'en-US', label: 'English' },
  { code: 'ja-JP', label: '日本語' },
  { code: 'es-ES', label: 'Español' },
];

export default function App() {
  const [fragment, setFragment] = useState(location.hash);
  useEffect(() => {
    const onChange = () => setFragment(location.hash);
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  const params = new URLSearchParams(location.search);
  if (params.has('moment') || fragment.startsWith('#moment=')) return <MomentReceiver />;
  if (params.has('handoff') || params.has('visit') || params.has('product') || /^#(claim|buy)=/.test(fragment)) {
    return <MobileHandoffView key={fragment} pilotFeedback />;
  }
  if (params.has('kiosk') || !['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) return <Display />;
  return <Studio />;
}

type DisplayData = { venues: Venue[]; avatar: AvatarProfile; publicQuestions?: PromptSuggestion[] };

// Cover authorization is tied to a live subscription. When that source
// disappears the display must not depend on another request or cached image.
const localGuide: AvatarProfile = {
  id: 'offline-guide', name: '本机向导', isPreset: true, roleTag: '离线待机',
  provider: 'local', engine: 'lam', recommendedFps: '', voice: '',
  image: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(studioMark),
};

function Display() {
  const [data, setData] = useState<DisplayData>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let revision = 0;
    let expiry: number;
    let subscribed = false;
    const events = new EventSource('/api/visit/cover-events');
    function hideCustom() {
      setData(old => old && !old.avatar.isPreset
        ? { ...old, avatar: localGuide }
        : old);
    }
    function offline() {
      subscribed = false;
      ++revision;
      setError(true);
      clearTimeout(expiry);
      hideCustom();
    }
    function heartbeat() {
      clearTimeout(expiry);
      expiry = window.setTimeout(offline, 25000);
      if (!subscribed) {
        subscribed = true;
        void refresh();
      }
    }
    async function refresh() {
      const current = ++revision;
      try {
        const next = await request<DisplayData>('display');
        if (current !== revision) return;
        setData(next);
        if (!next.avatar.isPreset && !subscribed) hideCustom();
        setError(false);
      } catch {
        if (current === revision) { hideCustom(); setError(true); }
      }
    }
    events.addEventListener('heartbeat', heartbeat);
    events.onmessage = () => { hideCustom(); subscribed = false; heartbeat(); };
    events.onerror = offline;
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      ++revision;
      clearTimeout(expiry);
      events.close();
      window.removeEventListener('focus', refresh);
    };
  }, []);
  if (!data) return <p className="p-6">{error ? '无法连接终端服务，请刷新。' : '初始化大屏…'}</p>;
  return <main className="mx-auto max-w-[1440px] p-5">
    <PhysicalKioskView venues={data.venues} activeAvatar={data.avatar} publicQuestions={data.publicQuestions} language="zh-CN" />
  </main>;
}

function Studio() {
  const [data, setData] = useState<BootstrapData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>('physical');
  const [language, setLanguage] = useState<LanguageCode>('zh-CN');

  const requestId = useRef(0);
  const loadData = useCallback(async () => {
    const current = ++requestId.current;
    try {
      const res = await fetchBootstrap();
      if (current !== requestId.current) return;
      setData(res);
      setError(null);
    } catch {
      if (current !== requestId.current) return;
      setError('暂时无法连接工作台，请确认本机服务已启动，并检查当前地址是否只开放访客功能。');
    }
  }, []);

  useEffect(() => {
    loadData();
    const es = new EventSource('/api/events/stream');
    es.onmessage = () => {
      loadData();
    };
    return () => { ++requestId.current; es.close(); };
  }, [loadData]);

  const activeAvatar =
    data?.avatars.find((a) => a.id === data.avatarRuntime.activeAvatarId) || data?.avatars[0];

  return (
    <div className="min-h-screen bg-[#F6F7F9] text-[#101418]">
      {/* Architectural Top Studio Header */}
      <header className="sticky top-0 z-40 border-b border-slate-200/90 bg-white/94 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-5 py-3">
          {/* Brand Mark */}
          <div className="flex items-center gap-3">
            <div className="text-[#1953D8]"><ConcourseMark /></div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-display text-base font-bold tracking-tight text-[#101418]">
                  Concourse AI
                </span>
                <span className="rounded-md bg-[#0B5FFF]/10 px-2 py-0.5 text-[11px] font-semibold text-[#0B5FFF]">
                  本机体验版
                </span>
              </div>
              <p className="text-[11px] text-slate-500">
                T2 测试门店 · 沙盒结算 · 电话模拟
              </p>
            </div>
          </div>

          {/* Primary Workspace Navigation */}
          <nav className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-100/90 p-1">
            {[
              { id: 'physical' as const, label: 'Physical AI 大屏', icon: MonitorSmartphone },
              { id: 'digital' as const, label: 'Digital AI 6大智能体', icon: MessageSquareCode },
              { id: 'qr' as const, label: 'QR Connect 扫码', icon: QrCode },
              { id: 'avatars' as const, label: '国产开源形象中心', icon: UserSquare2 },
              { id: 'studio' as const, label: 'Agent Studio 中台', icon: SlidersHorizontal },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
                    active ? 'bg-white text-[#101418] shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Icon className={`h-3.5 w-3.5 ${active ? 'text-[#0B5FFF]' : ''}`} />
                  {tab.label}
                </button>
              );
            })}
          </nav>

          {/* Active Avatar Quick Pill + Language Switcher */}
          <div className="flex items-center gap-2">
            {activeAvatar && (
              <button
                onClick={() => setActiveTab('avatars')}
                title="点击切换国内开源数字人形象"
                className="hidden sm:flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-1 text-xs hover:bg-slate-50 cursor-pointer"
              >
                <img
                  src={activeAvatar.image}
                  alt={activeAvatar.name}
                  className="h-5 w-5 rounded-full object-cover object-top"
                />
                <span className="font-semibold text-slate-700">{activeAvatar.name.split(' · ')[0]}</span>
              </button>
            )}
            <div className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs">
              <Globe className="h-3.5 w-3.5 text-[#0B5FFF]" />
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value as LanguageCode)}
                className="bg-transparent text-xs font-semibold text-slate-800 outline-none cursor-pointer"
              >
                {LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </header>

      {/* Workspace Body */}
      <main className="mx-auto max-w-[1440px] px-5 py-6">
        {error ? (
          <div className="mx-auto max-w-lg rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-xs">
            <p className="text-sm font-semibold text-rose-700">{error}</p>
            <button
              onClick={loadData}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-[#101418] px-4 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重新连接
            </button>
          </div>
        ) : !data || !activeAvatar ? (
          <div className="flex h-72 items-center justify-center text-sm text-slate-500">
            正在连接航站服务…
          </div>
        ) : (
          <>
            {activeTab === 'physical' && (
              <PhysicalKioskView
                venues={data.venues}
                activeAvatar={activeAvatar}
                publicQuestions={data.publicQuestions}
                language={language}
                onDataMutated={loadData}
                onOpenAvatarStudio={() => setActiveTab('avatars')}
              />
            )}
            {activeTab === 'digital' && (
              <DigitalAgentsView
                inventory={data.inventory}
                subscription={data.subscription}
                cart={data.cart}
                tickets={data.tickets}
                hrRequests={data.hrRequests}
                activeAvatar={activeAvatar}
                language={language}
                onDataMutated={loadData}
              />
            )}
            {activeTab === 'qr' && (
              <QrConnectView
                qrCodes={data.qrCodes}
                language={language}
                onDataMutated={loadData}
              />
            )}
            {activeTab === 'avatars' && (
              <AvatarStudioView
                avatars={data.avatars}
                avatarRuntime={data.avatarRuntime}
                onDataMutated={loadData}
              />
            )}
            {activeTab === 'studio' && (
              <AgentStudioView
                analytics={data.analytics}
                knowledgeBase={data.knowledgeBase}
                knowledgeGaps={data.knowledgeGaps}
                connectors={data.connectors}
                activeSessions={data.activeSessions}
                guardrails={data.guardrails}
                llmConfig={data.llmConfig}
                tickets={data.tickets}
                onDataMutated={loadData}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}
