// Command catalogue for the palette (DESIGN §6.6, A hDHZ0): ACCOUNTS / SESSION / PROJECTS / APP. Commands are built from a snapshot of
// the stores (the session in the route, its project and account) and run against uiStore / the stores / api. Pure builder + a hook.

import {
  ArrowLeftRight, CalendarClock, CircleStop, FileText, Folder, FolderPlus, FolderSearch, Gauge, GitBranch, GitCommitHorizontal, GitCompareArrows, LayoutGrid,
  MessageSquarePlus, Moon, PencilLine, Settings, Shield, SquareTerminal, Sun, UserRoundPlus, Users, type LucideProps,
} from 'lucide-react';
import type { ComponentType } from 'react';
import type { Account, AccountUsageState, EffortLevel, PermissionMode, Project, SessionSummary } from '@shared/models';
import { accountAvailability } from '@shared/accounts';
import { EFFORT_LEVELS, effortDescription, effortLabel } from '@shared/effort';
import { ALL_MODES, MODE_META, modeLabel, nextMode } from '@shared/permissionModes';
import { api, errorMessage } from '../../lib/api';
import { effortView, ultracodeView } from '../../lib/effort';
import { plural, tildify } from '../../lib/format';
import { modelLabel } from '../../lib/models';
import { routeProjectId, type Route } from '../../lib/router';
import { shortcutGlyph } from '../../lib/shortcuts';
import { useAccountsStore } from '../../state/accountsStore';
import { useAppStore } from '../../state/appStore';
import { useHandoffStore } from '../../state/handoffStore';
import type { RankableCommand } from '../../state/paletteStore';
import { useProjectsStore } from '../../state/projectsStore';
import { useSessionStore } from '../../state/sessionStore';
import { bestSwitchTarget, useSwitcherStore } from '../../state/switcherStore';
import { selectRightPanelVisible, useUiStore } from '../../state/uiStore';
import { useUsageStore } from '../../state/usageStore';

export interface PaletteCommand extends RankableCommand {
  icon: ComponentType<LucideProps>;
  /** Shortcut glyph shown in a key pill ("⌘⇧A"). */
  shortcut?: string;
  /** Listed but not runnable (e.g. an effort level the session's model does not accept); `meta` says why. */
  disabled?: boolean;
  run(): void | Promise<void>;
  /** ⌘↵ "Run in new session", where it means something (starts a new session instead of acting on this one). */
  runInNewSession?(): void;
}

export interface PaletteContext {
  route: Route;
  /** Session in the route (session or handoff). */
  summary?: SessionSummary;
  /** The session's project, else the selected project. */
  project?: Project;
  projects: readonly Project[];
  accounts: readonly Account[];
  usage: Readonly<Record<string, AccountUsageState | undefined>>;
  home?: string;
  theme: 'dark' | 'light';
  now?: number;
  /** Messages in the route's session (countMessages), when its transcript is loaded; the handoff command's meta. */
  messageCount?: number;
}

const ACTIVE_PHASES = new Set(['starting', 'running', 'requires_action', 'switching']);

/** The account the session runs on (live state first). */
export function sessionAccountId(summary: SessionSummary | undefined): string | undefined {
  return summary?.live?.accountId ?? summary?.accountId;
}

/**
 * A good account to continue a session on, without a round trip: selectable for "This session" (not current, limited, disconnected,
 * or outside the project policy), available before near-limit, then the lowest weekly usage. usage.rankFor refines it when run.
 */
export function suggestAccount(c: Pick<PaletteContext, 'accounts' | 'usage' | 'project' | 'now'>, currentId: string | undefined): Account | undefined {
  // The same rule as the switcher's initial highlight, so the palette meta, ⌘⇧A and the banner's Switch account agree.
  return bestSwitchTarget({ accounts: c.accounts, usage: c.usage, currentAccountId: currentId, allowedAccountIds: c.project?.allowedAccountIds, now: c.now });
}

const notifyError = (message: string) => (err: unknown): void => {
  useAppStore.getState().pushNotice({ level: 'error', message, detail: errorMessage(err) });
};

