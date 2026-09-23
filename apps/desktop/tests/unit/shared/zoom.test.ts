// App-wide UI scale (shared/zoom.ts, ARCHITECTURE §5.1c). The whole point of the ladder is that nothing downstream can ever see a
// scale that is not on it, however the value arrives: a held shortcut, a hand-edited settings.json, an older build, a phone.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_UI_SCALE, MAX_UI_SCALE, MIN_UI_SCALE, ZOOM_STEPS, nearestZoomStep, stepZoom, zoomPercent,
} from '@shared/zoom';

describe('UI scale ladder (§5.1c)', () => {
  it('is sorted, unique, and contains the default', () => {
    expect([...ZOOM_STEPS]).toEqual([...ZOOM_STEPS].sort((a, b) => a - b));
    expect(new Set(ZOOM_STEPS).size).toBe(ZOOM_STEPS.length);
    expect(ZOOM_STEPS).toContain(DEFAULT_UI_SCALE);
    expect(MIN_UI_SCALE).toBe(ZOOM_STEPS[0]);
    expect(MAX_UI_SCALE).toBe(ZOOM_STEPS[ZOOM_STEPS.length - 1]);
  });

  it('snaps anything to the nearest step, and junk to the default', () => {
    expect(nearestZoomStep(1.17)).toBe(1.2);
    expect(nearestZoomStep(1.14)).toBe(1.1);
    expect(nearestZoomStep(3)).toBe(MAX_UI_SCALE);        // a hand-edited settings.json
    expect(nearestZoomStep(0.1)).toBe(MIN_UI_SCALE);
    expect(nearestZoomStep(-5)).toBe(MIN_UI_SCALE);
    for (const junk of [NaN, Infinity, undefined, null, 'big', {}, []]) expect(nearestZoomStep(junk)).toBe(DEFAULT_UI_SCALE);
    for (const step of ZOOM_STEPS) expect(nearestZoomStep(step)).toBe(step);
  });

  it('saturates at both ends however hard the shortcut is spammed', () => {
    let up = DEFAULT_UI_SCALE;
    for (let i = 0; i < 20; i++) up = stepZoom(up, 1);
    expect(up).toBe(MAX_UI_SCALE);
    let down = DEFAULT_UI_SCALE;
    for (let i = 0; i < 20; i++) down = stepZoom(down, -1);
    expect(down).toBe(MIN_UI_SCALE);
    // At the end it returns the value unchanged, which is how the store knows not to write and the menu knows to grey out.
    expect(stepZoom(MAX_UI_SCALE, 1)).toBe(MAX_UI_SCALE);
    expect(stepZoom(MIN_UI_SCALE, -1)).toBe(MIN_UI_SCALE);
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    // An off-ladder current value snaps first, then steps.
    expect(stepZoom(1.17, 1)).toBe(1.3);
    expect(stepZoom(NaN, -1)).toBe(0.9);
  });

  it('renders a percentage for Settings and the palette', () => {
    expect(zoomPercent(1)).toBe('100%');
    expect(zoomPercent(0.9)).toBe('90%');
    expect(zoomPercent(1.5)).toBe('150%');
    expect(zoomPercent(1.17)).toBe('120%');   // snapped, so the label can never disagree with what is applied
  });
});
