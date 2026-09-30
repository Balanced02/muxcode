// ComputerService's click tools (ARCHITECTURE §5.21, plan §5.2–§5.4, Phase C) over the fake helper and a real socket: click,
// double_click, drag and scroll at pixels of the latest screenshot, landing on exact global points in the helper's log; every refusal
// before anything is sent (no screenshot, off the picture, a stale picture, covered, the menu bar, MuxCode, the Stop pill, nothing there,
// a drag across apps, the level, the lock, the rate, Accessibility, a packaged build's open fuses) and the helper's own; the owner's rail
// (held and paused, then it goes; the screen changed → a new screenshot; still active → not done; Stop and double Esc during a hold; a
// helper crash → nothing replayed); the audit (coordinates, the finance warning); "Grant Accessibility to the helper". Nothing here posts
// a real event: the fake only logs what it would have posted.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computerNotice, computerPolicyDocument, type ComputerAccessRequest, type OverlayDisplay, type OverlayView, type FuseState } from '@shared/computer';
import type { PermissionMode } from '@shared/models';
import { ComputerAudit } from '../../../src/main/computer/audit';
import { ComputerService, GRANT_RELAUNCH_GAP_MS, WARNING_SENTENCE, type ComputerServiceOptions } from '../../../src/main/computer/ComputerService';
import { COMPUTER_INSTRUCTIONS, computerToolList } from '../../../src/main/computer/computerTools';
import {
  ACCESSIBILITY_PENDING_NOTE, ACTION_CUT_SHORT, CANCELLED, CHANGED_MIDWAY, DISPLAY_CORNER, DISPLAY_EDGE, DONE_BEFORE_CANCEL, DRAG_PATH_CORNER, DRAG_PATH_EDGE, DRAG_FROM_CONTROL, DRAG_TAKEN_BACK, dragLetGoCovered, dragLetGoOverItem, dragStartUnreadable, itemUnreadable, FUSES_OPEN, HELPER_BAD_REQUEST, opensItem, HELPER_REFUSED_INPUT, HELPER_RESTARTED, LOCK_HELD,
  NOTHING_THERE, NO_ACCESSIBILITY, NO_SCREENSHOT, PAGE_UNREADABLE, PASSWORD_MANAGER, PLAN_MODE, SHOT_TOO_LARGE, accessTakenBack,
  OVER_STOP_BAR, OWNER_ACTIVE, OWNER_PRESSING, OWNER_STILL_ACTIVE, RATE, STALE_SHOT, SYSTEM_ON_TOP, clicked, covered, dragAcross, dragged, heldChanged, heldUsedApp,
  levelTooLow, notAllowed, outOfShot, scrolled, staleShot, stopped,
} from '../../../src/main/computer/messages';
import type { ComputerUiBindings, OverlayWindowHandle } from '../../../src/main/computer/overlay';
import { ComputerRules } from '../../../src/main/computer/rules';
import type { ComputerAccessAnswer, ComputerCallContext } from '../../../src/main/sessions/SessionManager';
import { ComputerHarness, FAST, waitFor, type FakeWorld, type LogLine } from './harness';

const PREVIEW_FRAME = { x: 120, y: 90, w: 900, h: 640 };
const APPS: NonNullable<FakeWorld['apps']> = [
  { bundleId: 'com.apple.Preview', name: 'Preview', teamId: null, pid: 4102, category: null, signed: true, platform: true, active: true },
  { bundleId: 'com.apple.Notes', name: 'Notes', teamId: null, pid: 4103, category: null, signed: true, platform: true },
  { bundleId: 'net.metaquotes.wine.MetaTrader5', name: 'MetaTrader 5', teamId: 'ABCDE12346', pid: 4105, category: 'public.app-category.finance', signed: true, platform: false },
  { bundleId: 'com.apple.Safari', name: 'Safari', teamId: null, pid: 4106, category: null, signed: true, platform: true },
];
/** Front to back: Preview is in front of Notes where they overlap. */
const WINDOWS: NonNullable<FakeWorld['windows']> = [
  { id: 201, bundleId: 'com.apple.Preview', frame: PREVIEW_FRAME, displayId: 1, title: 'Report.pdf' },
  { id: 202, bundleId: 'com.apple.Notes', frame: { x: 700, y: 200, w: 600, h: 500 }, displayId: 1, title: 'Groceries' },
  { id: 205, bundleId: 'net.metaquotes.wine.MetaTrader5', frame: { x: 10, y: 40, w: 800, h: 600 }, displayId: 1 },
  { id: 206, bundleId: 'com.apple.Safari', frame: { x: 30, y: 760, w: 600, h: 200 }, displayId: 1 },
];
const WORLD: FakeWorld = {
  tcc: { screenRecording: 'granted', accessibility: 'granted' }, policy: computerPolicyDocument(), apps: APPS, windows: WINDOWS,
  elementLabels: { '599.11,430.65': 'Continue' },
};
/** The fake's shot of Preview alone: its window ± 8 pt, fitted into the model's image budget: 1290 × 924 px (916 pt wide; 1568 visual tokens at most). Pixel (686, 491) is global (599.11, 430.65). */
const PREVIEW_SHOT = { origin: { x: 112, y: 82 }, scale: 1290 / 916 };
const round2 = (v: number) => Math.round(v * 100) / 100;
const globalOf = (px: number, py: number, s = PREVIEW_SHOT) => ({ x: round2(s.origin.x + px / s.scale), y: round2(s.origin.y + py / s.scale) });

let h: ComputerHarness;
let dir: string;
const services: ComputerService[] = [];
beforeEach(() => {
  h = new ComputerHarness(WORLD);
  dir = mkdtempSync(path.join(os.tmpdir(), 'mcc-click-'));
});
afterEach(async () => {
  for (const s of services.splice(0)) await s.dispose();
  await h.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

function fakeUi() {
  const displays: (OverlayDisplay & { primary: boolean })[] = [
    { id: 1, bounds: { x: 0, y: 0, w: 1512, h: 982 }, workArea: { x: 0, y: 33, w: 1512, h: 890 }, primary: true },
  ];
  const views: OverlayView[] = [];
  const ui: ComputerUiBindings = {
    displays: () => displays,
    onDisplaysChanged: () => () => undefined,
    createOverlay: (): OverlayWindowHandle => ({
      windowNumber: () => 777, send: (v) => void views.push(v), setClickThrough: () => undefined, setBounds: () => undefined,
      showInactive: () => undefined, hide: () => undefined, destroy: () => undefined, contentsId: () => 9001,
    }),
    theme: () => 'dark',
    showTray: () => undefined,
    hideTray: () => undefined,
    showSession: () => undefined,
  };
  return { ui, views, last: () => views.at(-1)?.model };
}

async function make(o: Partial<ComputerServiceOptions> = {}) {
  const rules = new ComputerRules({ path: path.join(dir, `rules-${services.length}.json`), debounceMs: 0 });
  await rules.load();
  const s = new ComputerService({
    selection: () => h.target, appVersion: '0.1.0', childEnv: h.childEnv, timing: FAST,
    enabled: () => true, setupDone: () => true, rules, audit: new ComputerAudit({ dir: path.join(dir, `computer-${services.length}`) }),
    interrupt: async () => undefined, holdTiming: { pollMs: 40, maxHoldMs: 5_000 }, ...o,
  });
  services.push(s);
  return s;
}

function ctx(o: { id?: string; account?: string; mode?: PermissionMode; answer?: (req: ComputerAccessRequest) => ComputerAccessAnswer } = {}) {
  const cards: ComputerAccessRequest[] = [];
  const c: ComputerCallContext = {
    conversationId: o.id ?? 'c1', accountId: o.account ?? 'acc-personal', accountAlias: 'claude', sessionTitle: 'Harbor report',
    permissionMode: o.mode ?? 'default', toolUseId: 'toolu_1', signal: new AbortController().signal,
    ask: async (req) => {
      cards.push(req);
      return (o.answer ?? ((r) => ({ granted: r.asked, by: 'owner' as const })))(req);
    },
  };
  return { c, cards };
}
const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.filter((x) => x.type === 'text').map((x) => x.text).join('\n');
const posted = (): LogLine[] => h.log().filter((l) => l.event === 'posted');
/** What the helper is told to expect at a click on Preview: the app, the picture's windows of it, and the window in front at the point. */
const PREVIEW_EXPECT = { pid: 4102, bundleId: 'com.apple.Preview', windows: [{ id: 201, frame: PREVIEW_FRAME }], front: [201] };

/** Preview allowed to click, and a screenshot of it: what every click below is read against. */
async function readyToClick(s: ComputerService, c: ComputerCallContext) {
  expect(textOf(await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'To press Continue.' }))).toBe('Allowed: Preview — click for this session.');
  expect(textOf(await s.call(c, 'screenshot', { app: 'Preview' }))).toMatch(/^Screenshot \d+ of Preview on display 1 · 1290 × 924 px\./);
}

describe('the tools the model is offered', () => {
  it('click, double_click, drag and scroll join the view tools; the instructions are no longer view only', () => {
    expect(computerToolList().map((t) => t.name)).toEqual(['list_apps', 'list_windows', 'request_access', 'screenshot', 'wait', 'click', 'double_click', 'drag', 'scroll', 'menu']);
    expect(computerToolList().every((t) => (t.inputSchema as { additionalProperties?: boolean }).additionalProperties === false)).toBe(true);
    expect(COMPUTER_INSTRUCTIONS).not.toMatch(/view only/i);
    expect(COMPUTER_INSTRUCTIONS).toMatch(/"click" \(click, double-click, scroll and drag too\)/);
    expect(COMPUTER_INSTRUCTIONS).toMatch(/pixels of your latest screenshot/);
    expect(COMPUTER_INSTRUCTIONS).toMatch(/the menu bar itself and its status items, the Dock, the screen's corners \(hot corners\) and very edges, and MuxCode's Stop button are never used/);
    expect(COMPUTER_INSTRUCTIONS).toMatch(/Typing and keys are not available/);
  });
});

describe('the picture the model sees is the picture sent (the review’s finding 6)', () => {
  /** What a picture costs a standard-tier model: past 1568 its API shrinks it, and the model's pixels are no longer the picture's. */
  const tokens = (w: number, h: number) => Math.ceil(w / 28) * Math.ceil(h / 28);

  it('every shot is sized within the smallest image budget of any model, and a click maps back at the size sent', async () => {
    // A square window: 1372 × 1372 px would cost 2401 visual tokens; it comes at the largest size within 1568, 1092 × 1092.
    const square = { x: 200, y: 100, w: 700, h: 700 };
    h.setWorld({ ...WORLD, windows: [{ id: 201, bundleId: 'com.apple.Preview', frame: square, displayId: 1 }] });
    const s = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'r' });
    const caption = textOf(await s.call(c, 'screenshot', { app: 'Preview' }));
    expect(h.requests('screenshot').at(-1)?.p).toMatchObject({ maxEdge: 1372, maxTokens: 1568 });
    const [, w, hh] = /· (\d+) × (\d+) px\./.exec(caption)!.map(Number);
    expect([w, hh]).toEqual([1092, 1092]);
    expect(tokens(w!, hh!)).toBeLessThanOrEqual(1568);
    // The window's centre is the picture's centre: the click lands there, not short of it.
    expect(textOf(await s.call(c, 'click', { x: 546, y: 546 }))).toMatch(/^Clicked/);
    const at = posted().at(-1)!.at!;
    expect(Math.abs(at.x - (square.x + square.w / 2))).toBeLessThan(1);
    expect(Math.abs(at.y - (square.y + square.h / 2))).toBeLessThan(1);
  });

  it('a helper that ignores the budget (an older one): its picture is refused and never kept, so no click is read against it', async () => {
    h.setWorld({ ...WORLD, ignoreMaxTokens: true });
    const s = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'r' });
    const r = await s.call(c, 'screenshot', { app: 'Preview' });
    expect([textOf(r), r.isError, r.content.map((x) => x.type)]).toEqual([SHOT_TOO_LARGE, true, ['text']]);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'screenshot', outcome: 'refused', detail: 'SHOT_TOO_LARGE · 1372 × 983' });
    expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toBe(NO_SCREENSHOT);
    expect(posted()).toEqual([]);
    expect(computerNotice(SHOT_TOO_LARGE)).toBe('Not done: the computer helper may be out of date (its screenshot was too large)');
  });
});

describe('clicking, end to end', () => {
  it('a click lands on the exact global point of the pixel, in the app on top there, with the element’s label; the session controls the Mac', async () => {
    const ui = fakeUi();
    const s = await make({ ui: ui.ui });
    const { c, cards } = ctx();
    await readyToClick(s, c);
    expect(cards[0]).toMatchObject({ asked: 'click', options: ['see', 'click'] });
    expect(s.getState()).toMatchObject({ click: 'ready', accessibility: 'granted', postEvents: 'granted' });
    expect(s.getState().lock).toBeUndefined();   // looking holds no lock
    const r = await s.call(c, 'click', { x: 686, y: 491 });
    expect(r.isError).toBeUndefined();
    expect(textOf(r)).toBe(clicked('Preview', { label: 'Continue' }));
    expect(textOf(r)).toBe('Clicked “Continue” in Preview. Take a screenshot to see the result.');
    expect(posted()).toEqual([expect.objectContaining({
      m: 'click', at: { x: 599.11, y: 430.65 }, button: 'left', count: 1, mods: [], expect: PREVIEW_EXPECT,
    })]);
    expect(s.sessionState('c1')).toMatchObject({ phase: 'controlling', holdsLock: true, action: 'Clicking “Continue” in Preview' });
    expect(s.getState().lock).toMatchObject({ conversationId: 'c1' });
    await waitFor(() => ui.last()?.phase === 'controlling', 'the overlay to say controlling');
    // While it holds the lock, the helper times the owner with its tap (the watch asks for the owner's activity).
    await waitFor(() => h.requests('watch').at(-1)?.p?.owner === true, 'the owner watch');
    expect(s.auditLog(1)[0]).toMatchObject({
      tool: 'click', app: { bundleId: 'com.apple.Preview' }, level: 'click', outcome: 'done',
      detail: 'click (686, 491) · global (599.11, 430.65) · “Continue”',
    });
    // The turn ends: the lock goes, the owner watch with it.
    s.turnEnded('c1');
    expect(s.getState().lock).toBeUndefined();
    expect(s.sessionState('c1')).toMatchObject({ phase: 'idle', holdsLock: false });
    await waitFor(() => h.requests('watch').at(-1)?.p?.owner === false || h.requests('unwatch').length > 0, 'the owner watch off');
  });

  it('double_click, a right click with cmd, scroll and drag, each as the helper would post it', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    expect(textOf(await s.call(c, 'double_click', { x: 686, y: 491 }))).toBe(clicked('Preview', { count: 2, label: 'Continue' }));
    expect(textOf(await s.call(c, 'click', { x: 700, y: 500, button: 'right', modifiers: ['cmd'] })))
      .toBe('Right-clicked in Preview with cmd held. Take a screenshot to see the result.');
    expect(textOf(await s.call(c, 'scroll', { x: 686, y: 491, direction: 'down', amount: 5 }))).toBe(scrolled('Preview', 'down', 5));
    expect(textOf(await s.call(c, 'scroll', { x: 686, y: 491, direction: 'left' }))).toBe(scrolled('Preview', 'left', 3));
    expect(textOf(await s.call(c, 'drag', { from_x: 150, from_y: 150, to_x: 1200, to_y: 900 })))
      .toBe(dragged('Preview', { x: 150, y: 150 }, { x: 1200, y: 900 }));
    expect(posted().map(({ m, at, from, to, button, count, mods, dx, dy }) => ({ m, at, from, to, button, count, mods, dx, dy }))).toEqual([
      { m: 'click', at: { x: 599.11, y: 430.65 }, button: 'left', count: 2, mods: [] },
      { m: 'click', at: globalOf(700, 500), button: 'right', count: 1, mods: ['cmd'] },
      { m: 'scroll', at: { x: 599.11, y: 430.65 }, dx: 0, dy: 5 },
      { m: 'scroll', at: { x: 599.11, y: 430.65 }, dx: -3, dy: 0 },
      { m: 'drag', from: globalOf(150, 150), to: globalOf(1200, 900) },
    ]);
    // Every action names the app and the picture's windows of it; the drag names the window in front at both of its ends.
    expect(posted().map((l) => l.expect)).toEqual([PREVIEW_EXPECT, PREVIEW_EXPECT, PREVIEW_EXPECT, PREVIEW_EXPECT, { ...PREVIEW_EXPECT, front: [201, 201] }]);
    expect(s.sessionState('c1').actions).toBeGreaterThanOrEqual(7);
  });
});

