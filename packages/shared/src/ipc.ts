// IPC contract between renderer and main (docs/ARCHITECTURE.md §4). Pure TS.
// The preload script exposes `window.mux: MuxApi`. Every group method is `ipcRenderer.invoke('<group>:<method>', …args)`.
// Events go main -> renderer on EVENT_CHANNEL with payload MuxEvent. `onEvent` and `pathForFile` are preload-local.

import type {
  Account, AccountId, AccountModel, AccountUsageState, ActivityEntry, AppInfo, AppSettings, ChromeSessionState, Conversation, DiscoveredSession, EditableFile, EffortLevel,
  FileEntry, FilePreview, FileStamp, FileVersion, FileWriteOptions, GitCommitOptions, GitBranches, GitCommitResult, GitDiff, GitStatus, HandoffMode, HandoffPackage, HandoffPreview, LimitBlock,
  LiveSessionState, McpServerInfo, PermissionMode, Project, PromptHistoryEntry, PromptHistoryInput, RankedCandidate, RecentRepo,
  RemoteCaps, RemoteDeviceView, RemotePairingInvite, RemoteState, RemoveConversationOptions, RemoveConversationPreview, RemoveConversationResult, ReviewedWorktreeLists, ScanResult, SessionSummary,
  ShellAliasInfo, SlashCommandInfo, SwitchPreview, TaskItem, TerminalKind, WorktreeRemovalPreview,
  ArchivedSession, RemoveStaleResult, ReviewedStaleSessions, StaleScan,
} from './models';
import type { ChatItem } from './chat';
import type { RoutineInput, RoutineRun, RoutineView } from './routines';
import type {
  BrowserActivity, BrowserClipboardAction, BrowserCursor, BrowserFrame, BrowserInputEvent, BrowserNavAction, BrowserProfile, BrowserProfilePatch,
  BrowserProfileStatus, BrowserPromptAnswer, BrowserSurfaceSize, BrowserTab, BrowserView, ChromeInstall,
} from './browser';
import type { AgentActivity } from './transcript/agentActivity';
import type { AttachmentUpload } from './attachments';
import type { BackgroundTask } from './transcript/background';
import type { TaskOutputResult } from './agents/taskOutput';
import type { AppRef, ComputerApp, ComputerAuditEntry, ComputerRule, ComputerRuleInput, ComputerState, ComputerTestCapture } from './computer';
import type { AdoptedTerminal, PopOutOptions, ProjectPopOutOptions, SessionCarry, WindowsList } from './sessionWindows';

export type { AttachmentUpload } from './attachments';
export type { AdoptedTerminal, CarriedTerminalTab, HandoffDraftCarry, PopOutOptions, ProjectPopOutOptions, SessionCarry, WindowsList } from './sessionWindows';

export interface LoginAttemptInfo {
  attemptId: string; configDir: string; state: 'starting'|'awaiting_browser'|'awaiting_code'|'verifying'|'success'|'error'|'cancelled'; url?: string; error?: string; accountId?: string;
  /** A device-code sign-in (`grok login --device-auth` or `copilot login --device-code`, §2e); absent = Claude. Neither has a code to paste. */
  provider?: 'grok' | 'copilot' | 'codex';
  userCode?: string;      // the device code the owner types at xAI or GitHub, shown large in Geist Mono
  outputTail?: string;    // the last ≤ 4 KB of the visible login pty output, ANSI stripped (the sign-in is visible)
}

/** accounts.previewShellAlias result. `line` is exactly what installShellAlias appends. */
export interface ShellAliasPreview { aliasName: string; line: string; file: string; alreadyPresent: boolean }

/** conversations.create options. `worktree` creates `git worktree add -b <branch> … <baseBranch ?? current branch>` first. */
export interface CreateConversationOptions {
  accountId: AccountId; model?: string; permissionMode?: PermissionMode; title?: string;
  effort?: EffortLevel | null;     // undefined = settings.defaultEffort; null = the model's default. Clamped to the account's model
  worktree?: { branch: string; baseBranch?: string };
}

/** conversations.continueOn options (DESIGN §6.3). `package` is the (edited) summary for mode 'summary'. */
export interface ContinueOnOptions { mode: HandoffMode; message?: string; acknowledgeCrossOrg?: boolean; package?: HandoffPackage }

/**
 * conversations.send options (ARCHITECTURE §5.8 message queue). While a turn runs a message is queued until the turn ends. `interrupt` is
 * send now (⌘↵, the queue row's Send now, the phone's send-now): a CLI that has it (2.1.292, TF 5.4) takes the message into the running
 * turn at once, moving what runs to the background; an older one has the turn interrupted and the message sent first, before anything else
 * queued. Neither stops background agents (perTaskStopAffordance, TF 5.8). A slash command is never sent now: it queues.
 */
export interface SendOptions { interrupt?: boolean }

/**
 * conversations.interrupt options (ARCHITECTURE §5.8 message queue). `holdQueue` keeps what is queued from going out when the interrupted
 * turn ends: it stays queued (and shown in the composer of the window that holds the session) until the owner sends there, or takes it
 * back. A window that does not hold the session interrupts this way (§6 session windows), so its Stop never starts the queued turn.
 */
export interface InterruptOptions { holdQueue?: boolean }

/**
 * git.removeWorktree options. `force` deletes changed and ignored files, but only those the user reviewed: `expected` is the
 * WorktreeRemovalPreview the confirmation listed (required with `force`). Main refuses when the worktree now holds a changed or
 * ignored path that is not in it ("The worktree changed since you reviewed it").
 */
export interface RemoveWorktreeOptions {
  force?: boolean;
  expected?: ReviewedWorktreeLists;
}

