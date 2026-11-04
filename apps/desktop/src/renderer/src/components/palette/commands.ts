// Command catalogue for the palette (DESIGN §6.6, A hDHZ0): ACCOUNTS / SESSION / PROJECTS / APP. Commands are built from a snapshot of
// the stores (the session in the route, its project and account) and run against uiStore / the stores / api. Pure builder + a hook.
//
// Session windows (DESIGN §6.20): the main window's Session section offers "Open in new window" (⌘⇧O) for the session on screen. A
// session window's palette is the reduced one: its session's commands (its account's too), "Move back to main window" and "Show main
// window", the theme and text size, and a GO TO group — Settings, MuxCode Mission Control, Accounts, Routines — whose pages open in the
// main window, which comes forward. No project commands: projects are the main window's.

import {
  AppWindow, AppWindowMac, ArrowLeftRight, CalendarClock, CircleStop, FileText, Folder, FolderPlus, FolderSearch, Gauge, GitBranch, GitCommitHorizontal, GitCompareArrows, LayoutGrid,
  MessageSquarePlus, Minimize2, Moon, PencilLine, Settings, Shield, SquareTerminal, Sun, UserRoundPlus, Users, ZoomIn, ZoomOut,
  type LucideProps,
} from 'lucide-react';
import type { ComponentType } from 'react';
import type { Account, AccountUsageState, EffortLevel, PermissionMode, Project, SessionSummary } from '@shared/models';
import { accountAvailability } from '@shared/accounts';
import { EFFORT_LEVELS, ULTRACODE_DESCRIPTION, effortChoiceDescription, effortChoiceLabel } from '@shared/effort';
import { ALL_MODES, MODE_META, modeDescriptionFor, modeLabel, nextMode } from '@shared/permissionModes';
import {
  runsOnDriver, PROVIDER_CAPS, effectiveModeFor, permissionModeUnavailableReason, providerOf, sessionModelSettings, summaryOnlyHandoff, type AgentProvider,
} from '@shared/providers';
import { homeDefaultModel } from '@shared/modelNames';
import { providerOfSession } from '../../lib/provider';
import { DEFAULT_UI_SCALE, MAX_UI_SCALE, MIN_UI_SCALE, nearestZoomStep, zoomPercent } from '@shared/zoom';
import { api, errorMessage } from '../../lib/api';
import { effortView, ultracodeView } from '../../lib/effort';
import { plural, tildify } from '../../lib/format';
import { modelLabel } from '../../lib/models';
import { routeProjectId, type Route } from '../../lib/router';
import { popOutSession } from '../../lib/sessionCarry';
import { moveBackToMain, showMainWindow } from '../../lib/sessionWindows';
import { moveProjectBackToMain, popOutProject, showProjectWindow } from '../../lib/projectWindows';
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
import { AppWindowArrow, AppWindowArrowIn } from '../windows/windowIcons';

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
  /** AppSettings.uiScale, for the zoom commands' meta line. */
  uiScale?: number;
  now?: number;
  /** Messages in the route's session (countMessages), when its transcript is loaded; the handoff command's meta. */
  messageCount?: number;
  /** This page is a session window (DESIGN §6.20): the reduced palette. */
  sessionWindow?: boolean;
  /** Why the session on screen cannot move to a window of its own right now (lib/sessionCarry popOutBlocker). */
  popOutBlocked?: string;
  /** This page is the window of this project (DESIGN §6.21): Move back, and Show main window. */
  projectWindow?: string;
  /** A session window whose project is out in a window of its own: its Move back goes there (DESIGN §6.21). */
  moveBackTo?: 'main' | 'project';
  /** The palette's project is out in a window of its own (the main window's view): Show its window instead of Open in new window. */
  projectOut?: boolean;
  /** Why the palette's project cannot move to a window of its own right now (lib/projectWindows projectPopOutBlocker). */
  projectPopOutBlocked?: string;
  /** The Mac runs Grok sessions (AppInfo.grokBinary present): a Grok account may be suggested, summary only (ARCHITECTURE §2e). */
  grokSessions?: boolean;
  /** A grok was found (AppInfo.grokBinary.path): "Add Grok account" is offered (device-code sign-in, D16). */
  grokSignIn?: boolean;
  /** The Mac runs Copilot sessions (AppInfo.copilotBinary present, including an empty path). Absent leaves them on. */
  copilotSessions?: boolean;
  /** A copilot was found (AppInfo.copilotBinary.path): "Add Copilot account" is offered (device-code sign-in). */
  copilotSignIn?: boolean;
  /** The Mac runs Codex sessions (AppInfo.codexBinary present, including an empty path). Absent is off. */
  codexSessions?: boolean;
  /** A codex was found (AppInfo.codexBinary.path): "Add Codex account" is offered (browser sign-in, or a device code from the dialog). */
  codexSignIn?: boolean;
}

