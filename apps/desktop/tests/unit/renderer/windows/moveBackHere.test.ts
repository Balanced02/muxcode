// @vitest-environment jsdom
// [Move back here] on a session whose window asks about unsaved edits (DESIGN §6.20, ARCHITECTURE §6 moveBackHere): the main window says
// so once per session, however often the owner clicks while the question is open, and what watches for the session's return ends with
// the notice — back, timed out, closed or pushed out — so a Cancel in the other window leaves nothing behind here. Placeholder data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../../../src/renderer/src/lib/api';
import { MOVE_BACK_ASKS_NOTICE_MS, moveBackHere } from '../../../../src/renderer/src/lib/sessionWindows';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { resetWindowsStoreForTests, useWindowsStore } from '../../../../src/renderer/src/state/windowsStore';

const OUT = 'conv-harbor-out';
const OTHER = 'conv-tempo-out';
const asking = () => useAppStore.getState().notices.filter((n) => /has unsaved edits in its window/.test(n.message));

/** Listeners this test's stores gained and have not dropped (the stores' own subscribe, counted). */
function countListeners() {
  let live = 0;
  for (const store of [useWindowsStore, useAppStore] as const) {
    const subscribe = store.subscribe.bind(store);
    vi.spyOn(store, 'subscribe').mockImplementation(((listener: never) => {
      const off = subscribe(listener);
      live++;
      let done = false;
      return () => {
        if (!done) live--;
        done = true;
        off();
      };
    }) as never);
  }
  return () => live;
}

beforeEach(() => {
  vi.useFakeTimers();
  resetWindowsStoreForTests();
  useWindowsStore.getState().apply({ popped: [OUT, OTHER], handover: [] });
  useAppStore.setState({ notices: [] });
});
afterEach(() => {
  useWindowsStore.getState().apply({ popped: [], handover: [] });   // ends whatever a failed case left watching
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('moveBackHere when the window asks about unsaved edits', () => {
  it('shows one notice per session however often it is clicked, each click a fresh one, and one watch', async () => {
    vi.spyOn(api.windows, 'dock').mockResolvedValue({ refused: true });
    const listeners = countListeners();
    await moveBackHere(OUT);
    const first = asking()[0]!.id;
    await moveBackHere(OUT);
    await moveBackHere(OUT);
    expect(asking()).toHaveLength(1);
    expect(asking()[0]!.id).not.toBe(first);   // the latest click's, with its full time
    expect(listeners()).toBe(2);               // one watch: the session's return and the notice's own end
    await moveBackHere(OTHER);                 // another session has its own
    expect(asking()).toHaveLength(2);
    expect(listeners()).toBe(4);
    useWindowsStore.getState().apply({ popped: [OTHER], handover: [] });   // OUT is back: its notice and its watch go
    expect(asking().map((n) => n.message)).toEqual(['That session has unsaved edits in its window']);
    expect(listeners()).toBe(2);
  });

  it('a notice that times out, or that the owner closes, takes its watch with it (Cancel there: the session stays out)', async () => {
    vi.spyOn(api.windows, 'dock').mockResolvedValue({ refused: true });
    const listeners = countListeners();
    await moveBackHere(OUT);
    expect(listeners()).toBe(2);
    vi.advanceTimersByTime(MOVE_BACK_ASKS_NOTICE_MS);
    expect(asking()).toEqual([]);
    expect(listeners()).toBe(0);
    await moveBackHere(OUT);
    useAppStore.getState().dismissNotice(asking()[0]!.id);
    expect(listeners()).toBe(0);
    // Pushed out by five newer notices: the same.
    await moveBackHere(OUT);
    for (let i = 0; i < 5; i++) useAppStore.getState().pushNotice({ level: 'info', message: `Other ${i}` });
    expect(asking()).toEqual([]);
    expect(listeners()).toBe(0);
    // The session coming back later touches nothing.
    useWindowsStore.getState().apply({ popped: [OTHER], handover: [] });
    expect(useAppStore.getState().notices).toHaveLength(5);
  });

  it('says nothing when the session is back by the time the answer comes, nor when the window simply closed', async () => {
    const listeners = countListeners();
    let answer!: (a: { refused?: true }) => void;
    vi.spyOn(api.windows, 'dock').mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const asked = moveBackHere(OUT);
    useWindowsStore.getState().apply({ popped: [OTHER], handover: [] });
    answer({ refused: true });
    await asked;
    expect(asking()).toEqual([]);
    expect(listeners()).toBe(0);
    vi.spyOn(api.windows, 'dock').mockResolvedValue({});
    await moveBackHere(OTHER);
    expect(asking()).toEqual([]);
    expect(listeners()).toBe(0);
  });
});
