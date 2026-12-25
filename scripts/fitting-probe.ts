export { motion, maskPair } from './motion-fit';
import { garmentLining } from '../src/lib/garmentLining';
import { variantScale, sizeDescription } from '../src/lib/variantScale';
import { observation, observe, usable } from '../src/lib/maskTiming';
// Browser probe compiled only by check-fitting.mjs. No camera or real account.
import { ambientMeter, clothingWidth, silhouetteScale } from '../src/lib/sceneFit';
import * as T from 'three';
import { garmentJoints, placeTorso } from '../src/components/three/tailoring';
import { jacket } from '../src/components/three/coat';
import { disposeScene } from '../src/components/three/Stage';
import { jerseyLayer } from '../src/components/three/Jersey';
import { coatLayer } from '../src/components/three/Outerwear';
import { eyewearLayer } from '../src/components/three/Eyewear';
import { footLayer } from '../src/components/three/Runner';
import { createOcclusion, foregroundArms, visiblePart } from '../src/lib/occlusion';
import { estimate, drawFit } from '../src/lib/fit';
import { drawUniform, uniformPlacement } from '../src/lib/uniform';

const require = (v: unknown, name: string) => {
  if (!v) throw Error(name);
};
const point = (x: number, y: number, z = 0) => ({ x, y, z, visibility: 1 });
function neutral() {
  const pose = Array.from({ length: 33 }, () => point(0.5, 0.45));
  for (const [id, x, y, z] of [
    [11, 0.67, 0.28, 0],
    [12, 0.33, 0.3, 0],
    [13, 0.739, 0.5, -0.01],
    [14, 0.268, 0.51, -0.015],
    [15, 0.737, 0.71, -0.026],
    [16, 0.273, 0.712, -0.023],
    [23, 0.662, 0.705, 0.029],
    [24, 0.391, 0.711, 0.037],
    [17, 0.749, 0.793, -0.071],
    [19, 0.731, 0.79, -0.069],
    [21, 0.716, 0.78, -0.068],
  ])
    pose[id] = point(x, y, z);
  return pose;
}
function canvas(w = 864, h = 648) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}
function pixels(c: HTMLCanvasElement) {
  return c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
}
function count(c: HTMLCanvasElement) {
  return pixels(c).reduce((s, k, i) => s + Number(i % 4 === 3 && k > 127), 0);
}
function compare(x: Uint8ClampedArray, y: Uint8ClampedArray) {
  let delta = 0;
  for (let i = 0; i < x.length; i += 4)
    if (
      Math.abs(x[i] - y[i]) +
        Math.abs(x[i + 1] - y[i + 1]) +
        Math.abs(x[i + 2] - y[i + 2]) +
        Math.abs(x[i + 3] - y[i + 3]) >
      20
    )
      delta++;
  return delta;
}
function grid(id: string, frames: HTMLCanvasElement[], labels: string[], width: number, height: number) {
  const sheet = canvas(width * frames.length, height + 42),
    c = sheet.getContext('2d')!;
  sheet.id = id;
  c.fillStyle = '#152539';
  c.fillRect(0, 0, sheet.width, sheet.height);
  c.font = '500 16px system-ui, sans-serif';
  c.fillStyle = '#fff';
  frames.forEach((frame, i) => {
    c.drawImage(frame, i * width, 0, width, height);
    c.fillText(labels[i], i * width + 14, height + 27);
  });
  document.body.appendChild(sheet);
}
// A deliberately asymmetric camera swatch and a projected garment.
// Probe the transparent lining alone, in display (mirrored) coordinates.
export function checkLining() {
  const width = clothingWidth();
  const root = neutral();
  const wide = new Uint8Array(128 * 128);
  for (let y = 0; y < 128; y++) wide.fill(4, 128 * y + 38, 128 * y + 90);
  const measured = { width: 128, height: 128, pixels: wide };
  const start = width.read(100, root, measured);
  const faded = width.read(190, root);
  require(start > 1 && faded > 1 && faded < start && width.read(280, root) === 1, 'missing-frame decay');
  for (const columns of [34, 52]) {
    width.reset();
    const pixels = new Uint8Array(wide.length);
    for (let row = 0; row < 128; row++) {
      const start = row * 128 + 64 - columns / 2;
      pixels.fill(4, start, start + columns);
    }
    const valid = { ...measured, pixels };
    let last = 1;
    for (let i = 0; i < 24; i++) {
      const current = width.read(i * 80, root, valid);
      require(Math.abs(current - last) <= 0.01001, 'isolated width jump');
      last = current;
    }
    require(Math.abs(last - silhouetteScale(root, valid)!) < 0.0001, 'did not settle to the measured fit');
  }
  for (const shift of ['time', 'position', 'scale', 'turn', 'lost', 'mask', 'visibility', 'reset']) {
    width.reset();
    const current = neutral();
    require(width.read(100, root, measured) > 1, 'no initial measurement');
    if (shift === 'position') current.forEach(p => p.x += 0.12);
    if (shift === 'turn') [current[11], current[12]] = [current[12], current[11]];
    if (shift === 'scale') current[11].x -= 0.16;
    if (shift === 'visibility') current[24].visibility = 0.3;
    if (shift === 'reset') width.reset();
    const at = shift === 'time' ? 50 : 160;
    const empty = { ...measured, pixels: new Uint8Array(wide.length) };
    require(width.read(at, shift === 'lost' ? [] : current, shift === 'mask' ? empty : undefined) === 1 &&
      width.read(230, root) === 1, 'width remained after ' + shift);
  }
  const lining = garmentLining(),
    input = canvas(256, 256),
    mesh = canvas(256, 256),
    output = canvas(256, 256);
  const camera = input.getContext('2d')!,
    garment = mesh.getContext('2d')!,
    view = output.getContext('2d')!;
  const pose = neutral(),
    classes = new Uint8Array(256 * 256);
  const mask = { width: 256, height: 256, pixels: classes };
  const shirt = '#1587ea';
  function paint(fabric: string, bg = '#616161') {
    camera.fillStyle = bg;
    camera.fillRect(0, 0, 256, 256);
    camera.fillStyle = fabric;
    camera.fillRect(78, 70, 84, 105);
  }
  function draw(segmented: boolean, subject = pose) {
    view.clearRect(0, 0, 256, 256);
    lining.draw(view, mesh, { source: input, pose: subject, mask: segmented ? mask : undefined });
    return pixels(output);
  }
  garment.fillStyle = '#ba4b39';
  garment.fillRect(91, 74, 74, 107);
  const edge = (118 * 256 + 167) * 4;
  paint(shirt);
  classes.fill(4);
  const tinted = draw(true);
  require(tinted[edge] > 130 &&
    tinted[edge + 3] > 196 &&
    tinted[edge + 2] < 85, 'expected lining behind the seam');
  require(tinted[edge - 77 * 4 + 3] === 0 &&
    tinted[edge + 14 * 4 + 3] === 0, 'incorrect mirror or seam overflow');
  for (const part of [0, 1, 2, 3, 5]) {
    classes[118 * 256 + 88] = part;
    require(!draw(true)[edge + 3], 'applied lining outside garment mask ' + part);
  }
  // A low-resolution mask is enlarged for a camera. A single wrist pixel
  // between two strips of shirt must stay transparent even after filtering.
  let protectedPixels = 0;
  for (const dim of [432, 512, 768]) {
    const enlarged = canvas(dim, dim);
    const scene = enlarged.getContext('2d')!;
    const at = (x: number) => Math.round(x * dim / 256);
    for (const part of [0, 1, 2, 3, 5]) {
      classes[118 * 256 + 88] = part;
      scene.clearRect(0, 0, dim, dim);
      lining.draw(scene, mesh, { source: input, pose, mask });
      const large = pixels(enlarged);
      for (let y = at(118); y < at(119); y++)
        for (let x = at(167); x < at(168); x++) {
          require(!large[(y * dim + x) * 4 + 3], 'enlargement painted over class ' + part + ' at ' + dim);
          protectedPixels++;
        }
      require(large[(at(116) * dim + at(167)) * 4 + 3] > 150, 'lost the neighbouring shirt');
    }
    require(scene.getTransform().isIdentity, 'enlargement leaked its transform');
  }
  classes.fill(4);
  require(draw(false)[edge + 3] > 196, 'missing high-confidence unsegmented seam');
  // Simulate a white highlight without changing the underlying fabric hue.
  camera.fillStyle = '#69b6f3';
  camera.fillRect(85, 114, 6, 8);
  require(draw(true)[edge + 3] > 190, 'lit fold not covered');
  camera.fillStyle = '#ed967e';
  camera.fillRect(85, 114, 6, 8);
  require(!draw(true)[edge + 3] && !draw(false)[edge + 3], 'different hue covered');
  paint(shirt);
  const gesture = neutral();
  gesture[15] = point(88 / 256, 118 / 256, -0.22);
  require(!draw(false, gesture)[edge + 3], 'painted over a hand');
  const face = neutral();
  face[0] = point(0.5, 0.242);
  face[9] = point(0.5, 0.262);
  const neck = (72 * 256 + 128) * 4 + 3;
  require(tinted[neck] > 180 && !draw(true, face)[neck], 'painted over chin');
  const unreliable = neutral();
  unreliable[11].visibility = 0.28;
  require(!draw(true, unreliable).some(Boolean), 'untracked pose inherited a seam');
  paint(shirt, shirt);
  require(!draw(false).some(Boolean), 'similar background should disable unsegmented extension');
  paint('#878787');
  require(!draw(true).some(Boolean) && !draw(false).some(Boolean), 'neutral or previous colour leaked');
  paint(shirt);
  garment.clearRect(0, 0, 256, 256);
  require(!draw(true).some(Boolean), 'missing fabric retained a seam');
  // Shadows are neutral, limited to the mesh, and can only come from
  // limbs in front. A sleeve is opaque on a coat, a hand is not.
  garment.fillRect(91, 74, 74, 107);
  const reach = neutral();
  for (const i of [15, 17, 19, 21]) reach[i] = point(0.465, 0.455, -0.13);
  reach[13] = point(0.635, 0.45, -0.08);
  const shade = (direction: number, cut: 'jersey' | 'coat') =>
    lining.draw(view, mesh, { source: input, pose: reach, cut }, direction);
  const fore = shade(1, 'jersey')!, back = shade(-1, 'jersey')!, coat = shade(1, 'coat')!;
  require(!!fore && !!back && !!coat, 'no projected hand shadow');
  const weight = (img: ImageData) => img.data.reduce((a, b, i) => a + (i % 4 === 3 ? b : 0), 0);
  require(weight(fore) > weight(coat) && weight(coat) > 0, 'forearm shadow through a coat');
  require(fore.data.some((v, i) => v !== back.data[i]), 'lighting change did not move the shadow');
  view.clearRect(0, 0, 256, 256);
  lining.shade(view, fore);
  const dark = pixels(output);
  for (let i = 3; i < dark.length; i += 4) {
    if (!dark[i]) continue;
    const x = (i >> 2) % 256, y = i >> 10;
    require(x > 91 && x < 164 && y > 74 && y < 180 && dark[i] <= 71, 'shadow escaped mesh');
  }
  for (const pt of reach) pt.z = 0;
  require(!shade(1, 'jersey'), 'shadow remained after lowering the hand');
  require(view.getTransform().isIdentity, 'lining leaked a transform');
  lining.close();
  return {
    alpha: tinted[edge + 3],
    nonClothingClasses: 5,
    protectedPixels,
    widthDecay: [start, faded, 1],
    shadow: { sleeve: weight(fore), coat: weight(coat) },
    hand: true,
    chin: true,
    background: true,
    cleared: true,
  };
}

