import { createDefaultState } from '../server/seed.mjs';
import { openingCatalog } from '../server/catalog.mjs';
import { sampleManual } from './sample-manual.mjs';
import { validate } from '../server/wayfinding.mjs';
import network from '../server/t2-network.json' with { type: 'json' };

// Static data is an allowlist. Never walk a data directory or contact a running service.
export async function demoInputs() {
  const state = createDefaultState();
  const { title, chunks } = await sampleManual();
  const catalog = openingCatalog(state.inventory)
    .filter(item => ['Apparel', 'Running', 'Racing'].includes(item.category))
    .map(({ sku, name, category, family, tint, color, price, aisle, stockBySize, highlight, rating, badge, currency }) =>
      ({ sku, name, category, family, tint, color, price, aisle, stockBySize, highlight, rating, badge, currency }));
  if (catalog.length !== 16 || chunks.length !== 3) throw Error('Review sample changes before publishing.');
  return { catalog, network: validate(network), manual: { title, chunks } };
}
