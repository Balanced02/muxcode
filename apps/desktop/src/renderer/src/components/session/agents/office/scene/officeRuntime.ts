// The Night shift scene's shared, non-React state (DESIGN §6.1 "Agents view styles"; §7 motion). Lazy chunk only.
//
// The Canvas runs `frameloop="demand"`: nothing renders unless something asks. Parts of the scene register here while they MOVE —
// an agent's clip that is playing (not held), a spawn beam's breathing ring, a camera glide, a clip cross-fade — and FrameTicker
// renders at most 30 frames a second only while at least one of them does. A room of finished agents under a still camera
// therefore renders nothing until the data changes. Desks also register their anchors here, for the camera and the HUD.

import type * as THREE from 'three';

export interface DeskHandle {
  key: string;
  /** The desk's root (room space). */
  root: THREE.Object3D;
  /** The monitor's top edge, where the HUD tag hangs. */
  tagAnchor: THREE.Object3D;
  /** The Screen mesh and its corners in its own space: uv (0,0), (1,0), (1,1), (0,1) = top-left, top-right, bottom-right, bottom-left from the chair. */
  screen: THREE.Mesh;
  screenCorners: [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3];
  /** The agent and its spawn beam: the close-up hides another desk's figure that stands between the camera and the screen. */
  figure: THREE.Object3D;
  /** The screen's light on the desk and the agent; its full intensity for the agent's state is `light.userData.base`. */
  light: THREE.RectAreaLight;
  /** Scales the agent's collar glow (1 = its state's level). */
  setCollarScale(scale: number): void;
}

/**
 * How much of a screen's light is left in the close-up grade (manifest `look.closeup` darkens the room a touch): the agent in the
 * foreground stays a dark silhouette with its lit collar, as in night-shift closeup.png, instead of a floodlit figure.
 */
export const CLOSEUP_SCREEN_LIGHT = 0.3;

export function screenLightIntensity(base: number, closeness: number): number {
  return base * (1 - (1 - CLOSEUP_SCREEN_LIGHT) * closeness);
}

/**
 * How much of the close-up agent's own collar glow is left once the camera sits behind its shoulder. At full strength (manifest 5)
 * the collar a few centimetres from the lens blooms into a bar across the bottom of the frame; closeup.png has a soft lit ring.
 */
export const CLOSEUP_COLLAR = 0.35;

export function closeupCollarScale(closeness: number): number {
  return 1 - (1 - CLOSEUP_COLLAR) * closeness;
}

export class OfficeRuntime {
  readonly desks = new Map<string, DeskHandle>();
  /** Haze card materials: the close-up thins the haze. */
  readonly haze = new Set<THREE.MeshBasicMaterial>();
  /** 0 = overview grade, 1 = close-up grade (exposure, fog, haze), eased by the camera rig. */
  closeness = 0;
  private movers = new Map<string, () => boolean>();
  private wake = new Set<() => void>();
  /** Scene seconds, advanced by the frames that do render (the beam's breath). */
  time = 0;

  /** `moving` is asked every tick while registered: return false once still. Registering wakes the ticker. */
  setMover(id: string, moving: (() => boolean) | undefined): void {
    if (moving) {
      this.movers.set(id, moving);
      for (const w of this.wake) w();
    } else this.movers.delete(id);
  }

  anyMoving(): boolean {
    for (const m of this.movers.values()) if (m()) return true;
    return false;
  }

  /** The ticker listens here to restart after everything was still. */
  onWake(fn: () => void): () => void {
    this.wake.add(fn);
    return () => this.wake.delete(fn);
  }
}
