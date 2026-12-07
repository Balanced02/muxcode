// Service graph for the main process (docs/ARCHITECTURE.md §5.10). createServices() constructs every service in the
// checklist order, connects their events into one MuxEvent stream and builds the MuxHandlers for the IPC glue (src/main/ipc/handlers.ts).
// No electron import: index.ts passes the Electron pieces in (shell/dialog/clipboard, the notifier), so the whole graph runs in plain
// node against the fake CLI and a temp HOME (tests/integration/main/handlers.test.ts).

import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MenuAction, MuxEvent, MuxHandlers } from '@shared/ipc';
import type { ActivityEntry, AppSettings, BinaryInfo, SignInLoss } from '@shared/models';
import type { Routine } from '@shared/routines';
import type { BrowserActivity, BrowserCursor } from '@shared/browser';
import type { FuseState } from '@shared/computer';
import type { SessionCarry, WindowsList } from '@shared/sessionWindows';
import { runsOnDriver, providerOf } from '@shared/providers';
import { AccountService, CODEX_ACCOUNTS_FILE, COPILOT_ACCOUNTS_FILE, GROK_ACCOUNTS_FILE, type AccountsFile } from './accounts/AccountService';
import { readGlobalConfig } from './accounts/globalConfig';
import { LoginRunner } from './accounts/LoginRunner';
import { ActivityLog, type ActivityFile } from './activity/ActivityLog';
import { PromptHistory, type PromptHistoryFile } from './prompts/PromptHistory';
import { RoutineService, type RoutinesFile } from './routines/RoutineService';
import { resolveClaudeBinary } from './claude/binary';
import { CLI_REGISTRY_FILE, CliRegistry } from './claude/cliRegistry';
import { systemKeychain, type KeychainProbe } from './claude/keychain';
import { accountFromInitialize, modelsForInitialize, probeAccount, probeCommands, ProbeTracker } from './claude/probe';
import { ProjectCommands } from './claude/projectCommands';
import { DEFAULT_SHELL, runShellEnvCapture, type ShellEnvCaptureResult } from './env/shellEnv';
import { resolveCodexBinary } from './codex/binary';
import { CodexLoginRunner } from './codex/CodexLoginRunner';
import { codexHomeHeld, codexHomeMutex } from './codex/homeMutex';
import { CODEX_SESSIONS_DIR } from './codex/paths';
import { probeCodexAccount } from './codex/probe';
import { resolveCopilotBinary } from './copilot/binary';
import { CopilotLoginRunner } from './copilot/CopilotLoginRunner';
import { copilotHomeMutex } from './copilot/homeMutex';
import { COPILOT_SESSIONS_DIR } from './copilot/paths';
import { resolveGrokBinary } from './grok/binary';
import { GrokLoginRunner } from './grok/GrokLoginRunner';
import { homeMutex } from './grok/homeMutex';
import { probeGrokAccount } from './grok/probe';
import { AttachmentStore } from './files/AttachmentStore';
import { ComputerAudit } from './computer/audit';
import { ComputerService } from './computer/ComputerService';
import { helperChildEnv } from './computer/helperEnv';
import type { HelperInstallPlan, InstallerDeps } from './computer/helperInstall';
import { NOT_INCLUDED_MESSAGE, type HelperSelection } from './computer/helperPaths';
import { defaultInstallDeps } from './computer/installerDeps';
import { version as PACKAGE_VERSION } from '../../package.json';
import type { HelperTiming } from './computer/HelperClient';
import type { ComputerUiBindings } from './computer/overlay';
import { ComputerRules } from './computer/rules';
import { FileService } from './files/FileService';
import { resolveGitBinary, type GitBinaryDeps } from './git/gitBinary';
import { GitService, type GitServiceOptions } from './git/GitService';
import { createHandlers, type HandlerDeps, type HandlerScope, type TerminalOwners } from './ipc/handlers';
import { loginDir as defaultLoginDir, osUser, probeDir as defaultProbeDir } from './paths';
import { RecentRepos } from './repos/RecentRepos';
import { ConversationStore } from './sessions/ConversationStore';
import { limitLabel } from './sessions/history';
import { createNotificationService, type NotificationHost, type NotificationService } from './sessions/notifier';
import { AgentActivityWatcher, agentTranscriptOf } from './sessions/agentActivity';
import { PageSnapshots, type PageCapturer } from './agents/PageSnapshots';
import { SessionManager } from './sessions/SessionManager';
import { TranscriptIndex } from './sessions/TranscriptIndex';
import { StaleSessions } from './sessions/StaleSessions';
import { ToolImageStore } from './sessions/toolImages';
import { buildChildEnv } from './env/childEnv';
import { AgentBrowser } from './browser/AgentBrowser';
import { BrowserProfiles, type BrowserProfilesFile } from './browser/BrowserProfiles';
import { BROWSER_INSTRUCTIONS, browserToolList, browserToolSite, runBrowserTool } from './browser/browserTools';
import { findChrome } from './browser/chrome';
import { defaultSettings, migrateSettings } from './settings';
import { JsonStore } from './store/jsonStore';
import { RemoteService } from './remote/RemoteService';
import { createMdnsAdvertiser, ADVERTISE_PID_FILE, type CreateAdvertiserOptions } from './remote/advertise';
import { consoleRemoteLogger } from './remote/log';
import type { PortReclaim } from './remote/server';
import { TerminalManager, type PtySpawn } from './terminal/TerminalManager';
import { createTerminalParking, isRemoteScope, PARKED_SWEEP_MS } from './terminal/parking';
import { snapshotFromCachedUsage, UsageMonitor } from './usage/UsageMonitor';
import { eventAudience, type Audience, type AudienceContext } from './windows/audience';

type Env = Record<string, string | undefined>;
type Notice = Extract<MuxEvent, { type: 'notice' }>;

/** The Electron APIs the handlers use (index.ts passes shell / dialog / clipboard; tests pass recorders). */
export interface ElectronBindings {
  appVersion: string;
  platform: string;
  openExternal(url: string): Promise<void>;
  /**
   * dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] }) → the first path, or null when cancelled. A sheet on the
   * window that asked (`owner`, its webContents id as HandlerScope names it), never on whichever window has the focus: with session
   * windows that may be on another desktop (§5.10).
   */
  pickDirectory(owner: string): Promise<string | null>;
  revealPath(path: string): void;
  copyText(text: string): void;
  /** shell.trashItem: moves a file or folder to the Trash (files.remove). */
  trashItem(path: string): Promise<void>;
  /**
   * `safeStorage.encryptString`, base64. The ONLY way remote control puts a secret on disk (docs/REMOTE.md §4.4): the Mac's static
   * private key and the device registry. Nothing else in the repo may call these two, and neither ever touches Claude's keychain
   * items — CLAUDE.md keeps keychain access attribute-only.
   */
  encryptSecret(plain: string): string;
  decryptSecret(cipher: string): string;
  /**
   * The in-app browser (§5.19a). Its clipboard is the Mac's, never the agent Chrome's (a headless Chrome's clipboard is its own, and tests
   * must stay hermetic): ⌘C / ⌘X write the page's selection here, ⌘V reads it. Async because Electron 44's clipboard is (W3C-shaped). Only
   * these Electron calls: clipboard.readText / read / write and dialog.showOpenDialog, which is what the E2E harness stubs.
   */
  readClipboard(): Promise<{ text: string; html: string }>;
  writeClipboard(c: { text: string; html?: string }): Promise<void>;
  /**
   * The owner's file chooser in a page: MuxCode's own open panel, a sheet on the window that holds the session (`conversationId`: its own
   * window, else main; §5.10), never on whichever window has the focus. Cancel → null.
   */
  pickFiles(o: { multiple: boolean; conversationId: string }): Promise<string[] | null>;
  /** The largest display's scale factor, rounded and clamped to [1, 2]: the headless Chrome renders at it (TF 5.14). */
  displayScale(): number;
  /**
   * Session windows (§5.10): the part only index.ts can do — the BrowserWindows, where they open, which one holds a session, and the
   * carry held in its memory. Absent in a headless graph (tests, the preview mock): the `windows` handlers then refuse the acts ("Not
   * available"), and `list` and `takeCarry` answer that nothing is out and nothing waits. The handlers check the arguments, the session
   * and the caller before they call it.
   */
  windows?: WindowsBinding;
}

/**
 * What index.ts knows about its windows for an event's audience (§5.10 Who hears what): the main window's owner, the focused app
 * window's, and the window a session is out in. The scopes know the rest (who holds a terminal, who watches a session): Services.eventAudience.
 */
export type WindowsAudience = Pick<AudienceContext, 'main' | 'focused' | 'sessionWindowOf' | 'projectWindowOf'>;