/**
 * terminal.open options. `initialInput` (kind 'shell' only): a command typed into the new shell once its line editor asks for a line, and
 * never run: no newline is ever written, and one holding a line break or any other control character is refused (§5.9; DESIGN §6.1).
 * `terminal.typedIn` says when it was typed in, or that the shell never got ready and nothing was. `limitTaskId` (with `initialInput`):
 * the session's background command it was typed in for (Run it / Move it to a terminal): while that terminal lives, main's session
 * summary leaves the command's time limit out (`SessionSummary.backgroundLimit`, §5.8 summaries), so a phone does not offer to start a
 * second copy.
 */
export interface TerminalOpenOptions {
  cols: number; rows: number; kind?: TerminalKind /* default 'shell' */; initialInput?: string; limitTaskId?: string;
}

export type ProjectPatch = Partial<Pick<Project, 'name' | 'defaultAccountId' | 'allowedAccountIds' | 'lastOpenedAt'>>;

/**
 * The part of a conversation's history before the items a window holds (conversations.open with `limit`, conversations.loadEarlier;
 * src/shared/transcript/window.ts): `count` items not sent yet, how many of them are `messages` (countMessages), and their top-level
 * task tool calls (`taskItems`: TodoWrite / TaskCreate / TaskUpdate tool_use items), so tasksFromItems([...taskItems, ...loaded]) is the
 * task state of the whole conversation.
 */
export interface EarlierHistory { count: number; messages: number; taskItems: ChatItem[] }

/** conversations.open result. `earlier` is set when `limit` cut older items off (load them with loadEarlier). */
export interface OpenConversationResult { conversation: Conversation; items: ChatItem[]; live: LiveSessionState; earlier?: EarlierHistory }

