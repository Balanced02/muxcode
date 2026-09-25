// One agent's mannequin at its desk (DESIGN §6.1 "Agents view styles", Night shift; manifest.json `agent`). Lazy chunk only.
//
// The body is skinned, so each desk gets its own SkeletonUtils.clone of the template. The template's materials are shared by every
// clone, so the Collar (tinted with the agent's identity colour) and the Body (swapped for a translucent, glowing copy while the
// agent is queued or starting) are cloned per copy before anything touches them; the clones are disposed with the desk, the
// template never.
//
// Clips (typing, reading, done, standing) switch with a short cross-fade while motion is allowed. A HELD clip is paused at frame 0,
// and under reduced motion every clip is held, so nothing about a finished agent keeps the render loop awake.

import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { OfficeClip } from '../officeModel';
import type { OfficeAssets } from './loadOfficeAssets';

const CLIPS: readonly OfficeClip[] = ['typing', 'reading', 'done', 'standing'];
/** Cross-fade between clips, seconds. */
export const CLIP_FADE_S = 0.35;
/**
 * The queued / starting figure: see-through, lit from within in the agent's colour lifted toward white, in horizontal scan bands —
 * the reference still's figure D (night-shift overview.png), a hologram of an agent that has not sat down yet.
 */
const GHOST_OPACITY = 0.42;
const GHOST_EMISSIVE = 0.75;
const GHOST_LIFT = 0.45;
/** Scan bands per metre of height (world space, so they do not swim as the clip moves the limbs). */
const GHOST_BANDS = 36;

/** Adds the scan bands to a ghost material: alpha dips in every other band of world height. */
function scanBands(mat: THREE.MeshStandardMaterial): void {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vMuxGhostY;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvMuxGhostY = (modelMatrix * vec4(transformed, 1.0)).y;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vMuxGhostY;')
      .replace(
        '#include <opaque_fragment>',
        `float muxBand = step(0.5, fract(vMuxGhostY * ${GHOST_BANDS.toFixed(1)}));\ndiffuseColor.a *= 0.45 + 0.55 * muxBand;\noutgoingLight *= 0.65 + 0.35 * muxBand;\n#include <opaque_fragment>`,
      );
  };
  mat.customProgramCacheKey = () => 'mux-office-ghost';
}

const noRaycast = () => undefined;

export interface Mannequin {
  root: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  setColor(color: THREE.Color): void;
  setGhost(on: boolean): void;
  setCollar(intensity: number): void;
  /** Scales the collar's glow (1 = its state's level): the close-up camera dims its own agent's collar as it arrives. */
  setCollarScale(scale: number): void;
  /**
   * Plays `clip`. `held` pauses it at frame 0; `animate` false cuts instead of cross-fading (and implies held). `phase` spreads the
   * loop start so neighbours do not type in step. Returns how long the change needs frames for (seconds; 0 = one frame).
   */
  play(clip: OfficeClip, o: { held: boolean; animate: boolean; phase: number }): number;
  dispose(): void;
}

export function createMannequin(assets: OfficeAssets, color: THREE.Color): Mannequin {
  const root = SkeletonUtils.clone(assets.agent.scene);
  root.name = 'AgentCopy';
  const owned: THREE.Material[] = [];
  let collar: THREE.MeshStandardMaterial | undefined;
  const bodies: { mesh: THREE.Mesh; solid: THREE.Material; ghost: THREE.MeshStandardMaterial }[] = [];

  root.traverse((o) => {
    // Clicks and hovers belong to the monitor: a skinned body is costly to raycast and never a target.
    o.raycast = noRaycast;
    if (!(o instanceof THREE.Mesh)) return;
    o.frustumCulled = false;
    const m = o.material as THREE.MeshStandardMaterial;
    if (m.name === assets.manifest.agent.collar.material) {
      collar = m.clone();
      owned.push(collar);
      o.material = collar;
    } else if (m.name === 'Body') {
      const solid = m.clone();
      const ghost = m.clone() as THREE.MeshStandardMaterial;
      ghost.transparent = true;
      ghost.opacity = GHOST_OPACITY;
      ghost.emissiveIntensity = GHOST_EMISSIVE;
      scanBands(ghost);
      owned.push(solid, ghost);
      o.material = solid;
      bodies.push({ mesh: o, solid, ghost });
    }
  });

  const mixer = new THREE.AnimationMixer(root);
  const actions = {} as Record<OfficeClip, THREE.AnimationAction>;
  for (const name of CLIPS) {
    const clip = THREE.AnimationClip.findByName(assets.agent.animations, name);
    if (clip) actions[name] = mixer.clipAction(clip);
  }
  let current: OfficeClip | undefined;
  let collarLevel = collar?.emissiveIntensity ?? 0;
  let collarScale = 1;

  const api: Mannequin = {
    root,
    mixer,
    setColor(c) {
      if (collar) {
        collar.color.copy(c);
        collar.emissive.copy(c);
      }
      const lifted = c.clone().lerp(new THREE.Color(1, 1, 1), GHOST_LIFT);
      for (const b of bodies) b.ghost.emissive.copy(lifted);
    },
    setGhost(on) {
      for (const b of bodies) b.mesh.material = on ? b.ghost : b.solid;
    },
    setCollar(intensity) {
      collarLevel = intensity;
      if (collar) collar.emissiveIntensity = collarLevel * collarScale;
    },
    setCollarScale(scale) {
      collarScale = scale;
      if (collar) collar.emissiveIntensity = collarLevel * collarScale;
    },
    play(clip, { held, animate, phase }) {
      const next = actions[clip];
      if (!next) return 0;
      const hold = held || !animate;
      const prev = current ? actions[current] : undefined;
      current = clip;
      if (!animate || !prev || prev === next) {
        // A cut: only this clip, at its start (held) or its phase.
        for (const a of Object.values(actions)) if (a !== next) a.stop();
        if (prev !== next || !next.isRunning() || next.paused !== hold) {
          next.reset();
          next.setEffectiveWeight(1);
          next.play();
          next.time = hold ? 0 : phase % next.getClip().duration;
          next.paused = hold;
        }
        mixer.update(0);
        return 0;
      }
      next.reset();
      next.setEffectiveWeight(1);
      next.time = hold ? 0 : phase % next.getClip().duration;
      next.paused = hold;
      next.fadeIn(CLIP_FADE_S);
      next.play();
      prev.fadeOut(CLIP_FADE_S);
      return CLIP_FADE_S + 0.05;
    },
    dispose() {
      mixer.stopAllAction();
      mixer.uncacheRoot(root);
      // SkeletonUtils.clone gives every copy its own Skeleton, and the renderer gives each Skeleton a bone texture on its first
      // draw. It is this copy's to free: otherwise every agent that leaves the room leaves a texture on the GPU until Office closes.
      root.traverse((o) => {
        if ((o as THREE.SkinnedMesh).isSkinnedMesh) (o as THREE.SkinnedMesh).skeleton.dispose();
      });
      for (const m of owned) m.dispose();
    },
  };
  api.setColor(color);
  return api;
}
