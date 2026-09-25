// What Electron puts on a DOM WheelEvent (graph/wheelZoom.ts, DESIGN §6.1 Gestures): a mouse-wheel notch, a trackpad scroll, a flick
// and a ⌘ / Ctrl notch, each sent as the WebMouseWheelEvent Chromium's macOS event builder would make, at page zooms 1, 1.1 and 1.5
// (MuxCode's UI scale is the page zoom), read back from the page. It measures the DOM side — how Blink turns ticks and pixels into
// deltaY and wheelDeltaY, and what the page zoom does to them — not a physical device: sendInputEvent skips the OS.
//
// Usage (from the repo root; the Electron binary must be installed, `node node_modules/electron/install.js` if it is not):
//   node_modules/.bin/electron apps/desktop/tools/wheel-probe.mjs
// Prints JSON: per zoom, "deltaX deltaY deltaMode wheelDeltaX wheelDeltaY [ctrl|meta]" for each case. The window is never shown, the
// user data dir is a throwaway temp dir (removed on exit), and nothing else is touched: no profile, no account, no network.
//
// Electron 44.4.1 (Chromium 152), 2026-09-25: a notch reads wheelDeltaY 120 / 109 / 80 at 1 / 1.1 / 1.5 with deltaY ÷ the zoom; a
// trackpad reads wheelDeltaY 3 × deltaY at every zoom; a 40 px flick reads one whole tick (120, 109, 80), like a notch.
import { app, BrowserWindow } from 'electron';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const userData = mkdtempSync(join(tmpdir(), 'muxcode-wheel-probe-'));
app.setPath('userData', userData);
app.on('quit', () => rmSync(userData, { recursive: true, force: true }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// sendInputEvent's delta is the WebMouseWheelEvent's (positive = up); Blink flips it for the DOM's deltaY.
const CASES = [
  ['mouse notch, slow (0.1 line, 1 tick)', { deltaY: 4.000244140625, wheelTicksY: 1, hasPreciseScrollingDeltas: false }],
  ['mouse notch, one line (1 tick)', { deltaY: 40, wheelTicksY: 1, hasPreciseScrollingDeltas: false }],
  ['mouse notch, down', { deltaY: -4.000244140625, wheelTicksY: -1, hasPreciseScrollingDeltas: false }],
  ['trackpad, 6 px with drift', { deltaX: -1, deltaY: -6, wheelTicksX: -1 / 40, wheelTicksY: -6 / 40, hasPreciseScrollingDeltas: true }],
  ['trackpad flick, 40 px', { deltaY: -40, wheelTicksY: -1, hasPreciseScrollingDeltas: true }],
  ['Ctrl + notch', { deltaY: 4.000244140625, wheelTicksY: 1, hasPreciseScrollingDeltas: false, modifiers: ['control'] }],
  ['⌘ + notch', { deltaY: 4.000244140625, wheelTicksY: 1, hasPreciseScrollingDeltas: false, modifiers: ['meta'] }],
];

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 900, height: 700, show: false, focusable: false, webPreferences: { sandbox: true } });
  await win.loadURL('data:text/html,<body style="margin:0"><div id=t style="width:880px;height:680px"></div></body>');
  await win.webContents.executeJavaScript(`window.__w = []; document.getElementById('t').addEventListener('wheel', (e) => {
    e.preventDefault();
    window.__w.push([e.deltaX, e.deltaY, e.deltaMode, e.wheelDeltaX, e.wheelDeltaY, e.ctrlKey ? 'ctrl' : e.metaKey ? 'meta' : ''].join(' ').trim());
  }, { passive: false }); 0`);
  const out = { electron: process.versions.electron, chrome: process.versions.chrome, devicePixelRatio: await win.webContents.executeJavaScript('devicePixelRatio'), zooms: {} };
  for (const zoom of [1, 1.1, 1.5]) {
    win.webContents.setZoomFactor(zoom);
    await sleep(250);
    await win.webContents.executeJavaScript('window.__w = []; 0');
    for (const [, ev] of CASES) {
      win.webContents.sendInputEvent({ type: 'mouseWheel', x: 200, y: 200, canScroll: true, ...ev });
      await sleep(120);
    }
    const got = await win.webContents.executeJavaScript('window.__w');
    out.zooms[zoom] = Object.fromEntries(CASES.map(([label], i) => [label, got[i] ?? '(no event)']));
  }
  console.log(JSON.stringify(out, null, 2));
  app.quit();
});
