import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { LayerMask } from './visionClient';

type Joint = NormalizedLandmark;
type Part = {
  ax: number;
  ay: number;
  dx: number;
  dy: number;
  length2: number;
  radius: number;
  fromElbow?: boolean;
};
type Cut = 'coat' | 'jersey' | 'eyewear';

function visible(p?: Joint): p is Joint {
  return (
    !!p &&
    Number.isFinite(p.x + p.y + p.z + p.visibility) &&
    p.visibility > 0.42 &&
    p.x > 0 &&
    p.x < 1 &&
    p.y > 0 &&
    p.y < 1
  );
}

// The mask distinguishes bare skin from clothing but has no depth. At each
// wrist the pose model must independently put that hand in front of the chest.
// Hand geometry stays in unmirrored input coordinates until final composition.
export function foregroundArms(points: Joint[], width: number, height: number, short: boolean) {
  const parts: Part[] = [];
  const [a, b] = [points[11], points[12]];
  if (!visible(a) || !visible(b)) return parts;
  const span = Math.hypot((a.x - b.x) * width, (a.y - b.y) * height);
  if (span < width * 0.05 || span > width * 0.92) return parts;
  const add = (start: Joint, end: Joint, scale: number, fromElbow = false) => {
    const dx = (end.x - start.x) * width,
      dy = (end.y - start.y) * height;
    if (Math.hypot(dx, dy) > span * 1.55) return;
    parts.push({
      ax: start.x * width,
      ay: start.y * height,
      dx,
      dy,
      length2: Math.max(1, dx * dx + dy * dy),
      radius: scale * span,
      fromElbow,
    });
  };
  const inFront = (p: Joint) => {
    const along = Math.max(0, Math.min(1, (p.x - a.x) / (b.x - a.x || 1)));
    const chestDepth = a.z + (b.z - a.z) * along;
    return p.z < chestDepth - (0.045 * span) / width;
  };
  for (const i of [0, 1]) {
    const wrist = points[15 + i],
      elbow = points[13 + i];
    if (!visible(wrist) || !inFront(wrist)) continue;
    if (short && visible(elbow)) {
      const from = inFront(elbow)
        ? elbow
        : { ...elbow, x: (elbow.x + wrist.x) / 2, y: (elbow.y + wrist.y) / 2 };
      add(from, wrist, 0.15);
      // Bridge the visible elbow to the end of a short sleeve. The colour
      // reference stays at the elbow so that a pre-existing sleeve does
      // not get copied back onto the virtual one.
      if (inFront(elbow)) {
        const shoulder = points[11 + i];
        const cuff = {
          ...elbow,
          x: elbow.x + (shoulder.x - elbow.x) * 0.42,
          y: elbow.y + (shoulder.y - elbow.y) * 0.42,
        };
        add(elbow, cuff, 0.151, true);
      }
    }
    for (const j of [17, 19, 21]) {
      const tip = points[j + i];
      if (
        visible(tip) &&
        inFront(tip) &&
        Math.hypot((wrist.x - tip.x) * width, (wrist.y - tip.y) * height) < span * 0.51
      )
        add(wrist, tip, 0.134);
    }
    add(wrist, wrist, 0.097);
  }
  return parts;
}

export function visiblePart(x: number, y: number, parts: Part[]) {
  for (const p of parts) {
    const dx = x - p.ax,
      dy = y - p.ay;
    const t = Math.max(0, Math.min(1, (p.dx * dx + p.dy * dy) / p.length2));
    if ((dx - t * p.dx) ** 2 + (dy - t * p.dy) ** 2 <= p.radius ** 2) return true;
  }
  return false;
}

