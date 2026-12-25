import { leads, validateLead } from './leads.mjs';
import { tenantStores } from './stores.mjs';
import { venueRoutes } from './venue.mjs';
import { branchRoutes } from './branches.mjs';
import { createStore } from './store-identity.mjs';
import { connections } from './connections.mjs';
import { outbox } from './outbox.mjs';
import { billing } from './billing.mjs';
import { services, afterReceipt } from './service.mjs';
import { dialog, validateReply } from './dialog.mjs';
import { channelRoutes, messageChannel } from './channels.mjs';
import { staff } from './staff.mjs';
import { operations } from './operations.mjs';
import { check } from './base.mjs';
import { studioPhone } from './phone/studio.mjs';
import { orderRelay, orderLines } from './order-relay.mjs';
import { isDeepStrictEqual } from 'node:util';

export function installWorkspace(ctx, { home, delay, expose, sipPort = 0, loopbackSip = ctx.sandbox }) {
  const stages = { ...ctx, home };
  const stores = (stages.stores = tenantStores(stages));
  stores.install(ctx.api, ctx.authorize);
  const peers = (stages.connections = connections(stages));
  venueRoutes(stages);
  branchRoutes(stages);
  const finance = (stages.billing = billing({ ...stages, getQueue: () => stages.queue }));
  const queue = (stages.queue = outbox({
    ...stages,
    delay,
    preflight: async (q, b, job) => {
      await validateReply(q, b, job);
      await validateLead(q, b, job);
      if (job.action === 'order') {
        const p = job.payload;
        const row = stores.get(q.org).shop.db.prepare('SELECT receipt FROM orders WHERE id=?').get(p.orderId);
        const r = row && JSON.parse(row.receipt);
        check(
          r?.amount === p.amount &&
            r?.currency === p.currency &&
            job.nonce === 'order:' + p.orderId &&
            isDeepStrictEqual(p.lines, orderLines(r)),
          409,
          '原始订单不匹配。'
        );
      }
      await finance.preflight(q, b, job);
    },
    afterReceipt: (q, job, row, r) => afterReceipt(q, job, row, r, peers, queue),
  }));
  const sales = (stages.sales = orderRelay(stages));
  stages.services = services(stages);
  const clients = (stages.dialog = dialog(stages));
  const contacts = (stages.leads = leads(stages));
  channelRoutes(stages);
  messageChannel(stages);
  staff(stages);
  operations(stages);
  const telephone = (stages.telephone = studioPhone(stages, { port: sipPort }));
  expose?.(stages);
  return {
    prepareStore: (org, details) => createStore(home, org, details),
    channelStatus: async (q) => {
      const message = await peers.active(q, 'message', 'reply', { optional: true });
      const phone = await peers.active(q, 'phone', 'book', { optional: true });
      return {
        message: message ? (message.lab ? 'local' : message.mode) : null,
        phone: telephone.available(phone) ? (phone.lab ? 'local' : 'sandbox') : null,
        sip: !!loopbackSip,
      };
    },
    listen: async (server) => {
      contacts.start();
      await sales.start();
      if (loopbackSip) return telephone.listen(server);
    },
    changed: (org, channel) => Promise.all([stores.revoke(org, channel), clients.changed(org, channel)]),
    close: async () => {
      await contacts.stop();
      await telephone.close();
      await sales.close();
      await queue.close();
      stores.close();
    },
  };
}
