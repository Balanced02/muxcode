// Home (DESIGN §6.4; A J0H63, R1 "Project" wording): greeting from git user.name, subline, New project ⌘N, availability notices for
// default accounts, the projects list ("Continue where you left off"), recent repositories on this Mac, a drop zone (folder drop →
// projects.add; ⌘V with a Git URL → New project pre-filled) and the resizable right column (Accounts + Recent activity).

import { ChevronRight, FolderGit2, FolderOpen, FolderPlus, GitBranch, Plus, RefreshCw, Timer } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { Account, RecentRepo } from '@shared/models';
import { accountMonogram } from '@shared/accounts';
import { accountTintStyle, paletteColor } from '../../lib/accountColor';
import { cn } from '../../lib/cn';
import { timeAgo, tildify } from '../../lib/format';
import { shortcutGlyph } from '../../lib/shortcuts';
import { useAccountsStore } from '../../state/accountsStore';
import { useAppStore } from '../../state/appStore';
import { useProjectsStore } from '../../state/projectsStore';
import { selectAnyOverlayOpen, useUiStore } from '../../state/uiStore';
import { useUsageStore } from '../../state/usageStore';
import { SplitPane } from '../layout/ResizablePanes';
import { AccountMonogram } from '../ui/Account';
import { StatusDot } from '../ui/Badge';
import { Button } from '../ui/Button';
import { SectionLabel } from '../ui/SectionLabel';
import { Banner, EmptyState, Skeleton } from '../ui/Surfaces';
import { DisconnectedAccountCard, LimitedDefaultsBanner } from './AvailabilityNotice';
import { HomeRail } from './HomeRail';
import { defaultAccountIssues, greetingFor, homeSubline, projectActivities, type ProjectActivity } from './homeModel';
import { addDroppedFolders, addProjectPath, isFileDrag, looksLikeGitUrl, openNewProjectWithUrl, pickAndAddProject } from './projectActions';
import { useGitSummaries, type GitSummary } from './useGitSummary';

const PROJECTS_PREVIEW = 5;
const REPOS_PREVIEW = 6;
/** Below this width the right column hides (the main column keeps its content readable). */
const RAIL_MIN_CONTAINER = 780;

function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

function useElementWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => setWidth(entries[0]?.contentRect.width ?? el.getBoundingClientRect().width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

export function HomeView() {
  const now = useNow();
  const [containerRef, width] = useElementWidth<HTMLDivElement>();
  const showRail = width === 0 || width >= RAIL_MIN_CONTAINER;

  // ⌘V with a Git URL anywhere on Home (not while typing in a field or with an overlay open) → New project, clone tab pre-filled.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented || selectAnyOverlayOpen(useUiStore.getState())) return;
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (!looksLikeGitUrl(text)) return;
      e.preventDefault();
      openNewProjectWithUrl(text);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  return (
    <div ref={containerRef} className="flex min-h-0 min-w-0 flex-1" data-testid="home-view">
      <SplitPane
        direction="horizontal"
        side="end"
        storageKey="homeRail"
        defaultSize={288}
        minSize={240}
        maxSize={400}
        minOtherSize={480}
        label="Resize accounts and activity"
        className="flex-1"
      >
        <HomeMain now={now} />
        {showRail ? <HomeRail now={now} /> : null}
      </SplitPane>
    </div>
  );
}

function HomeMain({ now }: { now: number }) {
  const appInfo = useAppStore((s) => s.appInfo);
  const settings = useAppStore((s) => s.settings);
  const accounts = useAccountsStore((s) => s.accounts);
  const usage = useUsageStore((s) => s.states);
  const projects = useProjectsStore((s) => s.projects);
  const summaries = useProjectsStore((s) => s.summaries);
  const projectsStatus = useProjectsStore((s) => s.status.projects);
  const projectsError = useProjectsStore((s) => s.errors.projects);
  const setNewWorkspaceOpen = useUiStore((s) => s.setNewWorkspaceOpen);

  const activities = useMemo(() => projectActivities(projects, summaries), [projects, summaries]);
  const latest = useMemo(() => [...summaries].sort((a, b) => b.conversation.updatedAt - a.conversation.updatedAt)[0], [summaries]);
  const latestAlias = accounts.find((a) => a.id === latest?.accountId)?.alias;
  const issues = useMemo(() => defaultAccountIssues(accounts, usage, projects, settings, now), [accounts, usage, projects, settings, now]);

  return (
    <div className="@container flex min-h-0 flex-1 flex-col overflow-y-auto" data-testid="home-main">
      <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-[22px] px-8 pt-7 pb-10">
        <header className="flex items-center gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-[5px]">
            <h1 className="truncate text-[24px] leading-[1.2] font-semibold tracking-[-0.3px] text-text">{greetingFor(appInfo?.git?.userName, now)}</h1>
            <p className="text-[13px] text-text-2">{homeSubline(projects.length, latest, latestAlias, now)}</p>
          </div>
          <Button variant="primary" icon={Plus} shortcut={shortcutGlyph('newWorkspace')} onClick={() => setNewWorkspaceOpen(true)}>
            New project
          </Button>
        </header>

        {issues.disconnected.map((a) => <DisconnectedAccountCard key={a.id} account={a} />)}
        <LimitedDefaultsBanner limited={issues.limited} now={now} />

        <ProjectsSection
          activities={activities}
          accounts={accounts}
          loading={projectsStatus === 'loading' && projects.length === 0}
          error={projects.length === 0 ? projectsError : undefined}
          home={appInfo?.home}
          now={now}
        />
        <RecentReposSection home={appInfo?.home} now={now} />
        <DropZone />
      </div>
    </div>
  );
}

function ProjectsSection({ activities, accounts, loading, error, home, now }: {
  activities: ProjectActivity[]; accounts: Account[]; loading: boolean; error?: string; home?: string; now: number;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? activities : activities.slice(0, PROJECTS_PREVIEW);
  // git.status only for the rows on screen: 50 projects must not start 50 git processes when Home opens.
  const shownPaths = shown.map((a) => a.project.path).join('\n');
  const git = useGitSummaries(useMemo(() => (shownPaths ? shownPaths.split('\n') : []), [shownPaths]));

  return (
    <section aria-labelledby="home-projects-title" className="flex flex-col gap-2">
      <SectionLabel
        as="h2"
        id="home-projects-title"
        className="px-0.5 pt-1"
        action={activities.length > PROJECTS_PREVIEW ? (
          <button type="button" onClick={() => setAll((v) => !v)} className="rounded-[5px] px-1 text-[11px] text-text-3 hover:text-text-2">
            {all ? 'Show fewer' : `View all ${activities.length}`}
          </button>
        ) : undefined}
      >
        Continue where you left off
      </SectionLabel>
      {loading ? (
        <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading projects">
          {[0, 1, 2].map((i) => <Skeleton key={i} height={68} rounded="md" />)}
        </div>
      ) : error ? (
        <Banner
          tone="error"
          title="Couldn't load projects"
          actions={
            <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => void useProjectsStore.getState().load()}>
              Retry
            </Button>
          }
        >
          <span className="selectable font-mono text-[11.5px]">{error}</span>
        </Banner>
      ) : activities.length === 0 ? (
        <div className="rounded-[11px] border border-border bg-surface">
          {/* Secondary: the header's New project stays the one primary action on an empty Home (R1 project wording). */}
          <EmptyState
            icon={FolderOpen}
            action={
              <Button variant="secondary" icon={FolderPlus} onClick={() => void pickAndAddProject()}>
                Add project…
              </Button>
            }
          >
            Add a project folder to start working with Claude.
          </EmptyState>
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {shown.map((a, i) => (
            <li key={a.project.id}>
              <ProjectRow activity={a} accounts={accounts} git={git[a.project.path]} home={home} now={now} index={i} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ProjectRow({ activity, accounts, git, home, now, index }: {
  activity: ProjectActivity; accounts: Account[]; git?: GitSummary; home?: string; now: number; index: number;
}) {
  const navigate = useUiStore((s) => s.navigate);
  const { project, sessions, accountIds, running, awaiting, lastActivity } = activity;
  const color = accounts.find((a) => a.id === project.defaultAccountId)?.color ?? paletteColor(index);
  const sessionAccounts = accountIds.map((id) => accounts.find((a) => a.id === id)).filter((a): a is Account => !!a);
  const path = tildify(project.path, home);
  const sessionsLabel = `${sessions.length} ${sessions.length === 1 ? 'session' : 'sessions'}`;

  return (
    <button
      type="button"
      onClick={() => navigate({ name: 'workspace', projectId: project.id })}
      aria-label={`${project.name}, ${path}${git?.branch ? `, ${git.branch}` : ''}${git?.uncommitted ? `, ${git.uncommitted} uncommitted` : ''}, ${sessionsLabel}`}
      className="group flex h-[68px] w-full min-w-0 items-center gap-3.5 rounded-[11px] border border-border bg-surface px-3.5 text-left transition-colors duration-150 hover:border-border-strong hover:bg-surface-2"
    >
      <span
        aria-hidden
        className="flex size-[34px] shrink-0 items-center justify-center rounded-[9px] text-[12px] font-bold"
        style={accountTintStyle(color)}
      >
        {accountMonogram(project.name)}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-[14px] leading-[18px] font-semibold text-text">{project.name}</span>
        <span className="flex min-w-0 items-center gap-2 text-[10.5px] leading-[14px] whitespace-nowrap">
          {/* The path truncates first: a long path must not squeeze the branch name to one letter. */}
          <span className="hidden min-w-0 shrink-[1000] truncate font-mono text-text-3 @min-[600px]:inline">{path}</span>
          {git?.branch && (
            <>
              <span aria-hidden className="hidden text-text-4 @min-[600px]:inline">·</span>
              <span className="flex min-w-0 shrink items-center gap-1">
                <GitBranch aria-hidden size={10} className="shrink-0 text-text-4" />
                <span className="truncate font-mono text-text-2">{git.branch}</span>
              </span>
            </>
          )}
          {!!git?.uncommitted && (
            <>
              <span aria-hidden className="text-text-4">·</span>
              <span className="shrink-0 text-warning">{git.uncommitted} uncommitted</span>
            </>
          )}
        </span>
      </span>
      <span className="hidden shrink-0 items-center gap-2 @min-[620px]:flex">
        <span className="text-[11px] text-text-2">{sessionsLabel}</span>
        {sessionAccounts.length > 0 && (
          <span className="flex items-center gap-[3px]">
            {sessionAccounts.slice(0, 3).map((a) => (
              <AccountMonogram key={a.id} account={a} size={17} decorative />
            ))}
            {sessionAccounts.length > 3 && <span className="text-[10px] text-text-3">+{sessionAccounts.length - 3}</span>}
          </span>
        )}
        {awaiting > 0 ? (
          <Timer role="img" aria-label={`${awaiting} awaiting you`} size={13} strokeWidth={2} className="text-warning" />
        ) : running > 0 ? (
          <StatusDot tone="success" pulse label={`${running} running`} />
        ) : null}
      </span>
      <span className="hidden w-[78px] shrink-0 text-right text-[11px] text-text-3 @min-[480px]:block">{timeAgo(lastActivity, now, 'long')}</span>
      <ChevronRight aria-hidden size={15} className="shrink-0 text-text-4 transition-colors group-hover:text-text-3" />
    </button>
  );
}

function RecentReposSection({ home, now }: { home?: string; now: number }) {
  const repos = useProjectsStore((s) => s.recentRepos);
  const status = useProjectsStore((s) => s.status.recentRepos);
  const projects = useProjectsStore((s) => s.projects);
  const roots = useAppStore((s) => s.settings?.reposRoots);
  const navigate = useUiStore((s) => s.navigate);
  const root = roots?.[0];

  if (status === 'error' || (status === 'ready' && repos.length === 0 && !root)) return null;

  const open = (repo: RecentRepo) => {
    const existing = projects.find((p) => p.path === repo.path);
    if (existing) navigate({ name: 'workspace', projectId: existing.id });
    else void addProjectPath(repo.path, { navigate: true });
  };

  return (
    <section aria-labelledby="home-repos-title" className="flex flex-col gap-0.5">
      <SectionLabel
        as="h2"
        id="home-repos-title"
        className="px-0.5 pt-1 pb-1"
        action={root ? <span className="block max-w-[280px] truncate font-mono text-[11px] text-text-3" title={root}>{tildify(root, home)}</span> : undefined}
      >
        Recent projects
      </SectionLabel>
      {status === 'loading' && repos.length === 0 ? (
        <div className="flex flex-col gap-3 px-3 py-2" aria-busy="true" aria-label="Loading repositories">
          <Skeleton height={12} />
          <Skeleton height={12} width="80%" />
        </div>
      ) : repos.length === 0 ? (
        <p className="px-3 py-2 text-[12px] text-text-3">No git repositories found{root ? ` in ${tildify(root, home)}` : ''}.</p>
      ) : (
        <ul className="flex flex-col">
          {repos.slice(0, REPOS_PREVIEW).map((repo) => (
            <li key={repo.path}>
              <button
                type="button"
                onClick={() => open(repo)}
                title={tildify(repo.path, home)}
                className="group flex h-10 w-full min-w-0 items-center gap-3 rounded-control px-3 text-left transition-colors duration-150 hover:bg-surface-2"
              >
                <FolderGit2 aria-hidden size={14} className="shrink-0 text-text-3" />
                <span className="w-[170px] min-w-0 shrink truncate font-mono text-[11.5px] text-text">{repo.name}</span>
                <span className="hidden w-[150px] shrink-0 truncate font-mono text-[10.5px] text-text-3 @min-[640px]:block">{repo.branch ?? ''}</span>
                <span className="hidden min-w-0 flex-1 truncate text-[11.5px] text-text-3 @min-[440px]:block">{repo.lastCommitSubject ?? ''}</span>
                <span className="ml-auto shrink-0 text-[10.5px] text-text-4">{repo.lastCommitAt ? timeAgo(repo.lastCommitAt, now, 'short') : ''}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DropZone() {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  return (
    <button
      type="button"
      onClick={() => void pickAndAddProject()}
      onDragEnter={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        e.stopPropagation();
        depth.current += 1;
        setOver(true);
      }}
      onDragOver={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(e) => {
        if (!isFileDrag(e)) return;
        e.stopPropagation();
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setOver(false);
      }}
      onDrop={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        e.stopPropagation();
        depth.current = 0;
        setOver(false);
        void addDroppedFolders(e);
      }}
      aria-label="Add a project: choose a folder, drop one here, or paste a Git URL"
      data-testid="home-drop-zone"
      className={cn(
        'flex h-[84px] w-full shrink-0 flex-col items-center justify-center gap-[7px] rounded-[11px] border border-dashed text-center transition-colors duration-150',
        over ? 'border-primary bg-[color-mix(in_srgb,var(--mux-primary)_8%,var(--mux-bg))]' : 'border-border-strong bg-tool-card hover:border-text-4',
      )}
    >
      <FolderPlus aria-hidden size={18} className={over ? 'text-primary' : 'text-text-4'} />
      <span className={cn('text-[12px]', over ? 'text-text' : 'text-text-3')}>{over ? 'Drop to add the project' : 'Drop a folder here to add a project'}</span>
      <span className="text-[11px] text-text-4">or paste a Git URL with ⌘V</span>
    </button>
  );
}
