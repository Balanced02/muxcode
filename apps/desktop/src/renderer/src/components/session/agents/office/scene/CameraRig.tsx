// The Night shift camera (DESIGN §6.1 "Agents view styles"; §7 motion; manifest.json `cameras` and `look.closeup`). Lazy chunk only.
//
// Overview: the manifest's direction — from (0.15, 1.72, 5.3) toward (0, 0.95, -2.4), a little above and behind the room's middle —
// aimed at the desks' centre, pulled back until every desk (with head room for the HUD tags above the monitors, and clear of the
// phase strip below) fits the stage, 4 to 14 m away. The fit projects the desks' corners through the real camera, so it holds for
// a wide main column and a narrow one alike, and the image centre is lifted off the phase strip with a view offset.
//
// Close-up: the manifest's over-the-shoulder pose in the chosen desk's space (a long lens, fov 14.6, widened only when a narrow
// stage would crop the screen), with the grade eased to the close-up's (exposure 0.95, thinner fog and haze).
//
// Moving between them is a 480 ms ease-in-out glide while motion is allowed and a cut under reduced motion. The HUD hides its tags
// while the camera moves (hudStore), and the close-up's DOM monitor appears only once it has settled.

import { useFrame, useThree } from '@react-three/fiber';
import { useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { MotionBudget } from '../../useMotionBudget';
import type { HudStore } from '../hud/hudStore';
import { deskCorners, type DeskPlacement } from '../officeLayout';
import type { OfficeManifest } from './loadOfficeAssets';
import { closeupCollarScale, screenLightIntensity, type OfficeRuntime } from './officeRuntime';

export const GLIDE_MS = 480;
const DIST_MIN = 4;
const DIST_MAX = 14;

export interface CameraPose {
  position: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
  /** How far the image centre is lifted, px (a view offset). */
  lift: number;
  /** 0 = overview grade, 1 = close-up grade. */
  closeness: number;
}

export interface StageInsets {
  /** Head room for the tags above the farthest monitors. */
  top: number;
  /** The phase strip's band at the bottom. */
  bottom: number;
  side: number;
}

function applyLift(cam: THREE.PerspectiveCamera, width: number, height: number, lift: number): void {
  const l = Math.round(Math.abs(lift));
  if (l < 1 || width <= 0 || height <= 0) cam.clearViewOffset();
  else cam.setViewOffset(width, height + 2 * l, 0, lift > 0 ? 2 * l : 0, width, height);
}

/**
 * The overview's viewing direction: the manifest's heading (from the room's middle toward the window). Its pitch is the manifest's
 * (about 6° down) for a bench; the pods of four or more desks run toward the camera, and at that shallow angle their depth collapses
 * into a thin band across a wide, empty frame, so they are looked at a little more from above — enough for the near desks to sit
 * lower than the far ones and the tags to spread out.
 */
export function overviewDirection(from: THREE.Vector3, to: THREE.Vector3, deskCount: number): THREE.Vector3 {
  const d = to.clone().sub(from);
  const flat = Math.hypot(d.x, d.z);
  const manifestPitch = Math.atan2(-d.y, flat);
  const pitch = Math.max(manifestPitch, THREE.MathUtils.degToRad(deskCount >= 7 ? POD_PITCH_DEG + 2 : deskCount >= 4 ? POD_PITCH_DEG : 0));
  return new THREE.Vector3((d.x / flat) * Math.cos(pitch), -Math.sin(pitch), (d.z / flat) * Math.cos(pitch)).normalize();
}

/** The overview's pitch for pod layouts (4 to 6 desks; two degrees more for 7 or 8). */
export const POD_PITCH_DEG = 10;

/** The overview pose that frames `desks` in a width × height stage (see the file comment). */
export function overviewPose(m: OfficeManifest, desks: readonly DeskPlacement[], width: number, height: number, insets: StageInsets): CameraPose {
  const o = m.cameras.overview;
  const from = new THREE.Vector3(...(o.position as [number, number, number]));
  const to = new THREE.Vector3(...(o.target as [number, number, number]));
  if (desks.length === 0 || width <= 0 || height <= 0) return { position: from, target: to, fov: o.fov, lift: 0, closeness: 0 };
  const corners = deskCorners(desks).map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const box = new THREE.Box3().setFromPoints(corners);
  const centre = new THREE.Vector3((box.min.x + box.max.x) / 2, to.y, (box.min.z + box.max.z) / 2);
  const dir = overviewDirection(from, to, desks.length);
  // Lift the image centre to the middle of the band between the tags' head room and the phase strip.
  const lift = height / 2 - (insets.top + (height - insets.bottom)) / 2;
  const xl = 1 - (2 * insets.side) / width;
  const yt = 1 - (2 * insets.top) / height;
  const yb = 1 - (2 * (height - insets.bottom)) / height;
  const cam = new THREE.PerspectiveCamera(o.fov, width / height, 0.1, 80);
  applyLift(cam, width, height, lift);
  cam.updateProjectionMatrix();
  const v = new THREE.Vector3();
  const fits = (d: number) => {
    cam.position.copy(centre).addScaledVector(dir, -d);
    cam.lookAt(centre);
    cam.updateMatrixWorld(true);
    for (const c of corners) {
      v.copy(c).project(cam);
      if (v.z > 1 || v.x < -xl || v.x > xl || v.y > yt || v.y < yb) return false;
    }
    return true;
  };
  let lo = DIST_MIN;
  let hi = DIST_MAX;
  if (fits(lo)) hi = lo;
  else if (!fits(hi)) lo = hi;
  for (let i = 0; i < 24 && hi - lo > 0.01; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) hi = mid;
    else lo = mid;
  }
  return { position: centre.clone().addScaledVector(dir, -hi), target: centre, fov: o.fov, lift, closeness: 0 };
}