/** ElectronBindings.windows. `owner` is the calling window's owner key (its webContents id, as HandlerScope.owner). */
export interface WindowsBinding {
  /**
   * Opens the session in a window of its own, or raises the one it is in ({ opened: false, focused: true }). `hash` is a route of it.
   * `outside`: a drag let go where nothing took it; open only when the pointer is outside `owner`'s window (else { opened: false }).
   */
  popOut(owner: string, conversationId: string, o: { hash: string; at?: 'cursor'; outside?: true; near?: 'self'; carry?: SessionCarry }): Promise<{ opened: boolean; focused?: boolean }>;
  /**
   * Closes the session's window, which gives the session back to the main window; `show` then brings main forward at it. Resolves once
   * the window has gone (or at once when the session is not out), or with `refused` when its page kept it open (unsaved edits: it asks in
   * that window), so the window that asked can say where the question is.
   */
  dock(conversationId: string, o: { show: boolean }): Promise<{ refused?: true }>;
  /**
   * Raises the window that holds the session (an explicit act of the owner only), at `hash` when one is given (else it stays where it
   * is). False when no window could show it.
   */
  focus(conversationId: string, o: { hash?: string }): Promise<boolean>;
  /** Shows the main window (re-created when closed) at an app route, or runs an app-level menu action there. */
  showMain(o: { hash?: string; action?: MenuAction }): Promise<void>;
  list(): WindowsList;
  stash(conversationId: string, carry: SessionCarry): void;
  /** The carry waiting for the session, once; null when none. */
  takeCarry(conversationId: string): SessionCarry | null;
  /** The owner's window shows unsaved edits in its close button. */
  setEdited(owner: string, edited: boolean): void;
  /** The session on the owner's window's screen has a turn running: Session › Interrupt is enabled while that window has the focus. */
  setInterruptible?(owner: string, on: boolean): void;
  /**
   * The owner answered Cancel to the unsaved-edits question in the owner's window: the close is called off, and so is a Move back that
   * asked for it (the window's later close is a plain one). Its Save All or Don't Save closes the window instead, and the Move back goes on.
   */
  keepOpen(owner: string): void;
  /** The owner key of the window that holds the session: its own window, else its project's, else the main window; null when none exists. */
  hostOwner(conversationId: string): string | null;
  /**
   * Opens the project in a window of its own, its sessions with it (but any out in a window of its own), or raises the one it is in ({
   * opened: false, focused: true }). `hash`: a route of the project. `carries`: by session, checked by the handler (parseProjectCarries).
   */
  popOutProject(owner: string, projectId: string, o: { hash?: string; at?: 'cursor'; outside?: true; carries?: Record<string, SessionCarry> }): Promise<{ opened: boolean; focused?: boolean }>;
  /** Closes the project's window, which gives its sessions back to the main window; `show` then brings main forward at `hash` (as dock). */
  dockProject(projectId: string, o: { show: boolean; hash?: string }): Promise<{ refused?: true }>;
  /** Raises the project's window at `hash` (an explicit act of the owner only); a project not out: the main window at its page. */
  focusProject(projectId: string, o: { hash?: string }): Promise<boolean>;
  /** The project was removed: its window, if it is out, closes without giving anything back (its page may refuse, as closeFor's). */
  closeForProject(projectId: string): void;
  /**
   * The session was archived or deleted (its terminals are closed already): its carry goes, and its window, if it is out, closes without
   * giving anything back to the main window. Its page may refuse (unsaved edits); then the window stays and says the session is gone.
   */
  closeFor(conversationId: string): void;
  /**
   * The session was restored from the archive (conversations.unarchive). A window of it that stayed open after closeFor (its page refused:
   * unsaved edits) is its session's window again: its close gives the session back, and Move back brings main forward, as for any other.
   */
  restored(conversationId: string): void;
}

export interface CreateServicesOptions {
  home: string;                                        // paths.homeDir()
  userData: string;                                    // paths.userDataDir()
  electron: ElectronBindings;
  user?: string;                                       // default paths.osUser()
  /** Base env of every child. Default: the login-shell capture (§5.2), retried once in the background when it fell back. */
  baseEnv?: Env;
  keychain?: KeychainProbe;                            // default systemKeychain (attribute-only)
  resolveBinary?: (settings: AppSettings) => Promise<BinaryInfo>;   // default resolveClaudeBinary
  /**
   * The grok CLI (§5.3b); default grok/binary.ts resolveGrokBinary, which searches the login-shell PATH only when `home` is the OS user's
   * own: a test's temp home gets a grok only from MUXCODE_GROK_BIN, a custom path, or this (§0 rule 8). `baseEnv` is the env to search:
   * at start the first capture's, and once more the background retry's when the first fell back.
   */
  resolveGrokBinary?: (settings: AppSettings, baseEnv: Env) => Promise<BinaryInfo>;
  /**
   * The copilot CLI; default copilot/binary.ts resolveCopilotBinary. A test's temp home gets a copilot only from MUXCODE_COPILOT_BIN,
   * a custom path, or this. `baseEnv` is the env to search: at start the first capture's, and once more the background retry's.
   */
  resolveCopilotBinary?: (settings: AppSettings, baseEnv: Env) => Promise<BinaryInfo>;
  /** The codex CLI; default codex/binary.ts resolveCodexBinary. A test's temp home gets a codex only from MUXCODE_CODEX_BIN. */
  resolveCodexBinary?: (settings: AppSettings, baseEnv: Env) => Promise<BinaryInfo>;
  /** Absolute git binary. Default: resolveGitBinary(baseEnv.PATH) (first git that is not Apple's /usr/bin/git stub). */
  gitBinary?: string;
  /**
   * The Electron side of notifications (§5.8b): whether a window is focused, how to show one, and the dock badge and bounce.
   * index.ts passes `electronNotificationHost(...)`; without it the graph builds no notification service and says nothing.
   */
  notificationHost?: NotificationHost;
  /** Called with the stored settings after every app.updateSettings (index.ts: nativeTheme.themeSource). */
  onSettingsChanged?: (settings: AppSettings) => void;
  probeDir?: string;                                   // default paths.probeDir() (<userData>/probe)
  loginDir?: string;                                   // default paths.loginDir() (<userData>/login, 0700)
  /**
   * §5.8f: the off-screen page capturer (index.ts: createOffscreenCapturer). Without it there are no page snapshots: web monitors show
   * the address, the prompt and the result only (tests, the preview mock).
   */
  pageCapturer?: PageCapturer;
  /** §5.8f: the E2E override (snapshotTestOverride): loopback pages may be captured too. Never set by a packaged app. */
  snapshotAllowLocal?: boolean;
  /**
   * Computer control (§5.21). `selection`: which helper this build uses (index.ts: helperPaths.selectHelper; absent: none — "Computer
   * control isn't included in this build"). `ui`: the overlay windows and the menu-bar item (electronOverlay.ts; absent headless).
   * `muxcodeHolds`: MuxCode.app's OWN Screen Recording and Accessibility, read without prompting (both must stay false).
   * `ownFuses`: MuxCode's own Electron fuses, read from the binary it runs (index.ts: fuses.ts ownFusesReader, at launch when packaged).
   * `packaged`: app.isPackaged — a packaged MuxCode clicks only while those fuses read closed (§5.21, owner decision 3).
   * `installDeps`: what installs the helper in ~/Applications (default: installerDeps.ts defaultInstallDeps — codesign for a packaged
   * app, the test double for the E2E fake's payload).
   */
  computer?: {
    selection: () => HelperSelection;
    installDeps?: (plan: HelperInstallPlan) => InstallerDeps;
    ui?: ComputerUiBindings;
    muxcodeHolds?: () => { screen: boolean; accessibility: boolean };
    ownFuses?: () => Promise<FuseState>;
    packaged?: boolean;
    revealPath?: (p: string) => void;
    timing?: Partial<HelperTiming>;
  };
  // ---- test seams (never passed by index.ts) ----
  captureShellEnv?: (o: { shell: string; timeoutMs?: number }) => Promise<ShellEnvCaptureResult>;
  gitBinaryDeps?: GitBinaryDeps;
  gitWatch?: GitServiceOptions['watch'];
  ptySpawn?: PtySpawn;
  /** JsonStore debounce for the app's own stores (default 250 ms). */
  storeDebounceMs?: number;
  /** The parked-shell sweep: how often it runs (default PARKED_SWEEP_MS) and how long a parked shell may idle (IDLE_TERMINAL_CLOSE_MS). */
  parkedSweep?: { everyMs?: number; idleMs?: number };
  /** How long the remote listener holds out for its configured port before taking another (remote/server.ts). Default: PORT_RECLAIM. */
  remotePortReclaim?: PortReclaim;
  /**
   * The DNS-SD announcement's two outside connections (remote/advertise.ts): the `MUXCODE_MDNS` it reads (default `process.env`) and
   * the `dns-sd` it starts (default `child_process.spawn`), plus `ps` and `kill` for the previous run's orphan. A test passes a spawn
   * that records, to see that the graph really announces — and, with the setup's `MUXCODE_MDNS=off`, that it really does not.
   */
  remoteMdns?: Pick<CreateAdvertiserOptions, 'env' | 'spawn' | 'readArgs' | 'kill'>;
}

