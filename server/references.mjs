import { createHash } from 'node:crypto';

export const visionModel = 'mobilenet-v3-small-bbbb4c51';
export const identity = (item) =>
  createHash('sha256')
    .update(
      JSON.stringify([item.sku, item.name, item.category, item.family, item.color, item.tint, item.barcode])
    )
    .digest('hex');

function linked(db, items) {
  const refs = new Map(
    db
      .prepare('SELECT * FROM visual_refs')
      .all()
      .map((row) => [row.sku, row])
  );
  return items.map((item) => {
    const row = refs.get(item.sku);
    const active = row && row.model === visionModel && row.signature === identity(item);
    return { item, revision: row?.revision || 0, vectors: active ? JSON.parse(row.vectors) : [] };
  });
}
export function visualInventory(db, items) {
  return linked(db, items).map(({ item, revision, vectors }) => ({
    ...item,
    visualRevision: revision,
    referenceCount: vectors.length,
  }));
}
export function visualCatalog(db, items) {
  return {
    model: visionModel,
    items: linked(db, items).map(({ item, vectors }) => ({
      sku: item.sku,
      name: item.name,
      barcode: item.barcode,
      vectors,
    })),
  };
}