// Distinct fabric can show through a projected fingertip that actually
// misses the hand. A positive semantic label is stronger than colour.
// Force upsampling at integral and fractional scales. A nearest foreground
// core must keep camera pixels intact without leaving stale skin behind.
export function foregroundScale() {
  const width = 128, height = 128;
  const pixels = new Uint8Array(width * height).fill(4);
  const occ = createOcclusion(), joints = neutral();
  joints[15] = point(0.5, 0.51, -0.2);
  for (const i of [17, 19, 21]) joints[i] = point(0.42, 0.51, -0.2);
  const sets = [[256, 256], [431, 377], [720, 965]];
  let passes = 0;
  try {
    for (const [w, h] of sets) {
      const shirt = canvas(w, h), ctx = shirt.getContext('2d')!;
      const camera = canvas(w, h), source = camera.getContext('2d')!;
      const read = (x: number, y: number) =>
        ctx.getImageData(w - 1 - Math.floor((x + .5) * w / width), Math.floor((y + .5) * h / height), 1, 1).data;
      for (const label of [1, 3, 2, 4]) {
        const onWrist = label === 2;
        const x = onWrist ? 63 : 30, y = onWrist ? 65 : 23;
        pixels.fill(4);
        const radius = onWrist ? 1 : 0;
        for (let j = y - radius; j <= y + radius; j++)
          pixels.fill(label, j * width + x - radius, j * width + x + radius + 1);
        source.fillStyle = '#163887';
        source.fillRect(0, 0, w, h);
        ctx.fillStyle = '#f4ae55';
        ctx.fillRect(0, 0, w, h);
        const present = occ.restore(ctx, camera, { width, height, pixels }, joints, 'coat');
        const blue = read(x, y)[2];
        require(present && (label === 4 ? blue === 85 : blue === 135), 'foreground scale ' + [label, w, h, blue]);
        require(ctx.imageSmoothingEnabled && ctx.getTransform().isIdentity, 'foreground leaked canvas state');
        require(read(8, 8)[2] === 85, 'foreground escaped the mask');
        passes++;
      }
    }
  } finally {
    occ.close();
  }
  return { passes, sets };
}