/** Open the right panel (Changes + terminal dock) even below the auto-hide width. */
function revealRightPanel() {
  const ui = useUiStore.getState();
  if (!selectRightPanelVisible(ui)) ui.toggleRightPanel();
}

/** Best target from usage.rankFor, falling back to the local suggestion; opens the switcher when there is none. */
async function continueOnBestAccount(c: PaletteContext, conversationId: string, mode?: 'summary') {
  const currentId = sessionAccountId(c.summary);
  let target: string | undefined;
  try {
    const ranked = await useUsageStore.getState().rankFor(conversationId);
    const accounts = useAccountsStore.getState().accounts;
    const usage = useUsageStore.getState().states;
    const allowed = c.project?.allowedAccountIds;
    // Only accounts the switcher would offer for "This session": ranking knows nothing about the project policy, and usage may have
    // changed since the (cached) ranking.
    target = ranked.find((r) => {
      const a = accounts.find((x) => x.id === r.accountId);
      if (!r.eligible || !a || a.id === currentId || (allowed && !allowed.includes(a.id))) return false;
      const kind = accountAvailability(a, usage[a.id], currentId ?? '').kind;
      return kind !== 'limited' && kind !== 'disconnected';
    })?.accountId;
  } catch {
    /* ranking unavailable: use the local suggestion */
  }
  target ??= suggestAccount(c, currentId)?.id;
  if (mode) {
    const handoff = useHandoffStore.getState();
    const d = handoff.draft;
    // Already on that handoff screen: switch its mode; otherwise the view picks the request up when it opens.
    if (d && d.conversationId === conversationId && (!target || d.toAccountId === target)) handoff.setMode(mode);
    else handoff.requestMode(conversationId, mode);
  }
  const ui = useUiStore.getState();
  if (target) ui.navigate({ name: 'handoff', conversationId, toAccountId: target });
  else ui.openSwitcher({ conversationId });
}

/**
 * Effort-level commands for a session (DESIGN §6.6, ARCHITECTURE §5.8): every level as "Set effort: <Label>", with the levels the
 * session's model does not accept listed disabled (`meta` says why, per the CLI's per-model clamp — shared/effort.ts), plus a
 * "Default" entry for the model's default. Nothing when the model has no effort setting at all (e.g. Haiku). Runs
 * `api.conversations.setEffort` (null = the model's default; a live process picks it up via apply_flag_settings).
 */
function effortCommands(summary: SessionSummary, current: Account | undefined): PaletteCommand[] {
  const conversationId = summary.conversation.id;
  const chosen = summary.conversation.model;
  const running = summary.live?.model;
  const view = effortView({ models: current?.models, model: chosen ?? running, requested: summary.conversation.effort, live: summary.live });
  if (view.supported.length === 0) return []; // the session's model takes no effort level
  const modelName = modelLabel(chosen, running, current?.models);
  const set = (level: EffortLevel | null) => () =>
    api.conversations.setEffort(conversationId, level).catch(notifyError("Couldn't change the effort level"));
  const out: PaletteCommand[] = EFFORT_LEVELS.map((level) => {
    const supported = view.supported.includes(level);
    const isCurrent = view.effective === level;
    return {
      id: `set-effort:${level}`,
      section: 'session',
      label: `Set effort: ${effortLabel(level)}`,
      keywords: ['effort', 'reasoning', 'thinking', effortLabel(level).toLowerCase()],
      meta: !supported ? `Not available for ${modelName}` : isCurrent ? 'Current effort' : effortDescription(level),
      icon: Gauge,
      disabled: !supported,
      run: supported ? set(level) : () => {},
    };
  });
  out.push({
    id: 'set-effort:default',
    section: 'session',
    label: 'Set effort: Default',
    keywords: ['effort', 'reasoning', 'model default'],
    meta: summary.conversation.effort == null ? 'Current effort' : "The model's default",
    icon: Gauge,
    run: set(null),
  });
  return out;
}

/**
 * "Toggle ultracode" for a session (mirrors the Model & effort popover row): xhigh effort + workflow orchestration. Only listed when the
 * session's model is xhigh-capable (supportsUltracode). Runs `api.conversations.setUltracode`; main enforces the workflow requirement (a
 * "ultracode is not available" rejection reverts and notices).
 */
