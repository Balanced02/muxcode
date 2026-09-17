import { CircleAlert, FolderGit2, GitCommitHorizontal, ListFilter, RefreshCw, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { repoPathInCwd } from '@shared/files';
import type { GitFileChange } from '@shared/models';
import { cn } from '../../lib/cn';
import { formatLineStats, tildify } from '../../lib/format';
import { useAppStore } from '../../state/appStore';
import { filterChanges, GIT_FILTERS, sumChanges, useGitFilter, useGitStatus, useGitStore, type GitFilter } from '../../state/gitStore';
import { useSessionStore } from '../../state/sessionStore';
import { useProjectsStore } from '../../state/projectsStore';
import { useUiStore } from '../../state/uiStore';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '../ui/DropdownMenu';
import { EmptyState, Skeleton } from '../ui/Surfaces';
import { ChangeRow } from './ChangeRow';
import { CommitBox } from './CommitBox';
import { DiffDrawer } from './DiffDrawer';
import { PanelIconButton } from './PanelIconButton';

export interface ChangesPanelProps {
  conversationId: string;
  /** Where the diff drawer anchors (the right panel). Default: this panel. */
  drawerAnchorRef?: RefObject<HTMLElement | null>;
  className?: string;
  /** No commit box (the session's Git tab is open and has its own): one commit control on screen, not two. */
  hideCommit?: boolean;
}

const FILTER_LABEL: Record<GitFilter, string> = { all: 'All changes', staged: 'Staged', unstaged: 'Unstaged' };

/** A change row is 32 px high, and the list puts 1 px between rows. */
export const CHANGE_ROW_HEIGHT = 32;
export const CHANGE_ROW_PITCH = CHANGE_ROW_HEIGHT + 1;
/** Longer lists render only the rows in view plus an overscan (a stray node_modules or build dir can list thousands of files). */
export const VIRTUALIZE_CHANGES_AFTER = 150;
const OVERSCAN_ROWS = 12;
/** Viewport height assumed before the list has been measured (hidden, jsdom). */
const UNMEASURED_VIEWPORT = 640;

/** Rows [start, end) of a virtualised change list to render for the scroll position. */
export function visibleChangeRange(scrollTop: number, viewportHeight: number, count: number, overscan = OVERSCAN_ROWS): { start: number; end: number } {
  const top = Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0);
  const height = viewportHeight > 0 ? viewportHeight : UNMEASURED_VIEWPORT;
  const first = Math.min(count, Math.floor(top / CHANGE_ROW_PITCH));
  const start = Math.max(0, first - overscan);
  const end = Math.min(count, Math.max(start, Math.ceil((top + height) / CHANGE_ROW_PITCH) + overscan));
  return { start, end };
}

/**
 * DESIGN §4 Changes panel (A SrMh4 right column, top): header "Changes" · count · +x −y · filter · refresh, the change rows,
 * and the commit box. git.status(cwd) is watched while mounted and refetched on git.changed. A row opens the diff drawer.
 */
