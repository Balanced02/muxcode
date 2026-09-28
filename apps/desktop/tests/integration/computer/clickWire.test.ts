// Phase C's wire, end to end: the real HelperClient against the fake helper over a real socket (docs/ARCHITECTURE.md §5.21). What main
// will build the click tools on — the Accessibility refusal before anything else, the exact global points the helper would post, each
// input refusal's stable code with what is at the point (`e.data.hit`), the owner's activity and its events, the hashed patch — as the
// real helper's decisions (HelperCore Targeting.swift, tested in Swift) are mirrored by the fake. Nothing here posts a real event.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HelperRequestError, type HelperClient } from '../../../src/main/computer/HelperClient';
import type { Expect, HelperEvent, HelperHit } from '../../../src/main/computer/wire';
import { ComputerHarness, waitFor, type FakeWorld } from './harness';

const PREVIEW: Expect = { pid: 4102, bundleId: 'com.apple.Preview' };
const PREVIEW_SHOT: Expect = { ...PREVIEW, windows: [{ id: 201, frame: { x: 120, y: 90, w: 900, h: 640 } }] };
const TRUSTED: FakeWorld = { tcc: { screenRecording: 'granted', accessibility: 'granted' } };

let h: ComputerHarness;
let c: HelperClient;
const events: HelperEvent[] = [];
beforeEach(async () => {
  h = new ComputerHarness(TRUSTED);
  c = h.client();
  events.length = 0;
  c.on('event', (e: HelperEvent) => events.push(e));
  expect((await c.start()).phase).toBe('ready');
});
afterEach(async () => {
  await h.cleanup();
});

const refusal = async (p: Promise<unknown>): Promise<HelperRequestError> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof HelperRequestError) return e;
    throw e;
  }
  throw new Error('expected a refusal');
};
const posted = () => h.log().filter((l) => l.event === 'posted');

describe('without Accessibility', () => {
  it('refuses every Accessibility method first, and posts nothing', async () => {
    h.setWorld({ tcc: { screenRecording: 'granted', accessibility: 'denied' } });
    const answers = await Promise.all([
      refusal(c.request('click', { x: 300, y: 200, expect: PREVIEW })),
      refusal(c.request('drag', { from: { x: 300, y: 200 }, to: { x: 400, y: 200 }, expect: PREVIEW })),
      refusal(c.request('scroll', { x: 300, y: 200, dy: 3, expect: PREVIEW })),
      refusal(c.request('elementAt', { x: 300, y: 200 })),
      refusal(c.request('focused', {})),
      // Even a point on no display: the grant is looked at before the request is.
      refusal(c.request('click', { x: -30_000, y: -30_000, expect: { pid: 1, bundleId: 'x' } })),
    ]);
    expect(answers.map((e) => e.code)).toEqual(Array(6).fill('no_accessibility'));
    expect(posted()).toEqual([]);
    // What needs no grant still answers.
    expect((await c.request('hitTest', { x: 300, y: 200 })).kind).toBe('window');
    expect((await c.request('activity', {})).source).toBe('hid');
    expect((await c.request('status', {})).postEvents).toBe('denied');
    // `untrusted` forces it whatever tcc says.
    h.setWorld({ ...TRUSTED, untrusted: true });
    expect((await refusal(c.request('click', { x: 300, y: 200, expect: PREVIEW }))).code).toBe('no_accessibility');
  });

  it('asks for Accessibility only when told to', async () => {
    expect(await c.request('requestPermission', { kind: 'accessibility' })).toEqual({ opened: true });
    expect(h.requests('requestPermission').map((l) => l.p)).toEqual([{ kind: 'accessibility' }]);
  });
});

describe('what the helper would post', () => {
  it('records exact global points, the button, the count and the modifiers', async () => {
    h.setWorld({ ...TRUSTED, elementLabels: { '300.5,200': 'Continue' } });
    expect(await c.request('click', { x: 300.5, y: 200, expect: PREVIEW_SHOT })).toEqual({ label: 'Continue' });
    expect(await c.request('click', { x: 310, y: 210, button: 'right', count: 2, mods: ['cmd'], expect: PREVIEW })).toEqual({});
    expect(await c.request('drag', { from: { x: 150, y: 120 }, to: { x: 900, y: 700 }, expect: PREVIEW_SHOT })).toEqual({});
    expect(await c.request('scroll', { x: 500, y: 400, dy: 5, expect: PREVIEW })).toEqual({});
    expect(posted().map(({ m, at, from, to, button, count, mods, dx, dy }) => ({ m, at, from, to, button, count, mods, dx, dy }))).toEqual([
      { m: 'click', at: { x: 300.5, y: 200 }, button: 'left', count: 1, mods: [] },
      { m: 'click', at: { x: 310, y: 210 }, button: 'right', count: 2, mods: ['cmd'] },
      { m: 'drag', from: { x: 150, y: 120 }, to: { x: 900, y: 700 } },
      { m: 'scroll', at: { x: 500, y: 400 }, dx: 0, dy: 5 },
    ]);
    expect(posted()[0].expect).toEqual(PREVIEW_SHOT);
  });
});

