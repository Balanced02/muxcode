// App-level state: AppInfo + settings, the resolved theme (-> <html data-theme>), and notices/toasts.

import { create } from 'zustand';
import type { AppInfo, AppSettings } from '@shared/models';
import { DEFAULT_UI_SCALE, nearestZoomStep, stepZoom } from '@shared/zoom';
import { api, errorMessage } from '../lib/api';

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';
export type ThemePreference = AppSettings['theme'];
export type ResolvedTheme = 'dark' | 'light';

export interface NoticeAction {
  label: string;
  run: () => void;
}

export interface Notice {
  id: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
  /** Optional second line. */
  detail?: string;
  action?: NoticeAction;
  at: number;
}

export interface NewNotice extends Omit<Notice, 'id' | 'at'> {
  /** Auto-dismiss after this many ms. Default 5000 for info/success, 8000 for warn, sticky (0) for error. */
  timeoutMs?: number;
}

export interface AppState {
  status: LoadStatus;
  error?: string;
  appInfo?: AppInfo;
  settings?: AppSettings;
  /** `?theme=` override (screenshots). Wins over settings. */
  themeOverride?: ResolvedTheme;
  systemTheme: ResolvedTheme;
  /** Resolved theme; bootstrap mirrors it to <html data-theme>. */
  theme: ResolvedTheme;
  notices: Notice[];

  load(): Promise<void>;
  updateSettings(patch: Partial<AppSettings>): Promise<AppSettings | undefined>;
  setThemePreference(pref: ThemePreference): Promise<void>;
  /** App-wide UI scale. Only the setting is written here; main turns it into the window's page-zoom factor (§5.10). */
  setUiScale(scale: number): Promise<void>;
  /** ⌘+ / ⌘−. A no-op at either end of the ladder, so holding the key cannot walk off it. */
  stepUiScale(delta: 1 | -1): Promise<void>;
  /** Palette "Toggle theme": flips between dark and light (persisted). */
  toggleTheme(): Promise<void>;
  setThemeOverride(theme: ResolvedTheme | undefined): void;
  setSystemTheme(theme: ResolvedTheme): void;
  pushNotice(n: NewNotice): string;
  dismissNotice(id: string): void;
}

export function resolveTheme(pref: ThemePreference | undefined, system: ResolvedTheme, override?: ResolvedTheme): ResolvedTheme {
  if (override) return override;
  if (pref === 'light' || pref === 'dark') return pref;
  if (pref === 'system') return system;
  return 'dark'; // dark-first until settings arrive (DESIGN §2)
}

let noticeSeq = 0;
/** Latest updateSettings call; an older answer (or failure) never overwrites a newer optimistic patch. */
let settingsSeq = 0;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

export const useAppStore = create<AppState>()((set, get) => {
  const withTheme = (patch: Partial<AppState>): Partial<AppState> => {
    const s = { ...get(), ...patch };
    return { ...patch, theme: resolveTheme(s.settings?.theme, s.systemTheme, s.themeOverride) };
  };

  return {
    status: 'idle',
    systemTheme: 'dark',
    theme: 'dark',
    notices: [],

    async load() {
      set({ status: 'loading', error: undefined });
      try {
        const appInfo = await api.app.getInfo();
        set(withTheme({ status: 'ready', appInfo, settings: appInfo.settings }));
      } catch (err) {
        set({ status: 'error', error: errorMessage(err) });
      }
    },

    async updateSettings(patch) {
      const seq = ++settingsSeq;
      const prev = get().settings;
      if (prev) set(withTheme({ settings: { ...prev, ...patch } }));   // optimistic
      try {
        const settings = await api.app.updateSettings(patch);
        if (seq === settingsSeq) set(withTheme({ settings, appInfo: get().appInfo ? { ...get().appInfo!, settings } : undefined }));
        return settings;
      } catch (err) {
        if (prev && seq === settingsSeq) set(withTheme({ settings: prev }));
        get().pushNotice({ level: 'error', message: "Couldn't save settings", detail: errorMessage(err) });
        return undefined;
      }
    },

    async setThemePreference(pref) {
      await get().updateSettings({ theme: pref });
    },

    async setUiScale(scale) {
      await get().updateSettings({ uiScale: nearestZoomStep(scale) });
    },

    async stepUiScale(delta) {
      const current = nearestZoomStep(get().settings?.uiScale ?? DEFAULT_UI_SCALE);
      const next = stepZoom(current, delta);
      if (next !== current) await get().updateSettings({ uiScale: next });   // at the end of the ladder: no write, no round trip
    },

    async toggleTheme() {
      const next: ResolvedTheme = get().theme === 'dark' ? 'light' : 'dark';
      set(withTheme({ themeOverride: undefined }));
      await get().updateSettings({ theme: next });
    },

    setThemeOverride(themeOverride) {
      set(withTheme({ themeOverride }));
    },

    setSystemTheme(systemTheme) {
      set(withTheme({ systemTheme }));
    },

    pushNotice(n) {
      const id = `notice-${++noticeSeq}`;
      const { timeoutMs, ...rest } = n;
      const notice: Notice = { ...rest, id, at: Date.now() };
      set({ notices: [...get().notices.slice(-4), notice] });
      const ms = timeoutMs ?? (n.level === 'error' ? 0 : n.level === 'warn' ? 8000 : 5000);
      if (ms > 0) timers.set(id, setTimeout(() => get().dismissNotice(id), ms));
      return id;
    },

    dismissNotice(id) {
      const t = timers.get(id);
      if (t) clearTimeout(t);
      timers.delete(id);
      set({ notices: get().notices.filter((n) => n.id !== id) });
    },
  };
});