describe('refused before anything is sent', () => {
  it('no screenshot, a pixel outside it, arguments the schema forbids', async () => {
    const s = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'r' });
    const none = await s.call(c, 'click', { x: 10, y: 10 });
    expect([textOf(none), none.isError]).toEqual([NO_SCREENSHOT, true]);
    await s.call(c, 'screenshot', { app: 'Preview' });
    expect(textOf(await s.call(c, 'click', { x: 1372, y: 10 }))).toBe(outOfShot(1372, 10, 1290, 924));
    expect(textOf(await s.call(c, 'click', { x: -1, y: 10 }))).toMatch(/pixels of your latest screenshot: whole numbers from 0/);
    expect(textOf(await s.call(c, 'click', { x: 1.5, y: 10 }))).toMatch(/whole numbers/);
    expect(textOf(await s.call(c, 'click', { x: 1, y: 1, button: 'back' }))).toBe('"button" is one of left, right, middle.');
    expect(textOf(await s.call(c, 'click', { x: 1, y: 1, modifiers: ['cmd', 'cmd'] }))).toMatch(/each at most once/);
    expect(textOf(await s.call(c, 'scroll', { x: 1, y: 1, direction: 'down', amount: 16 }))).toMatch(/from 1 to 15/);
    expect(textOf(await s.call(c, 'click', { x: 1, y: 1, text: 'hi' }))).toBe('click doesn\'t take "text".');
    expect(h.requests('hitTest')).toEqual([]);
    expect(posted()).toEqual([]);
    // Every malformed call is audited, refused, by its tool alone — none of its arguments is copied (the review's finding 23).
    const before = s.auditLog(100).length;
    expect(textOf(await s.call(c, 'drag', { from_x: 1, from_y: 1, to_x: 2 }))).toMatch(/to_y/);
    expect(textOf(await s.call(c, 'menu', { app: 'Preview', action: 'choose', path: ['File'] }))).toMatch(/"path" is the menu, then the item/);
    expect(textOf(await s.call(c, 'list_windows', { app: 5 }))).toMatch(/"app"/);
    const bad = s.auditLog(100).filter((e) => e.detail.startsWith('BAD_ARGS'));
    expect(s.auditLog(100).length - before).toBe(3);
    expect(bad.map((e) => [e.tool, e.outcome, e.level, e.detail])).toEqual([
      ['list_windows', 'refused', undefined, 'BAD_ARGS · list_windows'],
      ['menu', 'refused', 'click', 'BAD_ARGS · menu'],
      ['drag', 'refused', 'click', 'BAD_ARGS · drag'],
      ['click', 'refused', 'click', 'BAD_ARGS · click'],
      ['scroll', 'refused', 'click', 'BAD_ARGS · scroll'],
      ['click', 'refused', 'click', 'BAD_ARGS · click'],
      ['click', 'refused', 'click', 'BAD_ARGS · click'],
      ['click', 'refused', 'click', 'BAD_ARGS · click'],
      ['click', 'refused', 'click', 'BAD_ARGS · click'],
    ]);
    for (const e of bad) expect(Object.keys(e).filter((k) => !['ts', 'conversationId', 'accountId', 'tool', 'outcome', 'level', 'detail'].includes(k))).toEqual([]);
  });

  it('a stale picture, another app on top, the menu bar, MuxCode itself, the desktop: each said, nothing posted', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    // The window moved since the picture: which one, and how, is said (TF 5.17, 2026-09-29).
    h.setWorld({ ...WORLD, windows: WINDOWS.map((w) => (w.id === 201 ? { ...w, frame: { ...w.frame, x: 160 } } : w)) });
    const stale = await s.call(c, 'click', { x: 686, y: 491 });
    expect([textOf(stale), stale.isError]).toEqual([staleShot({ kind: 'moved', app: 'Preview', atPoint: true }), undefined]);
    expect(textOf(stale)).toBe('Not done: a window of Preview in your latest screenshot has moved since. Take a new screenshot and use its coordinates.');
    // Another app's window lies over the point now.
    h.setWorld({ ...WORLD, covered: { bundleId: 'com.apple.TextEdit', name: 'TextEdit', pid: 4999 } });
    expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toBe(covered('TextEdit', 'Preview'));
    // A window with no app of its own (a notification): refused, failing closed. (The menu bar strip has its own answer: menu.test.ts.)
    h.setWorld({ ...WORLD, covered: { bundleId: null as unknown as string, name: undefined, pid: 390 } });
    expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toBe(SYSTEM_ON_TOP);
    // MuxCode's own window.
    h.setWorld({
      ...WORLD, apps: [...APPS, { bundleId: 'app.muxcode', name: 'MuxCode', teamId: 'ABCDE12345', pid: 900 }],
      windows: [{ id: 300, bundleId: 'app.muxcode', frame: { x: 500, y: 300, w: 200, h: 200 }, displayId: 1 }, ...WINDOWS],
    });
    expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toBe(covered('MuxCode', 'Preview'));
    // Only the desktop there (the picture showed nothing there either: its margin). With MetaTrader's window there, it is on top.
    expect(textOf(await s.call(c, 'click', { x: 2, y: 2 }))).toBe(covered('MetaTrader 5'));
    h.setWorld({ ...WORLD, windows: WINDOWS.filter((w) => w.id !== 205) });
    expect(textOf(await s.call(c, 'click', { x: 2, y: 2 }))).toBe(NOTHING_THERE);
    expect(posted()).toEqual([]);
    const refusals = s.auditLog(20).filter((e) => e.outcome === 'refused' && e.tool === 'click').map((e) => e.detail);
    expect(refusals).toEqual(expect.arrayContaining([
      'STALE_SHOT · click (686, 491) · a window of Preview moved, at the point · 900 × 640 pt', 'COVERED · click (686, 491)', 'NOTHING_THERE · click (2, 2)',
    ]));
  });

  it('a display’s corner (the re-review): refused before anything moves there, the owner’s hot corner never set off', async () => {
    // Preview full screen: its window reaches every corner of the display, and so does the picture.
    const full = { x: 0, y: 0, w: 1512, h: 982 };
    h.setWorld({ ...WORLD, windows: [{ id: 201, bundleId: 'com.apple.Preview', frame: full, displayId: 1, title: 'Report.pdf' }] });
    const s = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'To press Continue.' });
    const shot = textOf(await s.call(c, 'screenshot', { app: 'Preview' }));
    const [, w, hgt] = /· (\d+) × (\d+) px/.exec(shot)!.map(Number);
    for (const [x, y] of [[0, 0], [w! - 1, 0], [0, hgt! - 1], [w! - 1, hgt! - 1], [5, 5]]) {
      const r = await s.call(c, 'click', { x, y });
      expect([textOf(r), r.isError], `(${x}, ${y})`).toEqual([DISPLAY_CORNER, undefined]);
    }
    const drag = await s.call(c, 'drag', { from_x: 400, from_y: 300, to_x: w! - 2, to_y: hgt! - 2 });
    expect(textOf(drag)).toBe(DISPLAY_CORNER);
    expect(posted()).toEqual([]);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'drag', outcome: 'refused', detail: `DISPLAY_CORNER · drag (400, 300) → (${w! - 2}, ${hgt! - 2})` });
    expect(computerNotice(DISPLAY_CORNER)).toBe('Not done: that point is in a corner of the screen (a hot corner)');
    // Neither end in a corner (nor at the very edge), but the straight line between them cuts the bottom-left one (the pointer is moved
    // along it, and back along it on a take-back): the helper looks at every point of the way before anything is posted, `corner` with
    // e.data.path. Pixels of the picture, from points of the display (its width over the display's).
    await new Promise((r) => setTimeout(r, 1_000));   // at most 8 actions a second
    const px = (pt: number) => Math.round((pt * w!) / full.w);
    const [ax, ay, bx, by] = [px(10.5), px(978.5), px(3.5), px(970.5)];
    const cut = await s.call(c, 'drag', { from_x: ax, from_y: ay, to_x: bx, to_y: by });
    expect([textOf(cut), cut.isError]).toEqual([DRAG_PATH_CORNER, undefined]);
    expect(h.requests('drag')).toHaveLength(1);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'drag', outcome: 'refused', detail: `DISPLAY_CORNER · drag (${ax}, ${ay}) → (${bx}, ${by})` });
    expect(computerNotice(DRAG_PATH_CORNER)).toBe('Not done: the drag passed a corner of the screen (a hot corner)');
    expect(posted()).toEqual([]);
    // Along the edge, clear of the corner and a few points in, the same drag goes.
    expect(textOf(await s.call(c, 'drag', { from_x: ax, from_y: ay, to_x: 60, to_y: ay }))).toMatch(/^Dragged/);
    // A little further in, it goes.
    expect(textOf(await s.call(c, 'click', { x: 40, y: 40 }))).toMatch(/^Clicked/);
    expect(posted()).toHaveLength(2);
  });

  it('the picture is old once ANY window in it moved or closed, even with the target’s own window where it was', async () => {
    const s = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'r' });
    await s.call(c, 'request_access', { app: 'Notes', level: 'click', reason: 'r' });
    await s.call(c, 'screenshot', {});
    const both = { origin: { x: 112, y: 82 }, scale: 1372 / 1196 };
    const px = { x: Math.round((300 - 112) * both.scale), y: Math.round((300 - 82) * both.scale) };   // Preview alone
    // Notes closed: where the model saw Notes, something else may be now — the whole picture is old (a document window, not a passing
    // one: geometry.ts passing), and the answer says which.
    h.setWorld({ ...WORLD, windows: WINDOWS.map((w) => (w.id === 202 ? { ...w, onScreen: false } : w)) });
    expect(textOf(await s.call(c, 'click', px))).toBe(staleShot({ kind: 'closed', app: 'Notes', atPoint: false }));
    expect(s.auditLog(1)[0]).toMatchObject({ detail: `STALE_SHOT · click (${px.x}, ${px.y}) · a window of Notes closed or left the screen, elsewhere in the picture · 600 × 500 pt` });
    // Notes moved.
    h.setWorld({ ...WORLD, windows: WINDOWS.map((w) => (w.id === 202 ? { ...w, frame: { ...w.frame, y: 260 } } : w)) });
    expect(textOf(await s.call(c, 'click', px))).toBe(staleShot({ kind: 'moved', app: 'Notes', atPoint: false }));
    expect(h.requests('hitTest')).toEqual([]);
    expect(posted()).toEqual([]);
    h.setWorld(WORLD);
    expect(textOf(await s.call(c, 'click', px))).toMatch(/^Clicked in Preview\./);
  });

  it('a window of the picture raised since over the one it showed in front at the point: not a target there, nothing posted', async () => {
    const s = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'r' });
    await s.call(c, 'request_access', { app: 'Notes', level: 'click', reason: 'r' });
    await s.call(c, 'screenshot', {});
    // The shot of both: Preview in front of Notes where they overlap. (900, 300) is in both; the picture showed Preview there.
    const both = { origin: { x: 112, y: 82 }, scale: 1372 / 1196 };
    const px = { x: Math.round((900 - 112) * both.scale), y: Math.round((300 - 82) * both.scale) };
    // Notes raised (the owner clicked it, or Claude did where only Notes was): no frame changed, and both apps may be clicked.
    h.setWorld({ ...WORLD, windows: [WINDOWS[1]!, WINDOWS[0]!, ...WINDOWS.slice(2)] });
    const r = await s.call(c, 'click', px);
    expect([textOf(r), r.isError]).toEqual([staleShot({ kind: 'raised', app: 'Notes', over: 'Preview', atPoint: true }), undefined]);
    expect(textOf(r)).toBe('Not done: at that point a window of Notes has come in front of the window of Preview your latest screenshot showed there. Take a new screenshot and use its coordinates.');
    expect(computerNotice(textOf(r))).toBe('Not done: a window of Notes came in front of Preview after Claude’s screenshot');
    expect(h.requests('hitTest')).toHaveLength(1);
    expect(posted()).toEqual([]);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'click', outcome: 'refused',
      detail: `STALE_SHOT · click (${px.x}, ${px.y}) · a window of Notes came in front of Preview’s at the point · 600 × 500 pt` });
    // Where the picture showed Notes alone, Notes is still the target.
    const notesOnly = { x: Math.round((1200 - 112) * both.scale), y: Math.round((300 - 82) * both.scale) };
    expect(textOf(await s.call(c, 'click', notesOnly))).toMatch(/^Clicked in Notes\./);
    expect(posted().map((l) => l.expect?.front)).toEqual([[202]]);
  });

  describe('which window made the picture stale, and a passing one (TF 5.17, the owner’s Mac, 2026-09-29)', () => {
    // A completion list of Preview's, as TextEdit showed one while the owner typed: small, at the normal layer; and a pop-up at 101.
    const COMPLETION = { id: 230, bundleId: 'com.apple.Preview', frame: { x: 300, y: 200, w: 220, h: 180 }, displayId: 1 };
    const POPUP = { id: 231, bundleId: 'com.apple.Preview', frame: { x: 700, y: 500, w: 160, h: 90 }, displayId: 1, layer: 101 };
    const withPassing: FakeWorld = { ...WORLD, windows: [COMPLETION, POPUP, ...WINDOWS] };

    it('a passing window that came and went away from the point leaves the picture standing: the click goes, checked at its point as ever', async () => {
      h.setWorld(withPassing);
      const s = await make();
      const { c } = ctx();
      await readyToClick(s, c);
      h.setWorld(WORLD);   // both gone
      const r = await s.call(c, 'click', { x: 686, y: 491 });   // (599.11, 430.65): Preview's window, clear of both
      expect(textOf(r)).toBe(clicked('Preview', { label: 'Continue' }));
      // The helper was still told exactly what the picture showed in front at the point, and checked it.
      expect(posted().map((l) => l.expect?.front)).toEqual([[201]]);
      // Moved away instead, clear of the point where the picture showed it and where it is now: the same. (A new picture that shows it
      // first: one that doesn't never looks at it — the re-review.)
      await new Promise((r2) => setTimeout(r2, 150));
      h.setWorld(withPassing);
      await s.call(c, 'screenshot', { app: 'Preview' });
      h.setWorld({ ...WORLD, windows: [{ ...COMPLETION, frame: { ...COMPLETION.frame, y: 100 } }, POPUP, ...WINDOWS] });
      expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
      expect(posted()).toHaveLength(2);
    });

    it('at the point it counts: the picture showed it in front there, and it closed — named, and nothing posted', async () => {
      h.setWorld(withPassing);
      const s = await make();
      const { c } = ctx();
      await readyToClick(s, c);
      h.setWorld(WORLD);
      const px = { x: Math.round((400 - PREVIEW_SHOT.origin.x) * PREVIEW_SHOT.scale), y: Math.round((300 - PREVIEW_SHOT.origin.y) * PREVIEW_SHOT.scale) };
      const r = await s.call(c, 'click', px);   // on the completion list, as the picture showed it
      expect([textOf(r), r.isError]).toEqual([staleShot({ kind: 'closed', app: 'Preview', atPoint: true }), undefined]);
      expect(computerNotice(textOf(r))).toBe('Not done: a window of Preview closed after Claude’s screenshot');
      expect(s.auditLog(1)[0]).toMatchObject({ outcome: 'refused',
        detail: `STALE_SHOT · click (${px.x}, ${px.y}) · a window of Preview closed or left the screen, at the point · 220 × 180 pt` });
      expect(posted()).toEqual([]);
      expect(h.requests('hitTest')).toEqual([]);
    });

    it('a passing window that came up at the point since: the hit test refuses it, named', async () => {
      const s = await make();
      const { c } = ctx();
      await readyToClick(s, c);
      h.setWorld({ ...WORLD, windows: [{ ...POPUP, frame: { x: 560, y: 400, w: 160, h: 90 } }, ...WINDOWS] });
      const r = await s.call(c, 'click', { x: 686, y: 491 });
      expect(textOf(r)).toBe(staleShot({ kind: 'appeared', app: 'Preview', atPoint: true }));
      expect(s.auditLog(1)[0]).toMatchObject({ detail: 'STALE_SHOT · click (686, 491) · a window of Preview not in the picture is on top at the point · 160 × 90 pt, layer 101' });
      expect(posted()).toEqual([]);
    });

    it('the helper’s own stale answer names what changed there too: moved after main looked, before it posts', async () => {
      const world: FakeWorld = { ...WORLD, delay: { activity: 400 } };
      h.setWorld(world);
      const s = await make();
      const { c } = ctx();
      await readyToClick(s, c);
      const pending = s.call(c, 'click', { x: 686, y: 491 });
      await waitFor(() => h.requests('activity').length === 1, 'the owner rail to ask the helper');
      h.setWorld({ ...world, windows: WINDOWS.map((w) => (w.id === 201 ? { ...w, frame: { ...w.frame, x: 125 } } : w)) });
      const r = await pending;
      expect([textOf(r), r.isError]).toEqual([staleShot({ kind: 'moved', app: 'Preview', atPoint: true }), undefined]);
      expect(h.requests('click')).toHaveLength(1);
      expect(s.auditLog(1)[0]).toMatchObject({ detail: 'STALE_SHOT · click (686, 491) · a window of Preview moved, at the point · 900 × 640 pt' });
      expect(posted()).toEqual([]);
    });

    /** A click whose world changes after main's own look (its hit test passed) and before the helper's check: the helper's answer. */
    async function helperAnswer(after: (world: FakeWorld) => FakeWorld) {
      const world: FakeWorld = { ...WORLD, delay: { activity: 400 } };
      h.setWorld(world);
      const s = await make();
      const { c } = ctx();
      await readyToClick(s, c);
      const pending = s.call(c, 'click', { x: 686, y: 491 });
      await waitFor(() => h.requests('activity').length === 1, 'the owner rail to ask the helper');
      h.setWorld(after(world));
      const r = await pending;
      expect(h.requests('click')).toHaveLength(1);
      expect(posted()).toEqual([]);
      return { r, note: s.auditLog(1)[0]!.detail };
    }

    it('the helper’s own `appeared`: a window of Preview the picture didn’t show came up at the point after main looked — named, with its size and layer', async () => {
      const { r, note } = await helperAnswer((w) => ({ ...w, windows: [{ ...POPUP, frame: { x: 560, y: 400, w: 160, h: 90 } }, ...WINDOWS] }));
      expect([textOf(r), r.isError]).toEqual([staleShot({ kind: 'appeared', app: 'Preview', atPoint: true }), undefined]);
      expect(note).toBe('STALE_SHOT · click (686, 491) · a window of Preview not in the picture is on top at the point · 160 × 90 pt, layer 101');
    });

    it('the helper’s own `resized`: the note gives the size the picture showed, not the new one', async () => {
      const { r, note } = await helperAnswer((w) => ({ ...w, windows: WINDOWS.map((x) => (x.id === 201 ? { ...x, frame: { ...x.frame, w: 950 } } : x)) }));
      expect([textOf(r), r.isError]).toEqual([staleShot({ kind: 'resized', app: 'Preview', atPoint: true }), undefined]);
      expect(note).toBe('STALE_SHOT · click (686, 491) · a window of Preview changed size, at the point · 900 × 640 pt');
    });

    it('the helper’s own `changing` and `slow` name the app acted on, whatever is at the point after its look — only the desktop, or another app', async () => {
      const s = await make();
      const { c } = ctx();
      await readyToClick(s, c);
      const at = 'STALE_SHOT · click (686, 491) · ';
      // What Preview showed there (its open menu) went while the helper read it, and only the desktop is behind it: never a bare STALE_SHOT.
      h.setWorld({ ...WORLD, changesWhileChecked: { change: 'changing', hit: 'none' } });
      let r = await s.call(c, 'click', { x: 686, y: 491 });
      expect([textOf(r), r.isError]).toEqual([staleShot({ kind: 'changing', app: 'Preview', atPoint: true }), undefined]);
      expect(textOf(r)).not.toBe(STALE_SHOT);
      expect(s.auditLog(1)[0]).toMatchObject({ outcome: 'refused', detail: `${at}what Preview shows at the point changed while the helper checked it` });
      // Another app's window is at the point after the look (MuxCode's): still Preview's change, never "in MuxCode".
      h.setWorld({ ...WORLD, changesWhileChecked: { change: 'changing', hit: { bundleId: 'app.muxcode', name: 'MuxCode', pid: 900 } } });
      r = await s.call(c, 'click', { x: 686, y: 491 });
      expect(textOf(r)).toBe(staleShot({ kind: 'changing', app: 'Preview', atPoint: true }));
      expect(computerNotice(textOf(r))).toBe('Not done: what was there in Preview changed while MuxCode checked it');
      expect(s.auditLog(1)[0]).toMatchObject({ detail: `${at}what Preview shows at the point changed while the helper checked it` });
      h.setWorld({ ...WORLD, changesWhileChecked: { change: 'slow', hit: 'none' } });
      r = await s.call(c, 'click', { x: 686, y: 491 });
      expect([textOf(r), r.isError]).toEqual([staleShot({ kind: 'slow', app: 'Preview', atPoint: true }), undefined]);
      expect(s.auditLog(1)[0]).toMatchObject({ detail: `${at}what Preview shows at the point: the helper took too long to check it` });
      expect(h.requests('click')).toHaveLength(3);
      expect(posted()).toEqual([]);
    });
  });

  it('two windows of one app swap places after main looked and before the helper posts: the helper refuses (expect.front)', async () => {
    const second = { id: 210, bundleId: 'com.apple.Preview', frame: { x: 400, y: 150, w: 500, h: 400 }, displayId: 1, title: 'Notes.pdf' };
    const world: FakeWorld = { ...WORLD, windows: [WINDOWS[0]!, second, ...WINDOWS.slice(1)], delay: { activity: 400 } };
    h.setWorld(world);
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    const pending = s.call(c, 'click', { x: 686, y: 491 });   // (599.11, 430.65): in both of Preview's windows; the picture showed 201
    await waitFor(() => h.requests('activity').length === 1, 'the owner rail to ask the helper');
    h.setWorld({ ...world, windows: [second, WINDOWS[0]!, ...WINDOWS.slice(1)] });   // 210 raised: one grant covers both
    const r = await pending;
    // The helper's own `stale` says what changed (e.data.change), named with the app of what is there now.
    expect([textOf(r), r.isError]).toEqual([staleShot({ kind: 'raised', app: 'Preview', over: 'Preview', atPoint: true }), undefined]);
    expect(s.auditLog(1)[0]).toMatchObject({ outcome: 'refused',
      detail: 'STALE_SHOT · click (686, 491) · a window of Preview came in front of another of its windows at the point · 500 × 400 pt' });
    expect(h.requests('click').map((l) => (l.p?.expect as { front?: number[] }).front)).toEqual([[201]]);
    expect(posted()).toEqual([]);
  });

  it('a display’s outer edge (the re-check’s review): refused before anything moves there, the Dock or a full-screen app’s menu bar never brought up', async () => {
    // Preview full screen: its window reaches every edge of the display, and so does the picture.
    const full = { x: 0, y: 0, w: 1512, h: 982 };
    h.setWorld({ ...WORLD, windows: [{ id: 201, bundleId: 'com.apple.Preview', frame: full, displayId: 1, title: 'Report.pdf' }] });
    const s = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'To press Continue.' });
    const shot = textOf(await s.call(c, 'screenshot', { app: 'Preview' }));
    const [, w, hgt] = /· (\d+) × (\d+) px/.exec(shot)!.map(Number);
    // The last row and column of the picture: the bottom edge, where an auto-hidden Dock comes up, the top, and both sides.
    for (const [x, y] of [[700, hgt! - 1], [700, 0], [0, 400], [w! - 1, 400]]) {
      const r = await s.call(c, 'click', { x, y });
      expect([textOf(r), r.isError], `(${x}, ${y})`).toEqual([DISPLAY_EDGE, undefined]);
    }
    await new Promise((r) => setTimeout(r, 1_000));   // at most 8 actions a second
    // A drag that starts in the bottom row: its take-back or a stop would let go there, over the Dock come up.
    const drag = await s.call(c, 'drag', { from_x: 700, from_y: hgt! - 1, to_x: 400, to_y: 300 });
    expect([textOf(drag), drag.isError]).toEqual([DISPLAY_EDGE, undefined]);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'drag', outcome: 'refused', detail: `DISPLAY_EDGE · drag (700, ${hgt! - 1}) → (400, 300)` });
    expect(computerNotice(DISPLAY_EDGE)).toBe('Not done: that point is at the very edge of the screen (the Dock or the menu bar)');
    expect(posted()).toEqual([]);
    // A few points in, it goes.
    expect(textOf(await s.call(c, 'click', { x: 700, y: hgt! - 5 }))).toMatch(/^Clicked/);
    expect(posted()).toHaveLength(1);
  });

  it('the helper’s own `edge` (the fourth review): a drag whose way runs along an outer edge is DRAG_PATH_EDGE, and a point main let through that is at the edge when the helper looks is DISPLAY_EDGE', async () => {
    // Preview full screen on display 1, with a display below its right-hand part (as ClickMethodsTests' stacked displays): display 1's
    // bottom is an outer edge where nothing lies below it (x < 500), and no edge above display 2.
    const full = { x: 0, y: 0, w: 1512, h: 982 };
    const displays = [
      { id: 1, frame: full, visibleFrame: { x: 0, y: 33, w: 1512, h: 890 }, scale: 2, main: true },
      { id: 2, frame: { x: 500, y: 982, w: 1920, h: 1080 }, visibleFrame: { x: 500, y: 982, w: 1920, h: 1080 }, scale: 1, main: false },
    ];
    const world: FakeWorld = { ...WORLD, displays, windows: [{ id: 201, bundleId: 'com.apple.Preview', frame: full, displayId: 1, title: 'Report.pdf' }] };
    h.setWorld(world);
    const s = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'To move a page.' });
    const shot = textOf(await s.call(c, 'screenshot', { app: 'Preview' }));
    const [, w, hgt] = /· (\d+) × (\d+) px/.exec(shot)!.map(Number);
    const yOf = (py: number) => (py * full.h) / hgt!;
    // The start in the lowest row two points or more above the bottom, near the left; the end in the last row just right of x = 500,
    // where display 2 lies below: main's guard (the helper's hitTest) lets both ends through. The straight line between them runs
    // within 2 pt of display 1's bottom where nothing lies below it, just left of x = 500: the helper's path check refuses it.
    let fromY = hgt! - 1;
    while (yOf(fromY) > full.h - 2) fromY -= 1;
    const [fromX, toX, toY] = [Math.round((20 * w!) / full.w), Math.round((520 * w!) / full.w), hgt! - 1];
    const along = await s.call(c, 'drag', { from_x: fromX, from_y: fromY, to_x: toX, to_y: toY });
    expect([textOf(along), along.isError]).toEqual([DRAG_PATH_EDGE, undefined]);
    expect(h.requests('hitTest').length).toBeGreaterThanOrEqual(2);
    expect(h.requests('drag')).toHaveLength(1);
    expect(posted()).toEqual([]);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'drag', outcome: 'refused', detail: `DISPLAY_EDGE · drag (${fromX}, ${fromY}) → (${toX}, ${toY})` });
    expect(computerNotice(textOf(along))).toBe('Not done: the drag ran along the very edge of the screen (the Dock or the menu bar)');
    // The same end, from the middle of the screen: the way stays clear, and it goes.
    await new Promise((r) => setTimeout(r, 1_000));   // at most 8 actions a second
    const middle = { from_x: Math.round(w! / 2), from_y: Math.round(hgt! / 2), to_x: toX, to_y: toY };
    expect(textOf(await s.call(c, 'drag', middle))).toMatch(/^Dragged/);
    expect(posted()).toHaveLength(1);
    // Display 2 unplugged after main's guard looked (its hitTest) and before the helper does: the end is at an outer edge now, and the
    // helper's own `edge` (no path) is DISPLAY_EDGE, never its raw sentence.
    h.setWorld({ ...world, delay: { activity: 400 } });
    const asked = h.requests('activity').length;
    const pending = s.call(c, 'drag', middle);
    await waitFor(() => h.requests('activity').length > asked, 'the owner rail to ask the helper');
    h.setWorld({ ...world, displays: [displays[0]!], delay: { activity: 400 } });
    const unplugged = await pending;
    expect([textOf(unplugged), unplugged.isError]).toEqual([DISPLAY_EDGE, undefined]);
    expect(h.requests('drag')).toHaveLength(3);
    expect(posted()).toHaveLength(1);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'drag', outcome: 'refused', detail: `DISPLAY_EDGE · drag (${middle.from_x}, ${middle.from_y}) → (${toX}, ${toY})` });
  });

  it("the Stop pill in the corner: never clicked, whatever is under it", async () => {
    const ui = fakeUi();
    const full = { x: 0, y: 0, w: 1512, h: 982 };
    h.setWorld({ ...WORLD, windows: [{ id: 201, bundleId: 'com.apple.Preview', frame: full, displayId: 1 }] });
    const s = await make({ ui: ui.ui });
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'r' });
    await s.call(c, 'screenshot', { app: 'Preview' });
    // The overlay's pill: the work area's bottom-right corner (stopPillRect; with the esc esc cap, since the helper holds Accessibility
    // and so watches Esc), sent to the helper with setOverlays.
    await waitFor(() => (h.requests('setOverlays').at(-1)?.p?.stopBar as { w?: number } | undefined)?.w === 176, 'the pill sent to the helper');
    expect(h.requests('setOverlays').at(-1)!.p!.stopBar).toEqual({ x: 1320, y: 875, w: 176, h: 32 });
    const scale = 1372 / 1512;
    const r = await s.call(c, 'click', { x: Math.round(1400 * scale), y: Math.round(890 * scale) });
    expect([textOf(r), r.isError]).toEqual([OVER_STOP_BAR, undefined]);
    expect(posted()).toEqual([]);
  });

  it('a drag starts and ends in one app', async () => {
    const s = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'r' });
    await s.call(c, 'request_access', { app: 'Notes', level: 'click', reason: 'r' });
    await s.call(c, 'screenshot', {});
    // The shot of both: Preview's and Notes' windows ± 8 pt → {112, 82, 1196, 626}, fitted into 1372 px.
    const both = { origin: { x: 112, y: 82 }, scale: 1372 / 1196 };
    const px = (g: { x: number; y: number }) => ({ x: Math.round((g.x - both.origin.x) * both.scale), y: Math.round((g.y - both.origin.y) * both.scale) });
    const from = px({ x: 300, y: 300 });   // Preview only
    const to = px({ x: 1200, y: 300 });    // Notes only
    expect(textOf(await s.call(c, 'drag', { from_x: from.x, from_y: from.y, to_x: to.x, to_y: to.y }))).toBe(dragAcross('Preview', 'Notes'));
    expect(posted()).toEqual([]);
  });

  it('clicking needs click of the app on top: a see grant, a browser, another app than the one allowed', async () => {
    const s = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    await s.call(c, 'screenshot', { app: 'Preview' });
    expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toBe(levelTooLow('Preview', 'see', 'click', 'click'));
    // A browser stops at see by default: the card isn't even shown for click (a rule or bypass mode lifts it).
    const browser = ctx();
    expect(textOf(await s.call(browser.c, 'request_access', { app: 'Safari', level: 'click', reason: 'r' }))).toMatch(/^Safari is a browser/);
    expect(browser.cards).toEqual([]);
    expect(posted()).toEqual([]);
    expect(s.getState().lock).toBeUndefined();   // a refused action takes no lock
  });

  it('bypass mode clicks with no card; a standing rule does too', async () => {
    const s = await make();
    const bypass = ctx({ mode: 'bypassPermissions' });
    await s.call(bypass.c, 'request_access', { app: 'Preview', level: 'see', reason: 'r' });
    await s.call(bypass.c, 'screenshot', { app: 'Preview' });
    expect(textOf(await s.call(bypass.c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked “Continue” in Preview\./);
    expect(bypass.cards).toEqual([]);
    expect(s.sessionState('c1').grants).toEqual([expect.objectContaining({ level: 'click', by: 'bypass' })]);
    expect(s.auditLog(5).some((e) => e.outcome === 'granted' && e.level === 'click' && e.detail === 'auto-granted (bypass mode)')).toBe(true);
  });
});

