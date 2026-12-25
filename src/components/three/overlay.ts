import * as T from 'three';
import { garmentLining, type ClothFrame } from '../../lib/garmentLining';
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { InventoryItem } from '../../types';

import type { Lighting } from '../../lib/sceneFit';
export type Appearance = { light?: Lighting; width?: number; frame?: Omit<ClothFrame, 'pose'> };
export type Overlay = {
  draw(
    ctx: CanvasRenderingContext2D,
    pose: NormalizedLandmark[],
    product: InventoryItem,
    size: string,
    number?: string,
    scene?: Appearance
  ): boolean;
  reset(): void;
  close(): void;
};

// Only render the models into GL. The input frame remains on the local
// video canvas and is never sent to a texture or stored by this layer.
export function overlaySurface() {
  let seams: ReturnType<typeof garmentLining> | undefined;
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  const camera = new T.OrthographicCamera(0, 1, 1, 0, 1, 10000);
  camera.position.set(0, 0, 5000);
  const scene = new T.Scene();
  const fill = new T.HemisphereLight(0xffffff, 0xc9d5ec, 2.12);
  scene.add(fill);
  const sun = new T.DirectionalLight(0xfff9f1, 2.18);
  sun.position.set(-3, 6, 5);
  scene.add(sun);
  const rim = new T.DirectionalLight(0xd6ebff, 1.09);
  rim.position.set(4, 2, -3);
  scene.add(rim);
  return {
    scene,
    composite(ctx: CanvasRenderingContext2D, light?: Lighting, frame?: ClothFrame) {
      const { gain, side } = light || { gain: 1, side: 0 };
      fill.intensity = 2.12 * gain;
      sun.intensity = 2.18 * gain;
      sun.position.set(-3 + 8 * side, 6, 5);
      rim.intensity = 1.09 * gain;
      const { width: w, height: h } = ctx.canvas;
      if (renderer.getContext().isContextLost()) throw Error('3D display unavailable');
      if (camera.right !== w || camera.top !== h) {
        camera.right = w;
        camera.top = h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h, false);
      }
      renderer.render(scene, camera);
      const shadow = frame && (seams ??= garmentLining()).draw(ctx, renderer.domElement, frame, side);
      ctx.drawImage(renderer.domElement, 0, 0);
      if (shadow) seams?.shade(ctx, shadow);
    },
    close() {
      seams?.close();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