// The lining and the arm matte must sample the same region in pose space,
// even when they work at different image resolutions.
export function torsoPanel(pose: Joint[], w: number, h: number) {
  const [a, b, c, d] = [pose[11], pose[12], pose[23], pose[24]];
  if (![a, b, c, d].every(p => visible(p) && p.visibility >= 0.6)) return;
  const x0 = ((a.x + b.x) * w) / 2, y0 = ((a.y + b.y) * h) / 2;
  const vx = ((c.x + d.x) * w) / 2 - x0, vy = ((c.y + d.y) * h) / 2 - y0;
  const sx = (b.x - a.x) * w, sy = (b.y - a.y) * h;
  const area = sx * vy - sy * vx;
  const span = Math.hypot(sx, sy);
  if (span < 22 || vy < 28 || Math.abs(area) < span * vy * 0.56) return;
  const at = (u: number, v: number) => {
    const x = Math.round(x0 + sx * u + vx * v), y = Math.round(y0 + sy * u + vy * v);
    return x < 0 || x >= w || y < 0 || y >= h ? -1 : y * w + x;
  };
  const chest: number[] = [];
  for (let i = -3; i <= 3; i++)
    for (let j = 2; j <= 7; j++) {
      const k = at(i * 0.088, j * 0.11);
      if (k >= 0) chest.push(k);
    }
  // A solid wall in the same colour is poor evidence of a shirt.
  const distinct = (matches: (k: number) => boolean) => {
    let seen = 0, common = 0;
    for (const side of [-1, 1])
      for (let i = 0; i <= 7; i++) {
        const k = at(side * 1.03, i / 9);
        if (k < 0) continue;
        seen++;
        if (matches(k * 4)) common++;
      }
    return seen >= 6 && common <= seen * 0.18;
  };
  return { a, b, x0, y0, sx, sy, vx, vy, span, area, chest, distinct };
}

// A projected finger or elbow can fall on the old top. Ignore only strong
// fabric matches in this frame. Positive hair, face and hand labels win.
function shirtMatch(view: ImageData, points: Joint[], parts: Part[]) {
  const { data, width: w, height: h } = view;
  const panel = torsoPanel(points, w, h);
  if (!panel) return;
  const offsets = panel.chest.filter(k => !visiblePart(k % w, Math.floor(k / w), parts)).map(k => 4 * k);
  if (offsets.length < 14) return;
  const median = (i: number) =>
    offsets.map(k => data[k + i]).sort((a, b) => a - b)[Math.floor(offsets.length / 2)];
  const red = median(0), green = median(1), blue = median(2);
  const chroma = Math.max(red, green, blue) - Math.min(red, green, blue);
  if (chroma < 110) return;
  const matches = (k: number) => {
    const r = data[k], g = data[k + 1], b = data[k + 2];
    const spread = Math.max(r, g, b) - Math.min(r, g, b);
    if (spread < Math.max(96, chroma * 0.58)) return false;
    const dr = r / spread - red / chroma, dg = g / spread - green / chroma, db = b / spread - blue / chroma;
    return Math.max(dr, dg, db) - Math.min(dr, dg, db) < 0.16;
  };
  if (offsets.filter(matches).length < offsets.length * 0.61 || !panel.distinct(matches)) return;
  return matches;
}

// Estimate a narrow foreground strip around each arm from *this* frame.
// The reference is sampled at the nearest point of the same projected
// limb, never from a stored face, a skin-colour palette or a previous
// visitor. Attenuate at strong image edges before feathering. This keeps
// a moving forearm in front even when the semantic worker is still busy.
function currentEdges(view: ImageData, alpha: ImageData, parts: Part[], shirt?: (k: number) => boolean) {
  const { width: w, height: h, data } = view;
  const matte = alpha.data;
  function index(x: number, y: number) {
    return (
      (Math.max(0, Math.min(h - 1, Math.round(y))) * w + Math.max(0, Math.min(w - 1, Math.round(x)))) * 4
    );
  }
  for (const { ax, ay, dx, dy, radius, length2, fromElbow } of parts) {
    const r = radius * (shirt && length2 > radius * radius * 5 ? 1.23 : 1.15);
    if (r < 1.5) continue;
    // If the entire projected limb has the same hue as the torso, keep
    // the pose-based foreground. A matching glove can look like fabric.
    const uniform = (x: number, y: number) => shirt && shirt(index(x, y)) &&
      shirt(index(x - radius, y)) && shirt(index(x + radius, y)) &&
      shirt(index(x, y - radius)) && shirt(index(x, y + radius));
    const garment = uniform(ax, ay) && uniform(ax + dx, ay + dy) ? undefined : shirt;
    const x0 = Math.max(0, Math.floor(ax + Math.min(0, dx) - r)),
      x1 = Math.min(w - 1, Math.ceil(ax + Math.max(0, dx) + r));
    const y0 = Math.max(0, Math.floor(ay + Math.min(0, dy) - r)),
      y1 = Math.min(h - 1, Math.ceil(ay + Math.max(0, dy) + r));
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const k = (y * w + x) * 4;
        if (matte[k + 3] === 255) continue;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length2));
        const cx = ax + t * dx,
          cy = ay + t * dy;
        const distance = ((x - cx) ** 2 + (y - cy) ** 2) / (r * r);
        if (distance > 1) continue;
        if (garment?.(k)) continue;
        const j = fromElbow ? index(ax, ay) : index(cx, cy);
        const red = data[k] - data[j],
          green = data[k + 1] - data[j + 1],
          blue = data[k + 2] - data[j + 2];
        const light = Math.abs((red + green * 2 + blue) * 0.25);
        const chroma = Math.max(red, green, blue) - Math.min(red, green, blue);
        const affinity = Math.max(0, Math.min(1, (57 - chroma) / 32, (100 - light) / 42));
        // With a distinct torso reference the contour can stay firm a little closer to the hand edge.
        const strength = Math.min(1, (1 - distance) * (garment ? 6 : 4), garment ? affinity * 1.28 : affinity);
        matte[k + 3] = Math.max(matte[k + 3], Math.round(255 * strength));
      }
  }
}