describe("a password manager in a browser (the review's finding 15)", () => {
  // Safari where Preview's window was (so the picture's geometry is PREVIEW_SHOT's), Preview elsewhere.
  const SAFARI_WORLD: FakeWorld = {
    ...WORLD,
    windows: [
      { id: 206, bundleId: 'com.apple.Safari', frame: PREVIEW_FRAME, displayId: 1, title: 'Example' },
      { id: 201, bundleId: 'com.apple.Preview', frame: { x: 1100, y: 90, w: 300, h: 300 }, displayId: 1, title: 'Report.pdf' },
    ],
  };

  it("a browser lifted to click never clicks an extension's page, a page of saved passwords or a password manager's control, nor what it can't read there", async () => {
    h.setWorld(SAFARI_WORLD);
    const s = await make();
    const { c } = ctx({ mode: 'bypassPermissions' });
    await s.call(c, 'request_access', { app: 'Safari', level: 'see', reason: 'r' });
    expect(textOf(await s.call(c, 'screenshot', { app: 'Safari' }))).toMatch(/^Screenshot 1 of Safari/);
    const g = globalOf(686, 491);
    for (const page of ['extension', 'passwords', 'manager'] as const) {
      h.setWorld({ ...SAFARI_WORLD, pagesAt: { [`${g.x},${g.y}`]: page } });
      const r = await s.call(c, 'click', { x: 686, y: 491 });
      expect([textOf(r), r.isError], page).toEqual([PASSWORD_MANAGER, true]);
    }
    h.setWorld({ ...SAFARI_WORLD, pagesAt: { [`${g.x},${g.y}`]: 'unreadable' } });
    const unreadable = await s.call(c, 'scroll', { x: 686, y: 491, direction: 'down', amount: 3 });
    expect([textOf(unreadable), unreadable.isError]).toEqual([PAGE_UNREADABLE, undefined]);
    expect(posted()).toEqual([]);
    expect(s.auditLog(2).map((e) => [e.outcome, e.detail])).toEqual([
      ['refused', 'PAGE_UNREADABLE · scroll (686, 491)'], ['refused', 'PASSWORD_MANAGER · click (686, 491)'],
    ]);
    expect(computerNotice(PASSWORD_MANAGER)).toBe('Not done: that was a password manager or a browser extension’s page, which Claude never uses');
    // An ordinary page there: the click goes.
    h.setWorld(SAFARI_WORLD);
    expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked “Continue” in Safari\./);
    expect(posted()).toHaveLength(1);
  });

  it('only a browser is read for pages (the fake mirrors the helper: PageRules.isBrowser)', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, pagesAt: { '599.11,430.65': 'extension' } });
    expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked “Continue” in Preview\./);
  });
});

