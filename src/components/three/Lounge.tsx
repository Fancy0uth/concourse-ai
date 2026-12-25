import { useMemo } from 'react';
import * as T from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { Stage, box, line, cylinder, type Build, type Pin } from './Stage';
import type { Room } from '../../lib/space';

function cushion(parent: T.Object3D, at: [number, number, number], size: [number, number, number], radius: number, color: string) {
  const m = new T.Mesh(new RoundedBoxGeometry(...size, 4, radius), new T.MeshStandardMaterial({ color, roughness: 1 }));
  m.position.set(...at);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

export default function Lounge({ room, onPick }: { room: Room; onPick: (id: string) => void }) {
  const build = useMemo<Build>(() => root => {
    const wall = room.night ? '#5d6a73' : '#e6dac1';
    const oak = '#a26c46';
    const shade = room.material?.lamp || (room.night ? '#ffd78c' : room.lamp === '深灰' ? '#4b5664' : '#f3deab');
    box(root, [7, 0.22, 5], [0, -0.16, 0], '#bd9465');
    for (let i = 0; i < 19; i++) {
      box(root, [6.97, 0.08, 0.256], [0, -0.04, -2.37 + i * 0.263], ['#ddb884', '#d9b381', '#e0bb8e'][i % 3]);
    }
    box(root, [7, 3.32, 0.13], [0, 1.65, -2.46], wall);
    box(root, [0.12, 3.32, 4.95], [-3.44, 1.65, 0], wall);
    box(root, [6.92, 0.16, 0.12], [0, 0.08, -2.36], oak);
    for (let i = 0; i < 18; i++) {
      box(root, [0.06, 3.24, 0.055], [1.3 + i * 0.118, 1.62, -2.372], '#ae7c55');
    }
    // Picture window with wood reveals, sill and a distant skyline.
    box(root, [3.66, 2.32, 0.08], [-1.08, 1.76, -2.32], room.night ? '#243858' : '#9bc7d8');
    for (let i = 0; i < 14; i++) {
      const h = 0.18 + Math.sin(i * 12 + 0.4) ** 2 * 0.43;
      box(root, [0.26, h, 0.06], [-2.77 + i * 0.26, 0.62 + h / 2, -2.255], room.night ? '#142140' : '#6995a4');
    }
    const sun = cylinder(root, 0.2, 0.03, [-0.53, 2.43, -2.23], room.night ? '#f9f6de' : '#ffedc3');
    sun.rotation.x = Math.PI / 2;
    for (let i = 0; i < 4; i++) box(root, [0.057, 2.42, 0.16], [-2.92 + i * 1.22, 1.76, -2.21], '#f8eed6');
    for (const y of [0.59, 2.94]) box(root, [3.81, 0.074, 0.26], [-1.09, y, -2.21], '#f8eed6');
    const rug = cylinder(root, 1.98, 0.055, [0, 0.03, 0.26], '#b27d54');
    rug.scale.z = 0.74;
    const inside = cylinder(root, 1.88, 0.026, [0, 0.064, 0.26], '#efe3c8');
    inside.scale.z = 0.74;
    const seat = new T.Group();
    seat.position.set(-0.66 + room.offset, 0.10, -0.24);
    seat.rotation.y = Math.PI / 7;
    root.add(seat);
    const fabric = room.material?.chair || (room.chair === '松石绿' ? '#196d63' : room.chair === '焦糖棕' ? '#b96334' : '#eee5cd');
    cushion(seat, [0, 0.46, 0], [1.62, 0.43, 1.48], 0.18, fabric);
    const back = cushion(seat, [0, 1.03, -0.52], [1.68, 1.48, 0.48], 0.21, fabric);
    back.rotation.x = -0.16;
    for (const dir of [-1, 1]) {
      for (const z of [-0.5, 0.52]) {
        line(seat, [dir * 0.79, 0, z + 0.07], [dir * 0.75, 0.97, z], 0.052, oak);
      }
      cushion(seat, [dir * 0.76, 0.98, 0.055], [0.19, 0.1, 1.34], 0.045, oak);
    }
    cushion(seat, [0, 0.89, -0.13], [1.24, 0.48, 0.28], 0.14, '#f0d095').rotation.x = -0.19;

    const wood = room.material?.table || (room.table === '橡木' ? '#ba7745' : '#704028');
    for (const y of [0.34, 0.94]) cylinder(root, 0.69, 0.076, [1.19, y, 0.65], wood);
    for (let i = 0; i < 3; i++) {
      const x = 1.19 + Math.cos(i * Math.PI * 2 / 3) * 0.48, z = 0.65 + Math.sin(i * Math.PI * 2 / 3) * 0.48;
      cylinder(root, 0.046, 0.84, [x, 0.5, z], wood);
    }
    box(root, [0.45, 0.05, 0.29], [1.38, 1.004, 0.66], '#516b76').rotation.y = -0.35;
    cylinder(root, 0.12, 0.22, [0.99, 1.09, 0.62], '#faf5db');
    cylinder(root, 0.095, 0.015, [0.99, 1.21, 0.62], '#673623');

    cylinder(root, 0.39, 0.06, [1.95, 0.06, -1.24], '#473d2d');
    cylinder(root, 0.033, 2.36, [1.95, 1.24, -1.24], '#886234');
    const lamp = cylinder(root, 0.5, 0.59, [1.95, 2.23, -1.24], shade, 0.32);
    if (room.night) {
      lamp.material.emissive = new T.Color('#c36d21');
      const light = new T.PointLight(0xffbd6f, 6, 4);
      light.position.set(1.95, 1.84, -1.24);
      root.add(light);
    }
    cylinder(root, 0.26, 0.62, [-2.53, 0.33, 0.32], '#b56f49', 0.36);
    for (let i = 0; i < 13; i++) {
      const h = 0.42 + i % 4 * 0.18, a = i * 2.39;
      const leaf = new T.Mesh(new T.SphereGeometry(1, 10, 10),
        new T.MeshStandardMaterial({ color: ['#488563', '#326449', '#608b55'][i % 3] }));
      leaf.scale.set(0.135, h * 0.56, 0.064);
      leaf.rotation.set(0.15, a, 0.66);
      leaf.position.set(-2.53 - Math.cos(a) * 0.26, 0.72 + h / 2, 0.32 + Math.sin(a) * 0.26);
      root.add(leaf);
    }
    const pins: Pin[] = [
      { at: [-0.66 + room.offset, 1.88, -0.24], id: 'chair', text: '休闲椅' },
      { at: [1.95, 2.6, -1.24], id: 'lamp', text: '落地灯' },
      { at: [1.19, 1.28, 0.65], id: 'table', text: '边几' },
    ].map(p => ({ ...p, at: p.at as [number, number, number], active: p.id === room.focus }));
    return { eye: [4.4, 7.2, 11.2], target: [0, 1.27, 0], width: 8.9, height: 7.1,
      background: room.night ? '#293745' : '#e8e9e3', pins };
  }, [room]);
  return <Stage build={build} label="三维休息室" onPick={onPick} fallback={<p className="rounded-xl bg-amber-50 p-3 text-sm">当前浏览器无法加载 3D，仍可调整组合并查看商品。</p>} />;
}
