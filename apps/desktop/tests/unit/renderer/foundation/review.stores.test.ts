// @vitest-environment jsdom
// Adversarial review (renderer-foundation): out-of-order responses and partial answers in the stores.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountUsageState, AppSettings, RankedCandidate } from '@shared/models';
import { api } from '../../../../src/renderer/src/lib/api';
import { applyEventToStores } from '../../../../src/renderer/src/lib/bootstrap';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

const state = (accountId: string, fiveHour: number): AccountUsageState => ({
  accountId, probing: false,
  snapshot: { accountId, observedAt: 1, source: 'probe', windows: [{ key: 'five_hour', label: '5-hour', usedPct: fiveHour, resetsAt: null }] },
});
const candidate = (accountId: string): RankedCandidate => ({ accountId, eligible: true, score: 1, reason: accountId } as unknown as RankedCandidate);

beforeEach(() => {
  useUsageStore.setState({ states: {}, ranks: {}, status: 'idle', refreshing: false, error: undefined });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('usageStore', () => {
  it('refresh(id) merges a one-account answer; refresh() replaces', async () => {
    useUsageStore.getState().applyStates([state('a', 10), state('b', 20)]);
    vi.spyOn(api.usage, 'refresh').mockResolvedValueOnce([state('b', 55)]);
    await useUsageStore.getState().refresh('b');
    expect(Object.fromEntries(Object.entries(useUsageStore.getState().states).map(([k, v]) => [k, v.snapshot?.windows[0]?.usedPct]))).toEqual({ a: 10, b: 55 });

    vi.spyOn(api.usage, 'refresh').mockResolvedValueOnce([state('b', 60)]);
    await useUsageStore.getState().refresh();
    expect(Object.keys(useUsageStore.getState().states)).toEqual(['b']);
    expect(useUsageStore.getState().refreshing).toBe(false);
  });

  it('keeps the old states and records the error when a refresh fails', async () => {
    useUsageStore.getState().applyStates([state('a', 10)]);
    vi.spyOn(api.usage, 'refresh').mockRejectedValueOnce(new Error("Error invoking remote method 'usage:refresh': Error: probe timed out"));
    await useUsageStore.getState().refresh('a');
    expect(useUsageStore.getState().error).toBe('probe timed out');
    expect(useUsageStore.getState().states.a).toBeDefined();
    expect(useUsageStore.getState().refreshing).toBe(false);
  });

  it('dedupes concurrent rankFor calls and never caches a superseded (forced) answer', async () => {
    const first = deferred<RankedCandidate[]>();
    const second = deferred<RankedCandidate[]>();
    const spy = vi.spyOn(api.usage, 'rankFor').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const store = useUsageStore.getState();
    const p1 = store.rankFor('c1');
    const p1b = store.rankFor('c1');
    expect(spy).toHaveBeenCalledTimes(1);         // deduped while in flight
    const p2 = store.rankFor('c1', { force: true });
    expect(spy).toHaveBeenCalledTimes(2);

    second.resolve([candidate('new')]);
    await p2;
    first.resolve([candidate('old')]);            // the older request answers last
    expect((await p1)[0]?.accountId).toBe('old');  // its callers still get their own answer
    expect((await p1b)[0]?.accountId).toBe('old');
    expect(useUsageStore.getState().ranks.c1?.candidates[0]?.accountId).toBe('new');

    // a later non-forced call is served from the cache
    expect((await useUsageStore.getState().rankFor('c1'))[0]?.accountId).toBe('new');
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('does not cache a rankFor answer requested before usage.changed', async () => {
    const pending = deferred<RankedCandidate[]>();
    vi.spyOn(api.usage, 'rankFor').mockReturnValueOnce(pending.promise).mockResolvedValueOnce([candidate('fresh')]);
    const p = useUsageStore.getState().rankFor('c2');
    applyEventToStores({ type: 'usage.changed', states: [state('a', 99)] });
    pending.resolve([candidate('stale')]);
    await p;
    expect(useUsageStore.getState().ranks.c2).toBeUndefined();
    expect((await useUsageStore.getState().rankFor('c2'))[0]?.accountId).toBe('fresh');
  });

  it('a failed rankFor rejects, is not cached, and the next call retries', async () => {
    const spy = vi.spyOn(api.usage, 'rankFor').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([candidate('ok')]);
    await expect(useUsageStore.getState().rankFor('c3')).rejects.toThrow('offline');
    expect(useUsageStore.getState().ranks.c3).toBeUndefined();
    expect((await useUsageStore.getState().rankFor('c3'))[0]?.accountId).toBe('ok');
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe('appStore.updateSettings ordering', () => {
  const base = { theme: 'dark', rightPanelOpen: true, onboardingComplete: true } as AppSettings;

  beforeEach(() => {
    useAppStore.setState({ settings: base, appInfo: undefined, themeOverride: undefined, systemTheme: 'dark', notices: [] });
  });

  it('an older response arriving after a newer optimistic patch does not overwrite it', async () => {
    const older = deferred<AppSettings>();
    const newer = deferred<AppSettings>();
    vi.spyOn(api.app, 'updateSettings').mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const store = useAppStore.getState();
    const a = store.updateSettings({ rightPanelOpen: false });
    const b = store.updateSettings({ theme: 'light' });
    expect(useAppStore.getState().settings).toMatchObject({ rightPanelOpen: false, theme: 'light' });
    expect(useAppStore.getState().theme).toBe('light');
    newer.resolve({ ...base, rightPanelOpen: false, theme: 'light' });
    await b;
    older.resolve({ ...base, rightPanelOpen: false });   // stale snapshot without the theme change
    await a;
    expect(useAppStore.getState().settings).toMatchObject({ rightPanelOpen: false, theme: 'light' });
    expect(useAppStore.getState().theme).toBe('light');
  });

  it('a failure rolls back only when nothing newer was requested, and always shows a notice', async () => {
    const older = deferred<AppSettings>();
    const newer = deferred<AppSettings>();
    vi.spyOn(api.app, 'updateSettings').mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const store = useAppStore.getState();
    const a = store.updateSettings({ rightPanelOpen: false });
    const b = store.updateSettings({ theme: 'light' });
    older.reject(new Error('disk full'));
    expect(await a).toBeUndefined();
    expect(useAppStore.getState().settings?.theme).toBe('light');   // the newer optimistic patch survives
    expect(useAppStore.getState().notices.at(-1)).toMatchObject({ level: 'error', message: "Couldn't save settings", detail: 'disk full' });
    newer.reject(new Error('disk full'));
    await b;
    expect(useAppStore.getState().settings).toMatchObject({ rightPanelOpen: false, theme: 'dark' });   // back to the state before the newest call
  });

  it('settings changed in another window apply at once, the theme included (settings.changed, ARCHITECTURE §5.10)', () => {
    useAppStore.setState({ appInfo: { settings: base } as never });
    applyEventToStores({ type: 'settings.changed', settings: { ...base, theme: 'light', uiScale: 1.2 } });
    expect(useAppStore.getState().settings).toMatchObject({ theme: 'light', uiScale: 1.2 });
    expect(useAppStore.getState().appInfo?.settings).toMatchObject({ theme: 'light', uiScale: 1.2 });
    expect(useAppStore.getState().theme).toBe('light');
  });

  it("an event from before this window's patch landed never undoes the patch on screen, and the answer then settles it", async () => {
    const first = deferred<AppSettings>();
    const second = deferred<AppSettings>();
    vi.spyOn(api.app, 'updateSettings').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const store = useAppStore.getState();
    // ⌘+ held: two steps in flight. Main's event for the first arrives while the second is still unanswered, with another window's
    // theme change in it.
    const a = store.updateSettings({ uiScale: 1.1 });
    const b = store.updateSettings({ uiScale: 1.2 });
    applyEventToStores({ type: 'settings.changed', settings: { ...base, theme: 'light', uiScale: 1.1 } });
    expect(useAppStore.getState().settings).toMatchObject({ theme: 'light', uiScale: 1.2 });
    expect(useAppStore.getState().theme).toBe('light');
    first.resolve({ ...base, theme: 'light', uiScale: 1.1 });
    await a;
    applyEventToStores({ type: 'settings.changed', settings: { ...base, theme: 'light', uiScale: 1.1 } });   // a late copy
    expect(useAppStore.getState().settings?.uiScale).toBe(1.2);
    second.resolve({ ...base, theme: 'light', uiScale: 1.2 });
    await b;
    // Nothing of ours is in flight any more: an event is taken as it is.
    applyEventToStores({ type: 'settings.changed', settings: { ...base, theme: 'dark', uiScale: 1.2 } });
    expect(useAppStore.getState().settings).toMatchObject({ theme: 'dark', uiScale: 1.2 });
  });

  it('a page that loads while another window changes a setting keeps the change', async () => {
    const info = deferred<Awaited<ReturnType<typeof api.app.getInfo>>>();
    vi.spyOn(api.app, 'getInfo').mockReturnValueOnce(info.promise);
    useAppStore.setState({ settings: undefined });
    const loading = useAppStore.getState().load();
    applyEventToStores({ type: 'settings.changed', settings: { ...base, theme: 'light' } });
    info.resolve({ settings: base } as never);   // read before the change
    await loading;
    expect(useAppStore.getState()).toMatchObject({ status: 'ready', theme: 'light', settings: { theme: 'light' }, appInfo: { settings: { theme: 'light' } } });
    // With no event on the way, the page takes what getInfo read.
    vi.spyOn(api.app, 'getInfo').mockResolvedValueOnce({ settings: { ...base, theme: 'dark' } } as never);
    await useAppStore.getState().load();
    expect(useAppStore.getState().settings?.theme).toBe('dark');
  });

  it('?theme= override beats settings; system preference applies only for "system"', () => {
    const s = useAppStore.getState();
    s.setThemeOverride('light');
    expect(useAppStore.getState().theme).toBe('light');
    s.setThemeOverride(undefined);
    expect(useAppStore.getState().theme).toBe('dark');
    useAppStore.setState({ settings: { ...base, theme: 'system' } });
    s.setSystemTheme('light');
    expect(useAppStore.getState().theme).toBe('light');
  });

  it('error notices are sticky; info notices auto-dismiss; at most five are kept', () => {
    vi.useFakeTimers();
    try {
      const s = useAppStore.getState();
      const err = s.pushNotice({ level: 'error', message: 'sticky' });
      s.pushNotice({ level: 'info', message: 'fleeting' });
      vi.advanceTimersByTime(60_000);
      expect(useAppStore.getState().notices.map((n) => n.id)).toEqual([err]);
      for (let i = 0; i < 8; i++) s.pushNotice({ level: 'error', message: `e${i}` });
      expect(useAppStore.getState().notices).toHaveLength(5);
      expect(useAppStore.getState().notices.at(-1)?.message).toBe('e7');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('projectsStore edge cases', () => {
  it('ignores conversation.updated for unknown sessions and drops archived ones', () => {
    const conv = { id: 'x1', projectId: 'p1', title: 'A', updatedAt: 1 } as never;
    useProjectsStore.setState({ summaries: [{ conversation: conv, status: 'idle', accountId: 'a' } as never] });
    applyEventToStores({ type: 'conversation.updated', conversation: { id: 'nope', projectId: 'p1' } as never });
    expect(useProjectsStore.getState().summaries).toHaveLength(1);
    applyEventToStores({ type: 'conversation.updated', conversation: { ...(conv as object), archived: true } as never });
    expect(useProjectsStore.getState().summaries).toHaveLength(0);
  });

  it('keeps the activity feed newest-first, deduped and capped', () => {
    useProjectsStore.setState({ activity: [] });
    for (let i = 0; i < 60; i++) applyEventToStores({ type: 'activity.added', entry: { id: `e${i}`, ts: i, kind: 'committed', text: `c${i}` } });
    applyEventToStores({ type: 'activity.added', entry: { id: 'late', ts: -5, kind: 'committed', text: 'older' } });
    const feed = useProjectsStore.getState().activity;
    expect(feed).toHaveLength(50);
    expect(feed[0]?.id).toBe('e59');
    expect(feed.some((a) => a.id === 'late')).toBe(false);
  });

  it('resolves the selected project once summaries arrive after the route', async () => {
    useProjectsStore.setState({ summaries: [], selectedProjectId: undefined, selectedConversationId: undefined });
    useProjectsStore.getState().select({ conversationId: 'x2' });
    expect(useProjectsStore.getState().selectedProjectId).toBeUndefined();
    applyEventToStores({ type: 'summaries.changed', summaries: [{ conversation: { id: 'x2', projectId: 'p9', updatedAt: 1 }, status: 'idle', accountId: 'a' } as never] });
    await flush();
    expect(useProjectsStore.getState().selectedProjectId).toBe('p9');
  });
});