describe('Accessibility is the helper’s, asked for only on the owner’s click', () => {
  it('without it: the model is told before its first click, nothing reaches the helper, and Settings can ask for it', async () => {
    h.setWorld({ ...WORLD, tcc: { screenRecording: 'granted', accessibility: 'denied' } });
    const s = await make();
    const { c } = ctx();
    expect(textOf(await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'r' })))
      .toBe(`Allowed: Preview — click for this session. ${ACCESSIBILITY_PENDING_NOTE}`);
    await s.call(c, 'screenshot', { app: 'Preview' });
    const r = await s.call(c, 'click', { x: 686, y: 491 });
    expect([textOf(r), r.isError]).toEqual([NO_ACCESSIBILITY, true]);
    expect(NO_ACCESSIBILITY).toMatch(/“MuxCode Computer Helper” \(never to MuxCode itself\)/);
    expect(h.requests('hitTest')).toEqual([]);
    expect(h.requests('click')).toEqual([]);
    expect(s.getState()).toMatchObject({ accessibility: 'denied', click: 'accessibility' });
    expect(h.requests('requestPermission')).toEqual([]);   // nothing asked on the model's behalf
    // The owner's click in Settings: the helper raises the prompt (it names the helper) and main follows.
    await s.requestPermission('accessibility');
    expect(h.requests('requestPermission').map((l) => l.p)).toEqual([{ kind: 'accessibility' }]);
    expect(s.auditLog(1)[0]).toMatchObject({ outcome: 'done', detail: expect.stringMatching(/asked macOS to let the helper use Accessibility/) });
    h.setWorld(WORLD);
    await s.refreshStatus();
    expect(s.getState()).toMatchObject({ accessibility: 'granted', click: 'ready' });
    expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
  });

  it('the helper refuses too when it lacks it (read later than main’s reading): nothing posted', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, untrusted: true });
    expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toBe(NO_ACCESSIBILITY);
    expect(posted()).toEqual([]);
  });

  describe('granted while the helper runs (TF 5.17, the owner’s Mac, 2026-09-29): macOS answers its posting preflight from its first reading', () => {
    const DENIED: FakeWorld = { ...WORLD, tcc: { screenRecording: 'granted', accessibility: 'denied' }, grantsAtLaunch: true };
    const GRANTED: FakeWorld = { ...DENIED, tcc: { screenRecording: 'granted', accessibility: 'granted' } };
    const starts = () => h.log().filter((l) => l.event === 'start').map((l) => l.pid);
    const pidNow = (s: ComputerService) => s.helper()!.state().pid!;
    /** Clicking ready on the new helper's own status (the reading kept through the relaunch reads ready a moment before it). */
    const clickReady = (s: ComputerService) => s.getState().click === 'ready' && s.getState().postEvents === 'granted';

    it('the helper asks, main relaunches it, and clicking is ready at once — its watches, the Esc key and the overlays asked for again', async () => {
      h.setWorld(DENIED);
      const ui = fakeUi();
      const s = await make({ ui: ui.ui });
      const { c } = ctx();
      expect(textOf(await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'r' }))).toContain(ACCESSIBILITY_PENDING_NOTE);
      await s.call(c, 'screenshot', { app: 'Preview' });
      const first = pidNow(s);
      await waitFor(() => h.requests('setOverlays').some((l) => l.pid === first), 'the overlays named to the helper');
      expect(s.getState()).toMatchObject({ accessibility: 'denied', postEvents: 'denied', click: 'accessibility' });
      const pushed: ReturnType<ComputerService['getState']>[] = [];
      s.on('state', (st: ReturnType<ComputerService['getState']>) => pushed.push(st));
      // The owner switches the helper on in System Settings. The running helper's own posting reading is its launch's, so it still
      // couldn't click; its tcc event says so (`relaunch`), and main relaunches it — no button, no prompt.
      h.setWorld(GRANTED);
      await waitFor(() => clickReady(s), 'clicking ready without a manual relaunch');
      const second = pidNow(s);
      expect(second).not.toBe(first);
      expect(s.getState()).toMatchObject({ accessibility: 'granted', postEvents: 'granted', click: 'ready', helper: { phase: 'ready' } });
      expect(pushed.at(-1)).toMatchObject({ click: 'ready', postEvents: 'granted' });   // the UI is told at once
      expect(h.requests('quit').map((l) => l.pid)).toEqual([first]);
      expect(h.requests('requestPermission')).toEqual([]);
      expect(s.auditLog(5).map((e) => e.detail)).toContain('relaunched the helper: Accessibility was granted while it ran');
      // The new helper is told what the old one knew: the overlays (click-through for it, and the Stop pill), the apps' windows, the Esc key.
      const of = (m: string) => h.requests(m).filter((l) => l.pid === second);
      await waitFor(() => of('setOverlays').length > 0 && of('watch').length > 0 && of('keyWatch').length > 0, 'the watches asked for again');
      // The overlays' window numbers as the old helper had them, and the Stop pill (wider once the Esc watch is on: the new helper holds
      // Accessibility, and the old one may have said so too before it quit).
      const before = h.requests('setOverlays').filter((l) => l.pid === first).at(-1)!.p as { windowIds: number[]; stopBar: { y: number; h: number } };
      expect(of('setOverlays')[0]!.p).toMatchObject({ windowIds: before.windowIds, stopBar: { y: before.stopBar.y, h: before.stopBar.h } });
      expect(of('keyWatch').at(-1)!.p).toEqual({ escape: true });
      await waitFor(() => ui.last()?.esc === true, 'the double Esc on');
      // A click goes, and the new helper times the owner's mouse with its tap.
      expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
      expect(posted().map((l) => l.pid)).toEqual([second]);
      await waitFor(() => of('watch').at(-1)?.p?.owner === true, 'the owner watch on the new helper');
      expect((await s.helper()!.request('activity', {})).source).toBe('tap');
      // Once: the new helper, granted from its launch, never asks.
      expect((await s.helper()!.request('status', {})).relaunch).toBe(false);
      expect(starts()).toEqual([first, second]);
    });

    it('a click right after the relaunch, before main has the new helper’s status: its check reads it first', async () => {
      h.setWorld(DENIED);
      const s = await make();
      const { c } = ctx();
      await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'r' });
      await s.call(c, 'screenshot', { app: 'Preview' });
      const first = pidNow(s);
      h.setWorld({ ...GRANTED, delay: { status: 400 } });   // the new helper answers status late
      await waitFor(() => s.helper()!.state().phase === 'ready' && pidNow(s) !== first, 'the new helper');
      expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
      const second = pidNow(s);
      const of = (m: string) => h.requests(m).filter((l) => l.pid === second);
      // The click reached the new helper only after a status read of its own had been answered.
      expect(of('click')[0]!.t - of('status').at(-1)!.t).toBeGreaterThanOrEqual(350);
    });

    it('the check before a click reads the grant first (the helper’s poll hasn’t ticked): the click waits for the new helper, and goes', async () => {
      h.setWorld({ ...DENIED, tccWatch: false });
      const s = await make();
      const { c } = ctx();
      await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'r' });
      await s.call(c, 'screenshot', { app: 'Preview' });
      const first = pidNow(s);
      h.setWorld({ ...GRANTED, tccWatch: false });
      expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
      expect(pidNow(s)).not.toBe(first);
      expect(posted().map((l) => l.pid)).toEqual([pidNow(s)]);
      expect(h.requests('click').map((l) => l.pid)).toEqual([pidNow(s)]);   // never sent to the helper that couldn't post
    });

    it('any helper that comes back is told the overlays again, though they haven’t changed (here a crash): else it counts them as MuxCode’s windows', async () => {
      h.setWorld({ ...WORLD, keyWatch: false });   // no Esc cap: the Stop pill keeps its size through the restart
      const ui = fakeUi();
      const s = await make({ ui: ui.ui });
      const { c } = ctx();
      await readyToClick(s, c);
      const first = pidNow(s);
      await waitFor(() => h.requests('setOverlays').some((l) => l.pid === first), 'the overlays named to the helper');
      const named = h.requests('setOverlays').filter((l) => l.pid === first).at(-1)!.p;
      process.kill(first, 'SIGKILL');   // the fake helper, our own child
      await waitFor(() => s.helper()!.state().phase === 'ready' && pidNow(s) !== first, 'a new helper');
      await waitFor(() => h.requests('setOverlays').some((l) => l.pid === pidNow(s)), 'the overlays named to the new helper');
      expect(h.requests('setOverlays').filter((l) => l.pid === pidNow(s)).at(-1)!.p).toEqual(named);
    });

    it('asked again at once — Accessibility taken away and given back — it is not relaunched in a loop; after GRANT_RELAUNCH_GAP_MS it is', async () => {
      let skew = 0;
      h.setWorld(DENIED);
      const s = await make({ now: () => Date.now() + skew });
      await s.startHelper();
      h.setWorld(GRANTED);
      await waitFor(() => clickReady(s), 'the first relaunch');
      const second = pidNow(s);
      h.setWorld(DENIED);
      await waitFor(() => s.getState().accessibility === 'denied', 'taken away');
      h.setWorld(GRANTED);
      await waitFor(() => s.getState().accessibility === 'granted', 'given back');
      // The second helper read it denied since its launch, so it asks too; within the gap it is left as it is.
      expect((await s.helper()!.request('status', {})).relaunch).toBe(true);
      await s.refreshStatus();
      expect([pidNow(s), starts().length]).toEqual([second, 2]);
      // Once the gap has passed it is relaunched, with nothing reading its status by hand: its tcc event came only once, and main saw it
      // read Accessibility off since it started, so the ask was asked again (the re-review: it was dropped until a click or Grant).
      skew = GRANT_RELAUNCH_GAP_MS + 1;
      await waitFor(() => starts().length === 3 && clickReady(s), 'relaunched once the gap has passed', 5_000);
      expect(pidNow(s)).not.toBe(second);
      expect(s.getState()).toMatchObject({ click: 'ready', postEvents: 'granted' });
    });

    it('a helper that asks again at once though main saw it read Accessibility granted all along is a fault: not asked again after the gap', async () => {
      let skew = 0;
      h.setWorld(DENIED);
      const s = await make({ now: () => Date.now() + skew });
      await s.startHelper();
      h.setWorld(GRANTED);
      await waitFor(() => clickReady(s), 'the first relaunch');
      const second = pidNow(s);
      h.setWorld({ ...GRANTED, relaunch: true });
      expect(await s.refreshStatus()).toMatchObject({ accessibility: 'granted', click: 'ready' });
      skew = GRANT_RELAUNCH_GAP_MS + 1;
      await new Promise((r) => setTimeout(r, 1_800));
      expect([pidNow(s), starts().length]).toEqual([second, 2]);
    });

    it('a faulty helper that asks from its first status on, though it read Accessibility granted from its launch: not asked again after the gap', async () => {
      let skew = 0;
      h.setWorld(DENIED);
      const s = await make({ now: () => Date.now() + skew });
      await s.startHelper();
      h.setWorld({ ...GRANTED, relaunch: true });
      await waitFor(() => clickReady(s), 'the first relaunch');
      const second = pidNow(s);
      // Its ask right after the relaunch is refused by the gap; its own reading says it never read Accessibility off, so no retry.
      expect(await s.helper()!.request('status', {})).toMatchObject({ relaunch: true, deniedSinceLaunch: false });
      skew = GRANT_RELAUNCH_GAP_MS + 1;
      await new Promise((r) => setTimeout(r, 1_800));
      expect([pidNow(s), starts().length]).toEqual([second, 2]);
    });

    it('the owner pressed Grant: main follows the status every second through the relaunch the grant brings, and after it', async () => {
      h.setWorld(DENIED);
      const s = await make();
      await s.startHelper();
      await s.requestPermission('accessibility');
      const first = pidNow(s);
      // The new helper takes its time to say hello: the relaunch spans a tick of the poll, which skips it and goes on.
      h.setWorld({ ...GRANTED, delay: { hello: 1_300 } });
      await waitFor(() => clickReady(s) && pidNow(s) !== first, 'relaunched', 8_000);
      const reads = h.requests('status').length;
      await waitFor(() => h.requests('status').length >= reads + 2, 'the status still read every second', 4_000);
      expect(starts()).toEqual([first, pidNow(s)]);
    });

    it('the relaunch keeps the permission reading until the new helper’s status: setup never reads Screen Recording off meanwhile', async () => {
      h.setWorld(DENIED);
      const s = await make();
      await s.startHelper();
      const pushed: ReturnType<ComputerService['getState']>[] = [];
      s.on('state', (st: ReturnType<ComputerService['getState']>) => pushed.push(st));
      h.setWorld({ ...GRANTED, exitDelayMs: 300 });
      await waitFor(() => clickReady(s), 'relaunched');
      const during = pushed.filter((st) => st.helper.phase === 'starting');
      expect(during.length).toBeGreaterThan(0);
      expect([...new Set(pushed.map((st) => st.screenRecording))]).toEqual(['granted']);
      expect(pushed.filter((st) => st.accessibility === 'unknown')).toEqual([]);
      // What the old process read of its own posting is not carried into the new one's.
      expect(during.filter((st) => st.postEvents !== undefined)).toEqual([]);
      expect(s.getState()).toMatchObject({ screenRecording: 'granted', accessibility: 'granted', postEvents: 'granted' });
    });

    it('a status answer of the old helper that lands once the relaunch has begun is not taken as the new one’s reading', async () => {
      h.setWorld({ ...DENIED, tccWatch: false });
      const s = await make();
      await s.startHelper();
      const pushed: ReturnType<ComputerService['getState']>[] = [];
      s.on('state', (st: ReturnType<ComputerService['getState']>) => pushed.push(st));
      h.setWorld({ ...GRANTED, tccWatch: false, exitDelayMs: 300 });
      // Two reads in flight: the first answer asks for the relaunch, and the second lands once it has begun.
      await Promise.all([s.refreshStatus(), s.refreshStatus()]);
      await waitFor(() => clickReady(s), 'relaunched');
      expect(pushed.filter((st) => st.helper.phase === 'starting')).not.toEqual([]);
      expect(pushed.filter((st) => st.helper.phase === 'starting' && st.postEvents !== undefined)).toEqual([]);
    });

    it('"Reopen the helper" pressed while the relaunch runs: the helper ends ready, not off', async () => {
      h.setWorld(DENIED);
      const s = await make();
      await s.startHelper();
      h.setWorld({ ...GRANTED, exitDelayMs: 300 });
      await waitFor(() => s.getState().helper.phase === 'starting', 'the relaunch began');
      const after = await s.restartHelper();
      expect(after).toMatchObject({ helper: { phase: 'ready' }, accessibility: 'granted', click: 'ready' });
      await new Promise((r) => setTimeout(r, 500));
      expect(s.getState().helper.phase).toBe('ready');
    });

    it('MuxCode quitting as the grant lands: the helper being stopped is not relaunched', async () => {
      h.setWorld({ ...DENIED, delay: { stop: 600 } });
      const s = await make();
      await s.startHelper();
      const first = pidNow(s);
      const disposing = s.dispose();
      await waitFor(() => h.requests('stop').length === 1, 'the helper told to stop');
      h.setWorld({ ...GRANTED, delay: { stop: 600 } });   // its tcc event says relaunch while dispose waits for the answer
      await disposing;
      await new Promise((r) => setTimeout(r, 300));
      expect(s.auditLog(5).map((e) => e.detail)).not.toContain('relaunched the helper: Accessibility was granted while it ran');
      expect(starts()).toEqual([first]);
      expect(s.helper()!.state().phase).toBe('off');
    });

    // The review of §9.47.
    it('"Reopen the helper" as the grant lands: the stop under way means no relaunch, so none is audited — the restart brings the new helper', async () => {
      h.setWorld({ ...DENIED, delay: { quit: 600 } });
      const s = await make();
      await s.startHelper();
      const first = pidNow(s);
      const restarting = s.restartHelper();
      await waitFor(() => h.requests('quit').length === 1, 'the helper told to quit');
      h.setWorld({ ...GRANTED, delay: { quit: 600 } });   // its tcc event asks for the relaunch while the stop waits for `quit`
      await waitFor(() => h.log().some((l) => l.pid === first && l.m === 'status' && l.t > h.requests('quit')[0]!.t), 'the old helper read after the grant');
      expect(await restarting).toMatchObject({ helper: { phase: 'ready' }, accessibility: 'granted', click: 'ready' });
      await new Promise((r) => setTimeout(r, 300));
      expect(s.auditLog(10).map((e) => e.detail)).not.toContain('relaunched the helper: Accessibility was granted while it ran');
      expect(starts()).toEqual([first, pidNow(s)]);
    });

    it('switched off and on while it relaunches, on again before main reads the new helper: its own reading asks again after the gap', async () => {
      let skew = 0;
      h.setWorld(DENIED);
      const s = await make({ now: () => Date.now() + skew });
      await s.startHelper();
      // The old helper takes a moment to quit and the new one to say hello: the owner's two switches land in between.
      const slow = { delay: { quit: 300, hello: 700 } };
      h.setWorld({ ...GRANTED, ...slow });
      await waitFor(() => s.helper()!.state().phase === 'starting', 'the relaunch began');
      h.setWorld({ ...DENIED, ...slow });   // off: the new process reads it denied at its launch
      await waitFor(() => starts().length === 2, 'the new process launched');
      h.setWorld({ ...GRANTED, ...slow });  // on again before its hello: its tcc watch starts granted, and sends nothing
      await waitFor(() => s.helper()!.state().phase === 'ready' && s.getState().postEvents !== undefined, 'the new helper read');
      expect(s.getState()).toMatchObject({ accessibility: 'granted', postEvents: 'denied', click: 'accessibility' });
      expect(await s.helper()!.request('status', {})).toMatchObject({ relaunch: true, deniedSinceLaunch: true });
      // Once the gap has passed it is relaunched with nothing read by hand (it was dropped: main never saw it read Accessibility off).
      skew = GRANT_RELAUNCH_GAP_MS + 1;
      await waitFor(() => starts().length === 3 && clickReady(s), 'relaunched once the gap has passed', 5_000);
      expect(s.getState()).toMatchObject({ click: 'ready', postEvents: 'granted' });
    });

    it('a session looking as the grant lands: the Esc watch is asked of the new helper only, and "esc esc" never shows while it comes back', async () => {
      h.setWorld(DENIED);
      const ui = fakeUi();
      const s = await make({ ui: ui.ui });
      const { c } = ctx();
      await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'r' });
      await s.call(c, 'screenshot', { app: 'Preview' });
      const first = pidNow(s);
      await waitFor(() => h.requests('keyWatch').some((l) => l.pid === first), 'the Esc watch asked for');
      await new Promise((r) => setTimeout(r, 100));
      const asked = h.requests('keyWatch').filter((l) => l.pid === first).length;
      const n = ui.views.length;
      h.setWorld({ ...GRANTED, delay: { hello: 800 } });   // the new helper takes its time: the overlay reads "Reconnecting…" meanwhile
      await waitFor(() => clickReady(s) && pidNow(s) !== first, 'relaunched');
      await waitFor(() => ui.last()?.esc === true, 'the double Esc on, from the new helper');
      // The helper about to be quit was asked for no keyboard tap (its answer would have come after the relaunch began).
      expect(h.requests('keyWatch').filter((l) => l.pid === first)).toHaveLength(asked);
      expect(h.requests('keyWatch').filter((l) => l.pid === pidNow(s)).map((l) => l.p)).toEqual([{ escape: true }]);
      const models = ui.views.slice(n).map((v) => v.model);
      expect(models.some((m) => m.phase === 'reconnecting')).toBe(true);
      expect(models.filter((m) => m.phase === 'reconnecting' && m.esc)).toEqual([]);
    });

    it('given back within the gap while a session looks: the helper the gap leaves running is asked for the Esc watch again, as ever', async () => {
      h.setWorld(DENIED);
      const ui = fakeUi();
      const s = await make({ ui: ui.ui });
      const { c } = ctx();
      await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'r' });
      await s.call(c, 'screenshot', { app: 'Preview' });
      h.setWorld(GRANTED);
      await waitFor(() => clickReady(s), 'the first relaunch');
      await waitFor(() => ui.last()?.esc === true, 'the double Esc on');
      const second = pidNow(s);
      h.setWorld(DENIED);
      await waitFor(() => s.getState().accessibility === 'denied' && ui.last()?.esc === false, 'taken away: no double Esc');
      const asked = h.requests('keyWatch').filter((l) => l.pid === second).length;
      h.setWorld(GRANTED);   // it asks to be relaunched, and the gap leaves it running
      await waitFor(() => ui.last()?.esc === true, 'the double Esc again');
      expect(pidNow(s)).toBe(second);
      expect(h.requests('keyWatch').filter((l) => l.pid === second)).toHaveLength(asked + 1);
    });

    it('an Esc watch answer of the old helper that lands once the relaunch has begun is not taken: the double Esc waits for the new helper', async () => {
      // The watch is asked for as the session starts looking, and answered late; the grant lands before that answer.
      const slow = { delay: { keyWatch: 500, quit: 900, hello: 800 } };
      h.setWorld({ ...DENIED, ...slow });
      const ui = fakeUi();
      const s = await make({ ui: ui.ui });
      const { c } = ctx();
      await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'r' });
      await s.call(c, 'screenshot', { app: 'Preview' });
      const first = pidNow(s);
      await waitFor(() => h.requests('keyWatch').some((l) => l.pid === first), 'the Esc watch asked for');
      const n = ui.views.length;
      h.setWorld({ ...GRANTED, ...slow });   // the old helper answers the watch granted — after main began to relaunch it
      await waitFor(() => clickReady(s) && pidNow(s) !== first, 'relaunched', 8_000);
      await waitFor(() => ui.last()?.esc === true, 'the double Esc on, from the new helper');
      const models = ui.views.slice(n).map((v) => v.model);
      expect(models.some((m) => m.phase === 'reconnecting')).toBe(true);
      expect(models.filter((m) => m.phase === 'reconnecting' && m.esc)).toEqual([]);
    });

    it('a relaunch that ends failed: the overlay no longer reads "Reconnecting…", nor offers the double Esc', async () => {
      h.setWorld(DENIED);
      const ui = fakeUi();
      const s = await make({ ui: ui.ui });
      const { c } = ctx();
      await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'r' });
      await s.call(c, 'screenshot', { app: 'Preview' });
      await waitFor(() => ui.last()?.phase === 'viewing', 'the overlay viewing');
      h.setWorld({ ...GRANTED, protocol: 99 });   // every new helper speaks another protocol
      await waitFor(() => s.getState().helper.phase === 'error', 'the relaunch failed', 8_000);
      await waitFor(() => ui.last()?.phase !== 'reconnecting', 'the overlay told');
      expect(ui.last()).toMatchObject({ phase: 'viewing', esc: false });
    });
  });

  it('a helper that cannot click is never asked for Accessibility, and says so', async () => {
    h.setWorld({ ...WORLD, features: ['ping', 'quit', 'status', 'displays', 'apps', 'resolveApp', 'icon', 'windows', 'watch', 'unwatch', 'setOverlays', 'screenshot', 'requestPermission', 'keyWatch', 'stop'] });
    const s = await make();
    await s.startHelper();
    expect(s.getState().click).toBe('helper');
    await expect(s.requestPermission('accessibility')).rejects.toThrow(/can't click: it is older than MuxCode/);
    expect(h.requests('requestPermission')).toEqual([]);
  });
});