export interface MuxApi {
  app: {
    getInfo(): Promise<AppInfo>;
    updateSettings(patch: Partial<AppSettings>): Promise<AppSettings>;
    openExternal(url: string): Promise<void>;
    pickDirectory(): Promise<string | null>;
    revealPath(path: string): Promise<void>;
    copyText(text: string): Promise<void>;
    /**
     * Settings › Notifications "Test": fires one sample notification through the real path, so the owner hears the sound they picked.
     * With `{ sound }` (a /System/Library/Sounds name) it plays that sound alone — no banner, no badge — which is what the two sound
     * pickers' play buttons do: the renderer cannot play it itself, because index.html's CSP is `default-src 'self'` and blocks an
     * `<audio>` pointed at `file://`. An unknown name is ignored, as everywhere else (shared/notifications.isSystemSound).
     */
    testNotification(opts?: { sound?: string | null }): Promise<void>;   // `sound`: ring this one (a Settings preview); null is silent
  };
  setup: {
    scan(): Promise<ScanResult>;
    importCandidates(selection: { key: string; alias: string; color?: string }[]): Promise<Account[]>;
    completeOnboarding(): Promise<void>;
  };
  accounts: {
    list(): Promise<Account[]>;
    update(id: AccountId, patch: { alias?: string; color?: string; tierWeight?: number }): Promise<Account>;
    refresh(id: AccountId): Promise<Account>;                          // auth status + probe identity/models
    forget(id: AccountId): Promise<void>;                              // remove from app only
    removeAppOwned(id: AccountId): Promise<void>;                      // logout + delete dir (appOwned only)
    beginLogin(opts: { alias?: string; emailHint?: string; sso?: boolean; reloginAccountId?: AccountId; provider?: 'grok' | 'copilot' | 'codex'; codexDeviceCode?: boolean }): Promise<LoginAttemptInfo>;   // 'grok' | 'copilot': device code; 'codex': the browser, or a device code with codexDeviceCode (§2e)
    openLoginUrl(attemptId: string): Promise<void>;
    submitLoginCode(attemptId: string, code: string): Promise<void>;
    cancelLogin(attemptId: string): Promise<void>;
    setDefault(accountId: AccountId | null): Promise<AppSettings>;     // "All new sessions" (settings.defaultAccountId; null clears)
    previewShellAlias(accountId: AccountId, aliasName?: string): Promise<ShellAliasPreview | null>;  // null for the default profile
    installShellAlias(accountId: AccountId): Promise<ShellAliasInfo>;  // appends one marked line to the $SHELL rc file (UI confirms first)
    mcpServers(accountId: AccountId, cwd?: string): Promise<McpServerInfo[]>;
    confirmNaming(id: AccountId): Promise<Account>;                    // keeps the alias as it is: clears Account.needsNaming (Name this account › Skip)
  };
  usage: {
    getAll(): Promise<AccountUsageState[]>;
    refresh(accountId?: AccountId): Promise<AccountUsageState[]>;      // probe now (all when omitted)
    rankFor(conversationId: string): Promise<RankedCandidate[]>;
  };
  projects: {
    list(): Promise<Project[]>;
    add(path: string): Promise<Project>;
    update(id: string, patch: ProjectPatch): Promise<Project>;
    remove(id: string): Promise<void>;
    sessions(projectId: string): Promise<{ conversations: Conversation[]; discovered: DiscoveredSession[] }>;
    recentRepos(): Promise<RecentRepo[]>;
    clone(url: string, parentDir: string): Promise<Project>;           // git clone into parentDir, then add
    summaries(): Promise<SessionSummary[]>;                            // every non-archived session (home, sidebar, mission control)
  };
  conversations: {
    create(projectId: string, opts: CreateConversationOptions): Promise<Conversation>;
    importDiscovered(projectId: string, session: DiscoveredSession): Promise<Conversation>;
    open(id: string, opts?: { limit?: number }): Promise<OpenConversationResult>;   // limit: newest items only (a window, see EarlierHistory)
    loadEarlier(id: string, beforeItemId: string, limit?: number): Promise<{ items: ChatItem[]; earlier?: EarlierHistory }>;   // the window before an item
    rename(id: string, title: string): Promise<Conversation>;
    archive(id: string): Promise<void>;
    unarchive(id: string): Promise<void>;                               // the inverse of archive: clears `archived`/`archivedAt` and nothing else. No process, terminal or agent browser is started, no scheduled resume re-armed, and the messages dropped at archive time do not come back (§5.8)
    clearContext(id: string, opts?: { message?: string }): Promise<void>;   // /clear: a fresh Claude context in the SAME session on the SAME account (§5.8d). Stops the process, spawns a new session id with no --resume, appends a `cleared` segment and sends NO first message — the session lands idle with an empty context — unless `opts.message` is given (what the owner typed after `/clear`), which is sent as the first message of the fresh one. Nothing is deleted: the previous segment and its transcript stay
    previewRemove(id: string): Promise<RemoveConversationPreview>;       // what a full removal would destroy (transcripts, the app-created worktree) and what it would leave behind
    remove(id: string, opts?: RemoveConversationOptions): Promise<RemoveConversationResult>;  // no opts: app record only (transcripts/worktrees stay). opts: also the worktree, then the session's files, then the record. The result says what was really deleted and what was left behind
    send(id: string, text: string, opts?: SendOptions): Promise<void>;  // queued while a turn runs (LiveSessionState.queuedMessages); opts.interrupt sends now (SendOptions)
    dequeue(id: string, messageId?: string): Promise<string[]>;        // takes one queued message (all when omitted) back out; returns the texts, oldest first
    interrupt(id: string, opts?: InterruptOptions): Promise<void>;   // the running turn only (background agents keep running, TF 5.8); nothing when no turn runs. opts.holdQueue: the interrupted turn's end sends nothing queued (§5.8)
    stop(id: string): Promise<void>;
    setModel(id: string, model: string): Promise<void>;
    listModels(id: string): Promise<AccountModel[]>;                    // list_models control request on the live process (falls back to the account's cached models)
    slashCommands(id: string): Promise<SlashCommandInfo[]>;             // the composer's "/" menu: the session process's commands, else the account's probed list
    setEffort(id: string, effort: EffortLevel | null): Promise<void>;   // stores Conversation.effort; a live process gets apply_flag_settings (null = model default)
    setUltracode(id: string, on: boolean): Promise<void>;               // stores Conversation.ultracode; a live process gets apply_flag_settings { ultracode: on ? true : null } (needs an xhigh-capable model)
    setChrome(id: string, on: boolean): Promise<void>;                  // stores Conversation.chrome; a running process restarts with/without --chrome once idle (TF 5.13)
    checkChrome(id: string): Promise<ChromeSessionState | undefined>;   // asks the running process which browsers are connected (mcp_call list_connected_browsers); undefined without Chrome
    selectChromeBrowser(id: string, deviceId: string): Promise<ChromeSessionState | undefined>;   // mcp_call select_browser (saved for the account), then checks again
    setBrowserProfile(id: string, profileId: string | null): Promise<void>;   // stores Conversation.browserProfileId (§5.19); connecting or disconnecting restarts a running process once idle
    setComputer(id: string, on: boolean): Promise<void>;                // stores Conversation.computer (§5.21); a running process restarts with/without muxcode-computer once idle; off also revokes the session's grants
    setPermissionMode(id: string, mode: PermissionMode): Promise<void>;
    respondPermission(id: string, requestId: string, decision:   // allow.answers: AskUserQuestion answers keyed by question text (TF 5.5)
      { behavior: 'allow'; updatedPermissions?: unknown[]; answers?: Record<string, string> } | { behavior: 'deny'; message?: string; interrupt?: boolean }): Promise<void>;
    previewSwitch(id: string, toAccountId: AccountId): Promise<SwitchPreview>;
    handoffPreview(id: string, toAccountId: AccountId): Promise<HandoffPreview>;
    regenerateHandoffSummary(id: string, toAccountId: AccountId, opts?: { acknowledgeCrossOrg?: boolean }): Promise<HandoffPackage>;  // one short model call on the TARGET account; an org crossing needs acknowledgeCrossOrg (§0 rule 7)
    continueOn(id: string, toAccountId: AccountId, opts: ContinueOnOptions): Promise<void>;
    scheduleResumeAtReset(id: string): Promise<void>;
    cancelScheduledResume(id: string): Promise<void>;
    terminalCommand(id: string): Promise<string>;                      // copyable `CLAUDE_CONFIG_DIR=… claude --resume …`
    tasks(id: string): Promise<TaskItem[]>;
    backgroundTasks(id: string): Promise<BackgroundTask[]>;             // sub-agents/workflows/background tasks (live frames + on-disk journals)
    stopBackgroundTask(id: string, taskId: string): Promise<void>;      // chat/live only; sends the stop_task control request
    taskOutput(id: string, taskId: string): Promise<TaskOutputResult>; // the tail (≤ 8 KiB) of one background shell's output: get_task_output on the live chat process (CLI 2.1.292+), never the output_file (§5.8)
    agentTranscript(id: string, opts: { taskId?: string; agentId?: string; runId?: string; limit?: number }): Promise<ChatItem[]>;   // read-only drawer, capped
    watchAgents(id: string): Promise<AgentActivity[]>;                 // ref-counted: follow the session's sub-agent transcripts and emit session.agentActivity while watched; resolves with the seed
    unwatchAgents(id: string): Promise<void>;                          // drops one watch; the last one stops the file watch, so a closed view costs nothing
    saveAttachment(id: string, file: AttachmentUpload): Promise<string>;   // media with no path on disk (a web-page image, a pasted screenshot) written into <home>/.muxcode/attachments/<id>/ as <content hash>-<sanitised name>; de-duplicated by content, at most 25 MB (shared/attachments). Returns the absolute path the composer attaches
  };
  git: {
    status(cwd: string): Promise<GitStatus>;
    diff(cwd: string, path: string, opts?: { staged?: boolean }): Promise<GitDiff>;
    commit(cwd: string, message: string, paths?: string[], opts?: GitCommitOptions): Promise<GitCommitResult>;   // stages paths (or all changes) and commits, or commits exactly what is staged (`staged`); never pushes
    branches(cwd: string): Promise<GitBranches>;
    removeWorktree(conversationId: string, opts?: RemoveWorktreeOptions): Promise<void>;  // app-created only; changed or ignored files need force + the reviewed lists
    previewRemoveWorktree(conversationId: string): Promise<WorktreeRemovalPreview>;       // what removal deletes (the UI confirms with this list)
    watch(cwd: string): Promise<void>;                                 // ref-counted; emits git.changed while watched
    unwatch(cwd: string): Promise<void>;
  };
  files: {
    list(cwd: string, dir?: string): Promise<FileEntry[]>;              // direct children of dir (cwd-relative, default '')
    read(cwd: string, path: string): Promise<FilePreview>;             // path must resolve inside cwd
    search(cwd: string, query: string, limit?: number): Promise<FileEntry[]>;   // fuzzy, files only (@-mentions, Files filter)
    open(cwd: string, path: string): Promise<EditableFile>;                // the whole text for the editor, with its version on disk
    write(cwd: string, path: string, content: string, opts?: FileWriteOptions): Promise<FileVersion>;   // saves; rejects with FILE_CHANGED_MESSAGE (shared/files) when `expected` is stale
    create(cwd: string, path: string, kind: 'file' | 'dir'): Promise<FileEntry>;   // an empty file or a folder (missing parent folders too); never overwrites
    rename(cwd: string, from: string, to: string): Promise<FileEntry>;     // moves a file or folder inside the folder; never overwrites
    remove(cwd: string, path: string): Promise<void>;                      // moves it to the Trash
    versions(cwd: string, paths: string[]): Promise<Record<string, FileStamp | null>>;   // modification time and size per path (null: gone or not a file)
  };
  activity: {
    list(limit?: number): Promise<ActivityEntry[]>;                    // newest first
  };
  routines: {                                                          // §5.17: saved prompts MuxCode runs on a schedule, a new session each run
    list(): Promise<RoutineView[]>;
    create(input: RoutineInput): Promise<RoutineView>;
    update(id: string, patch: Partial<RoutineInput>): Promise<RoutineView>;   // a new schedule or resuming starts from now (no catch-up)
    remove(id: string): Promise<void>;                                 // past runs' sessions stay
    runNow(id: string): Promise<RoutineRun>;                           // paused or not; resolves the run as recorded (started / skipped / failed)
  };
  browser: {                                                           // §5.19 / §5.19a (browser 21): the agent browser's Chrome profiles, and the in-app browser
    chrome(): Promise<ChromeInstall>;                                  // the installed Google Chrome (checked again each call)
    profiles(): Promise<BrowserProfile[]>;
    statuses(): Promise<BrowserProfileStatus[]>;
    createProfile(input: { name: string; color?: string; showWindow?: boolean }): Promise<BrowserProfile>;
    updateProfile(id: string, patch: BrowserProfilePatch): Promise<BrowserProfile>;
    removeProfile(id: string): Promise<void>;                          // stops its Chrome, deletes its folder, clears it from sessions and settings
    openProfile(id: string, url?: string): Promise<void>;              // a normal Chrome window of the profile, to sign in to sites (its agent Chrome closes)
    stopProfile(id: string): Promise<void>;                            // closes the profile's agent Chrome
    setWindowVisible(id: string, visible: boolean): Promise<void>;     // minimises or restores the running Chrome's window; no window (stopped or headless) is a no-op
    watch(conversationId: string): Promise<BrowserView>;               // §5.19a: start showing the session's browser (screencast of the viewed tab); repeating it re-primes a frame
    unwatch(conversationId: string): Promise<void>;                    // stop; the screencast really stops and the tabs go back to their own size, so a hidden panel costs nothing
    setViewport(conversationId: string, surfaceId: string, size: BrowserSurfaceSize | null): Promise<void>;   // a surface's size (null: that surface is gone); kept whether or not the session is watched; the largest decides
    input(conversationId: string, tabId: string, event: BrowserInputEvent): Promise<void>;                   // resolves once queued, never waits for Chrome; dropped for a closed tab or one showing a dialog
    clipboard(conversationId: string, tabId: string, action: BrowserClipboardAction): Promise<void>;          // ⌘C / ⌘X write the page's selection to the system clipboard; ⌘V pastes it
    navigate(conversationId: string, tabId: string, action: BrowserNavAction): Promise<void>;                 // resolves once sent; loading shows in the view
    openTab(conversationId: string, input?: string): Promise<BrowserTab>;                                      // the owner's tab: starts the profile's Chrome when needed, in the background, viewed, follow off
    closeTab(conversationId: string, tabId: string): Promise<void>;                                            // runs beforeunload (a "Leave site?" prompt may follow); a closed tab resolves
    selectTab(conversationId: string, tabId: string): Promise<BrowserView>;                                   // the VIEWER's tab (never the agent's); follow off
    setFollow(conversationId: string, follow: boolean): Promise<BrowserView>;                                 // on: the view jumps to the agent's tab now and from then on
    answer(conversationId: string, tabId: string, promptId: string, answer: BrowserPromptAnswer): Promise<void>;   // a dialog, file chooser or <select> the page opened; a stale id is a no-op
    activities(): Promise<BrowserActivity[]>;                                                                  // B9: every session with tabs, a running tool or a waiting prompt (idle sessions are absent)
  };
  prompts: {                                                           // §5.18: the composer's ↑ / ↓ history
    history(conversationId: string): Promise<PromptHistoryEntry[]>;    // the session's project: this session's messages first, then the project's other sessions', newest first, at most 100
    record(conversationId: string, entry: PromptHistoryInput): Promise<void>;   // a message sent from the composer
  };
  terminal: {
    open(conversationId: string, opts?: TerminalOpenOptions): Promise<{ terminalId: string; moved?: true }>;   // moved: the session went to another window while the pty started; that window takes it over, and this one drops the tab
    write(terminalId: string, data: string): Promise<void>;
    resize(terminalId: string, cols: number, rows: number): Promise<void>;
    close(terminalId: string): Promise<void>;
    adopt(conversationId: string): Promise<AdoptedTerminal[]>;         // the session's terminals no window holds, to the window that shows it (its host only); a second call returns []
  };
  /**
   * What MuxCode still holds on disk (§5.8c). Archiving keeps everything and shows nothing, so this is where an archived session is
   * found again — and where the Claude sessions on disk that no MuxCode record claims are reviewed.
   */
  storage: {
    archived(): Promise<ArchivedSession[]>;                             // every archived session, newest archivedAt first: the only list an archived session appears in, and so the only way back to one
    scan(): Promise<StaleScan>;                                          // read-only: every Claude session on disk that no MuxCode record claims and nothing is writing, with exactly what deleting each would unlink. Counts the claimed and the live ones too, so an empty list is never mistaken for an empty disk
    remove(reviewed: ReviewedStaleSessions): Promise<RemoveStaleResult>;  // deletes exactly the paths of the scan the owner ticked; refuses the WHOLE call when a row moved since ("This session changed on disk since you reviewed it")
  };

