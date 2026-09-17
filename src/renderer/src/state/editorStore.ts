// Files tab editor (ARCHITECTURE §6 Files tab · §5.12 editing): the files open per folder (tabs), unsaved edits, saving checked against the
// version the edits started from, and changes made on disk meanwhile — by Claude, a terminal or another app. The text lives in the editor's
// buffers (lib/editorBuffers); this store keeps what the tabs, banners and status bar show.

import { create } from 'zustand';
import { isFileChangedError } from '@shared/files';
import type { EditableFile, FileVersion } from '@shared/models';
import { api, errorMessage } from '../lib/api';
import { bufferFor, disposeBuffer, renameBuffer } from '../lib/editorBuffers';
import { useAppStore } from './appStore';

export interface EditorTab {
  path: string;                    // folder-relative
  status: 'loading' | 'ready' | 'error';
  error?: string;
  /** As last loaded: the text (when editable), its flags and version. */
  file?: EditableFile;
  /** The version on disk that the buffer's saved state matches: the loaded one, then each save's. */
  version?: FileVersion;
  dirty: boolean;
  saving: boolean;
  /** The file changed on disk while there were unsaved edits, or a save found it changed ('changed'); it is gone from disk ('deleted'). */
  conflict?: 'changed' | 'deleted';
}

export interface EditorWorkspace {
  tabs: EditorTab[];
  active?: string;
}

export interface EditorState {
  byCwd: Record<string, EditorWorkspace>;
  /** A tab with unsaved edits asked to close (its tab ×, ⌘W): the Files tab asks whether to save first. */
  closeAsk?: { cwd: string; path: string };
  /** Closes the tab, or asks first (`closeAsk`) when it has unsaved edits. */
  requestClose(cwd: string, path: string): void;
  cancelClose(): void;
  /** Opens the file in a tab (or shows its tab) and loads it; a tab that failed to load tries again. */
  open(cwd: string, path: string): Promise<void>;
  activate(cwd: string, path: string): void;
  /** Closes the tab and drops its buffer, unsaved edits included (the UI asks first). The tab next to it becomes active. */
  close(cwd: string, path: string): void;
  setDirty(cwd: string, path: string, dirty: boolean): void;
  /**
   * Saves the buffer (files.write). Refused when the file changed on disk since the version the edits started from — the tab gets
   * `conflict` — unless `overwrite`. Resolves whether it was saved; other failures show an error notice.
   */
  save(cwd: string, path: string, o?: { overwrite?: boolean }): Promise<boolean>;
  /** Saves every tab with unsaved edits (in `cwd`, or everywhere); resolves whether all were saved. */
  saveAll(cwd?: string): Promise<boolean>;
  /** Loads the file from disk again, discarding unsaved edits. */
  reload(cwd: string, path: string): Promise<void>;
  /**
   * After a change on disk (git.changed): tabs whose file changed reload when they have no unsaved edits, and get `conflict` when they
   * do; a file that is gone gets 'deleted'. Touching a file without changing its bytes changes nothing.
   */
  checkDisk(cwd: string): Promise<void>;
  /** The file tree moved `from` (a file or folder) to `to`: its tabs follow. */
  moved(cwd: string, from: string, to: string): void;
  /** The file tree deleted `path` (a file or folder): its tabs close, except ones with unsaved edits, which get 'deleted'. */
  deleted(cwd: string, path: string): void;
  /** Tabs with unsaved edits, everywhere. */
  dirtyTabs(): { cwd: string; path: string }[];
}

const EMPTY: EditorWorkspace = { tabs: [] };
const within = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);
const editable = (tab: EditorTab | undefined) => !!tab?.file && !tab.file.binary && !tab.file.tooLarge;

/** One disk check per folder at a time; a request meanwhile runs once more after it. */
const checking = new Map<string, { again: boolean }>();

function without<K extends keyof EditorTab>(tab: EditorTab, ...keys: K[]): EditorTab {
  const copy = { ...tab };
  for (const key of keys) delete copy[key];
  return copy;
}

