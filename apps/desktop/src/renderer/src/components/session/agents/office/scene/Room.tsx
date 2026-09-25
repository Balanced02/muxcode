// The Night shift office's shell (DESIGN §6.1 "Agents view styles"; manifest.json `room`): floor, walls, ceiling, window frames,
// pendants, credenza and plants with their night baked into a lightmap; the city beyond the glass as an unlit bokeh plate (depth of
// field baked in, no fog); and the haze as additive vertex-coloured cards, thinned in the close-up. Lazy chunk only.
//
// The room is cloned per mount with its own materials (the template's are left alone and never disposed); the clone's materials
// are disposed on unmount, its geometry is the template's.

import { useThree } from '@react-three/fiber';
import { useEffect, useState } from 'react';
import * as THREE from 'three';
import type { OfficeAssets } from './loadOfficeAssets';
import type { OfficeRuntime } from './officeRuntime';

const noRaycast = () => undefined;

export function Room({ assets, runtime }: { assets: OfficeAssets; runtime: OfficeRuntime }) {
  const invalidate = useThree((s) => s.invalidate);
  const [root, setRoot] = useState<THREE.Object3D>();

  useEffect(() => {
    const m = assets.manifest;
    const clone = assets.room.scene.clone(true);
    const lightmapped = new Set<string>(m.room.lightMap.materials);
    const plate = new Set<string>(m.room.cityPlate.materials);
    const haze = new Set<string>(m.room.haze.materials);
    const clones = new Map<string, THREE.Material>();
    const owned: THREE.Material[] = [];
    const hazeMats: THREE.MeshBasicMaterial[] = [];
    const cloneOf = (mat: THREE.MeshStandardMaterial): THREE.Material => {
      const hit = clones.get(mat.name);
      if (hit) return hit;
      let out: THREE.Material;
      if (plate.has(mat.name)) {
        out = new THREE.MeshBasicMaterial({ map: assets.textures[m.room.cityPlate.texture as 'city'], fog: m.room.cityPlate.fog });
      } else if (haze.has(mat.name)) {
        const h = new THREE.MeshBasicMaterial({
          vertexColors: m.room.haze.vertexColors, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
          side: THREE.DoubleSide,
        });
        h.color.set(m.look.haze.color).multiplyScalar(m.look.haze.amount);
        hazeMats.push(h);
        out = h;
      } else {
        const c = mat.clone();
        if (lightmapped.has(mat.name)) {
          c.lightMap = assets.textures[m.room.lightMap.texture as 'roomLightmap'];
          c.lightMapIntensity = m.room.lightMap.intensity;
        }
        out = c;
      }
      out.name = mat.name;
      clones.set(mat.name, out);
      owned.push(out);
      return out;
    };
    clone.traverse((o) => {
      o.raycast = noRaycast;
      if (o instanceof THREE.Mesh) o.material = cloneOf(o.material as THREE.MeshStandardMaterial);
    });
    for (const h of hazeMats) runtime.haze.add(h);
    setRoot(clone);
    invalidate();
    return () => {
      for (const h of hazeMats) runtime.haze.delete(h);
      for (const mat of owned) mat.dispose();
    };
  }, [assets, runtime, invalidate]);

  return root ? <primitive object={root} dispose={null} /> : null;
}
