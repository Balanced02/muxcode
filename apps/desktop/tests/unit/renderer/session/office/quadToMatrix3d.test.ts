// The close-up's crisp DOM monitor is laid over the projected Screen with a CSS matrix3d (DESIGN §6.1 "Agents view styles";
// night-shift closeup.png): the matrix must carry the element's four corners exactly onto the screen's four projected corners.
import { describe, expect, it } from 'vitest';
import { mapPoint, quadToMatrix3d, type Point } from '../../../../../src/renderer/src/components/session/agents/office/quadToMatrix3d';

const W = 1024;
const H = 640;

/** Applies a CSS matrix3d (column-major) to (x, y, 0, 1) with the perspective divide. */
function apply(matrix: string, x: number, y: number): [number, number] {
  const m = matrix.slice('matrix3d('.length, -1).split(',').map(Number);
  expect(m).toHaveLength(16);
  const X = m[0]! * x + m[4]! * y + m[12]!;
  const Y = m[1]! * x + m[5]! * y + m[13]!;
  const Wh = m[3]! * x + m[7]! * y + m[15]!;
  return [X / Wh, Y / Wh];
}

const CORNERS: [number, number][] = [[0, 0], [W, 0], [W, H], [0, H]];

describe('quadToMatrix3d', () => {
  it('maps the corners onto a perspective quad (a monitor seen at an angle) within 1e-6', () => {
    const quad: [Point, Point, Point, Point] = [[300, 120], [890, 170], [860, 560], [310, 470]];
    const matrix = quadToMatrix3d(W, H, quad)!;
    expect(matrix).toMatch(/^matrix3d\(/);
    CORNERS.forEach(([x, y], i) => {
      const [px, py] = apply(matrix, x, y);
      expect(px).toBeCloseTo(quad[i]![0], 6);
      expect(py).toBeCloseTo(quad[i]![1], 6);
      const [mx, my] = mapPoint(W, H, quad, x, y);
      expect(mx).toBeCloseTo(quad[i]![0], 6);
      expect(my).toBeCloseTo(quad[i]![1], 6);
    });
  });

  it('handles a parallelogram (no perspective) as an affine map', () => {
    const quad: [Point, Point, Point, Point] = [[10, 20], [522, 20], [522, 340], [10, 340]];
    const matrix = quadToMatrix3d(W, H, quad)!;
    CORNERS.forEach(([x, y], i) => {
      const [px, py] = apply(matrix, x, y);
      expect(px).toBeCloseTo(quad[i]![0], 6);
      expect(py).toBeCloseTo(quad[i]![1], 6);
    });
    // Halfway across the element is halfway across the quad.
    expect(apply(matrix, W / 2, H / 2)[0]).toBeCloseTo(266, 6);
  });

  it('gives nothing for an empty element or a degenerate quad', () => {
    expect(quadToMatrix3d(0, H, [[0, 0], [1, 0], [1, 1], [0, 1]])).toBeUndefined();
    expect(quadToMatrix3d(W, H, [[5, 5], [5, 5], [5, 5], [5, 5]])).toBeUndefined();
  });
});
