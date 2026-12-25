import { variantScale } from '../../lib/variantScale';
import { weave } from './fabric';
import { overlaySurface, type Appearance } from './overlay';
import { useMemo } from 'react';
import * as T from 'three';
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import { Stage, disposeScene, type Build } from './Stage';
import type { InventoryItem } from '../../types';
import { printInk } from '../../lib/uniform';

type Vec = [number, number, number];
// Longitudinal cross sections of an original shoe, in local units:
// heel-to-toe position, half-width, sole rise and height of the upper.
const sections = [
  [-1.42, 0.025, 0.12, 0.24],
  [-1.38, 0.2, 0.074, 0.65],
  [-1.27, 0.359, 0.035, 0.93],
  [-1.08, 0.415, 0, 1.03],
  [-0.91, 0.425, 0.003, 0.97],
  [-0.68, 0.4, 0.022, 0.91],
  [-0.48, 0.354, 0.046, 1.0],
  [-0.25, 0.361, 0.05, 0.95],
  [0, 0.382, 0.024, 0.788],
  [0.26, 0.44, 0.006, 0.655],
  [0.51, 0.477, 0, 0.557],
  [0.73, 0.469, 0.014, 0.493],
  [0.94, 0.419, 0.052, 0.46],
  [1.16, 0.338, 0.126, 0.438],
  [1.3, 0.238, 0.205, 0.4],
  [1.388, 0.086, 0.284, 0.358],
  [1.405, 0.008, 0.316, 0.327],
];
const pi = Math.PI;
const sizeScale = (s: string) => (Number(s) >= 31 && Number(s) <= 49 ? 1 + (Number(s) - 42) * 0.012 : 1);
function runner(item: InventoryItem, small = false) {
  const group = new T.Group();
  const race = item.category === 'Racing';
  const shell = item.tint || (race ? '#ff562c' : '#245fc3');
  const ink = printInk(shell);
  const seam = new T.Color(shell).multiplyScalar(0.47);
  const soleColor = race ? '#ffe9cc' : '#f3f6f8';
  const material = (color: T.ColorRepresentation, roughness = 0.7) =>
    new T.MeshStandardMaterial({ color, roughness, side: T.DoubleSide });
  const toeRise = (x: number) => (race ? Math.max(0, x - 0.4) ** 2 * 0.063 : 0);
  const add = (shape: T.BufferGeometry, mat: T.Material) => {
    const mesh = new T.Mesh(shape, mat);
    mesh.castShadow = true;
    group.add(mesh);
    return mesh;
  };
  function panel(layer: 'rubber' | 'foam' | 'mesh', color: string) {
    const points: number[] = [],
      index: number[] = [];
    const sides = small ? 32 : 48;
    const uv: number[] = [];
    const tones: number[] = [];
    const row = sides + 1;
    for (const [i, [x, w, lid, h]] of sections.entries()) {
      const bottom = lid - 0.11 + toeRise(x);
      const top = lid + 0.185 + (race ? 0.025 : 0) + toeRise(x);
      const low = layer === 'mesh' ? top - 0.094 : layer === 'foam' ? bottom + 0.04 : bottom;
      const high = layer === 'mesh' ? h + toeRise(x) : layer === 'foam' ? top : bottom + 0.079;
      const power = layer === 'mesh' ? 0.72 : 0.45;
      for (let j = 0; j <= sides; j++) {
        const a = (2 * pi * j) / sides,
          y = Math.sin(a),
          z = Math.cos(a);
        const curve = Math.sign(y) * Math.pow(Math.abs(y), power);
        const breadth = w * Math.sign(z) * Math.abs(z) ** power;
        const taper = layer === 'mesh' ? 0.96 - 0.26 * Math.max(0, y) ** 2 : layer === 'foam' ? 1.065 : 1.013;
        const crease =
          layer === 'mesh'
            ? 0.011 * Math.sin(47 * x + 3 * z) * Math.exp(-(((x - 0.49) / 0.243) ** 2)) * Math.max(0, y)
            : 0;
        points.push(x, low + ((high - low) * (1 + curve)) / 2 + crease, breadth * taper);
        uv.push(i / (sections.length - 1), j / sides);
        // The counter, lace saddle and midsole catch different amounts of
        // light. They follow the shoe's own axes even in a toe-first view.
        const counter = T.MathUtils.smoothstep(-x + 0.19 * curve, 0.48, 0.85);
        const saddle = Math.exp(-(((x - 0.025 + 0.4 * curve) / 0.37) ** 2));
        const bottomShade = T.MathUtils.smoothstep(-curve, 0.2, 0.93);
        const value = layer === 'mesh'
          ? 1 - 0.32 * counter - 0.18 * saddle - 0.31 * bottomShade
          : 1 - 0.34 * bottomShade - 0.14 * Math.max(0, curve);
        tones.push(value, value, value);
        if (i && j < sides) {
          const k = (i - 1) * row + j;
          index.push(k, k + row, k + 1, k + 1, k + row, k + 1 + row);
        }
      }
    }
    for (const k of [0, (sections.length - 1) * row])
      for (let a = 1; a < sides - 1; a++) index.push(k, k + a, k + a + 1);
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(points, 3));
    g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
    g.setAttribute('color', new T.Float32BufferAttribute(tones, 3));
    g.setIndex(index);
    g.computeVertexNormals();
    const finish = material(color, layer === 'rubber' ? 0.91 : layer === 'mesh' ? 0.79 : 0.623);
    finish.vertexColors = true;
    if (layer === 'mesh') Object.assign(finish, weave('knit', 0.68));
    add(g, finish);
  }
  panel('rubber', '#1b283a');
  panel('foam', soleColor);
  panel('mesh', shell);
  const cord = (path: Vec[], radius: number, color: T.ColorRepresentation) => {
    const curve = new T.CatmullRomCurve3(path.map((p) => new T.Vector3(...p)));
    add(
      new T.TubeGeometry(curve, small ? 9 : Math.max(20, path.length * 4), radius, small ? 5 : 9, false),
      material(color)
    );
  };
  // Lined collar and heel pull.
  const collar = add(new T.TorusGeometry(0.268, 0.066, 9, 35), material(seam));
  collar.position.set(-0.865, 0.984, 0);
  collar.rotation.order = 'YXZ';
  collar.rotation.x = Math.PI * 0.5;
  collar.scale.x = 1.28;
  const opening = add(new T.SphereGeometry(1, 24, 10), material('#142033'));
  opening.position.set(-0.865, 0.986, 0);
  opening.scale.set(0.306, 0.052, 0.24);
  cord(
    [
      [-1.29, 0.734, 0],
      [-1.365, 1.049, 0],
      [-1.276, 1.139, 0],
      [-1.179, 0.958, 0],
    ],
    0.036,
    ink
  );
  for (const sign of [-1, 1]) {
    const path: Vec[] = [];
    for (const [x, w, y] of sections.slice(1, -1)) path.push([x, y + 0.06 + toeRise(x), w * sign * 1.056]);
    cord(path, 0.013, seam);
    cord(
      [
        [-1.16, 0.628, 0.398 * sign],
        [-0.958, 0.473, 0.428 * sign],
        [-0.714, 0.347, 0.395 * sign],
        [-0.513, 0.599, 0.34 * sign],
        [-0.378, 0.734, 0.279 * sign],
      ],
      0.027,
      ink
    );
    cord(
      [
        [-0.5, 0.297, 0.342 * sign],
        [-0.288, 0.448, 0.36 * sign],
        [0.034, 0.45, 0.38 * sign],
        [0.285, 0.306, 0.418 * sign],
        [0.53, 0.219, 0.451 * sign],
      ],
      0.02,
      seam
    );
    if (!small) {
      for (let n = 0; n < 9; n++) {
        const [x, w, y] = sections[n + 3];
        cord(
          [
            [x, y + 0.05, w * sign * 1.057],
            [x + 0.055, y + 0.118, w * sign * 1.047],
          ],
          0.011,
          '#bbc5c9'
        );
      }
    }
  }
  for (let i = 0; i < 5; i++) {
    const x = -0.36 + 0.163 * i;
    const y = 1.016 - 0.084 * i;
    cord(
      [
        [x - 0.05, y - 0.089, -0.193],
        [x, y + 0.012, 0],
        [x + 0.055, y - 0.105, 0.193],
      ],
      0.034,
      ink
    );
    if (!small)
      for (const side of [-1, 1]) {
        const eye = add(new T.TorusGeometry(0.043, 0.011, 6, 14), material(seam, 0.32));
        eye.position.set(x + 0.055 * side, y - 0.103, 0.192 * side);
        eye.rotation.x = side * -0.69;
      }
    if (!small)
      cord(
        [
          [x + 0.044, y - 0.145, -0.208],
          [x + 0.07, y - 0.035, 0],
          [x - 0.023, y - 0.032, 0.174],
        ],
        0.02,
        ink
      );
  }
  // Rubber tread follows the changing width and toe rocker.
  if (!small) {
    for (let i = 2; i <= 13; i++) {
      const [x, w, y] = sections[i];
      const tread = add(new T.BoxGeometry(0.099, 0.037, w * 1.31), material('#101f32'));
      tread.position.set(x, y - 0.118 + toeRise(x), 0);
      tread.rotation.y = i % 2 === 0 ? 0.065 : -0.065;
    }
  }
  return group;
}