export function occlusionEdges() {
  const w = 256, h = 256;
  const source = canvas(w, h), camera = source.getContext('2d')!;
  const target = canvas(w, h), screen = target.getContext('2d')!;
  const pose = neutral(), occ = createOcclusion();
  const labels = new Uint8Array(w * h).fill(4);
  const mask = { width: w, height: h, pixels: labels };
  const paint = (shirt: string, background = '#727479') => {
    camera.fillStyle = background;
    camera.fillRect(0, 0, w, h);
    camera.fillStyle = shirt;
    camera.fillRect(80, 68, 96, 118);
  };
  const render = (segmented = false) => {
    screen.fillStyle = '#335678';
    screen.fillRect(0, 0, w, h);
    const ok = occ.restore(screen, source, segmented ? mask : undefined, pose, 'coat');
    require(ok === segmented && screen.getTransform().isIdentity, 'restoration leaked state');
  };
  const read = (x: number, y: number) => screen.getImageData(w - 1 - x, y, 1, 1).data;
  const overlay = (x: number, y: number) => {
    const p = read(x, y);
    return Math.abs(p[0] - 51) + Math.abs(p[1] - 86) + Math.abs(p[2] - 120) < 6;
  };
  pose[15] = point(140 / w, 130 / h, -0.212);
  for (const id of [17, 19, 21]) pose[id] = point(107 / w, 130 / h, -0.225);
  const colours = ['#1459ed', '#ed247a', '#17cb5f', '#ff9412'];
  for (const color of colours) {
    paint(color);
    camera.fillStyle = '#675045';
    camera.fillRect(130, 120, 20, 20);
    render();
    require(overlay(110, 130) && !overlay(140, 130), 'wrong fingertip or wrist for ' + color);
    for (const label of [1, 2, 3]) {
      labels.fill(4);
      for (let y = 122; y < 138; y++) labels.fill(label, y * w + 102, y * w + 118);
      render(true);
      require(!overlay(110, 130), 'lost foreground label ' + label);
    }
    labels.fill(4);
    paint(color);
    render();
    require(!overlay(110, 130), 'identical hand colour falsely distinguished');
    paint(color, color);
    camera.fillStyle = '#675045';
    camera.fillRect(130, 120, 20, 20);
    render();
    require(!overlay(110, 130), 'uniform backdrop used as fabric evidence');
  }
  paint('#777777');
  render();
  require(!overlay(110, 130), 'uncertain colour removed a moving hand');
  pose[15].z = 0.5;
  render();
  require(overlay(110, 130), 'old arm retained behind torso');
  pose[0] = point(0.49, 0.15);
  pose[7] = point(0.57, 0.15);
  pose[8] = point(0.43, 0.15);
  pose[9] = point(0.52, 0.205);
  pose[10] = point(0.48, 0.205);
  render();
  require(!overlay(128, 55) && overlay(128, 84), 'jaw or collar overextended');
  render(true);
  require(overlay(128, 55), 'fallback ignored current segmentation');
  for (const id of [0, 7, 8, 9, 10, 11, 12]) {
    pose[id].visibility = 0.1;
    render();
    require(overlay(128, 55), 'old jaw retained on poor pose');
    pose[id].visibility = 1;
  }
  occ.close();
  return { colours: colours.length, protectedLabels: [1, 2, 3], invalidLandmarks: 7 };
}

export function fabricResponse() {
  const cuts = ['JACKET', 'RIDER', 'PUFFER', 'FIELD', 'BOMBER'] as const;
  const normal = garmentJoints(neutral(), 640, 640, true)!;
  const bent = neutral();
  bent[15] = point(0.49, 0.38, -0.31);
  const bend = garmentJoints(bent, 640, 640, true)!;
  function aimed(side: number, valid = true) {
    const p = neutral();
    p[7] = point(0.57 + side * 0.081, 0.114);
    p[8] = point(0.43 + side * 0.081, 0.114);
    if (!valid) p[8].visibility = 0.14;
    p[11].z = p[12].z = -0.22;
    p[23].z = p[24].z = 0.117;
    return garmentJoints(p, 640, 640, true)!;
  }
  const results = [];
  for (const cut of cuts) {
    const { root, dress } = jacket(cut, '#296ab4', false);
    require(dress(normal, 'M', 1), 'base pose missing ' + cut);
    const shell = (root.children[0] as T.Group).children[0] as T.Mesh;
    const m = shell.material as T.MeshStandardMaterial;
    const shades = shell.geometry.getAttribute('color');
    require(m.vertexColors && m.color.getHex() === 0x296ab4 && m.normalMap, 'colour or texture lost');
    let dark = 1, light = 0;
    for (let k = 0; k < shades.count; k++) {
      const v = shades.getX(k);
      require(v === shades.getY(k) && v === shades.getZ(k) && v >= 0.5 && v <= 1, 'tinted shadow');
      dark = Math.min(dark, v);
      light = Math.max(light, v);
      if (k % 53 === 0) require(v === shades.getX(k + 52), 'UV seam lighting split');
    }
    require(light - dark > 0.15, 'no shadow variation');
    const sleeves = root.children.slice(1) as T.Mesh[];
    const get = (side: number) => sleeves[side].geometry.getAttribute('color');
    const starts = sleeves.map((_, i) => Array.from(get(i).array));
    const first = get(0);
    require(dress(bend, 'M', 1) && first === get(0), 'sleeve buffer replaced');
    const different = (side: number) => starts[side].filter((x, i) => Math.abs(x - get(side).array[i]) > 1e-5).length;
    const change = different(0) / 3;
    require(change > 12 && !different(1), 'arm shadows not independent');
    require(dress(normal, 'M', 1) && !different(0) && !different(1), 'sleeve lighting drift');
    const moving = root.children[0].children.filter(
      (m): m is T.Mesh => m instanceof T.Mesh && (m.morphTargetInfluences?.length ?? 0) > 0
    );
    require(moving.length >= 4 && moving.includes(shell), 'missing body or collar seams');
    let movingPoints = 0;
    for (const piece of moving) {
      const g = piece.geometry;
      const rest = g.getAttribute('position');
      const [shift, lift] = g.morphAttributes.position;
      require(g.morphTargetsRelative && shift.count === rest.count && lift.count === rest.count,
        'invalid local neckline coordinates');
      for (let k = 0; k < rest.count; k++) {
        if (!shift.getX(k) && !lift.getY(k)) continue;
        require(rest.getY(k) > 0.765 && Math.abs(rest.getX(k)) < 0.63, 'collar moved body or shoulder cap');
        require(shift.getX(k) > 0 && shift.getX(k) < 0.13 && lift.getY(k) > 0 && lift.getY(k) < 0.1,
          'neck deformation exceeded bounds');
        movingPoints++;
      }
    }
    for (const sign of [-1, 1]) {
      require(dress(aimed(sign), 'M', 1), 'lost leaning pose');
      for (const mesh of moving) {
        const [x, y] = mesh.morphTargetInfluences!;
        require(sign * x < -0.1 && Math.abs(x) <= 1 && y > 0.02 && y <= 1, 'neck axis ignored');
      }
    }
    require(dress(aimed(1, false), 'M', 1) && moving.every(m => m.morphTargetInfluences!.every(v => v === 0)),
      'hidden ear retained neck movement');
    require(dress(normal, 'M', 1) && moving.every(m => m.morphTargetInfluences!.every(v => v === 0)),
      'collar did not return to neutral');
    let disposed = 0;
    m.normalMap!.addEventListener('dispose', () => disposed++);
    disposeScene(root);
    require(disposed === 1, 'shared texture released an incorrect number of times');
    results.push({ cut, vertices: shades.count, dark, light, change, collarMeshes: moving.length, movingPoints });
  }
  return results;
}

