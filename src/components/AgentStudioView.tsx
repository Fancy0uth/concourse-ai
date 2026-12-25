import { renderRichText } from '../lib/format';
import { ShopReport } from './ShopReport';
import { KnowledgeSearch, type KnowledgeScope } from './KnowledgeSearch';
import React, { useState } from 'react';
import {
  Activity,
  BookOpen,
  ShieldCheck,
  Plus,
  Trash2,
  Cpu,
  CheckCircle2,
  ArrowUpRight,
  Upload,
  AlertTriangle,
  Headphones,
  Plug,
  Send,
  RefreshCw,
} from 'lucide-react';
import {
  addKnowledgeDoc,
  deleteKnowledgeDoc,
  saveSettings,
  sendOperatorReply,
  testConnector,
  toggleHumanTakeover,
} from '../lib/api';
import type {
  AnalyticsState,
  ConnectorItem,
  GuardrailConfig,
  KnowledgeDoc,
  KnowledgeGap,
  LLMConfig,
  LiveSession,
  ZendeskTicket,
} from '../types';

interface Props {
  analytics: AnalyticsState;
  knowledgeBase: KnowledgeDoc[];
  knowledgeGaps: KnowledgeGap[];
  connectors: ConnectorItem[];
  activeSessions: LiveSession[];
  guardrails: GuardrailConfig;
  llmConfig: LLMConfig;
  tickets: ZendeskTicket[];
  onDataMutated: () => void;
}

type StudioSubTab = 'shop' | 'rag' | 'hitl' | 'connectors' | 'guardrails';

