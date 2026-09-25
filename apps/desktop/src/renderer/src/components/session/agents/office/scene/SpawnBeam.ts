// The shaft of light a queued or starting agent stands in (DESIGN §6.1 "Agents view styles", Night shift; the reference still's
// figure D, night-shift overview.png): a narrow cone from the ceiling spot that widens and thins toward the floor, and a thin ring
// on the floor, both additive in the agent's identity colour lifted toward white (the still's lavender, not a saturated tube). The
// cone fades out before it meets the ceiling, so it never ends in a hard edge, and it is faint enough that a workflow with several
// queued agents reads as a few soft spots rather than a row of neon columns. The ring breathes only while motion is allowed; under
// reduced motion it holds still. Lazy chunk only; each desk owns one and disposes it.

import * as THREE from 'three';

export interface SpawnBeam {
  group: THREE.Group;
  setColor(color: THREE.Color): void;
  /** Advances the ring's breath (seconds of scene time); a still beam is left as it is. */
  update(t: number, animate: boolean): void;
  dispose(): void;
}

/** The room's ceiling (office-room.glb `Ceiling`, y = 3.3 m): the cone stops just under it. */
const BEAM_HEIGHT = 3.2;
const RADIUS_TOP = 0.07;
/** Narrower than the ring: the shaft lands inside its pool (closeup review: a 0.4 m base read as a solid cone over two desks). */
const RADIUS_FLOOR = 0.34;
const RING_RADIUS = 0.42;

const noRaycast = () => undefined;

/**
 * A 4 × 256 vertical alpha ramp (top of the canvas = top of the cone, cylinder UVs run v = 1 at the top with flipY): clear at the
 * ceiling, a bright spot just under it, a faint body, a little pooling at the floor, clear at the very base.
 */
function rampTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 256;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(0.05, 'rgba(255,255,255,0.75)');
  grad.addColorStop(0.22, 'rgba(255,255,255,0.24)');
  grad.addColorStop(0.6, 'rgba(255,255,255,0.09)');
  grad.addColorStop(0.93, 'rgba(255,255,255,0.2)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

/** The agent colour lifted toward white: the beam reads as light, not paint. */
function beamTint(c: THREE.Color): THREE.Color {
  return c.clone().lerp(new THREE.Color(1, 1, 1), 0.35);
}

export function createSpawnBeam(color: THREE.Color): SpawnBeam {
  const group = new THREE.Group();
  group.name = 'SpawnBeam';
  const ramp = rampTexture();
  const beamGeo = new THREE.CylinderGeometry(RADIUS_TOP, RADIUS_FLOOR, BEAM_HEIGHT, 48, 1, true);
  const beamMat = new THREE.MeshBasicMaterial({
    alphaMap: ramp, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false,
  });
  const beam = new THREE.Mesh(beamGeo, beamMat);
  beam.position.y = BEAM_HEIGHT / 2;
  beam.raycast = noRaycast;
  beam.renderOrder = 2;
  const ringGeo = new THREE.TorusGeometry(RING_RADIUS, 0.009, 8, 72);
  const ringMat = new THREE.MeshBasicMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.012;
  ring.raycast = noRaycast;
  // A soft pool of light inside the ring, so the figure stands on something.
  const poolGeo = new THREE.CircleGeometry(RING_RADIUS, 48);
  const poolMat = new THREE.MeshBasicMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.1 });
  const pool = new THREE.Mesh(poolGeo, poolMat);
  pool.rotation.x = -Math.PI / 2;
  pool.position.y = 0.006;
  pool.raycast = noRaycast;
  group.add(beam, pool, ring);

  const api: SpawnBeam = {
    group,
    setColor(c) {
      const tint = beamTint(c);
      beamMat.color.copy(tint).multiplyScalar(0.16);
      poolMat.color.copy(tint);
      ringMat.color.copy(tint).multiplyScalar(2.2);
    },
    update(t, animate) {
      if (!animate) return;
      const breath = 0.5 + 0.5 * Math.sin(t * 2.4);
      ring.scale.setScalar(1 + 0.05 * breath);
      ringMat.opacity = 0.6 + 0.4 * breath;
    },
    dispose() {
      beamGeo.dispose();
      ringGeo.dispose();
      poolGeo.dispose();
      beamMat.dispose();
      ringMat.dispose();
      poolMat.dispose();
      ramp.dispose();
    },
  };
  api.setColor(color);
  return api;
}
