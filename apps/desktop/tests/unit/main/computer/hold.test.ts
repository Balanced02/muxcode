// The owner-activity rail (ARCHITECTURE §5.21, plan §5.3 step 8; 2 s idle before a held action, at most 30 s held): with fake timers
// and a scripted owner. Idle → act at once; active → held (paused), then after 2 s of idle checked again — windows, front app, the patch
// — before it goes; still active after 30 s → not done; Stop during the hold → it ends at once; a restart of the helper → nothing replayed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HOLD_POLL_MS, MAX_HOLD_MS, OWNER_IDLE_MS, PATCH_PT, abortableSleep, holdForOwner, ownerActive, type HoldDeps,
} from '../../../../src/main/computer/hold';
import type { ShotChange } from '../../../../src/main/computer/geometry';
import type { HelperOwnerActivity } from '../../../../src/main/computer/wire';

const NOTES = { bundleId: 'com.apple.Notes', name: 'Notes' };
const active = (front = NOTES): HelperOwnerActivity => ({ active: true, mouseIdleMs: 100, keyIdleMs: 60_000, front, source: 'tap' });
const idle = (front = NOTES): HelperOwnerActivity => ({ active: false, mouseIdleMs: 5_000, keyIdleMs: 60_000, front, source: 'tap' });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** A scripted world: `owner(t)` is what `activity` reads t ms after the hold began; patches and frames as the test sets them. */
function world(o: { owner: (t: number) => HelperOwnerActivity; patches?: string[]; frames?: ShotChange; epoch?: () => number }) {
  const start = Date.now();
  const calls = { activity: 0, patch: 0, frames: 0, paused: [] as (HelperOwnerActivity['front'])[] };
  const controller = new AbortController();
  const patches = [...(o.patches ?? ['p1', 'p1'])];
  const epoch0 = o.epoch?.() ?? 0;
  const deps: HoldDeps = {
    signal: controller.signal,
    now: () => Date.now(),
    sleep: abortableSleep,
    activity: async () => {
      calls.activity += 1;
      return o.owner(Date.now() - start);
    },
    patch: async () => {
      calls.patch += 1;
      return patches.shift() ?? 'p-end';
    },
    framesChanged: async () => {
      calls.frames += 1;
      return o.frames;
    },
    sameHelper: () => (o.epoch?.() ?? 0) === epoch0,
    paused: (front) => void calls.paused.push(front),
  };
  return { deps, calls, controller };
}

describe('ownerActive', () => {
  it('reads the helper’s flag and its idle times against 2 s', () => {
    expect(OWNER_IDLE_MS).toBe(2_000);
    expect(ownerActive({ active: true, mouseIdleMs: 60_000, keyIdleMs: 60_000 })).toBe(true);
    expect(ownerActive({ active: false, mouseIdleMs: 1_999, keyIdleMs: 60_000 })).toBe(true);
    expect(ownerActive({ active: false, mouseIdleMs: 60_000, keyIdleMs: 300 })).toBe(true);
    expect(ownerActive({ active: false, mouseIdleMs: 2_000, keyIdleMs: 2_000 })).toBe(false);
    expect(ownerActive({ active: false, mouseIdleMs: Number.NaN, keyIdleMs: 5_000 })).toBe(false);
  });
});

