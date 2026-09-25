// The agent browser (ARCHITECTURE §5.19 · §5.19a · §6): Chrome profiles (browser.profiles), their Chrome state (browser.statuses) and the
// installed Chrome (browser.chrome), kept current by `browser.profiles` / `browser.status` events (lib/bootstrap.ts). Every action reports its
// own failure as a notice and resolves undefined / false. The events are the source of truth: main sends a change's event before its reply,
// and a reply can arrive after a newer change's event (a showWindow change replies only once the profile's Chrome has closed), so a reply is
// only applied when no event has changed the profile since the call started.
//
// The in-app browser (§5.19a): each watched session's view (tabs, the viewed tab, follow, prompts), each tab's favicon, and — watched or
// not — each session's activity (B9: its tab count, a browser tool running, a page waiting for the owner). The owner's tab and navigation
// actions go through here; the page's input, clipboard, sizes, frames and cursor never do (BrowserSurface calls api.browser directly).
// Watches are reference counted per session, and released while MuxCode's window is hidden or minimised (HIDDEN_RELEASE_MS): the
// screencast stops, the view and the surfaces stay, and the window's return says the sizes again and watches again.

import { useEffect, useState } from 'react';
import { create } from 'zustand';
import type {
  BrowserActivity, BrowserNavAction, BrowserProfile, BrowserProfilePatch, BrowserProfileStatus, BrowserPromptAnswer, BrowserTab, BrowserView,
  ChromeInstall,
} from '@shared/browser';
import { api, errorMessage } from '../lib/api';
import { useAppStore, type LoadStatus } from './appStore';

export interface BrowserState {
  profiles: BrowserProfile[];
  /** By profile id; a profile without an entry is stopped. */
  statuses: Record<string, BrowserProfileStatus>;
  chrome?: ChromeInstall;
  /** §5.19a: what each watched session's mirror is showing, by conversation id. Frames do NOT come through here (lib/browserFrames.ts). */
  views: Record<string, BrowserView>;
  status: LoadStatus;
  error?: string;
  load(): Promise<void>;
  /** Looks for Google Chrome again (after the user installed or updated it). */
  checkChrome(): Promise<void>;
  applyProfiles(profiles: BrowserProfile[]): void;
  applyStatus(status: BrowserProfileStatus): void;
  create(input: { name: string; color?: string; showWindow?: boolean }): Promise<BrowserProfile | undefined>;
  update(id: string, patch: BrowserProfilePatch): Promise<BrowserProfile | undefined>;
  remove(id: string): Promise<boolean>;
  /** Opens the profile in a normal Chrome window to sign in to sites. */
  openToSignIn(id: string): Promise<boolean>;
  stop(id: string): Promise<boolean>;
  /** Minimises or restores the profile's Chrome window (§5.19). Nothing to do when it is stopped or headless. */
  setWindowVisible(id: string, visible: boolean): Promise<boolean>;
  /**
   * The Browser tab's and dock's "Run hidden" (DESIGN §6.14): Show window off for the profile. Main closes its Chrome at once unless a
   * browser tool runs on it (then it keeps its window until it next starts). False when it failed (a notice says why).
   */
  runHidden(profileId: string): Promise<boolean>;
  /** Profiles whose Run hidden is in flight: the notice keeps its spinner until main has answered (its events came first). */
  hidingWindow: Record<string, true>;
  /** Sessions whose Show window notice the owner dismissed, until MuxCode quits (not stored). */
  windowNoticeDismissed: Record<string, true>;
  dismissWindowNotice(conversationId: string): void;
  applyView(view: BrowserView): void;
  /** B9: by conversation id, only sessions that are not idle (browser.activity; an idle one is deleted). */
  activities: Record<string, BrowserActivity>;
  /** A tab's icon (a data: URL), keyed `${conversationId}:${tabId}`; dropped with the tab. */
  favicons: Record<string, string>;
  /** The address bar's last failure, by conversation id, until the owner edits the address. */
  addressErrors: Record<string, string>;
  applyActivity(activity: BrowserActivity): void;
  applyFavicon(conversationId: string, tabId: string, favicon?: string): void;
  /** Navigates a tab (the address bar, Back, Forward, Reload, Stop). False when it failed; the reason goes to addressErrors. */
  navigate(conversationId: string, tabId: string, action: BrowserNavAction): Promise<boolean>;
  /** Opens an owner's tab (starting the profile's Chrome when needed, B7). Undefined when it failed; the reason goes to addressErrors. */
  openTab(conversationId: string, input?: string): Promise<BrowserTab | undefined>;
  closeTab(conversationId: string, tabId: string): Promise<void>;
  /** Shows a tab (the viewer's, never the agent's) and stops following: at once here, then as main has it. */
  selectTab(conversationId: string, tabId: string): Promise<void>;
  setFollow(conversationId: string, follow: boolean): Promise<void>;
  /** Answers a page's dialog, file chooser or <select>. Silent: a stale answer is a no-op in main. */
  answer(conversationId: string, tabId: string, promptId: string, answer: BrowserPromptAnswer): Promise<void>;
  clearAddressError(conversationId: string): void;
  /**
   * The owner used the page of `tabId` (anything but a pointer move): main stops following and views that tab from the input itself;
   * this shows it at once.
   */
  ownerActed(conversationId: string, tabId: string): void;
  /**
   * Starts / stops the mirror for a session (§5.19a). Every surface showing it calls these as it mounts and unmounts, and they are
   * REFERENCE COUNTED: the Browser tab and the right-panel dock can both be open on one session, and the first to unmount must not stop
   * the other's stream.
   */
  watch(conversationId: string): Promise<void>;
  unwatch(conversationId: string): Promise<void>;
}

