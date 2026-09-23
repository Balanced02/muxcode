// MuxHandlers built from the services (docs/ARCHITECTURE.md §5.10 handlers + guards). One handlers object per owner
// (a renderer webContents), so the git watch refs and terminals a window opens can be released when it reloads, crashes or closes.
// `satisfies MuxHandlers` below makes the typecheck prove that every MuxApi method (IPC_CHANNELS) has a handler.

import type { AgentBrowser } from '../browser/AgentBrowser';
import type { BrowserProfiles } from '../browser/BrowserProfiles';
import { findChrome, profileInUse } from '../browser/chrome';
import path from 'node:path';
import type { MuxHandlers } from '@shared/ipc';
import type { AppSettings, BinaryInfo, DiscoveredSession, RemoteCaps } from '@shared/models';
import { rankAccounts } from '@shared/usage/rank';
import type { AccountService } from '../accounts/AccountService';
import type { ActivityLog } from '../activity/ActivityLog';
import type { FileService } from '../files/FileService';
import type { GitService } from '../git/GitService';
import type { RecentRepos } from '../repos/RecentRepos';
import type { PromptHistory } from '../prompts/PromptHistory';
import type { RoutineService } from '../routines/RoutineService';
import type { ElectronBindings } from '../services';
import type { RemoteService } from '../remote/RemoteService';
import type { ConversationStore } from '../sessions/ConversationStore';
import type { NotificationService } from '../sessions/notifier';
import type { SessionManager } from '../sessions/SessionManager';
import type { TranscriptIndex } from '../sessions/TranscriptIndex';
import type { StaleSessions } from '../sessions/StaleSessions';
import type { TerminalManager } from '../terminal/TerminalManager';
import type { UsageMonitor } from '../usage/UsageMonitor';

export interface HandlerDeps {
  home: string;
  userData: string;
  electron: ElectronBindings;
  settings: () => AppSettings;
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  binary: () => BinaryInfo;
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
  terminals: TerminalManager;
  routines: RoutineService;
  prompts: PromptHistory;
  browserProfiles: BrowserProfiles;
  agentBrowser: AgentBrowser;
  /** Remote control (docs/REMOTE.md). Every channel of the `remote` group is `never` for a phone, so these only ever run for a window. */
  remote: RemoteService;
  /** Notifications (§5.8b): `app.testNotification` is the only handler that touches it. Absent in a headless graph. */
  notifications?: NotificationService;
}

/** What one owner (window) holds. `released` is set when the owner went away; late results of its calls are undone. */
export interface HandlerScope {
  owner: string;
  released: boolean;
  /** cwd -> git.watch refs this owner took (unwatch never goes below them, so another window's watch is never dropped). */
  watches: Map<string, number>;
  terminals: Set<string>;
  handlers: MuxHandlers | undefined;
}

/** terminalId -> the owner scope that opened it and its conversation (shared by every owner). */
export type TerminalOwners = Map<string, { scope: HandlerScope; conversationId: string }>;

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

