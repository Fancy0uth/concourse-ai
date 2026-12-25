import { variantScale } from '../../lib/variantScale';
import { useMemo } from 'react';
import * as T from 'three';
import { Stage, line, box, disposeScene, type Build } from './Stage';
import { overlaySurface } from './overlay';
import type { Fit } from '../../lib/fit';
import type { InventoryItem } from '../../types';

function oval(round: boolean) {
  const points = [];
  const n = round ? 0.95 : 0.52;
  for (let i = 0; i < 80; i++) {
    const angle = (i * Math.PI) / 40;
    const x = Math.cos(angle),
      y = Math.sin(angle);
    points.push(
      new T.Vector2(
        Math.sign(x) * Math.abs(x) ** n * 1.22,
        Math.sign(y) * Math.abs(y) ** n * (round ? 1.08 : 0.9)
      )
    );
  }
  return points;
}

function frameSize(size: string) {
  return size === 'L' ? 1.055 : size === 'S' ? 0.94 : 1;
}

function glasses(product: InventoryItem, worn: boolean) {
  const group = new T.Group();

  const tint = product.tint || '#202732';
  const round = product.family === 'LOOP';
  const points = oval(round);
  const band = round ? 0.074 : 0.095;
  for (const s of [-1, 1]) {
    const lens = new T.Group();
    lens.position.set(1.54 * s, 0, 0);
    lens.rotation.y = 0.095 * s;
    group.add(lens);
    const outline = new T.CatmullRomCurve3(
      points.map((p) => new T.Vector3(p.x, p.y, 0)),
      true
    );
    lens.add(
      new T.Mesh(
        new T.TubeGeometry(outline, 112, band, 14, true),
        new T.MeshStandardMaterial({ color: tint, roughness: 0.22, metalness: 0.38 })
      )
    );
    // A gently convex lens softens the inner reflection toward the rim.
    // Shade the glass itself so its transparency follows head rotation.
    const surfacePoints = [new T.Vector3(0, 0, 0.074)];
    const lensColors = [1.15, 1.15, 1.15];
    const triangles: number[] = [];
    for (let ring = 1; ring <= 5; ring++) {
      const r = ring / 5, start = surfacePoints.length, count = points.length;
      for (const [i, p] of points.entries()) {
        const a = start + i, b = start + (i + 1) % count;
        if (ring === 1) triangles.push(0, a, b);
        else triangles.push(a - count, a, b, b, b - count, a - count);
        surfacePoints.push(new T.Vector3(p.x * r, p.y * r, 0.074 * (1 - r * r)));
        const gain = 1.15 - 0.37 * r * r + 0.16 * p.y * r;
        lensColors.push(gain, gain, gain);
      }
    }
    const pane = new T.BufferGeometry().setFromPoints(surfacePoints);
    pane.setIndex(triangles);
    pane.setAttribute('color', new T.Float32BufferAttribute(lensColors, 3));
    pane.computeVertexNormals();
    const glass = new T.Mesh(
      pane,
      new T.MeshPhysicalMaterial({
        color: tint,
        vertexColors: true,
        side: T.DoubleSide,
        transparent: true,
        opacity: worn ? 0.34 : 0.56,
        roughness: 0.07,
        metalness: 0.1,
        clearcoat: 0.75,
        clearcoatRoughness: 0.08,
      })
    );
    lens.add(glass);
    const detail = line(lens, [-0.68, 0.55, 0.06], [0.24, 0.55, 0.06], 0.014, '#ffffff');
    detail.material.transparent = true;
    detail.material.opacity = 0.36;
    box(group, [0.34, 0.23, 0.22], [s * 2.76, 0.25, -0.11], tint);
    box(group, [0.075, 0.12, 0.235], [s * 2.82, 0.25, -0.085], '#c59144', { metalness: 0.7 });
    // Brass rivets and a real curved temple. Only the part reaching
    // the ear is visible in a frontal fitting.
    const rivet = new T.Mesh(
      new T.SphereGeometry(0.049, 12, 8),
      new T.MeshStandardMaterial({ color: '#f4d598', metalness: 0.73, roughness: 0.24 })
    );
    rivet.position.set(s * 2.822, 0.25, 0.058);
    group.add(rivet);
    const arm = new T.CatmullRomCurve3([
      new T.Vector3(s * 2.83, 0.25, -0.12),
      new T.Vector3(s * 2.861, 0.267, -0.93),
      new T.Vector3(s * 2.79, 0.291, -1.83),
      new T.Vector3(s * (worn ? 2.59 : 2.76), 0.27, worn ? -2.7 : -3.85),
    ]);
    group.add(
      new T.Mesh(
        new T.TubeGeometry(arm, 24, 0.074, 10),
        new T.MeshStandardMaterial({ color: tint, roughness: 0.33 })
      )
    );
    if (worn) continue;
    const end = new T.CatmullRomCurve3(
      [
        [2.76, 0.27, -3.8],
        [2.7, 0.19, -4.45],
        [2.62, -0.5, -5.3],
      ].map(([x, y, z]) => new T.Vector3(x * s, y, z))
    );
    group.add(new T.Mesh(new T.TubeGeometry(end, 36, 0.09, 12), new T.MeshStandardMaterial({ color: tint })));
  }
  const bridge = new T.CatmullRomCurve3([
    new T.Vector3(-0.34, 0.22, 0.09),
    new T.Vector3(0, 0.38, 0.16),
    new T.Vector3(0.34, 0.22, 0.09),
  ]);
  group.add(
    new T.Mesh(new T.TubeGeometry(bridge, 32, 0.08, 14), new T.MeshStandardMaterial({ color: tint }))
  );

  if (worn) {
    // A depth-only head blocks the far arm during a turn. It never
    // samples a camera texture or paints any simulated face pixels.
    const head = new T.Mesh(
      new T.SphereGeometry(1, 40, 24),
      new T.MeshBasicMaterial({ colorWrite: false, depthWrite: true })
    );
    head.scale.set(2.789, 3.66, 2.15);
    head.position.set(0, -0.446, -2.415);
    head.renderOrder = -5;
    group.add(head);
  }
  return group;
}