const fail = (message: string, err: unknown) => useAppStore.getState().pushNotice({ level: 'error', message, detail: errorMessage(err) });

/** How many surfaces are showing each session's mirror. Module state, not store state: nothing renders from it. */
const watchers = new Map<string, number>();
const stopTimers = new Map<string, ReturnType<typeof setTimeout>>();
/**
 * Moving the mirror between the Browser tab and the right-panel dock unmounts one surface and mounts the other, and React runs the
 * cleanup BEFORE the new effect — so for an instant nothing is watching. Stopping on that instant would tear the screencast down and
 * build it again, and because `watch` and `unwatch` are separate IPC channels the two can even cross, leaving main stopped after the
 * new surface asked it to start. The gap is long enough for a handover and short enough that a closed panel stops promptly.
 */
const STOP_GRACE_MS = 250;

/**
 * The window hidden or minimised (document.visibilityState) this long releases every watch: the screencast stops, so a MuxCode nobody
 * can see costs Chrome and the renderer nothing. The surfaces stay mounted, the view (the tabs, the last frame) stays in the store, and
 * main keeps follow and the viewed tab per conversation, so the window's return watches again and carries on where it was. The grace
 * keeps a quick ⌘Tab away and back from restarting anything.
 */
export const HIDDEN_RELEASE_MS = 2_000;
/** Sessions whose surfaces are still mounted but whose watch was released while the window was hidden. */
const released = new Set<string>();
/** The window has been hidden for longer than HIDDEN_RELEASE_MS: a watch that starts now waits for it to show. */
let suspended = false;
let hiddenTimer: ReturnType<typeof setTimeout> | undefined;
let visibilityHooked = false;
/** Each mounted surface's "say your size again", by session (useSurfaceSize). */
const viewportResends = new Map<string, Set<() => void>>();

/**
 * A surface's way to tell main its size again when a released watch starts again: main forgot the sizes when it let go, and saying
 * them before the watch lays every tab out at the right size before its first frame (one size, never Chrome's own first). Returns the
 * unregister function (the effect cleanup).
 */
export function registerViewportResend(conversationId: string, resend: () => void): () => void {
  let set = viewportResends.get(conversationId);
  if (!set) viewportResends.set(conversationId, (set = new Set()));
  set.add(resend);
  return () => {
    set.delete(resend);
    if (!set.size && viewportResends.get(conversationId) === set) viewportResends.delete(conversationId);
  };
}

const windowHidden = (): boolean => typeof document !== 'undefined' && document.visibilityState === 'hidden';

/** A profile's status (stopped when none is known). */
export function statusOf(statuses: Record<string, BrowserProfileStatus>, profileId: string): BrowserProfileStatus {
  return statuses[profileId] ?? { profileId, state: 'stopped', tabs: 0 };
}

/** The view a surface shows before (or without) main's: no profile, no tabs, following. */
export const fallbackView = (conversationId: string): BrowserView =>
  ({ conversationId, chrome: 'stopped', tabs: [], agentActive: false, follow: true, streaming: false });

const faviconKey = (conversationId: string, tabId: string) => `${conversationId}:${tabId}`;
/** The sessions `browser.activity` touched during each activities() load in flight. */
const activityLoads = new Set<Set<string>>();
const isIdle = (a: BrowserActivity) => a.tabs <= 0 && !a.agentActive && !a.waiting;

