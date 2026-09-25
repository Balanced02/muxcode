// Where the Night shift scene tells its DOM HUD what is on screen (DESIGN §6.1 "Agents view styles"): each desk's projected tag
// anchor and screen corners, and whether the camera is moving. The scene writes from its frame loop (AnchorProjector), only when a
// value moved by more than half a pixel; the HUD reads with useSyncExternalStore. A still scene therefore costs no React work at
// all, and a moving camera costs none either: anchors are written once it settles, and the tags hide meanwhile. Three-free.

import type { Point } from '../quadToMatrix3d';

export interface DeskAnchor {
  /** The TagAnchor (monitor top edge) in stage pixels. */
  x: number;
  y: number;
  /** Distance from the camera, metres (tag placement: nearest first). */
  depth: number;
  /** The Screen's corners in stage pixels: top-left, top-right, bottom-right, bottom-left as seen from the chair. */
  quad: [Point, Point, Point, Point];
  /** In front of the camera. */
  visible: boolean;
}

export type CameraMode = 'overview' | 'closeup';

export interface HudSnapshot {
  anchors: Readonly<Record<string, DeskAnchor>>;
  /** The camera is gliding between overview and close-up (tags hide; the close-up monitor waits). */
  moving: boolean;
  /** Where the camera is (or is heading). */
  mode: CameraMode;
  /** The desk the close-up camera is on. */
  closeupKey?: string;
}

export interface HudStore {
  get(): HudSnapshot;
  subscribe(listener: () => void): () => void;
  setAnchors(anchors: Record<string, DeskAnchor>): void;
  setCamera(camera: { moving: boolean; mode: CameraMode; closeupKey?: string }): void;
}

const EPS = 0.5;

function anchorMoved(a: DeskAnchor | undefined, b: DeskAnchor): boolean {
  if (!a || a.visible !== b.visible) return true;
  if (Math.abs(a.x - b.x) > EPS || Math.abs(a.y - b.y) > EPS) return true;
  for (let i = 0; i < 4; i++) {
    if (Math.abs(a.quad[i]![0] - b.quad[i]![0]) > EPS || Math.abs(a.quad[i]![1] - b.quad[i]![1]) > EPS) return true;
  }
  return false;
}

export function createHudStore(): HudStore {
  let snap: HudSnapshot = { anchors: {}, moving: false, mode: 'overview' };
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const l of listeners) l();
  };
  return {
    get: () => snap,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setAnchors(anchors) {
      const prev = snap.anchors;
      const keys = Object.keys(anchors);
      const changed = keys.length !== Object.keys(prev).length || keys.some((k) => anchorMoved(prev[k], anchors[k]!));
      if (!changed) return;
      snap = { ...snap, anchors };
      emit();
    },
    setCamera({ moving, mode, closeupKey }) {
      if (snap.moving === moving && snap.mode === mode && snap.closeupKey === closeupKey) return;
      snap = { ...snap, moving, mode, ...(closeupKey ? { closeupKey } : { closeupKey: undefined }) };
      emit();
    },
  };
}
