import { InventoryImport, type StoreProfile } from './InventoryImport';
import { Branches, type Branch } from './Branches';
import { ReferenceForm } from './ReferenceForm';
import { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Download, ExternalLink, Plus, QrCode } from 'lucide-react';
import {
  Badge,
  checked,
  Copy,
  Empty,
  Field,
  headers,
  Heading,
  Loading,
  Modal,
  money,
  stamp,
  useData,
  useDesk,
  values,
  cents,
} from './core';

export type Stock = {
  visualRevision?: number;
  referenceCount?: number;
  source?: string;
  stockSources?: Record<string, string>;
  sku: string;
  name: string;
  version: number;
  updatedAt: string;
  stockBySize: Record<string, number>;
  price: number;
  aisle: string;
};
type Tag = {
  id: string;
  sku: string;
  title: string;
  batch: string;
  store: string;
  enabled: boolean;
  url: string;
  scans: number;
};
export type CatalogueData = {
  profile: StoreProfile;
  branches: Branch[];
  inventory: Stock[];
  active: boolean;
  tags: Tag[];
};
export default function Catalogue() {
  const { data, issue, again } = useData<CatalogueData>('catalog');
  const { run, post, user, busy } = useDesk();
  const [mode, view] = useState('tags'),
    [filter, search] = useState('');
  const [product, select] = useState<Stock>(),
    [peek, show] = useState<Tag>();
  const [ids, choose] = useState<string[]>([]);
  const [batch, create] = useState(false);
  const [reference, editReference] = useState<Stock>();
  if (!data) return <Loading issue={issue} again={again} />;
  const match = (str: string) => str.toLowerCase().includes(filter.trim().toLowerCase());
  const catalog = data.inventory.filter((p) => match(p.sku + ' ' + p.name));
  const tags = data.tags.filter((t) => match([t.sku, t.batch, t.title, t.store].join(' ')));
  const selected = tags.filter((t) => t.enabled && ids.includes(t.id));
  const available = tags.filter((t) => t.enabled);
  const toggle = (id: string) => choose(ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]);
  const download = async (format: string) => {
    const body = { ids: selected.map((t) => t.id), format };
    const response = await checked(
      await fetch('/api/workspace/tags/export', {
        method: 'POST',
        headers: headers(user, body),
        body: JSON.stringify(body),
      })
    );
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.download = 'livex-tags.' + format;
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  };
  return (
    <>
      <Heading
        title="商品与包装码"
        help={data.profile.name + ' · 按门店和批次管理入口。库存来源见各商品，结算限沙盒。'}
      >
        <InventoryImport profile={data.profile} finish={() => view('stock')} />
        <Branches branches={data.branches} base={data.profile.revision} empty={!data.inventory.length} />
        <button className="lx-btn primary" disabled={!data.inventory.length} onClick={() => create(true)}>
          <Plus />
          批量建码
        </button>
      </Heading>
      <section className="lx-panel flush">
        <div className="lx-between lx-pad">
          <div className="lx-tabs">
            <button aria-pressed={mode === 'tags'} onClick={() => view('tags')}>
              包装码 · {data.tags.length}
            </button>
            <button aria-pressed={mode === 'stock'} onClick={() => view('stock')}>
              商品库存 · {data.inventory.length}
            </button>
          </div>
          <div>
            <input
              placeholder="搜索名称、SKU 或批次"
              aria-label="搜索商品或批次"
              value={filter}
              onChange={(e) => search(e.target.value)}
            />
          </div>
        </div>
        {mode === 'tags' ? (
          <>
            {!data.active && <div className="lx-warn">包装码渠道尚未上线。请在发布页开启后再使用。</div>}
            {tags.length ? (
              <>
                <div className="lx-between lx-pad">
                  <span>已选 {selected.length} 个可用码</span>
                  <div className="lx-row">
                    {['pdf', 'svg'].map((k) => (
                      <button
                        key={k}
                        disabled={busy || !selected.length}
                        className="lx-btn"
                        onClick={() => run(() => download(k))}
                      >
                        <Download />
                        导出 {k.toUpperCase()}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="lx-table">
                  <table>
                    <thead>
                      <tr>
                        <th>
                          <input
                            type="checkbox"
                            aria-label="勾选本页可用码"
                            checked={!!available.length && available.length === selected.length}
                            onChange={() =>
                              choose(available.length === selected.length ? [] : available.map((t) => t.id))
                            }
                          />
                        </th>
                        <th>商品</th>
                        <th>批次 / 门店</th>
                        <th>扫码</th>
                        <th>状态</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tags.map((t) => (
                        <tr key={t.id}>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={'选择 ' + t.batch}
                              checked={t.enabled && ids.includes(t.id)}
                              disabled={!t.enabled}
                              onChange={() => toggle(t.id)}
                            />
                          </td>
                          <td>
                            {t.title}
                            <small>{t.sku}</small>
                          </td>
                          <td>
                            {t.batch}
                            <small>{t.store}</small>
                          </td>
                          <td>{t.scans}</td>
                          <td>
                            <Badge value={t.enabled ? 'yes' : 'disabled'}>
                              {t.enabled ? '可用' : '已停用'}
                            </Badge>
                          </td>
                          <td>
                            <div className="lx-row">
                              <button className="lx-link" onClick={() => show(t)} disabled={!t.enabled}>
                                <QrCode />
                                查看码
                              </button>
                              <button
                                disabled={busy}
                                className="lx-link"
                                onClick={() =>
                                  run(
                                    () => post('tags/' + t.id + '/status', { enabled: !t.enabled }),
                                    '包装码状态已更新。'
                                  )
                                }
                              >
                                {t.enabled ? '停用' : '恢复'}
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <Empty icon={QrCode} title={filter ? '没有匹配的包装码' : '还没有包装码'}>
                <p>
                  {data.inventory.length
                    ? '选择商品并填写批次，即可生成并导出二维码。'
                    : '先导入商品，再为门店和批次创建包装码。'}
                </p>
                <button className="lx-btn" disabled={!data.inventory.length} onClick={() => create(true)}>
                  创建包装码
                </button>
              </Empty>
            )}
          </>
        ) : (
          <div className="lx-table">
            <table>
              <thead>
                <tr>
                  <th>商品 / 编号</th>
                  <th>单价</th>
                  <th>库存</th>
                  <th>最近更新</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {catalog.map((p) => (
                  <tr key={p.sku}>
                    <td>
                      {p.name}
                      <small>
                        {p.sku} · v{p.version} · {p.source}
                      </small>
                    </td>
                    <td>{money(Math.round(p.price * 100))}</td>
                    <td>
                      {Object.entries(p.stockBySize)
                        .map(
                          ([s, n]) => s + ' × ' + n + (p.stockSources?.[s] ? ' · ' + p.stockSources[s] : '')
                        )
                        .join('，')}
                    </td>
                    <td>{stamp(p.updatedAt)}</td>
                    <td>
                      <button className="lx-link" onClick={() => select(p)}>
                        调整库存
                      </button>
                      <button className="lx-link" onClick={() => editReference(p)}>
                        参考图 · {p.referenceCount || 0}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {reference && <ReferenceForm product={reference} close={() => editReference(undefined)} />}
      {batch && (
        <Modal title="批量创建包装码" close={() => create(false)}>
          <form
            className="lx-form"
            onSubmit={(e) => {
              e.preventDefault();
              const input = values(e.currentTarget);
              const batches = [
                ...new Set(
                  input.batch
                    .split(/[\n，,]/)
                    .map((l) => l.trim())
                    .filter(Boolean)
                ),
              ];
              void run(async () => {
                const r = await post<{ tags: Tag[] }>('tags', {
                  items: batches.map((batch) => ({ ...input, batch })),
                });
                choose(r.tags.map((t) => t.id));
                create(false);
                search('');
                view('tags');
              }, '包装码已生成，可查看或导出。');
            }}
          >
            <Field title="商品">
              <select name="sku" defaultValue="WYZE-CAM-V4">
                {data.inventory.map((p) => (
                  <option key={p.sku} value={p.sku}>
                    {p.sku} · {p.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field title="入口标题">
              <input name="title" placeholder="例如 摄像机开箱助手" maxLength={80} required />
            </Field>
            <Field title="门店">
              <input name="store" defaultValue={data.profile.name} maxLength={60} required />
            </Field>
            <Field title="生产批次" help="一行一个批次，每次最多 100 个。">
              <textarea name="batch" required rows={4} placeholder={'A01\nA02'} />
            </Field>
            <button disabled={busy} className="lx-btn primary">
              生成包装码
            </button>
          </form>
        </Modal>
      )}
      {peek && (
        <Modal close={() => show(undefined)} title={peek.title}>
          <div className="lx-form">
            <p>
              {peek.sku} · {peek.batch} · {peek.store}
            </p>
            <QRCodeSVG
              value={peek.url}
              title="包装码"
              aria-label="包装码"
              marginSize={4}
              size={226}
              style={{ alignSelf: 'center', maxWidth: '100%' }}
            />
            <div className="lx-code">{peek.url}</div>
            <div className="lx-row">
              <Copy value={peek.url} title="复制地址" />
              {data.active && (
                <a className="lx-btn primary" href={peek.url} target="_blank" rel="noreferrer">
                  <ExternalLink />
                  打开商品页面
                </a>
              )}
            </div>
            {peek.url.includes('127.0.0.1') && <small>本机回环地址仅用于本机浏览器验证。</small>}
          </div>
        </Modal>
      )}
      {product && <StockEditor item={product} close={() => select(undefined)} />}
    </>
  );
}
function StockEditor({ item, close }: { item: Stock; close: () => void }) {
  const { busy, run, post } = useDesk();
  const [size, pick] = useState(Object.keys(item.stockBySize)[0]);
  return (
    <Modal close={close} title="调整门店商品">
      <form
        className="lx-form"
        onSubmit={(e) => {
          e.preventDefault();
          const input = values(e.currentTarget);
          void run(async () => {
            await post('catalog/stock', {
              sku: item.sku,
              version: item.version,
              price: cents(input.price),
              qty: Number(input.qty),
              reason: input.reason,
              size,
            });
            close();
          }, '库存和价格已更新。');
        }}
      >
        <b>
          {item.name} · v{item.version}
        </b>
        <Field title="规格">
          <select value={size} onChange={(e) => pick(e.target.value)}>
            {Object.keys(item.stockBySize).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </Field>
        <Field title="该规格库存">
          <input
            name="qty"
            type="number"
            key={size}
            defaultValue={item.stockBySize[size]}
            min={0}
            max={100000}
            required
          />
        </Field>
        <Field title="全规格单价（元）">
          <input type="number" name="price" min={1} step=".01" defaultValue={item.price} required />
        </Field>
        <Field title="调整原因">
          <input name="reason" maxLength={100} required />
        </Field>
        <button disabled={busy} className="lx-btn primary">
          保存库存
        </button>
      </form>
    </Modal>
  );
}
