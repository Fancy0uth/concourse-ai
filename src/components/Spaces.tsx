import { forwardRef, lazy, Suspense, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { RotateCcw, ShoppingBag, Undo2 } from 'lucide-react';
import type { ConversationControl } from './TranslatePanel';
import type { InventoryItem } from '../types';
import { action, money, neutral, type Picked } from '../lib/shop';
import { request } from '../lib/visit';

import { arrange, design, slot, objects, type Feature } from '../lib/space';
const Lounge = lazy(() => import('./three/Lounge'));
const original = arrange([]);

type Props = {
  getKey: () => Promise<string>;
  select: (choice: Picked) => void;
  speak: (text: string) => void;
  onReply: (text: string) => void;
};
export const Spaces = forwardRef<ConversationControl, Props>(({ getKey, select, speak, onReply }, ref) => {
  const [history, setHistory] = useState([original]);
  const [text, setText] = useState('');
  const [answer, setAnswer] = useState('点选家具，或告诉我想换什么颜色。');
  const [items, setItems] = useState<InventoryItem[]>([]);
  const get = useRef(getKey);
  const room = history.at(-1)!;
  const [store, setStore] = useState('');
  const current = items.find((i) => i.sku === room.skus[room.focus]);
  const options = items.filter((i) => slot(i) === room.focus);
  const chair = items.find((i) => i.sku === room.skus.chair);
  const other = Object.keys(chair?.stockBySize || {}).find((v) => v !== room.chair);
  const shortcuts = [
    ...(other ? ['椅子换成' + other] : []),
    '往右移椅子',
    '看看边几',
    '看看落地灯',
    room.night ? '切换白天' : '切换夜间',
  ];
  const currentSize = room[room.focus];

  useEffect(() => {
    let active = true;
    void (async () => {
      const key = await get.current();
      if (!key || !active) return;
      const data = await request<{ catalog: InventoryItem[]; store: string }>('shop', key);
      if (active) {
        const list = data.catalog.filter((i) => slot(i));
        setItems(list);
        setStore(data.store);
        setHistory([arrange(list)]);
        if (!list.length) setAnswer('门店暂未关联空间商品，可先体验陈设和灯光。');
      }
    })().catch(() => {
      if (active) setAnswer('商品暂时无法加载，仍可浏览空间。');
    });
    return () => {
      active = false;
    };
  }, []);

  function explain(message: string) {
    setAnswer(message);
    onReply(message);
    speak(message);
  }
  function say(input: string) {
    const q = input.trim().toLowerCase();
    if (!q) return;
    setText('');
    if (/重置|复原|reset/.test(q)) {
      setHistory([arrange(items)]);
      explain('已恢复最初的休息室陈设。');
      return;
    }
    if (/撤销|上一步|undo/.test(q)) {
      if (history.length === 1) {
        explain('已是初始布置。');
        return;
      }
      setHistory(history.slice(0, -1));
      explain('已撤销上次调整。');
      return;
    }
    const result = design(room, items, q);
    if (result.room) setHistory([...history.slice(-19), result.room]);
    explain(result.reply);
  }
  useImperativeHandle(ref, () => ({ say }));
  return (
    <section aria-label="空间体验" className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold">{store || '体验间'} · 空间搭配</h2>
        <div className="flex gap-2">
          <button className={neutral} disabled={history.length <= 1} onClick={() => say('撤销')}>
            <Undo2 size={14} />
            撤销
          </button>
          <button className={neutral} onClick={() => say('重置')}>
            <RotateCcw size={14} />
            重置
          </button>
        </div>
      </div>
      <Suspense fallback={<p>加载休息室…</p>}>
        <Lounge room={room} onPick={(id) => say(objects[id as Feature])} />
      </Suspense>
      <p className="text-xs leading-5 text-slate-600">
        拖动旋转，点选家具查看规格。空间和家具造型为示意，配色和库存以当前规格为准。
      </p>
      <div className="flex flex-wrap gap-1.5">
        {shortcuts.map((q) => (
          <button
            key={q}
            className="rounded-lg bg-slate-100 px-2.5 py-2 text-xs text-slate-700 hover:bg-slate-200"
            onClick={() => say(q)}
          >
            {q}
          </button>
        ))}
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          say(text);
        }}
      >
        <input
          className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3"
          placeholder={other ? '例如，把椅子换成' + other : '例如，椅子往右移'}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button className={action} disabled={!text.trim()}>
          调整
        </button>
      </form>
      <p className="rounded-xl bg-blue-50 p-3 text-blue-950" role="status">
        {answer}
      </p>
      {current && (
        <div className="space-y-2 rounded-xl border border-slate-200 p-3">
          {options.length > 1 && (
            <select
              aria-label="家具款式"
              className="w-full rounded-lg border border-slate-200 p-2"
              value={current.sku}
              onChange={(e) => say(e.target.value)}
            >
              {options.map((i) => (
                <option value={i.sku} key={i.sku}>
                  {i.name} · {i.sku}
                </option>
              ))}
            </select>
          )}
          <p className="font-semibold">
            {current.name} · {currentSize} · {money(current.price * 100)}
          </p>
          <p className="text-xs text-slate-500">
            {current.sku} · {current.aisle} · 余 {current.stockBySize[currentSize]} 件
          </p>
          <p className="text-xs text-slate-600">
            {current.stockSources?.[currentSize] || current.source} ·{' '}
            {new Date(current.stockTimes?.[currentSize] || current.updatedAt || '').toLocaleString('zh-CN')}
          </p>
          <div className="flex flex-wrap gap-2">
            {Object.keys(current.stockBySize).map((o) => (
              <button
                className={neutral}
                key={o}
                aria-pressed={o === currentSize}
                onClick={() => say('换成' + o)}
              >
                {current.finishes?.[o] && (
                  <span
                    className="h-3.5 w-3.5 rounded-full ring-1 ring-black/10"
                    style={{ background: current.finishes[o] }}
                  />
                )}
                {o}
              </button>
            ))}
          </div>
          <button
            className={action}
            disabled={!current.stockBySize[currentSize]}
            onClick={() => select({ sku: current.sku, size: currentSize })}
          >
            <ShoppingBag size={16} />
            选购同款
          </button>
        </div>
      )}
    </section>
  );
});
