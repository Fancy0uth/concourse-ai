import coats from '../../server/coats.json';
import { useRef, useState } from 'react';
import { checkedCharts } from '../lib/sizeCharts';
import { Upload, Download } from 'lucide-react';
import { Modal, Field, useDesk, money, err } from './core';

const template =
  'sku,name,category,price,size,qty,aisle,highlight,family,color,tint,barcode,finish,widthMm,lengthMm,baseSize,dimensionSource,centerBackSleeveMm\r\n';
const example =
  template +
  'BAY-JKT-01,海岸防风衣,服装,369.00,M,8,东区 2F,轻量防风,JACKET,海蓝,#335675,6901234567892,,540,700,M,样例版型表,\r\n' +
  'BAY-JKT-01,海岸防风衣,服装,369.00,L,3,东区 2F,轻量防风,JACKET,海蓝,#335675,6901234567892,,570,720,M,样例版型表,\r\n';
const winter = JSON.stringify(
  coats.flatMap(({ stockBySize, ...item }) =>
    Object.entries(stockBySize).map(([size, qty]) => ({ ...item, size, qty }))
  ),
  null,
  2
);
const furniture =
  'sku,name,category,price,size,qty,aisle,family,finish\r\n' +
  'BAY-SEAT,海岸单椅,家居,679,海水蓝,5,A01,CHAIR,#2565c7\r\n' +
  'BAY-SEAT,海岸单椅,家居,679,珊瑚粉,3,A01,CHAIR,#eb736d\r\n' +
  'BAY-TABLE,原野小几,家居,339,松木,6,A02,TABLE,#df9a65\r\n' +
  'BAY-LAMP,和风立灯,家居,129,浅藤黄,2,A03,LAMP,#ffe0a0\r\n';