describe('the one-session lock, the rate, the fuses', () => {
  it('only one session clicks at a time, across accounts; the other can still look; the turn’s end lets go', async () => {
    const s = await make();
    const a = ctx({ id: 'c1', account: 'acc-personal' });
    const b = ctx({ id: 'c2', account: 'acc-work' });
    await readyToClick(s, a.c);
    await readyToClick(s, b.c);
    expect(textOf(await s.call(a.c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    const held = await s.call(b.c, 'click', { x: 686, y: 491 });
    expect([textOf(held), held.isError]).toEqual([LOCK_HELD, true]);
    expect(textOf(await s.call(b.c, 'screenshot', { app: 'Preview' }))).toMatch(/^Screenshot/);
    s.turnEnded('c1');
    expect(textOf(await s.call(b.c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    expect(s.getState().lock).toMatchObject({ conversationId: 'c2' });
    expect(posted()).toHaveLength(2);
  });

  it('at most 8 actions a second', async () => {
    let clock = 1_000_000;
    const s = await make({ now: () => clock });
    const { c } = ctx();
    await readyToClick(s, c);
    for (let i = 0; i < 8; i++) expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    const ninth = await s.call(c, 'click', { x: 686, y: 491 });
    expect([textOf(ninth), ninth.isError]).toEqual([RATE, true]);
    clock += 1_000;
    expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    expect(posted()).toHaveLength(9);
  });

  const fuseCases: [string, Partial<ComputerServiceOptions>, FakeWorld, 'posted' | 'refused'][] = [
    ['a packaged MuxCode whose own fuses read open', { packaged: true, ownFuses: async (): Promise<FuseState> => 'open' }, { ...WORLD, fuses: 'closed' }, 'refused'],
    ['a packaged MuxCode that could not read them', { packaged: true, ownFuses: async (): Promise<FuseState> => 'unknown' }, { ...WORLD, fuses: 'closed' }, 'refused'],
    ['a packaged MuxCode the helper reads open', { packaged: true, ownFuses: async (): Promise<FuseState> => 'closed' }, { ...WORLD, fuses: 'open' }, 'refused'],
    ['a packaged MuxCode with its fuses closed', { packaged: true, ownFuses: async (): Promise<FuseState> => 'closed' }, { ...WORLD, fuses: 'closed' }, 'posted'],
    ['the dev and E2E Electron (open by design)', { ownFuses: async (): Promise<FuseState> => 'open' }, WORLD, 'posted'],
  ];
  for (const [what, options, world, want] of fuseCases) {
    it(`fuses: ${what} → ${want}`, async () => {
      h.setWorld(world);
      const s = await make(options);
      const { c } = ctx();
      await readyToClick(s, c);
      const r = await s.call(c, 'click', { x: 686, y: 491 });
      if (want === 'refused') {
        expect([textOf(r), r.isError]).toEqual([FUSES_OPEN, true]);
        expect(h.requests('hitTest')).toEqual([]);
        expect(s.getState().click).toBe('fuses');
        expect(posted()).toEqual([]);
      } else {
        expect(textOf(r)).toMatch(/^Clicked/);
        expect(posted()).toHaveLength(1);
      }
    });
  }

  it('a release helper that does not read this MuxCode’s fuses as closed refuses on its own (the braces)', async () => {
    h.setWorld({ ...WORLD, build: 'release', fuses: 'open' });
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    const r = await s.call(c, 'click', { x: 686, y: 491 });
    expect([textOf(r), r.isError]).toEqual([HELPER_REFUSED_INPUT, true]);
    expect(posted()).toEqual([]);
  });
});

describe('the owner’s rail: held while the owner uses the Mac', () => {
  const OWNER = { bundleId: 'com.apple.Notes', name: 'Notes' };

  it('held and paused (the held target, what the owner uses), then after their idle it goes, nothing having changed', async () => {
    const ui = fakeUi();
    const s = await make({ ui: ui.ui });
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, owner: { active: true, front: OWNER } });
    const pending = s.call(c, 'click', { x: 686, y: 491 });
    await waitFor(() => s.sessionState('c1').phase === 'paused', 'the session paused');
    await waitFor(() => ui.last()?.phase === 'paused' && ui.last()?.held?.label === 'Held: click “Continue”', 'the paused overlay');
    expect(ui.last()).toMatchObject({ phase: 'paused', pausedFront: 'Notes', held: { at: { x: 599.11, y: 430.65 } } });
    await new Promise((r) => setTimeout(r, 300));
    expect(posted()).toEqual([]);
    h.setWorld({ ...WORLD, owner: { active: false, front: OWNER } });
    expect(textOf(await pending)).toBe(clicked('Preview', { label: 'Continue' }));
    expect(posted()).toHaveLength(1);
    expect(h.requests('patch').map((l) => l.p)).toEqual([
      { apps: [{ bundleId: 'com.apple.Preview', teamId: null, platform: true }], at: { x: 599.11, y: 430.65 }, size: 96 },
      { apps: [{ bundleId: 'com.apple.Preview', teamId: null, platform: true }], at: { x: 599.11, y: 430.65 }, size: 96 },
    ]);
    expect(s.sessionState('c1').phase).toBe('controlling');
    await waitFor(() => ui.last()?.phase === 'controlling' && !ui.last()?.held, 'the overlay back to controlling');
    const held = s.auditLog(10).filter((e) => e.outcome === 'held').map((e) => e.detail);
    expect(held).toEqual(expect.arrayContaining([expect.stringMatching(/^click \(686, 491\): held while the user was using the Mac \(Notes\)$/),
      expect.stringMatching(/^click \(686, 491\): went after .* s, nothing changed$/)]));
  });

  describe('a passing window that comes or goes while the click is held (the owner types: a completion list, a tooltip; TF 5.17)', () => {
    // A small window of Notes, which Claude may only see, in the picture of both apps, far from the click's point (Preview alone there).
    const TIP = { id: 240, bundleId: 'com.apple.Notes', frame: { x: 1050, y: 560, w: 200, h: 120 }, displayId: 1 };
    const both = { origin: { x: 112, y: 82 }, scale: 1372 / 1196 };
    const px = { x: Math.round((300 - 112) * both.scale), y: Math.round((300 - 82) * both.scale) };

    async function heldWithTip(s: ComputerService) {
      const { c } = ctx();
      h.setWorld({ ...WORLD, windows: [TIP, ...WINDOWS] });
      await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'r' });
      await s.call(c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
      expect(textOf(await s.call(c, 'screenshot', {}))).toMatch(/· 1372 × /);
      h.setWorld({ ...WORLD, windows: [TIP, ...WINDOWS], owner: { active: true, front: OWNER } });
      const pending = s.call(c, 'click', px);
      await waitFor(() => s.sessionState('c1').phase === 'paused', 'the session paused');
      return { pending };
    }

    it('gone away from the point while it waited: the owner’s rail looks with the action’s points, and the click goes', async () => {
      const s = await make();
      const { pending } = await heldWithTip(s);
      h.setWorld({ ...WORLD, owner: { active: true, front: OWNER } });   // the tip goes while the owner types
      await new Promise((r) => setTimeout(r, 150));
      h.setWorld({ ...WORLD, owner: { active: false, front: OWNER } });
      expect(textOf(await pending)).toMatch(/^Clicked in Preview\./);
      expect(posted()).toHaveLength(1);
      const held = s.auditLog(10).filter((e) => e.outcome === 'held').map((e) => e.detail);
      expect(held).toEqual(expect.arrayContaining([expect.stringMatching(/: went after .* s, nothing changed$/)]));
      expect(held.some((d) => /windows changed while it waited/.test(d))).toBe(false);
    });

    it('moved onto the point while it waited: it counts, not done, and a new screenshot comes with the answer', async () => {
      const s = await make();
      const { pending } = await heldWithTip(s);
      const onPoint = { ...TIP, frame: { x: 250, y: 250, w: 200, h: 120 } };
      h.setWorld({ ...WORLD, windows: [onPoint, ...WINDOWS], owner: { active: false, front: OWNER } });
      const r = await pending;
      expect(r.content[0]).toEqual({ type: 'text', text: heldChanged('click') });
      expect(posted()).toEqual([]);
      // Which window, as a STALE_SHOT's note says it (the review of §9.47: the held line named none); never a title.
      expect(s.auditLog(10).filter((e) => e.outcome === 'held').map((e) => e.detail)).toContain(
        `click (${px.x}, ${px.y}): not done: the windows changed while it waited · a window of Notes moved, at the point · 200 × 120 pt`);
    });

    it('closed at the point while it waited: the audit line names it, with its size and layer', async () => {
      const s = await make();
      const { c } = ctx();
      const LIST = { id: 241, bundleId: 'com.apple.Preview', frame: { x: 280, y: 280, w: 180, h: 24 }, displayId: 1, layer: 101 };
      h.setWorld({ ...WORLD, windows: [LIST, ...WINDOWS] });
      await readyToClick(s, c);
      h.setWorld({ ...WORLD, windows: [LIST, ...WINDOWS], owner: { active: true, front: OWNER } });
      const at = { x: Math.round((300 - PREVIEW_SHOT.origin.x) * PREVIEW_SHOT.scale), y: Math.round((290 - PREVIEW_SHOT.origin.y) * PREVIEW_SHOT.scale) };
      const pending = s.call(c, 'click', at);   // on the list, which the picture showed in front there
      await waitFor(() => s.sessionState('c1').phase === 'paused', 'the session paused');
      h.setWorld({ ...WORLD, owner: { active: false, front: OWNER } });   // it went while the owner used Notes
      expect((await pending).content[0]).toEqual({ type: 'text', text: heldChanged('click') });
      expect(posted()).toEqual([]);
      expect(s.auditLog(10).filter((e) => e.outcome === 'held').map((e) => e.detail)).toContain(
        `click (${at.x}, ${at.y}): not done: the windows changed while it waited · a window of Preview closed or left the screen, at the point · 180 × 24 pt, layer 101`);
    });

    it('a passing window of the target’s own going away from the point, the owner in another app: the click goes — the patch is only its square', async () => {
      // As Capture.capturePatch draws it (the review of §9.47: the fake hashed every window of Preview's, so this could not be tested).
      const LIST = { id: 241, bundleId: 'com.apple.Preview', frame: { x: 800, y: 600, w: 150, h: 80 }, displayId: 1 };
      h.setWorld({ ...WORLD, windows: [LIST, ...WINDOWS] });
      const s = await make();
      const { c } = ctx();
      await readyToClick(s, c);
      h.setWorld({ ...WORLD, windows: [LIST, ...WINDOWS], owner: { active: true, front: OWNER } });
      const pending = s.call(c, 'click', { x: 686, y: 491 });   // (599.11, 430.65): its 96 pt square is clear of the list
      await waitFor(() => h.requests('patch').length === 1, 'the hold to hash the point');
      h.setWorld({ ...WORLD, owner: { active: true, front: OWNER } });   // the list goes while the owner types into Notes
      await new Promise((r) => setTimeout(r, 150));
      h.setWorld({ ...WORLD, owner: { active: false, front: OWNER } });
      expect(textOf(await pending)).toBe(clicked('Preview', { label: 'Continue' }));
      expect(posted()).toHaveLength(1);
      expect(s.auditLog(10).filter((e) => e.outcome === 'held').map((e) => e.detail))
        .toEqual(expect.arrayContaining([expect.stringMatching(/^click \(686, 491\): went after .* s, nothing changed$/)]));
    });
  });

  it('the owner’s pointer on the Stop pill holds every action, and the helper refuses all of the open card (the review’s finding 7)', async () => {
    const ui = fakeUi();
    // Preview, the target, is in front all along (the fake's front app): the pointer on the pill alone is not the owner using it.
    h.setWorld({ ...WORLD, windows: [{ id: 201, bundleId: 'com.apple.Preview', frame: { x: 0, y: 0, w: 1512, h: 982 }, displayId: 1 }] });
    const s = await make({ ui: ui.ui });
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'r' });
    await s.call(c, 'screenshot', { app: 'Preview' });
    const pill = { x: 1320, y: 875, w: 176, h: 32 };
    const open = { x: 1136, y: 843, w: 360, h: 64 };
    const stopBar = () => h.requests('setOverlays').at(-1)?.p?.stopBar;
    await waitFor(() => JSON.stringify(stopBar()) === JSON.stringify(pill), 'the pill sent to the helper');
    // The owner rests the pointer on the pill: its card opens, and the overlay's window on that display takes every click.
    s.overlayRequest(9001, { type: 'pointer', overBar: true });
    await waitFor(() => JSON.stringify(stopBar()) === JSON.stringify(open), 'the open card sent to the helper');
    const scale = 1372 / 1512;
    // A point of the open card, well left of the collapsed pill: Stop's, never Claude's.
    const r = await s.call(c, 'click', { x: Math.round(1200 * scale), y: Math.round(870 * scale) });
    expect([textOf(r), r.isError]).toEqual([OVER_STOP_BAR, undefined]);
    // Anywhere else: held while the pointer is there, as while the owner uses the Mac.
    const pending = s.call(c, 'click', { x: Math.round(700 * scale), y: Math.round(500 * scale) });
    await waitFor(() => s.sessionState('c1').phase === 'paused', 'the session paused');
    await new Promise((r2) => setTimeout(r2, 300));
    expect(posted()).toEqual([]);
    s.overlayRequest(9001, { type: 'pointer', overBar: false });
    expect(textOf(await pending)).toMatch(/^Clicked/);
    expect(posted()).toHaveLength(1);
    await waitFor(() => JSON.stringify(stopBar()) === JSON.stringify(pill), 'the collapsed pill sent again');
  });

  it('the screen changed while it waited: not done, and a new screenshot comes with the answer', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, owner: { active: true, front: OWNER }, patchChanges: true });
    const pending = s.call(c, 'click', { x: 686, y: 491 });
    await waitFor(() => s.sessionState('c1').phase === 'paused', 'the session paused');
    h.setWorld({ ...WORLD, owner: { active: false, front: OWNER }, patchChanges: true });
    const r = await pending;
    expect(r.isError).toBeUndefined();
    expect(r.content[0]).toEqual({ type: 'text', text: heldChanged('click') });
    expect(r.content[1]).toMatchObject({ type: 'text', text: expect.stringMatching(/^Screenshot 2 of Preview/) });
    expect(r.content[2]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    expect(posted()).toEqual([]);
  });

  it('a held drag checks the pixels at its drop as well as its start: only the drop changed, not done (the review’s finding 19)', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    // The drop, far outside the 96 pt square around the start: the owner scrolled what is under it while the drag waited.
    const drop = globalOf(1100, 800);
    h.setWorld({ ...WORLD, owner: { active: true, front: OWNER }, patchChangesAt: [drop] });
    const pending = s.call(c, 'drag', { from_x: 686, from_y: 491, to_x: 1100, to_y: 800 });
    await waitFor(() => s.sessionState('c1').phase === 'paused', 'the session paused');
    h.setWorld({ ...WORLD, owner: { active: false, front: OWNER }, patchChangesAt: [drop] });
    const r = await pending;
    expect(r.content[0]).toEqual({ type: 'text', text: heldChanged('drag') });
    expect(r.content[2]).toMatchObject({ type: 'image' });
    expect(posted()).toEqual([]);
    // Both ends were hashed, when the hold began and again before it would have gone.
    expect(h.requests('patch').map((l) => (l.p as { at: unknown }).at)).toEqual([globalOf(686, 491), drop, globalOf(686, 491), drop]);
    expect(s.auditLog(5).some((e) => e.outcome === 'held' && e.detail === 'drag (686, 491) → (1100, 800): not done: the pixels around the target changed while it waited')).toBe(true);
  });

  it('the owner used the very app the click was for while it waited — in front at a reading, then back — : not done (the review’s finding 10)', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    const PREVIEW = { bundleId: 'com.apple.Preview', name: 'Preview' };
    h.setWorld({ ...WORLD, owner: { active: true, front: OWNER } });
    const pending = s.call(c, 'click', { x: 686, y: 491 });
    await waitFor(() => s.sessionState('c1').phase === 'paused', 'the session paused');
    // The owner goes to Preview (changes what is selected there, say), then back to Notes, and stops: the pixels at the point are the same.
    const reads = h.requests('activity').length;
    h.setWorld({ ...WORLD, owner: { active: true, front: PREVIEW } });
    await waitFor(() => h.requests('activity').length >= reads + 2, 'the hold read Preview in front');
    h.setWorld({ ...WORLD, owner: { active: false, front: OWNER } });
    const r = await pending;
    expect(r.content[0]).toEqual({ type: 'text', text: heldUsedApp('click', 'Preview', true) });
    expect(r.content[1]).toMatchObject({ type: 'text', text: expect.stringMatching(/^Screenshot 2 of Preview/) });
    expect(posted()).toEqual([]);
    expect(s.auditLog(5).some((e) => e.outcome === 'held' && e.detail === 'click (686, 491): not done: the user used Preview while it waited')).toBe(true);
    // (The pointer resting on the Stop pill alone is not using the app in front: the finding 7 test above holds with Preview in front.)
  });

  it('the owner kept using the Mac for the longest hold: not done, nothing posted', async () => {
    const s = await make({ holdTiming: { pollMs: 40, maxHoldMs: 300 } });
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, owner: { active: true, front: OWNER } });
    const r = await s.call(c, 'click', { x: 686, y: 491 });
    expect([textOf(r), r.isError]).toEqual([OWNER_STILL_ACTIVE, undefined]);
    expect(posted()).toEqual([]);
    expect(s.sessionState('c1').phase).toBe('controlling');
  });

  it('Stop during the hold: STOPPED, and nothing is posted when the owner goes idle after', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, owner: { active: true, front: OWNER } });
    const pending = s.call(c, 'click', { x: 686, y: 491 });
    await waitFor(() => s.sessionState('c1').phase === 'paused', 'the session paused');
    await s.stop('c1', 'chip');
    expect(textOf(await pending)).toBe(stopped('the Stop button'));
    h.setWorld({ ...WORLD, owner: { active: false, front: OWNER } });
    await new Promise((r) => setTimeout(r, 200));
    expect(posted()).toEqual([]);
    expect(s.sessionState('c1')).toMatchObject({ phase: 'idle', grants: [], holdsLock: false });
  });

  it('a double Esc during the hold stops it too (the helper watches Esc: it holds Accessibility)', async () => {
    const ui = fakeUi();
    const s = await make({ ui: ui.ui });
    const { c } = ctx();
    await readyToClick(s, c);
    await waitFor(() => ui.last()?.esc === true, 'the Esc watch');
    h.setWorld({ ...WORLD, owner: { active: true, front: OWNER } });
    const pending = s.call(c, 'click', { x: 686, y: 491 });
    await waitFor(() => s.sessionState('c1').phase === 'paused', 'the session paused');
    h.setWorld({ ...WORLD, owner: { active: true, front: OWNER }, emitNow: [{ id: 'e1', ev: 'escape' }, { id: 'e2', ev: 'escape' }] });
    expect(textOf(await pending)).toBe(stopped('Esc'));
    expect(posted()).toEqual([]);
  });

  it('the grant read by the check before a click, ahead of the helper’s tcc event, arms the double Esc too (the review’s finding 16)', async () => {
    const ui = fakeUi();
    const denied: FakeWorld = { ...WORLD, tcc: { screenRecording: 'granted', accessibility: 'denied' } };
    h.setWorld(denied);
    const s = await make({ ui: ui.ui });
    const { c } = ctx();
    expect(textOf(await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'To press Continue.' }))).toContain(ACCESSIBILITY_PENDING_NOTE);
    await s.call(c, 'screenshot', { app: 'Preview' });
    await waitFor(() => h.requests('keyWatch').length === 1, 'the key watch asked for');
    await new Promise((r) => setTimeout(r, 100));
    expect(ui.last()).toMatchObject({ phase: 'viewing', esc: false });
    // The owner grants it; the click's own status read sees it first, and the helper's tcc event comes after.
    h.setWorld(WORLD);
    expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    await waitFor(() => ui.last()?.esc === true, 'the Esc watch armed again');
    expect(h.requests('keyWatch').map((l) => l.p)).toEqual([{ escape: true }, { escape: true }]);
    h.setWorld({ ...WORLD, emitNow: [{ id: 't1', ev: 'tcc', d: { screenRecording: 'granted', accessibility: 'granted' } }] });
    await new Promise((r) => setTimeout(r, 250));
    expect(h.requests('keyWatch')).toHaveLength(2);   // nothing changed for the event: asked for once
    h.setWorld({ ...WORLD, emitNow: [{ id: 't1', ev: 'tcc' }, { id: 'e1', ev: 'escape' }, { id: 'e2', ev: 'escape' }] });
    await waitFor(() => s.sessionState('c1').grants.length === 0, 'the double Esc to stop it');
  });

  it('the helper crashed while the action waited: HELPER_RESTARTED, and nothing is replayed on the new helper', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, owner: { active: true, front: OWNER }, crashOn: 'activity#3' });
    const r = await s.call(c, 'click', { x: 686, y: 491 });
    expect([textOf(r), r.isError]).toEqual([HELPER_RESTARTED, true]);
    h.setWorld({ ...WORLD, owner: { active: false, front: OWNER } });
    await waitFor(() => s.helper()?.state().phase === 'ready', 'the helper back');
    await new Promise((r2) => setTimeout(r2, 200));
    expect(posted()).toEqual([]);
    expect(h.requests('click')).toEqual([]);
    expect(s.auditLog(5).some((e) => e.outcome === 'held' && /helper restarted/.test(e.detail))).toBe(true);
  });

  it('a helper that died and came back between two looks at the owner: the new helper is never asked to do the old action', async () => {
    const s = await make({ holdTiming: { pollMs: 1_500, maxHoldMs: 10_000 } });
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, owner: { active: true, front: OWNER } });
    const pending = s.call(c, 'click', { x: 686, y: 491 });
    await waitFor(() => s.sessionState('c1').phase === 'paused', 'the session paused');
    // The hold's first patch (taken right after it paused) went to the old helper: only then does it die (a busy machine could
    // otherwise kill it first, and the count below would read 0 for the wrong reason).
    await waitFor(() => h.requests('patch').length === 1, 'the hold to hash the target');
    const pid = s.helper()!.state().pid!;
    h.setWorld({ ...WORLD, owner: { active: false, front: OWNER } });
    process.kill(pid, 'SIGKILL');   // the fake helper, our own child
    await waitFor(() => s.helper()!.state().phase === 'ready' && s.helper()!.state().pid !== pid, 'a new helper, ready before the next look');
    const r = await pending;
    expect([textOf(r), r.isError]).toEqual([HELPER_RESTARTED, true]);
    expect(posted()).toEqual([]);
    expect(h.requests('patch')).toHaveLength(1);   // the new helper was asked nothing about it
  });

  it('the owner pressing a button when the helper was about to act: not done', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, ownerButton: true });
    const r = await s.call(c, 'click', { x: 686, y: 491 });
    expect([textOf(r), r.isError]).toEqual([OWNER_PRESSING, undefined]);
    expect(posted()).toEqual([]);
  });

  it('the owner starting to use the Mac after the hold last looked, before the helper posts: not done, in words of its own (finding 20)', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    // Main's hold reads `activity` idle; the helper's own reading right before its first event finds them active.
    h.setWorld({ ...WORLD, ownerActiveAtPost: true });
    const r = await s.call(c, 'drag', { from_x: 686, from_y: 491, to_x: 700, to_y: 500 });
    expect([textOf(r), r.isError]).toEqual([OWNER_ACTIVE, undefined]);
    expect(posted()).toEqual([]);
    expect(h.requests('activity').length).toBeGreaterThan(0);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'drag', outcome: 'refused', detail: 'OWNER_ACTIVE · drag (686, 491) → (700, 500)' });
  });
});