describe('holdForOwner', () => {
  it('an idle owner: act at once, no hold, no patch', async () => {
    const w = world({ owner: () => idle() });
    await expect(holdForOwner(w.deps)).resolves.toEqual({ kind: 'clear' });
    expect(w.calls).toMatchObject({ activity: 1, patch: 0, frames: 0, paused: [] });
  });

  it('an active owner: held (paused, with what they use), then 2 s of idle, checked again, and it goes', async () => {
    const w = world({ owner: (t) => (t < 5_000 ? active() : idle()) });
    const done = holdForOwner(w.deps);
    await vi.advanceTimersByTimeAsync(4_900);
    expect(w.calls.paused).toEqual([NOTES]);
    expect(w.calls.patch).toBe(1);             // the patch when the hold began
    let settled = false;
    void done.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(400);
    await expect(done).resolves.toMatchObject({ kind: 'resumed' });
    expect(w.calls.patch).toBe(2);             // and again before it goes
    expect(w.calls.frames).toBe(1);
    // It asked about every HOLD_POLL_MS while it waited, no more.
    expect(w.calls.activity).toBeLessThanOrEqual(2 + Math.ceil(5_300 / HOLD_POLL_MS));
  });

  it('the pixels around the target changed while it waited: not done', async () => {
    const w = world({ owner: (t) => (t < 1_000 ? active() : idle()), patches: ['before', 'after'] });
    const done = holdForOwner(w.deps);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(done).resolves.toMatchObject({ kind: 'changed', what: 'patch' });
  });

  it('a window of the picture moved while it waited: not done (before the patch is even taken again), and which one is carried', async () => {
    const moved: ShotChange = { kind: 'moved', bundleId: 'com.apple.TextEdit', size: { w: 180, h: 24 }, layer: 101, atPoint: true };
    const w = world({ owner: (t) => (t < 1_000 ? active() : idle()), frames: moved });
    const done = holdForOwner(w.deps);
    await vi.advanceTimersByTimeAsync(2_000);
    // The review of ARCHITECTURE §9.47: the owner's log names the window (it said only "the windows changed").
    await expect(done).resolves.toEqual({ kind: 'changed', what: 'windows', heldMs: expect.any(Number), shot: moved });
    expect(w.calls.patch).toBe(1);
  });

  it('the owner switched apps while it waited: not done', async () => {
    const w = world({ owner: (t) => (t < 1_000 ? active() : idle({ bundleId: 'com.apple.Safari', name: 'Safari' })) });
    const done = holdForOwner(w.deps);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(done).resolves.toMatchObject({ kind: 'changed', what: 'front' });
  });

  it('the owner used the app acted on while it waited — in front at any reading, even with the same app at both ends: not done (finding 10)', async () => {
    const PREVIEW = { bundleId: 'com.apple.Preview', name: 'Preview' };
    // Notes → Preview → Notes, then idle: the two ends agree, the reading in between does not.
    const w = world({ owner: (t) => (t < 500 ? active() : t < 1_000 ? active(PREVIEW) : t < 1_500 ? active() : idle()) });
    const done = holdForOwner({ ...w.deps, target: 'com.apple.preview' });
    await vi.advanceTimersByTimeAsync(4_000);
    await expect(done).resolves.toMatchObject({ kind: 'changed', what: 'target' });
    expect(w.calls.patch).toBe(1);   // before the patch is taken again
    // The target in front all along: the owner's keys and clicks went to it.
    const all = world({ owner: (t) => (t < 500 ? active(PREVIEW) : idle(PREVIEW)) });
    const along = holdForOwner({ ...all.deps, target: 'com.apple.Preview' });
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(along).resolves.toMatchObject({ kind: 'changed', what: 'target' });
    // Another app throughout: it goes. So does one with no target named (the rule is the caller's to ask for).
    const other = world({ owner: (t) => (t < 500 ? active() : idle()) });
    const goes = holdForOwner({ ...other.deps, target: 'com.apple.Preview' });
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(goes).resolves.toMatchObject({ kind: 'resumed' });
  });

  it('the pointer resting on the Stop pill alone is not using the app in front: it holds, and then the action goes', async () => {
    const PREVIEW = { bundleId: 'com.apple.Preview', name: 'Preview' };
    const onStop = { ...idle(PREVIEW), active: true, pointerOnStop: true };
    const w = world({ owner: (t) => (t < 1_000 ? onStop : idle(PREVIEW)) });
    const done = holdForOwner({ ...w.deps, target: 'com.apple.Preview' });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(w.calls.paused).toEqual([PREVIEW]);
    await expect(done).resolves.toMatchObject({ kind: 'resumed' });
  });

  it('with no picture (a menu choice), the app’s own windows are held to themselves: changed, not done; the same, it goes', async () => {
    const shots = ['[[201,"Report.pdf"]]', '[[201,"Other.pdf"]]'];
    const w = world({ owner: (t) => (t < 500 ? active() : idle()) });
    const done = holdForOwner({ ...w.deps, appWindows: async () => shots.shift() ?? 'end' });
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(done).resolves.toMatchObject({ kind: 'changed', what: 'windows' });
    const same = world({ owner: (t) => (t < 500 ? active() : idle()) });
    const goes = holdForOwner({ ...same.deps, appWindows: async () => '[[201,"Report.pdf"]]' });
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(goes).resolves.toMatchObject({ kind: 'resumed' });
  });

  it('still active after 30 s: not done, and it asked no more', async () => {
    expect(MAX_HOLD_MS).toBe(30_000);
    const w = world({ owner: () => active() });
    const done = holdForOwner(w.deps);
    await vi.advanceTimersByTimeAsync(29_000);
    let settled = false;
    void done.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(done).resolves.toMatchObject({ kind: 'stillActive', heldMs: 30_000 });
    const asked = w.calls.activity;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(w.calls.activity).toBe(asked);
    expect(w.calls.patch).toBe(1);             // never checked again: nothing goes
  });

  it('Stop during the hold ends it at once (the call answers STOPPED)', async () => {
    const w = world({ owner: () => active() });
    const done = holdForOwner(w.deps);
    const caught = done.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(3_000);
    w.controller.abort(new Error('stopped'));
    await vi.advanceTimersByTimeAsync(0);
    expect(await caught).toMatchObject({ message: 'stopped' });
    const asked = w.calls.activity;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(w.calls.activity).toBe(asked);
  });

  it('the helper restarted during the hold: not done, nothing replayed', async () => {
    let epoch = 1;
    const w = world({ owner: () => active(), epoch: () => epoch });
    const done = holdForOwner(w.deps);
    await vi.advanceTimersByTimeAsync(1_000);
    const asked = w.calls.activity;
    epoch = 2;
    await vi.advanceTimersByTimeAsync(HOLD_POLL_MS);
    await expect(done).resolves.toEqual({ kind: 'restarted' });
    expect(w.calls.patch).toBe(1);
    expect(w.calls.activity).toBe(asked);   // the new helper is not even asked about the owner
  });

  it('a helper request that fails because the helper went away is a restart; one that fails with the same helper is thrown', async () => {
    let epoch = 1;
    const w = world({ owner: () => active(), epoch: () => epoch });
    w.deps.patch = async () => {
      epoch = 2;
      throw new Error('restarted');
    };
    await expect(holdForOwner(w.deps)).resolves.toEqual({ kind: 'restarted' });
    const same = world({ owner: () => active() });
    same.deps.patch = async () => {
      throw new Error('no_screen_recording');
    };
    await expect(holdForOwner(same.deps)).rejects.toThrow('no_screen_recording');
  });

  it('is shortened by its timing (the integration tests use it) and patches a 96 pt square', async () => {
    expect(PATCH_PT).toBe(96);
    const w = world({ owner: () => active() });
    const done = holdForOwner({ ...w.deps, timing: { maxHoldMs: 600, pollMs: 100 } });
    await vi.advanceTimersByTimeAsync(700);
    await expect(done).resolves.toMatchObject({ kind: 'stillActive' });
  });
});
