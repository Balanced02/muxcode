// Git state per cwd for the Changes panel, the commit box and the Git tab: git.status (+ live refresh from git.changed while
// watched), the Changes filter, commits and diffs. ARCHITECTURE §6 data rules: render git.status(cwd) and refetch on git.changed
// while git.watch(cwd) is active. Paths in GitStatus / git.diff / git.commit are repo-root relative (§4).

import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import type { GitCommitOptions, GitCommitResult, GitDiff, GitFileChange, GitStatus } from '@shared/models';
import { api, errorMessage } from '../lib/api';
import { onMuxEventType } from '../lib/events';
import type { LoadStatus } from './appStore';

export type GitFilter = 'all' | 'staged' | 'unstaged';

export const GIT_FILTERS: readonly GitFilter[] = ['all', 'staged', 'unstaged'];

/** Trailing debounce for git.changed bursts (main already debounces its fs watch at 500 ms; this coalesces what is left). */
export const GIT_REFRESH_DEBOUNCE_MS = 250;

/** useGitWatches watches at most this many folders (Mission Control: its newest sessions' folders). */
export const GIT_WATCH_MANY_MAX = 16;

export interface GitCwdState {
  status?: GitStatus;
  /** `loading` only while there is no data yet; a refresh over existing data sets `refreshing`. */
  loadStatus: LoadStatus;
  refreshing: boolean;
  error?: string;
  /** Bumped by every successful status load (views that show a diff refetch when it changes). */
  version: number;
  committing: boolean;
  /** Last failed commit's output (hook output, "nothing to commit"); cleared by the next commit or `clearCommitError`. */
  commitError?: string;
}

export interface GitState {
  byCwd: Record<string, GitCwdState>;
  /** Changes panel filter per cwd (all / staged / unstaged; absent: all); also decides what the panel's "Commit N files" commits. */
  filters: Record<string, GitFilter>;
  /**
   * The commit message being written per cwd (every CommitBox of the folder shows the same one). Kept here, not in the box, so it goes
   * with a session to another window (the carry, ARCHITECTURE §6.2); cleared by a successful commit.
   */
  commitMessages: Record<string, string>;

  setFilter(cwd: string, filter: GitFilter): void;
  setCommitMessage(cwd: string, message: string): void;
  /** git.status(cwd). Concurrent loads for one cwd: only the newest answer is applied. */
  load(cwd: string): Promise<void>;
  /** Debounced load (git.changed). */
  scheduleRefresh(cwd: string): void;
  /** Ref-counted git.watch(cwd) + a load (unless the cwd is already watched and loaded); returns the matching unwatch. */
  watch(cwd: string): () => void;
  /**
   * git.commit; on success the status is reloaded. Never throws: a rejection becomes `{ ok: false, error }`. While a commit for
   * the cwd is in flight another call resolves `{ ok: false, error: COMMIT_IN_PROGRESS }` at once (no git call, commitError kept).
   */
  commit(cwd: string, message: string, paths?: string[], opts?: GitCommitOptions): Promise<GitCommitResult>;
  clearCommitError(cwd: string): void;
  /** git.diff passthrough (no cache; the drawer refetches when `version` changes). */
  loadDiff(cwd: string, path: string, opts?: { staged?: boolean }): Promise<GitDiff>;
}

/** `commit()` result error while another commit for the same cwd is still running. */
export const COMMIT_IN_PROGRESS = 'A commit is already in progress';

export const EMPTY_GIT_STATE: GitCwdState =Object.freeze({ loadStatus: 'idle', refreshing: false, version: 0, committing: false }) as GitCwdState;

// Module-level bookkeeping (not rendered): load sequence numbers, debounce timers, watch ref counts, the event subscription.
const loadSeq = new Map<string, number>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const watchCounts = new Map<string, number>();
let detachEvents: (() => void) | null = null;