export default function Runner({ product, size, english }: { english?: boolean; product: InventoryItem; size: string }) {
  const build = useMemo<Build>(
    () => (group) => {
      const shoe = runner(product);
      shoe.scale.setScalar(variantScale(product, size)?.length ?? sizeScale(size));
      group.add(shoe);
      return {
        eye: [3.7, 3, 8.3],
        target: [0, 0.42, 0],
        width: 3.82,
        height: 2.23,
        background: '#edf1f7',
        minPolar: 0.14,
        maxPolar: 2.87,
      };
    },
    [product, size]
  );
  return (
    <div className="space-y-2">
      <Stage
        english={english}
        build={build}
        label={english ? '3D shoe preview' : '跑鞋立体预览'}
        height="h-[262px]"
        fallback={<p className="p-3 text-xs">{english ? 'No 3D on this device. You can still choose a model and size.' : '本机暂不支持三维显示。仍可选择款式和尺码。'}</p>}
      >
        <span className="pointer-events-none absolute left-3 top-3 text-xs text-slate-600">
          {english ? product.category + ' · EU ' + size : (product.category === 'Racing' ? '竞速型' : '日常型') + ' · ' + size + ' 码'}
        </span>
      </Stage>
      <p className="text-xs text-slate-600">{english ? 'Drag or use the arrow keys to rotate.' : '拖动看鞋底与侧面，也可以按左右方向键旋转。'}</p>
    </div>
  );
}

