// Where a click lands (ARCHITECTURE §5.21, plan §5.2 "Coordinates"): the model's pixels of its latest screenshot → CoreGraphics global
// points, over several displays, Retina and fitted scales, crops and negative origins; and when that picture no longer stands.
import { describe, expect, it } from 'vitest';
import {
  AT_POINT_MARGIN_PT, FRAME_TOLERANCE_PT, PASSING_MAX_SIDE_PT, passing, sameFrame, shotChange, shotStale, shotToGlobal, shotWindowAt, visualTokens,
  type ShotGeometry,
} from '../../../../src/main/computer/geometry';

const shot = (o: Partial<ShotGeometry>): ShotGeometry => ({ origin: { x: 0, y: 0 }, scale: 1, width: 100, height: 100, windows: [], ...o });

describe('shotToGlobal: global = origin + (x, y) / scale', () => {
  it('a Retina display shot whole, at its backing scale', () => {
    const s = shot({ origin: { x: 0, y: 0 }, scale: 2, width: 3024, height: 1964 });
    expect(shotToGlobal(s, 0, 0)).toEqual({ x: 0, y: 0 });
    expect(shotToGlobal(s, 1200, 800)).toEqual({ x: 600, y: 400 });
    expect(shotToGlobal(s, 3023, 1963)).toEqual({ x: 1511.5, y: 981.5 });
  });

  it('a crop of one app, fitted into the model’s image budget (a scale below the display’s)', () => {
    // The fake helper's Preview shot: its window {120, 90, 900, 640} ± 8 pt, fitted: 916 × 656 pt → 1290 × 924 px, the largest size
    // within 1568 visual tokens (1372 px wide it would cost 1764, and the API would shrink it to this before the model saw it).
    const scale = 1290 / 916;
    const s = shot({ origin: { x: 112, y: 82 }, scale, width: 1290, height: 924 });
    expect(shotToGlobal(s, 686, 491)).toEqual({ x: 599.11, y: 430.65 });
    expect(shotToGlobal(s, 0, 0)).toEqual({ x: 112, y: 82 });
    expect(shotToGlobal(s, 1289, 923)).toEqual({ x: 1027.29, y: 737.4 });
  });

  it('what a picture costs the model: one visual token per 28 × 28 px patch (the review’s finding 6)', () => {
    expect(visualTokens(1372, 891)).toBe(49 * 32);   // a 14" display whole: exactly the standard tier's 1568
    expect(visualTokens(1372, 983)).toBe(1764);       // over it: the API would shrink it
    expect(visualTokens(1290, 924)).toBe(1551);
    expect(visualTokens(28, 29)).toBe(2);
    expect(visualTokens(0, 100)).toBe(0);
  });

  it('a second display to the left of and above the main one: negative origins', () => {
    const s = shot({ origin: { x: -1920, y: -1080 }, scale: 1, width: 1920, height: 1080 });
    expect(shotToGlobal(s, 0, 0)).toEqual({ x: -1920, y: -1080 });
    expect(shotToGlobal(s, 960, 540)).toEqual({ x: -960, y: -540 });
    expect(shotToGlobal(s, 1919, 1079)).toEqual({ x: -1, y: -1 });
  });

  it('a crop on a Retina display to the right of the main one', () => {
    const s = shot({ origin: { x: 1512 + 200, y: 150 }, scale: 2, width: 1600, height: 1000 });
    expect(shotToGlobal(s, 801, 1)).toEqual({ x: 2112.5, y: 150.5 });
  });

  it('a non-Retina display fitted down', () => {
    const s = shot({ origin: { x: 2560, y: -200 }, scale: 0.5, width: 1280, height: 720 });
    expect(shotToGlobal(s, 640, 360)).toEqual({ x: 3840, y: 520 });
  });

  it('refuses a pixel that is not in the picture, or a picture with no scale', () => {
    const s = shot({ width: 100, height: 50 });
    expect(shotToGlobal(s, 100, 10)).toBeUndefined();
    expect(shotToGlobal(s, 10, 50)).toBeUndefined();
    expect(shotToGlobal(s, -1, 10)).toBeUndefined();
    expect(shotToGlobal(s, 99, 49)).toEqual({ x: 99, y: 49 });
    expect(shotToGlobal(s, Number.NaN, 1)).toBeUndefined();
    expect(shotToGlobal({ ...s, scale: 0 }, 1, 1)).toBeUndefined();
  });
});

