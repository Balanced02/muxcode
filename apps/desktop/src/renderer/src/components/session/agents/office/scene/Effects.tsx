// The Night shift's post-processing (DESIGN §6.1 "Agents view styles"; manifest.json `look.bloom`): the scene renders linear HDR
// into the composer, UnrealBloomPass (strength 0.55, radius 0.5, threshold 0.6 — its mips start at half resolution) blooms what is
// brighter than the threshold (the screens at 1.4, the collars, the spawn rings), and OutputPass applies the renderer's Neutral tone
// mapping, exposure and sRGB output. Rendering from a priority-1 frame callback takes the render over from R3F. Lazy chunk only.

import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { OfficeManifest } from './loadOfficeAssets';

export function Effects({ manifest, onFrame }: { manifest: OfficeManifest; onFrame?(): void }) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const dpr = useThree((s) => s.viewport.dpr);
  const invalidate = useThree((s) => s.invalidate);
  const [composer, setComposer] = useState<EffectComposer>();
  const frame = useRef(onFrame);
  frame.current = onFrame;

  // Built in an effect so a StrictMode remount gets a fresh composer after the old one is disposed.
  useEffect(() => {
    const b = manifest.look.bloom;
    const c = new EffectComposer(gl);
    c.addPass(new RenderPass(scene, camera));
    const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), b.strength, b.radius, b.threshold);
    c.addPass(bloom);
    c.addPass(new OutputPass());
    setComposer(c);
    return () => {
      // EffectComposer.dispose frees its own targets and copy pass only; each added pass (the bloom's mips and materials, the
      // output pass's material and quad) is ours to free.
      for (const p of c.passes) p.dispose();
      c.dispose();
    };
  }, [gl, scene, camera, manifest]);

  useLayoutEffect(() => {
    if (!composer) return;
    composer.setPixelRatio(dpr);
    composer.setSize(size.width, size.height);
    invalidate();
  }, [composer, size.width, size.height, dpr, invalidate]);

  useFrame(() => {
    if (!composer) return;
    composer.render();
    frame.current?.();
  }, 1);

  return null;
}
