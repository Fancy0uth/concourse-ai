import type { GarmentJoints } from './tailoring';
import type { GarmentScale } from '../../lib/variantScale';
import * as T from 'three';
import { collarDeltas, placeTorso } from './tailoring';
import { shadePanel, weave } from './fabric';
import type { Cut } from '../../lib/outerwear';

const { sin, cos, PI, max, min, abs, sign } = Math;
const tau = PI * 2;
const V = T.Vector3;
const mix = T.MathUtils.lerp;
const smooth = T.MathUtils.smoothstep;
const shape = (v: number, n: number) => sign(v) * abs(v) ** n;
const metal = () => new T.MeshStandardMaterial({ color: '#bcc7d1', metalness: 0.48, roughness: 0.3 });
function fabric(tint: string, cut: Cut, amount = 1, textured = false) {
  const color = new T.Color(tint).multiplyScalar(amount);
  return new T.MeshStandardMaterial({
    color,
    side: T.DoubleSide,
    ...(textured ? weave(cut === 'RIDER' ? 'leather' : cut === 'FIELD' ? 'twill' : 'shell') : {}),
    roughness: cut === 'RIDER' ? 0.37 : cut === 'PUFFER' ? 0.54 : 0.8,
  });
}
// Use the same winding for the front, back and garment details.
function grid(x: number, y: number, at: (u: number, v: number) => T.Vector3) {
  const g = new T.BufferGeometry();
  const vertices = [],
    uv = [],
    index = [];
  for (let j = 0; j <= y; j++)
    for (let i = 0; i <= x; i++) {
      const p = at(i / x, j / y);
      vertices.push(p.x, p.y, p.z);
      uv.push(i / x, j / y);
      if (i < x && j < y) {
        const k = j * (x + 1) + i,
          t = k + x + 1;
        index.push(k, k + 1, t, t, k + 1, t + 1);
      }
    }
  g.setAttribute('position', new T.Float32BufferAttribute(vertices, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}
function mesh(group: T.Group, geometry: T.BufferGeometry, material: T.Material) {
  const m = new T.Mesh(geometry, material);
  m.castShadow = m.receiveShadow = true;
  group.add(m);
  return m;
}
function upperBody(cut: Cut, tint: string, preview: boolean) {
  const body = new T.Group();
  const puffer = cut === 'PUFFER',
    flight = cut === 'BOMBER',
    field = cut === 'FIELD',
    rider = cut === 'RIDER';
  const bottom = field ? -1.35 : flight ? -0.93 : rider ? -1 : -1.14;
  const height = 1.06 - bottom;
  const base = fabric(tint, cut, 1, true);
  const facing = fabric(tint, cut, flight ? 0.37 : 0.67);
  const trim = fabric(tint, cut, 0.23);
  const highlight = fabric(tint, cut, 1.28);
  const steel = metal();
  const seam = (points: T.Vector3[], mat: T.Material, radius = 0.012) =>
    mesh(
      body,
      new T.TubeGeometry(
        new T.CatmullRomCurve3(points),
        max(points.length, 10),
        radius,
        preview ? 7 : 4,
        false
      ),
      mat
    );
  function surface(u: number, v: number, offset = 0) {
    const angle = (u - 0.5) * tau,
      x = sin(angle),
      z = cos(angle);
    const high = smooth(v, preview ? 0.858 : 0.895, 1);
    const atWaist = sin((v * PI) / 0.88);
    const taper = smooth(v, 0, 0.125);
    // The stitched lines turn slightly upward at the side panels and
    // compress against the placket. Let padding taper at the armhole.
    const inflate = abs(sin(7 * PI * v)) ** 0.59;
    const join = puffer ? 0.045 * inflate * (0.69 + 0.31 * min(1, abs(x) * 6)) * (1 - 0.45 * high) : 0;
    const flap = (!puffer ? 0.014 : 0.007) * sin(19 * angle + v * 6) * (0.8 - 0.65 * v);
    const w =
      (preview ? 0.808 : 0.803) -
      0.043 * atWaist -
      0.53 * high +
      (flight ? 0.078 : 0) * atWaist -
      (flight ? 0.142 : 0.033) * (1 - taper);
    const d = 0.37 + 0.032 * atWaist - 0.14 * high - (flight ? 0.072 : 0) * (1 - taper);
    const rib = v < 0.068 && flight ? 0.003 * sin(84 * angle) : 0;
    const overHip = Math.exp(-(((v - 0.278) / 0.205) ** 2)) * abs(x);
    const pull = Math.exp(-(((v - 0.718) / 0.185) ** 2)) * (1 - abs(z) ** 3);
    const folds =
      0.016 * sin(v * 27 + 6 * abs(x) + 0.41 * angle) * overHip +
      0.019 * sin(v * 35 - 6 * abs(x) + 0.5 * sin(4 * angle)) * pull +
      0.011 * sin(9 * angle - 0.6 * v) * atWaist;
    const pad = join + offset + flap + rib + folds * (puffer ? 0.82 : 1);
    const lift = puffer
      ? 0.038 * x * x * sin(PI * v) + 0.009 * sin(4 * angle + v * 5.3) * inflate * atWaist
      : 0;
    return new V(
      (w + pad) * shape(x, 0.86),
      bottom +
        v * height +
        lift -
        0.038 * max(0, z) * high +
        0.009 * sin(angle * 4) * (1 - v) +
        (preview
          ? 0
          : 0.099 * x * x * Math.exp(-(((v - 0.904) / 0.081) ** 2)) -
            high * (0.014 + 0.064 * max(0, -z))),
      (d + pad) * shape(z, 0.82)
    );
  }
  const ring = (v: number, d: number) =>
    Array.from({ length: preview ? 113 : 51 }, (_, i) => surface(i / (preview ? 112 : 50), v, d));
  const strip = (points: number, fn: (t: number) => T.Vector3) =>
    Array.from({ length: points + 1 }, (_, i) => fn(i / points));
  const ys = puffer ? (preview ? 147 : 70) : preview ? 56 : 30;
  const xs = preview ? 100 : 52;
  const panelGeometry = grid(xs, ys, surface);
  shadePanel(panelGeometry, xs, ys);
  const shell = flight ? base : base.clone();
  shell.vertexColors = true;
  mesh(body, panelGeometry, shell);
  // Raised ribbing, quilt stitching, the neck facing and a recessed lining.
  mesh(
    body,
    grid(68, 6, (u, v) => surface(u, v * (flight ? 0.082 : 0.025), 0.009)),
    facing
  );
  if (flight) seam(ring(0.037, 0.012), highlight, 0.008);
  if (puffer) for (let row = 1; row < 7; row++) seam(ring(row / 7, 0.006), facing, preview ? 0.006 : 0.009);
  if (cut === 'JACKET') {
    mesh(
      body,
      grid(64, 8, (u, v) => surface(u, 0.69 + 0.31 * v, 0.007)),
      facing
    );
    seam(ring(0.69, 0.012), highlight, 0.012);
  }
  const rise = puffer ? (preview ? 0.208 : 0.138) : field ? 0.142 : flight ? 0.069 : 0.128;
  const neck = (u: number, v: number, d = 0) => {
    if (!preview) {
      // Fit just the front facing to the yoke. Drawing the back rim and
      // the dark lining across the wearer's neck makes a hollow cylinder,
      // especially when the camera looks down during a forward lean.
      // Let the facing follow the shoulders a little past the side seams.
      // Its rear opening must remain clear even in a steep forward lean.
      const theta = (u - 0.5) * PI * 1.16;
      const front = max(0, cos(theta));
      const yoke = surface(0.5 + theta / tau, 0.964);
      const notch = (flight ? 0.031 : 0.017) * front ** 5;
      // The open collar rises towards the sides of the neck and falls
      // back to the upper seam. Avoid a vertical edge at the shoulder.
      const wing = (flight ? 0.027 : 0.062) * (1 - front ** 2) * (0.65 + 0.35 * front);
      const roll = (puffer ? 0.03 : 0.017) * sin(PI * v);
      const depth = 0.012 + d + roll + 0.013 * v;
      return new V(
        yoke.x * (1 - 0.215 * v) + depth * sin(theta),
        yoke.y + (rise + wing - notch) * v + 0.009 * sin(2 * theta) * v - (0.051 * (1 - front) ** 2 + 0.053 * max(0, -cos(theta))) * v,
        yoke.z + depth * cos(theta)
      );
    }
    const a = (u - 0.5) * tau;
    const notch = max(0, cos(a)) ** 6;
    const r = (puffer ? 0.35 : 0.3) + 0.025 * v + d;
    return new V(r * sin(a), 1.008 + v * rise - notch * v * (field ? 0.08 : 0.042), r * 0.84 * cos(a));
  };
  mesh(body, grid(72, 12, neck), flight ? facing : base);
  if (preview) {
    mesh(body, grid(72, 6, (u, v) => neck(u, v, -0.015)), trim);
    mesh(
      body,
      grid(64, 4, (u, v) => {
        const p = neck(u, 0);
        p.x *= v;
        p.z *= v;
        p.y -= 0.24 * (1 - v);
        return p;
      }),
      trim
    );
  } else {
    seam(strip(48, (t) => neck(t, 0, 0.004)), facing, 0.01);
  }
  seam(
    strip(80, (t) => neck(t, 1)),
    flight ? highlight : facing,
    puffer && preview ? 0.025 : 0.014
  );
  // Carry the diagonal zip up the narrowing shoulder to the collar.
  const zip = (v: number) => 0.5 + (rider ? (0.065 * v - 0.021) / (1 - 0.62 * smooth(v, 0.858, 1)) : 0);
  const off = (v: number) => 0.018 + (puffer ? 0.029 * (1 - abs(sin(7 * PI * v))) : 0);
  function line(u1: number, v1: number, u2: number, v2: number, lift = 0.025) {
    return strip(preview ? 36 : 15, (t) => surface(mix(u1, u2, t), mix(v1, v2, t), lift));
  }
  function button(at: T.Vector3, scale = 0.02) {
    const stud = mesh(body, new T.SphereGeometry(scale, 10, 7), steel);
    stud.position.copy(at);
    stud.scale.z = 0.52;
  }
  // Panels conform to the body instead of floating off at the waist.
  function panel(u1: number, v1: number, u2: number, v2: number, d: number, mat: T.Material) {
    mesh(
      body,
      grid(preview ? 14 : 6, 10, (u, v) => surface(mix(u1, u2, u), mix(v1, v2, v), d)),
      mat
    );
  }
  for (const side of [-1, 1]) {
    if (field) {
      for (const top of [0.4, 0.75]) {
        const a = 0.5 + side * 0.031,
          b = 0.5 + side * 0.124;
        panel(a, top - 0.221, b, top, 0.016, base);
        panel(a, top - 0.06, b, top, 0.033, facing);
        button(surface((a + b) * 0.5, top - 0.032, 0.044));
        if (preview) seam(line(a, top - 0.218, b, top - 0.218, 0.022), facing, 0.006);
      }
      // Folded collar leaves.
      mesh(
        body,
        grid(12, 8, (u, v) =>
          surface(
            0.5 + side * mix(0.004 + 0.058 * u, 0.052 + 0.065 * u, v),
            mix(0.95 + 0.031 * u, 0.84 + 0.089 * u, v),
            0.039
          )
        ),
        facing
      );
    } else {
      const a = 0.5 + side * 0.061,
        b = 0.5 + side * 0.112;
      seam(line(a, 0.19, b, 0.39, 0.014), trim, 0.022);
      seam(line(a, 0.203, b, 0.404, 0.026), facing, 0.014);
      if (preview) button(surface(b, 0.39, 0.043), 0.015);
    }
    if (rider || flight) seam(line(0.5 + side * 0.06, 0.85, 0.5 + side * 0.192, 0.826, 0.022), facing, 0.016);
  }
  if (flight || rider) {
    panel(0.385, 0.66, 0.433, 0.705, 0.02, trim);
    panel(0.393, 0.673, 0.416, 0.694, 0.026, highlight);
    panel(0.419, 0.673, 0.426, 0.694, 0.026, steel);
  }
  const zipLine = strip(ys, (t) => {
    const v = t * (preview || rider ? 0.982 : 0.964);
    return surface(zip(v), v, off(v));
  });
  const last = zipLine[zipLine.length - 1];
  if (!rider) {
    if (preview) zipLine.push(new V(last.x, 1.025, 0.285), new V(last.x, 1.008 + rise - 0.045, 0.305));
    else zipLine.push(neck(0.5, 0.5, 0.019), neck(0.5, 1, 0.022));
  }
  seam(zipLine, trim, field ? 0.032 : 0.026);
  seam(
    zipLine.map((p) => p.clone().add(new V(0, 0, 0.021))),
    field ? facing : steel,
    0.01
  );
  if (preview && !field)
    for (let i = 1; i < 55; i++) {
      const v = i / 58;
      button(surface(zip(v), v, off(v) + 0.025), 0.011);
    }
  if (field) for (let i = 1; i <= 5; i++) button(surface(0.5, i / 6, 0.055));
  const pull = mesh(body, new T.BoxGeometry(0.039, 0.09, 0.018), steel);
  pull.position.copy(surface(zip(0.88), 0.88, 0.058));
  pull.rotation.z = rider ? -0.34 : 0.19;
  return body;
}

// A sleeve is a continuous tube swept along shoulder, elbow and wrist.
// Keep one indexed buffer and update it in place as joints move.
function sleeve(root: T.Group, cut: Cut, tint: string, preview: boolean) {
  const around = preview ? 36 : 18,
    height = preview ? 68 : 36;
  const cloth = fabric(tint, cut, 1, true);
  const cuff = fabric(tint, cut, cut === 'BOMBER' ? 0.37 : 0.6);
  const piping = fabric(tint, cut, 0.48);
  const g = grid(around, height, () => new V());
  const pos = g.getAttribute('position');
  if (pos instanceof T.BufferAttribute) pos.setUsage(T.DynamicDrawUsage);
  const shade = new T.BufferAttribute(new Float32Array(pos.count * 3), 3).setUsage(T.DynamicDrawUsage);
  g.setAttribute('color', shade);
  cloth.vertexColors = true;
  const groupSize = around * 6;
  for (let i = 0; i < height; i++) {
    const t = (i + 0.5) / height;
    const stripe = cut === 'BOMBER' && t > 0.23 && t < 0.254;
    const index = t > 0.928 ? 1 : stripe ? 2 : 0;
    const prev = g.groups.at(-1);
    if (prev?.materialIndex === index) prev.count += groupSize;
    else g.addGroup(i * groupSize, groupSize, index);
  }
  const m = new T.Mesh(g, [cloth, cuff, piping]);
  root.add(m);
  m.castShadow = m.receiveShadow = true;
  m.frustumCulled = false;
  return (shoulder: T.Vector3, elbow: T.Vector3, wrist: T.Vector3, unit: number, hidden = false) => {
    m.visible = !hidden;
    if (hidden) return;
    const axis = elbow.clone().sub(shoulder).normalize();
    const start = shoulder.clone().addScaledVector(axis, -0.235 * unit);
    const middle = elbow.clone().lerp(shoulder.clone().lerp(wrist, 0.5), 0.07);
    const path = new T.CatmullRomCurve3([start, middle, wrist], false, 'centripetal');
    const forearm = wrist.clone().sub(elbow).normalize();
    const compression = 0.5 * (1 - axis.dot(forearm));
    const bend = forearm.clone().sub(axis).normalize();
    let a = new V();
    const b = new V(),
      z = new V(0, 0, 1);
    for (let j = 0; j <= height; j++) {
      const t = j / height,
        point = path.getPoint(t),
        direction = path.getTangent(t);
      // Parallel transport prevents flips when the elbow points towards the lens.
      if (!j) a.crossVectors(abs(direction.z) < 0.9 ? z : new V(0, 1, 0), direction).normalize();
      else a.addScaledVector(direction, -a.dot(direction)).normalize();
      b.crossVectors(direction, a).normalize();
      const band = cut === 'PUFFER' ? 0.029 * abs(sin(5.5 * PI * t)) ** 0.62 : 0;
      const radius =
        (0.248 - 0.105 * t + 0.017 * sin(PI * t) + band) *
        Math.sqrt(max(0.0008, 1 - (1 - min(1, t / 0.123)) ** 2));
      const base = unit * (t > 0.925 ? 0.136 : radius);
      const crease = Math.exp(-(((t - 0.535) / 0.159) ** 2));
      const seam = cut === 'PUFFER' ? 0.28 * (1 - band / 0.029) ** 2 : 0;
      const innerA = a.dot(bend), innerB = b.dot(bend);
      for (let i = 0; i <= around; i++) {
        const angle = (tau * i) / around;
        const inside = max(0, cos(angle) * innerA + sin(angle) * innerB);
        const bunch = (0.012 + 0.047 * inside * compression) * crease * sin(69 * t + sin(3 * angle));
        const cuffFold = 0.008 * sin(86 * t + 1.7 * cos(angle)) * Math.exp(-(((t - 0.861) / 0.071) ** 2));
        const fold = unit * (0.006 * sin(7 * angle + 1.6 * t) * sin(t * PI) + bunch + cuffFold);
        // Only the inner elbow bunches up. Recompute from this bend,
        // without inheriting a previous visitor's pose or sleeve length.
        const value = max(0.52, 1 - seam - 0.33 * inside * compression * crease -
          min(0.2, 7 * max(0, -bunch - cuffFold)));
        shade.setXYZ(j * (around + 1) + i, value, value, value);

        const aa = cos(angle) * (base + fold),
          bb = sin(angle) * (base + fold);
        pos.setXYZ(
          j * (around + 1) + i,
          point.x + a.x * aa + b.x * bb,
          point.y + a.y * aa + b.y * bb,
          point.z + a.z * aa + b.z * bb
        );
      }
    }
    pos.needsUpdate = true;
    shade.needsUpdate = true;
    g.computeVertexNormals();
    g.computeBoundingSphere();
  };
}

export function jacket(cut: Cut, tint: string, preview: boolean, previewChart?: GarmentScale) {
  const root = new T.Group();
  const body = upperBody(cut, tint, preview);
  root.add(body);
  const collar: number[][] = [];
  if (!preview) {
    for (const mesh of body.children) {
      if (!(mesh instanceof T.Mesh)) continue;
      const geometry = mesh.geometry;
      const morphs = collarDeltas(geometry);
      if (!morphs.length) continue;
      geometry.morphTargetsRelative = true;
      geometry.morphAttributes.position = morphs.map(delta => new T.BufferAttribute(delta, 3));
      mesh.updateMorphTargets();
      if (mesh.morphTargetInfluences) collar.push(mesh.morphTargetInfluences);
    }
  }
  const sleeves = [sleeve(root, cut, tint, preview), sleeve(root, cut, tint, preview)];
  if (preview) {
    for (const [i, side] of [-1, 1].entries()) {
      const shoulder = new V(side * 0.762, 0.704, 0);
      const elbow = new V(side * 1.078, -0.161, 0.014);
      const cuff = new V(side * 1.188, -1.077, 0.098);
      if (previewChart?.centerBackSleeve) {
        // The turntable parent will scale the torso. Subtract the scaled
        // neck-to-shoulder distance before allocating the remaining sleeve.
        const { width, length, centerBackSleeve } = previewChart;
        const scale = new V(width, length, width);
        const half = Math.abs(shoulder.x);
        const rest = shoulder.distanceTo(elbow) + elbow.distanceTo(cuff);
        const available = centerBackSleeve * (half + rest) - half * width;
        const stretch = T.MathUtils.clamp(available / rest, 0.72, 1.28);
        for (const point of [elbow, cuff]) {
          point.sub(shoulder).multiplyScalar(stretch).divide(scale).add(shoulder);
        }
      }
      sleeves[i](shoulder, elbow, cuff, 1);
    }
  }
  function dress(joints: GarmentJoints, size: string, ratio?: number, chart?: GarmentScale) {
    const [left, right, elbow1, elbow2, , , wrist1, wrist2] = joints;
    const fit = placeTorso(body, joints, size, 0.838, ratio, chart);
    if (!fit) return false;
    for (const weights of collar) {
      weights[0] = fit.neckX;
      weights[1] = fit.neckY;
    }
    const wrist = (shoulder: T.Vector3, elbow: T.Vector3, end: T.Vector3) => {
      const forearm = elbow.distanceTo(end);
      if (!chart?.centerBackSleeve || forearm < 1e-4) {
        return elbow.clone().lerp(end, 0.93 + 0.32 * (fit.scale - 1));
      }
      // Use the relative change in the entire measured path, preserving
      // shoulder and elbow tracking. Never project the cuff past the hand.
      const reference = fit.width / 2 + shoulder.distanceTo(elbow) + 0.93 * forearm;
      const extent = 0.93 + (reference * (chart.centerBackSleeve - 1)) / forearm;
      return elbow.clone().lerp(end, T.MathUtils.clamp(extent, 0.7, 1));
    };
    sleeves[0](left, elbow1, wrist(left, elbow1, wrist1), fit.unit * 0.9, joints.concealed?.[0]);
    sleeves[1](right, elbow2, wrist(right, elbow2, wrist2), fit.unit * 0.9, joints.concealed?.[1]);
    return true;
  }
  return { root, dress };
}
