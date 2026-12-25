import { variantScale, type GarmentScale } from '../../lib/variantScale';
import { useCallback, useState } from 'react';
import { Rotate3D } from 'lucide-react';
import * as T from 'three';
import { garmentJoints } from './tailoring';
import { Stage, disposeScene, type Build } from './Stage';
import { jacket } from './coat';
import { type Overlay, overlaySurface } from './overlay';
import { cutOf, cuts, type Cut } from '../../lib/outerwear';
import { fitScale } from '../../lib/uniform';

export default function Outerwear({
  english,
  cut,
  color,
  size,
  chart,
}: {
  english?: boolean;
  cut: Cut;
  color: string;
  size: string;
  chart?: GarmentScale;
}) {
  const [back, reverse] = useState(false);
  const build = useCallback<Build>(
    (group) => {
      const { root } = jacket(cut, color, true, chart);
      const fit = chart?.width ?? fitScale(size);
      root.scale.set(fit, chart?.length ?? 0.68 + 0.32 * fit, fit);
      root.rotation.y = back ? Math.PI + 0.24 : 0.24;
      group.add(root);
      return {
        eye: [0, 0.68, 5],
        target: [0, -0.04, 0],
        background: '#eff2f5',
        width: 3.52,
        height: 3.04,
        minPolar: 0.61,
        maxPolar: 2.3,
      };
    },
    [cut, color, size, back, chart]
  );
  return (
    <div className="@container space-y-2">
      <Stage
        english={english}
        label={english ? '3D jacket preview' : '外套立体预览'}
        build={build}
        compactToolbar
        height="h-[clamp(208px,29vh,292px)] @max-[420px]:h-[280px]"
        fallback={
          <div role="status" className="flex items-center gap-3 p-4">
            <span
              className="size-10 shrink-0 rounded-full border border-black/10"
              style={{ background: color }}
            />
            <span>
              {english ? 'No 3D on this device. You can still choose a color and size.' :
                cuts[cut] + ' · ' + size + '。当前设备无法显示三维款式，仍可选色、换码和购买。'}
            </span>
          </div>
        }
      >
        <button
          type="button"
          onClick={() => reverse(!back)}
          className="absolute top-2 left-2 inline-flex items-center gap-1.5 rounded-xl bg-white/95 px-3 py-2 text-xs font-medium text-slate-800 shadow-sm"
        >
          <Rotate3D size={15} />
          {back ? (english ? 'Front' : '查看正面') : (english ? 'Back' : '查看背面')}
        </button>
      </Stage>
      <p className="text-xs leading-5 text-slate-600">
        {english ? 'Size ' + size + ' · Drag to rotate.' : cuts[cut] + ' · ' + size + '　拖动可旋转查看细节。'}
      </p>
    </div>
  );
}

export function coatLayer(): Overlay {
  const surface = overlaySurface();
  let last: T.Vector3[] | undefined,
    current = '',
    outfit: ReturnType<typeof jacket> | undefined;
  function clear() {
    if (!outfit) return;
    surface.scene.remove(outfit.root);
    disposeScene(outfit.root);
    outfit = undefined;
  }
  return {
    reset() {
      last = undefined;
    },
    draw(ctx, pose, product, size, _number, scene) {
      const cut = cutOf(product);
      last = garmentJoints(pose, ctx.canvas.width, ctx.canvas.height, true, last);
      if (!cut || !last) return false;
      const color = product.tint || '#395b83';
      if (!outfit || current !== cut + color) {
        clear();
        outfit = jacket(cut, color, false);
        current = cut + color;
        surface.scene.add(outfit.root);
      }
      if (!outfit.dress(last, size, scene?.width, variantScale(product, size))) return false;
      surface.composite(ctx, scene?.light, scene?.frame && { ...scene.frame, pose, cut: 'coat' });
      return true;
    },
    close() {
      clear();
      surface.close();
      last = undefined;
    },
  };
}