export const useGitStore = create<GitState>()((set, get) => {
  const patch = (cwd: string, p: Partial<GitCwdState>) => {
    const prev = get().byCwd[cwd] ?? EMPTY_GIT_STATE;
    set({ byCwd: { ...get().byCwd, [cwd]: { ...prev, ...p } } });
  };

  return {
    byCwd: {},
    filters: {},
    commitMessages: {},

    setFilter(cwd, filter) {
      if (filter === (get().filters[cwd] ?? 'all')) return;
      set({ filters: { ...get().filters, [cwd]: filter } });
    },

    setCommitMessage(cwd, message) {
      if ((get().commitMessages[cwd] ?? '') === message) return;
      const next = { ...get().commitMessages };
      if (message) next[cwd] = message;
      else delete next[cwd];
      set({ commitMessages: next });
    },

    async load(cwd) {
      const seq = (loadSeq.get(cwd) ?? 0) + 1;
      loadSeq.set(cwd, seq);
      const prev = get().byCwd[cwd];
      if (prev?.status) patch(cwd, { refreshing: true });
      else patch(cwd, { loadStatus: 'loading', error: undefined });
      try {
        const status = await api.git.status(cwd);
        if (loadSeq.get(cwd) !== seq) return;
        const cur = get().byCwd[cwd] ?? EMPTY_GIT_STATE;
        patch(cwd, { status, loadStatus: 'ready', refreshing: false, error: undefined, version: cur.version + 1 });
      } catch (err) {
        if (loadSeq.get(cwd) !== seq) return;
        // Keep the last good status on screen; the error shows next to it.
        patch(cwd, { loadStatus: get().byCwd[cwd]?.status ? 'ready' : 'error', refreshing: false, error: errorMessage(err) });
      }
    },

    scheduleRefresh(cwd) {
      const t = timers.get(cwd);
      if (t) clearTimeout(t);
      timers.set(
        cwd,
        setTimeout(() => {
          timers.delete(cwd);
          void get().load(cwd);
        }, GIT_REFRESH_DEBOUNCE_MS),
      );
    },

    watch(cwd) {
      ensureEventSubscription();
      const n = watchCounts.get(cwd) ?? 0;
      watchCounts.set(cwd, n + 1);
      if (n === 0) api.git.watch(cwd).catch((err) => console.warn('[git] watch failed', errorMessage(err)));
      // A watched cwd with a status is kept fresh by git.changed: another view mounting it doesn't run git again.
      if (n === 0 || !get().byCwd[cwd]?.status) void get().load(cwd);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const left = (watchCounts.get(cwd) ?? 1) - 1;
        if (left > 0) {
          watchCounts.set(cwd, left);
          return;
        }
        watchCounts.delete(cwd);
        const t = timers.get(cwd);
        if (t) clearTimeout(t);
        timers.delete(cwd);
        api.git.unwatch(cwd).catch((err) => console.warn('[git] unwatch failed', errorMessage(err)));
      };
    },

    async commit(cwd, message, paths, opts) {
      // Single flight per cwd: a double click, a repeated ⌘↵ or a second commit box never starts a second `git commit`.
      if (get().byCwd[cwd]?.committing) return { ok: false, error: COMMIT_IN_PROGRESS };
      patch(cwd, { committing: true, commitError: undefined });
      let result: GitCommitResult;
      try {
        result = await (opts ? api.git.commit(cwd, message, paths, opts) : api.git.commit(cwd, message, paths));
      } catch (err) {
        result = { ok: false, error: errorMessage(err) };
      }
      patch(cwd, { committing: false, commitError: result.ok ? undefined : (cleanGitOutput(result.error ?? '') || 'Commit failed') });
      if (result.ok) await get().load(cwd);
      return result;
    },

    clearCommitError(cwd) {
      if (get().byCwd[cwd]?.commitError) patch(cwd, { commitError: undefined });
    },

    loadDiff(cwd, path, opts) {
      return api.git.diff(cwd, path, opts);
    },
  };
});

