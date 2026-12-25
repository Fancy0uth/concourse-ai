import React, { useState } from 'react';
import { QrCode, Smartphone, Plus, Send, CheckCircle2, Tag } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { createQrCode, sendChat } from '../lib/api';
import { renderRichText } from '../lib/format';
import type { ChatMessage, LanguageCode, QrCodeAsset } from '../types';

interface Props {
  qrCodes: QrCodeAsset[];
  language: LanguageCode;
  onDataMutated: () => void;
}

export const QrConnectView: React.FC<Props> = ({ qrCodes, language, onDataMutated }) => {
  const [selected, setSelected] = useState<QrCodeAsset>(qrCodes[0]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const draft = React.useRef(0);

  // Batch QR Minting Form
  const [showCreate, setShowCreate] = useState(false);
  const [sku, setSku] = useState('');
  const [batch, setBatch] = useState('2026-Q4-BATCH');
  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [createdBanner, setCreatedBanner] = useState<string | null>(null);

  const previewId = React.useRef('');
  const launchScenario = async (item: QrCodeAsset) => {
    if (creating || loading) return;
    if (selected?.id !== item.id) {
      draft.current++;
      setInput('');
    }
    setError('');
    previewId.current = 'preview-' + crypto.randomUUID();
    setSelected(item);
    setMessages([]);
    setLoading(true);
    try {
      const res = await sendChat({
        sessionId: previewId.current,
        message: item.starterPrompt,
        channel: 'qr-connect',
        skuScope: item.sku,
        language,
      });
      setMessages(res.session.messages.slice(-2));
      onDataMutated();
    } catch {
      setError('预览请求未确认，请检查连接后重试。');
    } finally {
      setLoading(false);
    }
  };

  const handleCreateQr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sku.trim() || !title.trim() || !batch.trim() || creating || loading) return;
    setError('');
    setCreatedBanner(null);
    setCreating(true);
    try {
      const res = await createQrCode({
        sku,
        batch,
        title,
        subtitle: subtitle || '可查询该型号的已发布资料',
        badge: '新建实物码',
        starterPrompt: `我刚扫了 ${sku.toUpperCase()}（${title}）的包装盒二维码，请给我开箱引导和常见问题指引。`,
      });
      setSku('');
      setTitle('');
      setSubtitle('');
      setShowCreate(false);
      previewId.current = '';
      setMessages([]);
      setSelected(res.item);
      draft.current++;
      setInput('');
      setCreatedBanner(`已保存 ${res.item.sku}（批次 ${res.item.batch}）的本机包装码。`);
      onDataMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '包装码未保存。');
    } finally {
      setCreating(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || loading || creating || !selected) return;
    const text = input.trim();
    const revision = draft.current;
    setError('');
    setLoading(true);
    try {
      const res = await sendChat({
        sessionId: (previewId.current ||= 'preview-' + crypto.randomUUID()),
        message: text,
        channel: 'qr-connect',
        skuScope: selected.sku,
        language,
      });
      if (revision === draft.current) setInput('');
      setMessages((prev) => [
        ...prev,
        res.userMessage,
        ...(res.assistantMessage ? [res.assistantMessage] : []),
      ]);
      onDataMutated();
    } catch {
      setError('预览请求未确认，请检查连接后重试。');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Left 7 Cols: Batch QR Code Management & Physical Labels */}
      <div className="min-w-0 lg:col-span-7 space-y-4">
        <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <QrCode className="h-4 w-4 text-[#0B5FFF]" />
                <h2 className="text-base font-bold text-slate-900">
                  QR Connect™ · 实物生码管理与一码直连 AI
                </h2>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                按 SKU
                和批次生码。打开商品页计一次，刷新不重复计数。右侧预览不计打开量。仅统计访客主动提交的反馈。
              </p>
            </div>
            <button
              onClick={() => setShowCreate((v) => !v)}
              className="flex items-center gap-1.5 rounded-xl bg-[#0B5FFF] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#094ED4] cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              新建批次 SKU 码
            </button>
          </div>

          <p className="mt-3 text-xs leading-relaxed text-slate-600">
            本机回环地址仅供当前设备使用。印刷前需部署到手机可访问的地址并重新验码。旧库混合计数单独保留。
          </p>
          {error && (
            <p role="alert" className="mt-2 text-xs text-rose-700">
              {error}
            </p>
          )}
          {createdBanner && (
            <div className="mt-3 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-medium text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              {createdBanner}
            </div>
          )}

          {showCreate && (
            <form
              onSubmit={handleCreateQr}
              className="mt-4 space-y-2.5 rounded-xl border border-blue-200 bg-blue-50/40 p-4"
            >
              <fieldset className="min-w-0 space-y-2.5" disabled={creating}>
                <legend className="text-xs font-bold text-slate-900">生成包装码</legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    value={sku}
                    onChange={(e) => setSku(e.target.value)}
                    placeholder="SKU 编号，如 COFFEE-PRO-X1"
                    className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-[#0B5FFF]"
                  />
                  <input
                    value={batch}
                    onChange={(e) => setBatch(e.target.value)}
                    placeholder="批次号，如 2026-Q4-CN"
                    className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-[#0B5FFF]"
                  />
                </div>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="触点名称，如：全自动意式咖啡机包装盒贴纸"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-[#0B5FFF]"
                />
                <input
                  value={subtitle}
                  onChange={(e) => setSubtitle(e.target.value)}
                  placeholder="说明文案（可选）"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-[#0B5FFF]"
                />
                <button
                  type="submit"
                  disabled={loading || creating || !sku.trim() || !batch.trim() || !title.trim()}
                  className="rounded-lg bg-[#101418] px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
                >
                  {creating ? '正在保存…' : '生成并持久化保存'}
                </button>
              </fieldset>
            </form>
          )}

          <div className="mt-4 space-y-3">
            {qrCodes.map((item) => {
              const active = selected?.id === item.id;
              return (
                <div
                  key={item.id}
                  className={`flex flex-col sm:flex-row sm:flex-wrap items-start sm:items-center justify-between gap-4 rounded-xl border p-4 transition-all ${
                    active
                      ? 'border-[#0B5FFF] bg-[#0B5FFF]/[0.03] shadow-xs'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex w-full min-w-0 flex-col items-start gap-3 break-words sm:flex-row">
                    <div className="shrink-0 rounded-xl border border-slate-200 bg-white p-1">
                      <QRCodeSVG
                        aria-label={'包装二维码 ' + item.id}
                        value={`${window.location.origin}/?product=${encodeURIComponent(item.id)}`}
                        size={135}
                        marginSize={4}
                        level="M"
                        minVersion={5}
                        fgColor="#101418"
                      />
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Tag className="h-3.5 w-3.5 text-[#0B5FFF]" />
                        <span className="text-sm font-bold text-slate-900">{item.title}</span>
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                          {item.badge}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-500">{item.subtitle}</p>
                      <div className="mt-1.5 flex flex-wrap gap-3 font-mono text-[11px] text-slate-400">
                        <span>SKU: {item.sku}</span>
                        <span>批次: {item.batch}</span>
                        <span className="text-slate-700">{item.scans} 次打开</span>
                        <span className="text-emerald-700">确认解决 {item.outcomes.resolved}</span>
                        <span className="text-slate-700">申请协助 {item.outcomes.assistance}</span>
                        <span className="text-slate-500">
                          未反馈 {item.scans - item.outcomes.resolved - item.outcomes.assistance}
                        </span>
                      </div>
                    </div>
                  </div>
                  <a
                    href={`/?product=${encodeURIComponent(item.id)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="shrink-0 text-xs font-medium text-blue-700"
                  >
                    打开商品页
                  </a>
                  <button
                    disabled={creating || loading}
                    onClick={() => launchScenario(item)}
                    className="shrink-0 rounded-xl bg-[#101418] px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
                  >
                    模拟扫码启动
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Right 5 Cols: Simulated Mobile Browser after QR Scan */}
      <div className="lg:col-span-5 flex justify-center">
        <div className="flex h-[580px] w-full max-w-[380px] flex-col overflow-hidden rounded-[34px] border-[7px] border-[#101418] bg-white shadow-xl">
          <div className="flex items-center justify-between bg-[#05070A] px-4 py-3 text-white">
            <div className="flex items-center gap-2">
              <Smartphone className="h-4 w-4 text-sky-400" />
              <div>
                <div className="text-xs font-bold">QR Connect 极速助手</div>
                <div className="text-[10px] text-slate-400">SKU 锁定：{selected?.sku}</div>
              </div>
            </div>
            <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
              免 App 打开
            </span>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto bg-[#F8FAFC] p-4">
            {messages.length === 0 ? (
              <div className="mt-12 text-center">
                <QrCode className="mx-auto mb-3 h-10 w-10 text-slate-300" />
                <p className="text-xs font-medium text-slate-600">点击左侧任意实物卡片的「模拟扫码启动」</p>
                <p className="mt-1 text-[11px] text-slate-400">
                  按型号预览文字咨询。批次信息和反馈以实际商品页为准。
                </p>
              </div>
            ) : (
              messages.map((m) => (
                <div
                  key={m.id}
                  className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                      m.role === 'user'
                        ? 'bg-[#0B5FFF] text-white'
                        : 'border border-slate-200 bg-white text-slate-800 shadow-xs'
                    }`}
                  >
                    {renderRichText(m.text)}
                  </div>
                </div>
              ))
            )}
            {loading && <div className="text-xs text-slate-400">正在载入 {selected?.sku} 专属说明书...</div>}
          </div>

          <form
            onSubmit={handleSend}
            className="flex items-center gap-2 border-t border-slate-200 bg-white p-3"
          >
            <input
              value={input}
              onChange={(e) => {
                draft.current++;
                setInput(e.target.value);
              }}
              placeholder={`继续咨询 ${selected?.sku || ''}...`}
              className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs outline-none focus:border-[#0B5FFF] focus:bg-white"
            />
            <button
              type="submit"
              disabled={loading || creating || !selected || !input.trim()}
              className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#0B5FFF] text-white disabled:opacity-40 cursor-pointer"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