function ultracodeCommand(summary: SessionSummary, current: Account | undefined): PaletteCommand[] {
  const conversationId = summary.conversation.id;
  const chosen = summary.conversation.model;
  const running = summary.live?.model;
  const view = ultracodeView({ models: current?.models, model: chosen ?? running, requested: summary.conversation.ultracode, live: summary.live });
  if (!view.supported) return [];   // ultracode needs an xhigh-capable model
  return [{
    id: 'toggle-ultracode',
    section: 'session',
    label: view.on ? 'Turn off ultracode' : 'Turn on ultracode',
    keywords: ['ultracode', 'xhigh', 'workflow', 'orchestration', 'effort'],
    meta: view.on ? 'On · xhigh effort + workflow orchestration' : 'xhigh effort + workflow orchestration',
    icon: Gauge,
    run: () => api.conversations.setUltracode(conversationId, !view.on).catch(notifyError("Couldn't change ultracode")),
  }];
}

/**
 * Permission-mode commands for a session (DESIGN §6.6, PERMISSION_SPEC §D6): every mode as "Permission mode: <label>" (bypass
 * disabled with a reason unless allowed), plus "Cycle permission mode ⇧⇥" (mirrors the composer ⇧Tab). Runs
 * `api.conversations.setPermissionMode`; main enforces the availability gate and any respawn.
 */
function permissionModeCommands(summary: SessionSummary, allowBypass: boolean, bypassConfirmed: boolean): PaletteCommand[] {
  const conversationId = summary.conversation.id;
  const current = summary.live?.permissionMode ?? summary.conversation.permissionMode;
  // Switching to Bypass goes through the same first-switch confirmation the composer chip uses (uiStore.requestBypassConfirm), so the
  // palette can't enter Bypass without the "Switch to Bypass?" dialog; every other mode switches directly (main enforces the gate).
  const switchTo = (mode: PermissionMode) => () => {
    if (mode === 'bypassPermissions' && !bypassConfirmed) {
      useUiStore.getState().requestBypassConfirm(conversationId);
      return;
    }
    void api.conversations.setPermissionMode(conversationId, mode).catch(notifyError("Couldn't change the permission mode"));
  };
  const out: PaletteCommand[] = ALL_MODES.map((mode) => {
    const meta = MODE_META[mode];
    const disabled = mode === 'bypassPermissions' && !allowBypass;
    return {
      id: `set-permission-mode:${mode}`,
      section: 'session',
      label: `Permission mode: ${meta.title}`,
      keywords: ['permission', 'mode', 'safety', 'ask', meta.title.toLowerCase()],
      meta: disabled ? 'Enable in Settings › Permissions' : current === mode ? 'Current mode' : meta.description,
      icon: Shield,
      disabled,
      run: disabled ? () => {} : switchTo(mode),
    };
  });
  const upcoming = nextMode(current, { allowBypass });
  out.push({
    id: 'cycle-permission-mode',
    section: 'session',
    // ⇧Tab is composer-scoped (never a global shortcut), so no key glyph here — the meta names where it lands.
    label: 'Cycle permission mode',
    keywords: ['permission', 'mode', 'cycle', 'next', 'shift tab'],
    meta: `${modeLabel(current)} → ${modeLabel(upcoming)}`,
    icon: Shield,
    run: switchTo(upcoming),
  });
  return out;
}

