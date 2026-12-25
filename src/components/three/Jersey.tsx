import type { GarmentJoints } from './tailoring';
import { variantScale, type GarmentScale } from '../../lib/variantScale';
import { useCallback, useEffect, useRef, useState } from 'react';
import * as T from 'three';
import { Rotate3D } from 'lucide-react';
import { Stage, disposeScene, type Build } from './Stage';
import { overlaySurface, type Overlay } from './overlay';
import { collarDeltas, garmentJoints, placeTorso } from './tailoring';
import { shadePanel, weave } from './fabric';
import { drawUniform, fitScale, printInk } from '../../lib/uniform';

interface Shirt {
  english?: boolean;
  color: string;
  size: string;
  number?: string;
  chart?: GarmentScale;
}

// Curved panels share a single seam on the back. UVs wrap the printed ink
// around the same shaped garment at every camera angle.
function fabric(color: string, number?: string) {
  const tile = document.createElement('canvas');
  tile.width = 2048;
  tile.height = 1024;
  const ctx = tile.getContext('2d')!;
  const ink = printInk(color);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, tile.width, tile.height);
  ctx.fillStyle = 'rgba(0,0,0,.085)';
  for (let x = 0; x < 2048; x += 64) ctx.fillRect(x, 0, 30, 1024);
  ctx.fillStyle = 'rgba(255,255,255,.10)';
  for (let y = 0; y < 1024; y += 7) for (let x = (y % 2) * 4; x < 2048; x += 8) ctx.fillRect(x, y, 2, 2);
  for (const x of [512, 1536]) {
    ctx.fillStyle = 'rgba(0,0,0,.23)';
    ctx.beginPath();
    ctx.moveTo(x - 110, 0);
    ctx.lineTo(x + 110, 0);
    ctx.lineTo(x + 46, 1024);
    ctx.lineTo(x - 46, 1024);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = ink;
    ctx.fillRect(x - 21, 228, 12, 796);
    ctx.fillRect(x + 9, 228, 12, 796);
  }
  ctx.fillStyle = ink;
  for (const y of [0, 976]) ctx.fillRect(0, y, 2048, 23);
  ctx.fillRect(0, 1006, 2048, 4);
  ctx.fillStyle = 'rgba(0,0,0,.38)';
  ctx.fillRect(0, 23, 2048, 7);
  // Knit rib and two rows of topstitching share the panel's UVs.
  ctx.fillStyle = 'rgba(6,12,26,.18)';
  for (let x = 0; x < 2048; x += 6) ctx.fillRect(x, 0, 2, 22);
  ctx.fillStyle = 'rgba(255,255,255,.32)';
  for (let x = 0; x < 2048; x += 11) {
    ctx.fillRect(x, 34, 7, 2);
    ctx.fillRect(x, 960, 7, 2);
    ctx.fillRect(x, 967, 7, 2);
  }
  if (number) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.fillStyle = ink;
    ctx.strokeStyle = 'rgba(10,20,45,.25)';
    ctx.lineWidth = 10;
    ctx.font = '900 295px Arial, sans-serif';
    ctx.strokeText(number, 1024, 501, 344);
    ctx.fillText(number, 1024, 501, 344);
    ctx.font = '900 451px Arial, sans-serif';
    for (const x of [0, 2048]) {
      ctx.strokeText(number, x, 487, 416);
      ctx.fillText(number, x, 487, 416);
    }
  }
  const map = new T.CanvasTexture(tile);
  map.colorSpace = T.SRGBColorSpace;
  map.anisotropy = 4;
  return new T.MeshStandardMaterial({ map, roughness: 0.88, side: T.DoubleSide, vertexColors: true, ...weave('knit') });
}