function ensureEventSubscription(): void {
  if (detachEvents) return;
  detachEvents = onMuxEventType('git.changed', (e) => {
    // Only watched cwds refresh live; anything else reloads when a view mounts it again.
    if (watchCounts.has(e.cwd)) useGitStore.getState().scheduleRefresh(e.cwd);
  });
}

/** Test helper: drop timers, watch counts and the event subscription. */
export function resetGitStoreForTests(): void {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  watchCounts.clear();
  loadSeq.clear();
  detachEvents?.();
  detachEvents = null;
  useGitStore.setState({ byCwd: {}, filters: {}, commitMessages: {} });
}

/** Watches `cwd` while mounted and returns its state (EMPTY_GIT_STATE until the first load starts). */
export function useGitStatus(cwd: string | undefined): GitCwdState {
  useGitWatch(cwd);
  return useGitStore((s) => (cwd ? s.byCwd[cwd] : undefined) ?? EMPTY_GIT_STATE);
}

/**
 * Watches `cwd` while mounted without subscribing to its state. Every status loaded this way also brings the session summaries up to
 * date in main (git.status → SessionManager.noteGitStatus), so the toolbar, Mission Control and the palette follow the folder.
 */
export function useGitWatch(cwd: string | undefined): void {
  const watch = useGitStore((s) => s.watch);
  useEffect(() => (cwd ? watch(cwd) : undefined), [cwd, watch]);
}

/**
 * useGitWatch for a list of folders, newest first: the first GIT_WATCH_MANY_MAX distinct ones. Only folders that join or leave the list
 * are watched or released, so a reordered list runs no git.
 */
export function useGitWatches(cwds: readonly string[]): void {
  const key = [...new Set(cwds)].slice(0, GIT_WATCH_MANY_MAX).sort().join('\0');
  const held = useRef(new Map<string, () => void>());
  useEffect(() => {
    const wanted = new Set(key ? key.split('\0') : []);
    for (const [cwd, release] of held.current) {
      if (wanted.has(cwd)) continue;
      release();
      held.current.delete(cwd);
    }
    for (const cwd of wanted) if (!held.current.has(cwd)) held.current.set(cwd, useGitStore.getState().watch(cwd));
  }, [key]);
  useEffect(() => {
    const map = held.current;
    return () => {
      for (const release of map.values()) release();
      map.clear();
    };
  }, []);
}

/** Changed files in `cwd` by its loaded status; undefined before the first load and outside a repository. */
export function useGitChangeCount(cwd: string | undefined): number | undefined {
  return useGitStore((s) => {
    const status = cwd ? s.byCwd[cwd]?.status : undefined;
    return status?.isRepo ? status.files.length : undefined;
  });
}

// ---- pure helpers (Changes panel, commit box) ------------------------------------------------------------------------

/** The Changes filter for a cwd (all until the user picks one there). */
export function useGitFilter(cwd: string | undefined): GitFilter {
  return useGitStore((s) => (cwd ? s.filters[cwd] : undefined) ?? 'all');
}

/** A partly staged file is in both lists: staged (its index changes) and unstaged (its working tree changes). */
export function filterChanges(files: readonly GitFileChange[], filter: GitFilter): GitFileChange[] {
  if (filter === 'staged') return files.filter((f) => f.staged);
  if (filter === 'unstaged') return files.filter((f) => f.unstaged);
  return [...files];
}

export function sumChanges(files: readonly GitFileChange[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const f of files) {
    additions += f.additions;
    deletions += f.deletions;
  }
  return { additions, deletions };
}

// CSI (colours, cursor moves), OSC (titles, links; BEL or ST terminated) and the remaining two-byte escapes.
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-Z\\-_]/g;

/**
 * Hook / git output for display: ANSI escapes removed (husky, lint-staged and FORCE_COLOR tools colour their output even when
 * piped), CRLF and lone CR (progress redraws) as newlines, other control characters dropped, trimmed.
 */
export function cleanGitOutput(text: string): string {
  return text
    .replace(ANSI_RE, '')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    .trim();
}

