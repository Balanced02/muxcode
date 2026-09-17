// @vitest-environment jsdom
// gitStore: status loads, git.changed debounce while watched, ref-counted watch, commits, and the pure Changes helpers.
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitFileChange, GitStatus } from '@shared/models';
import { api } from '../../../../src/renderer/src/lib/api';
import { emitLocalMuxEvent } from '../../../../src/renderer/src/lib/events';
import {
  changeStats, COMMIT_EXPLICIT_PATHS_LIMIT, commitPlan, filterChanges, GIT_REFRESH_DEBOUNCE_MS, GIT_WATCH_MANY_MAX, resetGitStoreForTests, splitChangePath,
  suggestCommitMessage, sumChanges, useGitChangeCount, useGitStore, useGitWatches,
} from '../../../../src/renderer/src/state/gitStore';

const CWD = '/Users/alex/Projects/harbor';
const change = (path: string, o: Partial<GitFileChange> = {}): GitFileChange => ({ path, status: 'M', staged: false, unstaged: !o.staged, additions: 1, deletions: 0, ...o });
const status = (files: GitFileChange[], o: Partial<GitStatus> = {}): GitStatus => ({
  isRepo: true, root: CWD, branch: 'feature/carer-home', ahead: 0, behind: 0, files, ...sumChanges(files), ...o,
});

const git = useGitStore.getState;

beforeEach(() => {
  resetGitStoreForTests();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetGitStoreForTests();
});

describe('change rows: path splitting and stats', () => {
  it('splits the directory (with its trailing slash) from the file name', () => {
    expect(splitChangePath('src/screens/CarerHome.tsx')).toEqual({ dir: 'src/screens/', name: 'CarerHome.tsx' });
    expect(splitChangePath('__tests__/CarerHome.test.tsx')).toEqual({ dir: '__tests__/', name: 'CarerHome.test.tsx' });
    expect(splitChangePath('package.json')).toEqual({ dir: '', name: 'package.json' });
    expect(splitChangePath('a/b/c/d.ts')).toEqual({ dir: 'a/b/c/', name: 'd.ts' });
    expect(splitChangePath('vendor/lib/')).toEqual({ dir: 'vendor/', name: 'lib/' });   // submodule-like entry keeps its slash
    expect(splitChangePath('.env.example')).toEqual({ dir: '', name: '.env.example' });
  });

  it('formats +x −y with the design minus and omits zero sides', () => {
    expect(changeStats({ additions: 18, deletions: 4 })).toEqual({ add: '+18', del: '−4', binary: false });
    expect(changeStats({ additions: 41, deletions: 0 })).toEqual({ add: '+41', del: undefined, binary: false });
    expect(changeStats({ additions: 0, deletions: 7 })).toEqual({ add: undefined, del: '−7', binary: false });
    expect(changeStats({ additions: 0, deletions: 0 })).toEqual({ add: undefined, del: undefined, binary: false });
    expect(changeStats({ additions: 0, deletions: 0, binary: true })).toEqual({ binary: true });
  });

  it('filters staged / unstaged and sums the visible files', () => {
    const files = [change('a.ts', { staged: true, additions: 3, deletions: 1 }), change('b.ts', { additions: 5 }), change('c.ts', { staged: true, deletions: 2, additions: 0 })];
    expect(filterChanges(files, 'all').map((f) => f.path)).toEqual(['a.ts', 'b.ts', 'c.ts']);
    expect(filterChanges(files, 'staged').map((f) => f.path)).toEqual(['a.ts', 'c.ts']);
    expect(filterChanges(files, 'unstaged').map((f) => f.path)).toEqual(['b.ts']);
    expect(sumChanges(filterChanges(files, 'staged'))).toEqual({ additions: 3, deletions: 3 });
    // A partly staged file (staged, then edited again) is in both lists.
    const partly = [...files, change('d.ts', { staged: true, unstaged: true })];
    expect(filterChanges(partly, 'staged').map((f) => f.path)).toEqual(['a.ts', 'c.ts', 'd.ts']);
    expect(filterChanges(partly, 'unstaged').map((f) => f.path)).toEqual(['b.ts', 'd.ts']);
  });
});