export interface Services {
  readonly home: string;
  readonly userData: string;
  readonly settingsStore: JsonStore<AppSettings>;
  settings(): AppSettings;
  updateSettings(patch: Partial<AppSettings>): Promise<AppSettings>;
  baseEnv(): Env;
  binary(): BinaryInfo;
  /** The grok CLI found (§5.3b): `path: ''` when there is none to run (its `warning` says why); undefined only when resolving threw. */
  grokBinary(): BinaryInfo | undefined;
  /** The copilot CLI found: `path: ''` when there is none to run (its `warning` says why); undefined only when resolving threw. */
  copilotBinary(): BinaryInfo | undefined;
  /** The codex CLI found, the same way. */
  codexBinary(): BinaryInfo | undefined;
  readonly gitBinary: string;
  readonly git: GitService;
  readonly files: FileService;
  readonly repos: RecentRepos;
  readonly activity: ActivityLog;
  readonly login: LoginRunner;
  readonly accounts: AccountService;
  readonly usage: UsageMonitor;
  readonly store: ConversationStore;
  readonly index: TranscriptIndex;
  /** Settings › Storage (§5.8c): the Claude sessions on disk that no record claims, and their reviewed deletion. */
  readonly stale: StaleSessions;
  readonly sessions: SessionManager;
  /** Live per-agent activity (conversations.watchAgents): tails sub-agent transcripts only while a view watches. */
  readonly agentActivity: AgentActivityWatcher;
  /** §5.8f: MuxCode's own pictures of the pages agents fetch (served at muxcode-image://snapshot/<id>.jpg); absent without a capturer. */
  readonly pageSnapshots?: PageSnapshots;
  /** Tool-result images (screenshots) served as muxcode-image:// URLs (index.ts registers the protocol). */
  readonly toolImages: ToolImageStore;
  /** Dropped or pasted media with no path on disk, saved under <home>/.muxcode/attachments/<conversationId>/ (conversations.saveAttachment). */
  readonly attachments: AttachmentStore;
  /** The agent browser (§5.19): its Chrome profiles and their running Chrome instances. */
  readonly browserProfiles: BrowserProfiles;
  readonly agentBrowser: AgentBrowser;
  readonly terminals: TerminalManager;
  readonly routines: RoutineService;
  readonly prompts: PromptHistory;
  /** Remote control (docs/REMOTE.md): the LAN listener, the device registry and the live phone sessions. */
  readonly remote: RemoteService;
  /** Computer control (§5.21): the helper, the guard, rules, the audit log, the overlay. */
  readonly computer: ComputerService;
  /** Notifications and the dock badge (§5.8b); undefined when no `notificationHost` was given (tests, headless). */
  readonly notifications?: NotificationService;
  readonly electron: ElectronBindings;
  /** Every MuxEvent for the renderer (index.ts forwards them with createEventSender). Returns an unsubscribe function. */
  onEvent(cb: (e: MuxEvent) => void): () => void;
  /**
   * The windows that hear an event (§5.10 Who hears what, windows/audience.ts): the scopes answer who holds a terminal (none while it is
   * parked) and who watches a session's browser or agents; `windows` (index.ts) who is main, focused, and which window a session is out
   * in. Read at the moment of the call: `windows`' getters are asked only for the events that need them.
   */
  eventAudience(e: MuxEvent, windows: WindowsAudience): Audience;
  /** Emits a `notice` MuxEvent. `persistent` notices are also re-sent to the main window whenever its page (re)loads (startup conditions). */
  notice(level: Notice['level'], message: string, o?: { persistent?: boolean }): void;
  /** Persistent notices (missing claude binary, git stub without developer tools) for the main window's freshly loaded page. */
  startupNotices(): Notice[];
  /** MuxHandlers for one sender (a webContents id): git.watch / watchAgents refs and terminal ids it opens are tracked per owner. */
  handlersFor(owner: string): MuxHandlers;
  /**
   * Releases everything an owner holds (its git and agent watch refs, its browser watches, its terminals): on reload, crash or destroy.
   * Idempotent. `parkTerminals` (a session window's page went, §5.10): its terminals and tombstones are parked instead of closed, as the
   * first, synchronous step, before any await, so an adopt right after finds them; one of its terminal.open calls still in flight parks too.
   */
  releaseOwner(owner: string, o?: { parkTerminals?: boolean }): Promise<void>;
  /** Parks every terminal and tombstone of a session that a window holds (it is leaving that window, §5.10). Returns their ids. */
  parkTerminals(conversationId: string): string[];
  /** The sessions whose terminals or tombstones are parked, waiting for a window (terminal.adopt). */
  handover(): string[];
  /** windows.list: the binding's popped sessions, and every session with terminals parked or a carry waiting. */
  windowsList(): WindowsList;
  /** Starts usage polling (after the window and IPC exist). */
  start(): void;
  /** Quit sequence (§5.10): usage.stop → terminals/sessions/accounts dispose → git.dispose → flush stores. Idempotent. */
  dispose(): Promise<void>;
}

function userShell(): string | undefined {
  try {
    return os.userInfo().shell ?? undefined;
  } catch {
    return undefined;
  }
}

/** A retry of a capture that fell back gets more time: a slow rc file (nvm, conda) is the usual cause. */
export const SHELL_ENV_RETRY_TIMEOUT_MS = 20_000;

/** A routine as the startup backfill reads it (a RoutineView is one). */
export type BackfillRoutine = Pick<Routine, 'id' | 'name' | 'projectId' | 'createdAt' | 'runs'>;
/** An activity entry as the startup backfill reads it (an ActivityEntry is one). */
export type BackfillActivityEntry = Pick<ActivityEntry, 'kind' | 'ts' | 'text' | 'projectId' | 'conversationId'>;

/**
 * The routine id a run's session gets when no routine of its name is left in its project (deleted, or renamed since): `removed:<name>`.
 * RoutineService ids are random UUIDs, which never hold a colon, so it can never name a real routine; the Runs tab lists the session
 * under "Deleted routine" like any id it doesn't know.
 */
const REMOVED_ROUTINE_ID_PREFIX = 'removed:';
/** RoutineService's 'routine_ran' text: `Ran routine “<name>”`, then ` in <project>` while the project existed. */
const RAN_ROUTINE_TEXT = /^Ran routine “(.*?)”(?: in .*)?$/s;
const ranRoutine = (text: string, name: string): boolean => text === `Ran routine “${name}”` || text.startsWith(`Ran routine “${name}” in `);
const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * RoutineService.title(): `<name> · <Mon D>` (toLocaleDateString en-US, month short), as ConversationStore stores a title (whitespace
 * collapsed to one space).
 */
const runTitle = (name: string): RegExp => new RegExp(`^${escapeRegExp(name.replace(/\s+/g, ' ').trim())} · [A-Z][a-z]{2} \\d{1,2}$`);
/** Of several routines that fit, the most specific name, then the newest. */
const bestFit = (a: BackfillRoutine, b: BackfillRoutine): number => b.name.length - a.name.length || b.createdAt - a.createdAt;

/**
 * Startup backfill (§5.17): the sessions routine runs started before `Conversation.routineId` existed are tagged with their routine, so
 * they move from their project's groups to the Routines page's Runs tab. Three sources, the first that names a session wins:
 *   1. the run records (every run with a session, a failed one included: its session was still the routine's) — at most 20 a routine;
 *   2. the 'routine_ran' activity entries (as many as the log still keeps): the routine of that exact name in that project, created
 *      before the run, else `removed:<name>` (a deleted or renamed routine);
 *   3. for a routine that still exists, its title: a session MuxCode created (origin 'app') in the routine's project since the routine
 *      was, titled by the run (titleSource 'user') exactly `<name> · <Mon D>` — and created before `titlesBefore` (RoutineService
 *      taggedSince: runs since are tagged at creation, so a later session with such a title is the user's own).
 * Idempotent (a tagged session is left alone, `updatedAt` untouched) and never fatal: a throw is logged and startup goes on — a broken
 * activity source only loses its own share, while routines that can't be read tag nothing (no session may be called a deleted
 * routine's for it). Returns how many sessions it tagged.
 */
export function backfillRoutineRuns(
  store: Pick<ConversationStore, 'tagRoutineRuns' | 'everyConversation'>,
  routines: () => ReadonlyArray<BackfillRoutine>,
  activity?: () => ReadonlyArray<BackfillActivityEntry>,
  titlesBefore = Number.POSITIVE_INFINITY,
): number {
  const fail = (what: string, err: unknown) => console.error(`[muxcode] tagging the sessions of earlier routine runs failed (${what})`, err);
  const pairs = new Map<string, string>();   // conversationId → routineId, the first source to name a session wins
  const claim = (conversationId: string | undefined, routineId: string) => {
    if (conversationId && !pairs.has(conversationId)) pairs.set(conversationId, routineId);
  };
  let list: ReadonlyArray<BackfillRoutine>;
  try {
    list = routines();
    for (const r of list) for (const run of r.runs) claim(run.conversationId, r.id);
  } catch (err) {
    fail('routines', err);
    return 0;
  }
  if (activity) {
    try {
      for (const e of activity()) {
        if (e.kind !== 'routine_ran' || !e.conversationId || pairs.has(e.conversationId)) continue;
        const owner = list.filter((r) => r.projectId === e.projectId && r.createdAt <= e.ts && ranRoutine(e.text, r.name)).sort(bestFit)[0];
        claim(e.conversationId, owner?.id ?? `${REMOVED_ROUTINE_ID_PREFIX}${RAN_ROUTINE_TEXT.exec(e.text)?.[1] ?? ''}`);
      }
    } catch (err) {
      fail('activity', err);
    }
  }
  if (list.length) {
    try {
      const titled = list.map((r) => ({ r, title: runTitle(r.name) }));
      for (const c of store.everyConversation()) {
        if (c.routineId || pairs.has(c.id) || c.origin !== 'app' || c.titleSource !== 'user' || c.createdAt >= titlesBefore) continue;
        const fits = titled.filter(({ r, title }) => r.projectId === c.projectId && c.createdAt >= r.createdAt && title.test(c.title));
        if (fits.length) claim(c.id, fits.map(({ r }) => r).sort(bestFit)[0]!.id);
      }
    } catch (err) {
      fail('titles', err);
    }
  }
  if (!pairs.size) return 0;
  try {
    return store.tagRoutineRuns([...pairs].map(([conversationId, routineId]) => ({ conversationId, routineId })));
  } catch (err) {
    fail('store', err);
    return 0;
  }
}