/** A repo path as one visible line: control characters (legal in file names) are shown escaped, like git's quoted paths. */
export function printablePath(path: string): string {
  // eslint-disable-next-line no-control-regex
  return path.replace(/[\x00-\x1f\x7f]/g, (c) =>
    c === '\n' ? '\\n' : c === '\t' ? '\\t' : c === '\r' ? '\\r' : `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`,
  );
}

/** "src/screens/CarerHome.tsx" -> { dir: "src/screens/", name: "CarerHome.tsx" }; a trailing slash (submodule, dir entry) stays in the name. */
export function splitChangePath(path: string): { dir: string; name: string } {
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path;
  const i = trimmed.lastIndexOf('/');
  if (i < 0) return { dir: '', name: path };
  return { dir: path.slice(0, i + 1), name: path.slice(i + 1) };
}

/** Right-hand stats of a change row: "+18" / "−4" (U+2212), zero sides omitted; binaries show "bin". */
export function changeStats(f: Pick<GitFileChange, 'additions' | 'deletions' | 'binary'>): { add?: string; del?: string; binary: boolean } {
  if (f.binary) return { binary: true };
  return {
    add: f.additions > 0 ? `+${f.additions}` : undefined,
    del: f.deletions > 0 ? `−${f.deletions}` : undefined,
    binary: false,
  };
}

export const STATUS_LABEL: Record<GitFileChange['status'], string> = {
  M: 'Modified',
  A: 'Added',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  U: 'Conflict',
  '?': 'Untracked',
};

/**
 * Up to this many listed files, "Commit N files" passes their paths, so a file that changed after the last status refresh (an
 * agent still editing) is not committed unseen. Beyond it (filter `all` only) every change is committed, to keep git's argv small.
 */
export const COMMIT_EXPLICIT_PATHS_LIMIT = 1000;

export interface CommitPlan {
  /** Files "Commit N files" would commit. */
  count: number;
  /** Paths for git.commit (the listed files); undefined commits every change (filter `all` with more than COMMIT_EXPLICIT_PATHS_LIMIT files). */
  paths?: string[];
  /** Filter `staged`: commit exactly what is staged (git.commit `{ staged: true }`, no paths), never the working tree of those files. */
  staged?: boolean;
  disabled: boolean;
  reason?: 'loading' | 'not_repo' | 'nothing' | 'empty_message' | 'committing';
  label: string;
}

/** What the commit button does for the current status, filter and message (DESIGN §4 Changes panel commit box). */
export function commitPlan(o: { status?: GitStatus; filter: GitFilter; message: string; committing: boolean }): CommitPlan {
  const { status, filter, message, committing } = o;
  if (!status) return { count: 0, disabled: true, reason: 'loading', label: 'Commit' };
  if (!status.isRepo) return { count: 0, disabled: true, reason: 'not_repo', label: 'Commit' };
  const files = filterChanges(status.files, filter);
  const count = files.length;
  const label = count === 0 ? 'Nothing to commit' : `Commit ${count} ${count === 1 ? 'file' : 'files'}`;
  const staged = filter === 'staged';
  const paths = staged || (filter === 'all' && count > COMMIT_EXPLICIT_PATHS_LIMIT) ? undefined : files.map((f) => f.path);
  let reason: CommitPlan['reason'];
  if (committing) reason = 'committing';
  else if (count === 0) reason = 'nothing';
  else if (!message.trim()) reason = 'empty_message';
  return { count, paths, ...(staged ? { staged } : {}), disabled: reason !== undefined, reason, label };
}

/** Commit message suggested from the session title: one trimmed line, at most 72 characters; '' for untitled sessions. */
export function suggestCommitMessage(title: string | undefined): string {
  const line = (title ?? '').split(/\r?\n/)[0]!.replace(/\s+/g, ' ').trim();
  if (!line || line === 'New session') return '';
  return line.length > 72 ? line.slice(0, 72).trimEnd() : line;
}
