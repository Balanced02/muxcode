// MuxHandlers built from the services (docs/ARCHITECTURE.md §5.10 handlers + guards). One handlers object per owner
// (a renderer webContents), so the git watch refs and terminals a window opens can be released when it reloads, crashes or closes.
// `satisfies MuxHandlers` below makes the typecheck prove that every MuxApi method (IPC_CHANNELS) has a handler.

import type { AgentBrowser } from '../browser/AgentBrowser';
import type { BrowserProfiles } from '../browser/BrowserProfiles';
import { findChrome, profileInUse } from '../browser/chrome';
import {
  BROWSER_ADDRESS_MAX, isBrowserClipboardAction, isBrowserInputEvent, isBrowserNavAction, isBrowserPromptAnswer, isBrowserSurfaceSize,
} from '@shared/browser';
import path from 'node:path';
import { MENU_ACTIONS, type MenuAction, type MuxHandlers } from '@shared/ipc';
import { parseProjectCarries, parseSessionCarry, ROUTE_HASH_MAX_CHARS, sessionRouteHash, type WindowsList } from '@shared/sessionWindows';
import type { AppSettings, BinaryInfo, DiscoveredSession, RemoteCaps } from '@shared/models';
import { defaultAccountUnavailable, providerOf, sessionProvider } from '@shared/providers';
import { rankAccounts } from '@shared/usage/rank';
import type { AccountService } from '../accounts/AccountService';
import type { ActivityLog } from '../activity/ActivityLog';
import type { AttachmentStore } from '../files/AttachmentStore';
import type { ComputerService, StopBy } from '../computer/ComputerService';
import type { FileService } from '../files/FileService';
import type { GitService } from '../git/GitService';
import type { RecentRepos } from '../repos/RecentRepos';
import type { PromptHistory } from '../prompts/PromptHistory';
import type { RoutineService } from '../routines/RoutineService';
import type { ElectronBindings } from '../services';
import type { RemoteService } from '../remote/RemoteService';
import type { ConversationStore } from '../sessions/ConversationStore';
import type { NotificationService } from '../sessions/notifier';
import type { AgentActivityWatcher } from '../sessions/agentActivity';
import type { SessionManager } from '../sessions/SessionManager';
import type { TranscriptIndex } from '../sessions/TranscriptIndex';
import type { StaleSessions } from '../sessions/StaleSessions';
import type { TerminalManager } from '../terminal/TerminalManager';
import { isRemoteScope, type TerminalParking } from '../terminal/parking';
import type { UsageMonitor } from '../usage/UsageMonitor';

export interface HandlerDeps {
  home: string;
  userData: string;
  electron: ElectronBindings;
  settings: () => AppSettings;
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  binary: () => BinaryInfo;
  /** The grok CLI (§5.3b): undefined only when resolving it threw, so app.getInfo carries it otherwise (`path: ''` when none was found). */
  grokBinary?: () => BinaryInfo | undefined;
  /** The copilot CLI: undefined only when resolving it threw. `path: ''` still counts as resolved (Copilot sessions stay on). */
  copilotBinary?: () => BinaryInfo | undefined;
  /** The codex CLI, the same way. */
  codexBinary?: () => BinaryInfo | undefined;
  git: GitService;
  files: FileService;
  repos: RecentRepos;
  activity: ActivityLog;
  accounts: AccountService;
  usage: UsageMonitor;
  store: ConversationStore;
  index: TranscriptIndex;
  /** Settings › Storage (§5.8c). A filesystem sweep lives behind a service, never inline in a handler. */
  stale: StaleSessions;
  sessions: SessionManager;
  /** conversations.watchAgents / unwatchAgents: live per-agent activity, only while a view watches (sessions/agentActivity.ts). */
  agentActivity: AgentActivityWatcher;
  terminals: TerminalManager;
  routines: RoutineService;
  prompts: PromptHistory;
  browserProfiles: BrowserProfiles;
  agentBrowser: AgentBrowser;
  /** Remote control (docs/REMOTE.md). Every channel of the `remote` group is `never` for a phone, so these only ever run for a window. */
  remote: RemoteService;
  /** conversations.saveAttachment: dropped or pasted media with no path on disk, in MuxCode's own folder (files/AttachmentStore.ts). */
  attachments: AttachmentStore;
  /** Notifications (§5.8b): `app.testNotification` is the only handler that touches it. Absent in a headless graph. */
  notifications?: NotificationService;
  /** Computer control (§5.21): the helper, the guard, rules and the audit log. */
  computer: ComputerService;
  /** §5.10: the terminals no window holds, parked until the window that shows their session takes them (terminal.adopt). */
  parking: TerminalParking;
  /** windows.list: the binding's popped sessions, and the sessions whose parked terminals or carry wait. */
  windowsList: () => WindowsList;
  /** §5.19a, §5.10: the owners (windows) whose browser.watch of this session still stands, the caller's included. */
  browserWatchers: (conversationId: string) => string[];
}

/** What one owner (window) holds. `released` is set when the owner went away; late results of its calls are undone. */
export interface HandlerScope {
  owner: string;
  released: boolean;
  /** cwd -> git.watch refs this owner took (unwatch never goes below them, so another window's watch is never dropped). */
  watches: Map<string, number>;
  /** conversationId -> conversations.watchAgents refs this owner took (released with it, like `watches`). */
  agentWatches: Map<string, number>;
  /**
   * §5.19a: the conversations whose in-app browser this owner watches, and its surfaces' ids per conversation. A window that reloads or
   * crashes never sends unwatch / setViewport(null): without this its screencast would run on, and its last size would stay on every tab
   * (and keep deciding the viewport, the largest surface wins) until the owner happened to close the panel again.
   */
  browserWatches: Set<string>;
  browserSurfaces: Map<string, Set<string>>;
  terminals: Set<string>;
  handlers: MuxHandlers | undefined;
  /** Set when a session window's page went (releaseOwner `parkTerminals`): a terminal.open of its that resolves later is parked too. */
  parkOnRelease?: boolean;
}

/**
 * terminalId -> the scope that holds it (the window or phone that opened it or took it over, or the parked scope) and its conversation
 * (shared by every owner). `parkedFrom`: the window a parked terminal was parked from, which may still close it while it waits (a close
 * that crossed the move). `parkedAt`: when it was parked (epoch ms; the parked-shell sweep counts idle time from no earlier). `repaint`:
 * taken over by this window and not yet sized by it (its first resize nudges a repaint, §5.9).
 */
