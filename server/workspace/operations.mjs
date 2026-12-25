import { historyRoutes } from './history.mjs';
import { channels } from './base.mjs';
import { orderChannel } from './order-relay.mjs';

export function operations({ api, authorize, stores }) {
  historyRoutes({ api, authorize });
  api.get(
    '/report',
    authorize('report', async (q) => {
      const t = stores.get(q.org);
      const {
        issuedVisits: issued,
        claimedVisits: claimed,
        continuedVisits: continued,
        physicalKioskInteractions: kiosk,
        qrConnectInteractions: qr,
        digitalInteractions: mobile,
      } = t.state.analytics;
      const digital = await q.all(`SELECT channel,count(*)::int AS sessions,
      count(*) FILTER(WHERE handed)::int AS handoffs,
      count(*) FILTER(WHERE status='closed' OR expires_at<=now() OR t.generation<>d.generation OR d.version IS NULL)::int AS closed,
      count(*) FILTER(WHERE status='closed' AND resolved AND NOT handed)::int AS self,
      count(*) FILTER(WHERE status='closed' AND resolved AND handed)::int AS assisted,
      count(*) FILTER(WHERE status='closed' AND resolved=false)::int AS unresolved,
      count(*) FILTER(WHERE (status='closed' OR expires_at<=now() OR t.generation<>d.generation OR d.version IS NULL) AND resolved IS NULL)::int AS unconfirmed,
      count(rating)::int AS rated,round(avg(rating),2)::float AS rating,
      count(reviewed)::int AS reviewed
      FROM threads t JOIN deployments d USING (tenant_id,channel) GROUP BY channel`);
      const interactions = await q.all(
        `SELECT channel,count(*)::int AS n FROM events WHERE event='interaction' GROUP BY channel`
      );
      const agents =
        await q.all(`SELECT detail->>'agent' AS agent,count(*)::int AS n FROM events WHERE event='interaction'
      GROUP BY detail->>'agent' ORDER BY n DESC`);
      const shop = t.shop.report();
      const amounts = t.shop.db
        .prepare(`SELECT channel,count(*) AS n,sum(amount) AS total FROM orders GROUP BY channel`)
        .all();
      const tags = Object.values(t.scans).reduce((n, s) => n + s, 0);
      const rows = channels.map((channel) => {
        const r = digital.find((x) => x.channel === channel);
        const amountsFor = amounts.filter((x) => orderChannel(x.channel) === channel);
        return {
          channel,
          ...r,
          interactions:
            channel === 'qr'
              ? qr
              : channel === 'kiosk'
                ? kiosk + mobile
                : interactions.find((x) => x.channel === channel)?.n || 0,
          paid: amountsFor.reduce((n, x) => n + x.n, 0),
          sales: amountsFor.reduce((n, x) => n + x.total, 0),
        };
      });
      const count = (key) => digital.reduce((n, r) => n + r[key], 0);
      const financials = await q.one(`WITH active AS (
        SELECT actor,discount,round(price*(100-discount)/100.0)::bigint AS net
        FROM subscriptions WHERE status='active'
      ) SELECT coalesce(sum(net),0)::bigint AS mrr,coalesce(sum(net) FILTER(WHERE discount>0),0)::bigint AS retained,
      count(*)::int AS active FROM active`);
      const subscriptions = await q.one(`SELECT count(*)::int AS actions,
      coalesce(sum((result->>'price')::int-(result->>'monthly')::int)
      FILTER(WHERE data->>'action'='discount'),0) AS cost FROM cases WHERE kind='subscription' AND status='done'`);
      const { refund, test_refunds, test_received } = await q.one(`SELECT
      coalesce(sum((data->>'amount')::int) FILTER(WHERE data->>'kind'='erp'),0) AS refund,
      coalesce(sum((data->>'amount')::int) FILTER(WHERE data->>'kind'='stripe'),0) AS test_refunds,
      (SELECT coalesce(sum(amount),0) FROM charges WHERE kind='stripe' AND currency='CNY') AS test_received
      FROM cases WHERE kind='refund' AND status='done'`);
      const groups = await q.all(`SELECT status,count(*)::int AS n FROM jobs GROUP BY status`);
      const retention = await q.all(`SELECT coalesce(data->>'motive','unspecified') AS motive,
        count(*) FILTER(WHERE data->>'action'='discount')::int AS discount,
        count(*) FILTER(WHERE data->>'action'='pause')::int AS pause,
        count(*) FILTER(WHERE data->>'action'='downgrade')::int AS downgrade,
        count(*) FILTER(WHERE data->>'action'='cancel')::int AS cancel,
        count(*) FILTER(WHERE data->>'action'='resume')::int AS resume
        FROM cases WHERE kind='subscription' AND status='done'
        GROUP BY 1 ORDER BY cancel DESC,1`);
      const staff = await q.all(
        `SELECT kind,count(*)::int AS n FROM cases WHERE kind IN ('leave','expense','it','room') GROUP BY kind`
      );
      const closed = count('closed'),
        self = count('self');
      return {
        rows,
        retention,
        groups,
        agents,
        staff,
        sandbox: true,
        service: {
          sessions: count('sessions'),
          closed,
          self,
          assisted: count('assisted'),
          unresolved: count('unresolved'),
          unconfirmed: count('unconfirmed'),
          rated: count('rated'),
          handoffs: count('handoffs'),
          ratio: closed ? self / closed : null,
        },
        physical: { issued, claimed, continued, tags, ratio: issued ? claimed / issued : null },
        amounts: {
          currency: 'CNY',
          orders: shop.orders,
          testPaid: shop.receipts,
          couponCost: shop.discount,
          refunds: Number(refund),
          stripeReceived: Number(test_received),
          stripeRefunds: Number(test_refunds),
          actual: null,
          balanced: shop.balanced,
          actions: subscriptions.actions,
          discountCost: Number(subscriptions.cost),
          mrr: Number(financials.mrr),
          retained: Number(financials.retained),
          active: financials.active,
        },
      };
    })
  );
}
