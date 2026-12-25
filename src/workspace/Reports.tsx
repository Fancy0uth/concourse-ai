import { useState } from 'react';
import History from './History';
import { reasons } from './retention';
import { ArrowRight, ChartNoAxesCombined } from 'lucide-react';
import { Badge, Empty, Heading, label, Loading, money, useData, useDesk } from './core';

type ChannelStats = {
  channel: string;
  sessions?: number;
  handoffs?: number;
  closed?: number;
  self?: number;
  unconfirmed?: number;
  interactions: number;
  rated?: number;
  rating?: number;
  paid: number;
  sales: number;
};
type Data = {
  retention: {
    motive: string;
    pause: number;
    discount: number;
    downgrade: number;
    cancel: number;
    resume: number;
  }[];
  rows: ChannelStats[];
  service: {
    sessions: number;
    closed: number;
    self: number;
    assisted: number;
    unresolved: number;
    unconfirmed: number;
    rated: number;
    handoffs: number;
    ratio: number | null;
  };
  physical: { issued: number; claimed: number; continued: number; tags: number; ratio: number | null };
  amounts: {
    orders: number;
    testPaid: number;
    couponCost: number;
    refunds: number;
    actual: null;
    balanced: boolean;
    actions: number;
    stripeReceived: number;
    stripeRefunds: number;
    discountCost: number;
    mrr: number;
    retained: number;
    active: number;
  };
  agents: { agent: string; n: number }[];
  staff: { kind: string; n: number }[];
  groups: { status: string; n: number }[];
};
const ratio = (v: number | null) => (v == null ? '—' : (v * 100).toFixed(1) + '%');
export default function Reports() {
  const [history, open] = useState(false);
  const { user, go } = useDesk();
  const { data, issue, again } = useData<Data>('report');
  if (history) return <History back={() => open(false)} />;
  if (!data) return <Loading issue={issue} again={again} />;
  const { service: d, physical: p, amounts: a } = data;
  const high = Math.max(...data.rows.map((r) => r.interactions), 1);
  return (
    <>
      <Heading
        title="运营报表"
        help="当前工作空间的累计业务记录。试用交易与实际回款分列，空白比率表示没有分母。"
      >
        <button className="lx-btn primary" onClick={() => open(true)}>
          {user.permissions.includes('inbox') ? '会话历史与趋势' : '会话趋势'}
          <ArrowRight />
        </button>
      </Heading>
      <div className="lx-stack">
        <div className="lx-grid2">
          <section className="lx-panel lx-stack">
            <div className="lx-between">
              <h2>独立解决率</h2>
              <strong className="lx-number">{ratio(d.ratio)}</strong>
            </div>
            <div
              className="lx-segments"
              role="img"
              aria-label={
                '独立解决 ' +
                d.self +
                '，人工协助 ' +
                d.assisted +
                '，未解决 ' +
                d.unresolved +
                '，未确认 ' +
                d.unconfirmed
              }
            >
              {[d.self, d.assisted, d.unresolved, d.unconfirmed].map((n, i) => (
                <i key={i} style={{ flex: n }} />
              ))}
            </div>
            <div className="lx-row lx-legend">
              {['独立解决', '人工协助', '未解决', '未确认'].map((k, i) => (
                <span key={i}>
                  <i />
                  {k} <b>{[d.self, d.assisted, d.unresolved, d.unconfirmed][i]}</b>
                </span>
              ))}
            </div>
            <p>
              确认独立解决 {d.self} 次 / 结束 {d.closed} 次。含转人工的会话不计入独立解决。
            </p>
            <small>
              外部会话 {d.sessions} · 转人工 {d.handoffs} · 收到评价 {d.rated}
            </small>
          </section>
          <section className="lx-panel lx-stack">
            <div className="lx-between">
              <h2>大屏接力率</h2>
              <strong className="lx-number">{ratio(p.ratio)}</strong>
            </div>
            <div className="lx-meter">
              <span style={{ width: (p.ratio || 0) * 100 + '%' }} />
            </div>
            <div className="lx-row lx-legend">
              <span>
                展示码 <b>{p.issued}</b>
              </span>
              <span>
                首次兑换 <b>{p.claimed}</b>
              </span>
              <span>
                继续互动 <b>{p.continued}</b>
              </span>
            </div>
            <p>每个大屏会话只计首次展示和首次有效兑换。重复出码不增加展示量。</p>
            <small>独立包装码扫码 {p.tags} 次，单独统计。</small>
          </section>
        </div>
        <section className="lx-panel flush">
          <h2 className="lx-pad">渠道表现</h2>
          <div className="lx-table">
            <table>
              <thead>
                <tr>
                  <th>渠道</th>
                  <th>接待会话</th>
                  <th>任务互动</th>
                  <th>转人工</th>
                  <th>均分</th>
                  <th>试用订单</th>
                  <th>试用成交</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.channel}>
                    <td>{label(r.channel)}</td>
                    <td>{r.sessions ?? '—'}</td>
                    <td>
                      <div className="lx-row">
                        <div className="lx-meter" style={{ width: 80 }}>
                          <span style={{ width: (r.interactions / high) * 100 + '%' }} />
                        </div>
                        {r.interactions}
                      </div>
                    </td>
                    <td>{r.handoffs ?? '—'}</td>
                    <td>{r.rating ?? '—'}</td>
                    <td>{r.paid}</td>
                    <td>{money(r.sales)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="lx-pad">
            <small>实体触点按任务统计，手机接力归属大屏。员工申请单列，未统计的会话指标显示为横线。</small>
          </div>
        </section>
        <section className="lx-panel lx-stack">
          <div className="lx-between">
            <h2>收入与成本</h2>
            <Badge value={a.balanced ? 'yes' : 'failed'}>{a.balanced ? '门店账实一致' : '需对账'}</Badge>
          </div>
          <div className="lx-ledger">
            {[
              ['实际回款', money(a.actual)],
              ['门店试用成交', money(a.testPaid)],
              ['ERP 沙盒冲减', money(a.refunds)],
              ['门店优惠成本', money(a.couponCost)],
              ['模拟月经常性收入', money(a.mrr)],
              ['预计保留月收入', money(a.retained)],
              ['订阅折扣当月成本', money(a.discountCost)],
              ['订阅操作次数', String(a.actions)],
              ['Stripe 测试入账', money(a.stripeReceived)],
              ['Stripe 测试退款', money(a.stripeRefunds)],
            ].map(([name, v]) => (
              <div key={name}>
                <small>{name}</small>
                <b>{v}</b>
              </div>
            ))}
          </div>
          <p>
            模拟 MRR 是 {a.active} 份生效订阅的折后月价之和。预计保留收入只计其中仍生效的折扣订阅，不能再与
            MRR 相加。折扣成本按每笔已确认操作计一次。
          </p>
          <small>
            Stripe
            测试入账按已验签的支付记录去重，退款只计已收到成功回执的申请。两者与门店演练分开统计，均不计入实际回款。
          </small>
        </section>
        {!!data.retention.length && (
          <section className="lx-panel flush">
            <h2 className="lx-pad">订阅变更原因</h2>
            <div className="lx-table">
              <table>
                <thead>
                  <tr>
                    <th>自选原因</th>
                    <th>减免</th>
                    <th>降级</th>
                    <th>暂停</th>
                    <th>恢复</th>
                    <th>取消</th>
                  </tr>
                </thead>
                <tbody>
                  {data.retention.map((r) => (
                    <tr key={r.motive}>
                      <td>{reasons[r.motive] || '未填写'}</td>
                      <td>{r.discount}</td>
                      <td>{r.downgrade}</td>
                      <td>{r.pause}</td>
                      <td>{r.resume}</td>
                      <td>{r.cancel}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="lx-pad">
              <small>每笔已生效的试用操作计一次，同一订阅可能有多次变更。未计入待审批和拒绝的请求。</small>
            </div>
          </section>
        )}
        <div className="lx-grid3">
          {[
            { title: '角色互动', list: data.agents.map((r) => [label(r.agent), r.n]) },
            { title: '员工申请', list: data.staff.map((r) => [label(r.kind), r.n]) },
            { title: '外部任务', list: data.groups.map((r) => [label(r.status), r.n]) },
          ].map((group) => (
            <section className="lx-panel" key={group.title}>
              <h2>{group.title}</h2>
              <div className="lx-data-list">
                {group.list.map(([title, n]) => (
                  <div key={title}>
                    <span className="lx-grow">{title}</span>
                    <b>{n}</b>
                  </div>
                ))}
              </div>
              {!group.list.length && <Empty icon={ChartNoAxesCombined} title="暂无记录" />}
              {group.title === '外部任务' && user.permissions.includes('integrate') && (
                <button className="lx-link" onClick={() => go('integrations')}>
                  查看回执
                  <ArrowRight />
                </button>
              )}
            </section>
          ))}
        </div>
      </div>
    </>
  );
}
