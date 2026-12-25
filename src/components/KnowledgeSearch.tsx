import { Search, FileText } from 'lucide-react';
import { useState } from 'react';
import type { RagHit } from '../types';

export type KnowledgeScope = {
  audience: 'public' | 'internal';
  skuScope: string;
  venue: 'T2' | 'ALL';
};

export function KnowledgeSearch({ scope, onScope, version }: {
  scope: KnowledgeScope;
  onScope: (value: KnowledgeScope) => void;
  version: string;
}) {
  const [question, setQuestion] = useState('');
  const [last, setLast] = useState<{ key: string; hits: RagHit[] }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const key = version + JSON.stringify(scope) + question;
  const field = 'mt-1.5 h-10 w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-900 outline-none focus:border-blue-500';
  return (
    <section className="mb-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs text-slate-600">
      <div className="mb-3 font-semibold text-slate-900">导入与试问范围</div>
      <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
        <label>可见范围
          <select className={field} value={scope.audience} onChange={e => onScope({ ...scope, audience: e.target.value as KnowledgeScope['audience'] })}>
            <option value="public">公开 · 访客可查</option>
            <option value="internal">内部 · 仅 Studio</option>
          </select>
        </label>
        <label>适用场馆
          <select className={field} value={scope.venue} onChange={e => onScope({ ...scope, venue: e.target.value as KnowledgeScope['venue'] })}>
            <option value="ALL">全部场馆</option>
            <option value="T2">T2 航站楼</option>
          </select>
        </label>
        <label>关联 SKU
          <input className={field} placeholder="留空为通用资料" maxLength={64} value={scope.skuScope}
            onChange={e => onScope({ ...scope, skuScope: e.target.value.trim() })} />
        </label>
      </div>
      <p className="mb-3 leading-5">按上方范围发布。PDF 限 15 MB、160 页，只保存脱敏文本和索引。启动本机推理后，无文字层的页面自动尝试 OCR。</p>
      <form className="flex items-end gap-2" onSubmit={async e => {
        e.preventDefault();
        if (pending || !question.trim()) return;
        setPending(true);
        setError('');
        try {
          const response = await fetch('/api/kb/search', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...scope, query: question, venue: 'T2' }),
          });
          if (!response.ok) throw Error('暂时无法检索。');
          const { hits } = await response.json();
          setLast({ hits, key });
        } catch (err) { setError((err as Error).message); }
        finally { setPending(false); }
      }}>
        <input className={field} placeholder="以 T2 访客或内部人员身份试问" value={question} maxLength={500} onChange={e => setQuestion(e.target.value)} />
        <button type="submit" disabled={pending || !question.trim()} className="flex h-10 shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-slate-900 px-4 font-semibold text-white disabled:opacity-60">
          <Search size={15} />{pending ? '检索中' : '试问'}
        </button>
      </form>
      {error && <p role="alert" className="mt-2 text-rose-700">{error}</p>}
      {last?.key === key && (
        <div role="status" className="mt-3 space-y-2">
          {!last.hits.length && <p>当前范围没有匹配资料。请检查关键词或补录内容。</p>}
          {last.hits.map((h, i) => (
            <details key={h.id + '-' + h.page} open={i === 0} className="rounded-lg border border-slate-200 bg-white p-3">
              <summary className="cursor-pointer font-semibold text-slate-900">
                <FileText className="mr-1 inline text-blue-600" size={15} />{h.title}{h.page && ' · 第 ' + h.page + ' 页'}
                {h.ocr && <span className="ml-2 text-amber-800">扫描识别 · 请核对原件</span>}
                <span className="ml-2 font-normal text-slate-500">{h.method === 'hybrid' ? 'BGE + 关键词' : '关键词'}</span>
              </summary>
              <blockquote className="mt-2 whitespace-pre-line break-words border-l-2 border-blue-500 pl-3 text-sm leading-6 text-slate-800">{h.quote}</blockquote>
              {h.quote !== h.content && <p className="mt-2 whitespace-pre-wrap break-words leading-5">{h.content}</p>}
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
