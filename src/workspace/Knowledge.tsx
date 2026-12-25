import { ExpertMedia, type Attachment } from '../components/ExpertMedia';
import { expertUpload } from './expertUpload';
import { useState } from 'react';
import {
  ArrowRight,
  BookOpenText,
  FileCheck2,
  FilePlus2,
  FileText,
  RefreshCw,
  Search,
  Upload,
} from 'lucide-react';
import {
  agents,
  Badge,
  collections,
  Empty,
  Field,
  Heading,
  headers,
  label,
  Loading,
  Modal,
  stamp,
  useData,
  useDesk,
  values,
} from './core';
import type { Hit } from './Visitor';
import './integrations.css';

interface DocumentInfo {
  id: string;
  title: string;
  index: string;
  sourceType: string;
  agent: string;
  skuScope: string;
  venue: string;
  audience: string;
  collection: keyof typeof collections;
  chunkCount: number;
  excerpt: string;
  sourceKey?: string;
  media?: Attachment;
  pending?: boolean;
  reviewed_at?: string;
  mayApprove?: boolean;
  pageCount: number;
  updatedAt: string;
  importMs: number;
  ocrPages: number[];
  reviewPages: number[];
}
type Gap = { question: string; id: string; occurrences: number };
type Data = { documents: DocumentInfo[]; gaps: Gap[]; sources: { id: string; label: string }[] };
type Match = { answer?: string; hits: Hit[] };
const types: Record<string, string> = {
  pdf: 'PDF',
  docx: 'Word',
  xlsx: 'Excel',
  csv: 'CSV',
  url: '授权网页',
  text: '文本',
  expert: '专家答案',
};
const caption = (entry: DocumentInfo) => (entry.audience === 'internal' ? '内部' : '公开');
function Import({
  sources,
  close,
  gap,
  done,
}: {
  sources: Data['sources'];
  close: () => void;
  gap?: Gap;
  done: (item: DocumentInfo) => void;
}) {
  const { post, run, busy } = useDesk();
  const [type, set] = useState(gap ? 'text' : 'file');
  const [title, write] = useState(gap?.question.slice(0, 90) || '');
  const [file, attach] = useState<File>();
  const [asset, media] = useState<File>();
  const [role, select] = useState('all');
  return (
    <Modal title={gap ? '补录知识缺口' : '导入知识'} close={close} wide>
      <form
        className="lx-form"
        onSubmit={(e) => {
          e.preventDefault();
          const input = values(e.currentTarget);
          const params = {
            ...input,
            agent: role,
            title,
            audience: role === 'hr' ? 'internal' : input.audience,
            skuScope: input.skuScope.trim() || 'ALL',
            ...(gap ? { gap: gap.id } : {}),
          };
          void run(
            async () => {
              let doc;
              if (type === 'file') {
                const ext = file?.name.split('.').at(-1)?.toLowerCase() || '';
                if (!file || !['pdf', 'docx', 'xlsx', 'csv'].includes(ext))
                  throw Error('请选择 PDF、DOCX、XLSX 或 UTF-8 CSV。');
                if (file.size > 15 * 1024 * 1024) throw Error('请选用 15 MB 以内的文档。');
                doc = await post<DocumentInfo>(
                  'knowledge?' + new URLSearchParams({ ...params, type: ext }),
                  file
                );
              } else if (type === 'expert')
                doc = await post<DocumentInfo>('knowledge', await expertUpload(params, asset));
              else doc = await post<DocumentInfo>('knowledge', { ...params, type });
              done(doc);
            },
            type === 'expert' ? '已提交，需由其他知识库编辑复核。' : '已完成索引，可在授权范围内检索。'
          );
        }}
      >
        <div className="lx-tabs">
          {[
            ['file', '本地文档'],
            ['text', '粘贴文本'],
            ['url', '授权网页'],
            ['expert', '专家答案'],
          ].map(([k, l]) => (
            <button
              key={k}
              type="button"
              aria-pressed={type === k}
              onClick={() => {
                set(k);
                media(undefined);
              }}
            >
              {l}
            </button>
          ))}
        </div>
        {gap && <div className="lx-info">访客提问 · {gap.question}</div>}
        {type === 'file' ? (
          <label className="lx-upload">
            <Upload />
            <b>{file ? file.name : '选择文档'}</b>
            <small>PDF、DOCX、XLSX 或 UTF-8 CSV，最多 15 MB</small>
            <input
              type="file"
              accept=".pdf,.docx,.xlsx,.csv"
              aria-label="选择文档"
              required={!file}
              onChange={(e) => {
                const next = e.target.files?.[0];
                attach(next);
                if (next) write(next.name.replace(/\.[^.]+$/, '').slice(0, 100));
              }}
            />
          </label>
        ) : type === 'expert' ? (
          <>
            <Field title="标准答案" help="审核通过后，助手将按原文回答，并提供来源。">
              <textarea name="content" required maxLength={1200} rows={4} />
            </Field>
            <Field
              title="讲解附件（选填）"
              help="图片支持 JPG、PNG、WebP。视频支持 H.264 MP4、VP8/9 WebM，最长 45 秒，最高 1080p。上限 12 MB。"
            >
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
                onChange={(e) => media(e.target.files?.[0])}
              />
            </Field>
            {asset && (
              <Field title="附件说明">
                <input name="alt" required maxLength={140} />
              </Field>
            )}
            <label className="lx-row">
              <input required type="checkbox" name="rights" value="yes" />
              我已确认内容有权使用，画面、文字和声音均不含个人或敏感信息。
            </label>
          </>
        ) : type === 'text' ? (
          <Field title="正文">
            <textarea
              name="content"
              required
              rows={5}
              maxLength={220000}
              placeholder="请填写可核对的回答和适用条件。"
            />
          </Field>
        ) : sources.length ? (
          <Field title="选择已授权来源">
            <select name="source">
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <p className="lx-warn">请先在服务端登记可抓取的完整地址。</p>
        )}
        <Field title={type === 'expert' ? '客户问题' : '来源标题'}>
          <input
            value={title}
            onChange={(e) => write(e.target.value)}
            placeholder="例如 T2 服务手册"
            maxLength={100}
            required
          />
        </Field>
        <div className="lx-grid2">
          <Field title="可见范围">
            <select
              name="audience"
              key={role === 'hr' ? 'staff' : 'audience'}
              defaultValue={role === 'hr' ? 'internal' : 'public'}
              disabled={role === 'hr'}
            >
              <option value="public">公开资料</option>
              <option value="internal">仅员工资料</option>
            </select>
          </Field>
          <Field title="角色">
            <select name="agent" value={role} onChange={(e) => select(e.target.value)}>
              <option value="all">所有角色</option>
              {Object.entries(agents).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </Field>
          <Field title="知识目录">
            <select name="collection">
              {Object.entries(collections).map(([k, v]) => (
                <option value={k} key={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
          <Field title="场馆" help="与发布配置中的编号一致。ALL 表示共享资料。">
            <input name="venue" defaultValue="ALL" maxLength={40} />
          </Field>
        </div>
        <Field title="限定商品 SKU" help="留空表示所有商品。仅在发布配置已启用的目录中生效。">
          <input name="skuScope" maxLength={64} placeholder="例如 WYZE-CAM-V4" />
        </Field>
        <button className="lx-btn primary" disabled={busy || (!sources.length && type === 'url')}>
          <FileCheck2 />
          {busy ? '正在解析并建立索引…' : type === 'expert' ? '提交复核' : '建立索引并发布'}
        </button>
      </form>
    </Modal>
  );
}
export default function Knowledge() {
  const { run, post, busy, user } = useDesk();
  const [checked, confirm] = useState(false);
  const { data, issue, again } = useData<Data>('knowledge');
  const [tab, choose] = useState('library');
  const [add, open] = useState(false);
  const [entry, show] = useState<DocumentInfo>();
  const [gap, fill] = useState<Gap>();
  const [query, write] = useState('雨伞借还柜的解锁口令是什么？');
  const [answer, reply] = useState<Match>();
  const [remove, set] = useState(false);
  const close = () => {
    show(undefined);
    confirm(false);
    set(false);
  };
  if (!data) return <Loading issue={issue} again={again} />;
  return (
    <>
      <Heading title="知识库" help="索引就绪后，获准的角色和渠道可立即检索。撤回会停止新的命中。">
        <button
          className="lx-btn primary"
          onClick={() => {
            fill(undefined);
            open(true);
          }}
        >
          <FilePlus2 />
          导入知识
        </button>
      </Heading>
      <div className="lx-spread">
        <section className="lx-panel flush">
          <div className="lx-row lx-pad lx-border">
            <div className="lx-tabs">
              <button aria-pressed={tab === 'library'} onClick={() => choose('library')}>
                资料 · {data.documents.length}
              </button>
              <button aria-pressed={tab === 'gaps'} onClick={() => choose('gaps')}>
                待补录 · {data.gaps.length}
              </button>
            </div>
          </div>
          {tab === 'library' ? (
            <>
              <div className="lx-knowledge">
                {data.documents.map((d) => (
                  <button
                    key={d.id}
                    onClick={() => {
                      show(d);
                      set(false);
                    }}
                  >
                    <span className="lx-channel-icon">
                      <FileText />
                    </span>
                    <div className="lx-grow">
                      <h3>{d.title}</h3>
                      <small>
                        {d.pending ? '待复核 · ' : d.reviewed_at ? '已复核 · ' : ''}
                        {types[d.sourceType]} · {caption(d)} · {label(d.agent)} · {d.chunkCount} 个片段
                      </small>
                      <small>
                        {d.skuScope !== 'ALL' && d.skuScope + ' · '}
                        {stamp(d.updatedAt)}
                      </small>
                    </div>
                    <Badge value={d.index === 'hybrid' ? 'yes' : 'absent'}>
                      {d.index === 'hybrid' ? '混合检索' : '关键词'}
                    </Badge>
                  </button>
                ))}
              </div>
              {!data.documents.length && (
                <Empty icon={BookOpenText} title="还没有知识资料">
                  <p>从产品手册或一段服务说明开始。</p>
                </Empty>
              )}
            </>
          ) : (
            <div className="lx-pad lx-data-list">
              {data.gaps.map((g) => (
                <div key={g.id}>
                  <div className="lx-grow">
                    <b>{g.question}</b>
                    <p>{g.occurrences} 次未命中</p>
                  </div>
                  <button
                    className="lx-btn"
                    onClick={() => {
                      fill(g);
                      open(true);
                    }}
                  >
                    补录
                    <ArrowRight />
                  </button>
                </div>
              ))}
              {!data.gaps.length && <Empty title="暂无待补录的问题" />}
            </div>
          )}
        </section>
        <section className="lx-panel lx-stack">
          <h2>检索测试</h2>
          <p>使用当前草稿的场馆和目录范围。</p>
          <form
            className="lx-form"
            onSubmit={(e) => {
              e.preventDefault();
              const body = values(e.currentTarget);
              void run(async () =>
                reply(await post<Match>('knowledge/search', { ...body, query, sku: body.sku || 'ALL' }))
              );
            }}
          >
            <Field title="测试问题">
              <textarea
                value={query}
                onChange={(e) => {
                  write(e.target.value);
                  reply(undefined);
                }}
                rows={3}
                required
                maxLength={500}
              />
            </Field>
            <Field title="角色">
              <select name="agent" defaultValue="support">
                {Object.entries(agents).map(([k, v]) => (
                  <option value={k} key={k}>
                    {v}
                  </option>
                ))}
              </select>
            </Field>
            <Field title="商品 SKU">
              <input name="sku" placeholder="可选" />
            </Field>
            <button className="lx-btn" disabled={busy}>
              <Search />
              开始检索
            </button>
          </form>
          {answer && (
            <div className="lx-info" style={{ whiteSpace: 'pre-line' }}>
              {answer.answer || '没有匹配的资料。'}
              {answer.hits[0] && (
                <div>
                  片段 {answer.hits[0].section} · {answer.hits[0].method === 'hybrid' ? '混合检索' : '关键词'}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
      {add && (
        <Import
          close={() => open(false)}
          sources={data.sources}
          gap={gap}
          done={(d) => {
            if (gap) {
              write(gap.question);
              reply(undefined);
            }
            choose('library');
            open(false);
            show(d);
          }}
        />
      )}
      {entry && (
        <Modal title={entry.title} close={close}>
          <div className="lx-stack">
            <p>
              {types[entry.sourceType]} · {caption(entry)} · {label(entry.agent)} ·{' '}
              {collections[entry.collection]}
            </p>
            <p>
              {entry.venue === 'ALL' ? '全部场馆' : entry.venue} ·{' '}
              {entry.skuScope === 'ALL' ? '全部商品' : entry.skuScope}
            </p>
            <div className="lx-code">{entry.excerpt}</div>
            <p>
              {entry.chunkCount} 个片段 · {entry.index === 'hybrid' ? '混合索引' : '关键词索引'} · 导入耗时{' '}
              {entry.importMs} ms
            </p>
            {entry.sourceType === 'pdf' && (
              <p>
                {entry.pageCount} 页 · 扫描识别 {entry.ocrPages.length} 页 · 需复核 {entry.reviewPages.length}{' '}
                页
              </p>
            )}
            {entry.media && (
              <ExpertMedia
                hit={entry}
                path={'/api/workspace/knowledge/' + entry.id + '/attachment'}
                headers={headers(user)}
              />
            )}
            {entry.pending && !remove && (
              <div className="lx-info lx-stack">
                {entry.mayApprove ? (
                  <>
                    <label className="lx-row">
                      <input type="checkbox" checked={checked} onChange={(e) => confirm(e.target.checked)} />
                      已复核答案、附件授权、隐私和可用范围
                    </label>
                    <button
                      className="lx-btn primary"
                      disabled={!checked || busy}
                      onClick={() =>
                        run(async () => {
                          await post('knowledge/' + entry.id + '/approve', { checked });
                          close();
                        }, '答案已通过审核并发布。')
                      }
                    >
                      通过并发布
                    </button>
                  </>
                ) : (
                  '待另一位知识库编辑复核。未发布的答案不会进入检索。'
                )}
              </div>
            )}
            {entry.sourceKey && !remove && (
              <button
                className="lx-btn"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const next = await post<{ record: DocumentInfo; changed: boolean }>(
                      'knowledge/' + entry.id + '/sync'
                    );
                    show(next.record);
                    if (next.changed) reply(undefined);
                  }, '已核对授权来源，内容有变化时已重新建立索引。')
                }
              >
                同步授权来源
              </button>
            )}
            {remove ? (
              <div className="lx-form">
                <p className="lx-warn">撤回会移除当前文档索引，已发送的引用仍保留在历史会话中。</p>
                <button
                  className="lx-btn danger"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await post('knowledge/' + entry.id + '/withdraw');
                      close();
                      reply(undefined);
                    }, '已撤回资料。')
                  }
                >
                  确认撤回
                </button>
              </div>
            ) : (
              <div className="lx-between">
                <button className="lx-link danger" onClick={() => set(true)}>
                  撤回文档
                </button>
                <button
                  className="lx-btn"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      const result = await post<DocumentInfo>('knowledge/' + entry.id + '/rebuild');
                      show(result);
                    }, '混合索引已更新。')
                  }
                >
                  <RefreshCw />
                  重建混合索引
                </button>
              </div>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