export type TerminalOwners = Map<string, { scope: HandlerScope; conversationId: string; parkedFrom?: HandlerScope; parkedAt?: number; repaint?: boolean }>;

/** URL schemes app.openExternal may open (§5.10 guard): web pages (claude.ai / claude.com sign-in and docs) and mail links. */
export const EXTERNAL_URL_PROTOCOLS: readonly string[] = ['https:', 'http:', 'mailto:'];

/** Throws unless `url` parses and uses an allowed scheme. Returns the normalised URL string. */
export function assertExternalUrl(url: unknown): string {
  if (typeof url !== 'string' || url.length > 8_192) throw new Error('Refusing to open this link');
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Refusing to open this link');
  }
  if (!EXTERNAL_URL_PROTOCOLS.includes(parsed.protocol)) throw new Error(`Refusing to open ${parsed.protocol} links`);
  if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.hostname) throw new Error('Refusing to open this link');
  return parsed.toString();
}

/** Throws unless `p` is an absolute path without NUL bytes (app.revealPath guard). */
export function assertAbsolutePath(p: unknown, what = 'Path'): string {
  if (typeof p !== 'string' || p === '' || p.includes('\0') || !path.isAbsolute(p)) throw new Error(`${what} must be an absolute path`);
  return p;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const isPlainPatch = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** An app route a session window hands to the main window (windows.showMain): a hash path, short, one line. The main window's own router checks the route itself. */
export function assertAppRoute(hash: unknown): string {
  if (typeof hash !== 'string' || !hash.startsWith('#/') || hash.length > ROUTE_HASH_MAX_CHARS || /[\u0000-\u001f\u007f]/.test(hash)) throw new Error('Bad route');
  return hash;
}

/** A Chrome target id, a prompt id or a surface id from the renderer: a short non-empty string. */
const isTabId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128;
const isSurfaceId = isTabId;

export function createHandlers(d: HandlerDeps, scope: HandlerScope, terminalOwners: TerminalOwners): MuxHandlers {
  const { accounts, activity, agentActivity, agentBrowser, browserProfiles, git, files, prompts, routines, sessions, store, terminals, usage } = d;

  /**
   * cwd guard (§4, §5.10): git.*, files.* and accounts.mcpServers(…, cwd) only run in a known Project.path or Conversation.cwd
   * (archived included), so a compromised renderer cannot read or commit anywhere else on disk.
   */
  const knownCwd = (cwd: unknown): cwd is string => {
    if (typeof cwd !== 'string' || cwd === '') return false;
    for (const p of store.listProjects()) {
      if (p.path === cwd) return true;
      if (store.listConversations(p.id, { includeArchived: true }).some((c) => c.cwd === cwd)) return true;
    }
    return false;
  };
  const guardCwd = (cwd: unknown): string => {
    if (!knownCwd(cwd)) throw new Error(`Not a MuxCode project or session folder: ${typeof cwd === 'string' ? cwd : String(cwd)}`);
    return cwd;
  };
  const projectForCwd = (cwd: string) => {
    for (const p of store.listProjects()) {
      if (p.path === cwd) return { project: p };
      const c = store.listConversations(p.id, { includeArchived: true }).find((x) => x.cwd === cwd);
      if (c) return { project: p, conversationId: c.id };
    }
    return undefined;
  };

  /**
   * Closes every terminal of a conversation (claude and shell), whoever opened it: the chat or a removal must be the single writer. Its
   * tombstones go with them (§5.9): the session is going away or starting over.
   */
  const closeTerminalsOf = async (conversationId: string): Promise<void> => {
    const ids = new Set<string>();
    for (const [id, t] of terminalOwners) if (t.conversationId === conversationId) ids.add(id);
    const claude = terminals.claudeTerminalFor(conversationId);
    if (claude) ids.add(claude);
    await Promise.allSettled([...ids].map((id) => terminals.close(id)));
    terminals.dropTombstones(conversationId);
    for (const id of ids) {
      terminalOwners.get(id)?.scope.terminals.delete(id);
      terminalOwners.delete(id);
    }
  };

  const conversationOrThrow = (id: string) => {
    const c = store.getConversation(id);
    if (!c) throw new Error(`Unknown session: ${id}`);
    return c;
  };
  const projectOrThrow = (id: unknown) => {
    const p = typeof id === 'string' ? store.getProject(id) : undefined;
    if (!p) throw new Error(`Unknown project: ${typeof id === 'string' ? id : String(id)}`);
    return p;
  };
  /**
   * A project the store knows, or one removed while its window stays open for unsaved edits (still out, §5.10 project windows): that
   * window can still be raised and asked to close, which the binding answers itself (a gone project's dock closes nothing).
   */
  const projectOrOut = (id: unknown): string => {
    if (typeof id === 'string' && !store.getProject(id) && d.electron.windows?.list().projects.includes(id)) return id;
    return projectOrThrow(id).id;
  };

  /** A default account (Settings or a project's) is never a Grok account (§2, GROK_NO_DEFAULT), whichever client or path sets it. */
  const assertDefaultAccount = (accountId: unknown) => {
    const reason = typeof accountId === 'string' && accountId ? defaultAccountUnavailable(accounts.get(accountId)) : undefined;
    if (reason) throw new Error(reason);
  };

  /**
   * §5.10 Per window: only the scope that holds a terminal (the window, or the phone, that opened or took it over) types into it, sizes
   * it or closes it. From anyone else those calls are silent no-ops: a window that has just given a session away may still have an xterm
   * that answers a query or reports a size, and it must never reach a pty that is now another window's.
   */
  const holds = (terminalId: unknown): terminalId is string =>
    typeof terminalId === 'string' && terminalOwners.get(terminalId)?.scope === scope;
  /** The one exception: a window may still close a terminal it held that is parked, waiting for its session's new window (§5.10). */
  const closesParked = (terminalId: unknown): terminalId is string => {
    const entry = typeof terminalId === 'string' ? terminalOwners.get(terminalId) : undefined;
    return entry !== undefined && entry.scope === d.parking.scope && entry.parkedFrom === scope;
  };
  /** A window's call (never a phone's): the session windows' rules apply to windows only. */
  const windowCaller = !isRemoteScope(scope);

  /** Session windows (§5.10): the Electron half, or "Not available" in a graph without one (tests, the preview mock). */
  const windowsOrThrow = () => {
    const w = d.electron.windows;
    if (!w) throw new Error('Not available');
    return w;
  };
  /**
   * Only the window that holds a session takes over what waits for it (terminal.adopt, windows.takeCarry) or leaves something for the
   * next one (windows.stash): its own window when it is out, else its project's window while that is out, else the main window. So no
   * window can take another's terminals, even while that one reloads.
   */
  const assertHost = (conversationId: string) => {
    const w = d.electron.windows;
    if (w && w.hostOwner(conversationId) !== scope.owner) throw new Error('This session is in another window');
  };

  const handlers = {
    app: {
      async getInfo() {
        const grokBinary = d.grokBinary?.();
        const copilotBinary = d.copilotBinary?.();
        const codexBinary = d.codexBinary?.();
        return {
          name: 'MuxCode' as const, version: d.electron.appVersion, platform: d.electron.platform, home: d.home, userDataDir: d.userData,
          binary: d.binary(), ...(grokBinary ? { grokBinary } : {}), ...(copilotBinary ? { copilotBinary } : {}), ...(codexBinary ? { codexBinary } : {}), settings: d.settings(), git: await git.info(),
        };
      },
      async updateSettings(patch) {
        assertDefaultAccount(patch?.defaultAccountId);   // as accounts.setDefault: never a Grok account (§2)
        const settings = await d.updateSettings(patch);
        // Turning the bypass gate off must reach live sessions: one still running in bypass drops to Ask and respawns without the
        // flag at the next idle boundary (docs/ARCHITECTURE.md §5.8; research §Bypass managed-policy fallback).
        sessions.applySettingsChanged();
        return settings;
      },
      async openExternal(url) {
        await d.electron.openExternal(assertExternalUrl(url));
      },
      // A sheet on the window that asked (§5.10): with session windows the focused one may be another, on another desktop.
      pickDirectory: () => d.electron.pickDirectory(scope.owner),
      async revealPath(p) {
        d.electron.revealPath(assertAbsolutePath(p));
      },
      async copyText(text) {
        d.electron.copyText(String(text ?? ''));
      },
      // Settings › Notifications "Test". It goes down the same path a real approval takes, so what the owner sees and hears here is
      // exactly what they will get at 11 p.m. (§5.8b). Without a notification service (headless, tests) it is a no-op.
      async testNotification(opts) {
        // `sound` in hand means Settings is previewing a pick: ring that one. A refusal from the OS comes back as a rejected call,
        // so the section can say why rather than leaving the owner pressing a button that does nothing.
        d.notifications?.test(opts && typeof opts.sound !== 'undefined' ? { sound: opts.sound } : {});
      },
    },

    setup: {
      scan: () => accounts.scan(),
      importCandidates: (selection) => accounts.importCandidates(selection),
      async completeOnboarding() {
        await d.updateSettings({ onboardingComplete: true });
      },
    },

    accounts: {
      list: async () => accounts.list(),
      update: (id, patch) => accounts.update(id, patch),
      // A Claude account's Refresh also re-reads its usage (AccountService's probe skips get_usage), so an early reset — a spent
      // usage-limit reset credit — lifts its limit at once (TF 4.5). Grok and Codex read their usage in AccountService itself (D14).
      async refresh(id) {
        const a = accounts.get(id);
        const usageRead = a && providerOf(a) === 'claude' ? usage.refresh(id) : undefined;
        const account = await accounts.refresh(id);
        await usageRead;
        return account;
      },
      forget: (id) => accounts.forget(id),
      removeAppOwned: (id) => accounts.removeAppOwned(id),
      beginLogin: (opts) => accounts.beginLogin(opts),
      openLoginUrl: (attemptId) => accounts.openLoginUrl(attemptId),
      submitLoginCode: (attemptId, code) => accounts.submitLoginCode(attemptId, code),
      cancelLogin: (attemptId) => accounts.cancelLogin(attemptId),
      setDefault: (accountId) => accounts.setDefault(accountId),
      previewShellAlias: (accountId, aliasName) => accounts.previewShellAlias(accountId, aliasName),
      installShellAlias: (accountId) => accounts.installShellAlias(accountId),
      mcpServers: async (accountId, cwd) => accounts.mcpServers(accountId, cwd === undefined || cwd === null ? undefined : guardCwd(cwd)),
      confirmNaming: (id) => accounts.confirmNaming(id),
    },

    usage: {
      getAll: async () => usage.getAll(),
      refresh: (accountId) => usage.refresh(accountId),
      async rankFor(conversationId) {
        const conversation = conversationOrThrow(conversationId);
        const project = store.getProject(conversation.projectId);
        const currentAccountId = store.currentAccountId(conversationId) ?? '';
        const live = sessions.liveState(conversationId);
        // The model a target would run: on a Grok, Copilot or Codex session the conversation's own Claude model (D20, kept through the hop),
        // which a Claude target runs and continueOn checks its blocks against — never the other engine's, which no Claude window or block
        // names. Grok's and Copilot's windows are not model-scoped, so their candidates rank the same either way.
        const offClaude = sessionProvider(live, store.latestSegment(conversationId), accounts.get(currentAccountId)) !== 'claude';
        // A Grok account is a candidate only while the Mac runs Grok sessions, marked summaryOnly and after every same-provider one (§5.7).
        return rankAccounts({
          accounts: accounts.list(), states: usage.getAll(), currentAccountId,
          sessionModel: offClaude ? conversation.model : live?.model ?? conversation.model, now: Date.now(),
          ...(project?.allowedAccountIds ? { allowedAccountIds: project.allowedAccountIds } : {}),
          ...(d.grokBinary?.() !== undefined ? { grokSessions: true } : {}),
          // Absent means off. `path: ''` is still a resolved binary, so Copilot sessions stay on.
          copilotSessions: d.copilotBinary?.() !== undefined,
          codexSessions: d.codexBinary?.() !== undefined,
        });
      },
    },

    projects: {
      list: async () => store.listProjects(),
      async add(p) {
        const before = store.listProjects().length;
        const project = await store.addProject(p);
        if (store.listProjects().length > before) {
          activity.add({ kind: 'workspace_created', text: `Added project ${project.name}`, projectId: project.id });
        }
        return project;
      },
      update: async (id, patch) => {
        assertDefaultAccount(patch?.defaultAccountId);   // a project's default account is never a Grok account either (§2)
        return store.updateProject(id, patch);
      },
      async remove(id) {
        const conversations = store.listConversations(id, { includeArchived: true });
        await Promise.allSettled(conversations.map(async (c) => {
          await closeTerminalsOf(c.id);
          await sessions.stop(c.id);
          await sessions.releaseBrowser(c.id);   // after the stop: a tool call of the running process can't open a tab again (§5.19)
          d.electron.windows?.closeFor(c.id);    // §5.10: a session window of it closes, giving nothing back
        }));
        d.electron.windows?.closeForProject(id);   // §5.10: its project window, if it is out, closes, giving nothing back
        store.removeProject(id);
        prompts.forgetProject(id);
      },
      async sessions(projectId) {
        const project = store.getProject(projectId);
        if (!project) throw new Error(`Unknown project: ${projectId}`);
        const conversations = store.listConversations(projectId);
        // App worktrees live under settings.worktreesRoot, outside the project folder: scan them too (§5.8 scanProject).
        const roots = [project.path];
        for (const c of store.listConversations(projectId, { includeArchived: true })) {
          if (c.worktree?.path && !roots.includes(c.worktree.path)) roots.push(c.worktree.path);
        }
        const scans = await Promise.all(roots.map((r) => d.index.scanProject(r).catch(() => [] as DiscoveredSession[])));
        const byPath = new Map<string, DiscoveredSession>();
        for (const s of scans.flat()) if (!byPath.has(s.transcriptPath)) byPath.set(s.transcriptPath, s);
        const discovered = [...byPath.values()].sort((a, b) => b.lastModified - a.lastModified).map((s) => {
          const linked = store.findBySessionId(s.sessionId)?.conversation.id;
          return linked ? { ...s, linkedConversationId: linked } : s;
        });
        return { conversations, discovered };
      },
      recentRepos: () => d.repos.list(),
      async clone(url, parentDir) {
        const dir = await git.clone(url, assertAbsolutePath(parentDir, 'Clone destination'));
        const before = store.listProjects().length;
        const project = await store.addProject(dir);
        if (store.listProjects().length > before) {
          activity.add({ kind: 'workspace_created', text: `Cloned project ${project.name}`, projectId: project.id });
        }
        return project;
      },
      summaries: () => sessions.summaries(),
    },

    conversations: {
      create: (projectId, opts) => sessions.create(projectId, opts),
      importDiscovered: (projectId, session) => sessions.importDiscovered(projectId, session),
      open: (id, opts) => sessions.open(id, opts),
      loadEarlier: (id, beforeItemId, limit) => sessions.loadEarlier(id, beforeItemId, limit),
      rename: (id, title) => sessions.rename(id, title),
      async archive(id) {
        conversationOrThrow(id);
        await closeTerminalsOf(id);
        await sessions.stop(id);
        // Messages held for a turn that will not run now: they were typed for a session the owner is putting away, and `send` would
        // flush them on the first prompt after a restore — a turn nobody asked for, from a context that has moved on.
        await sessions.dequeue(id);
        await sessions.releaseBrowser(id);   // after the stop: a tool call of a still-running process could open a tab again (§5.19)
        d.electron.windows?.closeFor(id);    // §5.10: its session window, if it is out, closes, giving nothing back
        d.notifications?.forget(id);         // the badge, which archive has always been documented to clear (sessions/notifier.ts)
        store.archiveConversation(id);
      },
      async unarchive(id) {
        conversationOrThrow(id);
        store.unarchiveConversation(id);   // the record only: nothing was deleted, so nothing has to be rebuilt, and nothing is restarted (§5.8)
        d.electron.windows?.restored(id);  // §5.10: a window of it that stayed open after the archive is its session's window again
      },
      clearContext: (id, opts) => {
        conversationOrThrow(id);
        return sessions.clearContext(id, opts ?? {});
      },
      previewRemove: (id) => {
        conversationOrThrow(id);
        return sessions.previewRemove(id);
      },
      async remove(id, opts) {
        const conversation = conversationOrThrow(id);
        await closeTerminalsOf(id);
        const result = await sessions.remove(id, opts);
        await sessions.releaseBrowser(id);   // once the process has stopped, like archive
        d.electron.windows?.closeFor(id);    // §5.10: like archive, its session window closes, giving nothing back
        // The messages sent from this session's composer are its content too, so they go with its transcripts, and so do the files
        // dropped or pasted into it (saveAttachment: the transcripts' @-mentions are all that pointed at them) and the activity entries
        // that name it. Its screenshots went inside sessions.remove, read out of the transcripts before they were unlinked. Nothing else
        // the app holds is the session's alone: an agent browser profile is the owner's and is shared between sessions (§5.19), and a
        // routine's run history is the routine's record of what it did.
        if (opts?.transcripts === true) {
          prompts.forgetConversation(conversation.projectId, id);
          activity.forgetConversation(id);
          await d.attachments.removeConversation(id).catch((err: unknown) => console.warn('[attachments] could not remove', id, err));
        }
        return result;
      },
      send: (id, text, opts) => sessions.send(id, text, { interrupt: opts?.interrupt === true }),
      dequeue: (id, messageId) => sessions.dequeue(id, typeof messageId === 'string' ? messageId : undefined),
      interrupt: (id, opts) => sessions.interrupt(id, { holdQueue: opts?.holdQueue === true }),
      stop: (id) => sessions.stop(id),
      setModel: (id, model) => sessions.setModel(id, model),
      listModels: (id) => sessions.listModels(id),
      slashCommands: (id) => sessions.slashCommands(id),
      setEffort: (id, effort) => sessions.setEffort(id, effort),
      setUltracode: (id, on) => sessions.setUltracode(id, on),
      setChrome: (id, on) => sessions.setChrome(id, on),
      checkChrome: (id) => sessions.checkChrome(id),
      selectChromeBrowser: (id, deviceId) => sessions.selectChromeBrowser(id, deviceId),
      setBrowserProfile: (id, profileId) => sessions.setBrowserProfile(id, typeof profileId === 'string' ? profileId : null),
      setComputer: (id, on) => sessions.setComputer(id, on === true),
      setPermissionMode: (id, mode) => sessions.setPermissionMode(id, mode),
      // The owner goes with the answer: a paired phone (`remote:<deviceId>`) may only ever allow viewing an app (§5.21).
      respondPermission: (id, requestId, decision) => sessions.respondPermission(id, requestId, decision, { owner: scope.owner }),
      previewSwitch: (id, toAccountId) => sessions.previewSwitch(id, toAccountId),
      handoffPreview: (id, toAccountId) => sessions.handoffPreview(id, toAccountId),
      regenerateHandoffSummary: (id, toAccountId, opts) => sessions.regenerateHandoffSummary(id, toAccountId, opts),
      async continueOn(id, toAccountId, opts) {
        // Every check the chat path makes, first and for every mode, before a terminal is switched or closed: a refused handoff (a Grok
        // side, a limited target, a missing org acknowledgement, a signed-out Grok home, …) never touches running work (grok design D17).
        // A TUI fork's model-scoped block is switchAccount's to judge, on the model the fork runs: the chat state's may be stale (§5.10).
        const terminalId = terminals.claudeTerminalFor(id);
        sessions.assertCanContinueOn(id, toAccountId, opts, { terminalFork: !!terminalId && opts?.mode === 'full_history' });
        await sessions.assertTargetSignedIn(toAccountId);
        if (!terminalId) return sessions.continueOn(id, toAccountId, opts);
        if (opts?.mode === 'full_history') {
          // The interactive TUI is the session's writer: fork it into the target profile in the same terminal (TF 3.5). switchAccount makes
          // the chat path's checks too (policy, sign-in, org acknowledgement, a limited target, a model the target lacks) before the TUI stops,
          // the block on the model the fork runs (the conversation's, else the TUI transcript's newest) among them.
          await terminals.switchAccount(terminalId, toAccountId, { acknowledgeCrossOrg: opts.acknowledgeCrossOrg });
          const conversation = store.getConversation(id);
          const project = conversation ? store.getProject(conversation.projectId) : undefined;
          const alias = accounts.get(toAccountId)?.alias ?? toAccountId;
          activity.add({
            kind: 'account_switched', text: `Switched ${project?.name ?? conversation?.title ?? 'a session'} to ${alias}`,
            conversationId: id, accountId: toAccountId, ...(project ? { projectId: project.id } : {}),
          });
          return;
        }
        // Summary / clean: the new session cannot share the session with the TUI. Every check ran above, before the TUI is closed, so a
        // refused handoff never kills running work; dock shells stay (same cwd).
        await terminals.close(terminalId);
        terminalOwners.get(terminalId)?.scope.terminals.delete(terminalId);
        terminalOwners.delete(terminalId);
        return sessions.continueOn(id, toAccountId, opts);
      },
      scheduleResumeAtReset: async (id) => sessions.scheduleResumeAtReset(id),
      cancelScheduledResume: async (id) => sessions.cancelScheduledResume(id),
      terminalCommand: async (id) => sessions.terminalCommand(id),
      tasks: (id) => sessions.tasks(id),
      backgroundTasks: (id) => sessions.backgroundTasks(id),
      stopBackgroundTask: (id, taskId) => sessions.stopBackgroundTask(id, taskId),
      taskOutput: (id, taskId) => sessions.taskOutput(id, taskId),
      agentTranscript: (id, opts) => sessions.agentTranscript(id, opts),
      async watchAgents(id) {
        const c = conversationOrThrow(id);
        if (scope.released) return [];
        // The ref is taken before the seed is read, so a window that goes away meanwhile releases it (releaseOwner).
        scope.agentWatches.set(c.id, (scope.agentWatches.get(c.id) ?? 0) + 1);
        return agentActivity.watch(c.id);
      },
      async unwatchAgents(id) {
        // Never guarded (the session may be gone) and never below this owner's own refs, so another window's watch is never dropped.
        if (typeof id !== 'string') return;
        const n = scope.agentWatches.get(id) ?? 0;
        if (n === 0) return;
        if (n === 1) scope.agentWatches.delete(id);
        else scope.agentWatches.set(id, n - 1);
        agentActivity.unwatch(id);
      },
      async saveAttachment(id, file) {
        const c = conversationOrThrow(id);
        return d.attachments.save(c.id, file);
      },
    },

    git: {
      async status(cwd) {
        const dir = guardCwd(cwd);
        const status = await git.status(dir);
        sessions.noteGitStatus(dir, status);   // summaries (toolbar, Mission Control, palette) follow what the panel shows
        return status;
      },
      diff: async (cwd, p, opts) => git.diff(guardCwd(cwd), p, opts),
      async commit(cwd, message, paths, opts) {
        const dir = guardCwd(cwd);
        const before = await git.status(dir);
        const staged = opts?.staged === true;
        const result = await git.commit(dir, message, paths, staged ? { staged } : undefined);
        if (result.ok) {
          const n = staged ? before.files.filter((f) => f.staged).length : Array.isArray(paths) && paths.length > 0 ? paths.length : before.files.length;
          const where = projectForCwd(dir);
          activity.add({
            kind: 'committed', text: `Committed ${plural(n, 'file')}${before.branch ? ` on ${before.branch}` : ''}`,
            ...(where ? { projectId: where.project.id } : {}), ...(where?.conversationId ? { conversationId: where.conversationId } : {}),
          });
        }
        return result;
      },
      branches: async (cwd) => git.branches(guardCwd(cwd)),
      async removeWorktree(conversationId, opts) {
        conversationOrThrow(conversationId);
        // Refuse before anything stops: without force a worktree with changed or ignored files (the UI forces after listing them), with
        // force any changed or ignored path the user did not review. SessionManager checks again once the session has stopped.
        await sessions.assertWorktreeRemovable(conversationId, opts);
        await closeTerminalsOf(conversationId);   // shells and the TUI run inside the folder that goes away
        await sessions.removeWorktree(conversationId, opts);
      },
      previewRemoveWorktree: (conversationId) => sessions.previewRemoveWorktree(conversationId),
      async watch(cwd) {
        const dir = guardCwd(cwd);
        if (scope.released) return;
        git.watch(dir);
        scope.watches.set(dir, (scope.watches.get(dir) ?? 0) + 1);
      },
      async unwatch(cwd) {
        // Never guarded (the project may be gone) and never below this owner's own refs.
        if (typeof cwd !== 'string') return;
        const n = scope.watches.get(cwd) ?? 0;
        if (n === 0) return;
        if (n === 1) scope.watches.delete(cwd);
        else scope.watches.set(cwd, n - 1);
        git.unwatch(cwd);
      },
    },

    files: {
      list: async (cwd, dir) => files.list(guardCwd(cwd), dir),
      read: async (cwd, p) => files.read(guardCwd(cwd), p),
      search: async (cwd, query, limit) => files.search(guardCwd(cwd), query, limit),
      open: async (cwd, p) => files.open(guardCwd(cwd), p),
      write: async (cwd, p, content, opts) => files.write(guardCwd(cwd), p, content, opts ?? {}),
      create: async (cwd, p, kind) => files.create(guardCwd(cwd), p, kind),
      rename: async (cwd, from, to) => files.rename(guardCwd(cwd), from, to),
      remove: async (cwd, p) => files.remove(guardCwd(cwd), p),
      versions: async (cwd, paths) => files.versions(guardCwd(cwd), paths),
    },

    activity: {
      list: async (limit) => activity.list(limit),
    },
    browser: {   // §5.19: BrowserProfiles validates names; a removed profile leaves no session or setting pointing at it
      chrome: () => findChrome({ home: d.home }),
      profiles: async () => browserProfiles.list(),
      statuses: async () => agentBrowser.statuses(),
      createProfile: (input) => browserProfiles.create({ name: input?.name, color: input?.color, showWindow: input?.showWindow }),
      updateProfile: async (id, patch) => {
        const before = browserProfiles.get(id);
        const updated = browserProfiles.update(id, isPlainPatch(patch) ? patch : {});
        // Showing or hiding the window is a launch flag: the profile's running Chrome closes now and starts the new way on its next use. Not
        // while a browser tool runs for any session on it (closing Chrome would cut that tool off): then it keeps its mode until it next
        // starts, and its status says which it runs as (windowVisible). A sign-in window stays open too (no agent Chrome runs meanwhile,
        // and stop would quit it). Nor when the running Chrome already runs the new way (the setting was turned the other way while a tool
        // ran, then back): closing it would only close its tabs.
        if (before && before.showWindow !== updated.showWindow && !agentBrowser.isSigningIn(id) && !agentBrowser.agentActiveOn(id)
          && agentBrowser.launchedWithWindow(id) !== updated.showWindow) {
          await agentBrowser.stop(id);
        }
        return updated;
      },
      async removeProfile(id) {
        const profile = browserProfiles.get(id);
        if (!profile) throw new Error('Unknown browser profile');
        // From here no Chrome starts on the profile: agent calls and Sign in… are refused until the folder is gone.
        agentBrowser.beginRemove(id);
        const detaching: Promise<void>[] = [];
        try {
          await agentBrowser.stop(id);   // its agent Chrome and a sign-in Chrome MuxCode opened
          // A Chrome still on the folder (a sign-in window left from before MuxCode restarted) would write it back after the delete (TF 5.14).
          if (await profileInUse(browserProfiles.dirFor(id))) {
            throw new Error(`Quit the Chrome that has “${profile.name}” open, then delete the profile.`);
          }
          // Archived sessions too. Each call stores the change before its first await; live sessions restart without holding up the delete.
          for (const c of store.listAllConversations({ includeArchived: true })) {
            if (c.browserProfileId === id) detaching.push(sessions.setBrowserProfile(c.id, null).catch(() => undefined));
          }
          if (d.settings().defaultBrowserProfileId === id) await d.updateSettings({ defaultBrowserProfileId: undefined });
          await browserProfiles.remove(id);
        } finally {
          agentBrowser.endRemove(id);
        }
        await Promise.allSettled(detaching);
      },
      openProfile: (id, url) => agentBrowser.openForSignIn(id, typeof url === 'string' ? url : undefined),
      stopProfile: (id) => agentBrowser.stop(id),
      setWindowVisible: (id, visible) => agentBrowser.setWindowVisible(id, visible === true),
      async watch(conversationId) {
        const id = conversationOrThrow(conversationId).id;
        // A window that went away starts nothing; the ref is taken before the watch starts, so one leaving meanwhile releases it.
        if (scope.released) return agentBrowser.view(id);
        scope.browserWatches.add(id);
        return agentBrowser.watch(id);
      },
      async unwatch(conversationId) {
        if (typeof conversationId !== 'string') return;
        scope.browserWatches.delete(conversationId);
        // This window's surfaces stop deciding the tabs' size; another window's stay, whether it watches yet or not (§5.10).
        const mine = scope.browserSurfaces.get(conversationId);
        scope.browserSurfaces.delete(conversationId);
        for (const surfaceId of mine ?? []) agentBrowser.setViewport(conversationId, surfaceId, null);
        // Another window still showing this session's browser keeps its screencast (releaseOwner makes the same check).
        if (d.browserWatchers(conversationId).length > 0) return;
        await agentBrowser.unwatch(conversationId, { keepSurfaces: true });
      },
      // §5.19a, the in-app browser. Each validates with the @shared guards first, then the session, then acts. None of them is ever
      // reachable from a phone (policy.ts `never`).
      async setViewport(conversationId, surfaceId, size) {
        // A surface unmounting says null, also for a session deleted meanwhile: that must never throw.
        if (size === null) {
          if (typeof conversationId === 'string' && typeof surfaceId === 'string') {
            const mine = scope.browserSurfaces.get(conversationId);
            mine?.delete(surfaceId);
            if (mine?.size === 0) scope.browserSurfaces.delete(conversationId);
            agentBrowser.setViewport(conversationId, surfaceId, null);
          }
          return;
        }
        if (!isBrowserSurfaceSize(size) || !isSurfaceId(surfaceId)) throw new Error('Bad browser viewport');
        const id = conversationOrThrow(conversationId).id;
        if (scope.released) return;   // a gone window's late report must not size the tabs for nobody
        let mine = scope.browserSurfaces.get(id);
        if (!mine) scope.browserSurfaces.set(id, (mine = new Set()));
        mine.add(surfaceId);
        agentBrowser.setViewport(id, surfaceId, size);
      },
      // Synchronous up to the enqueue (no await before it), so two input calls can never overtake each other (ordered like the IPC).
      async input(conversationId, tabId, event) {
        if (!isBrowserInputEvent(event) || !isTabId(tabId)) throw new Error('Bad browser input');
        agentBrowser.input(conversationOrThrow(conversationId).id, tabId, event);
      },
      async clipboard(conversationId, tabId, action) {
        if (!isBrowserClipboardAction(action) || !isTabId(tabId)) throw new Error('Bad browser input');
        await agentBrowser.clipboard(conversationOrThrow(conversationId).id, tabId, action);
      },
      async navigate(conversationId, tabId, action) {
        if (!isBrowserNavAction(action) || !isTabId(tabId)) throw new Error('Bad browser input');
        await agentBrowser.navigate(conversationOrThrow(conversationId).id, tabId, action);
      },
      async openTab(conversationId, input) {
        if (input !== undefined && (typeof input !== 'string' || input.length > BROWSER_ADDRESS_MAX)) throw new Error('Bad browser input');
        return agentBrowser.openUserTab(conversationOrThrow(conversationId).id, input);
      },
      async closeTab(conversationId, tabId) {
        if (!isTabId(tabId)) throw new Error('Bad browser input');
        await agentBrowser.closeUserTab(conversationOrThrow(conversationId).id, tabId);
      },
      async selectTab(conversationId, tabId) {
        if (!isTabId(tabId)) throw new Error('Bad browser input');
        return agentBrowser.selectViewedTab(conversationOrThrow(conversationId).id, tabId);
      },
      async setFollow(conversationId, follow) {
        return agentBrowser.setFollow(conversationOrThrow(conversationId).id, follow === true);
      },
      async answer(conversationId, tabId, promptId, answer) {
        if (!isBrowserPromptAnswer(answer) || !isTabId(tabId) || !isTabId(promptId)) throw new Error('Bad browser input');
        await agentBrowser.answer(conversationOrThrow(conversationId).id, tabId, promptId, answer);
      },
      activities: async () => agentBrowser.activities(),
    },
    prompts: {   // §5.18: the session's project decides the history; PromptHistory validates the entry
      history: async (conversationId) => {
        const c = conversationOrThrow(conversationId);
        return prompts.list(c.projectId, c.id);
      },
      record: async (conversationId, entry) => {
        const c = conversationOrThrow(conversationId);
        prompts.record({ projectId: c.projectId, conversationId: c.id, text: entry?.text, attachments: entry?.attachments });
      },
    },
    routines: {   // §5.17: the service validates every input
      list: async () => routines.list(),
      create: (input) => routines.create(input),
      update: (id, patch) => routines.update(id, patch),
      remove: (id) => routines.remove(id),
      runNow: (id) => routines.runNow(id),
    },
    terminal: {
      async open(conversationId, opts) {
        const w = d.electron.windows;
        // §5.10: a session's terminals open in the window that shows it. A phone keeps its own rules (REMOTE.md §3).
        if (windowCaller && w && w.hostOwner(conversationId) !== scope.owner) throw new Error('This session is in another window');
        const result = await terminals.open(conversationId, opts);
        // A background command typed in here for the owner (Run it / Move it to a terminal): the summary stops offering its time limit
        // to a phone while this terminal lives (§5.8 summaries; services.ts ends it at terminal.exit). A terminal closed below, for a
        // window that went, was never handed one.
        const handOff = () => {
          const taskId = opts?.limitTaskId;
          if (typeof taskId !== 'string' || !taskId || !opts?.initialInput || !terminals.info(result.terminalId)) return;
          sessions.noteLimitHandoff(conversationId, taskId, result.terminalId);
        };
        if (scope.released) {
          // The window went while the pty (or the TUI) started. A session window's terminals wait for the session's next window, and so
          // does this one; any other window's would never be closed by anyone.
          if (scope.parkOnRelease && d.parking.park(result.terminalId, conversationId, scope)) {
            handOff();
            return { ...result, moved: true as const };
          }
          void terminals.close(result.terminalId);
          return result;
        }
        handOff();
        if (windowCaller && w && w.hostOwner(conversationId) !== scope.owner) {
          // The session moved to another window while the pty or the TUI started: that window takes it over (terminal.adopt, on the
          // windows.changed parking announces), and this one drops the tab. A pending Claude TUI never holds the lock with no view.
          d.parking.park(result.terminalId, conversationId, scope);
          return { ...result, moved: true as const };
        }
        scope.terminals.add(result.terminalId);
        terminalOwners.set(result.terminalId, { scope, conversationId });
        return result;
      },
      async write(terminalId, data) {
        if (holds(terminalId)) terminals.write(terminalId, data);
      },
      async resize(terminalId, cols, rows) {
        if (!holds(terminalId)) return;
        const entry = terminalOwners.get(terminalId)!;
        const repaint = entry.repaint === true;
        delete entry.repaint;
        terminals.resize(terminalId, cols, rows, repaint ? { repaint } : undefined);
      },
      async close(terminalId) {
        if (!holds(terminalId) && !closesParked(terminalId)) return;
        await terminals.close(terminalId);
        const owner = terminalOwners.get(terminalId);
        owner?.scope.terminals.delete(terminalId);
        terminalOwners.delete(terminalId);
      },
      // §5.10: the session's parked terminals and tombstones, to the window that shows it (its host only), each with its screen. Pulled,
      // not pushed: every window adopts what it hosts at boot and on each windows.changed, so a second call finds nothing.
      async adopt(conversationId) {
        const c = conversationOrThrow(conversationId);
        assertHost(c.id);
        if (scope.released || !windowCaller) return [];
        return d.parking.take(scope, c.id);
      },
    },

    // docs/REMOTE.md §1.4: the whole group is `never` in REMOTE_POLICY, so a paired phone is refused here before a handler is
    // reached. Pairing a device and arming a capability happen at the Mac, behind the owner's own keyboard, and nowhere else.
    // §5.8c: the only list an archived session appears in. A record read plus one stat per transcript — no directory walk.
    storage: {
      archived: () => sessions.archivedSessions(),
      scan: () => d.stale.scan(),
      remove: (reviewed) => d.stale.remove(reviewed),
    },

    // §5.21. The guard, the rules and the audit live in ComputerService; these only check their arguments. A paired phone reaches
    // getState, stop and revokeApp only (REMOTE_POLICY), and its Stop is audited as the phone's.
    computer: {
      getState: () => d.computer.stateNow(),
      startHelper: () => d.computer.startHelper(),
      installHelper: () => d.computer.installHelper(),
      removeHelper: () => d.computer.removeHelper(),
      restartHelper: () => d.computer.restartHelper(),
      requestPermission: (kind) => {
        if (kind !== 'screenRecording' && kind !== 'accessibility') throw new Error('Unknown permission');
        return d.computer.requestPermission(kind);
      },
      testCapture: (bundleId) => d.computer.testCapture(typeof bundleId === 'string' ? bundleId : ''),
      apps: () => d.computer.apps(),
      icons: (bundleIds) => d.computer.icons(bundleIds),
      rules: async () => d.computer.rules(),
      setRule: async (app, rule) => d.computer.setRule(app, rule),
      stop: async (conversationId) => {
        const by: StopBy = scope.owner.startsWith('remote:') ? `phone:${scope.owner.slice('remote:'.length)}` : conversationId ? 'chip' : 'settings';
        await d.computer.stop(typeof conversationId === 'string' && conversationId ? conversationId : undefined, by);
      },
      revokeApp: async (conversationId, bundleId) => {
        if (typeof conversationId !== 'string' || typeof bundleId !== 'string') throw new Error('Unknown app');
        d.computer.revokeApp(conversationId, bundleId);
      },
      auditLog: async (limit) => d.computer.auditLog(typeof limit === 'number' ? limit : undefined),
      revealAuditLog: async () => d.computer.revealAuditLog(),
    },
    // §5.10, DESIGN §6.20. The whole group is `never` in REMOTE_POLICY: a window on the Mac is the only caller. What needs no Electron is
    // checked here (the session, onboarding, the arguments, the caller); the binding does the rest (the quit, the windows themselves).
    windows: {
      async popOut(conversationId, opts) {
        const w = windowsOrThrow();
        const c = conversationOrThrow(conversationId);
        if (!d.settings().onboardingComplete) throw new Error('Finish setting up MuxCode first');
        if (c.archived) throw new Error('An archived session cannot open in a window of its own');
        const o = isPlainPatch(opts) ? opts : {};
        const carry = o.carry === undefined ? undefined : parseSessionCarry(o.carry);
        if (carry === null) throw new Error('Bad session carry');
        return w.popOut(scope.owner, c.id, {
          hash: sessionRouteHash(c.id, o.hash),
          ...(o.at === 'cursor' ? { at: 'cursor' as const } : {}),
          ...(o.outside === true ? { outside: true as const } : {}),
          ...(o.near === 'self' ? { near: 'self' as const } : {}),
          ...(carry ? { carry } : {}),
        });
      },
      async dock(conversationId, opts) {
        const w = windowsOrThrow();
        const answer = await w.dock(conversationOrThrow(conversationId).id, { show: isPlainPatch(opts) && opts.show === true });
        return answer.refused ? { refused: true as const } : {};
      },
      async focus(conversationId, opts) {
        const w = windowsOrThrow();
        const c = conversationOrThrow(conversationId);
        const hash = isPlainPatch(opts) ? opts.hash : undefined;
        return w.focus(c.id, hash === undefined ? {} : { hash: sessionRouteHash(c.id, hash) });
      },
      async showMain(opts) {
        const w = windowsOrThrow();
        const o = isPlainPatch(opts) ? opts : {};
        if (o.action !== undefined && !(MENU_ACTIONS as readonly unknown[]).includes(o.action)) throw new Error('Unknown menu action');
        await w.showMain({
          ...(o.hash !== undefined ? { hash: assertAppRoute(o.hash) } : {}),
          ...(o.action !== undefined ? { action: o.action as MenuAction } : {}),
        });
      },
      list: async () => d.windowsList(),
      async stash(conversationId, carry) {
        const w = windowsOrThrow();
        const c = conversationOrThrow(conversationId);
        // §5.10 gone: nothing of an archived session comes back to the main window, a carry included.
        if (c.archived) throw new Error('This session was archived');
        assertHost(c.id);
        const parsed = parseSessionCarry(carry);
        if (!parsed) throw new Error('Bad session carry');
        w.stash(c.id, parsed);
      },
      async takeCarry(conversationId) {
        const w = d.electron.windows;
        if (!w) return null;
        const c = conversationOrThrow(conversationId);
        assertHost(c.id);
        return w.takeCarry(c.id);
      },
      async keepOpen() {
        windowsOrThrow().keepOpen(scope.owner);
      },
      async setEdited(edited) {
        windowsOrThrow().setEdited(scope.owner, edited === true);
      },
      async setInterruptible(on) {
        windowsOrThrow().setInterruptible?.(scope.owner, on === true);
      },
      // Project windows (§2d, DESIGN §6.21): a whole project out, and back. A route is the project's own (its page, or one of its
      // sessions); the binding decides which, from the registry and the store.
      async popOutProject(projectId, opts) {
        const w = windowsOrThrow();
        const project = projectOrThrow(projectId);
        if (!d.settings().onboardingComplete) throw new Error('Finish setting up MuxCode first');
        const o = isPlainPatch(opts) ? opts : {};
        const carries = o.carries === undefined ? undefined : parseProjectCarries(o.carries);
        if (carries === null) throw new Error('Bad project carries');
        // Each carry is its session's: one of this project's that the calling window holds now (the binding drops one out on its own).
        if (carries) {
          for (const id of Object.keys(carries)) {
            const c = store.getConversation(id);
            if (!c || c.projectId !== project.id || c.archived) throw new Error('Bad project carries');
            assertHost(c.id);
          }
        }
        return w.popOutProject(scope.owner, project.id, {
          ...(o.hash !== undefined ? { hash: assertAppRoute(o.hash) } : {}),
          ...(o.at === 'cursor' ? { at: 'cursor' as const } : {}),
          ...(o.outside === true ? { outside: true as const } : {}),
          ...(carries ? { carries } : {}),
        });
      },
      async dockProject(projectId, opts) {
        const w = windowsOrThrow();
        const id = projectOrOut(projectId);
        const o = isPlainPatch(opts) ? opts : {};
        const answer = await w.dockProject(id, {
          show: o.show === true,
          ...(o.hash !== undefined ? { hash: assertAppRoute(o.hash) } : {}),
        });
        return answer.refused ? { refused: true as const } : {};
      },
      async focusProject(projectId, opts) {
        const w = windowsOrThrow();
        const id = projectOrOut(projectId);
        const hash = isPlainPatch(opts) ? opts.hash : undefined;
        return w.focusProject(id, hash === undefined ? {} : { hash: assertAppRoute(hash) });
      },
    },
    remote: {
      getState: async () => d.remote.state(),
      setEnabled: (on) => d.remote.setEnabled(on === true),
      setTailscale: (on) => d.remote.setTailscale(on === true),
      beginPairing: async () => d.remote.beginPairing(),
      confirmPairing: (attemptId, sas) => d.remote.confirmPairing(String(attemptId ?? ''), String(sas ?? '')),
      devices: async () => d.remote.devices(),
      setCapabilities: (deviceId, caps) => d.remote.setCapabilities(deviceId, isPlainPatch(caps) ? (caps as Partial<RemoteCaps>) : {}),
      revokeDevice: (deviceId) => d.remote.revokeDevice(deviceId),
    },
  } satisfies MuxHandlers;

  return handlers;
}
