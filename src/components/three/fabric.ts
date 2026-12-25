import * as T from 'three';

// A tileable normal map, derived from the height difference between warp and
// weft. All pigments still come from the SKU. One tile belongs to one material.
export function weave(surface: 'shell' | 'knit' | 'leather' | 'twill', scale = 1) {
  const n = 128,
    tau = (2 * Math.PI) / n;
  const rgba = new Uint8Array(n * n * 4);
  const height = (x: number, y: number) => {
    const a = x * tau,
      b = y * tau;
    if (surface === 'leather')
      return (
        0.24 * Math.sin(7 * a + 3 * Math.sin(5 * b)) +
        0.114 * Math.sin(31 * a + 16 * b + Math.cos(13 * a - 5 * b)) +
        0.06 * Math.cos(29 * a - 36 * b)
      );
    if (surface === 'knit')
      return 0.35 * Math.sin(18 * a + 1.48 * Math.sin(13 * b)) + 0.239 * Math.sin(26 * b) * Math.cos(9 * a);
    if (surface === 'twill')
      return 0.28 * Math.sin(14 * a - 24 * b) + 0.132 * Math.cos(23 * b + 3 * Math.cos(a * 12));
    return 0.19 * Math.cos(24 * b) + 0.16 * Math.sin(24 * a) * Math.sin(12 * b);
  };
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const dx = height(x - 1, y) - height(x + 1, y),
        dy = height(x, y - 1) - height(x, y + 1);
      const k = 127 / Math.hypot(dx, dy, 1);
      const i = (y * n + x) * 4;
      rgba[i] = 128 + dx * k;
      rgba[i + 1] = 128 + dy * k;
      rgba[i + 2] = 128 + k;
      rgba[i + 3] = 255;
    }
  const normalMap = new T.DataTexture(rgba, n, n);
  normalMap.wrapS = normalMap.wrapT = T.RepeatWrapping;
  normalMap.repeat.set(5.5 * scale, 3 * scale);
  normalMap.generateMipmaps = true;
  normalMap.minFilter = T.LinearMipmapLinearFilter;
  normalMap.magFilter = T.LinearFilter;
  normalMap.anisotropy = 4;
  normalMap.needsUpdate = true;
  const strength = surface === 'shell' ? 0.19 : surface === 'leather' ? 0.32 : 0.43;
  return { normalMap, normalScale: new T.Vector2(strength, strength) };
}

// Bake local occlusion into a closed panel once, in linear colour space.
// Neighbouring points above the tangent plane shade a valley. Convex
// crests keep their SKU colour. Scene lights still determine highlights.
export function shadePanel(panel: T.BufferGeometry, around: number, height: number) {
  const p = panel.getAttribute('position'), n = panel.getAttribute('normal');
  const shade = new T.BufferAttribute(new Float32Array(p.count * 3), 3);
  const stride = around + 1;
  const offset = new T.Vector3(), point = new T.Vector3(), normal = new T.Vector3();
  const blocked = (k: number) => {
    offset.fromBufferAttribute(p, k).sub(point).normalize();
    return Math.max(0, offset.dot(normal));
  };
  for (let row = 0; row <= height; row++) {
    const start = row * stride;
    // Weld the lighting normals at the duplicated UV seam.
    normal.fromBufferAttribute(n, start).add(offset.fromBufferAttribute(n, start + around)).normalize();
    n.setXYZ(start, normal.x, normal.y, normal.z);
    n.setXYZ(start + around, normal.x, normal.y, normal.z);
    const v = row / height;
    const armhole = Math.exp(-(((v - 0.72) / 0.15) ** 2));
    for (let i = 0; i < around; i++) {
      const k = start + i;
      point.fromBufferAttribute(p, k);
      normal.fromBufferAttribute(n, k);
      const across = blocked(i ? k - 1 : start + around - 1) + blocked(k + 1);
      const along = (row ? blocked(k - stride) : 0) + (row < height ? blocked(k + stride) : 0);
      const contact = armhole * Math.sin((2 * Math.PI * i) / around) ** 6;
      const value = Math.max(0.5, 1 - 0.33 * (across + along) - 0.21 * contact);
      shade.setXYZ(k, value, value, value);
    }
    shade.copyAt(start + around, shade, start);
  }
  panel.setAttribute('color', shade);
}
