import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as T from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Minus, Plus, RotateCcw } from 'lucide-react';

type Vec = [number, number, number];
export type Pin = { at: Vec; text: string; id: string; active?: boolean; disabled?: boolean };
export type Layout = {
  eye: Vec;
  target: Vec;
  width: number;
  height: number;
  background: string;
  minPolar?: number;
  maxPolar?: number;
  pins?: Pin[];
};
export type Build = (group: T.Group) => Layout;
interface Props {
  english?: boolean;
  build: Build;
  label: string;
  onPick?: (id: string) => void;
  fallback: ReactNode;
  height?: string;
  compactToolbar?: boolean;
  children?: ReactNode;
}

export function box(parent: T.Object3D, scale: Vec, center: Vec, color: string, options: T.MeshStandardMaterialParameters = {}) {
  const m = new T.Mesh(new T.BoxGeometry(...scale), new T.MeshStandardMaterial({ color, roughness: 0.7, ...options }));
  m.position.set(...center);
  m.receiveShadow = true;
  m.castShadow = true;
  parent.add(m);
  return m;
}

export function cylinder(parent: T.Object3D, radius: number, height: number, center: Vec, color: string, top = radius) {
  const m = new T.Mesh(new T.CylinderGeometry(top, radius, height, 36), new T.MeshStandardMaterial({ color }));
  m.position.set(...center);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

export function line(parent: T.Object3D, from: Vec, to: Vec, r: number, color: string, glow = false) {
  const start = new T.Vector3(...from), end = new T.Vector3(...to);
  const vector = end.clone().sub(start);
  const material = glow ? new T.MeshBasicMaterial({ color }) : new T.MeshStandardMaterial({ color });
  const m = new T.Mesh(new T.CylinderGeometry(r, r, vector.length(), 16), material);
  m.position.copy(start.clone().lerp(end, 0.5));
  m.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), vector.normalize());
  parent.add(m);
  return m;
}

export function disposeScene(root: T.Object3D) {
  const seen = new Set<T.Material>();
  const textures = new Set<T.Texture>();
  root.traverse(obj => {
    if (obj instanceof T.Mesh || obj instanceof T.Line) {
      obj.geometry.dispose();
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      materials.forEach(m => {
        if (!seen.has(m)) {
          seen.add(m);
          for (const val of Object.values(m)) {
            // Shell and facing materials can share a weave texture.
            if (val instanceof T.Texture && !textures.has(val)) {
              textures.add(val);
              val.dispose();
            }
          }
          m.dispose();
        }
      });
    }
    if (obj instanceof T.DirectionalLight) obj.shadow.dispose();
  });
}