export function sleeveGeometry() {
  const fit = garmentJoints(neutral(), 640, 640, true)!;
  const coat = jacket('JACKET', '#1a509b', false);
  const distances = [0.96, 1, 1.017, 1.22, 1].map(centerBackSleeve => {
    require(coat.dress(fit, 'M', 1, { width: 1, length: 1, centerBackSleeve }), 'measured coat missing');
    return [0, 1].map(side => {
      const sleeve = coat.root.children[side + 1] as T.Mesh;
      const p = sleeve.geometry.getAttribute('position');
      const centre = new T.Vector3();
      // Last ring of the live sleeve (18 segments plus the UV seam).
      for (let k = p.count - 19; k < p.count - 1; k++) {
        centre.add(new T.Vector3(p.getX(k), p.getY(k), p.getZ(k)));
      }
      centre.multiplyScalar(1 / 18);
      const elbow = fit[side + 2], wrist = fit[side + 6];
      const vector = wrist.clone().sub(elbow);
      return centre.sub(elbow).dot(vector) / vector.lengthSq();
    });
  });
  for (const side of [0, 1]) {
    const [s, m, l, limit, again] = distances.map(pair => pair[side]);
    require(s < m && m < l && l <= limit, 'measured sleeve order changed');
    require(Math.abs(m - 0.93) < 0.001 && Math.abs(limit - 1) < 0.001, 'cuff crossed the wrist');
    require(Math.abs(m - again) < 1e-6, 'sleeve drifted after changing sizes');
  }
  disposeScene(coat.root);
  return distances;
}

export function eyewearTracking() {
  const w = 860, h = 610, x = 418, y = 284;
  const make = (a: number, shift = 0) => {
    const pose = Array.from({ length: 478 }, () => point(.5, .5));
    const s = Math.sin(a), c = Math.cos(a);
    for (const [id, u, v, depth] of [
      [33, -64, 0, 4], [263, 64, 0, 0], [234, -104, 30, 66], [454, 104, 30, 54],
      [168, -4, -10, -23], [10, 12, -80, -19], [152, 2, 159, 17],
    ]) {
      pose[id] = point((x + shift + u * c - v * s) / w, (y + u * s + v * c) / h, depth / w);
    }
    return pose;
  };
  const face = estimate(make(0), w, h)!;
  for (const a of [-.49, -.33, -.04, .04, .33, .49]) {
    const rolled = estimate(make(a), w, h)!;
    const u = face.x - x, v = face.y - y;
    const dx = rolled.x - x - u * Math.cos(a) + v * Math.sin(a);
    const dy = rolled.y - y - u * Math.sin(a) - v * Math.cos(a);
    require(Math.hypot(dx, dy) < .001 && Math.abs(rolled.angle - a) < .001, 'bridge slid when tilted');
    for (const key of ['width', 'pitch', 'turn', 'yaw'] as const)
      require(Math.abs(rolled[key] - face[key]) < .001, 'roll changed ' + key);
  }
  const atScale = (factor: number, angle: number) => {
    const pose = make(angle);
    for (const p of pose) {
      p.x = x / w + factor * (p.x - x / w);
      p.y = y / h + factor * (p.y - y / h);
      p.z *= factor;
    }
    return pose;
  };
  // Pure head roll must not magnify a small frame-width fluctuation.
  const resting = estimate(atScale(1.005, 0), w, h, face, 70)!;
  const rotating = estimate(atScale(1.005, .16), w, h, face, 70)!;
  require(Math.abs(resting.width - rotating.width) < .01, 'roll amplified rim width noise');
  require(rotating.angle > .13, 'frame ignored tilt');
  const approach = estimate(atScale(1.03, 0), w, h, face, 70)!;
  require(approach.width > face.width * 1.027 && approach.width <= face.width * 1.03 + .001,
    'frame lags when moving closer');
  const far = estimate(atScale(.97, 0), w, h, face, 70)!;
  require(far.width < face.width * .973 && far.width >= face.width * .97 - .001,
    'frame lags when moving away');
  const afterGap = estimate(atScale(1.005, .16), w, h, face, 270)!;
  require(Math.abs(afterGap.width - face.width * 1.005) < .001, 'width retained across gap');
  const jitter = estimate(make(0, 1), w, h, face, 70)!;
  const slow = estimate(make(0, 1), w, h, face, 140)!;
  const motion = estimate(make(0, 21), w, h, face, 70)!;
  const lateral = estimate(make(0, 6), w, h, face, 70)!;
  require(lateral.x > face.x + 3 && lateral.x <= face.x + 6.001, 'bridge lags behind a lateral step');
  const expired = estimate(make(0, 1), w, h, face, 301)!;
  require(jitter.x > face.x && jitter.x - face.x < .4 && slow.x > jitter.x, 'unstable bridge');
  require(motion.x > face.x + 18 && motion.x <= face.x + 21, 'lag on pan');
  require(Math.abs(expired.x - face.x - 1) < .001, 'stale pose retained');
  for (const index of [33, 263, 234, 454, 168]) {
    const pose = make(0);
    pose[index].x = NaN;
    require(!estimate(pose, w, h, face), 'invalid pose reused');
  }
  const collapsed = make(0);
  collapsed[454] = collapsed[234];
  require(!estimate(collapsed, w, h) && !estimate(make(0), 0, h), 'invalid scale');
  return { rotations: 6, invalid: 7, follow: motion.x - face.x, drift: jitter.x - face.x };
}

