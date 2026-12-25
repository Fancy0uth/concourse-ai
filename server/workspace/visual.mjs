import { check, str, clean } from './base.mjs';
import { identity, visionModel } from '../references.mjs';

function validVector(encoded) {
  if (typeof encoded !== 'string' || encoded.length !== 1368) return false;
  const raw = Buffer.from(encoded, 'base64');
  if (raw.length !== 1024 || raw.toString('base64') !== encoded) return false;
  const numbers = new Int8Array(raw);
  return (
    numbers.some((n) => Math.abs(n) === 127) &&
    !numbers.includes(-128) &&
    numbers.filter((n) => n !== 0).length >= 8
  );
}
export function registerVisual(api, authorize, get) {
  api.post(
    '/catalog/reference',
    authorize('catalog', async (q, u, req) => {
      const { sku, revision, version, vectors, consent, model } = req.body;
      const { shop, state } = get(q.org);
      const item = state.inventory.find((i) => i.sku === str(sku, 64));
      check(item && item.version === version, 409, '商品已更新，请刷新后重新选择。');
      check(
        model === visionModel &&
          Array.isArray(vectors) &&
          vectors.length <= 3 &&
          vectors.every(validVector) &&
          new Set(vectors).size === vectors.length,
        422,
        '请使用当前识别模型生成最多 3 张不同的参考图特征。'
      );
      check(vectors.length ? consent === true : req.body.remove === true, 422, '请确认授权或撤下操作。');
      const proof = vectors.length ? clean(req.body.proof, 90) : '';
      const db = shop.db;
      shop.tx(() => {
        const old = db.prepare('SELECT revision FROM visual_refs WHERE sku=?').get(sku);
        check((old?.revision || 0) === revision, 409, '参考图已更新，请刷新后重试。');
        if (vectors.length) {
          const count = db
            .prepare("SELECT COUNT(*) AS n FROM visual_refs WHERE sku<>? AND vectors<>'[]'")
            .get(sku).n;
          check(count < 500, 409, '当前版本最多可为 500 款商品启用图片查找。');
        }
        db.prepare(
          `INSERT INTO visual_refs(sku,revision,signature,model,vectors,author,proof,updated) VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(sku) DO UPDATE SET revision=excluded.revision,signature=excluded.signature,model=excluded.model,
        vectors=excluded.vectors,author=excluded.author,proof=excluded.proof,updated=excluded.updated`
        ).run(
          sku,
          revision + 1,
          identity(item),
          model,
          JSON.stringify(vectors),
          u.actor,
          proof,
          new Date().toISOString()
        );
      });
      await q.audit(vectors.length ? 'catalog.reference' : 'catalog.clearReference', sku, {
        revision: revision + 1,
        count: vectors.length,
        proof,
      });
      q.notify('admin');
      return { revision: revision + 1 };
    })
  );
}