describe('commit button: disabled / enabled', () => {
  const files = [change('src/a.ts', { staged: true }), change('src/b.ts'), change('src/c.ts')];

  it('commits exactly the listed files with filter all and labels the count', () => {
    const plan = commitPlan({ status: status(files), filter: 'all', message: 'fix: header', committing: false });
    expect(plan).toEqual({ count: 3, paths: ['src/a.ts', 'src/b.ts', 'src/c.ts'], disabled: false, reason: undefined, label: 'Commit 3 files' });
    // A very long list commits every change instead of passing thousands of paths.
    const many = Array.from({ length: COMMIT_EXPLICIT_PATHS_LIMIT + 1 }, (_, i) => change(`gen/f${i}.ts`));
    expect(commitPlan({ status: status(many), filter: 'all', message: 'x', committing: false })).toMatchObject({ count: many.length, paths: undefined, disabled: false });
    expect(commitPlan({ status: status(many), filter: 'unstaged', message: 'x', committing: false }).paths).toHaveLength(many.length);
  });

  it('staged commits exactly what is staged (no paths: never the working tree of those files); unstaged commits the listed paths', () => {
    expect(commitPlan({ status: status(files), filter: 'staged', message: 'x', committing: false })).toEqual({
      count: 1, staged: true, disabled: false, reason: undefined, label: 'Commit 1 file',
    });
    expect(commitPlan({ status: status(files), filter: 'unstaged', message: 'x', committing: false })).toMatchObject({
      count: 2, paths: ['src/b.ts', 'src/c.ts'], disabled: false,
    });
  });

  it('is disabled while loading, outside a repo, with nothing to commit, with a blank message, or while committing', () => {
    expect(commitPlan({ status: undefined, filter: 'all', message: 'x', committing: false })).toMatchObject({ disabled: true, reason: 'loading' });
    expect(commitPlan({ status: status([], { isRepo: false }), filter: 'all', message: 'x', committing: false })).toMatchObject({ disabled: true, reason: 'not_repo' });
    expect(commitPlan({ status: status([]), filter: 'all', message: 'x', committing: false })).toMatchObject({ disabled: true, reason: 'nothing', label: 'Nothing to commit' });
    expect(commitPlan({ status: status([change('b.ts')]), filter: 'staged', message: 'x', committing: false })).toMatchObject({ disabled: true, reason: 'nothing' });
    expect(commitPlan({ status: status(files), filter: 'all', message: '  \n ', committing: false })).toMatchObject({ disabled: true, reason: 'empty_message' });
    expect(commitPlan({ status: status(files), filter: 'all', message: 'x', committing: true })).toMatchObject({ disabled: true, reason: 'committing' });
  });

  it('suggests a one-line message from the session title', () => {
    expect(suggestCommitMessage('Carer home layout pass')).toBe('Carer home layout pass');
    expect(suggestCommitMessage('  Fix   the header\nsecond line')).toBe('Fix the header');
    expect(suggestCommitMessage('New session')).toBe('');
    expect(suggestCommitMessage(undefined)).toBe('');
    expect(suggestCommitMessage('x'.repeat(100))).toHaveLength(72);
  });
});