export function geometry() {
  const app = {
    category: 'Apparel',
    baseSize: 'M',
    dimensions: {
      M: { widthMm: 500, lengthMm: 700 },
      L: { widthMm: 550, lengthMm: 735 },
      XXXL: { widthMm: 680, lengthMm: 868 },
      BAD: { widthMm: 500 },
    },
  } as any;
  const medium = variantScale(app, 'L')!;
  require(medium.width === 1.1 && medium.length === 1.05 && !medium.limited, 'chart axis');
  require(variantScale(app, 'XXXL')?.width === 1.22 &&
    sizeDescription(app, 'XXXL').includes('已限幅'), 'clamp missing');
  require(!variantScale(app, 'BAD') && !variantScale(app, 'constructor'), 'malformed size');
  const pose = neutral();
  const fit = garmentJoints(pose, 640, 640, true)!;
  const top = fit[0].clone().lerp(fit[1], 0.5);
  const base = fit[4].clone().lerp(fit[5], 0.5);
  const torso = new T.Group();
  const shoulderErrors = [];
  for (const size of ['S', 'M', 'XL']) {
    require(placeTorso(torso, fit, size), 'missing torso');
    const mid = new T.Vector3(0, 0.704, 0).applyMatrix4(torso.matrix);
    shoulderErrors.push(mid.distanceTo(top));
    if (size === 'M')
      require(new T.Vector3(0, -1.026, 0).applyMatrix4(torso.matrix).distanceTo(base) < 1e-5, 'hip lost');
  }
  require(Math.max(...shoulderErrors) < 1e-5, 'shifted shoulder');
  const out = neutral();
  out[15].visibility = 0.01;
  const away=neutral();
  away[11].z=.19;
  away[13].visibility=away[15].visibility=.08;
  const clipped=garmentJoints(away,640,640,true,fit);
  require(clipped?.concealed?.filter(Boolean).length===1,'hidden elbow hid the entire coat');
  require(!garmentJoints(neutral(),640,640,true,clipped)?.concealed,'sleeve stayed hidden');
  const bad = neutral();
  bad[23].z = NaN;
  require(!garmentJoints(out, 640, 640, true, fit), 'occluded wrist reused');
  require(!garmentJoints(bad, 640, 640, false, fit), 'invalid hip accepted');
  require(garmentJoints(out, 640, 640, false), 'short sleeve requires a wrist');
  let raw = 0,
    filtered = 0,
    last = fit;
  for (let j = 0; j < 48; j++) {
    const x = neutral();
    x[11].x += j % 2 ? 0.004 : -0.004;
    last = garmentJoints(x, 640, 640, true, last)!;
    raw += Math.abs((1 - x[11].x) * 640 - fit[0].x);
    filtered += Math.abs(last[0].x - fit[0].x);
  }
  require(filtered < raw * 0.4, 'unstable joint');
  const shift = neutral().map((p) => ({ ...p, x: p.x + 0.163 }));
  const jumped = garmentJoints(shift, 640, 640, true, last)!;
  require(Math.abs(jumped[0].x - (1 - shift[11].x) * 640) < 4, 'motion lag');
  // Occluding hand vs. the same hand behind the torso.
  pose[15] = point(0.498, 0.504, -0.212);
  for (const i of [17, 19, 21]) pose[i] = point(0.441, 0.467, -0.218);
  const foreground = foregroundArms(pose, 256, 256, false);
  require(visiblePart(121, 125, foreground), 'lost hand in front');
  const blue = canvas(256, 256),
    b = blue.getContext('2d')!;
  b.fillStyle = '#0363b0';
  b.fillRect(0, 0, 256, 256);
  const shirt = canvas(256, 256),
    target = shirt.getContext('2d')!;
  const mask = new Uint8Array(256 * 256).fill(4);
  for (let y = 109; y < 138; y++) for (let x = 109; x < 132; x++) mask[y * 256 + x] = 2;
  const occ = createOcclusion();
  const sample = () => {
    target.fillStyle = '#dd5724';
    target.fillRect(0, 0, 256, 256);
    occ.restore(target, blue, { width: 256, height: 256, pixels: mask }, pose, 'coat');
    return [...target.getImageData(135, 125, 1, 1).data];
  };
  const front = sample();
  target.fillStyle = '#dd5724';
  target.fillRect(0,0,256,256);
  const geometryOnly=occ.restore(target,blue,undefined,pose,'jersey');
  require(!geometryOnly && target.getImageData(135,125,1,1).data[2]===176,'moving hand lost');
  target.fillStyle = '#dd5724';
  target.fillRect(0,0,256,256);
  occ.restore(target,blue,undefined,pose,'coat');
  require(target.getImageData(11,11,1,1).data[0]===221,'hand mask escaped limb');
  pose[15].z = 0.23;
  const behind = sample();
  require(front[2] === 176 && behind[0] === 221, 'depth compositing error');
  occ.close();
  const layer = jerseyLayer();
  const sizes = ['S', 'M', 'XL'].map((size) => {
    const c = canvas(640, 640);
    require(layer.draw(c.getContext('2d')!, neutral(), { tint: '#204896' } as any, size, '07'), 'fit failed');
    return count(c);
  });
  require(sizes[0] < sizes[1] && sizes[1] < sizes[2], 'size does not change coverage');
  // Check the garment on both sides of a symmetric torso. Screen-space
  // direction is the mirror of input coordinates. Returning to neutral must
  // not retain a bend from the previous visitor.
  function center(lean: number) {
    layer.reset();
    const body = neutral();
    body[11] = point(0.67, 0.29);
    body[12] = point(0.33, 0.29);
    body[23] = point(0.65 + lean, 0.71, 0.03);
    body[24] = point(0.35 + lean, 0.71, 0.03);
    const c = canvas(640, 640);
    require(layer.draw(
      c.getContext('2d')!,
      body,
      { tint: '#204896' } as any,
      'M',
      '07'
    ), 'leaning torso hidden');
    const render = pixels(c);
    let sum = 0,
      count = 0;
    for (let y = 297; y < 327; y++)
      for (let x = 0; x < 640; x++) {
        if (render[(640 * y + x) * 4 + 3] > 128) {
          sum += x;
          count++;
        }
      }
    require(count > 3600 && count < 11000, 'shirt collapsed on lean');
    return sum / count;
  }
  const centers = [0, -0.119, 0.119, 0].map(center);
  const left = centers[0] - centers[2],
    right = centers[1] - centers[0];
  require(left > 25 && right > 25 && Math.abs(left - right) < 3, 'asymmetric bend');
  require(Math.abs(centers[3] - centers[0]) < 0.25, 'lean remained after reset');
  layer.close();
  const coat = coatLayer();
  const cuts = [];
  for (const family of ['PUFFER', 'FIELD', 'BOMBER', 'RIDER']) {
    const frames = [];
    for (const bent of [false, true]) {
      const subject = neutral();
      if (bent) {
        subject[15] = point(0.53, 0.39, -0.13);
        subject[16] = point(0.472, 0.455, -0.16);
      }
      const c = canvas(640, 640);
      require(coat.draw(
        c.getContext('2d')!,
        subject,
        { family, category: 'Apparel', tint: '#cd5637' } as any,
        'M'
      ), 'sleeve');
      frames.push(c);
    }
    cuts.push({ family, pixels: compare(pixels(frames[0]), pixels(frames[1])) });
    require(cuts.at(-1)!.pixels > 1500, 'elbow ignored');
  }
  coat.close();
  const start = [
    { x: 0.32, y: 0.25 },
    { x: 0.68, y: 0.25 },
  ];
  const matched = observation(0, 1, start);
  require(!usable(matched, 550), 'unverified stale mask');
  for (const t of [200, 450, 780, 1120]) require(observe(matched, t, 1, start), 'stationary lost');
  require(usable(matched, 1120) && !usable(matched, 1251), 'hard age limit');
  observe(matched, 1130, 1, [{ x: 0.35, y: 0.25 }, start[1]]);
  require(!usable(matched, 1131), 'motion reused stale mask');
  require(!observe(matched, 1135, 2, start), 'resize accepted');
  require(!observe(matched, 2000, 1, start), 'resume after gap accepted');
  const meter = ambientMeter();
  const lighting = canvas(112, 112),
    lit = lighting.getContext('2d')!;
  lit.fillStyle = '#202020';
  lit.fillRect(0, 0, 112, 112);
  const dim = meter.read(lighting)!;
  meter.reset();
  lit.fillStyle = '#eee';
  lit.fillRect(0, 0, 112, 112);
  const bright = meter.read(lighting)!;
  meter.reset();
  lit.fillStyle = '#222';
  lit.fillRect(0, 0, 56, 112);
  const side = meter.read(lighting)!;
  require(bright.gain > dim.gain && side.side < -0.4, 'lighting ignored');
  meter.reset();
  const segmented = (columns: number, part: number) => {
    const pixels = new Uint8Array(128 * 128);
    for (let i = 0; i < 128; i++) {
      const start = 128 * i + 64 - columns / 2;
      pixels.fill(part, start, start + columns);
    }
    return { pixels, width: 128, height: 128 };
  };
  const slim = silhouetteScale(neutral(), segmented(34, 4))!;
  const wide = silhouetteScale(neutral(), segmented(52, 4))!;
  require(slim >= 0.942 && slim < 1 && wide > 1 && wide <= 1.077, 'missing bounded clothing fit');
  require(!silhouetteScale(neutral(), segmented(52, 2)) &&
    !silhouetteScale(neutral(), segmented(94, 4)), 'skin or adjacent object changed body fit');
  const models = jerseyLayer();
  function renderScene(width: number, light: typeof dim) {
    const c = canvas(640, 640);
    require(models.draw(c.getContext('2d')!, neutral(), { tint: '#23519c' } as any, 'M', '07', {
      width,
      light,
    }), 'shape missing');
    return c;
  }
  const dark = renderScene(slim, dim),
    white = renderScene(slim, bright),
    large = renderScene(wide, bright);
  const relit = compare(pixels(dark), pixels(white));
  require(relit > 2000 && count(large) > count(white), 'camera appearance not applied to the mesh');
  models.close();
  const responses = {
    fabric: fabricResponse(),
    foreground: occlusionEdges(),
    upsample: foregroundScale(),
    tracking: eyewearTracking(),
    sleeve: sleeveGeometry(),
    lining: checkLining(),
    centers,
    relit,
    slim,
    wide,
    projected: [count(white), count(large)],
    gain: [dim.gain, bright.gain],
  };
  return {
    responses,
    shoulderErrors,
    rawPx: raw / 48,
    smoothedPx: filtered / 48,
    front,
    behind,
    sizes,
    cuts,
  };
}