describe('refusals, each with its stable code and what is at the point', () => {
  const click = (x: number, y: number, target: Expect = PREVIEW_SHOT) => refusal(c.request('click', { x, y, expect: target }));

  it('covered, stale, the desktop, off every display, the Stop pill', async () => {
    // Notes (202) is what is at (1100, 300), not Preview.
    const covered = await click(1100, 300);
    expect(covered.code).toBe('covered');
    expect((covered.data?.hit as HelperHit).window).toMatchObject({ id: 202, pid: 4103, bundleId: 'com.apple.Notes', name: 'Notes' });
    expect(covered.message).toBe('com.apple.Notes is on top at (1100, 300), not com.apple.Preview.');
    h.setWorld({ ...TRUSTED, covered: { bundleId: 'com.1password.1password', name: '1Password', pid: 777 } });
    expect((await click(300, 200)).code).toBe('covered');
    h.setWorld({ ...TRUSTED, stale: true });
    expect((await click(300, 200)).code).toBe('stale');
    h.setWorld(TRUSTED);
    expect((await click(1400, 900)).code).toBe('no_window');
    const off = await click(-5, 100);
    expect(off.code).toBe('off_display');
    expect((off.data?.hit as HelperHit).kind).toBe('offDisplay');
    await c.request('setOverlays', { windowIds: [], stopBar: { x: 1384, y: 924, w: 112, h: 32 } });
    expect((await click(1440, 940, PREVIEW)).code).toBe('stop_bar');
    expect((await click(1381, 921, PREVIEW)).code).toBe('stop_bar');   // the 4 pt margin
    // A drag is refused when either end isn't the expected app's.
    expect((await refusal(c.request('drag', { from: { x: 300, y: 200 }, to: { x: 1100, y: 300 }, expect: PREVIEW }))).code).toBe('covered');
    expect(posted()).toEqual([]);
  });

  it('MuxCode, a never-listed app, and the owner holding a button', async () => {
    h.setWorld({
      ...TRUSTED,
      apps: [
        { bundleId: 'com.apple.Preview', name: 'Preview', teamId: null, pid: 4102, platform: true },
        { bundleId: 'app.muxcode', name: 'MuxCode', teamId: 'ABCDE12345', pid: 900 },
        { bundleId: 'com.1password.1password', name: '1Password', teamId: 'ABCDE12345', pid: 777 },
      ],
      windows: [
        { id: 300, bundleId: 'app.muxcode', frame: { x: 0, y: 0, w: 100, h: 100 } },
        { id: 201, bundleId: 'com.apple.Preview', frame: { x: 120, y: 90, w: 900, h: 640 } },
      ],
    });
    const mux = await click(50, 50, PREVIEW);
    expect(mux.code).toBe('muxcode');
    expect((mux.data?.hit as HelperHit).muxcode).toBe(true);
    expect((await click(300, 200, { pid: 900, bundleId: 'app.muxcode' })).code).toBe('muxcode');
    expect((await click(300, 200, { pid: 777, bundleId: 'com.1password.1password' })).code).toBe('never_app');
    h.setWorld({ ...TRUSTED, ownerButton: true });
    const pressing = await click(300, 200);
    expect([pressing.code, pressing.data]).toEqual(['owner_active', { owner: 'pressing' }]);
    // The owner's rail read again right before the first event (the review's finding 20).
    h.setWorld({ ...TRUSTED, ownerActiveAtPost: true });
    const using = await click(300, 200);
    expect([using.code, using.data]).toEqual(['owner_active', { owner: 'active' }]);
    expect(posted()).toEqual([]);
  });

  it('a release helper posts nothing for a MuxCode whose fuses are open', async () => {
    h.setWorld({ ...TRUSTED, build: 'release', fuses: 'open' });
    expect((await click(300, 200)).code).toBe('not_authorized');
    h.setWorld({ ...TRUSTED, build: 'release', fuses: 'closed' });
    expect(await c.request('click', { x: 300, y: 200, expect: PREVIEW_SHOT })).toEqual({});
    expect(posted()).toHaveLength(1);
  });

  it('refuses a malformed target outright', async () => {
    expect((await refusal(c.request('click', { x: 300, y: 200 } as never))).code).toBe('bad_request');
    expect((await refusal(c.request('scroll', { x: 300, y: 200, expect: PREVIEW }))).code).toBe('bad_request');
  });
});