export const AgentStudioView: React.FC<Props> = ({
  analytics,
  knowledgeBase,
  knowledgeGaps,
  connectors,
  activeSessions,
  guardrails,
  llmConfig,
  tickets,
  onDataMutated,
}) => {
  const [subTab, setSubTab] = useState<StudioSubTab>('rag');

  // KB form
  const [title, setTitle] = useState('');
  const [tags, setTags] = useState('');
  const [content, setContent] = useState('');
  const [resolveGapId, setResolveGapId] = useState<string | undefined>(undefined);
  const [savingKb, setSavingKb] = useState(false);

  // LLM config
  const [llmEnabled, setLlmEnabled] = useState(llmConfig.enabled);
  const [baseUrl, setBaseUrl] = useState(llmConfig.baseUrl);
  const [model, setModel] = useState(llmConfig.model);
  const [apiKey, setApiKey] = useState('');

  // HITL Takeover state
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(activeSessions[0]?.id || null);
  const [drafts, setDrafts] = useState<Record<string, { text: string; id: string }>>({});
  const [operatorError, setOperatorError] = useState('');
  const [pending, setPending] = useState('');

  // Connectors test spinner
  const [testingConnId, setTestingConnId] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState<string | null>(null);

  const selectedSession =
    selectedSessionId ? activeSessions.find((s) => s.id === selectedSessionId) : activeSessions[0];
  const operatorInput = selectedSession ? drafts[selectedSession.id]?.text || '' : '';

  const [scope, setScope] = useState<KnowledgeScope>({ audience: 'public', skuScope: '', venue: 'ALL' });
  const [importError, setImportError] = useState('');
  const [removing, setRemoving] = useState('');
  const handleAddKb = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;
    setSavingKb(true);
    setImportError('');
    try {
      await addKnowledgeDoc({
        ...scope, title: title.trim(),
        category: 'Live Studio Policy',
        tags: tags.trim() || title.trim(),
        content: content.trim(),
        sourceType: resolveGapId ? 'gap_resolved' : 'manual',
        resolveGapId,
      });
      setTitle('');
      setTags('');
      setContent('');
      setResolveGapId(undefined);
      setSavedBanner('知识已发布，可在指定范围内试问。');
      onDataMutated();
    } catch (err) { setImportError((err as Error).message); }
    finally { setSavingKb(false); }
  };

  const handleDocUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || savingKb) return;
    setSavingKb(true);
    setImportError('');
    try {
      if (file.size > 15 * 1024 * 1024) throw Error('请将文件拆分为 15 MB 以内的文档。');
      const name = file.name.replace(/\.[^.]+$/, '');
      let item: KnowledgeDoc;
      if (/\.pdf$/i.test(file.name)) {
        const params = new URLSearchParams({ ...scope, title: name });
        const response = await fetch('/api/kb/pdf?' + params, {
          method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: file,
        });
        const data = await response.json();
        if (!response.ok) throw Error(data.error || 'PDF 导入失败。');
        item = data.item;
      } else {
        const result = await addKnowledgeDoc({ ...scope, title: name, category: '文本文档', tags: name, content: await file.text() });
        item = result.item;
      }
      setSavedBanner('已发布《' + item.title + '》 · ' + item.chunkCount + ' 段 · ' + item.importMs + ' ms' +
        (item.ocrPages?.length ? '。扫描识别 ' + item.ocrPages.length + ' 页，请核对原件' : '') +
        (item.reviewPages?.length ? '。第 ' + item.reviewPages.join('、') + ' 页有低置信度内容未收录' : '') +
        (item.emptyPages ? '。有 ' + item.emptyPages + ' 页无文字，请检查扫描页。' : ''));
      onDataMutated();
    } catch (err) { setImportError((err as Error).message); }
    finally { setSavingKb(false); }
  };

  const reindex = async (id: string) => {
    setSavingKb(true);
    setImportError('');
    try {
      const res = await fetch('/api/kb/' + id + '/reindex', { method: 'POST' });
      if (!res.ok) throw Error((await res.json()).error || '无法重建索引。');
      onDataMutated();
      setSavedBanner('向量索引已建立，可以试问。');
    } catch (err) { setImportError((err as Error).message); }
    finally { setSavingKb(false); }
  };

  const handleFillGap = (gap: KnowledgeGap) => {
    setTitle(`补齐缺口：${gap.query}`);
    setTags(gap.query.replace(/[？?！!，,。]/g, ' '));
    setResolveGapId(gap.id);
    setContent('');
  };

  const handleDeleteKb = async (id: string) => {
    try {
      await deleteKnowledgeDoc(id);
      setRemoving('');
      onDataMutated();
    } catch (err) { setImportError((err as Error).message); }
  };

  const toggleGuardrail = async (key: 'piiRedaction' | 'brandSafety' | 'requireCitation') => {
    await saveSettings({ guardrails: { [key]: !guardrails[key] } });
    onDataMutated();
  };

  const handleSaveLLM = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const result = await saveSettings({
        llmConfig: { enabled: llmEnabled, baseUrl, model, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) },
      });
      setApiKey('');
      setLlmEnabled(result.llmConfig.enabled);
      setSavedBanner(result.llmConfig.enabled
        ? '已保存可选模型配置，密钥仅在当前服务进程有效。连接状态以实际请求为准。'
        : llmEnabled ? '未提供有效密钥，继续使用本地回答。' : '已切回本地回答。');
      onDataMutated();
    } catch { setSavedBanner('配置未保存。请使用 HTTPS 或本机模型地址，不要在地址中填写密钥。'); }
  };

  const handleTestConnector = async (id: string) => {
    setTestingConnId(id);
    try {
      await testConnector(id);
      setSavedBanner('已更新模拟连接状态，尚未验证外部服务或权限。');
      onDataMutated();
    } finally {
      setTestingConnId(null);
    }
  };

  const handleOperator = async (session: LiveSession, send = false) => {
    const id = session.id;
    const draft = drafts[id];
    if (pending || (send && (!draft?.text.trim() || !session.humanTakeover))) return;
    setPending(id); setOperatorError('');
    try {
      if (send) {
        await sendOperatorReply(id, draft.text.trim(), draft.id);
        setDrafts(old => {
          if (old[id]?.id !== draft.id) return old;
          const next = { ...old }; delete next[id]; return next;
        });
      } else {
        await toggleHumanTakeover(id, !session.humanTakeover);
      }
    } catch (e) {
      setOperatorError(id + ' · ' + (e instanceof Error ? e.message : '操作未确认，请核对会话。'));
    } finally { setPending(''); onDataMutated(); }
  };

  return (
    <div className="space-y-6">
      {savedBanner && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-800">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {savedBanner}
          </span>
          <button onClick={() => setSavedBanner(null)} className="hover:underline cursor-pointer">
            关闭
          </button>
        </div>
      )}

      {/* Unified Online + Offline KPI Strip */}
      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-6">
        {[
          {
            label: '本机演示交互量',
            value: analytics.totalInteractions.toLocaleString(),
            sub: `大屏 ${analytics.physicalKioskInteractions} · 网页 ${analytics.digitalInteractions} · 电话 ${analytics.phoneInteractions}`,
          },
          {
            label: '本机待处理工单',
            value: String(tickets.filter(t=>!t.sample && t.status==='open').length),
            sub: '不含内置历史样例',
          },
          {
            label: '订阅沙盒 · 预计保留',
            value: `$${(analytics.billing?.projectedRetention || 0).toLocaleString()}`,
            sub: '优惠成本 $' + (analytics.billing?.discountCost || 0) + ' · 实收 $' + (analytics.billing?.captured || 0),
          },
          {
            label: '订阅沙盒 · 月经常性收入',
            value: `$${(analytics.billing?.monthlyRecurring || 0).toLocaleString()}`,
            sub: '已处理 ' + (analytics.billing?.operations || 0) + ' 次操作',
          },
          {
            label: '大屏→手机 QR 接力',
            value: String(analytics.claimedVisits),
            sub: `已出码会话 ${analytics.issuedVisits} · 手机追问 ${analytics.continuedVisits}`,
          },
          {
            label: 'PII 隐私护栏拦截',
            value: `${analytics.piiRedactions} 次`,
            sub: analytics.avgLatencyMs ? `后台处理滑动均值 ${analytics.avgLatencyMs} ms` : '暂无后台计时',
          },
        ].map((m) => (
          <div key={m.label} className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs">
            <div className="text-[11px] font-medium text-slate-500">{m.label}</div>
            <div className="mt-1 font-display text-xl font-bold tracking-tight text-slate-900">{m.value}</div>
            <div className="mt-1 text-[10px] text-slate-500 truncate">{m.sub}</div>
          </div>
        ))}
      </div>

      {/* Sub-navigation inside Agent Studio */}
      <div className="flex flex-wrap gap-1.5 rounded-2xl border border-slate-200/90 bg-white p-1.5 shadow-xs">
        {[
          { id: 'rag' as const, label: '知识库与试问', icon: BookOpen },
          { id: 'shop' as const, label: '库存与对账', icon: Activity },
          { id: 'hitl' as const, label: `人工实时接管台 HITL (${activeSessions.length})`, icon: Headphones },
          { id: 'connectors' as const, label: '连接器示例', icon: Plug },
          { id: 'guardrails' as const, label: '安全护栏 · BYOK 大模型 · 事件流', icon: ShieldCheck },
        ].map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setSubTab(t.id)}
              className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition-all cursor-pointer ${
                active ? 'bg-[#101418] text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* SUBTAB 1: RAG Knowledge Base + Real File Upload + Knowledge Gap Tracker */}
      {subTab === 'shop' && <ShopReport onChange={onDataMutated} />}
      {subTab === 'rag' && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          <div className="xl:col-span-8 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-[#0B5FFF]" />
                <h3 className="text-sm font-bold text-slate-900">文档知识库</h3>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100">
                <Upload className="h-3.5 w-3.5 text-[#0B5FFF]" />
                {savingKb ? '正在建立索引…' : '上传 PDF 或文本'}
                <input type="file" disabled={savingKb} aria-label="上传知识文件" accept=".pdf,.txt,.md,.csv,.json" onChange={handleDocUpload} className="hidden" />
              </label>
            </div>

            {importError && <p role="alert" className="mb-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{importError}</p>}
            <KnowledgeSearch scope={scope} onScope={setScope} version={knowledgeBase.map(d => d.id + d.index).join(',')} />
            <form onSubmit={handleAddKb} className="mb-5 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-800">
                <span>{resolveGapId ? '正在为未命中问题编写答案，发布后移出列表' : '新增实时活动 / 政策 / 产品知识条目'}</span>
                {resolveGapId && (
                  <button
                    type="button"
                    onClick={() => setResolveGapId(undefined)}
                    className="text-[11px] font-normal text-slate-500 hover:underline cursor-pointer"
                  >
                    取消关联缺口
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="标题，例如：宠物托运箱办理指引"
                  className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-[#0B5FFF]"
                />
                <input
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                  placeholder="关键词（空格分隔），例如：宠物 托运 柜台"
                  className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-[#0B5FFF]"
                />
              </div>
              <textarea
                value={content}
                onChange={(e) => setContent(e.target.value)}
                rows={2}
                placeholder="输入准确解答内容，发布后可直接试问"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-[#0B5FFF]"
              />
              <button
                type="submit"
                disabled={savingKb || !title.trim() || !content.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B5FFF] px-4 py-2 text-xs font-semibold text-white hover:bg-[#094ED4] disabled:opacity-40 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                按指定范围发布
              </button>
            </form>

            <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
              {knowledgeBase.map((doc) => (
                <div
                  key={doc.id}
                  className="flex items-start justify-between gap-3 rounded-xl border border-slate-200/80 bg-white p-3.5"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold text-slate-900">{doc.title}</span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                        {doc.category}
                      </span>
                      {doc.skuScope && doc.skuScope !== 'ALL' && (
                        <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] text-emerald-700">
                          SKU:{doc.skuScope}
                        </span>
                      )}
                    </div>
                    <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                      <span>{doc.audience === 'internal' || doc.skuScope === 'INTERNAL_HR' ? '仅内部' : '公开'}</span>
                      <span>{doc.venue === 'T2' ? 'T2' : '全部场馆'}</span>
                      {doc.pageCount && <span>{doc.pageCount} 页 · {doc.chunkCount} 段</span>}
                      <span>{doc.index === 'hybrid' ? 'BGE + 关键词' : '关键词'}</span>
                      {doc.index !== 'hybrid' && <button type="button" disabled={savingKb} className="text-blue-700 underline" onClick={() => reindex(doc.id)}>建立向量索引</button>}
                    </p>
                    <p className="mt-1 line-clamp-3 break-words text-xs leading-relaxed text-slate-600">{doc.content}</p>
                    <div className="mt-2 flex flex-wrap gap-1">
                      {doc.tags.map((t) => (
                        <span key={t} className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] text-[#0B5FFF]">
                          #{t}
                        </span>
                      ))}
                    </div>
                  </div>
                  {removing === doc.id
                    ? <div className="flex shrink-0 flex-col gap-2 text-xs">
                        <button type="button" className="rounded-lg bg-rose-600 px-2 py-2 text-white" onClick={() => handleDeleteKb(doc.id)}>确认撤回</button>
                        <button type="button" onClick={() => setRemoving('')}>取消</button>
                      </div>
                    : <button type="button" aria-label={'撤回 ' + doc.title} onClick={() => setRemoving(doc.id)}
                        className="cursor-pointer rounded-lg p-2 text-slate-500 hover:bg-rose-50 hover:text-rose-600">
                        <Trash2 size={16} />
                      </button>}
                </div>
              ))}
            </div>
          </div>

          {/* Knowledge Gap Discovery */}
          <div className="xl:col-span-4 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs">
            <div className="mb-3 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-500" />
              <h3 className="text-sm font-bold text-slate-900">未命中的文字问题</h3>
            </div>
            <p className="mb-4 text-xs text-slate-500">
              来自本机文字咨询，按渠道和相同文本计数，最多保留 10 条。填写答案、确认可见范围并发布后才会移出。
            </p>
            <div className="space-y-2.5">
              {knowledgeGaps.length === 0 ? (
                <div className="rounded-xl bg-emerald-50 p-4 text-center text-xs text-emerald-800">
                  当前没有记录到未命中的文字问题。
                </div>
              ) : (
                knowledgeGaps.map((gap) => (
                  <div key={gap.id} className="rounded-xl border border-amber-200/80 bg-amber-50/40 p-3">
                    <div className="break-all text-xs font-semibold text-slate-900">{gap.query}</div>
                    <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
                      <span>
                        {gap.channel} · 问及 {gap.count} 次
                      </span>
                      <button
                        onClick={() => handleFillGap(gap)}
                        className="rounded-md bg-[#101418] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-800 cursor-pointer"
                      >
                        填写答案
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* SUBTAB 2: Human-in-the-Loop Live Takeover Console */}
      {subTab === 'hitl' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-4 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs">
            <h3 className="mb-3 text-sm font-bold text-slate-900">最近会话 · 最多 12 条</h3>
            {activeSessions.length === 0 ? (
              <p className="rounded-xl bg-slate-50 p-4 text-xs text-slate-500">
                暂无会话。可先在大屏或数字智能体中发起对话。
              </p>
            ) : (
              <div className="space-y-2">
                {activeSessions.map((s) => {
                  const active = selectedSession?.id === s.id;
                  return (
                    <button
                      key={s.id}
                      onClick={() => setSelectedSessionId(s.id)}
                      className={`w-full rounded-xl border p-3 text-left transition-all cursor-pointer ${
                        active ? 'border-[#0B5FFF] bg-blue-50/40' : 'border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between text-xs font-bold text-slate-900">
                        <span className="min-w-0 break-all">{s.id}</span>
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] ${
                            s.humanTakeover ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'
                          }`}
                        >
                          {s.humanTakeover ? '人工接管中' : 'AI 托管中'}
                        </span>
                      </div>
                      <div className="mt-1 truncate text-[11px] text-slate-500">
                        渠道：{s.channel} · 消息数：{s.messages.length}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="lg:col-span-8 flex flex-col rounded-2xl border border-slate-200/90 bg-white shadow-xs overflow-hidden min-h-[460px]">
            {operatorError && <p role="alert" className="break-words bg-amber-50 px-4 py-2 text-sm text-amber-900">{operatorError}</p>}
            {selectedSession ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3">
                  <div>
                    <div className="break-all text-sm font-bold text-slate-900">
                      会话监控：{selectedSession.id}（{selectedSession.channel}）
                    </div>
                    <div className="text-[11px] text-slate-500">
                      接管后暂停自动回复。在线大屏和同源文字挂件可实时接收，本机记录不代表访客已读。
                    </div>
                  </div>
                  <button
                    disabled={Boolean(pending)}
                    onClick={() => handleOperator(selectedSession)}
                    className={`rounded-xl px-3.5 py-2 text-xs font-semibold text-white cursor-pointer ${
                      selectedSession.humanTakeover ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-rose-600 hover:bg-rose-700'
                    }`}
                  >
                    {selectedSession.humanTakeover ? '交还给 AI 自动托管' : '立即人工接管该会话'}
                  </button>
                </div>

                <div className="flex-1 space-y-3 overflow-y-auto bg-[#F8FAFC] p-4 max-h-[340px]">
                  {selectedSession.messages.map((m) => (
                    <div key={m.id} className={`flex flex-col ${m.role === 'user' ? 'items-start' : 'items-end'}`}>
                      <div
                        className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-xs leading-relaxed ${
                          m.role === 'user'
                            ? 'border border-slate-200 bg-white text-slate-800'
                            : 'bg-[#101418] text-white'
                        }`}
                      >
                        {renderRichText(m.text)}
                      </div>
                      <span className="mt-0.5 text-[10px] text-slate-400">
                        {m.role === 'user' ? '客户' : 'AI / 人工坐席'} · {m.timestamp}
                      </span>
                    </div>
                  ))}
                </div>

                <form onSubmit={e => { e.preventDefault(); void handleOperator(selectedSession,true); }} className="flex gap-2 border-t border-slate-200 bg-white p-3">
                  <input
                    value={operatorInput}
                    onChange={e => {
                      const message = { text: e.target.value, id: crypto.randomUUID() };
                      setDrafts(old => ({ ...old, [selectedSession.id]: message }));
                    }}
                    aria-label="坐席回复"
                    maxLength={2000}
                    placeholder={selectedSession.humanTakeover ? '输入回复，请勿提供私人信息' : '可保存草稿，接管后发送'}
                    className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs outline-none focus:border-[#0B5FFF] focus:bg-white"
                  />
                  <button
                    type="submit"
                    disabled={!operatorInput.trim() || !selectedSession.humanTakeover || Boolean(pending)}
                    className="flex items-center gap-1.5 rounded-xl bg-[#0B5FFF] px-4 py-2 text-xs font-semibold text-white disabled:opacity-40 cursor-pointer"
                  >
                    <Send className="h-3.5 w-3.5" />
                    人工发送
                  </button>
                </form>
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center text-xs text-slate-400">
                请从最近会话中选择服务对象。已结束的访客会话无法继续回复。
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUBTAB 3: Dual-Ecosystem Enterprise Connectors Hub */}
      {subTab === 'connectors' && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {connectors.map((c) => (
            <div key={c.id} className="flex flex-col justify-between rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-slate-900">{c.name}</span>
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                          c.ecosystem === 'China'
                            ? 'bg-rose-50 text-rose-700'
                            : c.ecosystem === 'Global'
                            ? 'bg-blue-50 text-[#0B5FFF]'
                            : 'bg-emerald-50 text-emerald-700'
                        }`}
                      >
                        {c.ecosystem === 'China' ? '国内生态' : c.ecosystem === 'Global' ? '海外生态' : '双生态通用'}
                      </span>
                    </div>
                    <div className="mt-0.5 text-xs text-slate-500">{c.category}</div>
                  </div>
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                    模拟 · 未验证
                  </span>
                </div>
                <div className="mt-2.5 truncate rounded-lg bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] text-slate-500">
                  {c.endpoint}
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {c.capabilities.map((cap) => (
                    <span key={cap} className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-700">
                      {cap}
                    </span>
                  ))}
                </div>
              </div>
              <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3">
                <span className="text-[11px] text-slate-400">模拟时间 {c.lastTested || '暂无'}</span>
                <button
                  onClick={() => handleTestConnector(c.id)}
                  disabled={testingConnId === c.id}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <RefreshCw className={`h-3 w-3 ${testingConnId === c.id ? 'animate-spin' : ''}`} />
                  模拟测试
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* SUBTAB 4: Guardrails + BYOK LLM + Unified Live Event Loop */}
      {subTab === 'guardrails' && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          <div className="xl:col-span-6 space-y-5">
            <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs">
              <div className="mb-3 flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-600" />
                <h3 className="text-sm font-bold text-slate-900">本机隐私与业务规则</h3>
              </div>
              <div className="space-y-2.5 text-xs">
                {[
                  {
                    key: 'piiRedaction' as const,
                    title: '敏感信息脱敏 · 始终开启',
                    desc: '按规则处理手机号、身份证号、邮箱与银行卡号。请勿提交真实敏感资料。',
                  },
                  {
                    key: 'brandSafety' as const,
                    title: `演示退款拦截 · 超过 ¥${guardrails.maxAutonomousRefundYuan}`,
                    desc: '开启后，数字智能体会将超额退款申请记为本机待处理事项。不会退款或提交外部审批。',
                  },
                  {
                    key: 'requireCitation' as const,
                    title: '知识引用 · 始终开启',
                    desc: '已发布资料命中时带来源，PDF 标注页码。普通模型回答不作为已核实依据。',
                  },
                ].map((g) => (
                  <label
                    key={g.key}
                    className="flex items-start justify-between gap-3 rounded-xl border border-slate-200/80 p-3 cursor-pointer hover:bg-slate-50"
                  >
                    <div>
                      <div className="font-semibold text-slate-900">{g.title}</div>
                      <div className="mt-0.5 text-[11px] text-slate-500">{g.desc}</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={guardrails[g.key]}
                      disabled={g.key !== 'brandSafety'}
                      onChange={() => toggleGuardrail(g.key)}
                      className="mt-0.5 h-4 w-4 accent-[#0B5FFF]"
                    />
                  </label>
                ))}
              </div>
            </div>

            <form onSubmit={handleSaveLLM} className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs">
              <div className="mb-2 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Cpu className="h-4 w-4 text-[#0B5FFF]" />
                  <h3 className="text-sm font-bold text-slate-900">接入真实大模型（通义千问 Qwen / DeepSeek / OpenAI）</h3>
                </div>
                <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={llmEnabled}
                    onChange={(e) => setLlmEnabled(e.target.checked)}
                    className="accent-[#0B5FFF]"
                  />
                  启用真实 LLM
                </label>
              </div>
              <div className="mt-3 space-y-2">
                <input
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs outline-none focus:border-[#0B5FFF] focus:bg-white"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="qwen-plus / deepseek-chat"
                    className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs outline-none focus:border-[#0B5FFF] focus:bg-white"
                  />
                  <input
                    type="password"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder={llmConfig.hasKey ? '•••••••• (仅在本次运行有效)' : 'API Key (sk-...)'}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs outline-none focus:border-[#0B5FFF] focus:bg-white"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full rounded-lg bg-[#101418] py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
                >
                  保存推理引擎配置
                </button>
              </div>
            </form>
          </div>

          <div className="xl:col-span-6 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-[#0B5FFF]" />
                <h3 className="text-sm font-bold text-slate-900">本机演示操作记录</h3>
              </div>
              <span className="flex items-center gap-1 text-[11px] font-medium text-emerald-600">
                <ArrowUpRight className="h-3.5 w-3.5" />
                保存到当前实例的本地工作目录
              </span>
            </div>
            <div className="space-y-2 max-h-[460px] overflow-y-auto pr-1">
              {analytics.recentEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium text-slate-800">{ev.action}</div>
                    <div className="text-[10px] text-slate-400">
                      {ev.time} · {ev.channel}
                    </div>
                  </div>
                  <span className="shrink-0 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                    {ev.status}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
