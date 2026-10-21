// Project overview (#/w/<projectId>; ARCHITECTURE §6, DESIGN §6.4 pattern, R1 wording): header with path, branch and uncommitted
// count; its sessions (status mark, title, branch, account monogram, time; not the runs of routines, §5.17); sessions found on this
// Mac to import; project settings (Project default account, allowed accounts) and Remove from MuxCode.

import { ChevronRight, Download, FolderOpen, GitBranch, MessageSquarePlus, Plus, RotateCw, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { Account, DiscoveredSession, Project, SessionSummary } from '@shared/models';
import { accountAvailability, accountMonogram } from '@shared/accounts';
import { grokSessionsUnavailable } from '@shared/providers';
import { accountTintStyle, paletteColor } from '../../lib/accountColor';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';
import { timeAgo, tildify } from '../../lib/format';
import { shortcutGlyph } from '../../lib/shortcuts';
import { useAccountsStore } from '../../state/accountsStore';
import { useAppStore } from '../../state/appStore';
import { useProject, useProjectsStore } from '../../state/projectsStore';
import { useUiStore } from '../../state/uiStore';
import { useUsageStore } from '../../state/usageStore';
import { SessionStatusMark } from '../sidebar/SessionStatusMark';
import { isRoutineSession } from '../sidebar/sidebarModel';
import { AccountMonogram } from '../ui/Account';
import { Button } from '../ui/Button';
import { Checkbox, Switch } from '../ui/Controls';
import { SectionLabel } from '../ui/SectionLabel';
import { Select } from '../ui/Select';
import { EmptyState, Skeleton } from '../ui/Surfaces';
import { ConfirmDialog } from './ConfirmDialog';
import { openNewSessionFor, removeProject, upsertProject } from './projectActions';
import { useGitSummaries, useGitSummary } from './useGitSummary';

export interface WorkspaceViewProps {
  projectId: string;
}

const APP_DEFAULT = '__app_default__';

export function WorkspaceView({ projectId }: WorkspaceViewProps) {
  const project = useProject(projectId);
  const projectsStatus = useProjectsStore((s) => s.status.projects);
  const projectsError = useProjectsStore((s) => s.errors.projects);
  const navigate = useUiStore((s) => s.navigate);

  if (!project) {
    if (projectsStatus === 'error') {
      return (
        <EmptyState
          className="flex-1"
          icon={TriangleAlert}
          tone="error"
          title="Couldn't load projects"
          action={
            <Button variant="secondary" icon={RotateCw} onClick={() => void useProjectsStore.getState().load()}>
              Try again
            </Button>
          }
        >
          <span className="selectable font-mono text-[11.5px]">{projectsError}</span>
        </EmptyState>
      );
    }
    if (projectsStatus === 'loading' || projectsStatus === 'idle') {
      return (
        <div className="flex flex-col gap-4 px-8 py-7" aria-busy="true" aria-label="Loading project">
          <Skeleton height={24} width={240} />
          <Skeleton height={12} width={360} />
          <Skeleton height={160} rounded="md" />
        </div>
      );
    }
    return (
      <EmptyState
        className="flex-1"
        icon={FolderOpen}
        title="Project not found"
        action={
          <Button variant="primary" onClick={() => navigate({ name: 'home' })}>
            Go home
          </Button>
        }
      >
        It may have been removed from MuxCode.
      </EmptyState>
    );
  }
  return <ProjectOverview project={project} />;
}

function ProjectOverview({ project }: { project: Project }) {
  const home = useAppStore((s) => s.appInfo?.home);
  const accounts = useAccountsStore((s) => s.accounts);
  const allSummaries = useProjectsStore((s) => s.summaries);
  const summariesStatus = useProjectsStore((s) => s.status.summaries);
  const projects = useProjectsStore((s) => s.projects);
  const git = useGitSummary(project.path);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const now = Date.now();

  // A routine's run sessions are listed on the Routines page's Runs tab, not here (§5.17).
  const sessions = useMemo(
    () => allSummaries.filter((s) => s.conversation.projectId === project.id && !isRoutineSession(s))
      .sort((a, b) => b.conversation.updatedAt - a.conversation.updatedAt),
    [allSummaries, project.id],
  );
  // A worktree session counts its own folder; loading it here also brings its summary up to date (git.status, §5.8).
  const worktreeGit = useGitSummaries(useMemo(
    () => [...new Set(sessions.map((s) => s.conversation.cwd).filter((cwd) => cwd !== project.path))],
    [sessions, project.path],
  ));
  const color = accounts.find((a) => a.id === project.defaultAccountId)?.color ?? paletteColor(Math.max(0, projects.findIndex((p) => p.id === project.id)));

  // Mark the project as opened (home ordering, "most recent project" for New session).
  useEffect(() => {
    void api.projects.update(project.id, { lastOpenedAt: Date.now() }).then(upsertProject, () => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  return (
    <div className="@container flex min-h-0 flex-1 flex-col overflow-y-auto" data-testid="workspace-view">
      <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-[22px] px-8 pt-7 pb-10">
        <header className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <span aria-hidden className="flex size-[40px] shrink-0 items-center justify-center rounded-[10px] text-[13px] font-bold" style={accountTintStyle(color)}>
            {accountMonogram(project.name)}
          </span>
          <div className="flex min-w-[200px] flex-1 flex-col gap-1">
            <h1 title={project.name} className="truncate text-[22px] leading-[1.2] font-semibold tracking-[-0.2px] text-text">{project.name}</h1>
            {/* One line: the path and the branch shrink (ellipsis), the git state never does. */}
            <p className="flex min-w-0 items-center gap-2 text-[11.5px] leading-4 whitespace-nowrap">
              <span className="selectable min-w-0 shrink truncate font-mono text-text-3" title={project.path}>{tildify(project.path, home)}</span>
              {git?.branch && (
                <>
                  <span aria-hidden className="shrink-0 text-text-4">·</span>
                  <span className="flex min-w-0 shrink items-center gap-1" title={git.branch}>
                    <GitBranch aria-hidden size={11} className="shrink-0 text-text-4" />
                    <span className="truncate font-mono text-text-2">{git.branch}</span>
                  </span>
                </>
              )}
              {git && git.isRepo && (
                <>
                  <span aria-hidden className="shrink-0 text-text-4">·</span>
                  <span className={cn('shrink-0', git.uncommitted ? 'text-warning' : 'text-text-3')}>{git.uncommitted ? `${git.uncommitted} uncommitted` : 'clean'}</span>
                </>
              )}
              {git && !git.isRepo && (
                <>
                  <span aria-hidden className="shrink-0 text-text-4">·</span>
                  <span className="shrink-0 text-text-3">not a git repository</span>
                </>
              )}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="secondary" icon={FolderOpen} onClick={() => void revealProject(project.path)}>
              Reveal in Finder
            </Button>
            <Button
              variant="primary"
              icon={Plus}
              shortcut={shortcutGlyph('newSession')}
              data-new-session-anchor="workspace"
              data-new-session-side="bottom"
              onClick={() => openNewSessionFor(project.id, 'workspace')}
            >
              New session
            </Button>
          </div>
        </header>

        <section aria-labelledby="project-sessions-title" className="flex flex-col gap-2">
          <SectionLabel as="h2" id="project-sessions-title" className="px-0.5" action={sessions.length ? <span>{sessions.length}</span> : undefined}>
            Sessions
          </SectionLabel>
          {summariesStatus === 'loading' && sessions.length === 0 ? (
            <Skeleton height={104} rounded="md" />
          ) : sessions.length === 0 ? (
            <div className="rounded-[11px] border border-border bg-surface">
              <EmptyState
                size="sm"
                icon={MessageSquarePlus}
                title="No sessions yet"
                action={
                  <Button variant="primary" size="sm" icon={Plus} onClick={() => openNewSessionFor(project.id, 'workspace')}>
                    New session
                  </Button>
                }
              >
                Sessions in {project.name} can each run on a different account.
              </EmptyState>
            </div>
          ) : (
            <ul className="divide-y divide-border-soft overflow-hidden rounded-[11px] border border-border bg-surface">
              {sessions.map((s) => (
                <li key={s.conversation.id}>
                  <SessionListRow
                    summary={s}
                    account={accounts.find((a) => a.id === s.accountId)}
                    now={now}
                    projectPath={project.path}
                    uncommitted={worktreeGit[s.conversation.cwd]?.uncommitted}
                  />
                </li>
              ))}
            </ul>
          )}
        </section>

        <DiscoveredSessions project={project} now={now} />

        <ProjectSettings project={project} onRemove={() => setConfirmRemove(true)} />
      </div>

      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={`Remove ${project.name} from MuxCode?`}
        confirmLabel="Remove from MuxCode"
        tone="danger"
        onConfirm={async () => {
          if (!(await removeProject(project))) throw new Error("Couldn't remove the project");
        }}
      >
        MuxCode forgets this project and its session list. The folder, its git history and the Claude transcripts stay on disk.
      </ConfirmDialog>
    </div>
  );
}

async function revealProject(path: string): Promise<void> {
  try {
    await api.app.revealPath(path);
  } catch (err) {
    useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't reveal the folder", detail: errorMessage(err) });
  }
}

function SessionListRow({ summary, account, now, projectPath, uncommitted }: {
  summary: SessionSummary; account?: Account; now: number; projectPath: string; uncommitted?: number;
}) {
  const navigate = useUiStore((s) => s.navigate);
  const { conversation, activity } = summary;
  const branch = summary.branch ?? conversation.worktree?.branch;
  const changed = uncommitted ?? summary.changes?.files ?? 0;
  return (
    <button
      type="button"
      onClick={() => navigate({ name: 'session', conversationId: conversation.id, tab: 'chat' })}
      className="group flex min-h-[54px] w-full min-w-0 items-center gap-3 px-3.5 py-2 text-left transition-colors duration-150 hover:bg-surface-2"
    >
      <SessionStatusMark summary={summary} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-[13px] leading-4 font-medium text-text">{conversation.title}</span>
        <span className="flex min-w-0 items-center gap-2 text-[11px] leading-[14px] text-text-3">
          {branch && (
            <span className="flex min-w-0 shrink items-center gap-1">
              <GitBranch aria-hidden size={10} className={cn('shrink-0', conversation.worktree ? 'text-purple' : 'text-text-4')} />
              <span className="truncate font-mono text-text-2">{branch}</span>
            </span>
          )}
          {branch && activity && <span aria-hidden className="text-text-4">·</span>}
          {activity && <span className="min-w-0 truncate font-mono">{activity.text}</span>}
          {/* The header already counts the project folder; only a worktree has its own changes. */}
          {conversation.cwd !== projectPath && changed > 0 && (
            <>
              <span aria-hidden className="text-text-4">·</span>
              <span className="shrink-0 text-warning">{changed} uncommitted</span>
            </>
          )}
        </span>
      </span>
      {account && (
        <span className="hidden max-w-[200px] shrink-0 items-center gap-1.5 @min-[560px]:flex">
          <AccountMonogram account={account} size={20} decorative />
          <span className="truncate font-mono text-[11.5px] text-text-2">{account.alias}</span>
        </span>
      )}
      <span className="w-[64px] shrink-0 text-right text-[11px] text-text-3">{timeAgo(conversation.updatedAt, now)}</span>
      <ChevronRight aria-hidden size={15} className="shrink-0 text-text-4 group-hover:text-text-3" />
    </button>
  );
}

function DiscoveredSessions({ project, now }: { project: Project; now: number }) {
  const accounts = useAccountsStore((s) => s.accounts);
  const navigate = useUiStore((s) => s.navigate);
  const [found, setFound] = useState<DiscoveredSession[]>([]);
  const [importing, setImporting] = useState<string>();

  useEffect(() => {
    let live = true;
    api.projects.sessions(project.id).then(
      (r) => live && setFound(r.discovered.filter((d) => !d.linkedConversationId)),
      () => live && setFound([]),
    );
    return () => {
      live = false;
    };
  }, [project.id]);

  if (found.length === 0) return null;

  const importSession = async (d: DiscoveredSession) => {
    setImporting(d.sessionId);
    try {
      const c = await api.conversations.importDiscovered(project.id, d);
      setFound((prev) => prev.filter((x) => x.sessionId !== d.sessionId));
      navigate({ name: 'session', conversationId: c.id, tab: 'chat' });
    } catch (err) {
      useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't import the session", detail: errorMessage(err) });
    } finally {
      setImporting(undefined);
    }
  };

  return (
    <section aria-labelledby="project-found-title" className="flex flex-col gap-2">
      <SectionLabel as="h2" id="project-found-title" className="px-0.5" action={<span>Claude Code sessions not in MuxCode yet</span>}>
        Found on this Mac
      </SectionLabel>
      <ul className="divide-y divide-border-soft overflow-hidden rounded-[11px] border border-border bg-surface">
        {found.slice(0, 8).map((d) => {
          const account = accounts.find((a) => a.id === d.accountId);
          return (
            <li key={d.transcriptPath} className="flex min-h-[50px] items-center gap-3 px-3.5 py-2">
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="truncate text-[13px] leading-4 font-medium text-text">{d.title}</span>
                <span className="flex min-w-0 items-center gap-2 font-mono text-[11px] leading-[14px] text-text-3">
                  {account && <span className="text-text-2">{account.alias}</span>}
                  {d.gitBranch && <span className="truncate">{d.gitBranch}</span>}
                  <span className="shrink-0">{timeAgo(d.lastModified, now)}</span>
                </span>
              </span>
              <Button size="sm" variant="secondary" icon={Download} loading={importing === d.sessionId} onClick={() => void importSession(d)}>
                Import
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ProjectSettings({ project, onRemove }: { project: Project; onRemove(): void }) {
  const accounts = useAccountsStore((s) => s.accounts);
  const usage = useUsageStore((s) => s.states);
  const settings = useAppStore((s) => s.settings);
  const pushNotice = useAppStore((s) => s.pushNotice);
  const appDefault = accounts.find((a) => a.id === settings?.defaultAccountId);

  const update = async (patch: Parameters<typeof api.projects.update>[1]) => {
    try {
      upsertProject(await api.projects.update(project.id, patch));
    } catch (err) {
      pushNotice({ level: 'error', message: "Couldn't update the project", detail: errorMessage(err) });
    }
  };

  const allowed = project.allowedAccountIds;
  const anyAccount = allowed === undefined;
  const defaultNotAllowed = !!project.defaultAccountId && !!allowed && !allowed.includes(project.defaultAccountId);

  const toggleAllowed = (id: string, on: boolean) => {
    // Ids of accounts that were removed since don't count: unticking the last real account must still be refused.
    const current = (allowed ?? accounts.map((a) => a.id)).filter((x) => accounts.some((a) => a.id === x));
    const next = on ? [...new Set([...current, id])] : current.filter((x) => x !== id);
    if (next.length === 0) {
      pushNotice({ level: 'warn', message: 'Keep at least one account allowed', detail: 'Turn on "Any account" to lift the restriction.' });
      return;
    }
    void update({ allowedAccountIds: next });
  };

  return (
    <section aria-labelledby="project-settings-title" className="flex flex-col gap-2">
      <SectionLabel as="h2" id="project-settings-title" className="px-0.5">
        Project settings
      </SectionLabel>
      <div className="divide-y divide-border-soft rounded-[11px] border border-border bg-surface">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3.5">
          <div className="min-w-[220px] flex-1">
            <div className="text-[13px] font-medium text-text">Project default</div>
            <p className="mt-0.5 text-[12px] text-text-2">New sessions in {project.name} start on this account.</p>
          </div>
          <Select
            className="w-[260px]"
            aria-label="Project default account"
            value={project.defaultAccountId ?? APP_DEFAULT}
            onValueChange={(v) => void update({ defaultAccountId: v === APP_DEFAULT ? undefined : v })}
            options={[
              { value: APP_DEFAULT, label: appDefault ? `App default (${appDefault.alias})` : 'App default', textValue: 'App default' },
              ...accounts.map((a) => {
                const info = accountAvailability(a, usage[a.id]);
                // A Grok account can't start a project's sessions until Grok sessions land (ARCHITECTURE §2e): listed, with why.
                const grok = grokSessionsUnavailable(a);
                return {
                  value: a.id,
                  label: <span className="font-mono text-[12.5px]">{a.alias}</span>,
                  textValue: a.alias,
                  leading: <AccountMonogram account={a} size={20} decorative />,
                  description: grok ?? (info.kind === 'available' ? undefined : info.label),
                  ...(grok ? { disabled: true } : {}),
                };
              }),
            ]}
          />
        </div>
        <div className="flex flex-col gap-3 px-4 py-3.5">
          <Switch
            label="Any account can run sessions here"
            description="Turn off to limit this project to specific accounts, for example to keep client work on the client's organisation."
            checked={anyAccount}
            onCheckedChange={(on) => void update({ allowedAccountIds: on ? undefined : accounts.map((a) => a.id) })}
          />
          {!anyAccount && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Allowed accounts">
              {accounts.map((a) => {
                const on = allowed.includes(a.id);
                return (
                  <label
                    key={a.id}
                    className={cn(
                      'flex h-8 cursor-default items-center gap-2 rounded-control border px-2.5 transition-colors duration-150',
                      on ? 'border-border-strong bg-surface-2' : 'border-border bg-transparent opacity-70 hover:opacity-100',
                    )}
                  >
                    <Checkbox checked={on} onCheckedChange={(v) => toggleAllowed(a.id, v)} />
                    <AccountMonogram account={a} size={17} decorative />
                    <span className="font-mono text-[12px] text-text">{a.alias}</span>
                  </label>
                );
              })}
            </div>
          )}
          {defaultNotAllowed && (
            <p className="text-[12px] text-warning" role="status">
              The project default isn't in the allowed list, so new sessions fall back to another allowed account.
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3.5">
          <div className="min-w-[220px] flex-1">
            <div className="text-[13px] font-medium text-text">Remove from MuxCode</div>
            <p className="mt-0.5 text-[12px] text-text-2">Forgets the project and its session list. Files and Claude transcripts stay on disk.</p>
          </div>
          <Button variant="danger" icon={Trash2} onClick={onRemove}>
            Remove project
          </Button>
        </div>
      </div>
    </section>
  );
}
