// Computer control's app-wide state (ARCHITECTURE §5.21, plan §6.5): the helper, its two permissions, MuxCode's own grants, the fuses and
// the lock holder — `computer.getState()` once, then every `computer.state` event. Like Settings › Remote, the event is the source of
// truth: an action calls main and shows what main answers, never a guess, because "Screen Recording: granted" is a claim about macOS.
//
// Also the icon cache: `computer.icons` answers data URLs for bundle ids, fetched once per id and batched per tick.

import { useEffect } from 'react';
import { create } from 'zustand';
import type { ComputerState } from '@shared/computer';
import { api, errorMessage } from '../lib/api';
import { useAppStore, type LoadStatus } from './appStore';

export type ComputerBusy = 'start' | 'install' | 'remove' | 'restart' | 'screenRecording' | 'accessibility' | 'stop';

export interface ComputerStoreState {
  state?: ComputerState;
  status: LoadStatus;
  error?: string;
  busy: Partial<Record<ComputerBusy, boolean>>;
  /** bundle id → data URL (or '' when main has no icon for it). */
  icons: Record<string, string>;
  load(): Promise<void>;
  /** Load once (a no-op when loading or loaded). */
  ensure(): void;
  /** Apply a `computer.state` event. */
  apply(state: ComputerState): void;
  startHelper(): Promise<boolean>;
  /** Setup step 1: install the helper in ~/Applications (main verifies it), then start it. */
  installHelper(): Promise<boolean>;
  /** Settings: quit the helper, clear the permissions macOS gave it, move it to the Trash; computer control goes off and not set up. */
  removeHelper(): Promise<boolean>;
  restartHelper(): Promise<boolean>;
  requestPermission(kind: 'screenRecording' | 'accessibility'): Promise<boolean>;
  /** Stop Claude: one session, or every session using the computer. */
  stop(conversationId?: string): Promise<boolean>;
  revokeApp(conversationId: string, bundleId: string, name: string): Promise<boolean>;
  /** Ask main for the icons not asked for yet (batched with the other calls of the same tick). */
  wantIcons(bundleIds: readonly string[]): void;
}

const fail = (message: string, err: unknown) => useAppStore.getState().pushNotice({ level: 'error', message, detail: errorMessage(err) });

let pendingIcons = new Set<string>();
let iconTimer: ReturnType<typeof setTimeout> | undefined;
const askedIcons = new Set<string>();

export const useComputerStore = create<ComputerStoreState>()((set, get) => {
  /** Run one call that answers a ComputerState; the event may already carry a newer state, so an older answer never overwrites it. */
  const act = async (key: ComputerBusy, call: () => Promise<ComputerState | void>, failMessage: string): Promise<boolean> => {
    if (get().busy[key]) return false;
    const before = get().state;
    set({ busy: { ...get().busy, [key]: true } });
    try {
      const next = await call();
      if (next && get().state === before) set({ state: next, status: 'ready' });
      return true;
    } catch (err) {
      fail(failMessage, err);
      return false;
    } finally {
      set({ busy: { ...get().busy, [key]: false } });
    }
  };

  return {
    status: 'idle',
    busy: {},
    icons: {},

    async load() {
      set({ status: get().status === 'ready' ? 'ready' : 'loading', error: undefined });
      try {
        set({ state: await api.computer.getState(), status: 'ready' });
      } catch (err) {
        set({ status: 'error', error: errorMessage(err) });
      }
    },

    ensure() {
      if (get().status === 'idle') void get().load();
    },

    apply(state) {
      set({ state, status: 'ready', error: undefined });
    },

    startHelper: () => act('start', () => api.computer.startHelper(), "Couldn't start the computer helper"),
    installHelper: () => act('install', () => api.computer.installHelper(), "Couldn't install the computer helper"),
    async removeHelper() {
      const ok = await act('remove', () => api.computer.removeHelper(), "Couldn't remove the computer helper");
      // Main switched computer control off and marked it not set up; the app's copy of the settings follows (same patch, idempotent).
      if (ok) await useAppStore.getState().updateSettings({ computerControl: false, computerSetupDone: false });
      return ok;
    },
    restartHelper: () => act('restart', () => api.computer.restartHelper(), "Couldn't reopen the computer helper"),
    requestPermission: (kind) => act(kind, () => api.computer.requestPermission(kind),
      kind === 'screenRecording' ? "Couldn't open Screen Recording settings" : "Couldn't open Accessibility settings"),
    stop: (conversationId) => act('stop', () => api.computer.stop(conversationId), "Couldn't stop Claude"),

    async revokeApp(conversationId, bundleId, name) {
      try {
        await api.computer.revokeApp(conversationId, bundleId);
        return true;
      } catch (err) {
        fail(`Couldn't take back ${name}`, err);
        return false;
      }
    },

    wantIcons(bundleIds) {
      for (const id of bundleIds) if (!askedIcons.has(id)) pendingIcons.add(id);
      if (pendingIcons.size === 0 || iconTimer) return;
      iconTimer = setTimeout(() => {
        iconTimer = undefined;
        const ids = [...pendingIcons];
        pendingIcons = new Set();
        for (const id of ids) askedIcons.add(id);
        api.computer.icons(ids).then(
          (got) => set({ icons: { ...get().icons, ...Object.fromEntries(ids.map((id) => [id, got[id] ?? ''])) } }),
          () => {
            for (const id of ids) askedIcons.delete(id);   // a later render asks again
          },
        );
      }, 0);
    },
  };
});

/** Tests: forget every icon asked for. */
export function resetComputerIcons(): void {
  pendingIcons = new Set();
  askedIcons.clear();
  if (iconTimer) clearTimeout(iconTimer);
  iconTimer = undefined;
  useComputerStore.setState({ icons: {} });
}

/** The computer state, loading it the first time a view needs it. */
export function useComputerState(): ComputerState | undefined {
  const state = useComputerStore((s) => s.state);
  useEffect(() => useComputerStore.getState().ensure(), []);
  return state;
}

/** An app's icon (a data URL), asked for the first time it is drawn; undefined until main answers or when it has none. */
export function useAppIcon(bundleId: string | undefined): string | undefined {
  const icon = useComputerStore((s) => (bundleId ? s.icons[bundleId] : undefined));
  useEffect(() => {
    if (bundleId) useComputerStore.getState().wantIcons([bundleId]);
  }, [bundleId]);
  return icon || undefined;
}