/** The close-up pose for the desk at `p`: the manifest's pose in desk space, times the desk's placement. */
export function closeupPose(m: OfficeManifest, p: DeskPlacement, width: number, height: number): CameraPose {
  const c = m.cameras.closeup;
  const mat = new THREE.Matrix4().makeRotationY(p.yaw).setPosition(p.x, 0, p.z);
  const position = new THREE.Vector3(...(c.position as [number, number, number])).applyMatrix4(mat);
  const target = new THREE.Vector3(...(c.target as [number, number, number])).applyMatrix4(mat);
  const screen = new THREE.Vector3(0, 1.17, -0.56).applyMatrix4(mat);
  // A narrow stage keeps the whole screen in frame: widen the lens until its half-width (plus the aim offset) fits horizontally.
  const aspect = width > 0 && height > 0 ? width / height : 1.6;
  const d = position.distanceTo(screen);
  const needH = Math.atan(0.52 / d);
  const needV = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(needH) / aspect));
  return { position, target, fov: Math.max(c.fov, needV), lift: 0, closeness: 1 };
}

/** A figure closer than this (metres) to the close-up's line of sight is hidden: it would stand between the camera and the screen. */
const OCCLUDER_RADIUS = 0.6;
/** Heights (metres) sampled up a figure, seated or standing: hips, chest, head. */
const FIGURE_SAMPLES = [0.6, 1.1, 1.6];

const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpP = new THREE.Vector3();
const tmpQ = new THREE.Vector3();