describe('what is at a point, and the element there', () => {
  it("answers hitTest with the frontmost window, skipping the overlays main named — MuxCode's own only", async () => {
    // The world's windows are front to back: Preview (201), Notes (202), Finder (203).
    const hit = await c.request('hitTest', { x: 300, y: 200 });
    expect(hit).toMatchObject({ kind: 'window', displayId: 1, muxcode: false, never: null });
    expect(hit.window).toMatchObject({ id: 201, pid: 4102, bundleId: 'com.apple.Preview', name: 'Preview' });
    // Another app's window named as an overlay is not skipped (the review's finding 4: HelperCore Targeting.isOverlay).
    await c.request('setOverlays', { windowIds: [201], stopBar: null });
    expect((await c.request('hitTest', { x: 300, y: 200 })).window?.id).toBe(201);
    // MuxCode's own overlay, over everything, is.
    const overlay = { id: 301, bundleId: 'app.muxcode', frame: { x: 0, y: 0, w: 1512, h: 982 }, displayId: 1, layer: 1000 };
    const preview = { id: 201, bundleId: 'com.apple.Preview', frame: { x: 120, y: 90, w: 900, h: 640 }, displayId: 1 };
    h.setWorld({ ...TRUSTED, windows: [overlay, preview] });
    expect((await c.request('hitTest', { x: 300, y: 200 })).window?.id).toBe(301);
    await c.request('setOverlays', { windowIds: [301], stopBar: null });
    expect((await c.request('hitTest', { x: 300, y: 200 })).window?.id).toBe(201);
    expect(await c.request('hitTest', { x: -1, y: -1 })).toEqual({ kind: 'offDisplay', displayId: null, window: null, muxcode: false, never: null });
  });

  it('answers elementAt with a label, or null', async () => {
    h.setWorld({ ...TRUSTED, elementLabels: { '300,200': 'Continue' } });
    expect(await c.request('elementAt', { x: 300, y: 200 })).toEqual({ pid: 4102, role: 'AXButton', label: 'Continue' });
    expect(await c.request('elementAt', { x: 300, y: 200, expect: { pid: 4103, bundleId: 'com.apple.Notes' } })).toBeNull();
    expect(await c.request('elementAt', { x: 1400, y: 900 })).toBeNull();
    expect(await c.request('focused', {})).toEqual({ pid: null, bundleId: null, secure: false, secureInput: false });
  });
});

describe("the owner's activity", () => {
  it('sends the first reading and each change while the watch asks for it, and nothing after unwatch', async () => {
    const preview = { bundleId: 'com.apple.Preview', teamId: null, platform: true };
    await c.request('watch', { apps: [preview], maxHz: 10, owner: true });
    await waitFor(() => events.some((e) => e.ev === 'owner'), 'the first owner reading');
    expect(events.find((e) => e.ev === 'owner')?.d).toMatchObject({ active: false, source: 'tap', front: { bundleId: 'com.apple.Preview' } });
    h.setWorld({ ...TRUSTED, owner: { active: true, mouseIdleMs: 40 } });
    await waitFor(() => events.filter((e) => e.ev === 'owner').length === 2, 'the owner turning active');
    expect(events.filter((e) => e.ev === 'owner')[1].d).toMatchObject({ active: true, mouseIdleMs: 40 });
    expect(await c.request('activity', {})).toMatchObject({ active: true, mouseIdleMs: 40, source: 'tap' });
    await c.request('unwatch', {});
    h.setWorld(TRUSTED);
    await new Promise((r) => setTimeout(r, 300));
    expect(events.filter((e) => e.ev === 'owner')).toHaveLength(2);
    // A watch without `owner` sends none.
    await c.request('watch', { apps: [preview], maxHz: 10, owner: false });
    await new Promise((r) => setTimeout(r, 250));
    expect(events.filter((e) => e.ev === 'owner')).toHaveLength(2);
  });
});

describe('the patch', () => {
  const preview = { bundleId: 'com.apple.Preview', teamId: null, platform: true };

  it('hashes the same screen the same, a changed one differently, and never a never-listed app', async () => {
    const a = await c.request('patch', { apps: [preview], at: { x: 300, y: 200 }, size: 96 });
    const b = await c.request('patch', { apps: [preview], at: { x: 300, y: 200 }, size: 96 });
    expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(b.sha256).toBe(a.sha256);
    expect(a).not.toHaveProperty('data');
    h.setWorld({ ...TRUSTED, patchChanges: true });
    const c1 = await c.request('patch', { apps: [preview], at: { x: 300, y: 200 } });
    const c2 = await c.request('patch', { apps: [preview], at: { x: 300, y: 200 } });
    expect(c1.sha256).not.toBe(c2.sha256);
    expect((await refusal(c.request('patch', { apps: [{ bundleId: 'com.apple.Passwords', teamId: null, platform: true }], at: { x: 1, y: 1 } }))).code)
      .toBe('never_app');
    h.setWorld({ tcc: { screenRecording: 'denied', accessibility: 'granted' } });
    expect((await refusal(c.request('patch', { apps: [preview], at: { x: 1, y: 1 } }))).code).toBe('no_screen_recording');
  });
});
