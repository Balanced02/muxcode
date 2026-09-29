// UI scale (ARCHITECTURE §5.10): the window's page zoom follows the setting, and the traffic lights stay centred on the zoomed title bar.
// Chromium drops a zoom set on a new window before its first navigation (journey 17's relaunch showed 100 %), so the scale is applied
// again at every committed navigation, with the setting as it is then.
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { applyUiScale, holdUiScale, trafficLightPosition, type ScaledWindow } from '../../../src/main/uiScale';

function fakeWindow() {
  const contents = new EventEmitter();
  const zooms: number[] = [];
  const buttons: ({ x: number; y: number } | null)[] = [];
  let destroyed = false;
  const win: ScaledWindow = {
    isDestroyed: () => destroyed,
    webContents: { setZoomFactor: (f) => void zooms.push(f), on: (event, listener) => contents.on(event, listener) },
    setWindowButtonPosition: (p) => void buttons.push(p),
  };
  return { win, contents, zooms, buttons, destroy: () => { destroyed = true; } };
}

describe('uiScale', () => {
  it('the traffic lights sit 14 px in and centred on the 40 px bar at 100 %, and move with the zoomed bar', () => {
    expect(trafficLightPosition(1)).toEqual({ x: 14, y: 13 });
    expect(trafficLightPosition(1.3)).toEqual({ x: 18, y: 19 });
    expect(trafficLightPosition(0.9)).toEqual({ x: 13, y: 11 });
  });

  it('applyUiScale sets the zoom and, on macOS only, the traffic lights; a destroyed window is left alone', () => {
    const w = fakeWindow();
    applyUiScale(w.win, 1.2, 'darwin');
    applyUiScale(w.win, 1.1, 'linux');
    expect(w.zooms).toEqual([1.2, 1.1]);
    expect(w.buttons).toEqual([trafficLightPosition(1.2)]);
    w.destroy();
    applyUiScale(w.win, 1.4, 'darwin');
    expect(w.zooms).toEqual([1.2, 1.1]);
  });

  it('holdUiScale applies the scale before the page loads, and again when it commits — with the setting as it is then', () => {
    const w = fakeWindow();
    let saved = 1.3;
    holdUiScale(w.win, () => saved, 'darwin');
    expect(w.zooms).toEqual([1.3]);
    // Chromium resets the zoom at the first commit; the services have started meanwhile, with the owner's setting.
    saved = 1.4;
    w.contents.emit('did-navigate', {}, 'file:///app/index.html', 200, 'OK');
    expect(w.zooms).toEqual([1.3, 1.4]);
    expect(w.buttons.at(-1)).toEqual(trafficLightPosition(1.4));
    // A reload commits again, and gets the scale again.
    w.contents.emit('did-navigate', {}, 'file:///app/index.html', 200, 'OK');
    expect(w.zooms).toEqual([1.3, 1.4, 1.4]);
  });
});
