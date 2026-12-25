import { useState } from 'react';
import { CalendarPlus, Check, FileJson, MapPinned, Trash2, Upload } from 'lucide-react';
import type { Network, VenueNotice } from '../types';
import { FloorPlan } from '../components/FloorPlan';
import { useDesk, useData, Field, Heading, Loading, Modal, stamp, values, err } from './core';
import './venue.css';

type Data = { network: Network | null; example: Network; revision: number };
type Checked = { network: Network; preview: string };
const kinds = { event: '活动', flight: '航班', queue: '等候', notice: '公告' };
const fileAddress = (network: Network) =>
  'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(network, null, 2));

function WorkingMap({ data, refresh }: { data: Data; refresh: () => void }) {
  const { run, busy, post, user } = useDesk();
  const [map, display] = useState(data.network);
  const [edit, enter] = useState<string>();
  const [message, warn] = useState('');
  const [key, saveKey] = useState<string>();
  const [node, choose] = useState('');
  const [adding, create] = useState(false);
  const [dirty, mark] = useState(false);
  const labels = new Map(map?.nodes.map((n) => [n.id, n.name]));
  const selected = map?.nodes.find((n) => n.id === node);
  const set = (changes: Partial<Network>) => {
    if (!map) return;
    display({ ...map, ...changes });
    mark(true);
    saveKey(undefined);
  };
  const form = (source: string) => {
    enter(source);
    warn('');
  };
  const preview = async (network: Network) => {
    const checked = await post<Checked>('venue/preview', { revision: data.revision, network });
    display(checked.network);
    saveKey(checked.preview);
    mark(true);
    choose('');
    enter(undefined);
  };
  const update = () =>
    void run(
      async () => {
        if (!map) return;
        if (!key) return preview(map);
        await post('venue/publish', { revision: data.revision, preview: key, network: map });
        refresh();
      },
      key ? '场馆路网已发布，已有路线会重新计算。' : '拓扑已核对。请检查图面与关闭路段。'
    );
  return (
    <>
      <Heading title="场馆与路线" help="配置各楼层的通道、地标和动态信息。发布后同步到当前空间的大屏与手机。">
        <a className="lx-btn" download="venue.json" href={fileAddress(map || data.example)}>
          <FileJson />
          {map ? '导出路网' : '下载模板'}
        </a>
        <button className="lx-btn" onClick={() => form(JSON.stringify(map || data.example, null, 2))}>
          <Upload />
          导入或编辑
        </button>
        {map && dirty && (
          <button disabled={busy} className="lx-btn primary" onClick={update}>
            <Check />
            {key ? '确认发布路网' : '校验并预览'}
          </button>
        )}
      </Heading>
      {!map ? (
        <div className="lx-panel lx-venue-empty">
          <MapPinned size={36} />
          <h2>尚未发布独立路网</h2>
          <p>
            {user.trial ? '试用终端当前使用内置 T2 样例。' : '导入路网后，访客即可按地标和活动名称问路。'}
          </p>
          <button className="lx-btn" disabled={busy} onClick={() => run(() => preview(data.example))}>
            预览 T2 样例
          </button>
        </div>
      ) : (
        <>
          <div className="lx-venue-layout">
            <div className="lx-stack">
              <section className="lx-panel lx-stack">
                <div className="lx-between">
                  <h2>{map.name}</h2>
                  <small>
                    {dirty ? (key ? '预览 · 待确认' : '草稿 · 待校验') : '已发布 v' + data.revision}{' '}
                    {map.sample ? '· 样例' : ''}
                  </small>
                </div>
                <FloorPlan network={map} onSelect={choose} active={node} />
                <div className="lx-between">
                  <small>
                    {map.floors.length} 层 · {map.nodes.length} 个节点 · {map.edges.length} 段通道
                  </small>
                  <small>{map.updated ? stamp(map.updated) : '请选择地点检查别名与楼层'}</small>
                </div>
                {selected && (
                  <div className="lx-venue-node">
                    <b>
                      {selected.name} · {selected.floor}F
                    </b>
                    <small>
                      {selected.id} · {(selected.aliases || []).join('、') || '未设置别名'}
                    </small>
                  </div>
                )}
              </section>
              <section className="lx-panel lx-stack">
                <div className="lx-between">
                  <h2>现场动态</h2>
                  <button className="lx-btn" onClick={() => create(true)}>
                    <CalendarPlus />
                    添加动态
                  </button>
                </div>
                {!map.notices?.length && <p>发布活动、航班或排队情况，访客可直接询问相应地点。</p>}
                {map.notices?.map((n) => (
                  <div key={n.id} className="lx-between lx-venue-notice">
                    <div>
                      <strong>
                        {kinds[n.kind]} · {n.name}
                      </strong>
                      <p>
                        {labels.get(n.target)} · {n.status} {n.kind === 'queue' ? n.minutes + ' 分钟' : ''}
                      </p>
                      <small>
                        {n.time && stamp(n.time) + ' 开始 · '}
                        {stamp(n.expires)} 失效
                      </small>
                    </div>
                    <button
                      className="lx-icon"
                      aria-label={'移除' + n.name}
                      onClick={() => set({ notices: map.notices?.filter((i) => i.id !== n.id) })}
                    >
                      <Trash2 />
                    </button>
                  </div>
                ))}
              </section>
            </div>
            <section className="lx-panel lx-stack">
              <div className="lx-between">
                <h2>通行管理</h2>
                <b>{map.edges.filter((e) => e.closed).length} 段关闭</b>
              </div>
              <p>勾选正在封闭的通道。确认发布后，所有访客都会绕行。</p>
              <div className="lx-venue-paths">
                {map.edges.map((e) => (
                  <label className="lx-check" key={e.id}>
                    <input
                      type="checkbox"
                      aria-label={'关闭 ' + labels.get(e.from) + ' 至 ' + labels.get(e.to)}
                      checked={!!e.closed}
                      onChange={() =>
                        set({
                          edges: map.edges.map((item) =>
                            item.id === e.id ? { ...item, closed: !item.closed } : item
                          ),
                        })
                      }
                    />
                    <span>
                      {labels.get(e.from)} {e.oneWay ? '→' : '↔'} {labels.get(e.to)}
                      <small>
                        {e.meters} 米 ·{' '}
                        {e.kind === 'lift'
                          ? '电梯'
                          : e.kind === 'stairs'
                            ? '楼梯'
                            : e.accessible === false
                              ? '非无障碍'
                              : '步行'}
                      </small>
                    </span>
                  </label>
                ))}
              </div>
              {dirty && (
                <button
                  className="lx-btn"
                  onClick={() => {
                    display(data.network);
                    saveKey(undefined);
                    mark(false);
                  }}
                >
                  放弃更改
                </button>
              )}
            </section>
          </div>
          {adding && (
            <Modal title="添加现场动态" close={() => create(false)}>
              <form
                className="lx-stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  const v = values(e.currentTarget);
                  const notice: VenueNotice = {
                    id: crypto.randomUUID(),
                    kind: v.kind as VenueNotice['kind'],
                    name: v.name,
                    target: v.target,
                    status: v.status,
                    expires: new Date(v.expires).toISOString(),
                    time: v.time ? new Date(v.time).toISOString() : null,
                    minutes: Number(v.minutes),
                  };
                  set({ notices: [...(map.notices || []), notice] });
                  create(false);
                }}
              >
                <div className="lx-grid2">
                  <Field title="类型">
                    <select name="kind">
                      {Object.entries(kinds).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field title="目的地">
                    <select name="target" required>
                      {map.nodes
                        .filter((n) => n.destination)
                        .map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.name}
                          </option>
                        ))}
                    </select>
                  </Field>
                </div>
                <Field title="名称或航班号">
                  <input name="name" required maxLength={65} />
                </Field>
                <Field title="当前状态">
                  <input name="status" required maxLength={100} />
                </Field>
                <Field title="预计等候分钟 · 排队时填写">
                  <input name="minutes" min={0} max={1440} type="number" defaultValue="0" />
                </Field>
                <Field title="开始时间 · 活动和航班必填">
                  <input name="time" type="datetime-local" />
                </Field>
                <Field title="过期时间 · 浏览器所在时区">
                  <input name="expires" type="datetime-local" required />
                </Field>
                <button className="lx-btn primary">添加至草稿</button>
              </form>
            </Modal>
          )}
        </>
      )}
      {edit !== undefined && (
        <Modal title="导入或编辑场馆 JSON" close={() => enter(undefined)} wide>
          <div className="lx-stack">
            <p>
              使用 0–100 坐标，kiosk 为起点。目的地标为 destination。长度用米，跨层通道选择 lift 或
              stairs。导入后先预览，再确认发布。
            </p>
            <input
              aria-label="路网文件"
              type="file"
              accept=".json"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                try {
                  if (f.size > 1400000) throw Error('请使用小于 1.4 MB 的文件。');
                  form(await f.text());
                } catch (e) {
                  warn(err(e));
                }
              }}
            />
            <textarea
              className="lx-input"
              rows={15}
              aria-label="路网 JSON"
              value={edit}
              onChange={(e) => form(e.target.value)}
            />
            {message && <div className="lx-error">{message}</div>}
            <div className="lx-row">
              <button
                className="lx-btn primary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    try {
                      await preview(JSON.parse(edit));
                    } catch (e) {
                      warn(e instanceof SyntaxError ? 'JSON 格式有误，请检查括号及逗号。' : err(e));
                    }
                  })
                }
              >
                校验并预览
              </button>
              <button className="lx-btn" onClick={() => form(JSON.stringify(data.example, null, 2))}>
                填入 T2 样例
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
export default function VenueManager() {
  const { data, issue, again } = useData<Data>('venue', false);
  if (!data) return <Loading issue={issue} again={again} />;
  return <WorkingMap key={data.revision} data={data} refresh={again} />;
}
