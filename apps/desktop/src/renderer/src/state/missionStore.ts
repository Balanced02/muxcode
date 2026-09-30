// Mission Control inbox state (DESIGN §6.8 Inbox) that outlives the view: the selected session (in memory: toggling to the board or
// ⌘O away and back keeps it), the "Cleared today" log and the dismissed errors (localStorage, per-run preference only: a storage
// failure never breaks the inbox), the live-region announcement, and the last decision made here (so a request that vanished can be
// told apart: answered here, or elsewhere — the phone, the CLI, another window).

import { create } from 'zustand';
import { appendCleared, parseClearedLog, todayEntries, type ClearedEntry } from '@shared/inbox/cleared';

export const CLEARED_KEY = 'muxcode.mission.cleared.v1';
export const DISMISSED_ERRORS_KEY = 'muxcode.mission.dismissedErrors.v1';
/** Dismissed error keys kept (oldest dropped): a key only matters while that exact failure is the session's latest. */
export const DISMISSED_CAP = 100;

export interface LastDecision {
  conversationId: string;
  requestId?: string;
  at: number;
}

export interface MissionStoreState {
  selectedId?: string;
  /** Bumped on every selection the owner makes (j / k / click): a pending auto-advance never overrides one. */
  selectionVersion: number;
  select(id: string | undefined, o?: { byUser?: boolean }): void;

  /** Today's decisions made in the inbox, newest first. */
  cleared: ClearedEntry[];
  recordCleared(e: Omit<ClearedEntry, 'id' | 'at'>, now?: number): void;

  dismissedErrors: string[];
  dismissError(key: string): void;

  announcement: { text: string; seq: number } | null;
  announce(text: string): void;

  lastDecision?: LastDecision;
  setLastDecision(d: LastDecision | undefined): void;

  /** Re-read the persisted log and dismissals (the view does on mount, and every window when another one writes them: `storage`). */
  hydrate(now?: number): void;
}

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* per-run preference only */
  }
}

function readDismissed(): string[] {
  const raw = readStorage(DISMISSED_ERRORS_KEY);
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(-DISMISSED_CAP) : [];
  } catch {
    return [];
  }
}

let clearedSeq = 0;

export const useMissionStore = create<MissionStoreState>()((set, get) => ({
  selectedId: undefined,
  selectionVersion: 0,
  select(id, o) {
    if (o?.byUser) set({ selectedId: id, selectionVersion: get().selectionVersion + 1 });
    else if (get().selectedId !== id) set({ selectedId: id });
  },

  cleared: typeof window === 'undefined' ? [] : parseClearedLog(readStorage(CLEARED_KEY), Date.now()),
  recordCleared(e, now = Date.now()) {
    clearedSeq += 1;
    const entry: ClearedEntry = { ...e, id: `clr-${now.toString(36)}-${clearedSeq}`, at: now };
    const cleared = appendCleared(todayEntries(get().cleared, now), entry, now);
    set({ cleared });
    writeStorage(CLEARED_KEY, cleared);
  },

  dismissedErrors: typeof window === 'undefined' ? [] : readDismissed(),
  dismissError(key) {
    if (get().dismissedErrors.includes(key)) return;
    const dismissedErrors = [...get().dismissedErrors, key].slice(-DISMISSED_CAP);
    set({ dismissedErrors });
    writeStorage(DISMISSED_ERRORS_KEY, dismissedErrors);
  },

  announcement: null,
  announce(text) {
    set({ announcement: { text, seq: (get().announcement?.seq ?? 0) + 1 } });
  },

  lastDecision: undefined,
  setLastDecision(d) {
    set({ lastDecision: d });
  },

  hydrate(now = Date.now()) {
    set({ cleared: parseClearedLog(readStorage(CLEARED_KEY), now), dismissedErrors: readDismissed() });
  },
}));

// Another window wrote the log or the dismissals (the main window's Inbox dismissing an error, say): every other window reads them again
// at once (the `storage` event reaches every other window of the app, never the one that wrote), so a session window's "N need you"
// pill (DESIGN §6.20) never keeps counting an error dismissed elsewhere. `key` null: the storage was cleared.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key === null || e.key === CLEARED_KEY || e.key === DISMISSED_ERRORS_KEY) useMissionStore.getState().hydrate();
  });
}