export function ChangesPanel({ conversationId, drawerAnchorRef, className, hideCommit }: ChangesPanelProps) {
  // The summaries list a session a moment after it is created; the open session's own record covers that moment.
  const summaryConversation = useProjectsStore((s) => s.summaries.find((x) => x.conversation.id === conversationId)?.conversation);
  const openConversation = useSessionStore((s) => s.sessions[conversationId]?.conversation);
  const conversation = summaryConversation ?? openConversation;
  const summariesStatus = useProjectsStore((s) => s.status.summaries);
  const summariesError = useProjectsStore((s) => s.errors.summaries);
  const cwd = conversation?.cwd;
  const git = useGitStatus(cwd);
  const load = useGitStore((s) => s.load);
  const filter = useGitFilter(cwd);
  const setFilterFor = useGitStore((s) => s.setFilter);
  const setFilter = (f: GitFilter) => cwd && setFilterFor(cwd, f);
  const navigate = useUiStore((s) => s.navigate);
  const home = useAppStore((s) => s.appInfo?.home);

  const rootRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<string | undefined>();

  const status = git.status;
  const files = useMemo(() => filterChanges(status?.files ?? [], filter), [status, filter]);
  const totals = useMemo(() => sumChanges(files), [files]);
  const selectedFile = selected ? files.find((f) => f.path === selected) : undefined;

  // ---- windowing (long lists) and row focus by index, so ↑/↓/End and the drawer's previous / next reach unrendered rows ----
  const virtual = files.length > VIRTUALIZE_CHANGES_AFTER;
  const [view, setView] = useState({ top: 0, height: 0 });
  const syncView = useCallback((top?: number) => {
    const el = scrollRef.current;
    if (!el) return;
    const next = { top: top ?? el.scrollTop, height: el.clientHeight };
    setView((v) => (v.top === next.top && v.height === next.height ? v : next));
  }, []);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !virtual) return;
    const onScroll = () => syncView();
    syncView();
    el.addEventListener('scroll', onScroll, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onScroll);
    ro?.observe(el);
    return () => {
      el.removeEventListener('scroll', onScroll);
      ro?.disconnect();
    };
  }, [virtual, syncView]);
  const range = virtual ? visibleChangeRange(view.top, view.height, files.length) : { start: 0, end: files.length };

  const rowButton = (path: string) =>
    [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-path]') ?? [])].find((b) => b.dataset.path === path);
  /** Scroll the list so row `index` is fully visible (rows sit at index × pitch inside the scroller). */
  const revealRow = useCallback((index: number) => {
    const el = scrollRef.current;
    if (!el || index < 0) return;
    const top = index * CHANGE_ROW_PITCH;
    const bottom = top + CHANGE_ROW_HEIGHT;
    const height = el.clientHeight > 0 ? el.clientHeight : UNMEASURED_VIEWPORT;   // same assumption as visibleChangeRange
    let next = el.scrollTop;
    if (top < next) next = top;
    else if (bottom > next + height) next = bottom - height;
    if (next !== el.scrollTop) el.scrollTop = next;
    syncView(next);
  }, [syncView]);
  const pendingFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (pendingFocus.current === null) return;
    const button = rowButton(pendingFocus.current);
    if (!button) return;
    pendingFocus.current = null;
    button.focus();
  });

  // The drawer closes when its file leaves the list (committed, reverted, filtered out).
  useEffect(() => {
    if (selected && status && !selectedFile) setSelected(undefined);
  }, [selected, selectedFile, status]);

  const close = useCallback(() => setSelected(undefined), []);
  // Clicks anywhere in the Changes pane (rows, filter, refresh, commit box) keep the drawer open.
  const insideRefs = useMemo(() => [rootRef], []);
  const openInGitTab = useCallback(
    (path: string) => {
      setSelected(undefined);
      navigate({ name: 'session', conversationId, tab: 'git' }, { query: { file: path } });
    },
    [navigate, conversationId],
  );
  // Repo-root paths become session-folder paths for the Files tab (undefined: outside the folder).
  const openInEditor = useCallback(
    (path: string) => {
      const inCwd = cwd ? repoPathInCwd(git.status?.root, cwd, path) : undefined;
      if (inCwd === undefined) return;
      setSelected(undefined);
      navigate({ name: 'session', conversationId, tab: 'files' }, { query: { file: inCwd } });
    },
    [navigate, conversationId, cwd, git.status?.root],
  );
  const select = useCallback(
    (path: string) => {
      setSelected(path);
      revealRow(files.findIndex((f) => f.path === path));
    },
    [files, revealRow],
  );

  const onListKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    const path = (e.target as HTMLElement).closest?.<HTMLButtonElement>('button[data-path]')?.dataset.path;
    const i = path === undefined ? -1 : files.findIndex((f) => f.path === path);
    if (i < 0) return;
    const page = Math.max(1, Math.floor((scrollRef.current?.clientHeight ?? 0) / CHANGE_ROW_PITCH) - 1);
    let j: number;
    if (e.key === 'ArrowDown') j = i + 1;
    else if (e.key === 'ArrowUp') j = i - 1;
    else if (e.key === 'PageDown') j = i + page;
    else if (e.key === 'PageUp') j = i - page;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = files.length - 1;
    else return;
    e.preventDefault();
    j = Math.max(0, Math.min(files.length - 1, j));
    const target = files[j]!;
    revealRow(j);
    const button = rowButton(target.path);
    if (button) button.focus();
    else pendingFocus.current = target.path;   // rendered by the next pass of the window
    // With the drawer open, the preview follows the focused row.
    if (selected) setSelected(target.path);
  };

  const busy = git.refreshing || git.loadStatus === 'loading';
  const count = files.length;

  let body: ReactNode;
  if (!conversation) {
    body =
      summariesStatus === 'error' ? (
        <PanelMessage icon={CircleAlert} tone="error" title="Couldn't load this session">
          {summariesError}
        </PanelMessage>
      ) : summariesStatus === 'ready' ? (
        <PanelMessage icon={CircleAlert} title="Session not found" />
      ) : (
        <RowSkeletons />
      );
  } else if (!status) {
    body =
      git.loadStatus === 'error' ? (
        <PanelMessage
          icon={CircleAlert}
          tone="error"
          title="Couldn't read git status"
          action={<Button size="sm" variant="secondary" icon={RotateCw} onClick={() => cwd && void load(cwd)}>Try again</Button>}
        >
          <span className="selectable font-mono text-[11px] break-words">{git.error}</span>
        </PanelMessage>
      ) : (
        <RowSkeletons />
      );
  } else if (!status.isRepo) {
    body = (
      <PanelMessage icon={FolderGit2} title="Not a git repository">
        <span className="font-mono text-[11px]">{tildify(cwd ?? '', home)}</span>
      </PanelMessage>
    );
  } else if (status.files.length === 0) {
    body = (
      <PanelMessage icon={GitCommitHorizontal} title="No changes">
        Working tree clean{status.branch ? <> on <span className="font-mono text-[11px]">{status.branch}</span></> : null}
      </PanelMessage>
    );
  } else if (files.length === 0) {
    body = (
      <PanelMessage
        icon={ListFilter}
        title={filter === 'staged' ? 'No staged changes' : 'No unstaged changes'}
        action={<Button size="sm" variant="secondary" onClick={() => setFilter('all')}>Show all changes</Button>}
      />
    );
  } else {
    body = (
      <ul
        ref={listRef}
        aria-label="Changed files"
        className="flex flex-col gap-px px-2 pb-2"
        style={virtual ? { paddingTop: range.start * CHANGE_ROW_PITCH, paddingBottom: (files.length - range.end) * CHANGE_ROW_PITCH + 8 } : undefined}
        data-virtual={virtual || undefined}
        onKeyDown={onListKeyDown}
      >
        {files.slice(range.start, range.end).map((f: GitFileChange, i) => (
          <li key={f.path} aria-setsize={virtual ? files.length : undefined} aria-posinset={virtual ? range.start + i + 1 : undefined}>
            <ChangeRow file={f} selected={f.path === selected} onClick={() => setSelected((cur) => (cur === f.path ? undefined : f.path))} />
          </li>
        ))}
      </ul>
    );
  }

  return (
    <section ref={rootRef} aria-label="Changes" className={cn('flex min-h-0 flex-1 flex-col', className)} data-testid="changes-panel">
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-border pr-2 pl-3">
        <h2 className="text-[12.5px] leading-none font-semibold text-text">Changes</h2>
        {status?.isRepo && <Badge variant="count">{count}</Badge>}
        <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-text-4 tabular">
          {status?.isRepo && count > 0 ? formatLineStats(totals.additions, totals.deletions) : ''}
        </span>
        <div className="flex shrink-0 items-center">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <PanelIconButton
              icon={ListFilter}
              label={filter === 'all' ? 'Filter changes' : `Filter: ${FILTER_LABEL[filter]}`}
              active={filter !== 'all'}
              disabled={!status?.isRepo}
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[180px]">
            <DropdownMenuLabel>Show</DropdownMenuLabel>
            {GIT_FILTERS.map((f) => (
              <DropdownMenuItem
                key={f}
                checked={filter === f}
                meta={status ? String(filterChanges(status.files, f).length) : undefined}
                onSelect={() => setFilter(f)}
              >
                {FILTER_LABEL[f]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <PanelIconButton icon={RefreshCw} label="Refresh changes" spinning={busy} disabled={!cwd} onClick={() => cwd && void load(cwd)} />
        </div>
      </header>

      {git.error && status && (
        <div role="status" className="flex shrink-0 items-center gap-2 border-b border-border-soft px-3 py-1.5 text-[11.5px] text-warning">
          <CircleAlert size={12} aria-hidden className="shrink-0" />
          <span className="min-w-0 flex-1 truncate" title={git.error}>Couldn't refresh: {git.error}</span>
          <button type="button" className="shrink-0 font-semibold text-text-2 hover:text-text" onClick={() => cwd && void load(cwd)}>
            Retry
          </button>
        </div>
      )}

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto" data-testid="changes-list">
        {body}
      </div>

      {cwd && status?.isRepo && !hideCommit && <CommitBox cwd={cwd} status={status} sessionTitle={conversation?.title} />}

      {cwd && selectedFile && (
        <DiffDrawer
          cwd={cwd}
          file={selectedFile}
          files={files}
          version={git.version}
          anchorRef={drawerAnchorRef ?? rootRef}
          insideRefs={insideRefs}
          onClose={close}
          onSelect={select}
          onOpenInGitTab={openInGitTab}
          {...(repoPathInCwd(git.status?.root, cwd, selectedFile.path) !== undefined ? { onOpenInEditor: openInEditor } : {})}
        />
      )}
    </section>
  );
}

function PanelMessage(props: Parameters<typeof EmptyState>[0]) {
  return <EmptyState size="sm" {...props} className={cn('min-h-full', props.className)} />;
}

function RowSkeletons() {
  return (
    <div className="flex flex-col gap-px px-2" aria-busy="true" aria-label="Loading changes">
      {[62, 74, 48, 58, 80, 40].map((w, i) => (
        <div key={i} className="flex h-8 items-center gap-2 px-2">
          <Skeleton width={15} height={15} />
          <Skeleton height={9} width={`${w}%`} />
        </div>
      ))}
    </div>
  );
}
