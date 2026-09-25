// Where the Night shift HUD puts each agent's tag (DESIGN §6.1 "Agents view styles"; night-shift overview.png). Pure: no DOM.
//
// A tag hangs over its desk's monitor on a stem. The nearest desk (smallest depth) is placed first, straight above its anchor on
// the shortest stem; each further tag climbs in small steps until it clears every tag already placed, so near tags stay close to
// their monitors and far ones rise above them — the way the reference still staggers its labels. A tag never leaves the stage
// sideways, and its stem is capped, after which it is placed where it is even if it touches another.

export interface TagInput {
  key: string;
  /** The anchor (the monitor's top edge) in stage pixels. */
  x: number;
  y: number;
  /** Distance from the camera: nearer tags are placed first. */
  depth: number;
  /** The pill's measured size. */
  width: number;
  height: number;
  /** Extra room above the pill that must stay clear too (the "Click to watch" hint of a hovered or focused tag). */
  above?: number;
}

export interface TagPlacement {
  key: string;
  /** The pill's top-left corner in stage pixels. */
  left: number;
  top: number;
  /** Stem length: from the pill's bottom edge down to the anchor. */
  stem: number;
}

export interface TagPlacementOptions {
  stemMin?: number;
  step?: number;
  stemMax?: number;
  /** Clearance between pills, horizontally and vertically. */
  marginX?: number;
  marginY?: number;
  /** How far inside the stage's left and right edges a pill stays. */
  inset?: number;
}

interface Box {
  l: number;
  t: number;
  r: number;
  b: number;
}

const overlaps = (a: Box, b: Box, mx: number, my: number) => a.l < b.r + mx && b.l < a.r + mx && a.t < b.b + my && b.t < a.b + my;

export function placeTags(tags: readonly TagInput[], stageWidth: number, o: TagPlacementOptions = {}): Map<string, TagPlacement> {
  const stemMin = o.stemMin ?? 14;
  const step = o.step ?? 4;
  const stemMax = o.stemMax ?? 200;
  const mx = o.marginX ?? 8;
  const my = o.marginY ?? 6;
  const inset = o.inset ?? 8;
  const placed: Box[] = [];
  const out = new Map<string, TagPlacement>();
  const order = [...tags].sort((a, b) => a.depth - b.depth || a.x - b.x);
  for (const t of order) {
    const maxLeft = Math.max(inset, stageWidth - inset - t.width);
    const left = Math.min(maxLeft, Math.max(inset, t.x - t.width / 2));
    const above = t.above ?? 0;
    let stem = stemMin;
    const boxAt = (s: number): Box => ({ l: left, r: left + t.width, t: t.y - s - t.height - above, b: t.y - s });
    while (stem + step <= stemMax && placed.some((p) => overlaps(boxAt(stem), p, mx, my))) stem += step;
    placed.push(boxAt(stem));
    out.set(t.key, { key: t.key, left, top: t.y - stem - t.height, stem });
  }
  return out;
}