export async function exercise(file: string, kind: 'pose' | 'eyewear', url: string, expected: boolean) {
  const source = canvas(),
    input = source.getContext('2d')!;
  const image = new Image();
  image.src = url;
  await image.decode();
  const body = kind === 'pose';
  input.fillStyle = '#222';
  input.fillRect(0, 0, 864, 648);
  if (body) input.drawImage(image, 0, 35, 864, 577);
  else input.drawImage(image, 0, -65, 864, 1152);
  const worker = new Worker(file, { type: 'module' });
  function send(args: object, transfers: Transferable[] = []) {
    return new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('worker timeout')), 20000);
      worker.onerror = () => reject(Error('vision worker failed'));
      worker.onmessage = ({ data }) => {
        clearTimeout(timer);
        if (data.error) reject(Error('prediction failed'));
        else resolve(data.result);
      };
      worker.postMessage(args, transfers);
    });
  }
  let result, tracking;
  let availableFrames = 0;
  let firstMaskMs: number | undefined;
  const boot = performance.now();
  const costs = [];
  try {
    await send({ id: 1, kind, path: '/api/media/assets' });
    for (let i = 0; i < (expected ? 5 : 2); i++) {
      const frame = await createImageBitmap(source);
      const start = performance.now();
      result = await send({ id: i + 2, frame, now: start }, [frame]);
      costs.push(Math.round(performance.now() - start));
      require(result.points.length === 1, 'fixture lost');
      if (result.mask) {
        availableFrames++;
        firstMaskMs ??= Math.round(performance.now() - boot);
      }
    }
    if (expected) {
      const test = canvas(),
        ctx = test.getContext('2d')!;
      let serial = 100;
      const detect = async () => {
        const bitmap = await createImageBitmap(test);
        const reply = await send({ id: ++serial, frame: bitmap, now: performance.now() }, [bitmap]);
        require(reply.points.length === 1 || !reply.mask, 'mask survived tracking loss');
        return reply;
      };
      const clear = () => {
        ctx.fillStyle = '#222';
        ctx.fillRect(0, 0, test.width, test.height);
      };
      const until = async (condition: (v: any) => boolean, label: string) => {
        const end = performance.now() + 6500;
        while (performance.now() < end) {
          const next = await detect();
          if (next.mask) firstMaskMs ??= Math.round(performance.now() - boot);
          if (condition(next)) return next;
          await new Promise((done) => setTimeout(done, 46));
        }
        throw new Error(kind + ' did not ' + label);
      };
      const cx = (value: any) => {
        let num = 0,
          count = 0;
        for (let i = 0; i < value.mask.pixels.length; i++)
          if (value.mask.pixels[i]) {
            num += i % value.mask.width;
            count++;
          }
        return num / count / value.mask.width;
      };
      const tracked = (v: any) => v.points.length === 1 && v.mask;
      if (!result.mask) {
        ctx.drawImage(source, 0, 0);
        result = await until(tracked, 'establish initial segmentation');
      }
      clear();
      ctx.drawImage(source, 40, 0);
      const origin = cx(result);
      const moved = await until((v) => tracked(v) && cx(v) - origin > 0.021, 'track motion');
      const dx = cx(moved) - origin;
      require(dx > 0 && dx < 0.085, 'mask projection missed subject');
      clear();
      await until((v) => v.points.length === 0, 'drop empty frame');
      // Simulate a new arrival after the segmented frame has expired.
      await new Promise((done) => setTimeout(done, 580));
      if (body) {
        for (const offset of [0, 432]) ctx.drawImage(image, 207, 100, 586, 567, offset, 90, 432, 418);
      } else {
        ctx.drawImage(image, 0, 30, 432, 576);
        ctx.drawImage(image, 432, 30, 432, 576);
      }
      await until((v) => v.points.length === 2, 'reject two subjects');
      clear();
      await until((v) => v.points.length === 0, 'clear after group');
      ctx.drawImage(source, 0, 0);
      const recovered = await until(tracked, 'recover after empty frame');
      require(Math.abs(cx(recovered) - cx(result)) < 0.021, 'stale position retained');
      tracking = {
        shiftInput: 40,
        maskShiftPx: Math.round(dx * 864),
        emptyCleared: true,
        multiCleared: true,
        reacquired: true,
      };
    }
  } finally {
    worker.terminate();
  }
  const {
    points: [pose],
    mask,
  } = result;
  require(Boolean(mask) === expected, kind + ' segmentation availability');
  const histogram = [0, 0, 0, 0, 0, 0];
  if (mask) {
    for (const x of mask.pixels) histogram[x]++;
    require(histogram[0] > 0 && histogram[3] + histogram[1] > 20, 'missing segmentation classes');
  }
  const occ = createOcclusion();
  const previous = expected ? (window as any).previousFitting : undefined;
  let baseline;
  const frames: HTMLCanvasElement[] = [];
  const layers = [];
  function create(mirror: boolean) {
    const c = canvas(),
      ctx = c.getContext('2d')!;
    if (mirror) {
      ctx.translate(864, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(source, 0, 0);
    ctx.resetTransform();
    frames.push(c);
    return ctx;
  }
  const env = body ? { frame: { source, mask }, light: ambientMeter().read(source), width: silhouetteScale(pose, mask) } : undefined;
  // Change the reference measurements, holding pose, SKU and size label
  // fixed. A fallback based on the size name cannot pass this check.
  const chartCoverage: Record<string, number[]> = {};
  function chartProbe(
    name: string,
    category: string,
    render: (ctx: CanvasRenderingContext2D, prod: any) => void
  ) {
    const ink = [0.94, 1.08].map((ratio) => {
      const values = (r: number) => ({
        ...(category !== 'Running' ? { widthMm: (category === 'Eyewear' ? 140 : 500) * r } : {}),
        ...(category !== 'Eyewear' ? { lengthMm: (category === 'Running' ? 275 : 700) * r } : {}),
      });
      const c = canvas();
      render(c.getContext('2d')!, {
        category,
        baseSize: 'reference',
        sku: 'LX-TEST',
        tint: '#214eac',
        dimensions: { reference: values(1), same: values(ratio) },
      });
      return count(c);
    });
    require(ink[0] > 50 && ink[1] > ink[0] * 1.08, 'measurement response ' + name + ' ' + ink.join('/'));
    chartCoverage[name] = ink;
  }
  let footwear;
  let changed = 0,
    overlap = 0;
  if (body) {
    const jersey = jerseyLayer(),
      coat = coatLayer(),
      shoes = footLayer();
    layers.push(jersey, coat, shoes);
    const a = create(true),
      b = create(true),
      c = create(true),
      d = create(true);
    const plain = uniformPlacement(pose, 864, 648);
    require(plain, 'uniform missing');
    if (previous) previous.uniform(a, previous.place(pose, 864, 648), '#23519c', 'M', '07');
    else drawUniform(a, plain!, '#23519c', 'M', '07');
    require(jersey.draw(b, pose, { tint: '#23519c' } as any, 'M', '07', env), 'jersey missing');
    occ.restore(b, source, mask, pose, 'jersey');
    changed = compare(pixels(a.canvas), pixels(b.canvas));
    require(changed > 700, 'flat shirt');
    require(coat.draw(
      c,
      pose,
      { category: 'Apparel', family: 'PUFFER', tint: '#dc572c' } as any,
      'M',
      undefined,
      env
    ), 'coat missing');
    const pre = pixels(c.canvas);
    occ.restore(c, source, mask, pose, 'coat');
    overlap = compare(pre, pixels(c.canvas));
    const original = pixels(d.canvas);
    require(shoes.draw(
      d,
      pose,
      { sku: 'LX-TEST', category: 'Running', tint: '#214eac' } as any,
      '42',
      undefined,
      env
    ), 'shoe missing');
    chartProbe('coat', 'Apparel', (ctx, prod) => coat.draw(ctx, pose, { ...prod, family: 'PUFFER' }, 'same'));
    chartProbe('shoes', 'Running', (ctx, prod) => shoes.draw(ctx, pose, prod, 'same'));
    chartProbe('jersey', 'Apparel', (ctx, prod) => jersey.draw(ctx, pose, prod, 'same', '07'));
    const crop = (canvas: HTMLCanvasElement, x: number, y: number, w: number, h: number) => {
      const frame = document.createElement('canvas');
      frame.width = w;
      frame.height = h;
      frame.getContext('2d')!.drawImage(canvas, x, y, w, h, 0, 0, w, h);
      return frame;
    };
    const footCrops: HTMLCanvasElement[] = [];
    const plainFeet = canvas();
    plainFeet.getContext('2d')!.putImageData(new ImageData(original, 864, 648), 0, 0);
    function footCoverage(worn: Uint8ClampedArray, detail = false) {
      return [0, 1].map((i) => {
        const heel = pose[29 + i],
          toe = pose[31 + i];
        const cx = Math.round((1 - (heel.x + toe.x) / 2) * 864),
          cy = Math.round((heel.y + toe.y) * 324);
        let pixels = 0,
          lowest = -Infinity,
          highest = Infinity,
          left = Infinity,
          right = -Infinity;
        for (let x = cx - 64; x < cx + 64; x++)
          for (let y = cy - 46; y < cy + 32; y++) {
            const k = (y * 864 + x) * 4;
            if (
              Math.abs(worn[k] - original[k]) +
                Math.abs(worn[k + 1] - original[k + 1]) +
                Math.abs(worn[k + 2] - original[k + 2]) <
              64
            )
              continue;
            pixels++;
            highest = Math.min(highest, y);
            lowest = Math.max(lowest, y);
            left = Math.min(left, x);
            right = Math.max(right, x);
          }
        require(pixels > 120, 'both shoes must be visible');
        if (detail)
          for (const img of [plainFeet, d.canvas]) footCrops.push(crop(img, cx - 62, cy - 55, 124, 86));
        return {
          pixels,
          belowLandmarksPx: Math.round(lowest - Math.max(heel.y, toe.y) * 648),
          width: right - left + 1,
          height: lowest - highest + 1,
        };
      });
    }
    footwear = footCoverage(pixels(d.canvas), true);
    if (expected) {
      grid('shoes', footCrops, ['第一只脚 · 原图', '跑鞋 · 42', '第二只脚 · 原图', '跑鞋 · 42'], 372, 258);
      grid(
        'top',
        frames.slice(0, 3).map((el) => crop(el, 184, 186, 496, 302)),
        ['平面球衣', '三维球衣 · 07', '绗缝棉服 · M'],
        496,
        302
      );
    }
    if (expected)
      grid('clothes', frames, ['平面球衣', '三维球衣 · 07', '绗缝棉服 · M', '跑鞋 · 42'], 432, 324);
    if (previous) {
      const oldC = create(true),
        oldD = create(true);
      const jacket = previous.coat(),
        runner = previous.shoes();
      require(jacket.draw(
        oldC,
        pose,
        { category: 'Apparel', family: 'PUFFER', tint: '#dc572c' },
        'M'
      ), 'prior coat');
      require(runner.draw(
        oldD,
        pose,
        { sku: 'LX-TEST', category: 'Running', tint: '#214eac' },
        '42'
      ), 'prior shoes');
      jacket.close();
      runner.close();
      // Compare only the eroded interior of segmented face pixels in the
      // same mirrored source. Do not treat a segmentation as ground truth.
      function faceCovered(frame: HTMLCanvasElement) {
        const rendered = pixels(frame);
        const { width: w, height: h, pixels: classes } = mask;
        let region = 0,
          covered = 0;
        for (let y = 0; y < 648; y++)
          for (let x = 0; x < 864; x++) {
            const m = Math.floor(((863 - x) * w) / 864) + w * Math.floor((y * h) / 648);
            if (
              classes[m] !== 3 ||
              classes[m + 1] !== 3 ||
              classes[m - 1] !== 3 ||
              classes[m + w] !== 3 ||
              classes[m - w] !== 3
            )
              continue;
            region++;
            const j = (y * 864 + x) * 4;
            if (
              Math.abs(original[j] - rendered[j]) +
                Math.abs(original[j + 1] - rendered[j + 1]) +
                Math.abs(original[j + 2] - rendered[j + 2]) >
              40
            )
              covered++;
          }
        return { region, covered };
      }
      const oldFace = faceCovered(oldC.canvas),
        currentFace = faceCovered(c.canvas);
      const oldFeet = footCoverage(pixels(oldD.canvas));
      require(oldFace.region > 200 &&
        oldFace.covered > currentFace.covered &&
        currentFace.covered < oldFace.region * 0.04, 'coat should clear the face');
      require(footwear.every(
        (shoe, i) => Math.abs(shoe.belowLandmarksPx) < Math.abs(oldFeet[i].belowLandmarksPx)
      ), 'shoe alignment');
      baseline = {
        jersey: changed,
        face: { before: oldFace, after: currentFace },
        oldFeet,
        coat: compare(pixels(oldC.canvas), pixels(c.canvas)),
        shoes: compare(pixels(oldD.canvas), pixels(d.canvas)),
      };
      require(baseline.coat > 450 && baseline.shoes > 128, 'expected a real change to coat and shoes');
      grid(
        'compare-top',
        [a, b, oldC, c].map((x) => crop(x.canvas, 184, 186, 496, 302)),
        ['2.4 · 球衣', 'R13 · 球衣', '2.4 · 棉服', 'R13 · 棉服'],
        434,
        264
      );
      const feet = [];
      for (const i of [0, 1]) {
        const heel = pose[29 + i],
          toe = pose[31 + i];
        const cx = Math.round((1 - (heel.x + toe.x) / 2) * 864),
          cy = Math.round((heel.y + toe.y) * 324);
        for (const frame of [oldD, d]) feet.push(crop(frame.canvas, cx - 62, cy - 55, 124, 86));
      }
      grid(
        'compare-shoes',
        feet,
        ['2.4 · 第一只脚', 'R13 · 第一只脚', '2.4 · 第二只脚', 'R13 · 第二只脚'],
        372,
        258
      );
    }
  } else {
    const fit = estimate(pose, 864, 648);
    require(fit, 'no face');
    const choice = { family: 'LOOP', tint: '#704124' } as any;
    const flat = canvas(),
      now = canvas();
    if (previous)
      previous.frame(flat.getContext('2d'), previous.estimate(pose, 864, 648), choice.tint, true, 'M');
    else drawFit(flat.getContext('2d')!, fit!, choice.tint, true, 'M');
    const eye = eyewearLayer();
    layers.push(eye);
    eye.draw(now.getContext('2d')!, fit!, choice, 'M');
    chartProbe('glasses', 'Eyewear', (ctx, prod) => eye.draw(ctx, fit!, { ...prod, ...choice }, 'same'));
    const pre = pixels(now);
    occ.restore(now.getContext('2d')!, null, mask, pose, 'eyewear');
    overlap = compare(pre, pixels(now));
    changed = compare(pixels(flat), pixels(now));
    require(changed > 1000 && count(now) > 500, 'glasses missing');
    for (const display of [flat, now]) create(false).drawImage(display, 0, 0);
    if (previous) baseline = { glasses: changed };
    if (expected)
      grid(
        'glasses',
        frames,
        previous ? ['2.4 · 平面镜架', 'R13 · 三维镜架 · M'] : ['平面镜架', '三维镜架 · M'],
        520,
        390
      );
  }
  for (const x of layers) x.close();
  occ.close();
  return {
    kind,
    env: env && { light: env.light, width: env.width },
    mask: !!mask,
    histogram,
    baseline,
    footwear,
    chartCoverage,
    poseModel: result.poseModel,
    poseDevice: result.poseDevice,
    layerDevice: result.layerDevice,
    changed,
    overlap,
    costs,
    availableFrames,
    firstMaskMs,
    tracking,
  };
}