export function buildCommands(c: PaletteContext): PaletteCommand[] {
  const ui = () => useUiStore.getState();
  const summary = c.summary;
  const conversationId = summary?.conversation.id;
  const currentId = sessionAccountId(summary);
  const current = c.accounts.find((a) => a.id === currentId);
  const suggested = conversationId ? suggestAccount(c, currentId) : undefined;
  const project = c.project;
  const newSessionIn = (projectId?: string) => () => ui().openNewSession({ projectId: projectId ?? project?.id });
  const out: PaletteCommand[] = [];

  // ---- ACCOUNTS ----
  if (conversationId) {
    out.push({
      id: 'switch-account',
      section: 'accounts',
      label: 'Switch account for this session',
      keywords: ['change account', 'use another account', 'limit'],
      meta: current && suggested ? `${current.alias} → ${suggested.alias}` : current?.alias,
      icon: ArrowLeftRight,
      shortcut: shortcutGlyph('switcher'),
      run: () => ui().openSwitcher({ conversationId }),
      runInNewSession: newSessionIn(summary?.conversation.projectId),
    });
    out.push({
      id: 'continue-other-account',
      section: 'accounts',
      label: 'Continue session with another account',
      keywords: ['handoff', 'resume', 'limit'],
      meta: 'carries local context',
      icon: GitCompareArrows,
      run: () => continueOnBestAccount(c, conversationId),
      runInNewSession: newSessionIn(summary?.conversation.projectId),
    });
  } else {
    out.push({
      id: 'default-account',
      section: 'accounts',
      label: 'Set default account',
      keywords: ['switch account', 'new sessions'],
      meta: c.accounts.find((a) => a.id === useAppStore.getState().settings?.defaultAccountId)?.alias,
      icon: ArrowLeftRight,
      shortcut: shortcutGlyph('switcher'),
      run: () => ui().openSwitcher(),
    });
  }
  out.push({
    id: 'add-account',
    section: 'accounts',
    label: 'Add Claude account',
    keywords: ['connect', 'sign in', 'login'],
    meta: 'OAuth',
    icon: UserRoundPlus,
    run: () => ui().openSignIn(),
  });
  if (c.accounts.length > 0) {
    out.push({
      id: 'rename-alias',
      section: 'accounts',
      label: 'Rename account alias',
      keywords: ['name'],
      icon: PencilLine,
      run: () => {
        useSwitcherStore.getState().requestRename();
        ui().openSwitcher({ conversationId });
      },
    });
  }

  // ---- SESSION ----
  if (project) {
    out.push({
      id: 'new-session',
      section: 'session',
      label: `New session in ${project.name}`,
      keywords: ['create', 'start'],
      icon: MessageSquarePlus,
      shortcut: shortcutGlyph('newSession'),
      run: newSessionIn(project.id),
      runInNewSession: newSessionIn(project.id),
    });
  } else if (c.projects.length > 0) {
    out.push({ id: 'new-session', section: 'session', label: 'New session', keywords: ['create', 'start'], icon: MessageSquarePlus, shortcut: shortcutGlyph('newSession'), run: newSessionIn() });
  }
  if (summary && conversationId) {
    const phase = summary.live?.phase;
    out.push({
      id: 'summarise-handoff',
      section: 'session',
      label: 'Summarise this session for handoff',
      keywords: ['summary', 'handoff', 'continue'],
      meta: c.messageCount ? plural(c.messageCount, 'message') : undefined,   // DESIGN §6.6 "14 messages"; nothing until the transcript loads
      icon: FileText,
      run: () => continueOnBestAccount(c, conversationId, 'summary'),
    });
    out.push({
      id: 'open-terminal',
      section: 'session',
      label: 'Open terminal',
      keywords: ['shell', 'zsh', 'dock'],
      icon: SquareTerminal,
      shortcut: shortcutGlyph('terminal'),
      run: () => {
        if (c.route.name !== 'session') ui().navigate({ name: 'session', conversationId, tab: 'chat' });
        ui().setTerminalOpen(true);
        revealRightPanel();
      },
    });
    const files = summary.changes?.files ?? 0;
    out.push({
      id: 'show-git-changes',
      section: 'session',
      label: 'Show git changes',
      keywords: ['diff', 'status', 'files'],
      meta: summary.changes ? `${files} ${files === 1 ? 'file' : 'files'}` : undefined,
      icon: GitBranch,
      run: () => ui().navigate({ name: 'session', conversationId, tab: 'git' }),
    });
    if (files > 0) {
      out.push({
        id: 'commit-changes',
        section: 'session',
        label: 'Commit changes',
        keywords: ['git commit'],
        meta: `${files} ${files === 1 ? 'file' : 'files'}`,
        icon: GitCommitHorizontal,
        run: () => {
          ui().navigate({ name: 'session', conversationId, tab: 'git' });
          ui().focusCommitMessage();   // the Git tab's commit box focuses its message once it renders
        },
      });
    }
    if (phase && phase !== 'closed') {
      const interrupt = ACTIVE_PHASES.has(phase);
      out.push({
        id: 'stop-interrupt',
        section: 'session',
        label: 'Stop / Interrupt',
        keywords: ['cancel', 'halt', 'kill'],
        meta: interrupt ? 'interrupts the turn' : 'stops the process',
        icon: CircleStop,
        run: () =>
          // The store's interrupt brings queued messages back into the draft first (§5.8) and reports its own errors.
          interrupt ? useSessionStore.getState().interrupt(conversationId) : api.conversations.stop(conversationId).catch(notifyError("Couldn't stop the session")),
      });
    }
    out.push(...effortCommands(summary, current));
    out.push(...ultracodeCommand(summary, current));
    out.push(...permissionModeCommands(summary, !!useAppStore.getState().settings?.allowBypassPermissions, !!useAppStore.getState().settings?.bypassConfirmed));
  }

  // ---- PROJECTS ----
  const ordered = [...c.projects].sort((a, b) => Number(a.id === project?.id) - Number(b.id === project?.id) || (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0));
  for (const p of ordered) {
    out.push({
      id: `open-project:${p.id}`,
      section: 'projects',
      label: `Open project — ${p.name}`,
      keywords: [p.name, 'workspace', 'repository'],
      meta: tildify(p.path, c.home),
      icon: Folder,
      run: () => ui().navigate({ name: 'workspace', projectId: p.id }),
      runInNewSession: newSessionIn(p.id),
    });
  }
  out.push({
    id: 'new-project',
    section: 'projects',
    label: 'New project',
    keywords: ['clone', 'create', 'workspace'],
    icon: FolderPlus,
    shortcut: shortcutGlyph('newWorkspace'),
    run: () => ui().setNewWorkspaceOpen(true),
  });
  out.push({
    id: 'add-project',
    section: 'projects',
    label: 'Add project…',
    keywords: ['open folder', 'repository', 'workspace'],
    icon: FolderSearch,
    run: async () => {
      try {
        const path = await api.app.pickDirectory();
        if (!path) return;
        const added = await api.projects.add(path);
        const store = useProjectsStore.getState();
        if (!store.projects.some((p) => p.id === added.id)) store.applyProjects([...store.projects, added]);
        ui().navigate({ name: 'workspace', projectId: added.id });
      } catch (err) {
        notifyError("Couldn't add the project")(err);
      }
    },
  });
  out.push({
    id: 'mission-control',
    section: 'projects',
    label: 'Mission Control',
    keywords: ['board', 'overview', 'sessions'],
    icon: LayoutGrid,
    shortcut: shortcutGlyph('mission'),
    run: () => ui().navigate({ name: 'mission' }),
  });

  // ---- APP ----
  out.push({ id: 'accounts', section: 'app', label: 'Accounts', keywords: ['manage accounts', 'usage'], icon: Users, run: () => ui().navigate({ name: 'accounts' }) });
  out.push({ id: 'routines', section: 'app', label: 'Routines', keywords: ['schedule', 'scheduled tasks', 'cron', 'recurring'], icon: CalendarClock, run: () => ui().navigate({ name: 'routines' }) });
  out.push({ id: 'settings', section: 'app', label: 'Settings', keywords: ['preferences'], icon: Settings, shortcut: shortcutGlyph('settings'), run: () => ui().navigate({ name: 'settings' }) });
  out.push({
    id: 'toggle-theme',
    section: 'app',
    label: 'Toggle theme',
    keywords: ['dark mode', 'light mode', 'appearance'],
    meta: c.theme === 'dark' ? 'dark → light' : 'light → dark',
    icon: c.theme === 'dark' ? Sun : Moon,
    run: () => useAppStore.getState().toggleTheme(),
  });
  return out;
}

/** The project a palette opened on this route acts on. */
export function paletteProjectId(route: Route, summary: SessionSummary | undefined, selectedProjectId: string | undefined): string | undefined {
  return summary?.conversation.projectId ?? routeProjectId(route) ?? selectedProjectId;
}
