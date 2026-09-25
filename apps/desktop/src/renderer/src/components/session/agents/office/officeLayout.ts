// Where the Night shift office puts its desks (DESIGN §6.1 "Agents view styles", Night shift). Pure: no three, no React — the lazy
// scene places desk clones from this, and the camera frames their bounds.
//
// One desk per agent, 1 to 8 (office/officeSeats.ts decides who gets one). The room was built around the reference still's two
// angled pods of three (designs/agents-view/night-shift; manifest.json `desk.pitch`): each pod is a straight run of desks at the
// manifest's pitch, turned 52° toward the middle of the room, and the two runs meet at their inner stations. Fewer desks drop the
// outer ones; more than six grow each run outward, toward the camera. Three or fewer read better as one straight bench facing the
// window. Nothing here is baked at a fixed count: every station is computed.

/** Metres between desk centres along a run (manifest.json `desk.pitch`). */
export const DESK_PITCH = 1.42;
/** How far each pod is turned toward the middle, in degrees. */
export const POD_ANGLE_DEG = 52;
/** The reference still's pods: their centres on the floor, and the station offsets along each run (-1, 0, +1 pitch). */
const POD_CENTER_X = 1.62;
const POD_CENTER_Z = -1.25;
/** One straight bench, facing the window, for 1 to 3 agents. */
export const BENCH_Z = -1.8;

const RAD = Math.PI / 180;
const COS = Math.cos(POD_ANGLE_DEG * RAD);
const SIN = Math.sin(POD_ANGLE_DEG * RAD);

/** A pod's innermost station (nearest the middle of the room), and the unit step from there toward the pod's outer end. */
export const POD_INNER = {
  left: { x: -POD_CENTER_X + DESK_PITCH * COS, z: POD_CENTER_Z - DESK_PITCH * SIN },
  right: { x: POD_CENTER_X - DESK_PITCH * COS, z: POD_CENTER_Z - DESK_PITCH * SIN },
} as const;
export const POD_OUTWARD = {
  left: { x: -COS, z: SIN },
  right: { x: COS, z: SIN },
} as const;

export interface DeskPlacement {
  /** Floor position of the desk's origin (three.js metres, +Y up). */
  x: number;
  z: number;
  /** Rotation about +Y in radians: the desk's agent faces its local -Z. */
  yaw: number;
  group: 'bench' | 'left' | 'right';
  /** Station index along its run, 0 = the inner end (bench: left to right). */
  station: number;
}

/**
 * The desks for `n` agents, in seat order: left to right as the overview camera sees them. n is clamped to 0..8.
 * 1-3: one bench at z = BENCH_Z. 4-8: left pod ceil(n/2), right pod the rest; station j of a pod sits at its inner station plus
 * j pitches outward, and seats run from the left pod's outer end to its inner one, then the right pod's inner end outward.
 */
export function deskLayout(n: number): DeskPlacement[] {
  const count = Math.max(0, Math.min(8, Math.floor(n)));
  if (count === 0) return [];
  if (count <= 3) {
    return Array.from({ length: count }, (_, i) => ({ x: (i - (count - 1) / 2) * DESK_PITCH, z: BENCH_Z, yaw: 0, group: 'bench' as const, station: i }));
  }
  const m = Math.ceil(count / 2);
  const station = (side: 'left' | 'right', j: number): DeskPlacement => ({
    x: POD_INNER[side].x + j * DESK_PITCH * POD_OUTWARD[side].x,
    z: POD_INNER[side].z + j * DESK_PITCH * POD_OUTWARD[side].z,
    yaw: (side === 'left' ? POD_ANGLE_DEG : -POD_ANGLE_DEG) * RAD,
    group: side,
    station: j,
  });
  const out: DeskPlacement[] = [];
  for (let j = m - 1; j >= 0; j--) out.push(station('left', j));
  for (let j = 0; j < count - m; j++) out.push(station('right', j));
  return out;
}

/**
 * What the overview camera keeps in frame of each desk, in the desk's own space (metres): the monitor (±0.38 m wide, 1.41 m tall)
 * with its tag above, and the seated agent and chair behind it. The desk top's outer ends (±0.7 m) may crop at the edges of the
 * frame, as they do in the reference still: framing them too would shrink every desk for two table corners.
 */
export const DESK_EXTENT = { x: [-0.45, 0.45], y: [0, 1.45], z: [-0.7, 0.75] } as const;

/** The eight corners of each desk's footprint, in room space: what the overview camera must keep in frame. */
export function deskCorners(desks: readonly DeskPlacement[]): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (const d of desks) {
    const c = Math.cos(d.yaw);
    const s = Math.sin(d.yaw);
    for (const lx of DESK_EXTENT.x) {
      for (const lz of DESK_EXTENT.z) {
        // Rotation about +Y: x' = x cos + z sin, z' = -x sin + z cos.
        const wx = d.x + lx * c + lz * s;
        const wz = d.z - lx * s + lz * c;
        for (const y of DESK_EXTENT.y) out.push([wx, y, wz]);
      }
    }
  }
  return out;
}
