// Git tab (DESIGN §0 R2, §5; A SrMh4 language): branch + ahead/behind header, file list | diff split (SplitPane "gitTab.list"),
// the Changes-panel commit box under the list (panels/CommitBox), and the selected file's diff via git.diff. Status comes from the
// shared gitStore (git.status + git.changed while watched). `?file=<path>` in the route selects a file (Changes panel "Open in Git tab").

import { ArrowDown, ArrowUp, CircleAlert, FolderGit2, GitBranch, GitCompareArrows, RotateCw, SearchCheck } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { GitDiff } from '@shared/models';
import { errorMessage } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { formatLineStats, plural, tildify } from '../../../lib/format';
import { useAppStore } from '../../../state/appStore';
import { printablePath, useGitStatus, useGitStore } from '../../../state/gitStore';
import { PANE_SIZES, useUiStore } from '../../../state/uiStore';
import { SplitPane } from '../../layout/ResizablePanes';
import { ChangeRow } from '../../panels/ChangeRow';
import { CommitBox } from '../../panels/CommitBox';
import { Button } from '../../ui/Button';
import { DiffView } from '../../ui/DiffView';
import { IconButton } from '../../ui/IconButton';
import { EmptyState, Skeleton } from '../../ui/Surfaces';

export interface GitTabProps {
  cwd?: string;
  sessionTitle?: string;
}

export function GitTab({ cwd, sessionTitle }: GitTabProps) {
  const git = useGitStatus(cwd);
  const load = useGitStore((s) => s.load);
  const home = useAppStore((s) => s.appInfo?.home);
  const queryFile = useUiStore((s) => s.query.file);
  const status = git.status;
  const files = useMemo(() => status?.files ?? [], [status]);
  const [picked, setPicked] = useState<string | undefined>(queryFile);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (queryFile) setPicked(queryFile);
  }, [queryFile]);

  const selected = files.find((f) => f.path === picked) ?? files[0];

  if (!cwd || git.loadStatus === 'idle' || (git.loadStatus === 'loading' && !status)) return <GitSkeleton />;
  if (!status) {
    return (
      <EmptyState
        className="flex-1"
        icon={CircleAlert}
        tone="error"
        title="Couldn't read the repository"
        action={<Button variant="secondary" icon={RotateCw} onClick={() => void load(cwd)}>Try again</Button>}
      >
        <span className="selectable font-mono text-[11.5px]">{git.error}</span>
      </EmptyState>
    );
  }
  if (!status.isRepo) {
    return (
      <EmptyState className="flex-1" icon={FolderGit2} title="Not a git repository">
        <span className="font-mono text-[11.5px]">{tildify(cwd, home)}</span>
      </EmptyState>
    );
  }

  const onListKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const i = files.findIndex((f) => f.path === selected?.path);
    const next = files[Math.min(files.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (!next) return;
    setPicked(next.path);
    listRef.current?.querySelector<HTMLButtonElement>(`button[data-path="${CSS.escape(next.path)}"]`)?.focus();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="git-tab">
      <div className="flex h-10 shrink-0 items-center gap-2.5 border-b border-border px-4">
        <GitBranch size={13} aria-hidden className="shrink-0 text-text-3" />
        <span className="min-w-0 truncate font-mono text-[12px] font-medium text-text" title={status.branch}>
          {status.branch ?? (status.head ? `detached at ${status.head}` : 'no branch')}
        </span>
        {status.upstream && <span className="hidden min-w-0 truncate font-mono text-[11px] text-text-4 min-[1180px]:inline">{status.upstream}</span>}
        <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10.5px] text-text-3 tabular" aria-label={`${status.ahead} ahead, ${status.behind} behind`}>
          <span className={cn('inline-flex items-center gap-0.5', status.ahead > 0 && 'text-text-2')}><ArrowUp size={10} aria-hidden />{status.ahead}</span>
          <span className={cn('inline-flex items-center gap-0.5', status.behind > 0 && 'text-warning')}><ArrowDown size={10} aria-hidden />{status.behind}</span>
        </span>
        <span className="flex-1" />
        {files.length > 0 && (
          <span className="shrink-0 text-[11px] text-text-3">
            {plural(files.length, 'file')} · <span className="font-mono text-[10.5px]">{formatLineStats(status.additions, status.deletions)}</span>
          </span>
        )}
        <IconButton icon={RotateCw} label="Refresh" size="sm" loading={git.refreshing} onClick={() => void load(cwd)} />
      </div>
      {git.error && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-border bg-error-soft px-4 py-1.5 text-[11.5px] text-error-text">
          <CircleAlert size={12} aria-hidden />
          <span className="min-w-0 truncate">{git.error}</span>
        </div>
      )}
      {files.length === 0 ? (
        <EmptyState className="flex-1" icon={SearchCheck} title="Working tree clean">
          Nothing to commit on <span className="font-mono text-[12px]">{status.branch ?? 'this branch'}</span>.
        </EmptyState>
      ) : (
        <SplitPane
          direction="horizontal"
          side="start"
          storageKey="gitTab.list"
          defaultSize={PANE_SIZES.listPreview.default}
          minSize={PANE_SIZES.listPreview.min}
          maxSize={PANE_SIZES.listPreview.max}
          minOtherSize={240}
          label="Resize file list"
          className="min-h-0 flex-1"
        >
          <div className="flex min-h-0 flex-1 flex-col bg-surface">
            <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-1.5" role="list" aria-label="Changed files" onKeyDown={onListKeyDown}>
              {files.map((f) => (
                <div role="listitem" key={f.path}>
                  <ChangeRow file={f} selected={f.path === selected?.path} onClick={() => setPicked(f.path)} />
                </div>
              ))}
            </div>
            <CommitBox cwd={cwd} status={status} sessionTitle={sessionTitle} focusable filter="all" />
          </div>
          <FileDiff cwd={cwd} path={selected?.path} oldPath={selected?.oldPath} version={git.version} />
        </SplitPane>
      )}
    </div>
  );
}