type Pose = { middle: T.Vector3; direction: T.Vector3; up: T.Vector3; length: number; support: number; moving: number;
  center: T.Vector3; ankle: T.Vector3; travel: T.Vector2; following: number };
function feet(pose: NormalizedLandmark[], w: number, h: number, last?: Pose[]) {
  const point = (i: number) => {
    const p = pose[i];
    if (
      !p ||
      p.visibility < 0.56 ||
      !Number.isFinite(p.x + p.y + p.z + p.visibility) ||
      p.x < 0.01 ||
      p.x > 0.99 ||
      p.y < 0.01 ||
      p.y > 0.99
    )
      return;
    return new T.Vector3((1 - p.x) * w, (1 - p.y) * h, -p.z * w * 0.44);
  };
  const result: Pose[] = [];
  for (const i of [0, 1]) {
    const ankle = point(27 + i),
      heel = point(29 + i),
      toe = point(31 + i),
      knee = point(25 + i);
    if (!ankle || !heel || !toe || !knee) return;
    const delta = toe.clone().sub(heel);
    const leg = knee.distanceTo(ankle);
    if (leg < 0.055 * h || leg > 0.58 * h) return;
    delta.z = T.MathUtils.clamp(delta.z, -leg * 0.68, leg * 0.68);
    const distance = delta.length();
    if (distance < leg * 0.13 || distance > leg * 1.2 || distance < w * 0.016) return;
    // Heel and forefoot points stop short of the sole edges. Bound the
    // inferred length against the lower leg, even on a nearly frontal foot.
    const length = T.MathUtils.clamp(distance, leg * 0.449, leg * 0.67);
    const middle = heel.clone().lerp(toe, 0.5);
    const support = 1 - T.MathUtils.smoothstep(Math.abs(delta.y) / leg, 0.09, 0.32);
    delta.y *= 1 - support * 0.91;
    const direction = delta.normalize();
    // On a planted foot the shoe stays upright as the shin leans sideways.
    const up = ankle.clone().lerp(knee, 0.27).sub(heel).normalize();
    up.lerp(new T.Vector3(0, 1, 0), 0.87 * support);
    up.addScaledVector(direction, -up.dot(direction));
    if (up.length() < 0.18) return;
    up.normalize();
    const old = last?.[i];
    const center = middle.clone(), travel = new T.Vector2();
    let hold = 0, moving = 0, following = 0;
    if (old && middle.distanceTo(old.middle) < length * 0.88 && direction.dot(old.direction) > 0.6) {
      const drift = middle.distanceTo(old.middle) / length;
      // Knee bend can change the estimated depth considerably while both
      // heel and forefoot stay on the floor. Dampen those small screen
      // displacements, releasing on a pivot, lift, step or camera change.
      const plane = Math.hypot(middle.x - old.middle.x, middle.y - old.middle.y) / length;
      // Slow travel can look like estimator noise. Only follow a sustained
      // direction when both the ankle and the sole moved together. Decay
      // over the next few frames so a stop does not leave the shoe behind.
      travel.set(center.x - old.center.x, center.y - old.center.y);
      const arch = new T.Vector2(ankle.x - old.ankle.x, ankle.y - old.ankle.y);
      const agreed = Math.min(travel.dot(old.travel), travel.dot(arch));
      const steady = T.MathUtils.smoothstep(agreed / (length * length), 0.00017, 0.0011);
      following = Math.max(steady, old.following * 0.78);
      moving = Math.max(0.71 * following, T.MathUtils.smoothstep(plane, 0.032, 0.093),
        1 - T.MathUtils.smoothstep(direction.dot(old.direction), 0.87, 0.965), old.moving * 0.59);
      hold = Math.min(support, old.support) * (1 - moving)
        * T.MathUtils.smoothstep(direction.dot(old.direction), 0.9, 0.985)
        * (1 - T.MathUtils.smoothstep(drift, 0.22, 0.55));
      const response = 0.59 - 0.54 * T.MathUtils.smoothstep(drift, 0.018, 0.19);
      middle.lerp(old.middle, T.MathUtils.lerp(response, 0.84, hold) * (1 - 0.8 * moving));
      direction.lerp(old.direction, 0.34 * (1 - 0.59 * moving) + 0.4 * hold).normalize();
      up.lerp(old.up, 0.3 + 0.31 * hold);
      up.addScaledVector(direction, -up.dot(direction)).normalize();
    }
    result.push({
      middle, center, ankle, travel, following,
      support,
      moving,
      direction,
      up,
      length:
        old && Math.abs(length - old.length) < length * 0.4
          ? T.MathUtils.lerp(length, old.length, 0.42 + 0.36 * hold) : length,
    });
  }
  return result;
}