function torso(worn: boolean) {
  const points: number[] = [],
    uv: number[] = [],
    faces: number[] = [];
  const around = 128,
    height = 60;
  const lift = worn ? [new Float32Array((around + 1) * (height + 1) * 3),
    new Float32Array((around + 1) * (height + 1) * 3)] : [];
  for (let j = 0; j <= height; j++) {
    const v = j / height;
    const shoulder = Math.max(0, (v - 0.855) / 0.145);
    const spine = Math.sin((Math.PI * v) / 0.855);
    const width =
      0.82 -
      (worn ? 0.049 * Math.max(0, 1 - v * 2.8) : 0) -
      0.1 * spine -
      0.59 * (worn ? shoulder ** 1.72 : shoulder);
    const radius = 0.33 - 0.056 * spine - 0.14 * shoulder;
    for (let i = 0; i <= around; i++) {
      const u = i / around;
      const angle = 2 * Math.PI * (u - 0.5);
      const x = Math.sin(angle),
        z = Math.cos(angle);
      const drape =
        (Math.sin(9 * angle + v * 0.9) * 0.021 + Math.sin(15 * angle - 2 * v) * 0.008) *
          (1 - Math.min(1, v * 1.45)) +
        0.018 * Math.sin(12 * angle - 4 * v) * Math.sin(v * Math.PI) +
        0.023 * Math.cos(v * 31 + 6 * Math.abs(x)) * Math.abs(x) * Math.exp(-(((v - 0.64) / 0.215) ** 2));
      // The back of the collar belongs behind the wearer. Keep its full
      // profile in the turntable but open the neckline in the camera mesh.
      const front = Math.max(0, z);
      const neck = worn
        ? Math.max(0, (v - 0.81) / 0.19) * (0.077 + 0.135 * front ** 1.64)
        : front ** 2 * 0.156 * shoulder ** 2;
      // Offset the ridge of each fold slightly from its trough. Do not
      // move the collar, hem or side seam when the visitor raises an arm.
      const seam = 0.023 * Math.sin(Math.PI * v) * (1 - 0.7 * T.MathUtils.smoothstep(v, 0.59, 0.93));
      const waist = (v - 0.236 - 0.115 * x + 0.093 * x * x) / 0.148;
      const tuck = worn ? Math.exp(-waist * waist) * (0.018 * Math.sin(6.3 * waist)
        + 0.007 * Math.sin(11 * waist + angle)) * front : 0;
      if (worn) {
        const k = points.length;
        for (const side of [0, 1]) {
          const towards = x * (side ? 1 : -1);
          const path = (v - 0.47 - 0.29 * towards) / 0.145;
          const tension = Math.exp(-path * path - ((towards - 0.48) ** 2) * 3.4) * front;
          lift[side][k + 1] = tension * 0.044;
          lift[side][k + 2] = tension * 0.038 * Math.sin(path * 5 + 0.8 * x);
        }
      }
      points.push(
        width * x * (worn ? 1 - seam * Math.abs(x) ** 4 : 1),
        -1.06 +
          v * 2.14 -
          neck +
          0.014 * Math.cos(4 * angle) * (1 - v) +
          (worn ? 0.07 * x * x * Math.exp(-(((v - 0.887) / 0.094) ** 2)) : 0),
        (radius + drape + tuck) * z
      );
      uv.push(u, v);
      if (i < around && j < height) {
        const a = j * (around + 1) + i,
          b = a + around + 1;
        faces.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
  }
  const mesh = new T.BufferGeometry();
  mesh.setAttribute('position', new T.Float32BufferAttribute(points, 3));
  mesh.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  mesh.setIndex(faces);
  mesh.computeVertexNormals();
  shadePanel(mesh, around, height);
  // Bias only the fabric between shoulder and hip toward the supporting
  // side of a lean. The collar follows its own axis. Coordinates and UVs are
  // immutable, so neither tracking loss nor switching size accumulates drift.
  if (worn) {
    const bend = new Float32Array(points.length);
    for (let i = 0; i < uv.length / 2; i++) {
      const v = uv[i * 2 + 1];
      bend[i * 3] = 0.069 * Math.sin(Math.PI * Math.min(1, (0.36 + v) / 1.21));
    }
    const morphs = [bend, ...lift, ...collarDeltas(mesh)];
    mesh.morphTargetsRelative = true;
    mesh.morphAttributes.position = morphs.map((delta) => new T.BufferAttribute(delta, 3));
    // Relative normals make the crease catch the same light as the shirt.
    // Compute these once per garment, outside the live rendering loop.
    const normal = mesh.getAttribute('normal');
    mesh.morphAttributes.normal = morphs.map((delta) => {
      const folded = new T.BufferGeometry();
      folded.setIndex(mesh.index);
      folded.setAttribute('position', new T.BufferAttribute(delta.map((d, i) => points[i] + d), 3));
      folded.computeVertexNormals();
      const f = folded.getAttribute('normal');
      const difference = new Float32Array(delta.length);
      for (let i = 0; i < difference.length; i++) difference[i] = f.array[i] - normal.array[i];
      folded.dispose();
      return new T.BufferAttribute(difference, 3);
    });
  }
  return mesh;
}

function FlatShirt({ color, size, number, chart, english }: Shirt) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const paint = canvas.current?.getContext('2d');
    if (!paint) return;
    paint.clearRect(0, 0, 520, 420);
    drawUniform(
      paint,
      {
        left: { x: 139, y: 65 },
        right: { x: 381, y: 65 },
        hip: { x: 260, y: 363 },
        elbows: [
          { x: 18, y: 260 },
          { x: 502, y: 260 },
        ],
      },
      color,
      size,
      number,
      chart
    );
  }, [color, size, number, chart]);
  return (
    <div>
      <canvas
        ref={canvas}
        aria-label={english ? '2D shirt preview' : '上衣平面预览'}
        width={520}
        height={420}
        className="mx-auto h-auto w-full max-w-[300px]"
      />
      <p className="text-xs">{english ? 'Showing a 2D preview on this device.' : '当前设备显示平面预览。'}</p>
    </div>
  );
}

