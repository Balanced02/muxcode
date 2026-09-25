// The Night shift's look (DESIGN §6.1 "Agents view styles"; manifest.json `look`): the night background, exponential fog, the two
// lights for what is not baked (the agents) — a cool hemisphere and a faint moon through the window — and a dim environment for
// glossy reflections, made from a tiny procedural scene (a dark box with a band of cool window light) through PMREMGenerator. No
// HDR file and no network. RectAreaLight needs its lookup tables initialised once per run. Lazy chunk only.

import { useFrame, useThree } from '@react-three/fiber';
import { useLayoutEffect } from 'react';
import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import type { OfficeManifest } from './loadOfficeAssets';
import type { OfficeRuntime } from './officeRuntime';

let rectLightsReady = false;

function environmentScene(): { scene: THREE.Scene; dispose(): void } {
  const scene = new THREE.Scene();
  const boxGeo = new THREE.BoxGeometry(20, 6, 20);
  const boxMat = new THREE.MeshBasicMaterial({ color: 0x05060a, side: THREE.BackSide });
  const winGeo = new THREE.PlaneGeometry(14, 2.6);
  const winMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.25, 0.3, 0.5) });
  const win = new THREE.Mesh(winGeo, winMat);
  win.position.set(0, 0.2, -9.9);
  scene.add(new THREE.Mesh(boxGeo, boxMat), win);
  return {
    scene,
    dispose() {
      boxGeo.dispose();
      boxMat.dispose();
      winGeo.dispose();
      winMat.dispose();
    },
  };
}

export function SceneSetup({ manifest, runtime }: { manifest: OfficeManifest; runtime: OfficeRuntime }) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const invalidate = useThree((s) => s.invalidate);
  const look = manifest.look;

  useLayoutEffect(() => {
    if (!rectLightsReady) {
      RectAreaLightUniformsLib.init();
      rectLightsReady = true;
    }
    gl.toneMapping = THREE.NeutralToneMapping;
    gl.toneMappingExposure = look.exposure;
    scene.background = new THREE.Color(look.background);
    scene.fog = new THREE.FogExp2(look.fog.color, look.fog.density);
    const env = environmentScene();
    const pmrem = new THREE.PMREMGenerator(gl);
    const target = pmrem.fromScene(env.scene, 0.04);
    pmrem.dispose();
    env.dispose();
    scene.environment = target.texture;
    scene.environmentIntensity = look.environmentIntensity;
    invalidate();
    return () => {
      scene.environment = null;
      scene.fog = null;
      scene.background = null;
      target.dispose();
    };
  }, [gl, scene, look, invalidate]);

  // Scene time for the spawn beams' breath: advanced only by frames that render, never by a timer.
  useFrame((_, dt) => {
    runtime.time += Math.min(dt, 1 / 15);
  }, -2);

  const L = look.lights;
  return (
    <>
      <hemisphereLight args={[L.hemisphere.sky, L.hemisphere.ground, L.hemisphere.intensity]} />
      <directionalLight color={L.moon.color} intensity={L.moon.intensity} position={L.moon.from as [number, number, number]} />
    </>
  );
}
