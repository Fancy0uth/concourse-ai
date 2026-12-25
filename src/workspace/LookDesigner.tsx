import { useEffect, useRef, useState, type RefObject } from 'react';
import { Palette, RotateCcw, ScanEye } from 'lucide-react';
import { Field, useDesk } from './core';
import type { StudioData } from './Studio';

const pigments = { hair: '发色', jacket: '外套', trim: '衣领', accent: '点缀' };
type Pigment = keyof typeof pigments;
const keys = Object.keys(pigments) as Pigment[];
const outfits = {
  scarf: '领巾制服',
  tie: '领带西装',
  headset: '耳麦套装',
  crew: '圆领上衣',
  knit: '高领针织',
};
const frames = { none: '无眼镜', ink: '深色粗框', gold: '金色细框' };
const defaults = {
  base: 'lin',
  uniform: 'scarf',
  glasses: 'none',
  hair: '#382633',
  jacket: '#1e525e',
  trim: '#286776',
  accent: '#e6a058',
};
export type Design = { look: typeof defaults; thumb?: string };

// Sample small fixed areas of the cropped frame. No face detection or
// identity embedding. Medians reduce edge and compression artifacts.
function palette(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  function sample(x: number, y: number) {
    const data = context.getImageData(
      Math.round(canvas.width * x) - 9,
      Math.round(canvas.height * y) - 9,
      19,
      19
    ).data;
    const rgb = [0, 1, 2].map((channel) => {
      const values: number[] = [];
      for (let i = channel; i < data.length; i += 4) values.push(data[i]);
      return values
        .sort((a, b) => a - b)[180]
        .toString(16)
        .padStart(2, '0');
    });
    return '#' + rgb.join('');
  }
  return {
    hair: sample(0.5, 0.13),
    jacket: sample(0.22, 0.9),
    trim: sample(0.38, 0.82),
    accent: sample(0.5, 0.85),
  };
}

export default function LookDesigner({
  value,
  set,
  canvas,
  guides,
  ready,
}: {
  value?: Design;
  set: (design?: Design) => void;
  canvas: RefObject<HTMLCanvasElement>;
  guides: StudioData['guides'];
  ready: boolean;
}) {
  const { post, busy } = useDesk();
  const [waiting, wait] = useState(false);
  const [error, warn] = useState('');
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    []
  );
  const look = value?.look || defaults;
  function update(next?: typeof defaults) {
    generation.current++;
    warn('');
    wait(false);
    set(next ? { look: next } : undefined);
  }
  async function preview() {
    const now = ++generation.current;
    wait(true);
    warn('');
    try {
      const { thumb } = await post<{ thumb: string }>('portraits/preview-guide', {
        look,
        styleAllowed: true,
      });
      if (now === generation.current) set({ look, thumb });
    } catch (e) {
      if (now === generation.current) warn(e instanceof Error ? e.message : '造型生成失败，请重试。');
    } finally {
      if (now === generation.current) wait(false);
    }
  }
  return (
    <section className="lx-look" aria-label="定制三维造型">
      <label className="lx-check">
        <input
          type="checkbox"
          name="styleAllowed"
          disabled={busy || !ready}
          checked={!!value}
          onChange={(e) => update(e.target.checked ? defaults : undefined)}
        />
        已另获授权，可从此帧取色并在所选渠道使用定制三维造型
      </label>
      {value && (
        <>
          <div className="lx-look-editor">
            <div className="lx-look-preview" aria-live="polite">
              {value.thumb ? (
                <img alt="LAM 造型预览" src={value.thumb} />
              ) : (
                <>
                  <ScanEye />
                  <span>{waiting ? '正在渲染…' : '等待预览'}</span>
                </>
              )}
            </div>
            <fieldset className="lx-form" disabled={busy}>
              <Field title="造型底稿">
                <select
                  aria-label="造型底稿"
                  value={look.base}
                  onChange={(e) => update({ ...look, base: e.target.value })}
                >
                  {guides.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name} · {g.role}
                    </option>
                  ))}
                </select>
              </Field>
              <div className="lx-grid2">
                <Field title="服装款式">
                  <select
                    aria-label="服装款式"
                    value={look.uniform}
                    onChange={(e) => update({ ...look, uniform: e.target.value })}
                  >
                    {Object.entries(outfits).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field title="眼镜">
                  <select
                    aria-label="眼镜"
                    value={look.glasses}
                    onChange={(e) => update({ ...look, glasses: e.target.value })}
                  >
                    {Object.entries(frames).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className="lx-look-colors">
                {keys.map((k) => (
                  <label key={k}>
                    {pigments[k]}
                    <input
                      type="color"
                      aria-label={pigments[k]}
                      value={look[k]}
                      onChange={(e) => update({ ...look, [k]: e.target.value })}
                    />
                  </label>
                ))}
              </div>
              <div className="lx-row">
                <button
                  type="button"
                  className="lx-link"
                  disabled={!ready}
                  onClick={() => canvas.current && update({ ...look, ...palette(canvas.current) })}
                >
                  <Palette />
                  从裁切帧取色
                </button>
                <button type="button" className="lx-link" onClick={() => update(defaults)}>
                  <RotateCcw />
                  还原
                </button>
                <button
                  type="button"
                  className="lx-btn"
                  disabled={waiting || !ready}
                  onClick={() => void preview()}
                >
                  预览三维造型
                </button>
              </div>
            </fieldset>
          </div>
          {error && (
            <p role="alert" className="lx-error">
              {error}
            </p>
          )}
          <small>
            取色来自顶部与下方三个固定区域，可逐色调整。预览只发送造型选项与色值。请先预览，再交给另一位管理员审核。获批后选择
            LAM 视频即可使用，外站挂件仅展示封面。
          </small>
        </>
      )}
    </section>
  );
}