  computer: {                                                          // §5.21: computer control (the helper, the guard, rules, the audit log)
    getState(): Promise<ComputerState>;
    startHelper(): Promise<ComputerState>;                              // launch the installed helper (LaunchServices) + connect + verify both ways; a stale copy (another version) is replaced first
    installHelper(): Promise<ComputerState>;                            // setup step 1: install the helper in ~/Applications from MuxCode's payload (verified, atomic), then start it
    removeHelper(): Promise<ComputerState>;                             // Settings: stop every session using the Mac, quit the helper, clear the permissions macOS gave it (its own id only), move it to the Trash; computer control off
    restartHelper(): Promise<ComputerState>;                            // quit, then launch again (Screen Recording may need it)
    requestPermission(kind: 'screenRecording' | 'accessibility'): Promise<ComputerState>;   // the prompt names the helper and the pane opens; only on the owner's click. Accessibility (Phase C) only of a helper that clicks (else HELPER_CANT_CLICK)
    testCapture(bundleId: string): Promise<ComputerTestCapture>;        // setup step 3: exactly what Claude would see of that app; never stored
    apps(): Promise<ComputerApp[]>;                                     // running apps (and those with a rule), with policy and rule
    icons(bundleIds: string[]): Promise<Record<string, string>>;        // data:image/png ≤ 16 KB each, cached in main
    rules(): Promise<ComputerRule[]>;
    setRule(app: AppRef, rule: ComputerRuleInput): Promise<ComputerRule[]>;   // null: asks each session
    stop(conversationId?: string): Promise<void>;                       // Stop: the session named, else every session using the computer
    revokeApp(conversationId: string, bundleId: string): Promise<void>; // the chip popover's ✕
    auditLog(limit?: number): Promise<ComputerAuditEntry[]>;            // newest first, ≤ 200
    revealAuditLog(): Promise<void>;
  };