describe('whether the picture still stands', () => {
  const WINDOWS = [
    { id: 202, bundleId: 'com.apple.Notes', frame: { x: 700, y: 200, w: 600, h: 500 } },
    { id: 201, bundleId: 'com.apple.Preview', frame: { x: 120, y: 90, w: 900, h: 640 } },
  ];
  it('stands while every window it showed is on screen where it was (±0.5 pt)', () => {
    expect(FRAME_TOLERANCE_PT).toBe(0.5);
    expect(shotStale({ windows: WINDOWS }, WINDOWS)).toBe(false);
    expect(shotStale({ windows: WINDOWS }, [...WINDOWS, { id: 300, frame: { x: 0, y: 0, w: 10, h: 10 } }])).toBe(false);
    expect(shotStale({ windows: WINDOWS }, WINDOWS.map((w) => ({ ...w, frame: { ...w.frame, x: w.frame.x + 0.5 } })))).toBe(false);
  });
  it('is old once a window moved, resized, closed or left the screen', () => {
    expect(shotStale({ windows: WINDOWS }, [WINDOWS[0]!, { ...WINDOWS[1]!, frame: { ...WINDOWS[1]!.frame, x: 121 } }])).toBe(true);
    expect(shotStale({ windows: WINDOWS }, [WINDOWS[0]!, { ...WINDOWS[1]!, frame: { ...WINDOWS[1]!.frame, h: 600 } }])).toBe(true);
    expect(shotStale({ windows: WINDOWS }, [WINDOWS[1]!])).toBe(true);
    expect(shotStale({ windows: WINDOWS }, [WINDOWS[0]!, { ...WINDOWS[1]!, onScreen: false }])).toBe(true);
  });
  it('says which window made it old, and how (never a title): the first of the picture’s, front to back', () => {
    expect(shotChange({ windows: WINDOWS }, WINDOWS)).toBeUndefined();
    expect(shotChange({ windows: WINDOWS }, [WINDOWS[0]!, { ...WINDOWS[1]!, frame: { ...WINDOWS[1]!.frame, x: 121 } }]))
      .toEqual({ kind: 'moved', bundleId: 'com.apple.Preview', size: { w: 900, h: 640 }, atPoint: false });
    expect(shotChange({ windows: WINDOWS }, [WINDOWS[0]!, { ...WINDOWS[1]!, frame: { ...WINDOWS[1]!.frame, x: 140, h: 600 } }], [{ x: 300, y: 300 }]))
      .toEqual({ kind: 'resized', bundleId: 'com.apple.Preview', size: { w: 900, h: 640 }, atPoint: true });
    expect(shotChange({ windows: WINDOWS }, [WINDOWS[1]!])).toEqual({ kind: 'closed', bundleId: 'com.apple.Notes', size: { w: 600, h: 500 }, atPoint: false });
    expect(shotChange({ windows: [{ ...WINDOWS[0]!, layer: 3 }] }, [{ ...WINDOWS[0]!, onScreen: false }]))
      .toEqual({ kind: 'closed', bundleId: 'com.apple.Notes', size: { w: 600, h: 500 }, layer: 3, atPoint: false });
  });

  // TF 5.17, the owner's Mac, 2026-09-29: a click right after the owner typed into TextEdit was refused STALE_SHOT with nothing visibly
  // moved — a completion list, a correction bubble or a tooltip of TextEdit's had come and gone. Such a passing window, away from the
  // action's points, no longer makes the picture old; at a point it always does, and every check at the points is made regardless.
  describe('a passing window: small, or above the normal layer, at none of the action’s points', () => {
    const DOC = { id: 401, bundleId: 'com.apple.TextEdit', frame: { x: 100, y: 100, w: 800, h: 600 } };
    const COMPLETION = { id: 402, bundleId: 'com.apple.TextEdit', frame: { x: 300, y: 260, w: 220, h: 180 }, layer: 0 };
    const TOOLTIP = { id: 403, bundleId: 'com.apple.TextEdit', frame: { x: 500, y: 120, w: 160, h: 22 }, layer: 0 };
    const MENU = { id: 404, bundleId: 'com.apple.TextEdit', frame: { x: 600, y: 200, w: 240, h: 500 }, layer: 101 };
    const PANEL = { id: 405, bundleId: 'com.apple.TextEdit', frame: { x: 950, y: 100, w: 450, h: 700 }, layer: 3 };
    const SHOT = { windows: [COMPLETION, TOOLTIP, MENU, PANEL, DOC] };
    const CLICK = [{ x: 200, y: 600 }];   // in the document, far from them all

    it('closed or moved away from the points, it leaves the picture standing', () => {
      for (const gone of [COMPLETION, TOOLTIP, MENU, PANEL]) {
        const now = SHOT.windows.filter((w) => w.id !== gone.id);
        expect(shotChange(SHOT, now, CLICK), `${gone.id} closed`).toBeUndefined();
        const moved = SHOT.windows.map((w) => (w.id === gone.id ? { ...w, frame: { ...w.frame, y: w.frame.y + 20 } } : w));
        expect(shotChange(SHOT, moved, CLICK), `${gone.id} moved`).toBeUndefined();
      }
      // Without points (none known), every window counts, as before.
      expect(shotChange(SHOT, SHOT.windows.filter((w) => w.id !== TOOLTIP.id))).toMatchObject({ kind: 'closed', bundleId: 'com.apple.TextEdit' });
    });

    it('at a point — where the picture showed it, or where it is now — it always counts', () => {
      const onCompletion = [{ x: 400, y: 300 }];
      expect(shotChange(SHOT, SHOT.windows.filter((w) => w.id !== COMPLETION.id), onCompletion))
        .toEqual({ kind: 'closed', bundleId: 'com.apple.TextEdit', size: { w: 220, h: 180 }, layer: 0, atPoint: true });
      // Moved onto the point.
      const onto = SHOT.windows.map((w) => (w.id === TOOLTIP.id ? { ...w, frame: { ...w.frame, x: 190, y: 590 } } : w));
      expect(shotChange(SHOT, onto, CLICK)).toMatchObject({ kind: 'moved', atPoint: true });
      // A drag: either end counts.
      expect(shotChange(SHOT, SHOT.windows.filter((w) => w.id !== MENU.id), [{ x: 200, y: 600 }, { x: 700, y: 400 }])).toMatchObject({ kind: 'closed', atPoint: true });
      // Within a point of its edge counts as at it.
      expect(AT_POINT_MARGIN_PT).toBe(1);
      expect(shotChange(SHOT, SHOT.windows.filter((w) => w.id !== TOOLTIP.id), [{ x: 499.5, y: 130 }])).toMatchObject({ kind: 'closed', atPoint: true });
    });

    it('a document window at the normal layer, bigger than a passing one, counts wherever it is', () => {
      expect(PASSING_MAX_SIDE_PT).toBe(400);
      const small = { id: 406, bundleId: 'com.apple.TextEdit', frame: { x: 1000, y: 700, w: 400, h: 400 } };
      const big = { id: 407, bundleId: 'com.apple.TextEdit', frame: { x: 1000, y: 700, w: 401, h: 250 } };
      expect(passing(small, undefined, CLICK)).toBe(true);
      expect(passing(big, undefined, CLICK)).toBe(false);
      expect(passing({ ...big, layer: 3 }, undefined, CLICK)).toBe(true);
      expect(shotChange({ windows: [big, DOC] }, [DOC], CLICK)).toEqual({ kind: 'closed', bundleId: 'com.apple.TextEdit', size: { w: 401, h: 250 }, atPoint: false });
      expect(shotChange({ windows: [DOC] }, [{ ...DOC, frame: { ...DOC.frame, x: 110 } }], CLICK)).toMatchObject({ kind: 'moved', atPoint: true });
      // The picture's other apps alike: Notes, big, moved away from the point, still makes it old.
      expect(shotStale({ windows: WINDOWS }, [WINDOWS[1]!], [{ x: 300, y: 300 }])).toBe(true);
    });
  });

  it('finds the frontmost window of the picture at a point', () => {
    expect(shotWindowAt({ windows: WINDOWS }, { x: 800, y: 300 })?.id).toBe(202);
    expect(shotWindowAt({ windows: WINDOWS }, { x: 300, y: 300 })?.id).toBe(201);
    expect(shotWindowAt({ windows: WINDOWS }, { x: 1300, y: 300 })).toBeUndefined();   // the right edge is outside
    expect(sameFrame({ x: 0, y: 0, w: 1, h: 1 }, { x: 0, y: 0, w: 1.6, h: 1 })).toBe(false);
  });
});