export type StoreProfile = { name: string; revision: number; count: number };
type Preview = {
  preview: string;
  measured: number;
  removedCharts: number;
  sources: { id: string; sha256: string; url: string; readAt: string; input?: 'file' }[];
  rows: number;
  units: number;
  added: number;
  total: number;
  summary: {
    sku: string;
    name: string;
    price: number;
    qty: number;
    update: boolean;
    dimensions?: Record<string, { widthMm?: number; lengthMm?: number; centerBackSleeveMm?: number }>;
    baseSize?: string;
    dimensionSource?: string;
  }[];
};
export function InventoryImport({ profile, finish }: { profile: StoreProfile; finish: () => void }) {
  const [source, edit] = useState(''),
    [name, rename] = useState(profile.name);
  const [publicSpecs, setOnline] = useState(false);
  const [files, setFiles] = useState<File[]>();
  const version = useRef(0);
  const attach = (online: boolean) => {
    setOnline(online);
    setFiles(undefined);
  };
  const [sample, mark] = useState(false),
    [problem, warn] = useState('');
  const [preview, show] = useState<Preview & { revision: number }>();
  const { post, busy, run } = useDesk();
  const changed = () => {
    version.current++;
    show(undefined);
    warn('');
  };
  const stale = preview && profile.revision !== preview.revision;
  const [open, toggle] = useState(false);
  const close = () => {
    toggle(false);
    edit('');
    mark(false);
    attach(false);
    changed();
  };
  return (
    <>
      <button
        className="lx-btn"
        onClick={() => {
          rename(profile.name);
          toggle(true);
        }}
      >
        <Upload />
        导入商品
      </button>
      {open && (
        <Modal title="导入门店库存" close={close} wide>
          <form
            className="lx-stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (busy || (files && !files.length)) return;
              const request = ++version.current;
              const confirm = !!preview && !stale;
              void run(
                async () => {
                  const localSpecs = files && await checkedCharts(files);
                  if (version.current !== request) return;
                  const payload = {
                    store: name,
                    revision: profile.revision,
                    source,
                    sample,
                    publicSpecs,
                    localSpecs,
                    preview: confirm ? preview.preview : undefined,
                    confirm,
                  };
                  if (new TextEncoder().encode(JSON.stringify(payload)).length > 2 * 1024 * 1024)
                    throw Error('目录与规格表合计超过 2 MB，请按完整款式分批导入。');
                  const result = await post<Preview>('catalog/import', payload);
                  if (confirm) {
                    close();
                    finish();
                  } else if (version.current === request) show({ ...result, revision: profile.revision });
                },
                confirm ? '目录已更新。请核对价格、货位和规格。' : undefined
              );
            }}
          >
            <Field title="门店名称">
              <input
                value={name}
                onChange={(e) => {
                  rename(e.target.value);
                  changed();
                }}
                required
                maxLength={42}
              />
            </Field>
            <div className="lx-row">
              <a
                className="lx-btn"
                href={'data:text/csv;charset=utf-8,' + encodeURIComponent('\uFEFF' + template)}
                download="catalog.csv"
              >
                <Download />
                CSV 表头
              </a>
              <button
                type="button"
                className="lx-link"
                onClick={() => {
                  edit(example);
                  mark(true);
                  attach(false);
                  changed();
                }}
              >
                填入两行样例
              </button>
              <button
                type="button"
                className="lx-link"
                onClick={() => {
                  edit(furniture);
                  mark(true);
                  attach(false);
                  changed();
                }}
              >
                填入空间搭配样例
              </button>
              <button
                type="button"
                className="lx-link"
                onClick={() => {
                  edit(winter);
                  mark(true);
                  attach(false);
                  changed();
                }}
              >
                填入冬装试穿样例
              </button>
              <input
                aria-label="上传目录文件"
                type="file"
                accept=".csv,.json"
                disabled={busy}
                onChange={async (e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = '';
                  if (!file) return;
                  changed();
                  edit('');
                  attach(false);
                  const selection = version.current;
                  try {
                    if (file.size > 1300000) throw Error('请分批导入，每个文件不超过 1.3 MB。');
                    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
                    if (version.current !== selection) return;
                    edit(text);
                    show(undefined);
                  } catch (error) {
                    if (version.current === selection) warn(err(error));
                  }
                }}
              />
            </div>
            <Field title="UTF-8 CSV 或 JSON 数组">
              <textarea
                aria-label="导入内容"
                rows={6}
                required
                maxLength={1300000}
                value={source}
                placeholder={template}
                onChange={(e) => {
                  edit(e.target.value);
                  changed();
                }}
              />
            </Field>
            <small>
              前七列必填。每行一个规格，单价用元。最多 2000 行。更新已有 SKU 时提供全部规格，数量填 0
              可停售。文件外的商品保持原样。空间搭配使用家居类的 CHAIR、TABLE、LAMP，按规格填写 finish
              色号，例如 #2565c7。
            </small>
            <details>
              <summary className="cursor-pointer font-medium">试穿尺码表（可选）</summary>
              <p className="my-2 text-sm">
                每行对应一个规格，单位为毫米。服装填 widthMm（平铺胸宽）和 lengthMm（衣长），眼镜只填镜框总宽
                widthMm，跑鞋只填鞋底全长 lengthMm。同款需填全，可另填基准尺码 baseSize 和对客可见的来源
                dimensionSource。长袖外套可另填 centerBackSleeveMm（从后领中心经肩至袖口），同款需全部填写或全部留空。
              </p>
              <label className="lx-check">
                <input
                  type="checkbox"
                  checked={publicSpecs}
                  disabled={busy}
                  onChange={(e) => {
                    attach(e.target.checked);
                    changed();
                  }}
                />
                从公开 PDF 补充 BC3001、5000 短袖和 JST56、JST70 外套尺寸
              </label>
              <small>联网时只从 storessimple.com 读取固定规格表，不会向其发送门店信息、价格和库存。</small>
              <label className="lx-check">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={files !== undefined}
                  onChange={(e) => {
                    setOnline(false);
                    setFiles(e.target.checked ? [] : undefined);
                    changed();
                  }}
                />
                使用本地原始 PDF 补充尺寸
              </label>
              {files && (
                <div className="lx-stack my-2 rounded-lg border border-slate-200 p-3">
                  <small id="chart-hint">
                    每个匹配款号选一份原表，可多选。预览和确认前浏览器先比对版本，再把通过核验的原件交给工作台解析。
                    仅保存尺寸和来源，工作台不会联网取表。
                  </small>
                  <input
                    aria-label="选择本地规格 PDF"
                    aria-describedby="chart-hint"
                    type="file"
                    multiple
                    accept=".pdf,application/pdf"
                    disabled={busy}
                    className="w-full min-w-0"
                    onChange={(e) => {
                      const list = Array.from(e.currentTarget.files || []);
                      e.currentTarget.value = '';
                      if (!list.length) return;
                      changed();
                      setFiles(list.length <= 4 ? list : []);
                      if (list.length > 4) warn('最多选择 4 份原始规格表。');
                    }}
                  />
                  <small role="status">{files.length ? `已选择 ${files.length} 份，重新选择会替换全部文件。` : '尚未选择原表'}</small>
                </div>
              )}
              <small>
                两种来源都只匹配 BC3001、5000、JST56、JST70，SKU 可带短横线或下划线后缀。
                JST56 和 JST70 的 family 填 JACKET。请核对货品，同款已有尺寸时只保留一种来源。
              </small>
            </details>
            <label className="lx-check">
              <input
                type="checkbox"
                checked={sample}
                onChange={(e) => {
                  mark(e.target.checked);
                  changed();
                }}
              />
              这是样例数据，在访客端标注
            </label>
            {problem && <p className="lx-error">{problem}</p>}
            {stale && <p className="lx-warn">库存已变化，请重新预览。</p>}
            {preview && !stale && (
              <>
                <strong>
                  新增 {preview.added} 款 · 更新 {preview.total - preview.added} 款 · {preview.rows} 个规格 ·
                  共 {preview.units} 件
                </strong>
                {preview.measured > 0 && (
                  <small>有 {preview.measured} 款采用商品尺寸表。请核对基准、尺寸与来源后再导入。</small>
                )}
                {preview.sources.map((ref) => (
                  <small key={ref.id}>
                    <a href={ref.url} rel="noreferrer noopener" target="_blank" className="lx-link">
                      查看 {ref.id} 规格 PDF
                    </a>{' '}
                    · {ref.input === 'file' ? '本地原表' : '联网读取'} · 已核对文件 {ref.sha256.slice(0, 12)} · {new Date(ref.readAt).toLocaleString('zh-CN')}
                  </small>
                ))}
                {preview.removedCharts > 0 && (
                  <p className="lx-warn">
                    继续导入会移除 {preview.removedCharts} 款未重新提供的尺寸表，试穿将使用示意比例。
                  </p>
                )}
                <div className="lx-table">
                  <table>
                    <thead>
                      <tr>
                        <th>商品</th>
                        <th>单价</th>
                        <th>合计</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.summary.map((i) => (
                        <tr key={i.sku}>
                          <td>
                            {i.name}
                            <small>{i.sku}</small>
                            {i.dimensions && (
                              <details>
                                <summary className="cursor-pointer">核对尺寸 · {i.baseSize} 码为基准</summary>
                                <small>{i.dimensionSource || '门店文件'} · 毫米</small>
                                {Object.entries(i.dimensions).map(([size, m]) => (
                                  <small key={size}>
                                    {size} 码{m.widthMm ? ' · 宽 ' + m.widthMm : ''}
                                    {m.lengthMm ? ' · 长 ' + m.lengthMm : ''}
                                    {m.centerBackSleeveMm ? ' · 后领至袖口 ' + m.centerBackSleeveMm : ''}
                                  </small>
                                ))}
                              </details>
                            )}
                          </td>
                          <td>{money(i.price)}</td>
                          <td>{i.qty}</td>
                          <td>{i.update ? '更新' : '新增'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {preview.total > 12 && <small>列表仅展示前 12 款。</small>}
              </>
            )}
            <div className="lx-row">
              <button type="submit" className="lx-btn primary" disabled={busy || !source.trim() || files?.length === 0}>
                {preview && !stale ? '确认导入' : '预览导入'}
              </button>
              <button type="button" disabled={busy} className="lx-btn" onClick={close}>
                取消
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
