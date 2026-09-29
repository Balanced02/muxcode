// Where a session window opens (main/windows/geometry.ts, ARCHITECTURE §5.10 session windows, DESIGN §6.20).
import { describe, expect, it } from 'vitest';
import { DEFAULT_SESSION_WINDOW_SIZE, MIN_SESSION_WINDOW_SIZE, type Rect } from '../../../../src/main/windowState';
import {
  CASCADE_STEP, cascadeFrom, clampInto, placeAtCursor, pointerOutside, sessionWindowBounds, TITLE_BAR_HEIGHT, workAreaAt,
} from '../../../../src/main/windows/geometry';

// A 13-inch laptop (its work area below the menu bar), an external display to its left and above it (negative origin), and one to its right.
const laptop: Rect = { x: 0, y: 25, width: 1512, height: 920 };
const left: Rect = { x: -2560, y: -400, width: 2560, height: 1415 };
const right: Rect = { x: 1512, y: 0, width: 1920, height: 1055 };
const displays = [laptop, left, right];
const size = { width: 1100, height: 760 };
const inside = (r: Rect, area: Rect) => r.x >= area.x && r.y >= area.y && r.x + r.width <= area.x + area.width && r.y + r.height <= area.y + area.height;

describe('session window placement', () => {
  it('finds the display under a point, else the nearest one', () => {
    expect(workAreaAt({ x: 10, y: 100 }, displays)).toBe(laptop);
    expect(workAreaAt({ x: -100, y: -300 }, displays)).toBe(left);
    expect(workAreaAt({ x: 2000, y: 500 }, displays)).toBe(right);
    expect(workAreaAt({ x: 700, y: 5 }, displays)).toBe(laptop);           // the menu bar is outside every work area: the nearest
    expect(workAreaAt({ x: 9000, y: 9000 }, displays)).toBe(right);
    expect(workAreaAt({ x: 0, y: 0 }, [])).toBeUndefined();
  });

  it('a tear-off puts the title bar under the pointer, and keeps it on that display', () => {
    const r = placeAtCursor({ x: 700, y: 120 }, size, displays);
    expect(r).toEqual({ x: 700 - 550, y: 120 - TITLE_BAR_HEIGHT / 2, ...size });
    // Too low for its height: lifted until it fits, the pointer still over it.
    expect(placeAtCursor({ x: 700, y: 400 }, size, displays)).toEqual({ x: 150, y: 945 - 760, ...size });
    // Near an edge: pulled back onto the display the pointer is on, title bar and all.
    for (const cursor of [{ x: 5, y: 30 }, { x: 1505, y: 940 }, { x: -2555, y: -395 }, { x: -5, y: 1000 }, { x: 3400, y: 1050 }]) {
      const at = placeAtCursor(cursor, size, displays);
      const area = workAreaAt(cursor, displays)!;
      expect(inside(at, area), JSON.stringify(cursor)).toBe(true);
    }
    // On the display to the left, with its negative origin.
    expect(placeAtCursor({ x: -1280, y: 0 }, size, displays)).toEqual({ x: -1830, y: -20, ...size });
    // Larger than the display: shrunk to it, never below the minimum.
    expect(placeAtCursor({ x: 700, y: 400 }, { width: 4000, height: 3000 }, [laptop])).toEqual(laptop);
    expect(placeAtCursor({ x: 700, y: 400 }, { width: 100, height: 100 }, [laptop]))
      .toEqual({ x: 700 - MIN_SESSION_WINDOW_SIZE.width / 2, y: 380, ...MIN_SESSION_WINDOW_SIZE });
  });

  it('a new window cascades from the one that asked, on its display, clamped', () => {
    expect(cascadeFrom({ x: 100, y: 100, width: 1360, height: 860 }, size, displays)).toEqual({ x: 128, y: 128, ...size });
    expect(CASCADE_STEP).toBe(28);
    // From a maximised main: the cascade stays on the display.
    expect(inside(cascadeFrom(laptop, size, displays), laptop)).toBe(true);
    // From a window on the left display.
    const r = cascadeFrom({ x: -2400, y: -300, width: 1300, height: 900 }, size, displays);
    expect(r).toEqual({ x: -2372, y: -272, ...size });
    expect(inside(cascadeFrom({ x: -1200, y: 500, width: 1200, height: 500 }, size, displays), left)).toBe(true);
  });

  it('clamps into a work area without ever losing its top-left', () => {
    expect(clampInto({ x: 1400, y: 900, width: 600, height: 500 }, laptop)).toEqual({ x: 912, y: 445, width: 600, height: 500 });
    const tiny: Rect = { x: 0, y: 0, width: 500, height: 400 };
    expect(clampInto({ x: 50, y: 50, width: 700, height: 700 }, tiny)).toEqual({ x: 0, y: 0, ...MIN_SESSION_WINDOW_SIZE });
  });

  it('a drag counts as let go outside only against the window it started in', () => {
    const main: Rect = { x: 0, y: 25, width: 1512, height: 920 };
    expect(pointerOutside({ x: 700, y: 400 }, main)).toBe(false);
    expect(pointerOutside({ x: 1512, y: 400 }, main)).toBe(true);
    expect(pointerOutside({ x: -10, y: 400 }, main)).toBe(true);
    expect(pointerOutside({ x: 700, y: 10 }, main)).toBe(true);   // over the menu bar
    // Another window's bounds (on another desktop, or minimised, where its bounds still read) never come into it: there is no
    // parameter for them.
    expect(pointerOutside.length).toBe(2);
  });

  it("opens at the session's own last frame, else the last session window's size, else the default", () => {
    const record = { conversationId: 'conv-1', bounds: { x: 1600, y: 100, width: 900, height: 700 }, at: 5 };
    expect(sessionWindowBounds({ record, workAreas: displays })).toEqual({ bounds: record.bounds, maximized: false });
    expect(sessionWindowBounds({ record: { ...record, maximized: true }, workAreas: displays }).maximized).toBe(true);
    // The display it was on is gone: its size, cascaded from the window that asked.
    const from = { x: 100, y: 100, width: 1360, height: 860 };
    expect(sessionWindowBounds({ record, from, workAreas: [laptop] })).toEqual({ bounds: { x: 128, y: 128, width: 900, height: 700 }, maximized: false });
    // A tear-off: the size of its record, under the pointer, never zoomed.
    expect(sessionWindowBounds({ record: { ...record, maximized: true }, at: 'cursor', cursor: { x: 700, y: 120 }, workAreas: displays }))
      .toEqual({ bounds: { x: 250, y: 100, width: 900, height: 700 }, maximized: false });
    // No record: the size the last session window had, then the default; at least the minimum.
    expect(sessionWindowBounds({ lastSize: { width: 800, height: 600 }, from, workAreas: displays }).bounds).toEqual({ x: 128, y: 128, width: 800, height: 600 });
    expect(sessionWindowBounds({ from, workAreas: displays }).bounds).toEqual({ x: 128, y: 128, ...DEFAULT_SESSION_WINDOW_SIZE });
    expect(sessionWindowBounds({ lastSize: { width: 200, height: 100 }, workAreas: displays }).bounds).toEqual(MIN_SESSION_WINDOW_SIZE);
    expect(sessionWindowBounds({ workAreas: displays })).toEqual({ bounds: DEFAULT_SESSION_WINDOW_SIZE, maximized: false });
  });
});