  /**
   * Session windows (§5.10, DESIGN §6.20): a session taken out of the main window into a macOS window of its own, and back. Desktop only:
   * every channel is `never` for a phone (REMOTE.md §1.4) — windows are arranged at the Mac. `hash` is always a route of that session (a
   * tab or its handoff route); anything else opens its chat. Only an explicit act of the owner calls `focus`, since raising a window on
   * another desktop switches to that desktop.
   */
  windows: {
    popOut(conversationId: string, opts?: PopOutOptions): Promise<{ opened: boolean; focused?: boolean }>;   // already in a window: raises it ({ opened: false, focused: true })
    dock(conversationId: string, opts?: { show?: boolean }): Promise<{ refused?: true }>;   // "Move back to main window": closes its window; show: the main window comes forward at the session. Answers once the window has gone, or with refused when its page kept it open (unsaved edits: the question is asked in that window)
    focus(conversationId: string, opts?: { hash?: string }): Promise<boolean>;       // raises the window that holds the session (its own, else main) at `hash`
    showMain(opts?: { hash?: string; action?: MenuAction }): Promise<void>;          // a session window hands an app page or an app-level menu action to the main window
    list(): Promise<WindowsList>;                                                    // popped: in windows of their own; handover: terminals or a carry waiting for a window
    stash(conversationId: string, carry: SessionCarry): Promise<void>;               // the window that holds the session only: its carry, for whichever window holds it next
    takeCarry(conversationId: string): Promise<SessionCarry | null>;                 // the window that holds the session only; read once
    setEdited(edited: boolean): Promise<void>;                                       // the calling window's close button shows unsaved edits
    setInterruptible(on: boolean): Promise<void>;                                    // the session on the calling window's screen has a turn running: Session › Interrupt is enabled there
    keepOpen(): Promise<void>;                                                       // Cancel in the calling window's unsaved-edits question: a Move back that asked to close it is called off
    // Project windows (§2d, DESIGN §6.21): a whole project in a window of its own, its sessions with it (each still free to pop out alone).
    popOutProject(projectId: string, opts?: ProjectPopOutOptions): Promise<{ opened: boolean; focused?: boolean }>;   // already out: raises its window ({ opened: false, focused: true })
    dockProject(projectId: string, opts?: { show?: boolean; hash?: string }): Promise<{ refused?: true }>;   // closes its window, giving its sessions back to the main window; show: main comes forward at `hash` (a route of the project), else its page
    focusProject(projectId: string, opts?: { hash?: string }): Promise<boolean>;    // raises the project's window at `hash` (a route of the project); a project not out: the main window, at its page
  };