export const useBrowserStore = create<BrowserState>()((set, get) => {
  /** Replaces one session's view (optimistically) and returns it, so a reply can tell whether an event has replaced it since. */
  const patchView = (conversationId: string, patch: Partial<BrowserView>): BrowserView | undefined => {
    const current = get().views[conversationId];
    if (!current) return undefined;
    const next = { ...current, ...patch };
    set((s) => ({ views: { ...s.views, [conversationId]: next } }));
    return next;
  };
  const setAddressError = (conversationId: string, err: unknown) =>
    set((s) => ({ addressErrors: { ...s.addressErrors, [conversationId]: errorMessage(err) } }));

  /** Starts (or restarts) main's watch of a session and applies its view; a failure shows the fallback (no notice, see watch). */
  const startWatch = async (conversationId: string) => {
    try {
      get().applyView(await api.browser.watch(conversationId));
    } catch {
      // Not a notice: opening the panel on a session whose Chrome has not started is ordinary, and the panel says so itself.
      get().applyView(fallbackView(conversationId));
    }
  };

  // ---- the window hidden (HIDDEN_RELEASE_MS) ----
  const releaseHidden = () => {
    hiddenTimer = undefined;
    suspended = true;
    for (const conversationId of watchers.keys()) {
      if (released.has(conversationId)) continue;
      released.add(conversationId);
      void api.browser.unwatch(conversationId).catch(() => undefined);
    }
  };
  const onVisibility = () => {
    if (windowHidden()) {
      if (!suspended && hiddenTimer === undefined) hiddenTimer = setTimeout(releaseHidden, HIDDEN_RELEASE_MS);
      return;
    }
    if (hiddenTimer !== undefined) clearTimeout(hiddenTimer);
    hiddenTimer = undefined;
    if (!suspended) return;
    suspended = false;
    for (const conversationId of [...released]) {
      released.delete(conversationId);
      if (!watchers.has(conversationId)) continue;
      // Sizes first (IPC order): main has them before the watch starts, so the tabs are laid out before their first frame.
      for (const resend of viewportResends.get(conversationId) ?? []) resend();
      void startWatch(conversationId);
    }
  };
  const hookVisibility = () => {
    if (visibilityHooked || typeof document === 'undefined') return;
    visibilityHooked = true;
    document.addEventListener('visibilitychange', onVisibility);
    if (windowHidden()) onVisibility();
  };

  return {
    profiles: [],
    statuses: {},
    views: {},
    activities: {},
    favicons: {},
    addressErrors: {},
    hidingWindow: {},
    windowNoticeDismissed: {},
    status: 'idle',

    async load() {
      set({ status: get().profiles.length ? 'ready' : 'loading', error: undefined });
      // B9's activity loads beside the profiles, and its failure is not the section's: the chip just shows no activity until an event.
      // An event that arrives while the list is in flight is newer than the list, so the sessions it touched keep what it said.
      const touched = new Set<string>();
      activityLoads.add(touched);
      void api.browser.activities().then((list) => {
        set((s) => {
          const activities: Record<string, BrowserActivity> = {};
          for (const id of touched) if (s.activities[id]) activities[id] = s.activities[id];
          for (const a of list) if (!touched.has(a.conversationId) && !isIdle(a)) activities[a.conversationId] = a;
          return { activities };
        });
      }).catch(() => undefined).finally(() => activityLoads.delete(touched));
      try {
        const [profiles, statuses, chrome] = await Promise.all([api.browser.profiles(), api.browser.statuses(), api.browser.chrome()]);
        set({ profiles, statuses: Object.fromEntries(statuses.map((s) => [s.profileId, s])), chrome, status: 'ready' });
      } catch (err) {
        set({ status: 'error', error: errorMessage(err) });
      }
    },

    async checkChrome() {
      try {
        set({ chrome: await api.browser.chrome() });
      } catch (err) {
        fail("Couldn't look for Google Chrome", err);
      }
    },

    applyProfiles(profiles) {
      const ids = new Set(profiles.map((p) => p.id));
      const statuses = Object.fromEntries(Object.entries(get().statuses).filter(([id]) => ids.has(id)));
      set({ profiles, statuses, status: 'ready' });
    },

    applyStatus(status) {
      set({ statuses: { ...get().statuses, [status.profileId]: status } });
    },

    async create(input) {
      const listBefore = get().profiles;
      try {
        const profile = await api.browser.createProfile(input);
        if (get().profiles === listBefore) set({ profiles: [...listBefore, profile] });
        return profile;
      } catch (err) {
        fail("Couldn't create the profile", err);
        return undefined;
      }
    },

    async update(id, patch) {
      const before = get().profiles.find((p) => p.id === id);
      try {
        const profile = await api.browser.updateProfile(id, patch);
        // The same object: no event replaced it (an older reply must not undo a newer change, e.g. Show window toggled twice quickly).
        if (before && get().profiles.find((p) => p.id === id) === before) {
          set({ profiles: get().profiles.map((p) => (p.id === id ? profile : p)) });
        }
        return profile;
      } catch (err) {
        fail("Couldn't save the profile", err);
        return undefined;
      }
    },

    async remove(id) {
      try {
        await api.browser.removeProfile(id);
        get().applyProfiles(get().profiles.filter((p) => p.id !== id));
        return true;
      } catch (err) {
        fail("Couldn't delete the profile", err);
        return false;
      }
    },

    async openToSignIn(id) {
      try {
        await api.browser.openProfile(id);
        return true;
      } catch (err) {
        fail("Couldn't open Chrome", err);
        return false;
      }
    },

    async stop(id) {
      try {
        await api.browser.stopProfile(id);
        return true;
      } catch (err) {
        fail("Couldn't close Chrome", err);
        return false;
      }
    },

    async setWindowVisible(id, visible) {
      try {
        await api.browser.setWindowVisible(id, visible);
        return true;
      } catch (err) {
        fail(visible ? "Couldn't show the Chrome window" : "Couldn't hide the Chrome window", err);
        return false;
      }
    },

    async runHidden(profileId) {
      set((s) => ({ hidingWindow: { ...s.hidingWindow, [profileId]: true } }));
      try {
        return !!(await get().update(profileId, { showWindow: false }));   // update shows its own error notice
      } finally {
        set((s) => {
          const hidingWindow = { ...s.hidingWindow };
          delete hidingWindow[profileId];
          return { hidingWindow };
        });
      }
    },

    dismissWindowNotice(conversationId) {
      if (get().windowNoticeDismissed[conversationId]) return;
      set((s) => ({ windowNoticeDismissed: { ...s.windowNoticeDismissed, [conversationId]: true } }));
    },

    applyView(view) {
      set((s) => {
        // Favicons of tabs that are gone go with them.
        const prefix = `${view.conversationId}:`;
        const open = new Set(view.tabs.map((t) => faviconKey(view.conversationId, t.id)));
        let favicons = s.favicons;
        for (const key of Object.keys(favicons)) {
          if (key.startsWith(prefix) && !open.has(key)) {
            if (favicons === s.favicons) favicons = { ...favicons };
            delete favicons[key];
          }
        }
        return { views: { ...s.views, [view.conversationId]: view }, favicons };
      });
    },

    applyActivity(activity) {
      for (const touched of activityLoads) touched.add(activity.conversationId);
      set((s) => {
        const activities = { ...s.activities };
        if (isIdle(activity)) delete activities[activity.conversationId];
        else activities[activity.conversationId] = activity;
        return { activities };
      });
    },

    applyFavicon(conversationId, tabId, favicon) {
      const key = faviconKey(conversationId, tabId);
      if (get().favicons[key] === favicon) return;
      set((s) => {
        const favicons = { ...s.favicons };
        if (favicon && favicon.startsWith('data:image/')) favicons[key] = favicon;
        else delete favicons[key];
        return { favicons };
      });
    },

    async navigate(conversationId, tabId, action) {
      get().clearAddressError(conversationId);
      try {
        await api.browser.navigate(conversationId, tabId, action);
        return true;
      } catch (err) {
        setAddressError(conversationId, err);
        return false;
      }
    },

    async openTab(conversationId, input) {
      get().clearAddressError(conversationId);
      try {
        return await api.browser.openTab(conversationId, input);
      } catch (err) {
        setAddressError(conversationId, err);
        return undefined;
      }
    },

    async closeTab(conversationId, tabId) {
      try {
        await api.browser.closeTab(conversationId, tabId);
      } catch (err) {
        fail("Couldn't close the tab", err);
      }
    },

    async selectTab(conversationId, tabId) {
      const mine = patchView(conversationId, { viewedTabId: tabId, follow: false });
      try {
        const view = await api.browser.selectTab(conversationId, tabId);
        // Main sent its view event before this reply; only a reply that nothing has overtaken is applied.
        if (!mine || get().views[conversationId] === mine) get().applyView(view);
      } catch (err) {
        if (mine && get().views[conversationId] === mine) void api.browser.watch(conversationId).then((v) => get().applyView(v)).catch(() => undefined);
        fail("Couldn't show that tab", err);
      }
    },

    async setFollow(conversationId, follow) {
      const mine = patchView(conversationId, { follow, ...(follow && get().views[conversationId]?.agentTabId ? { viewedTabId: get().views[conversationId]!.agentTabId } : {}) });
      try {
        const view = await api.browser.setFollow(conversationId, follow);
        if (!mine || get().views[conversationId] === mine) get().applyView(view);
      } catch (err) {
        fail(follow ? "Couldn't follow Claude" : "Couldn't stop following Claude", err);
      }
    },

    async answer(conversationId, tabId, promptId, answer) {
      try {
        await api.browser.answer(conversationId, tabId, promptId, answer);
      } catch {
        // A stale or already-answered prompt: the next view says what the page shows now.
      }
    },

    clearAddressError(conversationId) {
      if (!(conversationId in get().addressErrors)) return;
      set((s) => {
        const addressErrors = { ...s.addressErrors };
        delete addressErrors[conversationId];
        return { addressErrors };
      });
    },

    ownerActed(conversationId, tabId) {
      const view = get().views[conversationId];
      if (!view || (!view.follow && view.viewedTabId === tabId)) return;
      patchView(conversationId, { follow: false, viewedTabId: tabId });
    },

    async watch(conversationId) {
      hookVisibility();
      const pending = stopTimers.get(conversationId);
      if (pending !== undefined) {
        clearTimeout(pending);
        stopTimers.delete(conversationId);
      }
      watchers.set(conversationId, (watchers.get(conversationId) ?? 0) + 1);
      if (released.has(conversationId)) return;   // hidden: it starts again, once, when the window shows
      if (suspended) {
        released.add(conversationId);   // a surface that mounts while the window is hidden starts nothing until it shows
        return;
      }
      await startWatch(conversationId);
    },

    async unwatch(conversationId) {
      const left = (watchers.get(conversationId) ?? 1) - 1;
      if (left > 0) {
        watchers.set(conversationId, left);
        return;   // another surface is still showing it
      }
      watchers.delete(conversationId);
      if (stopTimers.has(conversationId)) return;
      stopTimers.set(conversationId, setTimeout(() => {
        stopTimers.delete(conversationId);
        if (watchers.has(conversationId)) return;   // a handover, not a close
        // Released while hidden: main has already let go.
        if (!released.delete(conversationId)) void api.browser.unwatch(conversationId).catch(() => undefined);   // one that failed to stop stops when its Chrome does
        set((s) => {
          const views = { ...s.views };
          delete views[conversationId];
          return { views };
        });
      }, STOP_GRACE_MS));
    },
  };
});