// A still scene renders only on input or resize. No GPU loop while idle.
export function Stage({ english, build, label, onPick, fallback, height = 'h-[324px]', compactToolbar = false, children }: Props) {
  const [failed, setFailed] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const context = useRef<T.WebGLRenderer>();
  const actions = useRef<{ reset: () => void; zoom: (factor: number) => void }>();
  const pick = useRef(onPick);
  pick.current = onPick;
  // Keep one GL context per mounted stage. A route update or new material
  // only replaces the scene. Recreating Chrome's WebGL device here used to
  // stall the main thread during an incoming speech response.
  useEffect(() => {
    if (failed || !root.current) return;
    let renderer: T.WebGLRenderer;
    try {
      renderer = new T.WebGLRenderer({ antialias: true, powerPreference: 'low-power', alpha: false });
    } catch { setFailed(true); return; }
    context.current = renderer;
    root.current.appendChild(renderer.domElement);
    return () => {
      context.current = undefined;
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [failed]);
  useEffect(() => {
    if (failed || !root.current || !context.current) return;
    const holder = root.current;
    const renderer = context.current;
    const scene = new T.Scene();
    const group = new T.Group();
    scene.add(group);
    const layout = build(group);
    const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.01, 1200);
    camera.position.set(...layout.eye);
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    renderer.setClearColor(layout.background);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFShadowMap;
    const canvas = renderer.domElement;
    canvas.className = 'block h-full w-full touch-none outline-none';
    canvas.setAttribute('aria-label', label);
    canvas.tabIndex = 0;
    const hemisphere = new T.HemisphereLight(0xffffff, 0xc8d7ea, 1.95);
    const sun = new T.DirectionalLight(0xfff3dc, 2.0);
    const target = new T.Vector3(...layout.target);
    const span = Math.max(layout.width, layout.height);
    sun.position.copy(target).add(new T.Vector3(-0.6, 1.3, 0.6).multiplyScalar(span));
    sun.target.position.copy(target);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.normalBias = span * 0.0008;
    Object.assign(sun.shadow.camera, { left: -span, right: span, top: span, bottom: -span, near: 0.01, far: 5 * span });
    sun.shadow.camera.updateProjectionMatrix();
    scene.add(hemisphere, sun, sun.target);
    const fill = new T.DirectionalLight(0xc5e3ff, 0.7);
    fill.position.set(1, 0.6, -1);
    scene.add(fill);
    const controls = new OrbitControls(camera, canvas);
    controls.target.copy(target);
    controls.enablePan = false;
    controls.minPolarAngle = layout.minPolar ?? 0.26;
    controls.maxPolarAngle = layout.maxPolar ?? Math.PI / 2 - 0.04;
    controls.minZoom = 0.63;
    controls.maxZoom = 2.65;
    controls.enableDamping = false;
    controls.update();
    controls.saveState();

    const pins = (layout.pins || []).map(pin => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = pin.text;
      btn.disabled = !!pin.disabled;
      btn.className = 'scene-pin' + (pin.active ? ' scene-active' : '');
      btn.onclick = () => pick.current?.(pin.id);
      holder.appendChild(btn);
      return { btn, at: new T.Vector3(...pin.at) };
    });

    let disposed = false;
    function render() {
      if (disposed) return;
      renderer.render(scene, camera);
      for (const { btn, at } of pins) {
        const projected = at.clone().project(camera);
        btn.style.left = (projected.x + 1) * 50 + '%';
        btn.style.top = (1 - projected.y) * 50 + '%';
      }
    }
    function size() {
      const w = holder.clientWidth || 320, h = holder.clientHeight || 300;
      const aspect = w / h;
      const y = Math.max(layout.height, layout.width / aspect) / 2;
      Object.assign(camera, { left: -y * aspect, right: y * aspect, bottom: -y, top: y });
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      render();
    }
    function zoom(factor: number) {
      camera.zoom = T.MathUtils.clamp(camera.zoom * factor, controls.minZoom, controls.maxZoom);
      camera.updateProjectionMatrix();
      render();
    }
    function reset() { controls.reset(); render(); }
    function key(e: KeyboardEvent) {
      if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
        camera.position.sub(target).applyAxisAngle(new T.Vector3(0, 1, 0), e.key === 'ArrowLeft' ? -0.18 : 0.18).add(target);
        controls.update();
        render();
      }
    }
    function lost(e: Event) { e.preventDefault(); setFailed(true); }
    actions.current = { reset, zoom };
    const observer = new ResizeObserver(size);
    observer.observe(holder);
    controls.addEventListener('change', render);
    canvas.addEventListener('webglcontextlost', lost);
    canvas.addEventListener('keydown', key);
    size();
    return () => {
      disposed = true;
      observer.disconnect();
      controls.removeEventListener('change', render);
      controls.dispose();
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('keydown', key);
      for (const { btn } of pins) btn.remove();
      disposeScene(scene);
      renderer.renderLists.dispose();
      actions.current = undefined;
    };
  }, [build, label, failed]);

  if (failed) return <div>{fallback}</div>;
  return <div className={'relative isolate overflow-hidden rounded-2xl bg-slate-100 ' + height}>
    <div className={compactToolbar ? 'absolute inset-0 @max-[420px]:top-12' : 'absolute inset-0'} ref={root} />
    <div className={'absolute bottom-3 right-3 flex rounded-xl bg-white/95 p-1 text-slate-800 shadow-sm ring-1 ring-slate-200' +
      (compactToolbar ? ' @max-[420px]:bottom-auto @max-[420px]:right-2 @max-[420px]:top-1.5' : '')}>
      <button type="button" className="rounded-lg p-2 hover:bg-slate-100" aria-label={english ? 'Zoom out' : '缩小'} onClick={() => actions.current?.zoom(0.86)}><Minus size={15} /></button>
      <button type="button" className="rounded-lg p-2 hover:bg-slate-100" aria-label={english ? 'Zoom in' : '放大'} onClick={() => actions.current?.zoom(1.16)}><Plus size={15} /></button>
      <button type="button" className="rounded-lg p-2 hover:bg-slate-100" aria-label={english ? 'Reset view' : '还原视角'} onClick={() => actions.current?.reset()}><RotateCcw size={15} /></button>
    </div>
    {children}
  </div>;
}
