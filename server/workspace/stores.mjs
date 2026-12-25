import { writeFileSync, renameSync } from 'node:fs';
import { suggest } from './semantic.mjs';
import { visualInventory } from '../references.mjs';
import { registerVisual } from './visual.mjs';
import { inventoryRoutes } from './inventory.mjs';
import { branchStore } from './branches.mjs';
import { ensureVenue } from './venue.mjs';
import { readStore } from './store-identity.mjs';
import { join } from 'node:path';
import express from 'express';
import QRCode from 'qrcode';
import PDFDocument from 'pdfkit';
import { createDefaultState } from '../seed.mjs';
import { coverUrl } from './portraits.mjs';
import { installVisits } from '../visits.mjs';
import { createCommerce } from '../commerce.mjs';
import { installMedia } from '../media.mjs';
import { check, uuid, clean, token, redact, fundsGuard, Problem } from './base.mjs';

function guardStore(fn) {
  try {
    return fn();
  } catch (e) {
    if (e.expose) throw new Problem(e.status, e.message);
    throw e;
  }
}

export function tenantStores(context) {
  const { home, db, knowledge, origin } = context;
  const loaded = new Map();
  function open(org) {
    const root = join(home, 'stores', uuid(org));
    const file = join(root, 'visits.json');
    const local = readStore(home, org);
    const { venues, inventory, avatars, guardrails } = createDefaultState();
    const state = {
      venues: local.trial === false ? [] : venues,
      network:
        local.trial === false
          ? {
              name: '尚未配置场馆',
              custom: true,
              revision: 0,
              floors: [],
              nodes: [],
              edges: [],
              notices: [],
              venues: [],
            }
          : undefined,
      emptyStore: local.trial === false,
      inventory: local.trial === false ? [] : inventory,
      avatars,
      guardrails,
      visits: local.visits,
      qrCodes: [],
      avatarRuntime: {},
      analytics: {
        totalInteractions: 0,
        physicalKioskInteractions: 0,
        digitalInteractions: 0,
        qrConnectInteractions: 0,
        qrHandoffs: 0,
        ...local.analytics,
      },
    };
    local.analytics = state.analytics;
    function persist() {
      writeFileSync(file + '.tmp', JSON.stringify(local), { mode: 0o600 });
      renameSync(file + '.tmp', file);
    }
    const onChange = () => db.events.emit(org + ':admin');
    const router = express.Router();
    const shop = createCommerce({
      state,
      dataDir: root,
      persist,
      onChange,
      recordOrder: (local, receipt, revision) => context.sales.record(local, org, receipt, revision),
    });
    context.sales?.initialize(shop.db);
    const branches = branchStore(shop, state);
    const kb = {
      search: (text, scope, req) => db.tx(org, null, (q) => knowledge.search(q, text, req.lx.config, scope)),
      legacyManual: () => null,
      suggest: (text, req) => suggest(context.selector, state, req.lx.config, text, true),
    };
    const visits = installVisits(router, {
      branches,
      state,
      persist,
      sanitize: redact,
      knowledge: kb,
      guard: fundsGuard,
      onChange,
    });
    shop.visits(router);
    router.post('/api/visit/branches', (req, res) =>
      res.json({ stores: branches.lookup(req.body.sku, req.body.size) })
    );
    installMedia(router, {
      relay: context.relay,
      interpreter: context.interpreter,
      sanitize: redact,
      hasVisit: visits.hasVisit,
      publicMap: () => state.venues,
      publicCatalog: (req) => visits.owned(req)?.kind === 'screen' ? state.inventory : [],
      preferred: () => null,
    });
    async function mount(req, res, next) {
      const { channel, config } = req.lx;
      check(channel === 'qr' || channel === 'kiosk', 403, '此渠道无终端权限。');
      if (req.path.startsWith('/api/visit/')) {
        await ensureVenue(get(org), db, org);
        const action = req.path.slice('/api/visit/'.length).toLowerCase().replace(/\/$/, '');
        if (channel === 'qr')
          check(
            ![
              'start',
              'display',
              'buy',
              'claim',
              'issue',
              'moment',
              'moment-claim',
              'moment-delete',
            ].includes(action),
            403
          );
        if (channel === 'kiosk') check(action !== 'product', 403);
        if (['start', 'product'].includes(action))
          check(req.body.generation === req.lx.generation, 409, '终端版本已更新，请刷新后再开始。');
        if (['shop', 'visual', 'branches'].includes(action))
          check(config.tools.includes('catalog'), 403, '此版本未开放目录。');
        if (action === 'shop') req.hasBranches = branches.all().some((b) => b.enabled);
        if (['cart', 'member', 'quote', 'confirm', 'buy-code', 'buy'].includes(action)) {
          check(
            config.tools.includes('checkout') && config.tools.includes('catalog'),
            403,
            '此版本未开放选购。'
          );
        }
        if (action === 'confirm') {
          req.lx.erpRevision = await db.tx(org, null, (q) => context.sales.revision(q));
          check(await req.lx.stillAllowed(), 410, '渠道已下线，请重新进入。');
        }
        if (action === 'display') {
          const avatar = avatars.find((v) => v.id === config.portrait) || avatars[0];
          req.lxDisplay = {
            generation: req.lx.generation,
            venues: state.venues,
            venueName: state.network?.name,
            mapRevision: state.network?.revision,
            welcome: config.welcome,
            store: shop.profile().name,
            prompts: config.questions?.length
              ? config.questions.map((text) => ({ label: text, text }))
              : state.network || !config.tools.includes('catalog')
                ? [
                    ...state.venues
                      .filter((v) => v.type !== 'origin')
                      .slice(0, 3)
                      .map((v) => ({ label: v.name, text: '怎么去' + v.name })),
                    ...(config.tools.includes('catalog') ? state.inventory : [])
                      .slice(0, 2)
                      .map((i) => ({ label: '查 ' + i.name, text: i.sku + ' 库存' })),
                  ]
                : undefined,
            avatar: { ...avatar, id: config.portrait, name: config.name, image: coverUrl(req.lx) },
            engine: config.engine,
            device: config.device,
            tools: config.tools,
            publicQuestions: config.questions?.length
              ? []
              : await db.tx(org, null, (q) => knowledge.hints(q, config)),
          };
        }
        if (action === 'product') {
          const tag = await db.tx(org, null, (q) =>
            q.one('SELECT * FROM tags WHERE enabled AND id=$1', [req.body?.assetId])
          );
          check(tag, 404, '此包装码已停用或不存在。');
          check(await req.lx.stillAllowed(), 410, '渠道已下线，请重新进入。');
          req.lxTag = { ...tag, subtitle: '门店 · ' + tag.store };
          req.lxScans = local.scans;
        }
      }
      return router(req, res, next);
    }
    return {
      mount,
      branches,
      state,
      shop,
      visits,
      scans: local.scans,
      change: (payload) => guardStore(() => shop.adjust(payload)),
      checkout: (fn) => guardStore(() => fn(shop)),
      close: () => {
        visits.close();
        persist();
        shop.db.close();
      },
    };
  }
  function get(org) {
    if (!loaded.has(org)) loaded.set(org, open(org));
    return loaded.get(org);
  }
  async function revoke(org, channel) {
    const item = loaded.get(org);
    if (!item) return;
    const row = await db.tx(org, null, (q) =>
      q.one('SELECT generation FROM deployments WHERE channel=$1', [channel])
    );
    item.visits.revoke(channel, row?.generation);
  }
  function install(api, authorize) {
    inventoryRoutes(api, authorize, get);
    registerVisual(api, authorize, get);
    api.get(
      '/catalog',
      authorize('catalog', async (q) => {
        const t = get(q.org);
        const route = await q.one("SELECT token FROM routes WHERE org=$1 AND channel='qr'", [q.org]);
        const channel = await q.one("SELECT version FROM deployments WHERE channel='qr'");
        const tags = await q.all(
          'SELECT id,title,sku,batch,store,enabled,created_at FROM tags ORDER BY created_at DESC'
        );
        return {
          profile: t.shop.profile(),
          branches: t.branches.all(),
          inventory: visualInventory(t.shop.db, t.state.inventory),
          sandbox: true,
          active: !!channel.version,
          tags: tags.map((tag) => ({
            ...tag,
            scans: t.scans[tag.id] || 0,
            url: tagUrl(origin, route.token, tag.id),
          })),
        };
      })
    );
    api.post(
      '/catalog/stock',
      authorize('catalog', async (q, _u, req) => {
        const input = req.body;
        const reason = clean(input.reason, 100);
        const stock = get(q.org);
        check(
          stock.state.inventory.some((i) => i.sku === input.sku),
          404,
          '没有此商品。'
        );
        const size = clean(input.size, 48);
        const inventory = stock.change({
          sku: input.sku,
          qty: input.qty,
          price: input.price,
          version: input.version,
          size,
        });
        await q.audit('catalog.stock', input.sku, { reason, size, qty: input.qty, price: input.price });
        return { inventory };
      })
    );
    api.post(
      '/tags',
      authorize('catalog', async (q, _u, req) => {
        const { items } = req.body;
        check(
          Array.isArray(items) && items.length && items.length <= 100,
          400,
          '每批可生成 1 至 100 个包装码。'
        );
        const tags = [];
        for (const item of items) {
          check(
            get(q.org).state.inventory.some((i) => i.sku === item.sku),
            404,
            '没有此商品。'
          );
          tags.push(
            await q.one(
              `INSERT INTO tags(id,sku,batch,title,store) VALUES($1,$2,$3,$4,$5)
          RETURNING id,sku,batch,title,store,enabled`,
              [token(14), item.sku, clean(item.batch, 50), clean(item.title, 80), clean(item.store, 60)]
            )
          );
        }
        await q.audit('tag.create', tags[0].id, { count: tags.length });
        return { tags };
      })
    );
    api.post(
      '/tags/:id/status',
      authorize('catalog', async (q, _u, req) => {
        check(typeof req.body.enabled === 'boolean');
        check(
          await q.run('UPDATE tags SET enabled=$1 WHERE id=$2', [req.body.enabled, req.params.id]),
          404,
          '包装码不存在。'
        );
        if (!req.body.enabled) q.after(() => get(q.org).visits.revokeTag(req.params.id));
        q.notify('admin');
        await q.audit(req.body.enabled ? 'tag.enable' : 'tag.disable', req.params.id);
      })
    );
    api.post(
      '/tags/export',
      authorize('catalog', async (q, _u, req) => {
        const { ids, format } = req.body;
        check(
          Array.isArray(ids) &&
            ids.length >= 1 &&
            ids.length <= 100 &&
            ids.every((id) => typeof id === 'string') &&
            ['pdf', 'svg'].includes(format)
        );
        const rows = await q.all(
          `SELECT id,sku FROM tags WHERE id=ANY($1::text[]) AND enabled ORDER BY sku,id`,
          [ids]
        );
        check(rows.length === ids.length, 409, '选中的码有重复、已停用或不属于此空间。');
        const route = await q.one("SELECT token FROM routes WHERE org=$1 AND channel='qr'", [q.org]);
        const file = await exportTags(
          rows.map((row) => ({ ...row, url: tagUrl(origin, route.token, row.id) })),
          format
        );
        await q.audit('tag.export', format, { count: rows.length });
        return {
          file,
          type: format === 'pdf' ? 'application/pdf' : 'image/svg+xml',
          name: 'livex-tags.' + format,
        };
      })
    );
  }
  return {
    get,
    install,
    revoke,
    close: () => {
      for (const item of loaded.values()) item.close();
      loaded.clear();
    },
  };
}
function tagUrl(base, key, id) {
  return base + '/p/' + key + '?product=' + encodeURIComponent(id);
}
async function exportTags(rows, format) {
  const codes = rows.map((row) => ({
    ...row,
    code: QRCode.create(row.url, { errorCorrectionLevel: 'M' }).modules,
  }));
  const pdf = format === 'pdf' ? new PDFDocument({ size: 'A4', autoFirstPage: false }) : null;
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="' + Math.ceil(rows.length / 3) * 210 + '">',
  ];
  const chunks = [];
  const ready =
    pdf &&
    new Promise((resolve, reject) => {
      pdf.on('data', (chunk) => chunks.push(chunk));
      pdf.once('end', () => resolve(Buffer.concat(chunks)));
      pdf.once('error', reject);
    });
  for (const [i, { id, sku, code }] of codes.entries()) {
    if (i % 12 === 0 && pdf) pdf.addPage();
    const x = 23 + (i % 3) * 196,
      y = 18 + Math.floor((pdf ? i % 12 : i) / 3) * 205,
      n = code.size;
    // A whole number of points per module avoids white seams after scaling.
    const unit = Math.floor(148 / (n + 8)),
      edge = Math.floor((148 - n * unit) / 2);
    check(unit >= 1, 422, '发布地址过长，无法生成清晰的包装码。');
    if (!pdf)
      svg.push(
        `<g transform="translate(${x},${y})"><rect width="148" height="148" fill="white"/><path shape-rendering="crispEdges" d="`
      );
    let d = '';
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++)
        if (code.get(r, c)) {
          const px = edge + c * unit,
            py = edge + r * unit;
          let width = unit;
          while (c + 1 < n && code.get(r, c + 1)) {
            width += unit;
            c++;
          }
          if (pdf) pdf.rect(x + px, y + py, width, unit);
          else d += `M${px} ${py}h${width}v${unit}h-${width}Z`;
        }
    if (pdf) {
      pdf.fill('black');
      pdf
        .font('Helvetica')
        .fontSize(10)
        .text(sku, x, y + 152, { width: 148, align: 'center' })
        .fontSize(8)
        .text(id, x, y + 167, { width: 148, align: 'center' });
    } else
      svg.push(
        d +
          `"/><text x="74" y="164" font-family="sans-serif" font-size="11" text-anchor="middle">${sku}</text>
      <text x="74" y="180" font-size="10" font-family="sans-serif" text-anchor="middle">${id}</text></g>`
      );
  }
  if (pdf) {
    pdf.end();
    return ready;
  }
  svg.push('</svg>');
  return Buffer.from(svg.join(''));
}