describe('gitStore loads and live refresh', () => {
  it('loads status into byCwd and bumps the version', async () => {
    const spy = vi.spyOn(api.git, 'status').mockResolvedValue(status([change('a.ts')]));
    await git().load(CWD);
    expect(spy).toHaveBeenCalledWith(CWD);
    expect(git().byCwd[CWD]).toMatchObject({ loadStatus: 'ready', refreshing: false, version: 1 });
    expect(git().byCwd[CWD]?.status?.files).toHaveLength(1);
  });

  it('applies only the newest of two overlapping loads', async () => {
    let resolveFirst!: (s: GitStatus) => void;
    vi.spyOn(api.git, 'status')
      .mockImplementationOnce(() => new Promise((r) => (resolveFirst = r)))
      .mockResolvedValueOnce(status([change('new.ts')]));
    const first = git().load(CWD);
    await git().load(CWD);
    resolveFirst(status([change('old.ts')]));
    await first;
    expect(git().byCwd[CWD]?.status?.files.map((f) => f.path)).toEqual(['new.ts']);
  });

  it('keeps the last good status when a refresh fails', async () => {
    vi.spyOn(api.git, 'status').mockResolvedValueOnce(status([change('a.ts')])).mockRejectedValueOnce(new Error('index.lock exists'));
    await git().load(CWD);
    await git().load(CWD);
    expect(git().byCwd[CWD]).toMatchObject({ loadStatus: 'ready', error: 'index.lock exists' });
    expect(git().byCwd[CWD]?.status?.files).toHaveLength(1);
  });

  it('debounces a burst of git.changed into one refetch, only for watched cwds', async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(api.git, 'status').mockResolvedValue(status([]));
    const watch = vi.spyOn(api.git, 'watch').mockResolvedValue(undefined);
    const unwatch = git().watch(CWD);
    await vi.advanceTimersByTimeAsync(0);
    expect(watch).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledTimes(1);   // initial load

    emitLocalMuxEvent({ type: 'git.changed', cwd: CWD });
    await vi.advanceTimersByTimeAsync(GIT_REFRESH_DEBOUNCE_MS - 50);
    emitLocalMuxEvent({ type: 'git.changed', cwd: CWD });
    await vi.advanceTimersByTimeAsync(GIT_REFRESH_DEBOUNCE_MS - 50);
    emitLocalMuxEvent({ type: 'git.changed', cwd: CWD });
    emitLocalMuxEvent({ type: 'git.changed', cwd: '/Users/alex/Projects/tempo' });   // not watched
    expect(spy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(GIT_REFRESH_DEBOUNCE_MS);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenLastCalledWith(CWD);

    // After unwatching, events no longer refetch and a pending refresh is dropped.
    emitLocalMuxEvent({ type: 'git.changed', cwd: CWD });
    unwatch();
    await vi.advanceTimersByTimeAsync(GIT_REFRESH_DEBOUNCE_MS * 2);
    emitLocalMuxEvent({ type: 'git.changed', cwd: CWD });
    await vi.advanceTimersByTimeAsync(GIT_REFRESH_DEBOUNCE_MS * 2);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('ref-counts git.watch / git.unwatch per cwd and ignores a double release', async () => {
    vi.spyOn(api.git, 'status').mockResolvedValue(status([]));
    const watch = vi.spyOn(api.git, 'watch').mockResolvedValue(undefined);
    const unwatchApi = vi.spyOn(api.git, 'unwatch').mockResolvedValue(undefined);
    const a = git().watch(CWD);
    const b = git().watch(CWD);
    expect(watch).toHaveBeenCalledTimes(1);
    a();
    a();
    expect(unwatchApi).not.toHaveBeenCalled();
    b();
    expect(unwatchApi).toHaveBeenCalledTimes(1);
    expect(unwatchApi).toHaveBeenCalledWith(CWD);
  });

  it('a second view watching a loaded cwd runs no git; the change count reads the loaded status', async () => {
    const statusSpy = vi.spyOn(api.git, 'status').mockResolvedValue(status([change('a.ts'), change('b.ts')]));
    vi.spyOn(api.git, 'watch').mockResolvedValue(undefined);
    vi.spyOn(api.git, 'unwatch').mockResolvedValue(undefined);
    const count = renderHook(() => useGitChangeCount(CWD));
    expect(count.result.current).toBeUndefined();
    const a = git().watch(CWD);
    await vi.waitFor(() => expect(count.result.current).toBe(2));
    const b = git().watch(CWD);
    expect(statusSpy).toHaveBeenCalledTimes(1);
    a();
    b();
    act(() => git().byCwd[CWD] && useGitStore.setState({ byCwd: { [CWD]: { ...git().byCwd[CWD]!, status: status([], { isRepo: false }) } } }));
    expect(count.result.current).toBeUndefined();   // outside a repository: no count
  });

  it('useGitWatches watches the first folders of the list and, when the list changes, only the folders that join or leave', async () => {
    vi.spyOn(api.git, 'status').mockResolvedValue(status([]));
    const watchApi = vi.spyOn(api.git, 'watch').mockResolvedValue(undefined);
    const unwatchApi = vi.spyOn(api.git, 'unwatch').mockResolvedValue(undefined);
    const folders = Array.from({ length: GIT_WATCH_MANY_MAX + 4 }, (_, i) => `/Users/alex/Projects/p${String(i).padStart(2, '0')}`);
    const watched = () => watchApi.mock.calls.map(([cwd]) => cwd).sort();
    const hook = renderHook(({ cwds }) => useGitWatches(cwds), { initialProps: { cwds: [...folders, folders[0]!] } });
    expect(watched()).toEqual(folders.slice(0, GIT_WATCH_MANY_MAX));

    hook.rerender({ cwds: folders.slice(0, GIT_WATCH_MANY_MAX).reverse() });   // same folders, another order
    expect(watchApi).toHaveBeenCalledTimes(GIT_WATCH_MANY_MAX);
    expect(unwatchApi).not.toHaveBeenCalled();

    const last = folders.at(-1)!;
    hook.rerender({ cwds: [last, ...folders.slice(1, GIT_WATCH_MANY_MAX)] });   // p00 leaves, the last one joins
    expect(unwatchApi.mock.calls).toEqual([[folders[0]]]);
    expect(watchApi).toHaveBeenLastCalledWith(last);
    expect(watchApi).toHaveBeenCalledTimes(GIT_WATCH_MANY_MAX + 1);

    hook.unmount();
    expect(unwatchApi).toHaveBeenCalledTimes(GIT_WATCH_MANY_MAX + 1);
    expect(new Set(unwatchApi.mock.calls.map(([cwd]) => cwd)).size).toBe(GIT_WATCH_MANY_MAX + 1);
  });

  it('commit: success reloads the status; hook output and rejections become commitError', async () => {
    const statusSpy = vi.spyOn(api.git, 'status').mockResolvedValue(status([]));
    const commit = vi.spyOn(api.git, 'commit')
      .mockResolvedValueOnce({ ok: true, commit: 'a1b2c3d', summary: '[main a1b2c3d] fix' })
      .mockResolvedValueOnce({ ok: false, error: 'husky - pre-commit hook exited with code 1\n' })
      .mockRejectedValueOnce(new Error("Error invoking remote method 'git:commit': Error: cwd is not a project"));

    await expect(git().commit(CWD, 'fix', ['a.ts'])).resolves.toMatchObject({ ok: true });
    expect(commit).toHaveBeenLastCalledWith(CWD, 'fix', ['a.ts']);
    expect(statusSpy).toHaveBeenCalledTimes(1);
    expect(git().byCwd[CWD]).toMatchObject({ committing: false, commitError: undefined });

    await git().commit(CWD, 'fix');
    expect(git().byCwd[CWD]?.commitError).toBe('husky - pre-commit hook exited with code 1');
    expect(statusSpy).toHaveBeenCalledTimes(1);   // no reload after a failure

    await expect(git().commit(CWD, 'fix')).resolves.toEqual({ ok: false, error: 'cwd is not a project' });
    expect(git().byCwd[CWD]?.commitError).toBe('cwd is not a project');
    git().clearCommitError(CWD);
    expect(git().byCwd[CWD]?.commitError).toBeUndefined();
  });
});