  remote: {                                                            // docs/REMOTE.md: the LAN listener, pairing and paired devices
    // Every channel of this group is `never` in REMOTE_POLICY (REMOTE.md §1.4): a stolen phone must never pair a second device or
    // grant itself a capability, so this group only ever runs for a window on the Mac.
    getState(): Promise<RemoteState>;
    setEnabled(on: boolean): Promise<RemoteState>;                     // the master switch: binds or unbinds the socket (§4.3)
    setTailscale(on: boolean): Promise<RemoteState>;                   // reach over Tailscale (§5.6); off drops every phone, the LAN's reconnect
    beginPairing(): Promise<RemotePairingInvite>;                      // opens a single-use 90 s window; replaces any open one
    confirmPairing(attemptId: string, sas: string): Promise<RemoteState>;   // the six digits the owner TYPED; a mismatch burns the attempt (§4.2)
    devices(): Promise<RemoteDeviceView[]>;
    setCapabilities(deviceId: string, caps: Partial<RemoteCaps>): Promise<RemoteDeviceView>;   // arms/disarms; arming restarts the 8 h expiry (§3.4)
    revokeDevice(deviceId: string): Promise<void>;                     // deletes the key and closes the live socket; cannot be waited out (§4.3)
  };
  onEvent(cb: (e: MuxEvent) => void): () => void;
  /** Absolute path of a dropped File (Electron webUtils.getPathForFile, preload-local; '' when unknown). */
  pathForFile(file: File): string;
}

export type MuxEvent =
  | { type: 'session.items'; conversationId: string; items: ChatItem[]; reset?: boolean; removedIds?: string[]; earlier?: EarlierHistory }   // upsert by id (reset = replace all); removedIds (retracted output) go first; earlier: with reset, the history before `items` not sent (loadEarlier)
  | { type: 'session.state'; state: LiveSessionState }
  | { type: 'session.background'; conversationId: string; tasks: BackgroundTask[] }   // sub-agents/workflows/background tasks (replace semantics)
  | { type: 'session.agentActivity'; conversationId: string; agents: AgentActivity[] }   // what each sub-agent is doing now, while watched (watchAgents); replace semantics, at most 4 a second
  | { type: 'conversation.updated'; conversation: Conversation }
  | { type: 'usage.changed'; states: AccountUsageState[] }
  | { type: 'accounts.changed'; accounts: Account[] }
  | { type: 'login.changed'; attempt: LoginAttemptInfo }
  | { type: 'terminal.data'; terminalId: string; data: string; offset?: number }   // offset: UTF-16 units of the pty's output up to the end of this chunk (AdoptedTerminal.offset); a merge of two chunks keeps the later one's
  | { type: 'terminal.exit'; terminalId: string; exitCode: number | null }
  | { type: 'terminal.limit'; terminalId: string; conversationId: string; block: LimitBlock }
  | { type: 'terminal.typedIn'; terminalId: string; typed: boolean }   // a shell opened with initialInput: typed in (after the output that showed it ready), or given up (false: nothing was typed)
  | { type: 'notice'; level: 'info' | 'warn' | 'error'; message: string; conversationId?: string }   // conversationId: a notice about one session goes to the window that holds it
  | { type: 'activity.added'; entry: ActivityEntry }
  | { type: 'routines.changed'; routines: RoutineView[] }
  | { type: 'browser.profiles'; profiles: BrowserProfile[] }             // §5.19: the profile list changed
  | { type: 'browser.status'; status: BrowserProfileStatus }             // a profile's Chrome started, stopped, or its tabs changed
  | { type: 'browser.view'; view: BrowserView }                          // §5.19a: a watched session's browser changed (tabs, the viewed tab, follow, loading, a prompt)
  | { type: 'browser.frame'; frame: BrowserFrame }                       // one frame of the viewed tab, up to 60 a second; never sent to a paired device
  | { type: 'browser.cursor'; conversationId: string; tabId: string; cursor: BrowserCursor }   // the page's cursor under the owner's pointer changed; desktop only
  | { type: 'browser.favicon'; conversationId: string; tabId: string; favicon?: string }       // a tab's icon changed: a data:image/… URL ≤ 32 KB; absent: none (the globe)
  | { type: 'browser.activity'; activity: BrowserActivity }                                     // B9: a session's use of its browser changed, watched or not; desktop only
  | { type: 'git.changed'; cwd: string }                                // debounced fs watch of watched cwds
  | { type: 'summaries.changed'; summaries: SessionSummary[] }
  | { type: 'projects.changed'; projects: Project[] }
  | { type: 'remote.state'; state: RemoteState }                        // docs/REMOTE.md: the listener, the pairing window and the paired devices
  | { type: 'computer.state'; state: ComputerState }                    // §5.21: the helper, permissions, fuses, the lock holder; desktop only (coalesce.ts drops it)
  | { type: 'session.open'; conversationId: string }                     // a notification was clicked: show that session (§5.8b)
  | { type: 'routines.open'; routineId?: string }                      // a routine's notification with no session was clicked: show Routines › Runs, that routine's runs (§5.8b)
  | { type: 'menu'; action: MenuAction }                                 // native application menu item (src/main/menu.ts)
  | { type: 'windows.changed'; popped: string[]; handover: string[]; projects: string[] }  // session and project windows (§5.10): which sessions and projects are in windows of their own, and which sessions wait to be taken over
  | { type: 'window.navigate'; hash: string }                           // sent to one window only: show this route (checked there like any navigation)
  | { type: 'window.quitRefused'; conversationId?: string; projectId?: string }   // sent to the main window only: that session's (or project's) window, not the focused one, called a quit off to ask about unsaved edits
  | { type: 'settings.changed'; settings: AppSettings };                // settings changed in some window: every window applies them (theme, notifications, zoom)