export const useEditorStore = create<EditorState>()((set, get) => {
  const workspace = (cwd: string) => get().byCwd[cwd] ?? EMPTY;
  const tabOf = (cwd: string, path: string) => workspace(cwd).tabs.find((t) => t.path === path);
  const patchWorkspace = (cwd: string, fn: (w: EditorWorkspace) => EditorWorkspace) =>
    set((s) => ({ byCwd: { ...s.byCwd, [cwd]: fn(s.byCwd[cwd] ?? EMPTY) } }));
  const updateTab = (cwd: string, path: string, fn: (t: EditorTab) => EditorTab) =>
    patchWorkspace(cwd, (w) => ({ ...w, tabs: w.tabs.map((t) => (t.path === path ? fn(t) : t)) }));

  /** Shows `file` as the tab's disk state and puts its text in the buffer (when one exists). */
  const applyLoaded = (cwd: string, path: string, file: EditableFile) => {
    updateTab(cwd, path, (t) => without({ ...t, status: 'ready', file, version: file.version, dirty: false }, 'conflict', 'error'));
    if (!file.binary && !file.tooLarge) bufferFor(cwd, path)?.setText(file.content, file.eol);
  };

  const load = async (cwd: string, path: string) => {
    try {
      const file = await api.files.open(cwd, path);
      if (tabOf(cwd, path)) applyLoaded(cwd, path, file);
    } catch (err) {
      if (tabOf(cwd, path)) updateTab(cwd, path, (t) => ({ ...t, status: 'error', error: errorMessage(err) }));
    }
  };

  return {
    byCwd: {},

    async open(cwd, path) {
      const existing = tabOf(cwd, path);
      if (existing) {
        get().activate(cwd, path);
        if (existing.status === 'error') {
          updateTab(cwd, path, (t) => without({ ...t, status: 'loading' }, 'error'));
          await load(cwd, path);
        }
        return;
      }
      patchWorkspace(cwd, (w) => ({ tabs: [...w.tabs, { path, status: 'loading', dirty: false, saving: false }], active: path }));
      await load(cwd, path);
    },

    activate(cwd, path) {
      if (!tabOf(cwd, path) || workspace(cwd).active === path) return;
      patchWorkspace(cwd, (w) => ({ ...w, active: path }));
    },

    requestClose(cwd, path) {
      const tab = tabOf(cwd, path);
      if (!tab) return;
      if (tab.dirty) set({ closeAsk: { cwd, path } });
      else get().close(cwd, path);
    },

    cancelClose() {
      if (get().closeAsk) set({ closeAsk: undefined });
    },

    close(cwd, path) {
      if (get().closeAsk?.cwd === cwd && get().closeAsk?.path === path) set({ closeAsk: undefined });
      const w = workspace(cwd);
      const i = w.tabs.findIndex((t) => t.path === path);
      if (i < 0) return;
      const tabs = w.tabs.filter((t) => t.path !== path);
      const active = w.active === path ? (tabs[i] ?? tabs[i - 1])?.path : w.active;
      patchWorkspace(cwd, () => ({ tabs, ...(active ? { active } : {}) }));
      disposeBuffer(cwd, path);
    },

    setDirty(cwd, path, dirty) {
      const tab = tabOf(cwd, path);
      if (!tab || tab.dirty === dirty) return;
      updateTab(cwd, path, (t) => ({ ...t, dirty }));
    },

    async save(cwd, path, o = {}) {
      const tab = tabOf(cwd, path);
      const buffer = bufferFor(cwd, path);
      if (!tab || !editable(tab) || !buffer || tab.saving) return false;
      const text = buffer.getText();
      updateTab(cwd, path, (t) => ({ ...t, saving: true }));
      try {
        const version = await api.files.write(cwd, path, text, {
          ...(tab.version && !o.overwrite && tab.conflict !== 'deleted' ? { expected: tab.version } : {}),
          ...(tab.file?.bom ? { bom: true } : {}),
        });
        // Edits typed while the save was in flight stay unsaved.
        const current = bufferFor(cwd, path);
        const unchanged = current?.getText() === text;
        if (unchanged) current?.markSaved();
        updateTab(cwd, path, (t) => without({ ...t, version, saving: false, dirty: !unchanged }, 'conflict'));
        return true;
      } catch (err) {
        if (isFileChangedError(err)) {
          const stamp = await api.files.versions(cwd, [path]).then((v) => v[path], () => undefined);
          updateTab(cwd, path, (t) => ({ ...t, saving: false, conflict: stamp === null ? 'deleted' : 'changed' }));
        } else {
          updateTab(cwd, path, (t) => ({ ...t, saving: false }));
          useAppStore.getState().pushNotice({ level: 'error', message: `Couldn't save ${path}`, detail: errorMessage(err) });
        }
        return false;
      }
    },

    async saveAll(cwd) {
      const targets = get().dirtyTabs().filter((t) => cwd === undefined || t.cwd === cwd);
      const results = await Promise.all(targets.map((t) => get().save(t.cwd, t.path)));
      return results.every(Boolean);
    },

    async reload(cwd, path) {
      if (!tabOf(cwd, path)) return;
      await load(cwd, path);
    },

    async checkDisk(cwd) {
      const running = checking.get(cwd);
      if (running) {
        running.again = true;
        return;
      }
      const state = { again: false };
      checking.set(cwd, state);
      try {
        do {
          state.again = false;
          const tabs = workspace(cwd).tabs.filter((t) => t.status === 'ready' && t.version && !t.saving);
          if (tabs.length === 0) break;
          const stamps = await api.files.versions(cwd, tabs.map((t) => t.path)).catch(() => undefined);
          if (!stamps) break;
          for (const { path } of tabs) {
            const now = tabOf(cwd, path);
            const stamp = stamps[path];
            if (!now?.version || now.saving || stamp === undefined) continue;
            if (stamp === null) {
              if (now.conflict !== 'deleted') updateTab(cwd, path, (t) => ({ ...t, conflict: 'deleted' }));
              continue;
            }
            if (stamp.mtimeMs === now.version.mtimeMs && stamp.size === now.version.size) {
              if (now.conflict === 'deleted') updateTab(cwd, path, (t) => without(t, 'conflict'));
              continue;
            }
            const file = await api.files.open(cwd, path).catch(() => undefined);
            const latest = tabOf(cwd, path);
            if (!file || !latest?.version || latest.saving) continue;
            if (file.version.hash && file.version.hash === latest.version.hash) {
              // Touched, same bytes: only the version moves (a 'deleted' file that is back is no conflict).
              updateTab(cwd, path, (t) => (t.conflict === 'deleted' ? without({ ...t, version: file.version }, 'conflict') : { ...t, version: file.version }));
            } else if (!latest.dirty) {
              applyLoaded(cwd, path, file);
            } else if (latest.conflict !== 'changed') {
              updateTab(cwd, path, (t) => ({ ...t, conflict: 'changed' }));
            }
          }
        } while (state.again);
      } finally {
        checking.delete(cwd);
      }
    },

    moved(cwd, from, to) {
      const w = workspace(cwd);
      if (from === to || !w.tabs.some((t) => within(t.path, from))) return;
      const next = (p: string) => (within(p, from) ? to + p.slice(from.length) : p);
      for (const t of w.tabs) if (within(t.path, from)) renameBuffer(cwd, t.path, next(t.path));
      patchWorkspace(cwd, (ws) => ({
        tabs: ws.tabs.map((t) => (within(t.path, from) ? { ...t, path: next(t.path) } : t)),
        ...(ws.active ? { active: next(ws.active) } : {}),
      }));
    },

    deleted(cwd, path) {
      for (const t of workspace(cwd).tabs.filter((x) => within(x.path, path))) {
        if (t.dirty) updateTab(cwd, t.path, (x) => ({ ...x, conflict: 'deleted' }));
        else get().close(cwd, t.path);
      }
    },

    dirtyTabs() {
      return Object.entries(get().byCwd).flatMap(([cwd, w]) => w.tabs.filter((t) => t.dirty).map((t) => ({ cwd, path: t.path })));
    },
  };
});
