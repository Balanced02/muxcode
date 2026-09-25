// The Night shift close-up lays a crisp DOM monitor exactly over the desk's screen (DESIGN §6.1 "Agents view styles"; night-shift
// closeup.png): the scene projects the Screen mesh's four corners to stage pixels, and this finds the CSS `matrix3d` that maps a
// width × height box onto that quadrilateral — a 2D projective transform (a homography), which CSS expresses as a 4 × 4 matrix with
// the perspective terms in its last row. Pure: no DOM, no three.

export type Point = readonly [number, number];

/** The homography [a b c; d e f; g h 1] taking the unit square (0,0) (1,0) (1,1) (0,1) to p0 p1 p2 p3 (Heckbert's square-to-quad). */
function squareToQuad(p0: Point, p1: Point, p2: Point, p3: Point): number[] {
  const [x0, y0] = p0;
  const [x1, y1] = p1;
  const [x2, y2] = p2;
  const [x3, y3] = p3;
  const sx = x0 - x1 + x2 - x3;
  const sy = y0 - y1 + y2 - y3;
  if (Math.abs(sx) < 1e-12 && Math.abs(sy) < 1e-12) {
    // A parallelogram: affine.
    return [x1 - x0, x3 - x0, x0, y1 - y0, y3 - y0, y0, 0, 0];
  }
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / det;
  const h = (dx1 * sy - sx * dy1) / det;
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h];
}

/**
 * The CSS `matrix3d(...)` that maps an element of `width` × `height` (with `transform-origin: 0 0`) so its corners land on `quad`:
 * top-left, top-right, bottom-right, bottom-left, in the element's containing block's pixels. Undefined for a degenerate quad.
 */
export function quadToMatrix3d(width: number, height: number, quad: readonly [Point, Point, Point, Point]): string | undefined {
  if (!(width > 0) || !(height > 0)) return undefined;
  // A quad with (next to) no area — the screen edge-on, or not projected yet — has no sensible mapping: show nothing.
  if (Math.abs(quadArea(quad)) < 1) return undefined;
  const [a, b, c, d, e, f, g, h] = squareToQuad(quad[0], quad[1], quad[2], quad[3]);
  // Scale the element's pixels to the unit square first: (X, Y) → (X / width, Y / height).
  const m = [a / width, b / height, c, d / width, e / height, f, g / width, h / height];
  if (!m.every(Number.isFinite)) return undefined;
  const [A, B, C, D, E, F, G, H] = m as [number, number, number, number, number, number, number, number];
  // Column-major: x' = (A x + B y + C) / w, y' = (D x + E y + F) / w, w = G x + H y + 1; z passes through.
  const cols = [A, D, 0, G, B, E, 0, H, 0, 0, 1, 0, C, F, 0, 1];
  return `matrix3d(${cols.map((v) => (Math.abs(v) < 1e-15 ? 0 : v)).join(',')})`;
}

/** The quad's signed area (shoelace), px². */
function quadArea(q: readonly [Point, Point, Point, Point]): number {
  let a = 0;
  for (let i = 0; i < 4; i++) {
    const [x0, y0] = q[i]!;
    const [x1, y1] = q[(i + 1) % 4]!;
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

/** Applies the homography behind quadToMatrix3d to a point: for tests and for hit-testing the projected screen. */
export function mapPoint(width: number, height: number, quad: readonly [Point, Point, Point, Point], x: number, y: number): [number, number] {
  const [a, b, c, d, e, f, g, h] = squareToQuad(quad[0], quad[1], quad[2], quad[3]);
  const u = x / width;
  const v = y / height;
  const w = g * u + h * v + 1;
  return [(a * u + b * v + c) / w, (d * u + e * v + f) / w];
}
