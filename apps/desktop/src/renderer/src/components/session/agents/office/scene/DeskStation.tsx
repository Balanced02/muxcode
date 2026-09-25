// One agent's desk in the Night shift office (DESIGN §6.1 "Agents view styles"; manifest.json `desk` and `agent`). Lazy chunk only.
//
// Each desk is a clone of the desk template with its OWN materials: the eight lightmapped materials are shared in the template, and
// each desk tints them with its agent's glow (the `deskGlow` bake, multiplied by the agent colour mixed 35 % toward white) — so they
// are cloned per desk before binding, and disposed with it. The Screen gets a per-desk CanvasTexture painted from the node's
// ScreenModel (screens/drawScreen), the floor shadows an unlit alpha card, and a RectAreaLight in front of the screen throws the
// monitor's light onto the desk, the floor and the agent. The agent (Mannequin) sits on the desk's AgentSeat; a queued or starting
// agent stands in a SpawnBeam beside its pushed-in chair.
//
// The desk repaints its screen only when what it shows changes (a signature of the painted rows), so a live agent's once-a-second
// clock costs one small texture upload, and a finished one's nothing. Clicking the monitor opens the close-up; the skinned body and
// everything else are excluded from raycasting.

import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { memo, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import type { AgentNode } from '@shared/agents/viewModel';
import { glowColor } from '@shared/agents/identity';
import type { MotionBudget } from '../../useMotionBudget';
import type { DeskPlacement } from '../officeLayout';
import { deskPose } from '../officeModel';
import { isSnapshotSrc } from '../../monitor/snapshotSrc';
import { useSnapshotImage } from '../../monitor/useSnapshotImage';
import { drawScreen, SCREEN_H, SCREEN_W, screenSignature, type ScreenPalette } from '../screens/drawScreen';
import type { OfficeAssets } from './loadOfficeAssets';
import { createMannequin, type Mannequin } from './Mannequin';
import { screenLightIntensity, type OfficeRuntime } from './officeRuntime';
import { createSpawnBeam, type SpawnBeam } from './SpawnBeam';

/** Frames are never stepped by more than this, however long the loop slept (demand frameloop). */
const MAX_DT = 1 / 15;
/** The monitor meshes that answer clicks and hovers. */
const TARGET_MATERIALS = new Set(['Screen', 'MonitorBody']);
const noRaycast = () => undefined;

export interface DeskBuild {
  root: THREE.Object3D;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  screenTex: THREE.CanvasTexture;
  screenMat: THREE.MeshBasicMaterial;
  glowMats: THREE.MeshStandardMaterial[];
  rect: THREE.RectAreaLight;
  chair?: THREE.Object3D;
  chairBack?: THREE.Object3D;
  chairBase: THREE.Vector3;
  mannequin: Mannequin;
  beam: SpawnBeam;
  signature: string;
  dispose(): void;
}

/** The Screen's vertices nearest uv (0,0), (1,0), (1,1), (0,1): its corners as seen from the chair (manifest `desk.screen.uv`). */
function screenCorners(mesh: THREE.Mesh): [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3] {
  const pos = mesh.geometry.getAttribute('position');
  const uv = mesh.geometry.getAttribute('uv');
  const targets: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
  return targets.map(([u, v]) => {
    let best = 0;
    let bestD = Number.POSITIVE_INFINITY;
    for (let i = 0; i < uv.count; i++) {
      const d = (uv.getX(i) - u) ** 2 + (uv.getY(i) - v) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return new THREE.Vector3(pos.getX(best), pos.getY(best), pos.getZ(best));
  }) as [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3];
}

/** One desk's scene objects, with its own materials, screen texture, light, mannequin and beam; `dispose` frees all of them. */
export function buildDesk(assets: OfficeAssets, key: string, runtime: OfficeRuntime, color: string): DeskBuild {
  const m = assets.manifest;
  const root = assets.desk.scene.clone(true);
  root.name = `Desk ${key}`;
  const lightmapped = new Set<string>(m.desk.lightMap.materials);
  const glowing = new Set<string>(m.desk.glow.materials);
  const shadowNames = new Set<string>(m.desk.shadow.materials);
  const owned: THREE.Material[] = [];
  const clones = new Map<string, THREE.MeshStandardMaterial>();
  const glowMats: THREE.MeshStandardMaterial[] = [];

  const canvas = document.createElement('canvas');
  canvas.width = SCREEN_W;
  canvas.height = SCREEN_H;
  const ctx = canvas.getContext('2d')!;
  const screenTex = new THREE.CanvasTexture(canvas);
  screenTex.flipY = false; // glTF UVs: (0,0) is the screen's top-left as seen from the chair
  screenTex.colorSpace = THREE.SRGBColorSpace;
  screenTex.anisotropy = 8;
  const screenMat = new THREE.MeshBasicMaterial({ map: screenTex, fog: false });
  screenMat.name = 'Screen';
  const shadowMat = new THREE.MeshBasicMaterial({
    color: 0x000000, transparent: true, depthWrite: false, alphaMap: assets.textures.shadow, opacity: m.desk.shadow.opacity,
  });
  owned.push(screenMat, shadowMat);

  let screen: THREE.Mesh | undefined;
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const mat = o.material as THREE.MeshStandardMaterial;
    if (!TARGET_MATERIALS.has(mat.name)) o.raycast = noRaycast;
    if (mat.name === m.desk.screen.material) {
      o.material = screenMat;
      screen = o;
    } else if (shadowNames.has(mat.name)) {
      o.material = shadowMat;
      o.renderOrder = -1;
    } else if (lightmapped.has(mat.name)) {
      let c = clones.get(mat.name);
      if (!c) {
        c = mat.clone();
        c.lightMap = assets.textures[m.desk.lightMap.texture as 'deskLightmap'];
        c.lightMapIntensity = m.desk.lightMap.intensity;
        if (glowing.has(mat.name)) {
          c.emissiveMap = assets.textures[m.desk.glow.texture as 'deskGlow'];
          glowMats.push(c);
        }
        clones.set(mat.name, c);
        owned.push(c);
      }
      o.material = c;
    }
  });
  if (!screen) throw new Error('The desk model has no Screen.');

  const chair = root.getObjectByName('Chair');
  const chairBack = root.getObjectByName('ChairBack');
  const seat = root.getObjectByName(m.agent.attachTo) ?? root;
  const tagAnchor = root.getObjectByName('TagAnchor') ?? screen;
  const glowAnchor = root.getObjectByName(m.desk.glowLight.anchor) ?? screen;
  const rect = new THREE.RectAreaLight(0xffffff, 0, m.desk.glowLight.width, m.desk.glowLight.height);
  glowAnchor.add(rect);

  const c = new THREE.Color(color);
  const figure = new THREE.Group();
  figure.name = 'Figure';
  seat.add(figure);
  const mannequin = createMannequin(assets, c);
  figure.add(mannequin.root);
  const beam = createSpawnBeam(c);
  beam.group.visible = false;
  figure.add(beam.group);

  rect.userData.base = 0;
  runtime.desks.set(key, {
    key, root, tagAnchor, screen, screenCorners: screenCorners(screen), figure, light: rect,
    setCollarScale: (scale) => mannequin.setCollarScale(scale),
  });
  return {
    root, canvas, ctx, screenTex, screenMat, glowMats, rect, chair, chairBack,
    chairBase: chair ? chair.position.clone() : new THREE.Vector3(), mannequin, beam, signature: '',
    dispose() {
      if (runtime.desks.get(key)?.root === root) runtime.desks.delete(key);
      mannequin.dispose();
      beam.dispose();
      rect.dispose();
      screenTex.dispose();
      for (const mat of owned) mat.dispose();
    },
  };
}

