import { useState } from 'react';

export type PageInfo = { number: number; more: boolean };
export type Paginated = { page: PageInfo };

export function usePages(base: string) {
  const [number, set] = useState(1);
  const path = base + (number > 1 ? (base.includes('?') ? '&' : '?') + 'page=' + number : '');
  return { path, number, set, reset: () => set(1) };
}

export function Pages({ page, turn, title }: { page: PageInfo; turn: (n: number) => void; title: string }) {
  if (!page || (page.number === 1 && !page.more)) return null;
  return (
    <div className="lx-pages" role="group" aria-label={title + '翻页'}>
      <button type="button" className="lx-link" onClick={() => turn(page.number - 1)} disabled={page.number <= 1}>
        上一页
      </button>
      <small>第 {page.number} 页</small>
      <button type="button" className="lx-link" onClick={() => turn(page.number + 1)} disabled={!page.more}>
        下一页
      </button>
    </div>
  );
}