export async function createServices(o: CreateServicesOptions): Promise<Services> {
  const home = o.home;
  const userData = o.userData;
  const bus = new EventEmitter();
  bus.setMaxListeners(0);
  const send = (e: MuxEvent) => bus.emit('event', e);
  const persistentNotices: Notice[] = [];
  const notice: Services['notice'] = (level, message, n) => {
    const e: Notice = { type: 'notice', level, message };
    if (n?.persistent && !persistentNotices.some((p) => p.message === message)) persistentNotices.push(e);
    send(e);
  };
  let disposed = false;

  // 1. dirs
  const probeCwd = o.probeDir ?? defaultProbeDir();
  // Every probe this graph starts (usage, accounts, project commands): dispose() ends the ones still running and starts no more (§5.10).
  const probes = new ProbeTracker();
  const loginCwd = o.loginDir ?? defaultLoginDir();
  // The crash registry (§5.4, TF 5.4 Exit): a session CLI an earlier run left running (a crash or a force-quit; from 2.1.292 one with a
  // background shell outlives MuxCode) is sent SIGTERM now, while the rest starts, and awaited before SessionManager exists (step 11).
  const cliRegistry = new CliRegistry({ file: path.join(userData, CLI_REGISTRY_FILE) });
  const leftoversReaped = cliRegistry.reapPrevious();

  // 2. settings
  const defaults = () => defaultSettings(home, existsSync);
  const settingsStore = new JsonStore<AppSettings>({
    path: path.join(userData, 'settings.json'), defaults, migrate: (raw) => migrateSettings(raw, defaults()), debounceMs: o.storeDebounceMs,
  });
  await settingsStore.load();
  const settings = () => settingsStore.get();

  // 3. login-shell env (≤ 5 s, never rejects); a fallback is retried once in the background and refreshes baseEnv for later spawns.
  let baseEnv: Env;
  /** The background retry of a fallback: true once it put the login shell's env in baseEnv (step 4b then resolves grok again). */
  let shellEnvRetried: Promise<boolean> | undefined;
  if (o.baseEnv) {
    baseEnv = o.baseEnv;
  } else {
    const capture = o.captureShellEnv ?? ((c: { shell: string; timeoutMs?: number }) => runShellEnvCapture(c));
    const shell = process.env.SHELL || userShell() || DEFAULT_SHELL;
    const first = await capture({ shell });
    baseEnv = first.env;
    if (first.source === 'fallback') {
      console.warn(`[muxcode] login shell environment not captured (${first.error ?? 'unknown error'}); retrying in the background`);
      shellEnvRetried = capture({ shell, timeoutMs: SHELL_ENV_RETRY_TIMEOUT_MS }).then((r) => {
        if (disposed) return false;
        if (r.source === 'shell') {
          baseEnv = r.env;
          return true;
        }
        console.warn(`[muxcode] login shell environment retry failed (${r.error ?? 'unknown error'}); using the app environment`);
        return false;
      }, () => false);
    }
  }
  const baseEnvFn = () => baseEnv;

  // 4. claude binary, and (4b) the grok binary beside it, at every start: Grok is on whenever it resolves, and what runs grok needs its
  //    path (§5.3b, §2e). Its `--version` runs with GROK_HOME at an app-owned scratch folder, never an account's home (grok design D15).
  const resolveGrok = o.resolveGrokBinary
    ?? ((s: AppSettings, env: Env) => resolveGrokBinary(s, { baseEnv: env, home, scratchHome: path.join(userData, 'grok-version-home') }));
  let grokBinaryInfo: BinaryInfo | undefined;
  let grokResolves = 0;
  /** Resolves grok against the current baseEnv and keeps the answer, unless a later resolve (a Settings change, the retry) started meanwhile. */
  const resolveGrokNow = async (s: AppSettings, onError: (err: unknown) => BinaryInfo | undefined): Promise<void> => {
    const seq = ++grokResolves;
    const info = await resolveGrok(s, baseEnvFn()).catch(onError);
    if (seq === grokResolves) grokBinaryInfo = info;
  };
  const grokResolving = resolveGrokNow(settings(), (err) => {
    console.error('[muxcode] resolving the grok binary failed', err);
    return undefined;
  });
  const resolveCopilot = o.resolveCopilotBinary
    ?? ((s: AppSettings, env: Env) => resolveCopilotBinary(s, { baseEnv: env, home, scratchHome: path.join(userData, 'copilot-version-home') }));
  let copilotBinaryInfo: BinaryInfo | undefined;
  let copilotResolves = 0;
  /** Resolves copilot against the current baseEnv and keeps the answer, unless a later resolve started meanwhile. */
  const resolveCopilotNow = async (s: AppSettings, onError: (err: unknown) => BinaryInfo | undefined): Promise<void> => {
    const seq = ++copilotResolves;
    const info = await resolveCopilot(s, baseEnvFn()).catch(onError);
    if (seq === copilotResolves) copilotBinaryInfo = info;
  };
  const resolveCodex = o.resolveCodexBinary
    ?? ((s: AppSettings, env: Env) => resolveCodexBinary(s, { baseEnv: env, home, scratchHome: path.join(userData, 'codex-version-home') }));
  let codexBinaryInfo: BinaryInfo | undefined;
  let codexResolves = 0;
  /** Resolves codex against the current baseEnv and keeps the answer, unless a later resolve started meanwhile. */
  const resolveCodexNow = async (s: AppSettings, onError: (err: unknown) => BinaryInfo | undefined): Promise<void> => {
    const seq = ++codexResolves;
    const info = await resolveCodex(s, baseEnvFn()).catch(onError);
    if (seq === codexResolves) codexBinaryInfo = info;
  };
  const codexResolving = resolveCodexNow(settings(), (err) => {
    console.error('[muxcode] resolving the codex binary failed', err);
    return undefined;
  });
  const copilotResolving = resolveCopilotNow(settings(), (err) => {
    console.error('[muxcode] resolving the copilot binary failed', err);
    return undefined;
  });
  const resolveBinary = o.resolveBinary ?? resolveClaudeBinary;
  let binaryInfo = await resolveBinary(settings());
  const binary = () => binaryInfo;
  await grokResolving;
  await copilotResolving;
  await codexResolving;
  const grokBinary = () => grokBinaryInfo;
  const copilotBinary = () => copilotBinaryInfo;
  const codexBinary = () => codexBinaryInfo;
  let binaryNoticeText: string | undefined;
  const binaryNotice = (info: BinaryInfo) => {
    // A notice about an earlier binary no longer applies once a binary resolves (e.g. after a Settings change).
    if (binaryNoticeText !== undefined) {
      const i = persistentNotices.findIndex((n) => n.message === binaryNoticeText);
      if (i >= 0) persistentNotices.splice(i, 1);
      binaryNoticeText = undefined;
    }
    if (info.path) return;
    binaryNoticeText = info.warning ?? 'No claude binary was found, so sessions cannot start.';
    notice('error', binaryNoticeText, { persistent: true });
  };
  binaryNotice(binaryInfo);

  let usage: UsageMonitor | undefined;
  // A fallback env (step 3) is the app's own: launched from Finder, its PATH is launchd's /usr/bin:/bin:/usr/sbin:/sbin, without the npm or
  // nvm bin `npm i -g` puts grok in, and MuxCode bundles no grok to fall back on (§5.3b). So grok is resolved again once the retry brought
  // the login shell's env (nothing else would until a Grok setting changes), and the usage monitor then probes the Grok accounts it can.
  void shellEnvRetried?.then(async (retried) => {
    if (!retried || disposed) return;
    await resolveGrokNow(settings(), () => grokBinaryInfo);
    await resolveCopilotNow(settings(), () => copilotBinaryInfo);
    await resolveCodexNow(settings(), () => codexBinaryInfo);
    if (!disposed) usage?.syncAccounts();
  }).catch((err: unknown) => console.error('[muxcode] resolving the grok binary again failed', err));
  // §5.8f: built after the settings (they read them); updateSettings reaches them through these late-bound refs.
  let pageSnapshotsRef: PageSnapshots | undefined;
  let computerRef: ComputerService | undefined;
  let agentActivityRef: AgentActivityWatcher | undefined;
  // Notifications (§5.8b): built here so it reads the same `settings()` as everything else, and so `updateSettings` can nudge the
  // dock badge the moment the owner turns it off.
  const notifications = o.notificationHost ? createNotificationService({ settings, ...o.notificationHost }) : undefined;
  const updateSettings = async (patch: Partial<AppSettings>): Promise<AppSettings> => {
    const current = settingsStore.get();
    const input = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
    // A Notifications patch merges field by field: the renderer flips one switch at a time, and a plain `{ ...current, ...patch }`
    // would reset the rest of the group to the defaults (§5.1c).
    const group = input.notifications;
    const merged = group && typeof group === 'object' && !Array.isArray(group)
      ? { ...input, notifications: { ...current.notifications, ...group } }
      : input;
    const next = migrateSettings({ ...current, ...merged }, defaults());
    settingsStore.set(next);
    notifications?.refresh();     // the badge switch takes effect now, not at the next card
    if (next.claudeBinary !== current.claudeBinary || next.customBinaryPath !== current.customBinaryPath) {
      binaryInfo = await resolveBinary(next);
      binaryNotice(binaryInfo);
    }
    if (next.grokBinary !== current.grokBinary || next.customGrokBinaryPath !== current.customGrokBinaryPath) {
      await resolveGrokNow(next, () => grokBinaryInfo);
    }
    if (next.copilotBinary !== current.copilotBinary || next.customCopilotBinaryPath !== current.customCopilotBinaryPath) {
      await resolveCopilotNow(next, () => copilotBinaryInfo);
    }
    if (next.codexBinary !== current.codexBinary || next.customCodexBinaryPath !== current.customCodexBinaryPath) {
      await resolveCodexNow(next, () => codexBinaryInfo);
    }
    usage?.syncAccounts();
    computerRef?.settingsChanged(current, next);   // §5.21: the state again; turning it off stops every session using the Mac
    // §5.8f: page snapshots off drops every picture kept (and stops the captures under way); either way the monitors re-emit.
    if ((next.agentPageSnapshots !== false) !== (current.agentPageSnapshots !== false)) {
      if (next.agentPageSnapshots === false) pageSnapshotsRef?.clear();
      agentActivityRef?.refresh();
    }
    try {
      o.onSettingsChanged?.(settingsStore.get());
    } catch (err) {
      console.error('[muxcode] settings listener failed', err);
    }
    // Every window applies them (§5.10): a change made in one window, by a phone (remote control on or off) or by main itself (a default
    // account forgotten) reaches the others' theme, notifications and every other setting they read. The coalescer drops it for a phone.
    send({ type: 'settings.changed', settings: settingsStore.get() });
    return settingsStore.get();
  };

  // 5. git, files, repos
  let gitBinary = o.gitBinary;
  if (!gitBinary) {
    const r = await resolveGitBinary(baseEnv.PATH, o.gitBinaryDeps);
    gitBinary = r.path;
    if (r.notice) notice('warn', r.notice, { persistent: true });
  }
  const git = new GitService({ baseEnv: baseEnvFn, gitBinary, watch: o.gitWatch });
  const files = new FileService({ git, trash: (p) => o.electron.trashItem(p) });
  const repos = new RecentRepos({ roots: () => settings().reposRoots, git });

  // 6. activity
  const activity = new ActivityLog({
    store: new JsonStore<ActivityFile>({ path: path.join(userData, 'activity.json'), defaults: () => ({ version: 1, entries: [] }), debounceMs: o.storeDebounceMs }),
  });
  await activity.load();

  // 7. sign-in runner, and Grok's (`grok login --device-auth` in a pty, grok design D16; AccountService refuses it without a grok to run)
  const login = new LoginRunner({ binary: () => binaryInfo.path, baseEnv: baseEnvFn, loginDir: loginCwd, cwd: probeCwd });
  const grokLogin = new GrokLoginRunner({
    binary: () => grokBinaryInfo?.path ?? '', baseEnv: baseEnvFn, home, cwd: probeCwd, spawn: o.ptySpawn,
  });
  const codexLogin = new CodexLoginRunner({ binary: () => codexBinaryInfo?.path ?? '', baseEnv: baseEnvFn, home, cwd: probeCwd, mutex: codexHomeMutex });
  const copilotLogin = new CopilotLoginRunner({
    binary: () => copilotBinaryInfo?.path ?? '', baseEnv: baseEnvFn, home, cwd: probeCwd, spawn: o.ptySpawn, mutex: copilotHomeMutex,
  });

  // 8. accounts
  // Late-bound: SessionManager is built after the accounts and the monitor (its usage), and also serves ComputerService below (Stop
  // interrupts a turn).
  let sessionsRef: SessionManager | undefined;
  const accounts = new AccountService({
    store: new JsonStore<AccountsFile>({ path: path.join(userData, 'accounts.json'), defaults: () => ({ version: 1, accounts: [] }), debounceMs: o.storeDebounceMs }),
    // Grok accounts persist apart (§2e, §5.6): an older build rebuilds accounts.json from the fields it knows and never opens this file.
    grokStore: new JsonStore<AccountsFile>({ path: path.join(userData, GROK_ACCOUNTS_FILE), defaults: () => ({ version: 1, accounts: [] }), debounceMs: o.storeDebounceMs }),
    copilotStore: new JsonStore<AccountsFile>({ path: path.join(userData, COPILOT_ACCOUNTS_FILE), defaults: () => ({ version: 1, accounts: [] }), debounceMs: o.storeDebounceMs }),
    codexStore: new JsonStore<AccountsFile>({ path: path.join(userData, CODEX_ACCOUNTS_FILE), defaults: () => ({ version: 1, accounts: [] }), debounceMs: o.storeDebounceMs }),
    home, user: o.user ?? osUser(), probeCwd, binary, baseEnv: baseEnvFn, settings, keychain: o.keychain ?? systemKeychain, login,
    openExternal: (url) => o.electron.openExternal(url), updateSettings, activity,
    gitInfo: () => git.info(), discoverRepos: () => repos.discover(),
    probe: (p) => probeAccount({ ...p, tracker: probes }),
    // Grok (§5.6): its entry points (a new sign-in, the scan candidate, import) need a grok with a path to run.
    grokBinary, grokLogin, homeMutex,
    copilotBinary, copilotLogin,
    codexBinary, codexLogin,
    codexProbe: (p) => probeCodexAccount({ ...p, baseEnv: baseEnvFn(), home, cwd: probeCwd }),
    // A refresh never starts a probe beside a running Grok session's engine (D14).
    homeBusy: (a) => sessionsRef?.grokHomeBusy(a) === true,
    grokProbe: (p) => probeGrokAccount({ ...p, tracker: probes }),
    // An import, a sign-in or a refresh already read the home's credits: the monitor takes them instead of starting grok again (D14).
    onGrokProbe: (accountId, result) => usage?.ingestProbeResult(accountId, result),
    onCodexProbe: (accountId, result) => usage?.ingestProbeResult(accountId, result),
  });
  await accounts.load();

  // 9. usage (probes merge identity/models into the account; the cache is used only for the signed-in account, TF 4.3). A Grok account's
  //    probe is grok/probe.ts (weekly credits from _x.ai/billing, §5.7), and only when a grok was resolved; it has no cache.
  const monitor = new UsageMonitor({
    accounts: () => accounts.list(),
    settings,
    grokProbes: () => !!grokBinaryInfo?.path,
    codexProbes: () => !!codexBinaryInfo?.path,
    // A sign-in, a probe or an engine starting holds the home's mutex; a running Grok session's engine is busy with it too (D14).
    homeBusy: (a) => (providerOf(a) === 'codex' ? codexHomeHeld(a.configDir) : homeMutex.held(a.configDir) || sessionsRef?.grokHomeBusy(a) === true),
    probe: async (a) => {
      // Copilot has no usage probe. Do not start claude or grok, and do not stamp models onto the account.
      if (providerOf(a) === 'copilot') return { ok: true, durationMs: 0 };
      if (providerOf(a) === 'codex') {
        const started = Date.now();
        const c = await probeCodexAccount({ binary: codexBinaryInfo?.path ?? '', configDir: a.configDir, baseEnv: { ...baseEnv, HOME: home }, home, cwd: probeCwd, accountId: a.id });
        try {
          accounts.applyCodexProbeResult(a.id, c);   // a background probe is how a lost sign-in shows
        } catch {
          /* the account was forgotten while the probe ran */
        }
        return { ok: c.ok && c.signedIn, durationMs: Date.now() - started, ...(c.snapshot ? { snapshot: c.snapshot } : {}), ...(c.error ? { error: c.error } : !c.signedIn ? { error: 'signed out' } : {}) };
      }
      const r = providerOf(a) === 'grok'
        ? await probeGrokAccount({ binary: grokBinaryInfo?.path ?? '', configDir: a.configDir, baseEnv: { ...baseEnv, HOME: home }, home, cwd: probeCwd, accountId: a.id, tracker: probes })
        : await probeAccount({ binary: binaryInfo.path, binarySource: binaryInfo.source, binaryBundled: binaryInfo.bundled, configDir: a.configDir, baseEnv: { ...baseEnv, HOME: home }, cwd: probeCwd, usage: true, tracker: probes });
      try {
        accounts.applyProbeResult(a.id, r);
      } catch {
        /* the account was forgotten while the probe ran */
      }
      return r;
    },
    readCached: async (a) => {
      if (runsOnDriver(providerOf(a))) return undefined;   // a Grok `null` is ~/.grok, a Copilot `null` is ~/.copilot, not ~/.claude's global config
      const g = await readGlobalConfig(a.configDir, home);
      const uuid = typeof g.oauthAccount?.accountUuid === 'string' ? g.oauthAccount.accountUuid : undefined;
      return uuid && (!a.identity.accountUuid || a.identity.accountUuid === uuid) ? snapshotFromCachedUsage(a.id, g.cachedUsageUtilization, uuid) : undefined;
    },
  });
  usage = monitor;

  // 10. conversations + transcripts
  const store = new ConversationStore({ dir: userData, debounceMs: o.storeDebounceMs });
  await store.load();
  const index = new TranscriptIndex({ home, accounts: () => accounts.list() });
  const stale = new StaleSessions({ home, accounts: () => accounts.list(), store, index });

  // 11. sessions (the "/" menu lists a project's commands before its session process runs: a commands probe per profile and project, §5.5)
  const projectCommands = new ProjectCommands({
    binary: () => binaryInfo.path, baseEnv: baseEnvFn, home, probeCwd, linksDir: path.join(userData, 'command-links'),
    probe: (p) => probeCommands({ ...p, tracker: probes }),
  });
  const toolImages = new ToolImageStore({ dir: path.join(userData, 'cache', 'tool-images') });
  void toolImages.prune();
  // App-owned, next to settings.worktreesRoot's default (<home>/.muxcode/worktrees): a path without spaces, so the @-mention stays unquoted.
  const attachments = new AttachmentStore({ dir: path.join(home, '.muxcode', 'attachments') });

  // agent browser (§5.19): Chrome profiles MuxCode creates, driven through its in-process muxcode-browser MCP server
  const browserProfiles = new BrowserProfiles({
    store: new JsonStore<BrowserProfilesFile>({ path: path.join(userData, 'browser-profiles.json'), defaults: () => ({ version: 1, profiles: [] }), debounceMs: o.storeDebounceMs }),
    root: path.join(userData, 'browser-profiles'), home,
  });
  await browserProfiles.load();
  const agentBrowser = new AgentBrowser({
    profiles: browserProfiles,
    chrome: () => findChrome({ home }),
    env: () => buildChildEnv(baseEnvFn(), { configDir: null }, { home }),
    // Tests: a HOME that isn't the real account's has no login keychain, so Chrome would ask macOS where to store its key (chrome.ts).
    mockKeychain: process.env.MUXCODE_BROWSER_MOCK_KEYCHAIN === '1' || home !== os.userInfo().homedir,
    // The in-app browser (§5.19a): a session's profile is its conversation's; its clipboard is the Mac's; a page's file chooser is
    // MuxCode's own open panel; a headless Chrome renders at the display's scale (TF 5.14).
    profileFor: (conversationId) => {
      const id = store.getConversation(conversationId)?.browserProfileId;
      return id && browserProfiles.get(id) ? id : undefined;
    },
    clipboard: { read: () => o.electron.readClipboard(), write: (c) => o.electron.writeClipboard(c) },
    pickFiles: (opts) => o.electron.pickFiles(opts),
    deviceScale: () => o.electron.displayScale(),
  });
  // computer control (§5.21): its rules and audit log live in <userData>; the service is SessionManager's computer host.
  const computerRules = new ComputerRules({ path: path.join(userData, 'computer-rules.json'), debounceMs: o.storeDebounceMs });
  await computerRules.load();
  const computerAudit = new ComputerAudit({
    dir: path.join(userData, 'computer'),
    encryptSecret: (plain) => o.electron.encryptSecret(plain),
    decryptSecret: (cipher) => o.electron.decryptSecret(cipher),
    log: (line) => console.warn(line),
  });
  // The computer service is constructed before SessionManager (it is SessionManager's host) and Stop interrupts a session's turn (sessionsRef).
  let activityRef: ActivityLog | undefined;
  const helperEnv = () => helperChildEnv(baseEnvFn(), home);
  const computer = new ComputerService({
    selection: o.computer?.selection ?? (() => ({ kind: 'missing', reason: NOT_INCLUDED_MESSAGE })),
    appVersion: o.electron.appVersion,
    helperVersion: PACKAGE_VERSION,   // what the helper and its payload carry (package.json); = appVersion once packaged
    childEnv: helperEnv,
    home,
    // The helper is installed in <home>/Applications (§5.21): codesign for a packaged MuxCode (this app's own bundle names the team),
    // the test double for the E2E fake's payload. Remove the helper turns computer control off and un-does setup.
    installDeps: o.computer?.installDeps ?? ((plan) => defaultInstallDeps(plan, {
      env: helperEnv, trash: (p) => o.electron.trashItem(p), appBundle: path.resolve(process.execPath, '..', '..', '..'),
      ...(process.env.FAKE_HELPER_LOG ? { fakeLog: process.env.FAKE_HELPER_LOG } : {}), log: (line) => console.warn(line),
    })),
    setSetup: (patch) => updateSettings(patch),
    enabled: () => settings().computerControl === true,
    setupDone: () => settings().computerSetupDone === true,
    ...(o.computer?.muxcodeHolds ? { muxcodeHolds: o.computer.muxcodeHolds } : {}),
    ...(o.computer?.ownFuses ? { ownFuses: o.computer.ownFuses } : {}),
    ...(o.computer?.packaged ? { packaged: true } : {}),
    notice: (text) => notice('warn', text),
    rules: computerRules,
    audit: computerAudit,
    ...(o.computer?.ui ? { ui: o.computer.ui } : {}),
    // The emergency Stop never starts what the owner queued (§5.8, §5.21): the interrupted turn's end sends nothing, so a queued message
    // cannot become a new turn that asks for the Mac again at once (granted with no card in bypass mode or by a standing rule). It stays
    // queued, shown in the session's composer, until the owner sends again or takes it back.
    interrupt: (conversationId) => sessionsRef?.interrupt(conversationId, { holdQueue: true }) ?? Promise.resolve(),
    // And its background agents and workflows, which the interrupt no longer ends (TF 5.8): one left running could ask for the Mac again.
    stopBackground: (conversationId) => sessionsRef?.stopBackgroundAgents(conversationId) ?? Promise.resolve(),
    activity: (e) => {
      const conversation = store.getConversation(e.conversationId);
      activityRef?.add({
        kind: 'computer_used', text: e.text, conversationId: e.conversationId, accountId: e.accountId,
        ...(conversation ? { projectId: conversation.projectId } : {}),
      });
    },
    ...(o.computer?.revealPath ? { revealPath: o.computer.revealPath } : { revealPath: (p: string) => o.electron.revealPath(p) }),
    ...(o.computer?.timing ? { timing: o.computer.timing } : {}),
    log: (line) => console.warn(line),
  });
  activityRef = activity;
  computerRef = computer;
  await leftoversReaped;   // every CLI an earlier run left is signalled before a session can start
  const sessions = new SessionManager({
    store, accounts: () => accounts.list(), binary, baseEnv: baseEnvFn, usage: monitor, index, home, git, activity, settings,
    // Grok sessions (§5.8): on while a grok was resolved; with none found (`path: ''`) a start refuses with its warning.
    grokBinary,
    // Copilot sessions: on while a copilot was resolved. Absent (the resolve threw) refuses every Copilot path. `path: ''` still
    // counts as on and a start refuses with the binary's warning.
    copilotBinary,
    // Codex sessions, the same way. Its updates.jsonl is MuxCode's too (main/codex/paths.ts).
    codexBinary,
    codexSessionsRoot: path.join(userData, CODEX_SESSIONS_DIR),
    // A Copilot session's updates.jsonl lives in MuxCode's data, never in the Copilot home (main/copilot/paths.ts).
    copilotSessionsRoot: path.join(userData, COPILOT_SESSIONS_DIR),
    toolImages: (image) => toolImages.put(image),
    forgetToolImages: (paths) => toolImages.forgetFrom(paths),
    browser: {
      hasProfile: (id) => !!browserProfiles.get(id),
      tools: () => browserToolList(),
      instructions: BROWSER_INSTRUCTIONS,
      version: o.electron.appVersion,
      call: (conversationId, profileId, tool, args, ctx) => runBrowserTool(agentBrowser.session(conversationId, profileId), tool, args, ctx),
      siteFor: (conversationId, profileId, tool, args) => browserToolSite(tool, args, agentBrowser.session(conversationId, profileId)),
      release: (conversationId) => agentBrowser.releaseConversation(conversationId),
    },
    computer,
    cliRegistry,
    mcpServers: (a, cwd) => accounts.mcpServers(a.id, cwd),
    projectCommands: (a, cwd) => projectCommands.list(a, cwd),
    // A running session's initialize carries the account's model list: an account active before its first probe gets it too (TF 4.7).
    // It lacks what only list_models offers, so a known catalog the same CLI version listed is merged in (initialize wins) rather than
    // replaced; one another version listed is replaced (modelsForInitialize). The next probe replaces the whole catalog again.
    onInitialize: (accountId, init) => {
      try {
        const known = accounts.list().find((a) => a.id === accountId);
        accounts.applyProbeResult(accountId, { ok: true, durationMs: 0, account: accountFromInitialize(init), models: modelsForInitialize(init, known, binaryInfo.version) });
      } catch {
        /* the account was forgotten meanwhile */
      }
    },
  });
  if (notifications) sessions.notifications = notifications;
  sessionsRef = sessions;
  computer.on('session', ({ conversationId, state }: { conversationId: string; state: import('@shared/computer').ComputerSessionState }) => {
    sessions.setComputerState(conversationId, state);
  });
  computer.on('state', (state: import('@shared/computer').ComputerState) => send({ type: 'computer.state', state }));
  // §5.8f: pictures of the pages agents fetch, only with a capturer (index.ts), and only while Settings › Show fetched pages is on.
  const pageSnapshots = o.pageCapturer
    ? new PageSnapshots({ capturer: o.pageCapturer, enabled: () => settings().agentPageSnapshots !== false, allowLocal: o.snapshotAllowLocal === true })
    : undefined;
  pageSnapshotsRef = pageSnapshots;
  // What each sub-agent is doing now, from its own transcript (§5.8 · TF 5.8): the conversation's latest segment is the one its agents write under.
  // Its monitors get a Read's lines from the conversation's own cwd and a WebFetch's page picture (§5.8f), the latter only once no
  // approval can be pending for the call.
  const agentActivity = new AgentActivityWatcher({
    // A Claude transcript only: a Grok session's updates.jsonl is ACP, which the monitors' Claude parsing must not read (grok design §5).
    transcriptFor: (conversationId) => agentTranscriptOf(store.getConversation(conversationId)?.segments),
    cwdFor: (conversationId) => store.getConversation(conversationId)?.cwd || undefined,
    ...(pageSnapshots ? { snapshots: pageSnapshots } : {}),
    approvalPending: (conversationId, toolUseId) => sessions.permissionPending(conversationId, toolUseId),
  });
  agentActivityRef = agentActivity;

  // 12. terminals (the SAME lock as the chat sessions: one writer per Claude session id, §0 rule 6)
  const terminals = new TerminalManager({
    sessions, store, accounts: () => accounts.list(), binary, baseEnv: baseEnvFn, lock: sessions.lock, index, settings, spawn: o.ptySpawn,
    usage: monitor,   // switchAccount refuses a limited target like a chat continueOn
    onBlock: (block, { conversationId }) => {
      monitor.ingestBlock(block);
      const alias = accounts.get(block.accountId)?.alias ?? 'An account';
      const conversation = store.getConversation(conversationId);
      const project = conversation ? store.getProject(conversation.projectId) : undefined;
      activity.add({
        kind: 'limit_hit', text: `${alias} reached its ${limitLabel(block.kind)} in ${project?.name ?? conversation?.title ?? 'a terminal'}`,
        accountId: block.accountId, conversationId, ...(project ? { projectId: project.id } : {}),
      });
    },
  });

  // events
  accounts.on('changed', (list) => {
    send({ type: 'accounts.changed', accounts: list });
    monitor.syncAccounts();
  });
  accounts.on('login', (attempt) => send({ type: 'login.changed', attempt }));
  monitor.on('changed', (states) => {
    send({ type: 'usage.changed', states });
    sessions.usageChanged(states);   // a Claude session's limit a fresh reading lifted ends now, not at its old reset (TF 4.5)
  });
  store.on('conversation', (conversation) => send({ type: 'conversation.updated', conversation }));
  store.on('projects', (projects) => send({ type: 'projects.changed', projects }));
  sessions.on('event', (e: MuxEvent) => {
    send(e);
    // §5.8f: an approval answered (or a process gone) may let a waiting web call's page load now.
    if (e.type === 'session.state' && agentActivity.awaitingApproval(e.state.conversationId)) agentActivity.refresh(e.state.conversationId);
  });
  agentActivity.on('event', (e: MuxEvent) => send(e));
  // §5.6: a turn's authentication_failed marks the account until a MuxCode sign-in or a later answered turn. No refresh: `auth status`
  // only checks locally (TF 1.6) and would call a dead sign-in ready.
  sessions.on('auth-failed', ({ accountId, reason }: { accountId: string; reason: SignInLoss }) => accounts.markSignInLost(accountId, reason));
  sessions.on('auth-ok', ({ accountId }: { accountId: string }) => accounts.clearSignInLost(accountId));
  // §5.6: a result's credential_expires_at (2.1.318+, TF 1.6) dates the account's sign-in end; 'changed' only when it moved.
  sessions.on('sign-in-ends', ({ accountId, endsAt }: { accountId: string; endsAt: number }) => accounts.noteSignInEnd(accountId, endsAt));
  git.on('changed', (cwd: string) => send({ type: 'git.changed', cwd }));
  activity.on('added', (entry) => send({ type: 'activity.added', entry }));

  // routines (§5.17): watched from start(), after the window and IPC exist
  const routines = new RoutineService({
    store: new JsonStore<RoutinesFile>({ path: path.join(userData, 'routines.json'), defaults: () => ({ version: 1, routines: [] }), debounceMs: o.storeDebounceMs }),
    sessions, accounts: () => accounts.list(), projects: () => store.listProjects(), usage: () => monitor.getAll(), activity,
    ...(notifications ? { notifier: (n) => notifications.notify(n) } : {}),
  });
  await routines.load();
  // Sessions of runs from before Conversation.routineId move to the Runs tab: every activity entry the log keeps (at most ACTIVITY_MAX).
  backfillRoutineRuns(store, () => routines.list(), () => activity.list(Number.MAX_SAFE_INTEGER), routines.taggedSince());
  routines.on('changed', (list) => send({ type: 'routines.changed', routines: list }));
  browserProfiles.on('changed', (profiles) => send({ type: 'browser.profiles', profiles }));
  agentBrowser.on('status', (status) => send({ type: 'browser.status', status }));
  // §5.19a: only while a Browser tab or dock is watching, and never onto a paired device — coalesce.ts drops them all before the socket.
  agentBrowser.on('view', (view) => send({ type: 'browser.view', view }));
  agentBrowser.on('frame', (frame) => send({ type: 'browser.frame', frame }));
  agentBrowser.on('cursor', (c: { conversationId: string; tabId: string; cursor: BrowserCursor }) => send({ type: 'browser.cursor', ...c }));
  agentBrowser.on('favicon', (f: { conversationId: string; tabId: string; favicon?: string }) => send({ type: 'browser.favicon', ...f }));
  // B9: whether a session's agent is using its browser, pushed watched or not (desktop only too).
  agentBrowser.on('activity', (activity: BrowserActivity) => send({ type: 'browser.activity', activity }));
  store.on('conversation', (conversation: { id: string }) => agentBrowser.conversationChanged(conversation.id));

  // prompt history (§5.18): what the composer's ↑ recalls
  const prompts = new PromptHistory({
    store: new JsonStore<PromptHistoryFile>({ path: path.join(userData, 'prompt-history.json'), defaults: () => ({ version: 1, entries: [] }), debounceMs: o.storeDebounceMs }),
  });
  await prompts.load();

  // 13. remote control (docs/REMOTE.md §5.1). Constructed always, bound only while settings.remoteEnabled is on: the socket does not
  // exist on the network until the owner switches it on, and `start()` is what binds it. The three callbacks below close over
  // `scopeFor` and `releaseOwner`, which are declared just after — they are only ever called once the graph is built.
  const remote = new RemoteService({
    userData, appVersion: o.electron.appVersion, settings, updateSettings,
    crypto: { encryptSecret: (plain) => o.electron.encryptSecret(plain), decryptSecret: (cipher) => o.electron.decryptSecret(cipher) },
    handlers: (owner) => scopeFor(owner).handlers!,
    releaseOwner: (owner) => releaseOwner(owner),
    scopeFor: (owner) => scopeFor(owner),
    onEvent: (cb) => {
      const listener = (e: MuxEvent) => cb(e);
      bus.on('event', listener);
      return () => bus.off('event', listener);
    },
    emit: (e) => send(e),
    notice: (level, message) => notice(level, message),
    activity,
    toolImageFile: (url) => toolImages.fileFor(url),
    // The DNS-SD announcement a paired phone finds the Mac by when its address moves (REMOTE.md §2.2). MUXCODE_MDNS=off turns it
    // into a no-op, which the test setup and the E2E harness set so that no run announces anything on its network.
    advertiser: createMdnsAdvertiser({ pidFile: path.join(userData, 'remote', ADVERTISE_PID_FILE), log: consoleRemoteLogger, baseEnv: baseEnvFn, home, ...o.remoteMdns }),
    ...(o.remotePortReclaim ? { portReclaim: o.remotePortReclaim } : {}),
  });

  // handlers (per owner = per webContents, or `remote:<deviceId>` for a paired phone)
  const scopes = new Map<string, HandlerScope>();
  const terminalOwners: TerminalOwners = new Map();
  // §5.10: windows.changed whenever the parked sessions change, once per turn however many terminals moved. It carries the whole list,
  // so every window adopts what it hosts (the renderer), and index.ts sends the same list whenever its windows change.
  const windowsList = (): WindowsList => {
    const b = o.electron.windows?.list();
    return { popped: b?.popped ?? [], handover: [...new Set([...(b?.handover ?? []), ...parking.handover()])], projects: b?.projects ?? [] };
  };
  let announcing = false;
  const announceHandover = () => {
    if (announcing) return;
    announcing = true;
    queueMicrotask(() => {
      announcing = false;
      if (!disposed) send({ type: 'windows.changed', ...windowsList() });
    });
  };
  const parking = createTerminalParking({
    terminals, owners: terminalOwners, changed: announceHandover,
    ...(o.parkedSweep?.idleMs !== undefined ? { idleMs: o.parkedSweep.idleMs } : {}),
  });
  const forgetTerminal = (terminalId: string) => {
    const entry = terminalOwners.get(terminalId);
    entry?.scope.terminals.delete(terminalId);
    terminalOwners.delete(terminalId);
    if (entry?.scope === parking.scope) announceHandover();
  };
  // A parked shell nobody uses for IDLE_TERMINAL_CLOSE_MS is closed; a parked Claude TUI never is (parking.ts).
  const parkedSweep = setInterval(() => void parking.sweep(Date.now()), o.parkedSweep?.everyMs ?? PARKED_SWEEP_MS);
  parkedSweep.unref?.();
  terminals.on('event', (e: MuxEvent) => {
    // Sent first, while the window holding the terminal is still known: its exit goes to that window (§5.10 Who hears what). A terminal
    // that ended by itself left a tombstone (§5.9): its window still holds it, as the exited tab it shows, until the tab is closed or
    // the tombstone ages out ('dropped'); any other is forgotten now.
    send(e);
    if (e.type === 'terminal.exit' && !terminals.tombstone(e.terminalId)) forgetTerminal(e.terminalId);
    // A background command handed to this terminal (terminal.open limitTaskId) is the summary's again (§5.8 summaries).
    if (e.type === 'terminal.exit') sessions.endLimitHandoffs(e.terminalId);
  });
  terminals.on('dropped', (terminalId: string) => forgetTerminal(terminalId));
  /** §5.19a, §5.10: the windows whose browser.watch of a session still stands (a released window's scope is gone from `scopes`). */
  const browserWatchers = (conversationId: string): string[] =>
    [...scopes.values()].filter((scope) => scope.browserWatches.has(conversationId)).map((scope) => scope.owner);
  /** §5.10 Who hears what: the owners with a conversations.watchAgents of the session standing (a phone's included). */
  const agentWatchers = (conversationId: string): string[] =>
    [...scopes.values()].filter((scope) => (scope.agentWatches.get(conversationId) ?? 0) > 0).map((scope) => scope.owner);
  /** Who holds a terminal: the window (or phone) that opened it or took it over; null while it is parked; undefined for an unknown id. */
  const terminalOwner = (terminalId: string): string | null | undefined => {
    const entry = terminalOwners.get(terminalId);
    if (!entry) return undefined;
    return entry.scope === parking.scope ? null : entry.scope.owner;
  };
  const handlerDeps: HandlerDeps = {
    home, userData, electron: o.electron, settings, updateSettings, binary, grokBinary, copilotBinary, codexBinary, git, files, repos, activity, accounts, usage: monitor, store, index, stale,
    sessions, agentActivity, terminals, routines, prompts, browserProfiles, agentBrowser, remote, attachments, computer, ...(notifications ? { notifications } : {}),
    parking, windowsList, browserWatchers,
  };

  const scopeFor = (owner: string): HandlerScope => {
    let scope = scopes.get(owner);
    if (!scope) {
      scope = {
        owner, released: false, watches: new Map(), agentWatches: new Map(), browserWatches: new Set(), browserSurfaces: new Map(), terminals: new Set(),
        handlers: undefined,
      };
      scope.handlers = createHandlers(handlerDeps, scope, terminalOwners);
      scopes.set(owner, scope);
    }
    return scope;
  };

  const releaseOwner = (owner: string, r: { parkTerminals?: boolean } = {}): Promise<void> => {
    const scope = scopes.get(owner);
    if (!scope) return Promise.resolve();
    scopes.delete(owner);
    const parks = r.parkTerminals === true && !isRemoteScope(scope);
    scope.parkOnRelease = parks;
    scope.released = true;
    // §5.10: first, and synchronously. A session window's terminals wait for its session's next window; nothing may run in between.
    if (parks) parking.parkScope(scope);
    return releaseRest(scope, parks);
  };
  const releaseRest = async (scope: HandlerScope, parked: boolean): Promise<void> => {
    for (const [cwd, count] of scope.watches) for (let i = 0; i < count; i++) git.unwatch(cwd);
    scope.watches.clear();
    for (const [conversationId, count] of scope.agentWatches) for (let i = 0; i < count; i++) agentActivity.unwatch(conversationId);
    scope.agentWatches.clear();
    // §5.19a: the window's browser surfaces go (their sizes stop deciding the tabs' layout), then its watches, unless another window
    // still watches that session: the screencast stops and every tab goes back to its own size (AgentBrowser.unwatch). Another
    // window's surfaces keep their sizes (§5.10: a session window's surface may say its size before its watch arrives).
    for (const [conversationId, surfaceIds] of scope.browserSurfaces) for (const id of surfaceIds) agentBrowser.setViewport(conversationId, id, null);
    scope.browserSurfaces.clear();
    const browserWatches = [...scope.browserWatches].filter((id) => browserWatchers(id).length === 0);
    scope.browserWatches.clear();
    await Promise.allSettled(browserWatches.map((id) => agentBrowser.unwatch(id, { keepSurfaces: true })));
    // Parked, only the terminals whose close had started are left here, and they finish on their own.
    if (parked) return;
    const ids = [...scope.terminals];
    scope.terminals.clear();
    await Promise.allSettled(ids.map((id) => terminals.close(id)));
  };


  let disposing: Promise<void> | undefined;
  const services: Services = {
    home, userData, settingsStore, settings, updateSettings, baseEnv: baseEnvFn, binary, grokBinary, copilotBinary, codexBinary, gitBinary, git, files, repos, activity, login,
    accounts, usage: monitor, store, index, stale, sessions, agentActivity, toolImages, attachments, browserProfiles, agentBrowser, terminals, routines,
    prompts, remote, computer, ...(notifications ? { notifications } : {}), ...(pageSnapshots ? { pageSnapshots } : {}),
    electron: o.electron,
    onEvent(cb) {
      const listener = (e: MuxEvent) => {
        try {
          cb(e);
        } catch (err) {
          console.error('[muxcode] event listener failed', e.type, err);
        }
      };
      bus.on('event', listener);
      return () => bus.off('event', listener);
    },
    eventAudience: (e, windows) => eventAudience(e, {
      get main() { return windows.main; },
      get focused() { return windows.focused; },
      sessionWindowOf: (conversationId) => windows.sessionWindowOf(conversationId),
      projectWindowOf: (conversationId) => windows.projectWindowOf(conversationId),
      terminalOwner, browserWatchers, agentWatchers,
    }),
    notice,
    startupNotices: () => persistentNotices.map((n) => ({ ...n })),
    handlersFor: (owner) => scopeFor(owner).handlers!,
    releaseOwner,
    parkTerminals: (conversationId) => parking.parkSession(conversationId),
    handover: () => parking.handover(),
    windowsList,
    start() {
      if (disposed) return;
      monitor.start();
      routines.start();
      // Last, and never awaited: a listener that cannot bind must not hold up the window (§5.1).
      void remote.start().catch((err: unknown) => console.error('[muxcode] remote control could not start', err));
    },
    dispose() {
      disposing ??= (async () => {
        disposed = true;
        clearInterval(parkedSweep);
        monitor.stop();
        routines.stop();
        // A probe still running (a usage wake-up that came due while the windows were being asked) must not outlive the app, and none
        // may start from here on (an account refresh finishing, a project's commands).
        const probesStopped = probes.close();
        notifications?.dispose();   // the dock badge does not outlive the app
        // Computer control before the phones and the sessions (§5.10): the helper lets go of everything, the overlays and the menu-bar
        // item go, and the socket closes — nothing may keep acting on the Mac while MuxCode quits.
        await computer.dispose().catch((err: unknown) => console.error('[muxcode] shutting down computer control failed', err));
        // Before the scopes are released: every phone gets `bye{reason:'quit'}` and the socket is unbound, rather than the owner's
        // device watching a connection die without being told why (§9).
        await remote.dispose().catch((err: unknown) => console.error('[muxcode] shutting down remote control failed', err));
        await Promise.allSettled([...scopes.keys()].map((owner) => releaseOwner(owner)));
        agentActivity.dispose();
        pageSnapshots?.dispose();
        const results = await Promise.allSettled([terminals.dispose(), sessions.dispose(), accounts.dispose(), agentBrowser.dispose(), probesStopped]);
        for (const r of results) if (r.status === 'rejected') console.error('[muxcode] shutdown step failed', r.reason);
        await login.dispose().catch(() => undefined);
        await grokLogin.dispose().catch(() => undefined);
        await copilotLogin.dispose().catch(() => undefined);
        await codexLogin.dispose().catch(() => undefined);
        git.dispose();
        const flushed = await Promise.allSettled([settingsStore.flush(), store.flush(), activity.flush(), routines.flush(), prompts.flush(), browserProfiles.flush(),
          computerRules.flush(), cliRegistry.flush()]);
        for (const r of flushed) if (r.status === 'rejected') console.error('[muxcode] saving app data failed', r.reason);
      })();
      return disposing;
    },
  };
  return services;
}
