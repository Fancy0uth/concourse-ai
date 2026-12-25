import { useState } from 'react';
import { Pages, usePages, type Paginated } from './Pages';
import { Check, Minus, ShieldCheck, UserPlus } from 'lucide-react';
import {
  Badge,
  Copy,
  Empty,
  Field,
  Heading,
  Loading,
  Modal,
  roleKeys,
  roles,
  short,
  stamp,
  useData,
  useDesk,
  values,
  type Role,
} from './core';

const rights: Record<string, string> = {
  manage: '管理成员与绑定凭据',
  publish: '编辑与发布',
  review: '审批他人申请',
  inbox: '查看外部会话',
  support: '接管与回复',
  knowledge: '知识管理',
  catalog: '库存与包装码',
  report: '报表与质检',
  integrate: '联调与对账',
  audit: '审计日志',
  staff: '个人自助',
  billing: '提交退款',
};
type Member = { name: string; login: string; enabled: boolean; actor: string; role: Role; version: number };
type People = {
  members: Member[];
  invites: { id: string; role: Role; expires_at: string }[];
  matrix: Record<Role, string[]>;
};
import { Resources } from './Resources';
function Members() {
  const { user, post, run, busy } = useDesk();
  const { data, issue, again } = useData<People>('members');
  const [link, set] = useState('');
  const [invite, open] = useState(false);
  const [person, edit] = useState<Member>();
  const [matrix, show] = useState(false);
  const [query, search] = useState('');
  if (!data) return <Loading issue={issue} again={again} />;
  const matches = data.members.filter((m) =>
    (m.login + m.name + roles[m.role]).toLowerCase().includes(query.toLowerCase())
  );
  return (
    <>
      <Heading title="成员与角色" help="权限仅在当前工作空间生效。修改角色或停用后，成员的旧登录会立即失效。">
        <Resources />
        <button className="lx-btn" onClick={() => show(true)}>
          <ShieldCheck />
          权限矩阵
        </button>
        <button
          className="lx-btn primary"
          onClick={() => {
            open(true);
            set('');
          }}
        >
          <UserPlus />
          邀请成员
        </button>
      </Heading>
      <div className="lx-stack">
        <section className="lx-panel flush">
          <div className="lx-pad lx-between">
            <h2>团队成员 · {data.members.length}</h2>
            <div>
              <input
                aria-label="搜索成员"
                value={query}
                onChange={(e) => search(e.target.value)}
                placeholder="搜索姓名、账号或角色"
              />
            </div>
          </div>
          <div className="lx-table">
            <table>
              <thead>
                <tr>
                  <th>成员</th>
                  <th>角色</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {matches.map((m) => (
                  <tr key={m.actor}>
                    <td>
                      <b>{m.name}</b>
                      {m.actor === user.actor && '（我）'}
                      <small>{m.login.startsWith('trial-') ? '临时账号' : m.login}</small>
                      {user.role === 'admin' && !m.login.startsWith('trial-') && (
                        <details className="mt-1 text-xs">
                          <summary className="cursor-pointer text-slate-500">身份绑定编号</summary>
                          <code className="block max-w-48 select-all whitespace-normal break-all py-1">
                            {m.actor}
                          </code>
                        </details>
                      )}
                    </td>
                    <td>{roles[m.role]}</td>
                    <td>
                      <Badge value={m.enabled ? 'yes' : 'disabled'}>{m.enabled ? '已启用' : '已停用'}</Badge>
                    </td>
                    <td>
                      {m.actor === user.actor ? (
                        '—'
                      ) : (
                        <button className="lx-link" onClick={() => edit(m)}>
                          管理权限
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!matches.length && <Empty title="未找到匹配的成员" />}
        </section>
        <section className="lx-panel">
          <h2>等待加入 · {data.invites.length}</h2>
          <div className="lx-data-list">
            {data.invites.map((i) => (
              <div key={i.id}>
                <Badge value="pending">{roles[i.role]}</Badge>
                <div className="lx-grow">
                  <b>邀请 {short(i.id)}</b>
                  <small> · {stamp(i.expires_at)} 过期</small>
                </div>
                <button
                  className="lx-link danger"
                  disabled={busy}
                  onClick={() => run(() => post('invites/' + i.id + '/revoke'), '邀请已撤销。')}
                >
                  撤销邀请
                </button>
              </div>
            ))}
          </div>
          {!data.invites.length && <p>暂时没有待使用的邀请。</p>}
        </section>
      </div>
      {invite && (
        <Modal
          title="邀请成员"
          close={() => {
            open(false);
            set('');
          }}
        >
          {link ? (
            <div className="lx-form">
              <div className="lx-info">
                请将邀请链接交给对应成员。仅可使用一次，24 小时内有效，关闭后无法再次查看。
              </div>
              <Field title="专属邀请链接">
                <textarea readOnly rows={4} value={link} onFocus={(e) => e.target.select()} />
              </Field>
              <Copy value={link} title="复制邀请链接" />
            </div>
          ) : (
            <form
              className="lx-form"
              onSubmit={(e) => {
                e.preventDefault();
                const { role } = values(e.currentTarget);
                void run(async () => {
                  const info = await post<{ invitation: string }>('invites', { role });
                  set(location.origin + '/#join=' + info.invitation);
                });
              }}
            >
              <Field title="受邀人角色">
                <select name="role" defaultValue="agent">
                  {roleKeys.map((key) => (
                    <option value={key} key={key}>
                      {roles[key]}
                    </option>
                  ))}
                </select>
              </Field>
              <p>受邀人可以注册新账号，也可以用已登录的账号加入这个空间。</p>
              <button disabled={busy} className="lx-btn primary">
                生成邀请链接
              </button>
            </form>
          )}
        </Modal>
      )}
      {person && (
        <Modal title={'管理权限 · ' + person.name} close={() => edit(undefined)}>
          <form
            className="lx-form"
            onSubmit={(e) => {
              e.preventDefault();
              const body = values(e.currentTarget);
              void run(async () => {
                await post('members/' + person.actor, {
                  role: body.role,
                  enabled: body.enabled === 'on',
                  version: person.version,
                });
                edit(undefined);
              }, '成员权限已更新。');
            }}
          >
            <Field title="空间角色">
              <select name="role" defaultValue={person.role}>
                {roleKeys.map((k) => (
                  <option value={k} key={k}>
                    {roles[k]}
                  </option>
                ))}
              </select>
            </Field>
            <label className="lx-check">
              <input type="checkbox" name="enabled" defaultChecked={person.enabled} />
              允许登录当前空间
            </label>
            <div className="lx-warn">保存将退出此成员在当前空间的会话，已接管的访客会重新排队。</div>
            <button className="lx-btn primary" disabled={busy}>
              保存权限
            </button>
          </form>
        </Modal>
      )}
      {matrix && (
        <Modal title="角色权限矩阵" close={() => show(false)} wide>
          <div className="lx-table">
            <table>
              <thead>
                <tr>
                  <th>权限</th>
                  {roleKeys.map((k) => (
                    <th key={k}>{roles[k]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Object.entries(rights).map(([key, title]) => (
                  <tr key={key}>
                    <td>{title}</td>
                    {roleKeys.map((k) => (
                      <td key={k}>
                        {data.matrix[k]?.includes(key) ? (
                          <Check color="#0b7560" size={17} aria-label="允许" />
                        ) : (
                          <Minus size={14} color="#97a6a3" aria-label="禁止" />
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>访客只可操作自己的公开会话。管理员也不能批准本人的申请。</p>
        </Modal>
      )}
    </>
  );
}
const verbs: Record<string, string> = {
  'workspace.create': '创建空间',
  'identity.open': '登录空间',
  'identity.close': '退出登录',
  'identity.activate': '设置登录账号',
  'identity.password': '修改密码并撤销旧登录',
  'identity.provision': '离线创建管理员',
  'identity.sso': '企业单点登录',
  'member.invite': '创建邀请',
  'member.join': '加入团队',
  'member.revoke': '撤销邀请',
  'member.update': '修改成员权限',
  'release.publish': '发布版本',
  'release.rollback': '回滚渠道',
  'release.offline': '下线渠道',
  'resources.schedule': '调整排班',
  'resources.leave': '调整年假余额',
  'catalog.import': '导入商品库存',
  'draft.preview': '预览问答',
  'draft.save': '保存草稿',
  'knowledge.publish': '导入知识',
  'knowledge.withdraw': '撤回知识',
  'knowledge.reindex': '重建索引',
  'thread.claim': '坐席接管',
  'thread.reply': '人工回复',
  'thread.release': '交回助手',
  'thread.review': '会话质检',
  'thread.close': '结束会话',
  'connector.bind': '绑定连接器',
  'connector.disable': '停用连接器',
  'connector.verify': '核对授权',
  'connector.lookup': '外部查询',
  'connector.import': '导入外部库存',
  'job.create': '创建外部任务',
  'job.succeeded': '收到外部回执',
  'job.failed': '投递失败',
  'job.queued': '排队重试',
  'job.reconcile': '外部对账',
  'job.retry': '手动重试',
  'job.manual': '转交人工',
  'phone.accept': '电话接入',
  'case.refund': '申请退款',
  'case.approved': '审批通过',
  'case.rejected': '审批拒绝',
  'case.draft': '退回草稿',
  'catalog.stock': '调整库存',
  'tag.create': '批量建码',
  'tag.disable': '停用包装码',
  'tag.enable': '恢复包装码',
  'tag.export': '导出包装码',
  'case.ticket': '创建工单',
  'ticket.refresh': '回读工单进度',
  'ticket.resolve': '工单结案',
  'staff.query': '员工查询',
  'message.test': '沙盒消息演练',
  'order.hold': '恢复后冻结外发订单',
};
type Audit = {
  id: string;
  action: string;
  subject: string;
  detail: Record<string, unknown>;
  author: string;
  created_at: string;
};
function AuditPage() {
  const pages = usePages('audit');
  const { data, issue, again } = useData<Paginated & { rows: Audit[] }>(pages.path);
  const [filter, search] = useState('');
  const [row, show] = useState<Audit>();
  if (!data) return <Loading issue={issue} again={again} />;
  const rows = data.rows.filter((r) =>
    [verbs[r.action], r.author, r.subject, r.action].join(' ').toLowerCase().includes(filter.toLowerCase())
  );
  return (
    <>
      <Heading title="审计日志" help="每页最多 200 条记录。工作台无权修改或删除已有日志。" />
      <section className="lx-panel flush">
        <div className="lx-pad lx-between">
          <h2>操作记录 · {rows.length}</h2>
          <div>
            <input
              value={filter}
              aria-label="筛选日志"
              onChange={(e) => search(e.target.value)}
              placeholder="按操作、成员或编号筛选本页"
            />
          </div>
        </div>
        <div className="lx-table">
          <table>
            <thead>
              <tr>
                <th>时间</th>
                <th>操作人</th>
                <th>操作</th>
                <th>目标</th>
                <th>详情</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{stamp(r.created_at)}</td>
                  <td>{r.author}</td>
                  <td>
                    {verbs[r.action] || r.action}
                    <small>{r.action}</small>
                  </td>
                  <td>{r.subject.length < 26 ? r.subject : short(r.subject)}</td>
                  <td>
                    <button className="lx-link" onClick={() => show(r)}>
                      查看记录
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!rows.length && <Empty title="没有匹配的操作" />}
        <Pages page={data.page} turn={pages.set} title="日志" />
      </section>
      {row && (
        <Modal title={verbs[row.action] || row.action} close={() => show(undefined)}>
          <div className="lx-form">
            <b>
              {row.author} · {stamp(row.created_at)}
            </b>
            <p>目标 {row.subject}</p>
            <pre className="lx-code">{JSON.stringify(row.detail, null, 2)}</pre>
          </div>
        </Modal>
      )}
    </>
  );
}
export default function Team({ page }: { page: 'members' | 'audit' }) {
  return page === 'members' ? <Members /> : <AuditPage />;
}
