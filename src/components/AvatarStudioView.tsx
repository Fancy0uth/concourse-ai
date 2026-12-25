import React, { useState } from 'react';
import { PilotCover } from './PilotCover';
import { LivePreview } from './LivePreview';
import { CheckCircle2, Cpu, Radio, ShieldCheck, RefreshCw } from 'lucide-react';
import { revokeAvatar, selectAvatarConfig, testAvatarBridge } from '../lib/api';
import type { AvatarEngineType, AvatarProfile, AvatarRuntimeConfig } from '../types';

interface Props {
  avatars: AvatarProfile[];
  avatarRuntime: AvatarRuntimeConfig;
  onDataMutated: () => void;
}

const ENGINE_CARDS: {
  id: AvatarEngineType;
  title: string;
  org: string;
  license: string;
  target: string;
  perf: string;
}[] = [
  {
    id: 'lam',
    title: '阿里 LAM · Audio2Expression',
    org: '阿里巴巴通义实验室 AIGC3D',
    license: '表情权重 Apache-2.0',
    target: '原创三维向导 / 双语播报',
    perf: '52 维表情 · 服务端 OpenGL 渲染',
  },
  {
    id: 'lite_avatar',
    title: '阿里 LiteAvatar + Gallery',
    org: 'HumanAIGC · 官方示例',
    license: 'MIT 代码 · 形象待核',
    target: '视频客服 / Portal 32" 终端',
    perf: '本地推理 · 查看上方浏览器解码帧率',
  },
  {
    id: 'musetalk',
    title: '腾讯 TME MuseTalk',
    org: '腾讯音乐娱乐 Lyra Lab',
    license: 'MIT 代码 · HDTF 相关条件待核',
    target: 'Gateway 7ft 立式大屏 / Halo 4K 全息舱',
    perf: '候选唇形同步 · 输出分辨率待测',
  },
];