// Between semantic frames, protect the jaw when a high collar passes
// underneath a turning face. Require consistent, visible head landmarks
// in this frame. All distances are in unmirrored image pixels.
function coverJaw(alpha: ImageData, points: Joint[], shirt?: (k: number) => boolean) {
  const [nose, l, r, left, right, a, b] = [0, 7, 8, 9, 10, 11, 12].map(i => points[i]);
  if (![nose, l, r, left, right, a, b].every(p => visible(p) && p.visibility > 0.68)) return;
  const { width: w, height: h, data } = alpha;
  const dx = (r.x - l.x) * w, dy = (r.y - l.y) * h;
  const span = Math.hypot((b.x - a.x) * w, (b.y - a.y) * h);
  const ears = Math.hypot(dx, dy);
  if (span < 20 || span > w * 0.9 || ears < span * 0.24 || ears > span * 0.76 || Math.abs(dy) > ears * 0.58) return;
  const ux = Math.abs(dx) / ears, uy = Math.sign(dx) * dy / ears;
  const cx = (l.x + r.x) * w * 0.5, cy = (l.y + r.y) * h * 0.5;
  const mx = (left.x + right.x) * w * 0.5 - cx, my = (left.y + right.y) * h * 0.5 - cy;
  const down = my * ux - mx * uy;
  if (Math.hypot(nose.x * w - cx, nose.y * h - cy) > span * 0.4 ||
      Math.abs(mx * ux + my * uy) > span * 0.39 || down < span * 0.08 || down > span * 0.34 ||
      (a.y + b.y) * h * 0.5 - cy < 0.27 * span) return;
  const rx = span * 0.44, ry = Math.min(span * 0.42, down + span * 0.19);
  const x0 = Math.max(0, Math.floor(cx - rx)), x1 = Math.min(w - 1, Math.ceil(cx + rx));
  const y0 = Math.max(0, Math.floor(cy - rx)), y1 = Math.min(h - 1, Math.ceil(cy + rx));
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const du = ((x - cx) * ux + (y - cy) * uy) / rx;
      const dv = ((y - cy) * ux - (x - cx) * uy) / ry;
      const coverage = (1 - du * du - dv * dv) * 6;
      if (coverage <= 0) continue;
      const j = 4 * (y * w + x) + 3;
      // A conservative jaw ellipse can reach the shoulder during a lean.
      // Only exclude a contiguous patch of the current shirt below the
      // mouth. An actual face or hair mask always takes priority.
      if (shirt && dv * ry > down + span * 0.044 && y + 1 < h && x && x + 1 < w &&
          shirt(j - 3) && shirt(j - 3 + 4 * w) && (shirt(j - 7) || shirt(j + 1))) continue;
      data[j] = Math.max(data[j], 255 * coverage);
    }
  return true;
}

// Restore solid foreground only inside a continuous patch. An isolated
// skin label on a sleeve or an abrupt colour edge keeps the soft matte.
// Compare each pixel with its own neighbours, independent of skin tone.
function continuousPatch(view: ImageData, labels: Uint8Array, i: number) {
  const { width, data } = view;
  const x = i % width;
  if (x === 0 || x === width - 1 || i < width || i >= labels.length - width) return false;
  const near = (j: number) => {
    if (labels[j] !== 2) return false;
    const r = data[4 * i] - data[4 * j];
    const g = data[4 * i + 1] - data[4 * j + 1];
    const b = data[4 * i + 2] - data[4 * j + 2];
    return Math.max(r, g, b) - Math.min(r, g, b) <= 32 && Math.abs(r + 2 * g + b) <= 210;
  };
  const west = near(i - 1), east = near(i + 1), north = near(i - width), south = near(i + width);
  if (Number(west) + Number(east) + Number(north) + Number(south) >= 3) return true;
  // A slanted forearm may meet just two sides of the pixel. Require a
  // solid 2 × 2 patch on the inside of that corner, never a thin line.
  return (north && ((west && near(i - width - 1)) || (east && near(i - width + 1)))) ||
    (south && ((west && near(i + width - 1)) || (east && near(i + width + 1))));
}

