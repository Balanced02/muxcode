// Projects each desk's HUD anchor and Screen corners to stage pixels for the DOM HUD (DESIGN §6.1 "Agents view styles"): the tag hangs
// from the TagAnchor (the monitor's top edge), the hover ring and the close-up's crisp DOM monitor follow the Screen's four corners.
// Runs in the frame loop after the camera has moved and before the render; hudStore only notifies the HUD when something moved by
// more than half a pixel, and nothing is written while the camera glides (the tags are hidden then). Lazy chunk only.

import { useFrame, useThree } from '@react-three/fiber';
import { useRef } from 'react';
import * as THREE from 'three';
import type { DeskAnchor, HudStore } from '../hud/hudStore';
import type { Point } from '../quadToMatrix3d';
import type { OfficeRuntime } from './officeRuntime';

export function AnchorProjector({ runtime, hud }: { runtime: OfficeRuntime; hud: HudStore }) {
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const v = useRef(new THREE.Vector3());
  const w = useRef(new THREE.Vector3());

  useFrame(() => {
    if (hud.get().moving) return;
    const px = (p: THREE.Vector3): Point => [((p.x + 1) / 2) * size.width, ((1 - p.y) / 2) * size.height];
    const out: Record<string, DeskAnchor> = {};
    for (const d of runtime.desks.values()) {
      const a = d.tagAnchor.getWorldPosition(v.current);
      const depth = a.distanceTo(camera.position);
      a.project(camera);
      const visible = a.z > -1 && a.z < 1;
      const [x, y] = px(a);
      const quad = d.screenCorners.map((c) => px(w.current.copy(c).applyMatrix4(d.screen.matrixWorld).project(camera))) as DeskAnchor['quad'];
      out[d.key] = { x, y, depth, quad, visible };
    }
    hud.setAnchors(out);
  }, 0);

  return null;
}
