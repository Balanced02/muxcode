// Where the Night shift office puts its desks (DESIGN §6.1 "Agents view styles"): one straight bench for 1-3 agents, two angled pods
// for 4-8, six desks reproducing the reference still's stations, seats left to right, and never more than eight.
import { describe, expect, it } from 'vitest';
import {
  BENCH_Z, DESK_PITCH, POD_ANGLE_DEG, deskCorners, deskLayout,
} from '../../../../../src/renderer/src/components/session/agents/office/officeLayout';

const RAD = Math.PI / 180;

describe('deskLayout', () => {
  it('has one desk per agent, 0 to 8, and never more', () => {
    expect(deskLayout(0)).toEqual([]);
    for (let n = 1; n <= 8; n++) expect(deskLayout(n)).toHaveLength(n);
    expect(deskLayout(12)).toHaveLength(8);
    expect(deskLayout(-2)).toEqual([]);
  });

  it('puts 1 to 3 desks on one straight bench facing the window, centred, a pitch apart', () => {
    for (let n = 1; n <= 3; n++) {
      const d = deskLayout(n);
      for (const [i, p] of d.entries()) {
        expect(p).toMatchObject({ group: 'bench', station: i, yaw: 0, z: BENCH_Z });
        expect(p.x).toBeCloseTo((i - (n - 1) / 2) * DESK_PITCH, 9);
      }
    }
    expect(deskLayout(1)[0]!.x).toBeCloseTo(0, 9);
  });

  it('reproduces the reference still with six desks: two pods of three at ±52°, inner stations at (∓0.746, −2.369)', () => {
    const d = deskLayout(6);
    const left = d.filter((p) => p.group === 'left');
    const right = d.filter((p) => p.group === 'right');
    expect(left).toHaveLength(3);
    expect(right).toHaveLength(3);
    for (const p of left) expect(p.yaw).toBeCloseTo(POD_ANGLE_DEG * RAD, 9);
    for (const p of right) expect(p.yaw).toBeCloseTo(-POD_ANGLE_DEG * RAD, 9);
    const innerL = left.find((p) => p.station === 0)!;
    const innerR = right.find((p) => p.station === 0)!;
    expect(innerL.x).toBeCloseTo(-0.746, 3);
    expect(innerL.z).toBeCloseTo(-2.369, 3);
    expect(innerR.x).toBeCloseTo(0.746, 3);
    expect(innerR.z).toBeCloseTo(-2.369, 3);
    // The still's pod centres are the middle stations.
    expect(left.find((p) => p.station === 1)).toMatchObject({ x: expect.closeTo(-1.62, 3), z: expect.closeTo(-1.25, 3) });
    expect(right.find((p) => p.station === 1)).toMatchObject({ x: expect.closeTo(1.62, 3), z: expect.closeTo(-1.25, 3) });
  });

  it('grows the pods outward, a pitch between neighbours along each run: 4 → 2 + 2, 5 → 3 + 2, 8 → 4 + 4', () => {
    const split = (n: number) => [deskLayout(n).filter((p) => p.group === 'left').length, deskLayout(n).filter((p) => p.group === 'right').length];
    expect(split(4)).toEqual([2, 2]);
    expect(split(5)).toEqual([3, 2]);
    expect(split(7)).toEqual([4, 3]);
    expect(split(8)).toEqual([4, 4]);
    for (const side of ['left', 'right'] as const) {
      const run = deskLayout(8).filter((p) => p.group === side).sort((a, b) => a.station - b.station);
      for (let i = 1; i < run.length; i++) {
        expect(Math.hypot(run[i]!.x - run[i - 1]!.x, run[i]!.z - run[i - 1]!.z)).toBeCloseTo(DESK_PITCH, 9);
        // Outward runs toward the camera (+z).
        expect(run[i]!.z).toBeGreaterThan(run[i - 1]!.z);
      }
    }
  });

  it('gives seats left to right as the overview camera sees them', () => {
    for (let n = 1; n <= 8; n++) {
      const xs = deskLayout(n).map((p) => p.x);
      for (let i = 1; i < xs.length; i++) expect(xs[i]!).toBeGreaterThan(xs[i - 1]!);
    }
  });

  it('frames each desk by eight corners for the camera fit', () => {
    expect(deskCorners(deskLayout(5))).toHaveLength(40);
    const [bench] = deskLayout(1);
    const ys = new Set(deskCorners([bench!]).map((c) => c[1]));
    expect([...ys].sort()).toEqual([0, 1.45]);
  });
});
