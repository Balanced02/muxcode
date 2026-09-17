// The agent browser (ARCHITECTURE §5.19 · §6): Chrome profiles (browser.profiles), their Chrome state (browser.statuses) and the installed
// Chrome (browser.chrome), kept current by `browser.profiles` / `browser.status` events (lib/bootstrap.ts). Every action reports its own
// failure as a notice and resolves undefined / false. The events are the source of truth: main sends a change's event before its reply, and
// a reply can arrive after a newer change's event (a showWindow change replies only once the profile's Chrome has closed), so a reply is only
// applied when no event has changed the profile since the call started.

import { create } from 'zustand';
import type { BrowserProfile, BrowserProfilePatch, BrowserProfileStatus, ChromeInstall } from '@shared/browser';
import { api, errorMessage } from '../lib/api';
import { useAppStore, type LoadStatus } from './appStore';

export interface BrowserState {
  profiles: BrowserProfile[];
  /** By profile id; a profile without an entry is stopped. */
  statuses: Record<string, BrowserProfileStatus>;
  chrome?: ChromeInstall;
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
}

const fail = (message: string, err: unknown) => useAppStore.getState().pushNotice({ level: 'error', message, detail: errorMessage(err) });

/** A profile's status (stopped when none is known). */
export function statusOf(statuses: Record<string, BrowserProfileStatus>, profileId: string): BrowserProfileStatus {
  return statuses[profileId] ?? { profileId, state: 'stopped', tabs: 0 };
}

export const useBrowserStore = create<BrowserState>()((set, get) => ({
  profiles: [],
  statuses: {},
  status: 'idle',

  async load() {
    set({ status: get().profiles.length ? 'ready' : 'loading', error: undefined });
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
}));
