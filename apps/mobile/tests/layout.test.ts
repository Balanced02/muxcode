// The tablet layout's arithmetic (src/layout/windowClass.ts, selection.ts; DESIGN §6.17 "On a tablet"), pinned to the windows it was
// chosen for. Widths are points, as `useWindowDimensions` reports them: iPad mini 744 × 1133, iPad and iPad Air 11-inch 820 × 1180,
// iPad Pro 11-inch 834 × 1210, iPad Air 13-inch 1024 × 1366, iPad Pro 13-inch 1032 × 1376; the largest iPhone is 440 wide.

import { describe, expect, it } from 'vitest';

import { selectSession, splitSelection } from '@mobile/layout/selection';
import {
  LIST_PANE_MAX,
  LIST_PANE_MIN,
  RAIL_WIDTH,
  READABLE_WIDTH,
  REGULAR_MIN_WIDTH,
  TILE_GAP,
  TILE_MIN,
  listPaneWidth,
  readableGutter,
  tileWidth,
  wallColumns,
  windowClass,
} from '@mobile/layout/windowClass';

describe('the window class', () => {
  it('keeps every phone on the phone layout', () => {
    for (const width of [320, 375, 393, 402, 430, 440]) expect(windowClass(width)).toBe('compact');
  });

  it('gives every iPad full screen the tablet layout, in either orientation', () => {
    for (const [portrait, landscape] of [[744, 1133], [820, 1180], [834, 1210], [1024, 1366], [1032, 1376]] as const) {
      expect(windowClass(portrait)).toBe('regular');
      expect(windowClass(landscape)).toBe('regular');
    }
  });

  it('decides on the window, so a narrow Split View or Slide Over window is a phone again', () => {
    // A Slide Over window, a third of a split and a half of a split on an 11-inch iPad in landscape.
    for (const width of [320, 375, 507, 590, 678]) expect(windowClass(width)).toBe('compact');
    expect(windowClass(REGULAR_MIN_WIDTH - 1)).toBe('compact');
    expect(windowClass(REGULAR_MIN_WIDTH)).toBe('regular');
  });
});

describe('the list beside a detail', () => {
  it('is a third of the room, never under 300 or over 380', () => {
    expect(listPaneWidth(744 - RAIL_WIDTH)).toBe(LIST_PANE_MIN);
    expect(listPaneWidth(1032 - RAIL_WIDTH)).toBe(346);
    expect(listPaneWidth(1376 - RAIL_WIDTH)).toBe(LIST_PANE_MAX);
  });

  it('leaves the open session at least a phone\'s width on the narrowest tablet window', () => {
    const content = REGULAR_MIN_WIDTH - RAIL_WIDTH;
    expect(content - listPaneWidth(content)).toBeGreaterThanOrEqual(320);
    // iPad mini in portrait, the narrowest full-screen iPad: the session gets an iPhone's width.
    expect(744 - RAIL_WIDTH - listPaneWidth(744 - RAIL_WIDTH)).toBeGreaterThanOrEqual(370);
  });
});

describe('the readable measure', () => {
  it('is the gutter it always was on a phone', () => {
    expect(readableGutter(393, 14)).toBe(14);
    expect(readableGutter(0, 14)).toBe(14);
    expect(readableGutter(READABLE_WIDTH, 14)).toBe(14);
  });

  it('centres a 760-point column once the room is wider than that and its gutters', () => {
    const pane = 1376 - RAIL_WIDTH - listPaneWidth(1376 - RAIL_WIDTH);
    const gutter = readableGutter(pane, 14);
    expect(pane - gutter * 2).toBeLessThanOrEqual(READABLE_WIDTH);
    expect(pane - gutter * 2).toBeGreaterThan(READABLE_WIDTH - 2);
    // A pushed session, full screen on a 13-inch iPad in landscape, is held to the same measure.
    expect(1376 - readableGutter(1376, 14) * 2).toBe(READABLE_WIDTH);
  });

  it('takes the measure it is given', () => {
    expect(readableGutter(1000, 20, 640)).toBe(180);
  });
});

describe('the Agents wall', () => {
  const across = (width: number) => width - 14 * 2;

  it('is two tiles across on every phone, at the width the wall always drew them', () => {
    for (const width of [320, 375, 393, 440]) expect(wallColumns(across(width))).toBe(2);
    // The phone's own arithmetic before tablets: floor((width - cardGutter * 2 - 8) / 2).
    expect(tileWidth(across(393), 2)).toBe(Math.floor((393 - 14 * 2 - 8) / 2));
  });

  it('fits more on a tablet, never narrower than the minimum and never more than four', () => {
    expect(wallColumns(across(744))).toBe(3);
    expect(wallColumns(across(1032))).toBe(4);
    expect(wallColumns(across(1376))).toBe(4);
    for (const width of [744, 820, 1032, 1180, 1376]) {
      const columns = wallColumns(across(width));
      expect(tileWidth(across(width), columns)).toBeGreaterThanOrEqual(TILE_MIN);
      expect(columns * tileWidth(across(width), columns) + (columns - 1) * TILE_GAP).toBeLessThanOrEqual(across(width));
    }
  });
});

describe("the split's selection", () => {
  it('opens, moves and closes, and outlives whoever set it', () => {
    selectSession(undefined);
    expect(splitSelection.getState().selected).toBeUndefined();
    selectSession('c-1');
    expect(splitSelection.getState().selected).toBe('c-1');
    selectSession('c-2');
    expect(splitSelection.getState().selected).toBe('c-2');
    selectSession(undefined);
    expect(splitSelection.getState().selected).toBeUndefined();
  });

  it('does not notify when the same session is chosen again', () => {
    selectSession('c-3');
    let calls = 0;
    const off = splitSelection.subscribe(() => (calls += 1));
    selectSession('c-3');
    expect(calls).toBe(0);
    selectSession('c-4');
    expect(calls).toBe(1);
    off();
    selectSession(undefined);
  });
});
