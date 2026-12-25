import type { GarmentScale } from './variantScale';
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';

type Point = { x: number; y: number };
type Geometry = { left: Point; right: Point; hip: Point; elbows: Point[] };
const mid = (a: Point, b: Point) => ({ x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 });
const len = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const mix = (a: Point, b: Point) => ({ x: 0.7 * a.x + 0.3 * b.x, y: 0.7 * a.y + 0.3 * b.y });

export function uniformPlacement(
  pose: NormalizedLandmark[],
  w: number,
  h: number,
  last?: Geometry
): Geometry | undefined {
  const valid = (n: number) => {
    const p = pose[n];
    return (
      p &&
      Number.isFinite(p.x + p.y) &&
      p.x > 0.01 &&
      p.x < 0.99 &&
      p.y > 0.01 &&
      p.y < 0.99 &&
      p.visibility > 0.56
    );
  };
  if (![11, 12, 23, 24].every(valid)) return;
  const point = (n: number) => ({ x: (1 - pose[n].x) * w, y: pose[n].y * h });
  const leftFirst = pose[11].x > pose[12].x;
  const left = point(leftFirst ? 11 : 12),
    right = point(leftFirst ? 12 : 11);
  const hip = mid(point(23), point(24));
  const top = mid(left, right);
  const width = len(left, right),
    height = len(top, hip);
  if (
    width < w * 0.065 ||
    height < h * 0.1 ||
    hip.y <= top.y + height * 0.52 ||
    width > height * 1.65 ||
    width < height * 0.33
  )
    return;
  const elbows = (leftFirst ? [13, 14] : [14, 13]).map((n, i) => {
    const shoulder = i ? right : left;
    const elbow = point(n);
    return valid(n) && len(elbow, shoulder) > 0.12 * width
      ? elbow
      : { x: shoulder.x + (i ? 1 : -1) * 0.16 * width, y: shoulder.y + 0.68 * width };
  });
  if (!last || len(top, mid(last.left, last.right)) > width * 0.53) return { left, right, hip, elbows };
  return {
    left: mix(left, last.left),
    right: mix(right, last.right),
    hip: mix(hip, last.hip),
    elbows: elbows.map((e, i) => mix(e, last.elbows[i])),
  };
}

const scale: Record<string, number> = { XS: 0.91, S: 0.96, M: 1, L: 1.05, XL: 1.09, XXL: 1.13 };
export const fitScale = (size: string) => (Object.hasOwn(scale, size) ? scale[size] : 1);
export function printInk(color: string) {
  const level =
    parseInt(color.slice(1, 3), 16) * 0.3 +
    parseInt(color.slice(3, 5), 16) * 0.6 +
    parseInt(color.slice(5), 16) * 0.1;
  return level > 190 ? '#182d4b' : '#ffffff';
}
export function drawUniform(
  ctx: CanvasRenderingContext2D,
  place: Geometry,
  color: string,
  size: string,
  jersey?: string,
  chart?: GarmentScale
) {
  const { left, right, hip, elbows } = place;
  const top = mid(left, right),
    base = len(left, right),
    width = base * 1.22 * (chart?.width ?? fitScale(size));
  const shoulder = { x: (right.x - left.x) / base, y: (right.y - left.y) / base };
  const ink = printInk(color);
  ctx.save();
  ctx.lineJoin = 'round';
  for (const [i, point] of [left, right].entries()) {
    const elbow = elbows[i],
      arm = len(point, elbow);
    const cap = Math.min(arm * 0.57, width * 0.41);
    ctx.save();
    ctx.translate(point.x, point.y);
    ctx.rotate(Math.atan2(elbow.y - point.y, elbow.x - point.x));
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-0.12 * width, -0.15 * width);
    ctx.lineTo(cap, -0.13 * width);
    ctx.lineTo(cap, 0.13 * width);
    ctx.lineTo(-0.12 * width, 0.16 * width);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = ink;
    ctx.fillRect(cap - width * 0.055, -0.13 * width, width * 0.024, width * 0.26);
    ctx.restore();
  }
  // The cross-axis follows both shoulders. The vertical axis follows torso lean.
  const height = chart?.length ?? 1;
  ctx.transform(
    shoulder.x * width,
    shoulder.y * width,
    (hip.x - top.x) * height,
    (hip.y - top.y) * height,
    top.x,
    top.y
  );
  const shape = new Path2D(
    'M-0.52 -0.09 L-0.18 -0.14 Q0 0.10 0.18 -0.14 L0.52 -0.09 L0.49 0.15 Q0.39 0.48 0.48 1.07 Q0 1.12 -0.48 1.07 Q-0.39 0.48 -0.49 0.15Z'
  );
  ctx.fillStyle = color;
  ctx.fill(shape);
  ctx.clip(shape);
  const shade = ctx.createLinearGradient(-0.5, 0, 0.5, 0);
  for (const [d, c] of [
    [0, '#0011226e'],
    [0.13, '#ffffff13'],
    [0.22, '#00102121'],
    [0.48, '#ffffff19'],
    [0.76, '#0010210a'],
    [0.88, '#ffffff12'],
    [1, '#0011227a'],
  ] as const)
    shade.addColorStop(d, c);
  ctx.fillStyle = shade;
  ctx.fillRect(-0.55, -0.18, 1.1, 1.32);
  ctx.strokeStyle = ink;
  ctx.lineWidth = 0.034;
  ctx.stroke(new Path2D('M-0.20 -0.15 Q0 0.13 0.20 -0.15 M-0.5 0.99 Q0 1.04 0.5 0.99'));
  ctx.globalAlpha = 0.36;
  ctx.lineWidth = 0.012;
  ctx.stroke(
    new Path2D(
      'M-0.49 -0.06 Q-0.34 0.1 -0.46 0.31 M0.49 -0.06 Q0.34 0.1 0.46 0.31 M-0.5 0.94 Q0 0.99 0.5 0.94'
    )
  );
  ctx.globalAlpha = 1;
  ctx.fillStyle = ink;
  ctx.textAlign = 'center';
  ctx.scale(1 / 200, 1 / 200);
  if (jersey) {
    ctx.font = '900 84px Arial,sans-serif';
    ctx.fillText(jersey, 0, 123, 122);
  }

  ctx.restore();
}

export function uniformCard(source: HTMLCanvasElement, name: string, mark: string) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d')!;
  const width = (c.width = 1080);
  const height = Math.round((source.height * width) / source.width);
  c.height = height + 156;
  ctx.fillStyle = '#101d37';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(source, 0, 0, width, height);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 42px sans-serif';
  ctx.fillText(name, 36, height + 67, width - 250);
  ctx.font = '24px sans-serif';
  ctx.fillStyle = '#c9d8ef';
  ctx.fillText('试穿纪念  /  示意合成  ·  ' + new Date().toLocaleDateString('zh-CN'), 38, height + 117);
  ctx.fillStyle = '#b4f2d2';
  ctx.font = 'bold 52px sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(mark, width - 34, height + 94, 202);
  return new Promise<Blob>((resolve, reject) =>
    c.toBlob(
      (blob) => {
        c.width = c.height = 1;
        if (blob) resolve(blob);
        else reject(Error('请重新拍摄。'));
      },
      'image/jpeg',
      0.9
    )
  );
}