/** A turn runs (§5.8 phases): what Stop / Interrupt can stop. */
const TURN_PHASES = new Set(['running', 'requires_action']);

/** The account the session runs on (live state first). */
export function sessionAccountId(summary: SessionSummary | undefined): string | undefined {
  return summary?.live?.accountId ?? summary?.accountId;
}

/**
 * A good account to continue a session on, without a round trip: selectable for "This session" (not current, limited, disconnected,
 * or outside the project policy), the session's own provider first, available before near-limit, then the lowest weekly usage.
 * usage.rankFor refines it when run.
 */
export function suggestAccount(c: Pick<PaletteContext, 'accounts' | 'usage' | 'project' | 'now' | 'grokSessions' | 'copilotSessions' | 'codexSessions'>, currentId: string | undefined): Account | undefined {
  // The same rule as the switcher's initial highlight, so the palette meta, ⌘⇧A and the banner's Switch account agree.
  return bestSwitchTarget({
    accounts: c.accounts, usage: c.usage, currentAccountId: currentId, allowedAccountIds: c.project?.allowedAccountIds, now: c.now,
    ...(c.grokSessions ? { grokSessions: true } : {}),
    ...(c.copilotSessions !== undefined ? { copilotSessions: c.copilotSessions } : {}),
    ...(c.codexSessions ? { codexSessions: true } : {}),
  });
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
 * Effort commands for a session (DESIGN §6.6, ARCHITECTURE §5.8): the same choices as the Model & effort popover's control — every level
 * as "Set effort: <Label>", then "Set effort: Default" for the model's default, then "Turn ultracode on" / "Turn ultracode off" — the
 * Ultracode switch, which runs at whatever level is set (disabled when the model cannot run it: it needs xhigh). Levels the session's
 * model does not accept are listed disabled (`meta` says why, per the CLI's per-model clamp — shared/effort.ts). Nothing when the model
 * has no effort setting at all (e.g. Haiku). A level runs `sessionStore.setEffort` (never touching ultracode), the toggle `setUltracode`.
 * A Grok session lists its own levels (agentSettings.grok) and no ultracode: that is Claude Code's (ARCHITECTURE §2e).
 */
function effortCommands(summary: SessionSummary, current: Account | undefined, provider: AgentProvider): PaletteCommand[] {
  const conversationId = summary.conversation.id;
  const ownModel = runsOnDriver(provider);
  const settings = sessionModelSettings(summary.conversation, provider);
  const chosen = settings.model;
  const running = summary.live?.model;
  const model = chosen ?? running ?? (ownModel ? homeDefaultModel(current?.models) : undefined);
  const view = effortView({ models: current?.models, model, requested: settings.effort, live: summary.live });
  const ultra = ownModel
    ? { supported: false, requested: false, on: false }
    : ultracodeView({ models: current?.models, model: chosen ?? running, requested: summary.conversation.ultracode, live: summary.live });
  if (view.supported.length === 0) return []; // the session's model takes no effort level
  const modelName = modelLabel(chosen, running, current?.models);
  const entry = (picked: EffortLevel | null, supported: boolean): PaletteCommand => ({
    id: `set-effort:${picked ?? 'default'}`,
    section: 'session',
    label: `Set effort: ${effortChoiceLabel(picked)}`,
    keywords: ['effort', 'reasoning', 'thinking', ...(picked === null ? ['model default'] : [effortChoiceLabel(picked).toLowerCase()])],
    meta: !supported ? `Not available for ${modelName}` : view.effective === picked ? 'Current effort' : picked === null ? "The model's default" : effortChoiceDescription(picked),
    icon: Gauge,
    disabled: !supported,
    run: supported ? () => void useSessionStore.getState().setEffort(conversationId, picked) : () => {},
  });
  const out: PaletteCommand[] = EFFORT_LEVELS.map((level) => entry(level, view.supported.includes(level)));
  out.push(entry(null, true));
  if (PROVIDER_CAPS[provider].ultracode) {
    const on = ultra.on && ultra.supported;
    out.push({
      id: 'toggle-ultracode',
      section: 'session',
      label: on ? 'Turn ultracode off' : 'Turn ultracode on',
      keywords: ['ultracode', 'workflow', 'orchestration', 'effort'],
      meta: !ultra.supported ? 'Needs an xhigh-capable model' : on ? 'Ultracode is on' : ULTRACODE_DESCRIPTION,
      icon: Gauge,
      disabled: !ultra.supported,
      run: ultra.supported ? () => void useSessionStore.getState().setUltracode(conversationId, !on) : () => {},
    });
  }
  return out;
}

/**
 * Permission-mode commands for a session (DESIGN §6.6, PERMISSION_SPEC §D6): every mode as "Permission mode: <label>" (bypass
 * disabled with a reason unless allowed), plus "Cycle permission mode ⇧⇥" (mirrors the composer ⇧Tab). Runs
 * `api.conversations.setPermissionMode`; main enforces the availability gate and any respawn. A Grok session's modes it lacks are listed
 * disabled with their reason, and its cycle is Ask ↔ Bypass (ARCHITECTURE §2e).
 */
function permissionModeCommands(summary: SessionSummary, allowBypass: boolean, bypassConfirmed: boolean, provider: AgentProvider): PaletteCommand[] {
  const conversationId = summary.conversation.id;
  const current = effectiveModeFor(provider, summary.live?.permissionMode ?? summary.conversation.permissionMode);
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
    const unsupported = permissionModeUnavailableReason(mode, provider);
    const disabled = !!unsupported || (mode === 'bypassPermissions' && !allowBypass);
    return {
      id: `set-permission-mode:${mode}`,
      section: 'session',
      label: `Permission mode: ${meta.title}`,
      keywords: ['permission', 'mode', 'safety', 'ask', meta.title.toLowerCase()],
      meta: unsupported ?? (disabled ? 'Enable in Settings › Permissions' : current === mode ? 'Current mode' : modeDescriptionFor(mode, provider)),
      icon: Shield,
      disabled,
      run: disabled ? () => {} : switchTo(mode),
    };
  });
  const upcoming = nextMode(current, { allowBypass, provider });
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
  const sessionWindow = !!c.sessionWindow;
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
      // A suggestion on another provider (a pair involving Grok, ARCHITECTURE §2e) carries a summary, never the whole history.
      meta: suggested && summaryOnlyHandoff(providerOf(current), providerOf(suggested)) ? `${suggested.alias} · summary only` : 'carries local context',
      icon: GitCompareArrows,
      run: () => continueOnBestAccount(c, conversationId),
      runInNewSession: newSessionIn(summary?.conversation.projectId),
    });
  } else if (!sessionWindow) {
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
  if (!sessionWindow) {
    out.push({
      id: 'add-account',
      section: 'accounts',
      label: 'Add Claude account',
      keywords: ['connect', 'sign in', 'login'],
      meta: 'OAuth',
      icon: UserRoundPlus,
      run: () => ui().openSignIn(),
    });
    if (c.grokSignIn) {
      out.push({
        id: 'add-grok-account',
        section: 'accounts',
        label: 'Add Grok account',
        keywords: ['connect', 'sign in', 'login', 'xai', 'grok build'],
        meta: 'device code',
        icon: UserRoundPlus,
        run: () => ui().openSignIn({ provider: 'grok' }),
      });
    }
    if (c.copilotSignIn) {
      out.push({
        id: 'add-copilot-account',
        section: 'accounts',
        label: 'Add Copilot account',
        keywords: ['connect', 'sign in', 'login', 'github', 'copilot'],
        meta: 'device code',
        icon: UserRoundPlus,
        run: () => ui().openSignIn({ provider: 'copilot' }),
      });
    }
    if (c.codexSignIn) {
      out.push({
        id: 'add-codex-account',
        section: 'accounts',
        label: 'Add Codex account',
        keywords: ['connect', 'sign in', 'login', 'openai', 'chatgpt', 'codex'],
        meta: 'browser',
        icon: UserRoundPlus,
        run: () => ui().openSignIn({ provider: 'codex' }),
      });
    }
  }
  if (c.accounts.length > 0 && !sessionWindow) {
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
    const provider = providerOfSession(summary.live, summary.conversation, current);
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
    // A Grok session has no agent browser (DESIGN §6.22): no dock to show.
    if (PROVIDER_CAPS[provider].agentBrowser) {
      out.push({
        id: 'show-browser',
        section: 'session',
        label: 'Show the browser',
        keywords: ['chrome', 'page', 'mirror', 'dock', 'watch'],
        icon: AppWindowMac,
        shortcut: shortcutGlyph('browserDock'),
        run: () => {
          if (c.route.name !== 'session') ui().navigate({ name: 'session', conversationId, tab: 'chat' });
          ui().setBrowserDockOpen(true);
          revealRightPanel();
        },
      });
    }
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
      // It stops the running turn, and only the turn: background agents and workflows keep running (TF 5.8). With no turn running there
      // is nothing for it to stop, so it is listed disabled — never a Stop that quietly ends the process and its background work.
      const turn = TURN_PHASES.has(phase);
      out.push({
        id: 'stop-interrupt',
        section: 'session',
        label: 'Stop / Interrupt',
        keywords: ['cancel', 'halt', 'kill'],
        meta: turn ? 'stops this turn' : `${PROVIDER_CAPS[provider].name} is not working`,   // "Grok is not working" (DESIGN §6.22)
        icon: CircleStop,
        disabled: !turn,
        // The store's interrupt brings queued messages back into the draft first (§5.8) and reports its own errors.
        run: turn ? () => useSessionStore.getState().interrupt(conversationId) : () => {},
      });
    }
    out.push(...effortCommands(summary, current, provider));
    out.push(...permissionModeCommands(summary, !!useAppStore.getState().settings?.allowBypassPermissions, !!useAppStore.getState().settings?.bypassConfirmed, provider));
    if (!sessionWindow) {
      const blocked = c.popOutBlocked;
      out.push({
        id: 'open-in-new-window',
        section: 'session',
        label: 'Open in new window',
        keywords: ['pop out', 'window', 'desktop', 'space', 'separate', 'detach', 'tear off'],
        meta: blocked ?? 'everything goes with it',
        icon: AppWindowArrow,
        shortcut: shortcutGlyph('sessionWindow'),
        disabled: !!blocked,
        run: blocked ? () => {} : () => void popOutSession(conversationId),
      });
    }
  }
  if (sessionWindow && conversationId) {
    out.push({
      id: 'move-back-to-main',
      section: 'session',
      label: c.moveBackTo === 'project' ? 'Move back to project window' : 'Move back to main window',
      keywords: ['dock', 'return', 'close window', 'main window'],
      meta: 'closing this window does the same',
      icon: AppWindowArrowIn,
      shortcut: shortcutGlyph('sessionWindow'),
      run: () => moveBackToMain(conversationId),
    });
    out.push({
      id: 'show-main-window',
      section: 'session',
      label: 'Show main window',
      keywords: ['main window', 'sidebar', 'other sessions'],
      icon: AppWindow,
      run: () => showMainWindow({}),
    });
  }

  // ---- PROJECT WINDOWS (DESIGN §6.21): the palette's project in a window of its own, and back ----
  if (c.projectWindow !== undefined && project?.id === c.projectWindow) {
    out.push({
      id: 'move-project-back-to-main',
      section: 'projects',
      label: `Move ${project.name} back to main window`,
      keywords: ['dock', 'return', 'close window', 'main window', 'project window'],
      meta: 'closing this window does the same',
      icon: AppWindowArrowIn,
      run: () => moveProjectBackToMain(project.id),
    });
    out.push({
      id: 'show-main-window',
      section: 'projects',
      label: 'Show main window',
      keywords: ['main window', 'other projects'],
      icon: AppWindow,
      run: () => showMainWindow({}),
    });
  } else if (!sessionWindow && c.projectWindow === undefined && project) {
    if (c.projectOut) {
      out.push({
        id: 'show-project-window',
        section: 'projects',
        label: `Show ${project.name} window`,
        keywords: ['project window', 'desktop', 'space'],
        meta: 'in its own window',
        icon: AppWindow,
        run: () => void showProjectWindow(project.id),
      });
    } else {
      const blocked = c.projectPopOutBlocked;
      out.push({
        id: 'open-project-in-new-window',
        section: 'projects',
        label: `Open ${project.name} in new window`,
        keywords: ['pop out', 'project window', 'desktop', 'space', 'separate', 'detach', 'tear off'],
        meta: blocked ?? 'its sessions go with it',
        icon: AppWindowArrow,
        disabled: !!blocked,
        run: blocked ? () => {} : () => void popOutProject(project.id),
      });
    }
  }

  if (sessionWindow) {
    // ---- GO TO: the main window's pages, opened there (it comes forward) ----
    const goTo = (id: string, label: string, hash: string, icon: PaletteCommand['icon'], keywords: string[], shortcut?: string): PaletteCommand =>
      ({ id, section: 'goto', label, keywords, meta: 'main window', icon, ...(shortcut ? { shortcut } : {}), run: () => showMainWindow({ hash }) });
    out.push(goTo('settings', 'Settings', '#/settings', Settings, ['preferences'], shortcutGlyph('settings')));
    // "MuxCode" in front: never to be read as macOS Mission Control (⌃↑), which a session window's tip talks about (DESIGN §6.20).
    out.push(goTo('mission-control', 'MuxCode Mission Control', '#/mission', LayoutGrid, ['board', 'overview', 'sessions', 'inbox'], shortcutGlyph('mission')));
    out.push(goTo('accounts', 'Accounts', '#/accounts', Users, ['manage accounts', 'usage']));
    out.push(goTo('routines', 'Routines', '#/routines', CalendarClock, ['schedule', 'scheduled tasks', 'cron', 'recurring']));
  }

  // ---- PROJECTS ---- (the main window's: a session window has none)
  const ordered = sessionWindow ? [] : [...c.projects].sort((a, b) => Number(a.id === project?.id) - Number(b.id === project?.id) || (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0));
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
  if (!sessionWindow) {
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
          // A project window hands it to the main window, as the menu's Add Project… does (DESIGN §6.21).
          if (c.projectWindow !== undefined) return showMainWindow({ action: 'addProject' });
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
  }
  out.push({
    id: 'toggle-theme',
    section: 'app',
    label: 'Toggle theme',
    keywords: ['dark mode', 'light mode', 'appearance'],
    meta: c.theme === 'dark' ? 'dark → light' : 'light → dark',
    icon: c.theme === 'dark' ? Sun : Moon,
    run: () => useAppStore.getState().toggleTheme(),
  });
  // Zoom (DESIGN §7). The ladder is clamped in the store, so running these from the palette at either end is simply a no-op.
  const scale = nearestZoomStep(c.uiScale ?? DEFAULT_UI_SCALE);
  out.push({
    id: 'zoom-in', section: 'app', label: 'Increase text size',
    keywords: ['zoom', 'bigger', 'larger', 'font size', 'scale', 'ui size'],
    meta: scale >= MAX_UI_SCALE ? `${zoomPercent(scale)} — largest` : zoomPercent(scale),
    icon: ZoomIn, shortcut: shortcutGlyph('zoomIn'),
    run: () => useAppStore.getState().stepUiScale(1),
  });
  out.push({
    id: 'zoom-out', section: 'app', label: 'Decrease text size',
    keywords: ['zoom', 'smaller', 'font size', 'scale', 'ui size'],
    meta: scale <= MIN_UI_SCALE ? `${zoomPercent(scale)} — smallest` : zoomPercent(scale),
    icon: ZoomOut, shortcut: shortcutGlyph('zoomOut'),
    run: () => useAppStore.getState().stepUiScale(-1),
  });
  out.push({
    id: 'zoom-reset', section: 'app', label: 'Actual size',
    keywords: ['zoom', 'reset', '100%', 'font size', 'scale', 'ui size'],
    meta: zoomPercent(scale), icon: Minimize2, shortcut: shortcutGlyph('zoomReset'),
    run: () => useAppStore.getState().setUiScale(DEFAULT_UI_SCALE),
  });
  return out;
}

/** The project a palette opened on this route acts on. */
export function paletteProjectId(route: Route, summary: SessionSummary | undefined, selectedProjectId: string | undefined): string | undefined {
  return summary?.conversation.projectId ?? routeProjectId(route) ?? selectedProjectId;
}
