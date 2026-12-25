import { useState } from 'react';
import { Store } from 'lucide-react';
import { Modal, Field, useDesk, err } from './core';
import { time } from '../lib/shop';

export type Branch = {
  code: string;
  name: string;
  location: string;
  observed: string;
  ttl: number;
  revision: number;
  enabled: boolean;
  allowFeed: boolean;
  sample: boolean;
  source: string;
  total: number;
  expires: string;
  stale: boolean;
};
type Preview = {
  preview: string;
  total: number;
  units: number;
  previous: number;
  stale: boolean;
  rows: { sku: string; size: string; qty: number; aisle: string }[];
  revision: number;
};
type Props = { branches: Branch[]; base: number; empty: boolean };
const header = 'sku,size,qty,aisle';
function localTime() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
}
function BranchForm({
  branches,
  base,
  branch,
  close,
}: {
  branches: Branch[];
  base: number;
  branch?: Branch;
  close: () => void;
}) {
  const { post, run, busy } = useDesk();
  const [source, edit] = useState(''),
    [issue, warn] = useState('');
  const [preview, show] = useState<Preview & { base: number }>();
  const [data, update] = useState({
    code: branch?.code || '',
    name: branch?.name || '',
    location: branch?.location || '',
    ttl: branch?.ttl || 60,
    observed: localTime(),
    sample: !!branch?.sample,
    allowFeed: !!branch?.allowFeed,
  });
  const revision = branch?.revision || 0;
  const stale = (branches.find((b) => b.code === data.code.toUpperCase())?.revision || 0) !== revision;
  const confirm = !!preview && base === preview.base && revision + 1 === preview.revision;
  function change(patch: Partial<typeof data>) {
    show(undefined);
    warn('');
    update((current) => ({ ...current, ...patch }));
  }
  return (
    <Modal title={branch ? '更新分店库存' : '新增分店'} close={close} wide>
      <form
        className="lx-stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (stale) return;
          void run(
            async () => {
              const payload = {
                ...data,
                observed: new Date(data.observed).toISOString(),
                revision,
                base,
                source,
                confirm,
                preview: confirm ? preview.preview : undefined,
              };
              const result = await post<Preview>('catalog/branches', payload);
              if (confirm) close();
              else show({ ...result, base });
            },
            confirm ? '分店快照已发布。' : undefined
          );
        }}
      >
        <div className="lx-grid2">
          <Field title="分店代码">
            <input
              aria-label="分店代码"
              placeholder="如 WEST-01"
              required
              disabled={!!branch || busy}
              maxLength={32}
              value={data.code}
              onChange={(e) => change({ code: e.target.value })}
            />
          </Field>
          <Field title="分店名称">
            <input
              aria-label="分店名称"
              required
              disabled={busy}
              maxLength={42}
              value={data.name}
              onChange={(e) => change({ name: e.target.value })}
            />
          </Field>
        </div>
        <Field title="公开地址">
          <input
            aria-label="公开地址"
            required
            disabled={busy}
            maxLength={100}
            value={data.location}
            onChange={(e) => change({ location: e.target.value })}
          />
        </Field>
        <div className="lx-grid2">
          <Field title="盘点时间（本机时区）">
            <input
              type="datetime-local"
              step="1"
              required
              disabled={busy}
              value={data.observed}
              onChange={(e) => change({ observed: e.target.value })}
            />
          </Field>
          <Field title="有效期（分钟）">
            <input
              type="number"
              min={5}
              max={10080}
              required
              disabled={busy}
              value={data.ttl}
              onChange={(e) => change({ ttl: Number(e.target.value) })}
            />
          </Field>
        </div>
        <div className="lx-row">
          <input
            type="file"
            aria-label="上传分店库存"
            accept=".json,.csv"
            disabled={busy}
            onChange={async (e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (!file) return;
              edit('');
              change({});
              try {
                if (file.size > 1300000) throw Error('文件不能超过 1.3 MB。');
                edit(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
                show(undefined);
              } catch (error) {
                warn(err(error));
              }
            }}
          />
          <a
            className="lx-link"
            download="branch.csv"
            href={'data:text/csv;charset=utf-8,' + encodeURIComponent('\uFEFF' + header + '\r\n')}
          >
            下载 CSV 表头
          </a>
        </div>
        <Field title="全量分店快照">
          <textarea
            aria-label="全量分店快照"
            rows={4}
            required
            disabled={busy}
            maxLength={1300000}
            placeholder={header + '\nBAY-JKT-01,M,8,北翼 A2'}
            value={source}
            onChange={(e) => {
              edit(e.target.value);
              change({});
            }}
          />
        </Field>
        <small>
          按本店 SKU 与规格匹配，每行一个规格，最多 4000
          行。整店替换，未列出的规格会标为未上报。过期后隐藏数量。
        </small>
        <label className="lx-check">
          <input
            type="checkbox"
            disabled={busy}
            checked={data.sample}
            onChange={(e) => change({ sample: e.target.checked })}
          />
          样例门店，访客端标明样例
        </label>
        <label className="lx-check">
          <input
            type="checkbox"
            disabled={busy}
            checked={data.allowFeed}
            onChange={(e) => change({ allowFeed: e.target.checked })}
          />
          允许当前已授权的 ERP 网关同步库存
        </label>
        {stale && <p role="alert">该分店已存在或库存有更新，请关闭窗口，选择列表中的最新版本。</p>}
        {issue && <p role="alert">{issue}</p>}
        {confirm && (
          <div className="lx-stack">
            <strong>
              将替换 {preview.previous} 个规格，发布 {preview.total} 个规格，共 {preview.units} 件
            </strong>
            {preview.stale && <p className="lx-warn">盘点已过有效期，访客看不到数量。</p>}
            <div className="lx-table">
              <table>
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th>规格</th>
                    <th>件数</th>
                    <th>货位</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((r) => (
                    <tr key={JSON.stringify([r.sku, r.size])}>
                      <td>{r.sku}</td>
                      <td>{r.size}</td>
                      <td>{r.qty}</td>
                      <td>{r.aisle}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {preview.total > 8 && <small>仅列前 8 个规格。</small>}
          </div>
        )}
        <div className="lx-row">
          <button className="lx-btn primary" disabled={busy || stale || !source.trim()}>
            {confirm ? '确认发布分店' : '预览分店库存'}
          </button>
          <button type="button" className="lx-btn" disabled={busy} onClick={close}>
            取消
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function Branches({ branches, base, empty }: Props) {
  const [open, toggle] = useState(false),
    [editor, edit] = useState<Branch | null>(),
    [pending, disable] = useState<Branch>();
  const { run, post, busy } = useDesk();
  return (
    <>
      <button className="lx-btn" onClick={() => toggle(true)}>
        <Store />
        分店查货
      </button>
      {open && editor === undefined && !pending && (
        <Modal title="分店查货" close={() => toggle(false)} wide>
          <div className="lx-stack">
            <p>分店只供查询和到店核对，订单和结算仍归本店。发布后大屏、手机和文字客服可查询。</p>
            {empty && <p>请先在本店导入商品和规格。</p>}
            <button className="lx-btn primary" disabled={empty || busy} onClick={() => edit(null)}>
              新增分店
            </button>
            {branches.map((b) => (
              <section className="lx-panel lx-stack" key={b.code}>
                <div className="lx-between">
                  <strong>
                    {b.name} · {b.code} · v{b.revision}
                  </strong>
                  <span>
                    {!b.enabled ? '已停用' : Date.parse(b.expires) <= Date.now() ? '数据过期' : '已开放'}
                  </span>
                </div>
                <small>
                  {b.location} · {b.total} 个规格 · {b.source}
                  {b.allowFeed ? ' · 允许网关同步' : ''}
                </small>
                <p>
                  盘点于 {time(b.observed)} · 有效至 {time(b.expires)}
                </p>
                <div className="lx-row">
                  <button type="button" className="lx-btn" onClick={() => edit(b)}>
                    {b.enabled ? '更新库存' : '重新发布'}
                  </button>
                  {b.enabled && (
                    <button type="button" className="lx-btn" onClick={() => disable(b)}>
                      停用分店
                    </button>
                  )}
                </div>
              </section>
            ))}
          </div>
        </Modal>
      )}
      {pending && (
        <Modal title="停用分店" close={() => disable(undefined)}>
          <p>确认从访客查询中移除「{pending.name}」并停止该分店同步？</p>
          <button
            className="lx-btn primary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await post('catalog/branches/disable', { code: pending.code, revision: pending.revision });
                disable(undefined);
              }, '已停止分店查询与同步。')
            }
          >
            确认停用
          </button>
        </Modal>
      )}
      {editor !== undefined && (
        <BranchForm
          branches={branches}
          base={base}
          branch={editor || undefined}
          close={() => edit(undefined)}
        />
      )}
    </>
  );
}