export function createOcclusion() {
  const tile = document.createElement('canvas'),
    tmp = document.createElement('canvas');
  const mask = tile.getContext('2d', { willReadFrequently: true })!,
    layer = tmp.getContext('2d')!;
  function restore(
    ctx: CanvasRenderingContext2D,
    source: HTMLCanvasElement | null,
    segmentation: LayerMask | undefined,
    points: Joint[],
    cut: Cut
  ) {
    const face = cut === 'eyewear';
    if (!segmentation && (face || !source)) return false;
    const w = ctx.canvas.width,
      h = ctx.canvas.height;
    const zoom = Math.min(1, 432 / Math.max(w, h));
    const width = segmentation?.width ?? Math.round(w * zoom);
    const height = segmentation?.height ?? Math.round(h * zoom);
    const pixels = segmentation?.pixels;
    if ((pixels && width * height !== pixels.length) || !width || !height || width * height > 1920 * 1080)
      return false;
    if (tile.width !== width || tile.height !== height) {
      tile.width = width;
      tile.height = height;
    }
    const parts = face ? [] : foregroundArms(points, width, height, cut === 'jersey');
    const data = mask.createImageData(width, height);
    if (pixels)
      for (let i = 0; i < pixels.length; i++) {
        const value = pixels[i];
        // Hair in front of the collar or frame. Preserve the face above the
        // shirt; never erase glasses just because a lens is in front of skin.
        if (
          value === 1 ||
          (value === 3 && !face) ||
          (value === 2 && (face || visiblePart(i % width, Math.floor(i / width), parts)))
        ) {
          data.data[4 * i + 3] = 255;
        }
      }
    try {
      let view: ImageData | undefined;
      if (source && !face && (!segmentation || parts.length)) {
        mask.drawImage(source, 0, 0, width, height);
        view = mask.getImageData(0, 0, width, height);
        const shirt = shirtMatch(view, points, parts);
        if (!segmentation && !coverJaw(data, points, shirt) && !parts.length) return false;
        if (parts.length) currentEdges(view, data, parts, shirt);
      }
      mask.putImageData(data, 0, 0);
      if (face) {
        ctx.save();
        ctx.globalCompositeOperation = 'destination-out';
        ctx.filter = 'blur(1px)';
        ctx.drawImage(tile, 0, 0, w, h);
        ctx.restore();
      } else if (source) {
        if (tmp.width !== w || tmp.height !== h) {
          tmp.width = w;
          tmp.height = h;
        }
        layer.save();
        try {
          layer.filter = 'blur(1px)';
          layer.drawImage(tile, 0, 0, w, h);
          layer.filter = 'none';
          // Leave a soft outer edge without transmitting a bright print
          // through the centre of a moving forearm between model masks.
          if (!pixels && parts.length) layer.drawImage(tile, 0, 0, w, h);
          // Keep the soft transition outside the subject. Inside a
          // confirmed foreground cell, bilinear upsampling can let a
          // bright sleeve or collar shine through skin and hair.
          if (pixels) {
            for (let i = 0; i < pixels.length; i++) {
              if (pixels[i] === 1 || pixels[i] === 3) continue;
              const hand = view && data.data[4 * i + 3] === 255 &&
                visiblePart(i % width, Math.floor(i / width), parts) &&
                pixels[i] === 2 && continuousPatch(view, pixels, i);
              if (!hand) data.data[4 * i + 3] = 0;
            }
            mask.putImageData(data, 0, 0);
            layer.drawImage(tile, 0, 0, w, h);
            if (w > width || h > height) {
              layer.imageSmoothingEnabled = false;
              layer.drawImage(tile, 0, 0, w, h);
              layer.imageSmoothingEnabled = true;
            }
          }
          layer.globalCompositeOperation = 'source-in';
          layer.drawImage(source, 0, 0, w, h);
        } finally {
          layer.restore();
        }
        ctx.save();
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(tmp, 0, 0);
        ctx.restore();
      }
      return !!segmentation;
    } finally {
      // No previous person's mask or unmirrored camera copy survives the draw.
      layer.clearRect(0, 0, tmp.width, tmp.height);
      mask.clearRect(0, 0, width, height);
    }
  }
  return {
    restore,
    close: () => {
      tile.width = tile.height = tmp.width = tmp.height = 1;
    },
  };
}