export const AvatarStudioView: React.FC<Props> = ({ avatars, avatarRuntime, onDataMutated }) => {
  const [bridgeUrl, setBridgeUrl] = useState(avatarRuntime.openAvatarChatUrl);
  const [bridgeMsg, setBridgeMsg] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  const [banner, setBanner] = useState('');
  const [issue, setIssue] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);
  const httpOk = avatarRuntime.connected && bridgeUrl === avatarRuntime.openAvatarChatUrl;

  const saved = (message: string) => {
    setIssue('');
    setBanner(message);
    setConfirm('');
    onDataMutated();
  };
  async function change(av: AvatarProfile, remove = false) {
    if (saving) return;
    setSaving(true);
    setBanner('');
    setIssue('');
    try {
      if (remove) {
        await revokeAvatar(av.id);
        saved('待机图已删除，已通知在线大屏。');
      } else {
        await selectAvatarConfig({ avatarId: av.id });
        saved(`已选择静态形象「${av.name}」，已通知在线大屏。`);
      }
    } catch (e) {
      setIssue(e instanceof Error ? e.message : '操作失败，请重新加载。');
      onDataMutated();
    } finally {
      setSaving(false);
    }
  }

  const handleTestBridge = async () => {
    setTesting(true);
    setBridgeMsg(null);
    try {
      const res = await testAvatarBridge(bridgeUrl);
      setBridgeMsg(res.detail);
      setBridgeUrl(res.avatarRuntime.openAvatarChatUrl);
      onDataMutated();
    } catch (e) {
      setBridgeMsg(e instanceof Error ? e.message : '本机服务不可用，请稍后再试。');
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-6">
      {issue && (
        <p role="alert" className="rounded-xl bg-rose-50 p-3 text-xs text-rose-800">
          {issue}
        </p>
      )}
      {banner && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-800">
          <span role="status" className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {banner}
          </span>
          <button onClick={() => setBanner('')} className="hover:underline cursor-pointer">
            关闭
          </button>
        </div>
      )}

      <LivePreview onSaved={onDataMutated} />
      <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900">国产开源数字人引擎</h2>
            <p className="text-xs text-slate-500">
              连接前可选本机可用的实时引擎。LiteAvatar 使用官方样例，LAM 驱动原创向导。下方形象用于待机。
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
            <ShieldCheck className="h-3.5 w-3.5" />
            商用授权待核
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {ENGINE_CARDS.map((card) => {
            const active = avatarRuntime.mediaEngine === (card.id === 'lam' ? 'lam_audio' : card.id);
            return (
              <article
                key={card.id}
                className={`rounded-2xl border p-4 text-left ${
                  active
                    ? 'border-[#0B5FFF] bg-[#0B5FFF]/[0.04] ring-1 ring-[#0B5FFF]/20'
                    : 'border-slate-200 bg-slate-50/50 hover:border-slate-300'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-slate-900">{card.title}</span>
                  <span className="rounded-md bg-white px-2 py-0.5 text-[10px] font-semibold text-emerald-700 border border-emerald-200">
                    {card.license}
                  </span>
                </div>
                <div className="mt-1 text-xs font-medium text-[#0B5FFF]">{card.org}</div>
                <div className="mt-2 text-xs text-slate-600">适用：{card.target}</div>
                <div className="mt-1 text-[11px] text-slate-500">{card.perf}</div>
                {active && (
                  <span className="mt-2 inline-block text-xs font-semibold text-blue-700">已设为默认</span>
                )}
              </article>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left 7 Cols: Domestic Open-Source Preset Avatar Gallery */}
        <div className="min-w-0 xl:col-span-7 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900">待机形象库</h3>
              <p className="text-xs text-slate-500">
                选择待机时展示的图片。在线大屏同步更新。撤销当前图片后，大屏将恢复预设形象。
              </p>
            </div>
            <span className="text-xs font-semibold text-slate-500">共 {avatars.length} 个形象</span>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {avatars.map((av) => {
              const active = avatarRuntime.activeAvatarId === av.id;
              const pending = !av.isPreset && !av.grantedAt;
              return (
                <div
                  key={av.id}
                  className={`group min-w-0 overflow-hidden rounded-2xl border transition-all ${
                    active
                      ? 'border-[#0B5FFF] ring-2 ring-[#0B5FFF]/20 shadow-sm'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <button
                    type="button"
                    aria-pressed={active}
                    disabled={pending || saving}
                    className="block w-full cursor-pointer text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-default"
                    onClick={() => change(av)}
                  >
                    <span className="relative block h-56 w-full overflow-hidden bg-[#05070A]">
                      <img
                        src={av.image}
                        alt={av.name}
                        className="h-full w-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.03]"
                      />
                      {active && (
                        <span className="absolute right-3 top-3 rounded-full bg-[#0B5FFF] px-2.5 py-1 text-[11px] font-semibold text-white shadow">
                          当前激活中
                        </span>
                      )}
                      <span className="absolute bottom-2.5 left-2.5 rounded-md bg-black/75 px-2 py-0.5 text-[10px] font-medium text-sky-300 backdrop-blur-xs">
                        静态图片
                      </span>
                    </span>
                    <span className="block break-words p-3.5">
                      <span className="block text-sm font-bold text-slate-900">{av.name}</span>
                      <span className="mt-0.5 block text-xs text-slate-500">{av.roleTag}</span>
                      <span className="mt-2 block text-[11px] text-slate-500">
                        {pending
                          ? '缺少授权记录'
                          : av.grantedAt
                            ? (av.medium === 'video' ? '视频取帧' : '照片') +
                              ' · ' +
                              new Date(av.grantedAt).toLocaleDateString('zh-CN') +
                              ' 授权'
                            : av.engine.toUpperCase() + ' · 预设标签'}
                      </span>
                    </span>
                  </button>
                  {!av.isPreset && (
                    <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 px-3.5 py-3 text-xs font-semibold">
                      {confirm === av.id ? (
                        <>
                          <p className="w-full font-normal leading-relaxed text-slate-600">
                            将从本机库删除图片，保留操作时间和编号。无法恢复。
                          </p>
                          <button
                            disabled={saving}
                            onClick={() => change(av, true)}
                            className="cursor-pointer text-rose-700"
                          >
                            确认删除
                          </button>
                          <button
                            disabled={saving}
                            onClick={() => setConfirm('')}
                            className="cursor-pointer text-slate-700"
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          disabled={saving}
                          onClick={() => setConfirm(av.id)}
                          className="cursor-pointer text-rose-700"
                        >
                          {pending ? '删除历史上传' : '撤销授权并删除'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        <div className="min-w-0 xl:col-span-5 space-y-5">
          <PilotCover onSaved={() => saved('待机图已保存并启用，已通知在线大屏。')} />
          <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Radio className="h-4 w-4 text-[#0B5FFF]" />
                <h3 className="text-sm font-bold text-slate-900">本机 OpenAvatarChat 地址检查</h3>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                  httpOk ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600'
                }`}
              >
                {httpOk ? 'HTTP 可达' : '未验证'}
              </span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
              仅适用于另行启动的本机 HTTP 服务。检测根地址的可达性，不会接入视频流或更改当前引擎。
            </p>

            <div className="mt-3 space-y-2">
              <input
                value={bridgeUrl}
                disabled={testing}
                aria-label="本机 HTTP 根地址"
                onChange={(e) => {
                  setBridgeUrl(e.target.value);
                  setBridgeMsg(null);
                }}
                placeholder="http://127.0.0.1:8282"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs outline-none focus:border-[#0B5FFF] focus:bg-white"
              />
              <button
                onClick={handleTestBridge}
                disabled={testing}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#101418] py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
              >
                {testing ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Cpu className="h-3.5 w-3.5" />
                )}
                检测 OpenAvatarChat 连通性
              </button>
              {bridgeMsg && (
                <div className="rounded-xl bg-slate-50 p-3 text-[11px] leading-relaxed text-slate-700 border border-slate-200">
                  {bridgeMsg}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