// Camera pixels never enter WebGL. Render only the shoes on a transparent
// surface, then composite locally onto the matching, mirrored camera frame.
export function footLayer() {
  const surface = overlaySurface(),
    { scene } = surface;
  let last: Pose[] | undefined;
  let current = '',
    models: T.Group[] = [];
  function reset() {
    last = undefined;
  }
  function clear() {
    for (const shoe of models) {
      scene.remove(shoe);
      disposeScene(shoe);
    }
    models = [];
  }
  return {
    reset,
    draw(
      ctx: CanvasRenderingContext2D,
      pose: NormalizedLandmark[],
      product: InventoryItem,
      size: string,
      _number?: string,
      appearance?: Appearance
    ) {
      const { width: w, height: h } = ctx.canvas;
      last = feet(pose, w, h, last);
      if (!last) return false;
      if (current !== product.sku) {
        clear();
        current = product.sku;
        models = [runner(product, true), runner(product, true)];
        scene.add(...models);
      }
      for (const [i, foot] of last.entries()) {
        const { middle, direction, up, length, support } = foot;
        const shoe = models[i];
        const normal = new T.Vector3().crossVectors(direction, up).normalize();
        shoe.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(direction, up, normal));
        // Face-on toe landmarks sit back from the front of the toe box.
        // Keep the sole below that point on a planted foot. As it lifts,
        // return to the foot's own plane, without drawing a floating shadow.
        const facing = support * T.MathUtils.smoothstep(Math.abs(direction.z), 0.39, 0.958);
        const scale = (length / 2.33) * (variantScale(product, size)?.length ?? sizeScale(size));
        shoe.position
          .copy(middle)
          .addScaledVector(direction, 0.038 * length * facing)
          .addScaledVector(up, -length * (0.053 + 0.092 * facing));
        shoe.scale.set(scale, scale, scale * (1 + 0.094 * facing));
        if (support > 0.66 && Math.abs(direction.y) < 0.17) {
          const center = shoe.position.clone().addScaledVector(up, -0.085 * scale);
          ctx.save();
          ctx.translate(center.x, h - center.y);
          ctx.rotate(-Math.atan2(direction.y, direction.x));
          ctx.scale(scale * (0.616 + 0.942 * Math.abs(direction.x)), scale * (0.17 + 0.072 * facing));
          const contact = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
          contact.addColorStop(0, 'rgba(16,19,28,' + 0.39 * support + ')');
          contact.addColorStop(0.54, 'rgba(15,22,28,' + 0.225 * support + ')');
          contact.addColorStop(1, 'rgba(16,19,28,0)');
          ctx.fillStyle = contact;
          ctx.fillRect(-1, -1, 2, 2);
          ctx.restore();
        }
      }
      surface.composite(ctx, appearance?.light);
      return true;
    },
    close() {
      clear();
      surface.close();
      reset();
    },
  };
}