describe('the helper looks again before every press, a drop and each scroll event (the review\'s finding 8)', () => {
  it('an app with more windows in the picture than the helper takes still clicks: 64 at most, the one at the point first (the review\'s finding 25)', async () => {
    // 70 small Preview windows in front of its main one, away from the point, all inside its frame (the picture is the same size).
    const small = Array.from({ length: 70 }, (_, i) => ({
      id: 300 + i, bundleId: 'com.apple.Preview', frame: { x: 130 + (i % 10) * 5, y: 100 + Math.floor(i / 10) * 5, w: 50, h: 50 }, displayId: 1,
    }));
    h.setWorld({ ...WORLD, windows: [...small, ...WINDOWS] });
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toBe(clicked('Preview', { label: 'Continue' }));
    const sent = posted()[0]!.expect as { windows: { id: number }[]; front: number[] };
    expect(sent.windows).toHaveLength(64);
    expect(sent.windows[0]!.id).toBe(201);
    expect(sent.front).toEqual([201]);
  });

  it('in Finder a double-click or a drop that would open an app or run a program is refused, and so is one on an item the helper can’t read (the review’s finding 14)', async () => {
    const FINDER = { bundleId: 'com.apple.finder', name: 'Finder', teamId: null, pid: 4110, category: null, signed: true, platform: true };
    const world = (items: NonNullable<FakeWorld['finderItemsAt']>): FakeWorld => ({
      ...WORLD, apps: [...APPS, FINDER], windows: [{ id: 210, bundleId: 'com.apple.finder', frame: PREVIEW_FRAME, displayId: 1, title: 'Applications' }, ...WINDOWS],
      finderItemsAt: items,
    });
    const icon = globalOf(686, 491);
    h.setWorld(world({ [`${icon.x},${icon.y}`]: 'app' }));
    const s = await make();
    const { c } = ctx();
    expect(textOf(await s.call(c, 'request_access', { app: 'Finder', level: 'click', reason: 'To file the report.' }))).toMatch(/^Allowed: Finder/);
    expect(textOf(await s.call(c, 'screenshot', { app: 'Finder' }))).toMatch(/^Screenshot \d+ of Finder/);
    // A double click on an app's icon, a drop onto it: never, and nothing posted.
    const opened = await s.call(c, 'double_click', { x: 686, y: 491 });
    expect([textOf(opened), opened.isError]).toEqual([opensItem('Finder'), true]);
    const dropped = await s.call(c, 'drag', { from_x: 300, from_y: 300, to_x: 686, to_y: 491 });
    expect([textOf(dropped), dropped.isError]).toEqual([opensItem('Finder'), true]);
    expect(posted()).toEqual([]);
    expect(s.auditLog(2).map((e) => e.detail)).toEqual(['OPENS_ITEM · drag (300, 300) → (686, 491)', 'OPENS_ITEM · double_click (686, 491)']);
    // A single click only selects it: it goes.
    expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked (“Continue” )?in Finder/);
    // An item the helper couldn't read: not done, in words of its own.
    h.setWorld(world({ [`${icon.x},${icon.y}`]: 'unreadable' }));
    const unread = await s.call(c, 'double_click', { x: 686, y: 491 });
    expect([textOf(unread), unread.isError]).toEqual([itemUnreadable('Finder'), undefined]);
    // A folder or a document there: it goes.
    h.setWorld(world({}));
    expect(textOf(await s.call(c, 'double_click', { x: 686, y: 491 }))).toMatch(/^Double-clicked (“Continue” )?in Finder/);
    expect(posted().map((l) => l.m)).toEqual(['click', 'click']);
  });

  it('another file manager is read like Finder (the final review’s re-check): a double-click or a drop there that would open an app is refused, its card warns about files, and its answers name it', async () => {
    const FORKLIFT = { bundleId: 'com.binarynights.ForkLift', name: 'ForkLift', teamId: 'ABCDE12347', pid: 4120, category: null, signed: true, platform: false };
    const icon = globalOf(686, 491), start = globalOf(300, 300);
    const world = (extra: Partial<FakeWorld> = {}): FakeWorld => ({
      ...WORLD, apps: [...APPS, FORKLIFT], windows: [{ id: 220, bundleId: 'com.binarynights.ForkLift', frame: PREVIEW_FRAME, displayId: 1, title: 'Downloads' }, ...WINDOWS],
      ...extra,
    });
    h.setWorld(world({ finderItemsAt: { [`${icon.x},${icon.y}`]: 'program' } }));
    const s = await make();
    const { c, cards } = ctx();
    expect(textOf(await s.call(c, 'request_access', { app: 'ForkLift', level: 'click', reason: 'To file the report.' }))).toMatch(/^Allowed: ForkLift/);
    expect(cards[0]!.warnings).toContain(WARNING_SENTENCE.files);
    expect(textOf(await s.call(c, 'screenshot', { app: 'ForkLift' }))).toMatch(/^Screenshot \d+ of ForkLift/);
    // A double-click on setup.command, a drop onto it: never, and nothing posted.
    const opened = await s.call(c, 'double_click', { x: 686, y: 491 });
    expect([textOf(opened), opened.isError]).toEqual([opensItem('ForkLift'), true]);
    const dropped = await s.call(c, 'drag', { from_x: 300, from_y: 300, to_x: 686, to_y: 491 });
    expect([textOf(dropped), dropped.isError]).toEqual([opensItem('ForkLift'), true]);
    expect(s.auditLog(1)[0]).toMatchObject({ app: { bundleId: 'com.binarynights.ForkLift' }, detail: 'OPENS_ITEM · drag (300, 300) → (686, 491)' });
    // What it can't read there (it names no address, or a bare group): not done, in words naming it.
    h.setWorld(world({ finderItemsAt: { [`${icon.x},${icon.y}`]: 'unreadable' } }));
    expect(textOf(await s.call(c, 'double_click', { x: 686, y: 491 }))).toBe(itemUnreadable('ForkLift'));
    // Another item under a drag's start when it is let go there: said as in Finder, naming it.
    h.setWorld(world({ finderChangesAt: { [`${icon.x},${icon.y}`]: 'other' }, finderStartChangesAt: { [`${start.x},${start.y}`]: 'app' } }));
    expect(textOf(await s.call(c, 'drag', { from_x: 300, from_y: 300, to_x: 686, to_y: 491 }))).toBe(dragLetGoOverItem('ForkLift'));
    // A folder or a document there: it goes.
    h.setWorld(world());
    expect(textOf(await s.call(c, 'double_click', { x: 686, y: 491 }))).toMatch(/^Double-clicked (“Continue” )?in ForkLift/);
    expect(posted().map((l) => [l.m, l.partial ?? false])).toEqual([['drag', true], ['click', false]]);
  });

  it('in Finder the item is read again right before the press or release that opens it (the final review): another item there cuts a double click short and takes a drop back', async () => {
    const FINDER = { bundleId: 'com.apple.finder', name: 'Finder', teamId: null, pid: 4110, category: null, signed: true, platform: true };
    const icon = globalOf(686, 491);
    const world = (changed?: NonNullable<FakeWorld['finderChangesAt']>[string]): FakeWorld => ({
      ...WORLD, apps: [...APPS, FINDER], windows: [{ id: 210, bundleId: 'com.apple.finder', frame: PREVIEW_FRAME, displayId: 1, title: 'Tools' }, ...WINDOWS],
      ...(changed ? { finderChangesAt: { [`${icon.x},${icon.y}`]: changed } } : {}),
    });
    h.setWorld(world());
    const s = await make();
    const { c } = ctx();
    expect(textOf(await s.call(c, 'request_access', { app: 'Finder', level: 'click', reason: 'To file the report.' }))).toMatch(/^Allowed: Finder/);
    expect(textOf(await s.call(c, 'screenshot', { app: 'Finder' }))).toMatch(/^Screenshot \d+ of Finder/);
    // The first click opened the folder's column and the view moved: a script under the point now, or the view still moving under it
    // between the two reads a moment apart (the final review's re-check). The second press never goes.
    for (const changed of ['program', 'other', 'unreadable', 'moving'] as const) {
      h.setWorld(world(changed));
      const r = await s.call(c, 'double_click', { x: 686, y: 491 });
      expect([textOf(r), r.isError], changed).toEqual([CHANGED_MIDWAY, undefined]);
      expect(s.auditLog(1)[0], changed).toMatchObject({ tool: 'double_click', outcome: 'stopped', detail: 'ACTION_CUT_SHORT · double_click (686, 491)' });
    }
    // The drag scrolled the view under its drop point, and an app's icon is there now: taken back.
    h.setWorld(world('app'));
    const dropped = await s.call(c, 'drag', { from_x: 300, from_y: 300, to_x: 686, to_y: 491 });
    expect([textOf(dropped), dropped.isError]).toEqual([DRAG_TAKEN_BACK, undefined]);
    // The view under the drop point still moving (the drag's autoscroll): taken back too.
    h.setWorld(world('moving'));
    const moving = await s.call(c, 'drag', { from_x: 300, from_y: 300, to_x: 686, to_y: 491 });
    expect([textOf(moving), moving.isError]).toEqual([DRAG_TAKEN_BACK, undefined]);
    // What the second read can't tell at a drop (the drag's own image may answer there) goes on the first read.
    h.setWorld(world('unreadable'));
    expect(textOf(await s.call(c, 'drag', { from_x: 300, from_y: 300, to_x: 686, to_y: 491 }))).toMatch(/^Dragged in Finder/);
    expect(posted().map((l) => [l.m, l.partial ?? false])).toEqual([['click', true], ['click', true], ['click', true], ['click', true], ['drag', true], ['drag', true], ['drag', false]]);
  });

  it('in Finder a drag let go where it started is held to the item it started on (the final review’s re-check): another item there is said, never “taken back”, and a start the helper can’t read is refused', async () => {
    const FINDER = { bundleId: 'com.apple.finder', name: 'Finder', teamId: null, pid: 4110, category: null, signed: true, platform: true };
    const icon = globalOf(686, 491), start = globalOf(300, 300);
    const world = (extra: Partial<FakeWorld> = {}): FakeWorld => ({
      ...WORLD, apps: [...APPS, FINDER], windows: [{ id: 210, bundleId: 'com.apple.finder', frame: PREVIEW_FRAME, displayId: 1, title: 'Downloads' }, ...WINDOWS],
      ...extra,
    });
    h.setWorld(world());
    const s = await make();
    const { c } = ctx();
    expect(textOf(await s.call(c, 'request_access', { app: 'Finder', level: 'click', reason: 'To file the report.' }))).toMatch(/^Allowed: Finder/);
    expect(textOf(await s.call(c, 'screenshot', { app: 'Finder' }))).toMatch(/^Screenshot \d+ of Finder/);
    const drag = { from_x: 300, from_y: 300, to_x: 686, to_y: 491 };
    // The drag scrolled the list under its drop point (taken back), and under its start too: an app's icon there now. Let go over it.
    h.setWorld(world({ finderChangesAt: { [`${icon.x},${icon.y}`]: 'other' }, finderStartChangesAt: { [`${start.x},${start.y}`]: 'app' } }));
    const r = await s.call(c, 'drag', drag);
    expect([textOf(r), r.isError]).toEqual([dragLetGoOverItem('Finder'), undefined]);
    expect(s.auditLog(1)[0]).toMatchObject({
      tool: 'drag', outcome: 'stopped', detail: 'ACTION_CUT_SHORT · drag (300, 300) → (686, 491) · let go where it started, over an app in Finder',
    });
    expect(computerNotice(textOf(r))).toBe('Not done: the drag was let go where it started in Finder, over another item or the folder shown there');
    // Taken back from a window over the drop point, a folder under the start — or none any more, the folder spring-loaded and its
    // own empty spot there, 'other' too: the same words, and the log names both (the fifth review: it said "another item").
    h.setWorld(world({ changesMidAction: true, finderStartChangesAt: { [`${start.x},${start.y}`]: 'other' } }));
    const other = await s.call(c, 'drag', drag);
    expect(textOf(other)).toBe(dragLetGoOverItem('Finder'));
    expect(computerNotice(textOf(other))).toBe('Not done: the drag was let go where it started in Finder, over another item or the folder shown there');
    expect(s.auditLog(1)[0]!.detail)
      .toBe('ACTION_CUT_SHORT · drag (300, 300) → (686, 491) · let go where it started, over another item or the folder shown there in Finder');
    // Nothing came under the start: taken back, as before.
    h.setWorld(world({ finderChangesAt: { [`${icon.x},${icon.y}`]: 'other' } }));
    expect(textOf(await s.call(c, 'drag', drag))).toBe(DRAG_TAKEN_BACK);
    // A start the helper can't read: refused before anything moves.
    h.setWorld(world({ finderItemsAt: { [`${start.x},${start.y}`]: 'unreadable' } }));
    const unread = await s.call(c, 'drag', drag);
    expect([textOf(unread), unread.isError]).toEqual([dragStartUnreadable('Finder'), undefined]);
    expect(s.auditLog(1)[0]!.detail).toBe('FINDER_UNREADABLE · drag (300, 300) → (686, 491)');
    expect(computerNotice(textOf(unread))).toBe('Not done: MuxCode couldn’t read the item the drag starts on in Finder');
    // An app's icon at the start is only moved by a drag: it goes.
    h.setWorld(world({ finderItemsAt: { [`${start.x},${start.y}`]: 'app' } }));
    expect(textOf(await s.call(c, 'drag', drag))).toMatch(/^Dragged in Finder/);
    expect(posted().map((l) => [l.m, l.partial ?? false])).toEqual([['drag', true], ['drag', true], ['drag', true], ['drag', false]]);
  });

  it('the fake reads a Finder drag’s start before its drop, and a drag from the window’s chrome as the real helper does (the fourth to sixth reviews)', async () => {
    const FINDER = { bundleId: 'com.apple.finder', name: 'Finder', teamId: null, pid: 4110, category: null, signed: true, platform: true };
    const start = globalOf(300, 300), end = globalOf(686, 491);
    const at = (p: { x: number; y: number }) => `${p.x},${p.y}`;
    const world = (extra: Partial<FakeWorld> = {}): FakeWorld => ({
      ...WORLD, apps: [...APPS, FINDER], windows: [{ id: 210, bundleId: 'com.apple.finder', frame: PREVIEW_FRAME, displayId: 1, title: 'Downloads' }, ...WINDOWS],
      ...extra,
    });
    h.setWorld(world());
    const s = await make();
    const { c } = ctx();
    expect(textOf(await s.call(c, 'request_access', { app: 'Finder', level: 'click', reason: 'To tidy the window.' }))).toMatch(/^Allowed: Finder/);
    expect(textOf(await s.call(c, 'screenshot', { app: 'Finder' }))).toMatch(/^Screenshot \d+ of Finder/);
    const drag = { from_x: 300, from_y: 300, to_x: 686, to_y: 491 };
    // A start it can't read and an app's icon at the drop: the start is read first (Input.swift's step 3b), so it is the start's answer.
    h.setWorld(world({ finderItemsAt: { [at(start)]: 'unreadable', [at(end)]: 'app' } }));
    const both = await s.call(c, 'drag', drag);
    expect([textOf(both), both.isError]).toEqual([dragStartUnreadable('Finder'), undefined]);
    // The window moved along its toolbar, the end on its toolbar too: it goes (the fifth review), whatever an item there would be.
    h.setWorld(world({ finderChromeAt: { [at(start)]: 'chrome', [at(end)]: 'chrome' }, finderItemsAt: { [at(start)]: 'unreadable', [at(end)]: 'unreadable' } }));
    expect(textOf(await s.call(c, 'drag', drag))).toMatch(/^Dragged in Finder/);
    // From the toolbar's empty area, the end over a toolbar button before the move: the window follows the pointer, and it goes (the
    // sixth review). What it pressed not following it (finderChromeUnmoved), the drop is taken back, the button never let go over.
    h.setWorld(world({ finderChromeAt: { [at(start)]: 'chrome' }, finderItemsAt: { [at(end)]: 'unreadable' } }));
    expect(textOf(await s.call(c, 'drag', drag))).toMatch(/^Dragged in Finder/);
    h.setWorld(world({ finderChromeAt: { [at(start)]: 'chrome' }, finderItemsAt: { [at(end)]: 'app' }, finderChromeUnmoved: true,
      finderStartChangesAt: { [at(start)]: 'app' } }));
    const unmoved = await s.call(c, 'drag', drag);
    expect([textOf(unmoved), unmoved.isError]).toEqual([DRAG_TAKEN_BACK, undefined]);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'drag', outcome: 'stopped', detail: 'ACTION_CUT_SHORT · drag (300, 300) → (686, 491)' });
    // From the title, a drop over an app's icon or a toolbar button is refused before anything moves, as any drop there; onto the
    // window's chrome it goes.
    h.setWorld(world({ finderChromeAt: { [at(start)]: 'title' }, finderItemsAt: { [at(end)]: 'app' } }));
    const title = await s.call(c, 'drag', drag);
    expect([textOf(title), title.isError]).toEqual([opensItem('Finder'), true]);
    h.setWorld(world({ finderChromeAt: { [at(start)]: 'title' }, finderItemsAt: { [at(end)]: 'unreadable' } }));
    expect(textOf(await s.call(c, 'drag', drag))).toBe(itemUnreadable('Finder'));
    h.setWorld(world({ finderChromeAt: { [at(start)]: 'title', [at(end)]: 'chrome' } }));
    expect(textOf(await s.call(c, 'drag', drag))).toMatch(/^Dragged in Finder/);
    await new Promise((r) => setTimeout(r, 1_000));   // at most 8 actions a second
    // The window's chrome is no item for a file dropped there, nor for a double click: refused, what it couldn't read.
    h.setWorld(world({ finderChromeAt: { [at(end)]: 'chrome' } }));
    expect(textOf(await s.call(c, 'drag', drag))).toBe(itemUnreadable('Finder'));
    expect(textOf(await s.call(c, 'double_click', { x: 686, y: 491 }))).toBe(itemUnreadable('Finder'));
    expect(posted().map((l) => [l.m, l.partial ?? false])).toEqual([['drag', false], ['drag', false], ['drag', true], ['drag', false]]);
  });

  it('a drag never starts on a button or another control that tracks the mouse (the re-check’s review): letting go there, as a take-back or a stop does, would press it', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    const button = globalOf(300, 300);
    h.setWorld({ ...WORLD, controlsAt: { [`${button.x},${button.y}`]: 'AXCheckBox' } });
    const r = await s.call(c, 'drag', { from_x: 300, from_y: 300, to_x: 686, to_y: 491 });
    expect([textOf(r), r.isError]).toEqual([DRAG_FROM_CONTROL, undefined]);
    expect(posted()).toEqual([]);
    expect(h.requests('drag')).toHaveLength(1);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'drag', outcome: 'refused', detail: 'DRAG_FROM_CONTROL · drag (300, 300) → (686, 491)' });
    expect(computerNotice(textOf(r))).toBe('Not done: the drag would have started on a button, a link or another control');
    // Clicking the control goes as ever, and so does a drag from anywhere else, onto it included.
    expect(textOf(await s.call(c, 'click', { x: 300, y: 300 }))).toMatch(/^Clicked/);
    expect(textOf(await s.call(c, 'drag', { from_x: 686, from_y: 491, to_x: 300, to_y: 300 }))).toMatch(/^Dragged/);
    expect(posted().map((l) => l.m)).toEqual(['click', 'drag']);
  });

  it('a helper that reads the action otherwise (bad_request) is said in plain words, nothing posted', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, expectRejected: true });
    const r = await s.call(c, 'click', { x: 686, y: 491 });
    expect([textOf(r), r.isError]).toEqual([HELPER_BAD_REQUEST, true]);
    expect(posted()).toEqual([]);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'click', outcome: 'refused', detail: 'HELPER_BAD_REQUEST · click (686, 491)' });
  });

  it('a double click whose second press finds another window there: cut short, audited stopped, in words of its own', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, changesMidAction: true });
    const r = await s.call(c, 'double_click', { x: 686, y: 491 });
    expect([textOf(r), r.isError]).toEqual([CHANGED_MIDWAY, undefined]);
    expect(posted()).toEqual([expect.objectContaining({ m: 'click', count: 2, partial: true })]);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'double_click', outcome: 'stopped', detail: 'ACTION_CUT_SHORT · double_click (686, 491)' });
    expect(computerNotice(textOf(r))).toBe('Not done: the screen changed partway through, so it was stopped');
  });

  it('a drag whose drop point changed: taken back to where it started, and the model and the owner are told so', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, changesMidAction: true });
    const r = await s.call(c, 'drag', { from_x: 686, from_y: 491, to_x: 700, to_y: 500 });
    expect([textOf(r), r.isError]).toEqual([DRAG_TAKEN_BACK, undefined]);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'drag', outcome: 'stopped', detail: 'ACTION_CUT_SHORT · drag (686, 491) → (700, 500)' });
    expect(computerNotice(textOf(r))).toBe('Not done: where the drag was to end changed, so it was taken back');
  });

  it('a drag taken back whose start was covered too (the re-review): let go there all the same, and the model and the owner are told it may have dropped', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, changesMidAction: { bundleId: 'com.apple.Notes', name: 'Notes', pid: 4103, overStart: true } });
    const r = await s.call(c, 'drag', { from_x: 686, from_y: 491, to_x: 700, to_y: 500 });
    expect([textOf(r), r.isError]).toEqual([dragLetGoCovered('Notes'), undefined]);
    expect(s.auditLog(1)[0]).toMatchObject({
      tool: 'drag', outcome: 'stopped', detail: 'ACTION_CUT_SHORT · drag (686, 491) → (700, 500) · let go where it started, over Notes',
    });
    expect(computerNotice(textOf(r))).toBe('Not done: the drag was let go over Notes, which had come over where it started');
  });

  it('a press refused after the move, or a one-event scroll: nothing went, so it is the plain refusal', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, changesMidAction: true });
    const r = await s.call(c, 'click', { x: 686, y: 491 });
    expect([textOf(r), r.isError]).toEqual([covered('Notes', 'Preview'), undefined]);
    const scroll = await s.call(c, 'scroll', { x: 686, y: 491, direction: 'down', amount: 3 });
    expect(textOf(scroll)).toBe(covered('Notes', 'Preview'));
    expect(posted()).toEqual([]);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'scroll', outcome: 'refused', detail: 'COVERED · scroll (686, 491)' });
    // A longer scroll had gone partway.
    const long = await s.call(c, 'scroll', { x: 686, y: 491, direction: 'down', amount: 12 });
    expect(textOf(long)).toBe(CHANGED_MIDWAY);
  });
});