/** A small stable number per key: spreads the loop phase so neighbouring agents do not move in step. */
function phaseOf(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
  return (Math.abs(h) % 1000) / 100;
}

export interface DeskStationProps {
  assets: OfficeAssets;
  runtime: OfficeRuntime;
  node: AgentNode;
  placement: DeskPlacement;
  motion: MotionBudget;
  palette: ScreenPalette;
  /** Epoch ms, for the screens that show a clock (queued for, running for, elapsed). */
  now: number;
  onOpen(key: string): void;
  onHover(key: string | undefined): void;
}

function DeskStationImpl({ assets, runtime, node, placement, motion, palette, now, onOpen, onHover }: DeskStationProps) {
  const invalidate = useThree((s) => s.invalidate);
  const gl = useThree((s) => s.gl);
  const [build, setBuild] = useState<DeskBuild>();
  const key = node.key;
  const animate = motion === 'animate';
  const fadeUntil = useRef(0);

  // Built in an effect (not a memo), so a StrictMode remount builds a fresh desk after disposing the old one.
  useEffect(() => {
    const b = buildDesk(assets, key, runtime, node.color);
    b.screenTex.anisotropy = Math.min(8, gl.capabilities.getMaxAnisotropy());
    setBuild(b);
    return () => {
      runtime.setMover(`desk:${key}`, undefined);
      b.dispose();
    };
    // The colour is applied by its own effect; a desk is rebuilt only for new assets or a new agent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assets, key, runtime, gl]);

  useEffect(() => {
    if (!build) return;
    build.root.position.set(placement.x, 0, placement.z);
    build.root.rotation.set(0, placement.yaw, 0);
    build.root.updateMatrixWorld(true);
    invalidate();
  }, [build, placement.x, placement.z, placement.yaw, invalidate]);

  // Identity colour: the collar, the spawn beam, and the screen's light on the desk (the glow bake and the RectAreaLight).
  useEffect(() => {
    if (!build) return;
    const c = new THREE.Color(node.color);
    const glow = new THREE.Color(glowColor(node.color));
    build.mannequin.setColor(c);
    build.beam.setColor(c);
    build.rect.color.copy(glow);
    for (const mat of build.glowMats) mat.emissive.copy(glow).multiplyScalar(assets.manifest.desk.glow.strength);
    invalidate();
  }, [build, node.color, assets, invalidate]);

  // Pose from state (officeModel): clip, chair, beam, collar and screen brightness.
  const pose = deskPose(node.state, node.toolKind);
  useEffect(() => {
    if (!build) return;
    const m = assets.manifest;
    const chairPose = m.agent.chair[pose.clip];
    if (build.chair) {
      build.chair.position.copy(build.chairBase).add(new THREE.Vector3(...(chairPose.offset as [number, number, number])));
    }
    if (build.chairBack) build.chairBack.rotation.x = THREE.MathUtils.degToRad(chairPose.recline);
    build.mannequin.setGhost(pose.beam);
    build.mannequin.setCollar(pose.collar);
    build.beam.group.visible = pose.beam;
    const level = pose.screen;
    for (const mat of build.glowMats) mat.emissiveIntensity = m.desk.glow.intensity * level;
    build.rect.userData.base = m.desk.glowLight.intensity * level;
    build.rect.intensity = screenLightIntensity(build.rect.userData.base as number, runtime.closeness);
    // The screen's own brightness: 1.4 at full (manifest `desk.screen.intensity`, so it blooms), dimmer as the agent winds down.
    build.screenMat.color.setScalar(m.desk.screen.intensity * (0.3 + 0.7 * level));
    const fade = build.mannequin.play(pose.clip, { held: pose.held, animate, phase: phaseOf(key) });
    fadeUntil.current = performance.now() + fade * 1000;
    build.root.updateMatrixWorld(true);
    runtime.setMover(
      `desk:${key}`,
      animate ? () => !pose.held || pose.beam || performance.now() < fadeUntil.current : undefined,
    );
    invalidate();
  }, [build, pose.clip, pose.held, pose.beam, pose.collar, pose.screen, animate, assets, key, runtime, invalidate]);

  // A web fetch's page picture (MuxCode's own, §5.8f): a CORS load, so drawing it keeps the texture clean. The desk repaints when it
  // arrives or fails (its status is in the signature); the hook re-renders this memoised desk on its own.
  const shot = node.screen.kind === 'web' ? node.screen.snapshot : undefined;
  const snap = useSnapshotImage(shot?.state === 'ready' && isSnapshotSrc(shot.src) ? shot.src : undefined);

  // The screen: repainted only when what it shows changes. While the window is hidden the clock is not advanced.
  const lastNow = useRef(now);
  if (motion !== 'hidden') lastNow.current = now;
  const paintAt = lastNow.current;
  useEffect(() => {
    // Nobody sees a hidden window: paint nothing, and catch up (the signature differs) when it shows again.
    if (!build || motion === 'hidden') return;
    const sig = `${screenSignature(node, paintAt, snap.status)}|${palette.terminal}|${palette.text}`;
    if (sig === build.signature) return;
    build.signature = sig;
    drawScreen(build.ctx, node, paintAt, palette, snap);
    build.screenTex.needsUpdate = true;
    invalidate();
  }, [build, node, paintAt, palette, motion, invalidate, snap]);

  useFrame((_, dt) => {
    if (!build) return;
    build.mannequin.mixer.update(Math.min(dt, MAX_DT));
    if (pose.beam) build.beam.update(runtime.time, animate);
  });

  if (!build) return null;
  const isTarget = (e: ThreeEvent<PointerEvent | MouseEvent>) => TARGET_MATERIALS.has(((e.object as THREE.Mesh).material as THREE.Material)?.name);
  return (
    <primitive
      object={build.root}
      dispose={null}
      onClick={(e: ThreeEvent<MouseEvent>) => {
        if (!isTarget(e)) return;
        e.stopPropagation();
        onOpen(key);
      }}
      onPointerOver={(e: ThreeEvent<PointerEvent>) => {
        if (!isTarget(e)) return;
        e.stopPropagation();
        gl.domElement.style.cursor = 'pointer';
        onHover(key);
      }}
      onPointerOut={() => {
        gl.domElement.style.cursor = '';
        onHover(undefined);
      }}
    />
  );
}

/** Screens that show a clock need the ticking `now`; the rest repaint only on a new `rev`. */
function tickingScreen(node: AgentNode): boolean {
  return node.live || node.state === 'queued';
}

export const DeskStation = memo(DeskStationImpl, (a, b) =>
  a.node.rev === b.node.rev
  && a.node.color === b.node.color
  && a.node.key === b.node.key
  && a.placement === b.placement
  && a.motion === b.motion
  && a.palette === b.palette
  && a.assets === b.assets
  && a.onOpen === b.onOpen
  && a.onHover === b.onHover
  && (!tickingScreen(b.node) || a.now === b.now));