/**
 * Actions of the native macOS application menu (§5.10). The menu owns these accelerators; the renderer maps each action to the
 * same handler as its keyboard shortcut (lib/menuActions.ts) and its keydown registry skips the combos the menu owns, so nothing
 * runs twice.
 */
export type MenuAction =
  | 'settings' | 'newSession' | 'newProject' | 'addProject' | 'closeTab'
  | 'toggleSidebar' | 'toggleRightPanel' | 'toggleTerminal' | 'missionControl' | 'commandPalette' | 'toggleTheme'
  | 'zoomIn' | 'zoomOut' | 'zoomReset'
  | 'switchAccount' | 'interruptSession' | 'renameSession' | 'toggleSessionWindow';

export const MENU_ACTIONS = [
  'settings', 'newSession', 'newProject', 'addProject', 'closeTab',
  'toggleSidebar', 'toggleRightPanel', 'toggleTerminal', 'missionControl', 'commandPalette', 'toggleTheme',
  'zoomIn', 'zoomOut', 'zoomReset',
  'switchAccount', 'interruptSession', 'renameSession', 'toggleSessionWindow',
] as const satisfies readonly MenuAction[];
/**
 * Accelerators the native menu owns (Electron accelerator syntax; DESIGN §7). The renderer's keydown registry skips the matching
 * shortcuts (MENU_OWNED_SHORTCUTS in src/renderer/src/lib/shortcuts.ts, kept equal by a test), except the ones MENU_DISPLAY_ONLY lists:
 * the menu shows those without registering them, and the page handles the key.
 */
export const MENU_ACCELERATORS: Readonly<Partial<Record<MenuAction, string>>> = {
  settings: 'CmdOrCtrl+,',
  newSession: 'CmdOrCtrl+Shift+N',
  newProject: 'CmdOrCtrl+N',
  closeTab: 'CmdOrCtrl+W',
  toggleRightPanel: 'CmdOrCtrl+Shift+C',
  toggleTerminal: 'CmdOrCtrl+J',
  missionControl: 'CmdOrCtrl+O',
  commandPalette: 'CmdOrCtrl+K',
  // The same three strings Electron's own zoomIn / zoomOut / resetZoom roles register (verified in the shipped framework); the
  // roles themselves are not used because they are unbounded, never touch AppSettings, and cannot move the traffic lights.
  zoomIn: 'CmdOrCtrl+Plus',
  zoomOut: 'CmdOrCtrl+-',
  zoomReset: 'CmdOrCtrl+0',
  switchAccount: 'CmdOrCtrl+Shift+A',
  toggleSessionWindow: 'CmdOrCtrl+Shift+O',   // shown only (MENU_DISPLAY_ONLY)
};

/**
 * Accelerators the menu shows but does not register (`registerAccelerator: false`): the page owns the key. ⌘⇧O is "Open in New Window"
 * / "Move Back to Main Window" everywhere except in the Files tab's code editor, where it stays Monaco's Go to Symbol. A registered
 * accelerator fires before the page sees the key and would take it from the editor (§5.10).
 */
export const MENU_DISPLAY_ONLY: ReadonlySet<MenuAction> = new Set<MenuAction>(['toggleSessionWindow']);

/**
 * Second accelerators for the same action, carried by hidden companion menu items (src/main/menu.ts). Electron's `Plus` token is
 * the shifted form of the `=` key, so `CmdOrCtrl+Plus` alone would miss a plain ⌘= — which is how most people actually press
 * "zoom in". The numpad keys are a separate physical key again. Chrome and Safari ship the same hidden companions.
 */
export const MENU_ALT_ACCELERATORS: Readonly<Partial<Record<MenuAction, readonly string[]>>> = {
  zoomIn: ['CmdOrCtrl+=', 'CmdOrCtrl+numadd'],
  zoomOut: ['CmdOrCtrl+numsub'],
  zoomReset: ['CmdOrCtrl+num0'],
};

type MissingMenuActions = Exclude<MenuAction, (typeof MENU_ACTIONS)[number]>;
const _allMenuActionsListed: [MissingMenuActions] extends [never] ? true : MissingMenuActions = true;
void _allMenuActionsListed;

// ---------------------------------------------------------------------------------------------------------------
// Channel names (derived from MuxApi; the compile-time checks below keep the list and the interface in sync).
// ---------------------------------------------------------------------------------------------------------------

/** Main -> renderer event channel. Payload: MuxEvent. */
export const EVENT_CHANNEL = 'mux:event';

/** MuxApi members implemented inside the preload itself (not IPC). */
export type MuxLocalKey = 'onEvent' | 'pathForFile';

/** Every invokable group of MuxApi. */
export type MuxApiGroup = Exclude<keyof MuxApi, MuxLocalKey>;

/** Union of every valid `"<group>:<method>"` channel string. */
export type IpcChannel = {
  [G in MuxApiGroup]: `${G}:${Extract<keyof MuxApi[G], string>}`;
}[MuxApiGroup];

/** Handlers the main process registers: MuxApi minus the preload-local members. */
export type MuxHandlers = Omit<MuxApi, MuxLocalKey>;