function FileDiff({ cwd, path, oldPath, version }: { cwd: string; path?: string; oldPath?: string; version: number }) {
  const loadDiff = useGitStore((s) => s.loadDiff);
  const [state, setState] = useState<{ key: string; path?: string; diff?: GitDiff; error?: string }>({ key: '' });
  const [attempt, setAttempt] = useState(0);
  const key = `${path}\u0000${version}\u0000${attempt}`;

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    loadDiff(cwd, path).then(
      (diff) => !cancelled && setState({ key, path, diff }),
      (err) => !cancelled && setState({ key, path, error: errorMessage(err) }),
    );
    return () => {
      cancelled = true;
    };
  }, [cwd, path, key, loadDiff]);

  if (!path) {
    return <EmptyState className="flex-1" size="sm" icon={GitCompareArrows} title="Select a file">Its diff shows here.</EmptyState>;
  }
  // Keep the previous diff of the same file on screen while a refresh loads (no flash on git.changed).
  const current = state.key === key || state.path === path ? state : undefined;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4" data-testid="git-diff">
      {!current ? (
        <div className="flex flex-col gap-2 rounded-card border border-border bg-terminal p-3" aria-busy="true" aria-label="Loading diff">
          <Skeleton height={12} width="40%" />
          <Skeleton lines={8} height={10} />
        </div>
      ) : current.error ? (
        <EmptyState
          size="sm"
          icon={CircleAlert}
          tone="error"
          title="Couldn't load the diff"
          action={<Button variant="secondary" size="sm" icon={RotateCw} onClick={() => setAttempt((n) => n + 1)}>Try again</Button>}
        >
          <span className="selectable font-mono text-[11px]">{current.error}</span>
        </EmptyState>
      ) : current.diff ? (
        <>
          {oldPath && oldPath !== path && (
            <p className="mb-2 min-w-0 truncate text-[11.5px] text-text-3" data-testid="git-diff-renamed">
              Renamed from <span className="font-mono whitespace-pre text-text-2">{printablePath(oldPath)}</span>
            </p>
          )}
          {current.diff.binary ? (
            <EmptyState size="sm" icon={GitCompareArrows} title="Binary file">
              <span className="font-mono text-[11px]">{path}</span> has no text diff.
            </EmptyState>
          ) : current.diff.patch.trim() === '' ? (
            <EmptyState size="sm" icon={GitCompareArrows} title="No textual changes">
              <span className="font-mono text-[11px]">{path}</span>
            </EmptyState>
          ) : (
            <DiffView path={path} patch={current.diff.patch} collapseAfter={0} copyText={current.diff.patch} className="min-w-0 shrink-0" />
          )}
          {current.diff.truncated && <p className="mt-2 text-center text-[11.5px] text-text-3">The diff is too large and was cut off.</p>}
        </>
      ) : null}
    </div>
  );
}

function GitSkeleton() {
  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-busy="true" aria-label="Loading repository">
      <div className="flex h-10 items-center gap-2.5 border-b border-border px-4">
        <Skeleton height={12} width={160} />
      </div>
      <div className="flex flex-col gap-2 p-3" style={{ width: PANE_SIZES.listPreview.default }}>
        {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} height={22} rounded="md" />)}
      </div>
    </div>
  );
}