describe('access taken back while a click waits for the owner (the review): it never goes', () => {
  const OWNER = { bundleId: 'com.apple.Notes', name: 'Notes' };
  const PREVIEW_REF = { bundleId: 'com.apple.Preview', teamId: null, name: 'Preview', signed: true, platform: true };

  /** A click on Preview held while the owner uses the Mac: its call (wrapped, so awaiting this doesn't await it), once paused. */
  async function heldClick(s: ComputerService, c: ComputerCallContext) {
    h.setWorld({ ...WORLD, owner: { active: true, front: OWNER } });
    const pending = s.call(c, 'click', { x: 686, y: 491 });
    await waitFor(() => s.sessionState(c.conversationId).phase === 'paused', 'the session paused');
    return { pending };
  }
  /** The owner goes idle; long enough for a hold that was still running to have gone. */
  async function ownerIdle() {
    h.setWorld({ ...WORLD, owner: { active: false, front: OWNER } });
    await new Promise((r) => setTimeout(r, 300));
  }

  it('the chip’s ✕ (or the phone): the call is answered at once, while the owner is still busy, and nothing is posted after', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    const { pending } = await heldClick(s, c);
    s.revokeApp('c1', 'com.apple.Preview');
    // Answered with the owner still active: the hold ended then (it would otherwise wait for their idle, or the longest hold).
    const r = await pending;
    expect([textOf(r), r.isError]).toEqual([accessTakenBack('Preview'), true]);
    expect(s.sessionState('c1')).toMatchObject({ phase: 'idle', grants: [], holdsLock: false });
    await ownerIdle();
    expect(h.requests('click')).toEqual([]);
    expect(posted()).toEqual([]);
    expect(s.auditLog(10).map((e) => e.detail)).toEqual(expect.arrayContaining([
      'access taken back by the user', 'click (686, 491): not done: access was taken back while it waited',
    ]));
  });

  it('taking back another app leaves the held click alone: it goes once the owner is idle', async () => {
    const s = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Notes', level: 'click', reason: 'r' });
    await readyToClick(s, c);
    const { pending } = await heldClick(s, c);
    s.revokeApp('c1', 'com.apple.Notes');
    h.setWorld({ ...WORLD, owner: { active: false, front: OWNER } });
    expect(textOf(await pending)).toBe(clicked('Preview', { label: 'Continue' }));
    expect(posted()).toHaveLength(1);
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: true, grants: [expect.objectContaining({ app: expect.objectContaining({ bundleId: 'com.apple.Preview' }) })] });
  });

  it('bypass mode left during the hold: what it gave goes, the click with it, and the session lets go of the lock', async () => {
    const s = await make();
    const { c } = ctx({ mode: 'bypassPermissions' });
    await s.call(c, 'screenshot', { app: 'Preview' });
    const { pending } = await heldClick(s, c);
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: true, grants: [expect.objectContaining({ by: 'bypass', level: 'click' })] });
    s.permissionModeChanged('c1', 'default');
    const r = await pending;
    expect([textOf(r), r.isError]).toEqual([accessTakenBack('Preview'), true]);
    expect(s.sessionState('c1')).toMatchObject({ phase: 'idle', grants: [], holdsLock: false });
    expect(s.getState().lock).toBeUndefined();
    await ownerIdle();
    expect(posted()).toEqual([]);
  });

  it('a never rule for the app during the hold: the click never goes, and the session lets go of the lock', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    const { pending } = await heldClick(s, c);
    s.setRule(PREVIEW_REF, { mode: 'never' });
    const r = await pending;
    expect([textOf(r), r.isError]).toEqual([accessTakenBack('Preview'), true]);
    expect(s.sessionState('c1')).toMatchObject({ phase: 'idle', grants: [], holdsLock: false });
    await ownerIdle();
    expect(posted()).toEqual([]);
  });

  it('a lowered rule takes back what it gave during the hold, and the lock with it', async () => {
    const s = await make();
    const { c } = ctx();
    s.setRule(PREVIEW_REF, { mode: 'allow', level: 'click' });
    await s.call(c, 'screenshot', { app: 'Preview' });
    const { pending } = await heldClick(s, c);
    expect(s.sessionState('c1').grants).toEqual([expect.objectContaining({ by: 'rule', level: 'click' })]);
    s.setRule(PREVIEW_REF, { mode: 'allow', level: 'see' });
    expect([textOf(await pending)]).toEqual([accessTakenBack('Preview')]);
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: false });
    await ownerIdle();
    expect(posted()).toEqual([]);
  });

  it('an app of the new picture a changed hold takes, taken back while it is taken (the re-review): no picture of it comes', async () => {
    const s = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Preview', level: 'click', reason: 'r' });
    await s.call(c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
    // A picture of both: their windows ± 8 pt (112, 82, 1196 × 656 pt), fitted into 1372 px. Pixel (216, 250) is Preview alone.
    expect(textOf(await s.call(c, 'screenshot', {}))).toMatch(/^Screenshot 1 of Preview, Notes/);
    h.setWorld({ ...WORLD, owner: { active: true, front: OWNER }, patchChanges: true });
    const pending = s.call(c, 'click', { x: 216, y: 250 });
    await waitFor(() => s.sessionState('c1').phase === 'paused', 'the session paused');
    h.setWorld({ ...WORLD, owner: { active: false, front: OWNER }, patchChanges: true, delay: { screenshot: 300 } });
    await waitFor(() => h.requests('screenshot').length === 2, 'the new picture asked for');
    s.revokeApp('c1', 'com.apple.Notes');
    const r = await pending;
    expect([textOf(r), r.isError, r.content.map((x) => x.type)]).toEqual([accessTakenBack('Notes'), true, ['text']]);
    expect(posted()).toEqual([]);
    expect(s.auditLog(40).filter((e) => e.outcome === 'screenshot')).toHaveLength(1);
  });

  it('the belt: a session that let go of the lock while its click waited (its turn ended) sends nothing when the owner goes idle', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    const { pending } = await heldClick(s, c);
    s.turnEnded('c1');   // the lock let go without the call being aborted
    h.setWorld({ ...WORLD, owner: { active: false, front: OWNER } });
    const r = await pending;
    expect([textOf(r), r.isError]).toEqual([CANCELLED, true]);
    expect(h.requests('click')).toEqual([]);
    expect(posted()).toEqual([]);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'click', outcome: 'refused', detail: 'LOCK_LOST · click (686, 491)' });
  });
});

describe('plan mode while a click is on its way (the re-review): looking only, so it never goes', () => {
  const OWNER = { bundleId: 'com.apple.Notes', name: 'Notes' };

  it('switched to plan mode during the hold: answered at once, while the owner is still busy, and nothing is posted after', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, owner: { active: true, front: OWNER } });
    const pending = s.call(c, 'click', { x: 686, y: 491 });
    await waitFor(() => s.sessionState('c1').phase === 'paused', 'the session paused');
    s.permissionModeChanged('c1', 'plan');
    // Answered with the owner still active: the hold ended then (it would otherwise wait for their idle, or the longest hold).
    const r = await pending;
    expect([textOf(r), r.isError]).toEqual([PLAN_MODE, true]);
    h.setWorld({ ...WORLD, owner: { active: false, front: OWNER } });
    await new Promise((r2) => setTimeout(r2, 300));
    expect(h.requests('click')).toEqual([]);
    expect(posted()).toEqual([]);
    expect(s.auditLog(10).map((e) => e.detail)).toContain('click (686, 491): not done: the session switched to plan mode while it waited');
    // Plan mode keeps the grants: looking goes on.
    expect(s.sessionState('c1').grants).toEqual([expect.objectContaining({ level: 'click' })]);
    expect(textOf(await s.call({ ...c, permissionMode: 'plan' }, 'screenshot', { app: 'Preview' }))).toMatch(/^Screenshot 2 of Preview/);
  });

  it('the belt: plan mode heard from another call of the session while the click waited — nothing is sent when the owner goes idle', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, owner: { active: true, front: OWNER } });
    const pending = s.call(c, 'click', { x: 686, y: 491 });
    await waitFor(() => s.sessionState('c1').phase === 'paused', 'the session paused');
    // A look from the same session, already in plan mode: the mode reaches ComputerService with it, the held call is not aborted.
    await s.call({ ...c, permissionMode: 'plan' }, 'list_apps', {});
    h.setWorld({ ...WORLD, owner: { active: false, front: OWNER } });
    const r = await pending;
    expect([textOf(r), r.isError]).toEqual([PLAN_MODE, true]);
    expect(h.requests('click')).toEqual([]);
    expect(posted()).toEqual([]);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'click', outcome: 'refused', detail: 'PLAN_MODE · click (686, 491)' });
  });

  it('switched to plan mode while the helper has the click: the helper is told to stop, and the click is cut short', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, delay: { click: 400 } });
    const pending = s.call(c, 'click', { x: 686, y: 491 });
    await waitFor(() => h.requests('click').length === 1, 'the click to reach the helper');
    s.permissionModeChanged('c1', 'plan');
    const r = await pending;
    expect([textOf(r), r.isError]).toEqual([ACTION_CUT_SHORT, undefined]);
    expect(h.requests('stop')).toHaveLength(1);
    expect(posted()).toEqual([]);
  });

  it('a screenshot on its way is looking: plan mode lets it finish', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, delay: { screenshot: 300 } });
    const pending = s.call(c, 'screenshot', { app: 'Preview' });
    await waitFor(() => h.requests('screenshot').length === 2, 'the screenshot to reach the helper');
    s.permissionModeChanged('c1', 'plan');
    expect(textOf(await pending)).toMatch(/^Screenshot 2 of Preview/);
  });
});

describe('a call aborted while the helper has its click (the review): the helper is told to stop, and what it did is what is said', () => {
  /** A context whose call the test cancels, as the CLI's notifications/cancelled does. */
  function cancellable(id = 'c1', account = 'acc-personal') {
    const cancel = new AbortController();
    const { c } = ctx({ id, account });
    return { c: { ...c, signal: cancel.signal }, cancel };
  }
  const cut = (): LogLine[] => h.log().filter((l) => l.event === 'cut');

  it('the CLI cancels it: `stop` goes to the helper, the click is cut short, the answer says so, and the audit records it stopped', async () => {
    const s = await make();
    const { c, cancel } = cancellable();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, delay: { click: 400 } });
    const pending = s.call(c, 'click', { x: 686, y: 491 });
    await waitFor(() => h.requests('click').length === 1, 'the click to reach the helper');
    cancel.abort();
    const r = await pending;
    expect([textOf(r), r.isError]).toEqual([ACTION_CUT_SHORT, undefined]);
    expect(h.requests('stop')).toHaveLength(1);
    expect(cut().map((l) => l.m)).toEqual(['click']);
    expect(posted()).toEqual([]);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'click', app: { bundleId: 'com.apple.Preview' }, outcome: 'stopped', detail: 'ACTION_CUT_SHORT · click (686, 491)' });
  });

  it('a drag cut short on its way and let go where it started over another window (the re-review): the answer and the audit say it may have dropped', async () => {
    const s = await make();
    const { c, cancel } = cancellable();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, delay: { drag: 400 }, stopLetsGoOver: { bundleId: 'com.apple.Safari', name: 'Safari', pid: 4106 } });
    const pending = s.call(c, 'drag', { from_x: 686, from_y: 491, to_x: 700, to_y: 500 });
    await waitFor(() => h.requests('drag').length === 1, 'the drag to reach the helper');
    cancel.abort();
    const r = await pending;
    expect([textOf(r), r.isError]).toEqual([dragLetGoCovered('Safari'), undefined]);
    expect(h.requests('stop')).toHaveLength(1);
    expect(s.auditLog(1)[0]).toMatchObject({
      tool: 'drag', outcome: 'stopped', detail: 'ACTION_CUT_SHORT · drag (686, 491) → (700, 500) · let go where it started, over Safari',
    });
    // An owner's Stop answers STOPPED; its log still says where the drag was let go.
    h.setWorld({ ...WORLD, delay: { drag: 400 }, stopLetsGoOver: { bundleId: 'com.apple.Safari', name: 'Safari', pid: 4106 } });
    const next = s.call(ctx().c, 'drag', { from_x: 686, from_y: 491, to_x: 700, to_y: 500 });
    await waitFor(() => h.requests('drag').length === 2, 'the second drag to reach the helper');
    await s.stop('c1', 'chip');
    expect(textOf(await next)).toBe(stopped('the Stop button'));
    expect(s.auditLog(5).map((e) => e.detail)).toContain('ACTION_CUT_SHORT · drag (686, 491) → (700, 500) · let go where it started, over Safari');
  });

  it('a drag in Finder cut short and let go where it started over another item (the final review’s re-check): the answer and the audit say it may have dropped there', async () => {
    const FINDER = { bundleId: 'com.apple.finder', name: 'Finder', teamId: null, pid: 4110, category: null, signed: true, platform: true };
    const start = globalOf(300, 300);
    const world = (extra: Partial<FakeWorld> = {}): FakeWorld => ({
      ...WORLD, apps: [...APPS, FINDER], windows: [{ id: 210, bundleId: 'com.apple.finder', frame: PREVIEW_FRAME, displayId: 1, title: 'Downloads' }, ...WINDOWS],
      ...extra,
    });
    h.setWorld(world());
    const s = await make();
    const { c, cancel } = cancellable();
    expect(textOf(await s.call(c, 'request_access', { app: 'Finder', level: 'click', reason: 'To file the report.' }))).toMatch(/^Allowed: Finder/);
    expect(textOf(await s.call(c, 'screenshot', { app: 'Finder' }))).toMatch(/^Screenshot \d+ of Finder/);
    h.setWorld(world({ delay: { drag: 400 }, finderStartChangesAt: { [`${start.x},${start.y}`]: 'program' } }));
    const pending = s.call(c, 'drag', { from_x: 300, from_y: 300, to_x: 686, to_y: 491 });
    await waitFor(() => h.requests('drag').length === 1, 'the drag to reach the helper');
    cancel.abort();
    const r = await pending;
    expect([textOf(r), r.isError]).toEqual([dragLetGoOverItem('Finder'), undefined]);
    expect(h.requests('stop')).toHaveLength(1);
    expect(s.auditLog(1)[0]).toMatchObject({
      tool: 'drag', outcome: 'stopped', detail: 'ACTION_CUT_SHORT · drag (300, 300) → (686, 491) · let go where it started, over a program in Finder',
    });
  });

  it('a drag in Finder stopped while its drop was looked at, on an empty spot of its own view (the fifth review): let go there, and the log says so', async () => {
    const FINDER = { bundleId: 'com.apple.finder', name: 'Finder', teamId: null, pid: 4110, category: null, signed: true, platform: true };
    const start = globalOf(300, 300);
    const world = (extra: Partial<FakeWorld> = {}): FakeWorld => ({
      ...WORLD, apps: [...APPS, FINDER], windows: [{ id: 210, bundleId: 'com.apple.finder', frame: PREVIEW_FRAME, displayId: 1, title: 'Downloads' }, ...WINDOWS],
      ...extra,
    });
    h.setWorld(world());
    const s = await make();
    const { c, cancel } = cancellable();
    expect(textOf(await s.call(c, 'request_access', { app: 'Finder', level: 'click', reason: 'To file the report.' }))).toMatch(/^Allowed: Finder/);
    expect(textOf(await s.call(c, 'screenshot', { app: 'Finder' }))).toMatch(/^Screenshot \d+ of Finder/);
    // The same autoscroll brought an app's icon under the start: the helper let go at the drop point instead, never there.
    h.setWorld(world({ delay: { drag: 400 }, stopLetsGoAtDrop: true, finderStartChangesAt: { [`${start.x},${start.y}`]: 'app' } }));
    const pending = s.call(c, 'drag', { from_x: 300, from_y: 300, to_x: 686, to_y: 491 });
    await waitFor(() => h.requests('drag').length === 1, 'the drag to reach the helper');
    cancel.abort();
    const r = await pending;
    expect([textOf(r), r.isError]).toEqual([ACTION_CUT_SHORT, undefined]);
    expect(computerNotice(textOf(r))).toBe('Not done: it was cut short before it finished');
    expect(s.auditLog(1)[0]).toMatchObject({
      tool: 'drag', outcome: 'stopped',
      detail: 'ACTION_CUT_SHORT · drag (300, 300) → (686, 491) · let go where it was to end, on an empty spot of the view it started in, in Finder',
    });
    // The owner's Stop answers STOPPED; the log still says where the drag was let go.
    h.setWorld(world({ delay: { drag: 400 }, stopLetsGoAtDrop: true }));
    const next = s.call(ctx().c, 'drag', { from_x: 300, from_y: 300, to_x: 686, to_y: 491 });
    await waitFor(() => h.requests('drag').length === 2, 'the second drag to reach the helper');
    await s.stop('c1', 'chip');
    expect(textOf(await next)).toBe(stopped('the Stop button'));
    expect(s.auditLog(5).map((e) => e.detail))
      .toContain('ACTION_CUT_SHORT · drag (300, 300) → (686, 491) · let go where it was to end, on an empty spot of the view it started in, in Finder');
  });

  it('the helper had already done it when the cancel came: the answer and the audit say it was done', async () => {
    const s = await make();
    const { c, cancel } = cancellable();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, lateAnswer: { click: 400 } });
    const pending = s.call(c, 'click', { x: 686, y: 491 });
    await waitFor(() => posted().length === 1, 'the click to be posted');
    cancel.abort();
    const r = await pending;
    expect(textOf(r)).toBe(DONE_BEFORE_CANCEL);
    expect(h.requests('stop')).toHaveLength(1);
    expect(s.auditLog(1)[0]).toMatchObject({
      tool: 'click', outcome: 'done', detail: 'click (686, 491) · global (599.11, 430.65) · “Continue” · done before the stop reached the helper',
    });
  });

  it('the session keeps the Mac until the helper answers: its turn ending frees no lock for another session meanwhile', async () => {
    const s = await make();
    const a = cancellable('c1', 'acc-personal');
    const b = ctx({ id: 'c2', account: 'acc-work' });
    await readyToClick(s, a.c);
    await readyToClick(s, b.c);
    h.setWorld({ ...WORLD, delay: { click: 600 } });
    const pending = s.call(a.c, 'click', { x: 686, y: 491 });
    await waitFor(() => h.requests('click').length === 1, 'the click to reach the helper');
    a.cancel.abort();
    s.turnEnded('c1');   // the interrupt ends its turn: the lock is let go …
    expect(s.getState().lock).toBeUndefined();
    const other = await s.call(b.c, 'click', { x: 686, y: 491 });   // … but the helper still has c1's click
    expect([textOf(other), other.isError]).toEqual([LOCK_HELD, true]);
    expect(h.requests('click')).toHaveLength(1);
    expect(textOf(await pending)).toBe(ACTION_CUT_SHORT);
    h.setWorld(WORLD);
    expect(textOf(await s.call(b.c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    expect(posted()).toHaveLength(1);
  });

  it('Stop while the helper has it: STOPPED, and the cut-short click is audited', async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, delay: { click: 400 } });
    const pending = s.call(c, 'click', { x: 686, y: 491 });
    await waitFor(() => h.requests('click').length === 1, 'the click to reach the helper');
    await s.stop('c1', 'chip');
    expect(textOf(await pending)).toBe(stopped('the Stop button'));
    expect(posted()).toEqual([]);
    expect(s.auditLog(5).map((e) => [e.outcome, e.detail])).toEqual(expect.arrayContaining([
      ['stopped', 'stopped by chip'], ['stopped', 'ACTION_CUT_SHORT · click (686, 491)'],
    ]));
  });

  it("main's own timeout (the helper didn't answer in 5 s): the helper is told to stop, and the audit says cut short", async () => {
    const s = await make();
    const { c } = ctx();
    await readyToClick(s, c);
    h.setWorld({ ...WORLD, hang: 'click' });
    const r = await s.call(c, 'click', { x: 686, y: 491 });
    expect([textOf(r), r.isError]).toEqual([ACTION_CUT_SHORT, undefined]);
    expect(h.requests('stop')).toHaveLength(1);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'click', outcome: 'stopped', detail: 'ACTION_CUT_SHORT · click (686, 491)' });
  }, 15_000);

  it("main's own timeout still takes the helper's answer, which says where a drag was let go (the sixth review: it was dropped, and the audit said only cut short)", async () => {
    const FINDER = { bundleId: 'com.apple.finder', name: 'Finder', teamId: null, pid: 4110, category: null, signed: true, platform: true };
    const start = globalOf(300, 300);
    const world = (extra: Partial<FakeWorld> = {}): FakeWorld => ({
      ...WORLD, apps: [...APPS, FINDER], windows: [{ id: 210, bundleId: 'com.apple.finder', frame: PREVIEW_FRAME, displayId: 1, title: 'Downloads' }, ...WINDOWS],
      ...extra,
    });
    h.setWorld(world());
    const s = await make();
    const { c } = ctx();
    expect(textOf(await s.call(c, 'request_access', { app: 'Finder', level: 'click', reason: 'To file the report.' }))).toMatch(/^Allowed: Finder/);
    expect(textOf(await s.call(c, 'screenshot', { app: 'Finder' }))).toMatch(/^Screenshot \d+ of Finder/);
    const drag = { from_x: 300, from_y: 300, to_x: 686, to_y: 491 };
    // The helper's pre-checks ran long (slow Accessibility answers), main gave up at 5 s and told it to stop, and the stop came during
    // the drop's look, which found an empty spot of the drag's own view: the helper let go there, and says so 0.3 s later.
    h.setWorld(world({ delay: { drag: 5_300 }, stopLetsGoAtDrop: true }));
    const atDrop = await s.call(c, 'drag', drag);
    expect([textOf(atDrop), atDrop.isError]).toEqual([ACTION_CUT_SHORT, undefined]);
    expect(h.requests('stop')).toHaveLength(1);
    expect(s.auditLog(1)[0]).toMatchObject({
      tool: 'drag', outcome: 'stopped',
      detail: 'ACTION_CUT_SHORT · drag (300, 300) → (686, 491) · let go where it was to end, on an empty spot of the view it started in, in Finder',
    });
    // Or it went back to the start, where an app's icon had come: the model is told the file may have gone into it or opened.
    h.setWorld(world({ delay: { drag: 5_300 }, finderStartChangesAt: { [`${start.x},${start.y}`]: 'app' } }));
    const overItem = await s.call(c, 'drag', drag);
    expect([textOf(overItem), overItem.isError]).toEqual([dragLetGoOverItem('Finder'), undefined]);
    expect(s.auditLog(1)[0]).toMatchObject({
      tool: 'drag', outcome: 'stopped', detail: 'ACTION_CUT_SHORT · drag (300, 300) → (686, 491) · let go where it started, over an app in Finder',
    });
    // Done before the stop reached it: the action's own answer.
    h.setWorld(world({ lateAnswer: { drag: 5_300 } }));
    expect(textOf(await s.call(c, 'drag', drag))).toMatch(/^Dragged in Finder/);
    expect(s.auditLog(1)[0]).toMatchObject({ tool: 'drag', outcome: 'done' });
    expect(h.requests('stop')).toHaveLength(3);
  }, 40_000);
});