function makeJersey(group: T.Group, color: string, number?: string, worn = false) {
  const sideMode = worn ? T.FrontSide : T.DoubleSide;
  const shirt = new T.Mesh(torso(worn), fabric(color, number));
  shirt.material.side = sideMode;
  shirt.castShadow = true;
  shirt.receiveShadow = true;
  group.add(shirt);
  const sleeves: T.Group[] = [];
  for (const side of [-1, 1]) {
    const sleeve = new T.Group();
    sleeve.rotation.z = side * 0.92;
    sleeve.position.set(0.855 * side, 0.523, 0);
    // Sleeve and cuff form one tapered tube, open at the wrist.
    // Close the rounded cap and reduce its height for the camera fit.
    const fabricEdge = [
      [0.241, -0.221],
      [0.254, -0.15],
      [0.287, -0.025],
      [0.31, 0.09],
      [0.308, 0.17],
      [0.288, 0.246],
      [0.246, 0.325],
      [0.181, 0.404],
      [0.086, 0.466],
      [0, 0.484],
    ].map(([r, y]) => new T.Vector2(r, worn && y > 0.17 ? 0.17 + (y - 0.17) * 0.79 : y));
    const shoulder = new T.Mesh(
      new T.LatheGeometry(fabricEdge, 48),
      new T.MeshStandardMaterial({ color, side: sideMode, roughness: 0.88, ...weave('knit', 0.47) })
    );
    shoulder.castShadow = true;
    sleeve.add(shoulder);
    for (const [top, bottom, y, length, paint] of [
      [0.241, 0.234, -0.245, 0.05, printInk(color)],
      [0.234, 0.229, -0.293, 0.046, color],
    ] as const) {
      const part = new T.Mesh(
        new T.CylinderGeometry(top, bottom, length, 48, 1, true),
        new T.MeshStandardMaterial({ color: paint, side: sideMode, roughness: 0.88 })
      );
      part.position.y = y;
      part.castShadow = true;
      sleeve.add(part);
    }
    sleeves.push(sleeve);
    group.add(sleeve);
  }

  const up = new T.Vector3(0, 1, 0);
  const thickness = new T.Vector3(1, 1, 1);
  function dress(joints: GarmentJoints, size: string, ratio?: number, chart?: GarmentScale) {
    const fit = placeTorso(shirt, joints, size, 0.704, ratio, chart);
    if (!fit) return false;
    // When one shoulder recedes, the monocular depth estimate can inflate
    // the visible thickness of a relaxed knit. Keep the chart's panel width,
    // shoulder seams, hem and print fixed. Only change the depth axis.
    const turn = T.MathUtils.smoothstep(Math.abs(joints[1].z - joints[0].z) / fit.width, 0.23, 0.68);
    const dx = (joints[4].x + joints[5].x - joints[0].x - joints[1].x) / 2;
    const relaxed = 1 - T.MathUtils.smoothstep(Math.abs(dx) / fit.width, 0.09, 0.31);
    const compression = relaxed * turn;
    thickness.z = 1 - compression * 0.19 - turn * 0.029;
    shirt.matrix.scale(thickness);
    if (shirt.morphTargetInfluences?.length) {
      shirt.morphTargetInfluences[0] = T.MathUtils.clamp(dx / (0.57 * fit.width), -1, 1);
      shirt.morphTargetInfluences[3] = fit.neckX;
      shirt.morphTargetInfluences[4] = fit.neckY;
    }
    sleeves.forEach((sleeve, i) => {
      sleeve.visible = !joints.concealed?.[i];
      const weights = shirt.morphTargetInfluences;
      if (weights) weights[i + 1] = 0;
      if (!sleeve.visible) return;
      const reach = joints[i + 2].clone().sub(joints[i]);
      const length = T.MathUtils.clamp(reach.length(), fit.unit * 0.75, fit.unit * 1.22);
      const direction = reach.normalize();
      if (weights) weights[i + 1] = T.MathUtils.smoothstep(direction.y + 0.25 * direction.z, -0.94, 0.23);
      const sleeveLength = length * (1 - 0.078 * compression);
      // The distal rim ends 0.316 local units down the tube. Move its
      // origin by the same amount lost when reducing cap height.
      const shift = 0.182 * length + (length - sleeveLength) * 0.316;
      sleeve.position.copy(joints[i]).addScaledVector(direction, shift);
      sleeve.quaternion.setFromUnitVectors(up, direction.negate());
      const radius = fit.unit * (0.784 - 0.065 * compression);
      sleeve.scale.set(radius, sleeveLength, radius);
    });
    return true;
  }
  return dress;
}

