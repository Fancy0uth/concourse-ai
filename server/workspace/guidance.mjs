import { digest, check } from './base.mjs';

// A recommendation is not evidence of work done. Only identifiable steps
// from a visible manual for this exact model may become confirmations.
export function guidance(hit, sku) {
  if (!hit || !sku || sku === 'ALL' || hit.skuScope !== sku) return [];
  const parts = hit.quote
    .normalize('NFKC')
    .split(/(?:第[一二三四五六七八九十\d]+步|(?:^|[\n。;])\s*(?:Step\s*)?\d{1,2}[.、)])/i)
    .slice(1);
  return parts
    .map((part) =>
      part
        .replace(/^[\s:、,.-]+/, '')
        .split(/[。;\n]/)[0]
        .replace(/[,，\s]+$/, '')
        .trim()
    )
    .filter((s) => s && s.length <= 180 && !s.includes('…'))
    .slice(0, 5)
    .map((text) => ({ id: digest(JSON.stringify([hit.id, sku, text])), text, sku, doc: hit.id }));
}

export async function confirmedSteps(q, sku, choices, ids = []) {
  check(
    Array.isArray(ids) && ids.length <= 5 && new Set(ids).size === ids.length,
    400,
    '请逐项选择实际尝试过的步骤。'
  );
  const steps = ids.map((id) => choices?.find((step) => step.id === id && step.sku === sku));
  for (const step of steps) {
    check(
      step &&
        (await q.one(
          `SELECT 1 FROM documents WHERE NOT pending AND id=$1 AND doc->>'skuScope'=$2 AND doc->>'audience'='public' FOR SHARE`,
          [step.doc, sku]
        )),
      409,
      '排障步骤已失效，请按当前型号重新查询。'
    );
  }
  return steps.map((step) => step.text);
}