export function createHandlers(d: HandlerDeps, scope: HandlerScope, terminalOwners: TerminalOwners): MuxHandlers {
  const { accounts, activity, agentBrowser, browserProfiles, git, files, prompts, routines, sessions, store, terminals, usage } = d;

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

  /** Closes every terminal of a conversation (claude and shell), whoever opened it: the chat or a removal must be the single writer. */
  const closeTerminalsOf = async (conversationId: string): Promise<void> => {
    const ids = new Set<string>();
    for (const [id, t] of terminalOwners) if (t.conversationId === conversationId) ids.add(id);
    const claude = terminals.claudeTerminalFor(conversationId);
    if (claude) ids.add(claude);
    await Promise.allSettled([...ids].map((id) => terminals.close(id)));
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

  const handlers = {
    app: {
      async getInfo() {
        return {
          name: 'MuxCode' as const, version: d.electron.appVersion, platform: d.electron.platform, home: d.home, userDataDir: d.userData,
          binary: d.binary(), settings: d.settings(), git: await git.info(),
        };
      },
      async updateSettings(patch) {
        const settings = await d.updateSettings(patch);
        // Turning the bypass gate off must reach live sessions: one still running in bypass drops to Ask and respawns without the
        // flag at the next idle boundary (docs/ARCHITECTURE.md §5.8; research §Bypass managed-policy fallback).
        sessions.applySettingsChanged();
        return settings;
      },
      async openExternal(url) {
        await d.electron.openExternal(assertExternalUrl(url));
      },
      pickDirectory: () => d.electron.pickDirectory(),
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
      refresh: (id) => accounts.refresh(id),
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
        return rankAccounts({
          accounts: accounts.list(), states: usage.getAll(), currentAccountId: store.currentAccountId(conversationId) ?? '',
          sessionModel: sessions.liveState(conversationId)?.model ?? conversation.model, now: Date.now(),
          ...(project?.allowedAccountIds ? { allowedAccountIds: project.allowedAccountIds } : {}),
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
      update: async (id, patch) => store.updateProject(id, patch),
      async remove(id) {
        const conversations = store.listConversations(id, { includeArchived: true });
        await Promise.allSettled(conversations.map(async (c) => {
          await closeTerminalsOf(c.id);
          await sessions.stop(c.id);
          await sessions.releaseBrowser(c.id);   // after the stop: a tool call of the running process can't open a tab again (§5.19)
        }));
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
        d.notifications?.forget(id);         // the badge, which archive has always been documented to clear (sessions/notifier.ts)
        store.archiveConversation(id);
      },
      async unarchive(id) {
        conversationOrThrow(id);
        store.unarchiveConversation(id);   // the record only: nothing was deleted, so nothing has to be rebuilt, and nothing is restarted (§5.8)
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
        // The messages sent from this session's composer are its content too, so they go with its transcripts. Nothing else the app
        // holds is the session's alone: an agent browser profile is the owner's and is shared between sessions (§5.19), a routine's
        // run history is the routine's record of what it did, and the tool-image cache is content-addressed and shared (§5.8).
        if (opts?.transcripts === true) prompts.forgetConversation(conversation.projectId, id);
        return result;
      },
      send: (id, text, opts) => sessions.send(id, text, { interrupt: opts?.interrupt === true }),
      dequeue: (id, messageId) => sessions.dequeue(id, typeof messageId === 'string' ? messageId : undefined),
      interrupt: (id) => sessions.interrupt(id),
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
      setPermissionMode: (id, mode) => sessions.setPermissionMode(id, mode),
      respondPermission: (id, requestId, decision) => sessions.respondPermission(id, requestId, decision),
      previewSwitch: (id, toAccountId) => sessions.previewSwitch(id, toAccountId),
      handoffPreview: (id, toAccountId) => sessions.handoffPreview(id, toAccountId),
      regenerateHandoffSummary: (id, toAccountId, opts) => sessions.regenerateHandoffSummary(id, toAccountId, opts),
      async continueOn(id, toAccountId, opts) {
        const terminalId = terminals.claudeTerminalFor(id);
        if (!terminalId) return sessions.continueOn(id, toAccountId, opts);
        if (opts?.mode === 'full_history') {
          // The interactive TUI is the session's writer: fork it into the target profile in the same terminal (TF 3.5). switchAccount makes
          // the chat path's checks too (policy, sign-in, org acknowledgement, a limited target, a model the target lacks) before the TUI stops.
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
        // Summary / clean: the new session cannot share the session with the TUI. Every check runs before the TUI is closed, so a refused
        // handoff (limited target, missing org acknowledgement, …) never kills running work; dock shells stay (same cwd).
        sessions.assertCanContinueOn(id, toAccountId, opts);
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
      agentTranscript: (id, opts) => sessions.agentTranscript(id, opts),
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
        // Showing or hiding the window is a launch flag: the profile's running Chrome restarts on its next use. A sign-in window stays open
        // (no agent Chrome runs meanwhile, and stop would quit it).
        if (before && before.showWindow !== updated.showWindow && !agentBrowser.isSigningIn(id)) await agentBrowser.stop(id);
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
      watch: (conversationId) => agentBrowser.watch(conversationOrThrow(conversationId).id),
      unwatch: (conversationId) => agentBrowser.unwatch(conversationId),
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
        const result = await terminals.open(conversationId, opts);
        if (scope.released) {
          // The window reloaded or closed while the pty started: nobody will ever close it.
          void terminals.close(result.terminalId);
          return result;
        }
        scope.terminals.add(result.terminalId);
        terminalOwners.set(result.terminalId, { scope, conversationId });
        return result;
      },
      write: async (terminalId, data) => terminals.write(terminalId, data),
      resize: async (terminalId, cols, rows) => terminals.resize(terminalId, cols, rows),
      async close(terminalId) {
        await terminals.close(terminalId);
        const owner = terminalOwners.get(terminalId);
        owner?.scope.terminals.delete(terminalId);
        terminalOwners.delete(terminalId);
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

    remote: {
      getState: async () => d.remote.state(),
      setEnabled: (on) => d.remote.setEnabled(on === true),
      beginPairing: async () => d.remote.beginPairing(),
      confirmPairing: (attemptId, sas) => d.remote.confirmPairing(String(attemptId ?? ''), String(sas ?? '')),
      devices: async () => d.remote.devices(),
      setCapabilities: (deviceId, caps) => d.remote.setCapabilities(deviceId, isPlainPatch(caps) ? (caps as Partial<RemoteCaps>) : {}),
      revokeDevice: (deviceId) => d.remote.revokeDevice(deviceId),
    },
  } satisfies MuxHandlers;

  return handlers;
}