describe('the lock stays with a session that only looks after its click (the review’s finding 5)', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('a wait, list_windows and a screenshot keep it: its idle clock starts over when each call ends', async () => {
    const s = await make({ lockIdleMs: 300 });
    const { c } = ctx();
    await readyToClick(s, c);
    expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    // Never 300 ms without a computer call, but far more than 300 ms since the click.
    await s.call(c, 'wait', { seconds: 0.25 });
    await sleep(150);
    await s.call(c, 'list_windows', {});
    await sleep(150);
    await s.call(c, 'screenshot', { app: 'Preview' });
    await sleep(150);
    await s.call(c, 'wait', { seconds: 0.1 });
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: true, phase: 'controlling' });
    // 300 ms with no call at all: it lets go, and the session no longer reads Controlling.
    await waitFor(() => !s.sessionState('c1').holdsLock, 'the idle release');
    expect(s.sessionState('c1').phase).toBe('idle');
  });

  it('a call still in flight when the 60 s run out keeps it: another session is refused, never clicks in between', async () => {
    const s = await make({ lockIdleMs: 300 });
    const a = ctx({ id: 'c1' });
    const b = ctx({ id: 'c2', account: 'acc-work' });
    await readyToClick(s, a.c);
    expect(textOf(await s.call(a.c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    const waiting = s.call(a.c, 'wait', { seconds: 0.8 });
    await sleep(450);
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: true, phase: 'controlling' });
    await readyToClick(s, b.c);
    expect(textOf(await s.call(b.c, 'click', { x: 686, y: 491 }))).toBe(LOCK_HELD);
    await waiting;
    expect(textOf(await s.call(a.c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    expect(posted()).toHaveLength(2);
  });
});

describe('the phase keeps in step with the lock (the re-review of the review’s fixes)', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('the view timer never ends a holder’s use: it stays controlling, with no activity entry, until the lock lets go', async () => {
    const ui = fakeUi();
    const activity: string[] = [];
    const s = await make({ ui: ui.ui, viewIdleMs: 150, lockIdleMs: 400, activity: (e) => void activity.push(e.text) });
    const { c } = ctx();
    await readyToClick(s, c);
    expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    await s.call(c, 'wait', { seconds: 0.1 });
    await sleep(250);   // past the view's 150 ms, within the lock's 400
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: true, phase: 'controlling' });
    expect(ui.last()?.phase).toBe('controlling');
    expect(activity).toEqual([]);
    // No call for 400 ms: the lock lets go, and only then does its use end — one activity entry.
    await waitFor(() => !s.sessionState('c1').holdsLock, 'the idle release');
    expect(s.sessionState('c1').phase).toBe('idle');
    expect(activity).toEqual([expect.stringMatching(/^Claude used your Mac in Harbor report · Preview \(click\) · \d+ actions?$/)]);
  });

  it('the view’s and the lock’s idle time equal, as in production: a call that lasted never leaves the holder idle, and its next click goes out with the overlay saying controlling', async () => {
    const ui = fakeUi();
    const s = await make({ ui: ui.ui, viewIdleMs: 300, lockIdleMs: 300 });
    const { c } = ctx();
    await readyToClick(s, c);
    expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    const phases: string[] = [];
    s.on('session', (e: { conversationId: string; state: { phase: string } }) => void (e.conversationId === 'c1' && phases.push(e.state.phase)));
    // A call of 250 ms: a view timer armed only when it began runs out 50 ms after it ends; the lock's 300 ms start again at its end.
    await s.call(c, 'wait', { seconds: 0.25 });
    await sleep(120);
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: true, phase: 'controlling' });
    h.setWorld({ ...WORLD, lateAnswer: { click: 400 } });
    let answered = false;
    const pending = s.call(c, 'click', { x: 686, y: 491 }).then((r) => {
      answered = true;
      return r;
    });
    await waitFor(() => posted().length === 2, 'the click to be at the helper');
    expect(s.sessionState('c1').phase).toBe('controlling');
    await waitFor(() => ui.last()?.phase === 'controlling', 'the overlay to say controlling while the helper has the click', 300);
    expect(answered).toBe(false);
    expect(textOf(await pending)).toMatch(/^Clicked/);
    expect(phases).not.toContain('idle');
  });

  it('a session that only looks stays viewing for the view’s whole idle time after its last call ends, a long call included', async () => {
    const s = await make({ viewIdleMs: 300 });
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
    await s.call(c, 'screenshot', { app: 'Notes' });
    expect(s.sessionState('c1').phase).toBe('viewing');
    await s.call(c, 'wait', { seconds: 0.25 });
    await sleep(150);   // 400 ms since the wait began, 150 since it ended
    expect(s.sessionState('c1')).toMatchObject({ phase: 'viewing', holdsLock: false });
    await waitFor(() => s.sessionState('c1').phase === 'idle', 'the view to end');
  });

  it('the belt: a holder whose phase is not controlling is redrawn controlling the moment it takes the lock again, before its action goes', async () => {
    const ui = fakeUi();
    const s = await make({ ui: ui.ui });
    const { c } = ctx();
    await readyToClick(s, c);
    expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    // Nothing leaves a holder idle now (armViewIdle waits for the lock to go); force it, as the view timer used to, and let a look
    // draw it viewing.
    (s as unknown as { sessions: Map<string, { phase: string }> }).sessions.get('c1')!.phase = 'idle';
    await s.call(c, 'screenshot', { app: 'Preview' });
    await waitFor(() => ui.last()?.phase === 'viewing', 'the overlay to say viewing');
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: true, phase: 'viewing' });
    h.setWorld({ ...WORLD, lateAnswer: { click: 400 } });
    let answered = false;
    const pending = s.call(c, 'click', { x: 686, y: 491 }).then((r) => {
      answered = true;
      return r;
    });
    await waitFor(() => posted().length === 2, 'the click to be at the helper');
    await waitFor(() => ui.last()?.phase === 'controlling', 'the overlay to say controlling while the helper has the click', 300);
    expect(answered).toBe(false);
    expect(textOf(await pending)).toMatch(/^Clicked/);
  });
});

describe('a session that can no longer act lets go of the lock (the re-review of the review’s fixes)', () => {
  const PREVIEW = { bundleId: 'com.apple.Preview', teamId: null, name: 'Preview', signed: true, platform: true };

  /** c1 clicks once and holds the lock; c2, of another account, is ready to click the same app. */
  async function twoSessions(s: ComputerService) {
    const a = ctx({ id: 'c1' });
    const b = ctx({ id: 'c2', account: 'acc-work' });
    await readyToClick(s, a.c);
    expect(textOf(await s.call(a.c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: true, phase: 'controlling' });
    await readyToClick(s, b.c);
    return { a, b };
  }

  it('switched to plan mode after a click: it lets go at once, looks on as viewing, and another session clicks', async () => {
    const s = await make();
    const { a, b } = await twoSessions(s);
    s.permissionModeChanged('c1', 'plan');
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: false, phase: 'idle' });
    expect(s.getState().lock).toBeUndefined();
    // It keeps looking in plan mode: viewing, and every look leaves the lock alone.
    const planned: ComputerCallContext = { ...a.c, permissionMode: 'plan' };
    expect(textOf(await s.call(planned, 'screenshot', { app: 'Preview' }))).toMatch(/^Screenshot/);
    await s.call(planned, 'list_windows', {});
    await s.call(planned, 'wait', { seconds: 0.1 });
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: false, phase: 'viewing' });
    expect(textOf(await s.call(b.c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    expect(s.sessionState('c2')).toMatchObject({ holdsLock: true, phase: 'controlling' });
    // Its grants stay (plan mode is looking only for now): it clicks again once back in default mode and the other lets go.
    expect(s.sessionState('c1').grants).toEqual([expect.objectContaining({ level: 'click' })]);
    s.turnEnded('c2');
    s.permissionModeChanged('c1', 'default');
    expect(textOf(await s.call(a.c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: true, phase: 'controlling' });
  });

  it('plan mode heard from a call of the session (the belt beside permissionModeChanged): it lets go the same way', async () => {
    const s = await make();
    const { a, b } = await twoSessions(s);
    expect(textOf(await s.call({ ...a.c, permissionMode: 'plan' }, 'list_windows', {}))).not.toBe(LOCK_HELD);
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: false });
    expect(textOf(await s.call(b.c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
  });

  it('left with only see-level grants — the one app it may click taken back from the chip —: it lets go, and another session clicks', async () => {
    const s = await make();
    const a = ctx({ id: 'c1' });
    await s.call(a.c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
    const { b } = await twoSessions(s);
    s.revokeApp('c1', 'com.apple.Preview');
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: false, phase: 'idle', grants: [expect.objectContaining({ level: 'see' })] });
    expect(textOf(await s.call(a.c, 'screenshot', { app: 'Notes' }))).toMatch(/^Screenshot/);
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: false, phase: 'viewing' });
    expect(textOf(await s.call(b.c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
  });

  it('left with only see-level grants by a never rule for the app it clicked: the same', async () => {
    const s = await make();
    const a = ctx({ id: 'c1' });
    await s.call(a.c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
    const { b } = await twoSessions(s);
    s.setRule(PREVIEW, { mode: 'never' });
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: false, grants: [expect.objectContaining({ level: 'see' })] });
    // The other session may still click another app it is allowed.
    await s.call(b.c, 'request_access', { app: 'Notes', level: 'click', reason: 'r' });
    expect(textOf(await s.call(b.c, 'screenshot', { app: 'Notes' }))).toMatch(/^Screenshot/);
    expect(s.getState().lock).toBeUndefined();
  });

  it('a click-level grant left keeps the lock: taking back another app changes nothing', async () => {
    const s = await make();
    const a = ctx({ id: 'c1' });
    await s.call(a.c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
    await twoSessions(s);
    s.revokeApp('c1', 'com.apple.Notes');
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: true, phase: 'controlling' });
  });

  /** A click of c1's still being placed (the helper's hit test answers late): a mode switch lands before it reaches the lock. */
  async function placing(s: ComputerService, c: ComputerCallContext) {
    const asked = h.requests('hitTest').length;
    h.setWorld({ ...WORLD, delay: { hitTest: 300 } });
    const pending = s.call(c, 'click', { x: 686, y: 491 });
    await waitFor(() => h.requests('hitTest').length > asked, 'the hit test asked');
    return { pending };
  }

  it('switched to plan mode while its next click is still being placed (the final review): that click never takes the lock back', async () => {
    const s = await make();
    const { a, b } = await twoSessions(s);
    const { pending } = await placing(s, a.c);
    s.permissionModeChanged('c1', 'plan');
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: false, phase: 'idle' });
    const r = await pending;
    expect([textOf(r), r.isError]).toEqual([PLAN_MODE, true]);
    // It never read Controlling again, and the Mac is free: the other session clicks.
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: false, phase: 'idle' });
    expect(s.getState().lock).toBeUndefined();
    h.setWorld(WORLD);
    expect(textOf(await s.call(b.c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    expect(posted()).toHaveLength(2);
    expect(s.auditLog(2).map((e) => e.detail)).toContain('PLAN_MODE · click (686, 491)');
  });

  it.each(['default', 'plan'] as const)('bypass mode left for %s mode while a click is being placed: no bypass grant is recorded again, no lock taken', async (mode) => {
    const s = await make();
    const { c } = ctx({ id: `c-${mode}`, mode: 'bypassPermissions' });
    expect(textOf(await s.call(c, 'screenshot', { app: 'Preview' }))).toMatch(/^Screenshot/);
    const { pending } = await placing(s, c);
    s.permissionModeChanged(c.conversationId, mode);
    expect(s.sessionState(c.conversationId).grants).toEqual([]);
    const r = await pending;
    expect([textOf(r), r.isError], mode).toEqual(mode === 'plan' ? [PLAN_MODE, true] : [notAllowed('Preview'), true]);
    // The call begun in bypass mode judged with the mode as it is now: nothing given back, the lock left alone.
    expect(s.sessionState(c.conversationId), mode).toMatchObject({ grants: [], holdsLock: false });
    expect(s.getState().lock, mode).toBeUndefined();
    const log = s.auditLog(10).map((e) => e.detail);
    expect(log.indexOf('access taken back: the session left bypass mode'), mode).toBeGreaterThanOrEqual(0);
    expect(log.slice(0, log.indexOf('access taken back: the session left bypass mode')), mode).not.toContain('auto-granted (bypass mode)');
    expect(posted(), mode).toEqual([]);
  });
});

describe('a Stop for one session leaves another one clicking as it was (the re-review)', () => {
  it('the session still holding the lock keeps its owner and window watch: no helper-wide stop goes for a viewer', async () => {
    const ui = fakeUi();
    const s = await make({ ui: ui.ui });
    const a = ctx({ id: 'c1' });
    const b = ctx({ id: 'c2', account: 'acc-work' });
    await readyToClick(s, a.c);
    expect(textOf(await s.call(a.c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    await s.call(b.c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
    await s.call(b.c, 'screenshot', { app: 'Notes' });
    const watches = h.requests('watch').length;
    await s.stop('c2', 'chip');
    await new Promise((r) => setTimeout(r, 200));
    // c2 had nothing at the helper: no helper-wide `stop` goes, so c1 — which still holds the lock — keeps its owner and window watch.
    expect(h.requests('stop')).toEqual([]);
    expect(h.requests('watch')).toHaveLength(watches);
    expect(h.requests('watch').at(-1)?.p).toEqual({ apps: [{ bundleId: 'com.apple.Preview', teamId: null, platform: true }], maxHz: 10, owner: true });
    expect(s.sessionState('c1')).toMatchObject({ holdsLock: true, phase: 'controlling' });
  });

  it('another session’s click at the helper is never cut short by it (the review’s finding 11)', async () => {
    const s = await make();
    const a = ctx({ id: 'c1' });
    const b = ctx({ id: 'c2', account: 'acc-work' });
    await readyToClick(s, a.c);
    await s.call(b.c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
    await s.call(b.c, 'screenshot', { app: 'Notes' });
    h.setWorld({ ...WORLD, delay: { click: 400 } });
    const pending = s.call(a.c, 'click', { x: 686, y: 491 });
    await waitFor(() => h.requests('click').length === 1, 'the click to reach the helper');
    await s.stop('c2', 'chip');
    expect(textOf(await pending)).toMatch(/^Clicked/);
    expect(h.requests('stop')).toEqual([]);
    expect(h.log().filter((l) => l.event === 'cut')).toEqual([]);
    expect(posted()).toHaveLength(1);
    expect(s.sessionState('c2')).toMatchObject({ phase: 'idle', grants: [] });
  });

  it('a Stop for the one holding the lock stops the helper, and the other session’s watch is asked for again after it', async () => {
    const ui = fakeUi();
    const s = await make({ ui: ui.ui });
    const a = ctx({ id: 'c1' });
    const b = ctx({ id: 'c2', account: 'acc-work' });
    await readyToClick(s, a.c);
    expect(textOf(await s.call(a.c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    await s.call(b.c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
    await s.call(b.c, 'screenshot', { app: 'Notes' });
    await s.stop('c1', 'chip');
    // c2 is the overlay's session now: its watch (no owner: it holds no lock) is the last word, after the helper's stop — not before it,
    // where the stop would end it.
    await waitFor(() => {
      const last = h.log().filter((l) => l.event === undefined && (l.m === 'watch' || l.m === 'unwatch' || l.m === 'stop')).map((l) => l.m);
      return last.includes('stop') && last.at(-1) === 'watch';
    }, 'the watch asked for after the stop');
    expect(h.requests('stop')).toHaveLength(1);
    expect(h.requests('watch').at(-1)?.p).toEqual({ apps: [{ bundleId: 'com.apple.Notes', teamId: null, platform: true }], maxHz: 10, owner: false });
  });

  it('a Stop for the one whose click is at the helper cuts it short, and the other session’s watch is asked for again after', async () => {
    const ui = fakeUi();
    const s = await make({ ui: ui.ui });
    const a = ctx({ id: 'c1' });
    const b = ctx({ id: 'c2', account: 'acc-work' });
    await readyToClick(s, a.c);
    await s.call(b.c, 'request_access', { app: 'Notes', level: 'see', reason: 'r' });
    await s.call(b.c, 'screenshot', { app: 'Notes' });
    h.setWorld({ ...WORLD, delay: { click: 400 } });
    const pending = s.call(a.c, 'click', { x: 686, y: 491 });
    await waitFor(() => h.requests('click').length === 1, 'the click to reach the helper');
    await s.stop('c1', 'chip');
    expect(textOf(await pending)).toBe(stopped('the Stop button'));
    expect(h.log().filter((l) => l.event === 'cut').map((l) => l.m)).toEqual(['click']);
    expect(posted()).toEqual([]);
    await waitFor(() => {
      const order = h.log().filter((l) => l.event === undefined && (l.m === 'stop' || l.m === 'watch'));
      const stopAt = order.findIndex((l) => l.m === 'stop');
      return stopAt > -1 && order.slice(stopAt).some((l) => l.m === 'watch');
    }, 'the watch asked for again after the stop');
    expect(h.requests('watch').at(-1)?.p).toEqual({ apps: [{ bundleId: 'com.apple.Notes', teamId: null, platform: true }], maxHz: 10, owner: false });
  });

  it('a Stop for everyone asks for no watch again', async () => {
    const ui = fakeUi();
    const s = await make({ ui: ui.ui });
    const { c } = ctx();
    await readyToClick(s, c);
    expect(textOf(await s.call(c, 'click', { x: 686, y: 491 }))).toMatch(/^Clicked/);
    await s.stop(undefined, 'bar');
    await new Promise((r) => setTimeout(r, 200));
    const order = h.log().filter((l) => l.event === undefined && (l.m === 'stop' || l.m === 'watch'));
    expect(order.slice(order.findIndex((l) => l.m === 'stop')).map((l) => l.m)).toEqual(['stop']);
  });
});

describe('the audit', () => {
  it('records every input action with the app and its coordinates, and a finance app’s warning', async () => {
    const s = await make();
    const { c } = ctx();
    await s.call(c, 'request_access', { app: 'MetaTrader 5', level: 'click', reason: 'r' });
    await s.call(c, 'screenshot', { app: 'MetaTrader 5' });
    // MetaTrader's window {10, 40, 800, 600} ± 8 pt, fitted into the model's image budget: 1261 × 952 px; (50, 300) is its alone
    // (Preview starts at x 120).
    const mt = { origin: { x: 2, y: 32 }, scale: 1261 / 816 };
    const px = { x: Math.round((50 - 2) * mt.scale), y: Math.round((300 - 32) * mt.scale) };
    expect(textOf(await s.call(c, 'click', { x: px.x, y: px.y }))).toBe(clicked('MetaTrader 5', {}));
    const done = s.auditLog(5).find((e) => e.outcome === 'done' && e.tool === 'click');
    expect(done).toMatchObject({ app: { bundleId: 'net.metaquotes.wine.MetaTrader5' }, warning: 'finance', level: 'click' });
    expect(done!.detail).toBe(`click (${px.x}, ${px.y}) · global (${globalOf(px.x, px.y, mt).x}, ${globalOf(px.x, px.y, mt).y})`);
    expect(done).not.toHaveProperty('textHmac');
  });
});
