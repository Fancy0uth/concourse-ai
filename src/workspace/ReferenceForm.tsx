import { useState, useRef, useEffect } from 'react';
import { Field, Modal, useDesk, err } from './core';
import type { Stock } from './Catalogue';
import { still, vector, visionModel } from '../lib/visual';

export function ReferenceForm({ product: p, close }: { product: Stock; close: () => void }) {
  const [consent, allow] = useState(false),
    [proof, note] = useState('');
  const [working, spin] = useState(false),
    [issue, warn] = useState(''),
    [vectors, set] = useState<string[]>([]);
  const [removing, remove] = useState(false);
  const preview = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  useEffect(
    () => () => {
      seq.current++;
    },
    []
  );
  const { busy, run, post } = useDesk();
  async function encode(files: File[]) {
    warn('');
    set([]);
    preview.current?.replaceChildren();
    const id = ++seq.current;
    if (files.length < 1 || files.length > 3) {
      warn('一次请选择 1 至 3 张图片。');
      return;
    }
    spin(true);
    try {
      const next: string[] = [];
      for (const file of files) {
        const canvas = await still(file);
        if (id !== seq.current) return;
        const value = await vector(canvas);
        if (id !== seq.current) return;
        if (next.includes(value)) throw Error('请勿重复选择同一张参考图。');
        next.push(value);
        canvas.style.cssText = 'max-width:28%;max-height:108px;object-fit:contain;border-radius:10px';
        preview.current?.appendChild(canvas);
      }
      set(next);
    } catch (e) {
      if (id === seq.current)
        warn(/[\u4e00-\u9fff]/.test(err(e)) ? err(e) : '无法提取特征，请检查本机模型和图片格式。');
    } finally {
      if (id === seq.current) spin(false);
    }
  }
  function save(clear: boolean) {
    void run(
      async () => {
        await post('catalog/reference', {
          sku: p.sku,
          version: p.version,
          revision: p.visualRevision,
          vectors: clear ? [] : vectors,
          model: visionModel,
          proof,
          consent,
          remove: clear,
        });
        close();
      },
      clear ? '已撤下参考图特征。' : '图片查找已更新。'
    );
  }
  return (
    <Modal title="商品参考图" close={close}>
      <form
        className="lx-stack"
        onSubmit={(e) => {
          e.preventDefault();
          save(false);
        }}
      >
        <div>
          <b>{p.name}</b>
          <p className="lx-hint">
            {p.sku} · 当前有 {p.referenceCount} 张参考图
          </p>
        </div>
        <p className="lx-hint">
          请选用已获授权、没有人物或个人信息的实物照片。建议使用不同角度、简洁背景。浏览器仅提交特征值，启用找货的渠道可读取这些特征。保存会替换原有参考。
        </p>
        <Field title="参考图" help="最多 3 张 JPG、PNG 或 WebP，每张 8 MB 以内。">
          <input
            type="file"
            aria-label="参考图文件"
            multiple
            disabled={busy || working}
            accept="image/jpeg,image/png,image/webp"
            onChange={(e) => {
              const files = [...(e.target.files || [])];
              e.target.value = '';
              allow(false);
              remove(false);
              void encode(files);
            }}
          />
        </Field>
        <div className="lx-row" ref={preview} />
        {issue && (
          <div role="alert" className="lx-error">
            {issue}
          </div>
        )}
        <span role="status">
          {working ? '正在本机提取…' : vectors.length ? '已提取 ' + vectors.length + ' 张参考图特征' : ''}
        </span>
        <Field title="授权凭据编号" help="填写可供内部复核的编号，请勿填写密钥、姓名或联系方式。">
          <input required value={proof} maxLength={90} onChange={(e) => note(e.target.value)} />
        </Field>
        <label className="lx-row">
          <input type="checkbox" checked={consent} onChange={(e) => allow(e.target.checked)} />
          有权公开这些商品特征并用于图片检索
        </label>
        <div className="lx-row">
          <button
            className="lx-btn primary"
            disabled={working || busy || !vectors.length || !proof.trim() || !consent}
          >
            保存参考图特征
          </button>
          {!!p.referenceCount && (
            <button
              type="button"
              className="lx-btn"
              disabled={working || busy}
              onClick={() => (removing ? save(true) : remove(true))}
            >
              {removing ? '确认撤下特征' : '撤下参考图'}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}