export function eyewearLayer() {
  const surface = overlaySurface();
  let last = '',
    model: T.Group | undefined;
  function clear() {
    if (!model) return;
    surface.scene.remove(model);
    disposeScene(model);
    model = undefined;
  }
  return {
    draw(ctx: CanvasRenderingContext2D, fit: Fit, product: InventoryItem, size: string) {
      const key = product.family + ':' + product.tint;
      if (!model || key !== last) {
        clear();
        model = glasses(product, true);
        surface.scene.add(model);
        last = key;
      }
      // Estimate roll and head depth from the eye-line and temple plane.
      // The component mirrors both this camera plane and the source video.
      model.position.set(fit.x, ctx.canvas.height - fit.y, 0);
      model.rotation.set(fit.pitch, fit.turn, -fit.angle, 'ZYX');
      model.scale.setScalar((fit.width / 5.58) * (variantScale(product, size)?.width ?? frameSize(size)));
      ctx.save();
      try {
        ctx.shadowBlur = Math.min(7, fit.width * 0.022);
        ctx.shadowOffsetY = Math.min(5, fit.width * 0.018);
        ctx.shadowOffsetX = fit.turn * ctx.shadowOffsetY;
        ctx.shadowColor = 'rgba(34,17,11,.3)';
        surface.composite(ctx);
      } finally {
        ctx.restore();
      }
    },
    close() {
      clear();
      surface.close();
    },
  };
}

export default function Eyewear({ product, size }: { product: InventoryItem; size: string }) {
  const build = useMemo<Build>(
    () => (root) => {
      const group = glasses(product, false);
      root.add(group);
      group.scale.setScalar(variantScale(product, size)?.width ?? frameSize(size));
      return {
        eye: [5.1, 4.1, 10.7],
        target: [0, 0, -1.6],
        height: 5.4,
        width: 8.9,
        background: '#f1eee7',
        maxPolar: 2.75,
      };
    },
    [product, size]
  );
  return (
    <Stage
      build={build}
      label="眼镜三维商品"
      height="h-[244px]"
      fallback={
        <p className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900">
          此设备暂不支持 3D。您仍可试戴或查看规格。
        </p>
      }
    >
      <span className="pointer-events-none absolute left-3 top-3 text-[11px] font-semibold tracking-widest text-slate-600">
        3D　拖动旋转
      </span>
    </Stage>
  );
}