/** Distance from `p` to the segment a–b. */
function segmentDistance(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number {
  const ab = tmpQ.copy(b).sub(a);
  const len2 = ab.lengthSq();
  const t = len2 > 0 ? THREE.MathUtils.clamp(p.clone().sub(a).dot(ab) / len2, 0, 1) : 0;
  return p.distanceTo(ab.multiplyScalar(t).add(a));
}

/**
 * The close-up looks over one agent's shoulder from about 2.5 m back, which in a pod can put a neighbour (or a queued agent's
 * spawn beam) right in front of the lens. Hide every other desk's figure near the line of sight while the camera is mostly in the
 * close-up; everyone is back in the overview.
 */
export function hideOccluders(runtime: OfficeRuntime, camera: THREE.Vector3, closeKey: string | undefined, closeness: number): void {
  const target = closeKey ? runtime.desks.get(closeKey) : undefined;
  const active = !!target && closeness > 0.25;
  const screen = target ? target.screen.getWorldPosition(tmpB) : undefined;
  tmpA.copy(camera);
  for (const d of runtime.desks.values()) {
    if (!active || !screen || d.key === closeKey) {
      d.figure.visible = true;
      continue;
    }
    d.figure.getWorldPosition(tmpP);
    const base = tmpP.clone();
    d.figure.visible = FIGURE_SAMPLES.every((h) => segmentDistance(tmpP.copy(base).setY(base.y + h), tmpA, screen) > OCCLUDER_RADIUS);
  }
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

function lerpPose(a: CameraPose, b: CameraPose, t: number): CameraPose {
  return {
    position: a.position.clone().lerp(b.position, t),
    target: a.target.clone().lerp(b.target, t),
    fov: a.fov + (b.fov - a.fov) * t,
    lift: a.lift + (b.lift - a.lift) * t,
    closeness: a.closeness + (b.closeness - a.closeness) * t,
  };
}

export interface CameraRigProps {
  manifest: OfficeManifest;
  runtime: OfficeRuntime;
  hud: HudStore;
  desks: readonly DeskPlacement[];
  /** The desk the close-up looks at, with its placement; undefined = overview. */
  closeup?: { key: string; placement: DeskPlacement };
  motion: MotionBudget;
  insets: StageInsets;
}

export function CameraRig({ manifest, runtime, hud, desks, closeup, motion, insets }: CameraRigProps) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const size = useThree((s) => s.size);
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const invalidate = useThree((s) => s.invalidate);
  const current = useRef<CameraPose | undefined>(undefined);
  const glide = useRef<{ from: CameraPose; to: CameraPose; start: number } | undefined>(undefined);
  const shown = useRef<string | undefined>(undefined);
  /** The desk the camera last looked at closely: while gliding back to the overview it is still the one to see past. */
  const shownKey = useRef<string | undefined>(undefined);
  if (closeup) shownKey.current = closeup.key;
  const mode = closeup ? 'closeup' : 'overview';
  const closeKey = closeup?.key;

  const pose = useMemo(
    () => (closeup ? closeupPose(manifest, closeup.placement, size.width, size.height) : overviewPose(manifest, desks, size.width, size.height, insets)),
    [manifest, closeup, desks, size.width, size.height, insets],
  );

  const apply = (p: CameraPose) => {
    const look = manifest.look;
    const g = look.closeup;
    camera.position.copy(p.position);
    camera.fov = p.fov;
    camera.near = 0.1;
    camera.far = 80;
    applyLift(camera, size.width, size.height, p.lift);
    camera.lookAt(p.target);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    // The grade follows the camera: the close-up is a touch darker, with thinner fog and haze, so the screen reads.
    const k = p.closeness;
    gl.toneMappingExposure = look.exposure + (g.exposure - look.exposure) * k;
    if (scene.fog instanceof THREE.FogExp2) scene.fog.density = look.fog.density + (g.fogDensity - look.fog.density) * k;
    const haze = look.haze.amount + (g.hazeAmount - look.haze.amount) * k;
    for (const h of runtime.haze) h.color.set(look.haze.color).multiplyScalar(haze);
    runtime.closeness = k;
    for (const d of runtime.desks.values()) d.light.intensity = screenLightIntensity((d.light.userData.base as number | undefined) ?? 0, k);
    current.current = p;
    nearDesk(p);
  };

  /**
   * What depends on the desk the camera is close to: other figures in its line of sight are hidden, and its own agent's collar is
   * dimmed. Run on every rendered frame, not only when the camera moves — desks come and go under a still close-up (an agent
   * finishes and a queued one takes its desk, its hologram standing right in front of the lens), and a new desk invalidates.
   */
  const nearDesk = (p: CameraPose) => {
    const near = closeKey ?? shownKey.current;
    for (const d of runtime.desks.values()) d.setCollarScale(d.key === near ? closeupCollarScale(p.closeness) : 1);
    hideOccluders(runtime, p.position, near, p.closeness);
  };

  useLayoutEffect(() => {
    const view = `${mode}:${closeKey ?? ''}`;
    const changedView = shown.current !== undefined && shown.current !== view;
    shown.current = view;
    if (current.current && changedView && motion === 'animate') {
      glide.current = { from: current.current, to: pose, start: performance.now() };
      hud.setCamera({ moving: true, mode, closeupKey: closeKey });
      runtime.setMover('camera', () => !!glide.current);
    } else {
      glide.current = undefined;
      runtime.setMover('camera', undefined);
      apply(pose);
      hud.setCamera({ moving: false, mode, closeupKey: closeKey });
    }
    invalidate();
    // `apply` reads the latest props itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pose, motion]);

  useFrame(() => {
    const g = glide.current;
    if (!g) {
      if (current.current && current.current.closeness > 0) nearDesk(current.current);
      return;
    }
    const t = Math.min(1, (performance.now() - g.start) / GLIDE_MS);
    apply(lerpPose(g.from, g.to, ease(t)));
    if (t >= 1) {
      glide.current = undefined;
      runtime.setMover('camera', undefined);
      hud.setCamera({ moving: false, mode, closeupKey: closeKey });
      invalidate();
    }
  }, -1);

  return null;
}