export const IPC_CHANNELS = [
  'app:getInfo',
  'app:updateSettings',
  'app:openExternal',
  'app:pickDirectory',
  'app:revealPath',
  'app:copyText',
  'app:testNotification',

  'setup:scan',
  'setup:importCandidates',
  'setup:completeOnboarding',

  'accounts:list',
  'accounts:update',
  'accounts:refresh',
  'accounts:forget',
  'accounts:removeAppOwned',
  'accounts:beginLogin',
  'accounts:openLoginUrl',
  'accounts:submitLoginCode',
  'accounts:cancelLogin',
  'accounts:setDefault',
  'accounts:previewShellAlias',
  'accounts:installShellAlias',
  'accounts:mcpServers',
  'accounts:confirmNaming',

  'usage:getAll',
  'usage:refresh',
  'usage:rankFor',

  'projects:list',
  'projects:add',
  'projects:update',
  'projects:remove',
  'projects:sessions',
  'projects:recentRepos',
  'projects:clone',
  'projects:summaries',

  'conversations:create',
  'conversations:importDiscovered',
  'conversations:open',
  'conversations:loadEarlier',
  'conversations:rename',
  'conversations:archive',
  'conversations:unarchive',
  'conversations:clearContext',
  'conversations:previewRemove',
  'conversations:remove',
  'conversations:send',
  'conversations:dequeue',
  'conversations:interrupt',
  'conversations:stop',
  'conversations:setModel',
  'conversations:listModels',
  'conversations:slashCommands',
  'conversations:setEffort',
  'conversations:setUltracode',
  'conversations:setChrome',
  'conversations:checkChrome',
  'conversations:selectChromeBrowser',
  'conversations:setBrowserProfile',
  'conversations:setComputer',
  'conversations:setPermissionMode',
  'conversations:respondPermission',
  'conversations:previewSwitch',
  'conversations:handoffPreview',
  'conversations:regenerateHandoffSummary',
  'conversations:continueOn',
  'conversations:scheduleResumeAtReset',
  'conversations:cancelScheduledResume',
  'conversations:terminalCommand',
  'conversations:tasks',
  'conversations:backgroundTasks',
  'conversations:stopBackgroundTask',
  'conversations:taskOutput',
  'conversations:agentTranscript',
  'conversations:watchAgents',
  'conversations:unwatchAgents',
  'conversations:saveAttachment',

  'git:status',
  'git:diff',
  'git:commit',
  'git:branches',
  'git:removeWorktree',
  'git:previewRemoveWorktree',
  'git:watch',
  'git:unwatch',

  'files:list',
  'files:read',
  'files:search',
  'files:open',
  'files:write',
  'files:create',
  'files:rename',
  'files:remove',
  'files:versions',

  'activity:list',
  'routines:list',
  'routines:create',
  'routines:update',
  'routines:remove',
  'routines:runNow',
  'browser:chrome',
  'browser:profiles',
  'browser:statuses',
  'browser:createProfile',
  'browser:updateProfile',
  'browser:removeProfile',
  'browser:openProfile',
  'browser:stopProfile',
  'browser:setWindowVisible',
  'browser:watch',
  'browser:unwatch',
  'browser:setViewport',
  'browser:input',
  'browser:clipboard',
  'browser:navigate',
  'browser:openTab',
  'browser:closeTab',
  'browser:selectTab',
  'browser:setFollow',
  'browser:answer',
  'browser:activities',
  'prompts:history',
  'prompts:record',

  'terminal:open',
  'terminal:write',
  'terminal:resize',
  'terminal:close',
  'terminal:adopt',

  'storage:archived',
  'storage:scan',
  'storage:remove',

  'computer:getState',
  'computer:startHelper',
  'computer:installHelper',
  'computer:removeHelper',
  'computer:restartHelper',
  'computer:requestPermission',
  'computer:testCapture',
  'computer:apps',
  'computer:icons',
  'computer:rules',
  'computer:setRule',
  'computer:stop',
  'computer:revokeApp',
  'computer:auditLog',
  'computer:revealAuditLog',
  'windows:popOut',
  'windows:dock',
  'windows:focus',
  'windows:showMain',
  'windows:list',
  'windows:stash',
  'windows:takeCarry',
  'windows:setEdited',
  'windows:setInterruptible',
  'windows:keepOpen',
  'windows:popOutProject',
  'windows:dockProject',
  'windows:focusProject',

  'remote:getState',
  'remote:setEnabled',
  'remote:setTailscale',
  'remote:beginPairing',
  'remote:confirmPairing',
  'remote:devices',
  'remote:setCapabilities',
  'remote:revokeDevice',
] as const satisfies readonly IpcChannel[];

// Compile-time exhaustiveness: fails to typecheck if a MuxApi method has no channel above.
type MissingChannels = Exclude<IpcChannel, (typeof IPC_CHANNELS)[number]>;
const _allChannelsListed: [MissingChannels] extends [never] ? true : MissingChannels = true;
void _allChannelsListed;

// Compile-time uniqueness: fails to typecheck (naming the channel) if a channel is listed twice.
type DuplicateEntries<T extends readonly unknown[], Seen = never, Dup = never> =
  T extends readonly [infer H, ...infer R] ? DuplicateEntries<R, Seen | H, [H] extends [Seen] ? Dup | H : Dup> : Dup;
type DuplicateChannels = DuplicateEntries<typeof IPC_CHANNELS>;
const _noDuplicateChannels: [DuplicateChannels] extends [never] ? true : DuplicateChannels = true;
void _noDuplicateChannels;

/** Splits `"group:method"` into its parts. */
export function splitChannel(channel: IpcChannel): { group: MuxApiGroup; method: string } {
  const i = channel.indexOf(':');
  return { group: channel.slice(0, i) as MuxApiGroup, method: channel.slice(i + 1) };
}