/** One session's in-app browser; a session with no browser surface open has none. */
export function useBrowserView(conversationId: string): BrowserView | undefined {
  return useBrowserStore((s) => s.views[conversationId]);
}

/** B9: one session's use of its agent browser, watched or not; undefined while it is idle. */
export function useBrowserActivity(conversationId: string): BrowserActivity | undefined {
  return useBrowserStore((s) => s.activities[conversationId]);
}

/** A tab's favicon (a data:image URL), or undefined for the globe. */
export function useFavicon(conversationId: string, tabId: string): string | undefined {
  return useBrowserStore((s) => s.favicons[faviconKey(conversationId, tabId)]);
}

/** B9: how long "Claude is using it" stays lit after a browser tool ends, so back-to-back tools read as one stretch, not a flicker. */
export const AGENT_ACTIVE_LINGER_MS = 600;

export interface BrowserPresence {
  /** The session's own open tabs (the agent's and the owner's). */
  tabs: number;
  /** A browser tool runs now, or ran within AGENT_ACTIVE_LINGER_MS. */
  live: boolean;
  /** A page waits for the owner (a dialog or file chooser from their own action). */
  waiting: boolean;
  tool?: string;
  url?: string;
}

/**
 * B9: a session's use of its agent browser for the toolbar (the Browser chip and the Browser tab's dot), from `browser.activity` — so it
 * is there whenever the session is on screen, not only while its browser is watched.
 */
export function useBrowserPresence(conversationId: string): BrowserPresence {
  const activity = useBrowserActivity(conversationId);
  const active = !!activity?.agentActive;
  const [lingering, setLingering] = useState(false);
  const [lastTool, setLastTool] = useState<string>();
  useEffect(() => {
    if (active) {
      setLingering(true);
      setLastTool(activity?.agentTool);
      return;
    }
    const timer = setTimeout(() => setLingering(false), AGENT_ACTIVE_LINGER_MS);
    return () => clearTimeout(timer);
  }, [active, activity?.agentTool]);
  const live = active || lingering;
  return {
    tabs: activity?.tabs ?? 0,
    live,
    waiting: !!activity?.waiting,
    tool: live ? (activity?.agentTool ?? lastTool) : undefined,
    url: activity?.agentUrl,
  };
}