export function jerseyLayer(): Overlay {
  const surface = overlaySurface();
  let previous: T.Vector3[] | undefined;
  const group = new T.Group();
  surface.scene.add(group);
  let current = '',
    dress: ReturnType<typeof makeJersey> | undefined;
  function clear() {
    disposeScene(group);
    group.clear();
    dress = undefined;
  }
  return {
    reset() {
      previous = undefined;
    },
    draw(ctx, pose, product, size, number, scene) {
      previous = garmentJoints(pose, ctx.canvas.width, ctx.canvas.height, false, previous);
      if (!previous) return false;
      const color = product.tint || '#395b83';
      const key = color + ':' + (number || '');
      if (!dress || current !== key) {
        clear();
        dress = makeJersey(group, color, number, true);
        current = key;
      }
      if (!dress(previous, size, scene?.width, variantScale(product, size))) return false;
      surface.composite(ctx, scene?.light, scene?.frame && { ...scene.frame, pose, cut: 'jersey' });
      return true;
    },
    close() {
      previous = undefined;
      clear();
      surface.close();
    },
  };
}

export default function Jersey({ color, size, number, chart, english }: Shirt) {
  const [back, setBack] = useState(false);
  const build = useCallback<Build>(
    (group) => {
      makeJersey(group, color, number);
      const ratio = chart?.width ?? fitScale(size);
      group.scale.set(ratio, chart?.length ?? 1 + (ratio - 1) * 0.5, ratio);
      return {
        eye: [1.33, 0.38, back ? -6 : 6],
        target: [0, -0.09, 0],
        background: '#edf1f7',
        width: 3.47,
        height: 2.77,
        minPolar: 0.78,
        maxPolar: 2.28,
      };
    },
    [color, size, number, back, chart]
  );
  return (
    <div className="space-y-2">
      <Stage
        english={english}
        label={english ? '3D shirt preview' : '上衣立体预览'}
        build={build}
        height="h-[266px]"
        fallback={<FlatShirt english={english} color={color} size={size} number={number} chart={chart} />}
      >
        <button
          type="button"
          onClick={() => setBack(!back)}
          className="absolute top-2 left-2 inline-flex items-center gap-1.5 rounded-xl bg-white/95 px-3 py-2 text-xs font-medium text-slate-800 shadow-sm"
        >
          <Rotate3D size={15} />
          {back ? (english ? 'Front' : '查看正面') : (english ? 'Back' : '查看背面')}
        </button>
      </Stage>
      <p className="text-xs leading-5 text-slate-600">
        {english ? 'Size ' : '尺码 '}{size}
        {number ? (english ? ' · Number ' : ' · 号码 ') + number : ''}
        {english ? ' · Drag to rotate. No camera needed.' : '　可拖动旋转，无需相机。'}
      </p>
    </div>
  );
}
