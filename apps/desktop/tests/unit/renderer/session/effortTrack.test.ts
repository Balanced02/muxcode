// Geometry of the Effort dragger (renderer components/session/effortTrack.ts; DESIGN §6.1). Seven stops spread over a track inset by the
// thumb's radius: a pointer snaps to the nearest stop the model accepts, a pointer past either end parks on that end, and the keyboard
// steps between enabled stops without wrapping.
import { describe, expect, it } from 'vitest';
import { edgeStop, stepStop, stopAtPoint, stopFraction } from '../../../../src/renderer/src/components/session/effortTrack';

/** The effort popover, measured: a 312 px track with a 14 px thumb, so the stops span 298 px from x = 107 to x = 405. */
const TRACK = { left: 100, width: 312 };
const INSET = 7;
const STEP = (TRACK.width - INSET * 2) / 6;
/** Viewport x of stop `i` (+ an optional nudge in px). */
const at = (i: number, nudge = 0) => TRACK.left + INSET + i * STEP + nudge;

const ALL = [true, true, true, true, true, true, true];
/** A model without xhigh: Extra high, Max and Ultracode are drawn but not reachable. */
const BASE = [true, true, true, true, false, false, false];

describe('stopFraction', () => {
  it('spreads the stops evenly, ends included', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((i) => stopFraction(i, 7))).toEqual([0, 1 / 6, 2 / 6, 0.5, 4 / 6, 5 / 6, 1]);
  });

  it('clamps an index outside the track and copes with a single stop', () => {
    expect(stopFraction(-3, 7)).toBe(0);
    expect(stopFraction(9, 7)).toBe(1);
    expect(stopFraction(0, 1)).toBe(0);
    expect(stopFraction(0, 0)).toBe(0);
  });
});

describe('stopAtPoint', () => {
  it('snaps to the stop under the pointer', () => {
    for (const i of [0, 1, 2, 3, 4, 5, 6]) expect(stopAtPoint(at(i), TRACK, ALL, INSET)).toBe(i);
  });

  it('snaps to the nearest one from between two stops', () => {
    expect(stopAtPoint(at(2, 12), TRACK, ALL, INSET)).toBe(2);   // 12 px past Medium, 37 px short of High
    expect(stopAtPoint(at(2, 38), TRACK, ALL, INSET)).toBe(3);
    // An exact tie keeps the lower stop, so the same position reads the same dragging left or right.
    expect(stopAtPoint(at(2.5), TRACK, ALL, INSET)).toBe(2);
  });

  it('parks on the ends when the pointer runs past the track (a drag that left the popover)', () => {
    expect(stopAtPoint(TRACK.left - 400, TRACK, ALL, INSET)).toBe(0);
    expect(stopAtPoint(TRACK.left + TRACK.width + 900, TRACK, ALL, INSET)).toBe(6);
    expect(stopAtPoint(Number.NEGATIVE_INFINITY, TRACK, ALL, INSET)).toBe(0);
  });

  it('never lands on a stop the model does not accept', () => {
    expect(stopAtPoint(at(4), TRACK, BASE, INSET)).toBe(3);   // Extra high is drawn, High is what it picks
    expect(stopAtPoint(at(6), TRACK, BASE, INSET)).toBe(3);
    expect(stopAtPoint(at(0), TRACK, BASE, INSET)).toBe(0);
    // A model with no effort setting at all: only Default is reachable, wherever the pointer goes.
    expect(stopAtPoint(at(5), TRACK, [true, false, false, false, false, false, false], INSET)).toBe(0);
  });

  it('survives a track with no width (a popover measured before it is laid out) and an empty scale', () => {
    expect(stopAtPoint(500, { left: 0, width: 0 }, ALL, INSET)).toBe(0);
    expect(stopAtPoint(500, { left: 0, width: 10 }, ALL, INSET)).toBe(0);   // narrower than the thumb: no usable span
    expect(stopAtPoint(500, TRACK, [false, false], INSET)).toBe(-1);
    expect(stopAtPoint(500, TRACK, [], INSET)).toBe(-1);
  });

  it('measures from the track edge, inset or not', () => {
    expect(stopAtPoint(TRACK.left + TRACK.width / 2, TRACK, ALL)).toBe(3);
    expect(stopAtPoint(TRACK.left + 1, TRACK, ALL, 0)).toBe(0);
  });
});

describe('stepStop and edgeStop', () => {
  it('moves one stop at a time and stays put at the ends', () => {
    expect(stepStop(2, 1, ALL)).toBe(3);
    expect(stepStop(2, -1, ALL)).toBe(1);
    expect(stepStop(6, 1, ALL)).toBe(6);   // a slider does not wrap
    expect(stepStop(0, -1, ALL)).toBe(0);
  });

  it('skips the stops the model does not accept', () => {
    expect(stepStop(3, 1, BASE)).toBe(3);   // High is the last one it accepts
    expect(stepStop(6, -1, BASE)).toBe(3);   // from a stop it cannot stand on, back to the nearest it can
    expect(stepStop(4, 1, [true, true, false, true, false, false, true])).toBe(6);
  });

  it('lands on the first and last enabled stops', () => {
    expect(edgeStop('first', ALL)).toBe(0);
    expect(edgeStop('last', ALL)).toBe(6);
    expect(edgeStop('last', BASE)).toBe(3);
    expect(edgeStop('first', [false, false, true, true])).toBe(2);
    expect(edgeStop('first', [false, false])).toBe(-1);
  });
});
