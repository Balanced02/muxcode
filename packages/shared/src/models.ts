// Domain model (docs/ARCHITECTURE.md §2). Pure TS: no node/electron imports.
// All timestamps are epoch milliseconds.

import type { ComputerAccessRequest, ComputerSessionState } from './computer';
import type { ProviderTagged } from './providers';

export type AccountId = string;
/**
 * Claude Code permission mode for a session (CLI 2.1.273 enum; see docs/technical-findings.md permission-mode facts and
 * src/shared/permissionModes.ts for the cycle order, availability and metadata helpers). Runtime behavior: auto classifies,
 * bypassPermissions allows everything, dontAsk denies anything not pre-approved, the rest ask. bypassPermissions/dontAsk are
 * not valid as settings.defaultPermissionMode.
 */
export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions' | 'dontAsk';
/** Reasoning effort (`--effort`, apply_flag_settings `effortLevel`; the SDK's EffortLevel). `max` exists on select models only. */
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** One entry of an account's CLI model list (initialize `models[]`, SDK ModelInfo subset). Effort fields are absent when unknown. */
export interface AccountModel {
  value: string; displayName?: string; description?: string;
  /**
   * The model id the row runs today (`sonnet` → `claude-sonnet-5-5` on CLI 2.1.284, TF 5.6): what a live session's system/init names.
   * An alias row's version lives here and in `description`, never in `value` or `displayName`. Absent from a CLI that does not say.
   */
  resolvedModel?: string;
  supportsEffort?: boolean;               // false: the model takes no effort level (e.g. Haiku)
  supportedEffortLevels?: EffortLevel[];  // the levels the model accepts
  supportsAdaptiveThinking?: boolean;
  /** Grok only: the model the session opens on (initialize `modelState.currentModelId` at probe time, TF 10.5). Only `true` is stored. */
  isDefault?: true;
}

export interface AccountIdentity {
  accountUuid?: string; organizationUuid?: string;
  email?: string; displayName?: string;
  organizationName?: string; organizationType?: string;   // claude_max | claude_pro | claude_team | claude_enterprise | …
  organizationRole?: string;
  organizationRateLimitTier?: string; userRateLimitTier?: string; seatTier?: string;
  subscriptionType?: string;                               // from auth status / initialize: max | pro | team | enterprise
}

export type AccountOrigin =
  | { kind: 'default' }
  | { kind: 'shellAlias'; aliasName: string; file: string; line: number }
  | { kind: 'discoveredDir' }
  | { kind: 'createdByApp' };

export type AccountStatus =
  | 'ready' | 'needs_signin' | 'plaintext_credentials' | 'subscription_overridden' | 'duplicate' | 'error';

/**
 * What a session turn's `authentication_failed` said happened to an account's sign-in (TF 1.6): 2.1.287+ words a revoked token and a
 * session that could not be refreshed apart, and 2.1.318's "login reached its time limit" (the refresh chain's end, how a login now
 * normally ends) is `expired` too; anything else is a plain failure. Read from the CLI's text by `signInLossFromText`
 * (src/shared/accounts.ts); only the error code decides that a sign-in failed.
 */
export type SignInLoss = 'revoked' | 'expired' | 'failed';

export interface AccountFlags {
  plaintextCredentials: boolean;   // <dir>/.credentials.json exists
  apiKeyOverride: boolean;         // settings.json apiKeyHelper or env.ANTHROPIC_*
  policyLimits: boolean;           // policy-limits.json present
  keychainItem: boolean;           // Claude Code-credentials[-h8] exists (attribute check)
}

/**
 * One connected account of a provider (§2e). `provider` absent = Claude; a Grok account carries `provider: 'grok'` and lives in
 * `grok-accounts.json`, never in `accounts.json` (§5.6); a Copilot account carries `provider: 'copilot'` and lives in
 * `copilot-accounts.json`. Its identity maps from xAI's own fields: `accountUuid` = principalId,
 * `organizationUuid` = teamId, `organizationName` = team_name, `subscriptionType` = subscription_tier (TF 10.3); its flags are all
 * false and it has no keychain item.
 */
export interface Account extends ProviderTagged {
  id: AccountId;
  alias: string;
  color: string;                   // hex
  /**
   * The provider's home, byte for byte: Claude → CLAUDE_CONFIG_DIR, Grok → GROK_HOME, Copilot → COPILOT_HOME. null = that provider's
   * default home (~/.claude, ~/.grok, ~/.copilot) with the variable UNSET, so a lookup by configDir always names the provider too
   * (AccountService.findByConfigDir).
   */
  configDir: string | null;
  origins: AccountOrigin[];
  appOwned: boolean;               // only app-created dirs can be logged out / deleted by the app
  identity: AccountIdentity;
  planLabel?: string;              // "Max 20x", "Team · 5x seat", "Pro"
  kind: 'personal' | 'organization' | 'unknown';
  status: AccountStatus;
  statusDetail?: string;
  /**
   * A session turn on this account failed with `authentication_failed` (TF 1.6: `auth status` only checks locally, so only a turn finds
   * out). Persisted in accounts.json; while set the account reads `needs_signin` with its line as `statusDetail` ("Sign-in was revoked"),
   * whatever a refresh derives, unless that is `error`. Cleared by a MuxCode sign-in of this account or a later turn the API answered.
   */
  signInLost?: { reason: SignInLoss; at: number };
  /**
   * When the profile's claude.ai sign-in ends for good, epoch ms (CLI 2.1.318+, TF 1.6): `auth status`'s `loginExpiresAt`, or a session
   * result's `credential_expires_at`, whichever came last. It is the end of the login's refresh chain (the server's date or a 30-day
   * estimate), and the real end can be up to 3 days earlier; the CLI computes it, so no token is read. Absent = unknown: a source with
   * no date never clears it, only a new login does (§5.6). Claude accounts only. Persisted.
   */
  signInEndsAt?: number;
  flags: AccountFlags;
  tierWeight: number;              // ranking weight, default 1
  models?: AccountModel[];         // from initialize probe (value, resolvedModel, displayName, description, effort support)
  modelsCliVersion?: string;       // the claude version (BinaryInfo.version) whose probe listed `models`; a live session's initialize merges the known catalog only when it matches (§5.5)
  slashCommands?: SlashCommandInfo[];   // from the zero-cost probe's initialize.commands (neutral cwd: built-ins, user/plugin commands, skills); the fallback before a session's process has its own list
  addedAt: number;
  lastCheckedAt?: number;
  monogram: string;                // accountMonogram(alias) (src/shared/accounts.ts); recomputed on every alias change
  mcpServers?: McpServerInfo[];    // last known servers for this profile (accounts/mcp.ts); names + source only
  shellAlias?: ShellAliasInfo;     // alias that launches this profile (found in an rc file or installed by the app)
  needsNaming?: boolean;           // created by a sign-in whose Name this account step was not answered yet; cleared by accounts.update(alias) / confirmNaming
}

/** One slash command the CLI can run in a stream-json session (`initialize.commands`, TF 5.6): `name` has no leading slash. */
export interface SlashCommandInfo {
  name: string;
  description?: string;
  argumentHint?: string;           // e.g. "<optional custom summarization instructions>"; absent when empty
  aliases?: string[];              // other names the CLI accepts for it ("cost" for "usage")
}

export type McpServerSource = 'user' | 'project' | 'local' | 'plugin' | 'claude.ai' | 'unknown';
export type McpServerStatus = 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled';
/** Read-only view of one MCP server. Never carries env, headers, args or URLs (they can hold secrets). */
export interface McpServerInfo { name: string; source: McpServerSource; status?: McpServerStatus }

export interface ShellAliasInfo {
  name: string;                    // e.g. "claude-work"
  file: string;                    // absolute rc file path
  line: number;                    // 1-based
  installedByApp: boolean;         // the line carries the "# added by MuxCode" marker
}

/** UI status vocabulary for an account (derived by accountAvailability() in src/shared/accounts.ts). */
export type AccountAvailability = 'current' | 'available' | 'limited' | 'near_limit' | 'disconnected' | 'overridden';
export interface AccountAvailabilityInfo { kind: AccountAvailability; label: string; resetsAt?: number | null }

export interface AuthStatus {
  loggedIn: boolean; authMethod?: string; apiProvider?: string; apiKeySource?: string;
  email?: string; orgId?: string; orgName?: string; subscriptionType?: string;
  configDirectory?: string; projectsDirectory?: string | null;
  /** `loginExpiresAt` (2.1.318+, TF 1.6) as epoch ms: when the stored claude.ai login's refresh chain ends; null when the CLI knows no date. */
  loginExpiresAt?: number | null;
  exitCode: number; error?: string;
}

export interface BinaryInfo {
  path: string; version: string | null; source: 'bundled' | 'system' | 'custom' | 'env';
  systemPath?: string; systemVersion?: string | null; warning?: string;
  /** Claude only: whether this build carries the pinned claude. A release build doesn't (docs/RELEASING.md); absent = it does. */
  bundled?: boolean;
}

export interface ScanCandidate extends ProviderTagged {
  key: string;                     // stable key: configDir ?? '<default>'
  configDir: string | null;
  origins: AccountOrigin[];
  exists: boolean;
  keychainService: string;        // '' for a Grok or Copilot candidate (no Claude keychain item)
  identity: AccountIdentity;
  authStatus?: AuthStatus;
  proposedAlias: string;
  planLabel?: string;
  kind: Account['kind'];
  status: AccountStatus;
  flags: AccountFlags;
  sessionCount: number;
  newestSessionAt?: number;
  cachedUsage?: UsageSnapshot;
  duplicateOfKey?: string;
  alreadyImportedAccountId?: AccountId;
  warnings: string[];
}

/** `git --version` + global identity (first launch, greeting, user monogram). */
export interface GitInstallInfo { installed: boolean; version?: string; userName?: string; userEmail?: string }

export interface ScanResult {
  candidates: ScanCandidate[];
  orphanKeychainServices: string[];
  binary: BinaryInfo;
  scannedAt: number;
  git: GitInstallInfo;
  recentRepos: RecentRepo[];       // RecentRepos.discover() (top 20)
  reposRoot?: string;              // the settings.reposRoots entry holding the most repos ("14 in ~/Projects")
  grokBinary?: BinaryInfo;         // the grok CLI (§2e, §5.3b): `path: ''` when none was found; absent only when resolving it failed
  copilotBinary?: BinaryInfo;      // the copilot CLI (§2e): `path: ''` when none was found; absent only when resolving it failed
  codexBinary?: BinaryInfo;        // the codex CLI (§2e), the same way
}

// ---- usage ----
export type WindowKey =
  | 'five_hour' | 'seven_day' | 'seven_day_opus' | 'seven_day_sonnet' | 'seven_day_overage_included' | `model:${string}`;
export interface UsageWindow { key: WindowKey; label: string; usedPct: number | null; resetsAt: number | null; }
export type UsageSource = 'live' | 'probe' | 'cache' | 'transcript';
/** `provider: 'grok'` tags a Grok account's snapshot (weekly credits as the `seven_day` window, §2e), `'codex'` a Codex account's (TF 13.11); absent = Claude. Copilot is not tagged. */
export interface UsageSnapshot extends ProviderTagged {
  accountId: AccountId; windows: UsageWindow[]; observedAt: number; source: UsageSource;
  extraUsageEnabled?: boolean; subscriptionType?: string; error?: string;
}
export interface LimitBlock {
  accountId: AccountId; kind: WindowKey | 'unknown'; scope: 'account' | 'model' | 'billing';
  resetsAt: number | null; message?: string; observedAt: number;
}
export interface LimitWarning { accountId: AccountId; kind: WindowKey | 'unknown'; usedPct: number | null; resetsAt: number | null; observedAt: number; }
export interface AccountUsageState {
  accountId: AccountId; snapshot?: UsageSnapshot; block?: LimitBlock; warning?: LimitWarning;
  probing: boolean; lastProbeError?: string; nextProbeAt?: number;
}
export interface RankedCandidate {
  accountId: AccountId; eligible: boolean; headroomPct: number | null; score: number;
  reason: string;                  // "most weekly headroom", "limited until 3:45 PM", "needs sign-in"
  availableAt?: number | null; dataAgeMs?: number;
  /** The session can move here only with a summary or a clean start (handoffModes has no full_history: a pair involving Grok, §2e). */
  summaryOnly?: true;
}

// ---- projects / conversations ----
// UI naming: "Workspace" = Project, "Session" = Conversation.
export interface Project {
  id: string; path: string;        // realpath
  name: string; addedAt: number;
  defaultAccountId?: AccountId;
  allowedAccountIds?: AccountId[]; // undefined = any account
  lastOpenedAt?: number;
}

/** A git worktree created for one conversation (GitService.addWorktree). */
export interface WorktreeInfo {
  path: string;                    // absolute; <settings.worktreesRoot>/<repoName>/<branchSlug>
  branch: string;                  // e.g. "session/availability-sync"
  baseBranch: string;              // branch/commit it was created from
  createdByApp: boolean;           // only app-created worktrees may be removed by the app
}

/**
 * git.previewRemoveWorktree: what removing a session's app-created worktree deletes. `git worktree remove` deletes ignored files
 * (build output, .env files, node_modules) without asking, so the app requires `force` whenever either list is non-empty and the
 * confirmation lists them.
 */
export interface WorktreeRemovalPreview {
  path: string; branch: string;
  changedFiles: string[];          // modified, staged and untracked paths (worktree-relative)
  ignoredFiles: string[];          // ignored paths; a wholly ignored folder is one `dir/` entry
  ignoredTruncated: boolean;       // more ignored entries than listed
}

/** The changed/ignored lists a confirmation showed, handed back with the request so main can refuse when the worktree has moved on. */
export interface ReviewedWorktreeLists {
  changedFiles: string[];
  ignoredFiles: string[];
  ignoredTruncated?: boolean;      // the reviewed ignored list ended in "…and more", so any ignored entry is covered
}

/**
 * What removing a conversation should destroy beyond the app's own record (conversations.remove). Absent, or every field absent, is the
 * old record-only behaviour: the session stops, MuxCode forgets it, and nothing on disk is touched.
 *
 * These options never travel: `conversations:remove` carries the `removeOptions` guard, so a remote caller that sends any of them is
 * refused (docs/REMOTE.md §3.3). Deleting a transcript or a worktree is decided at the Mac.
 */
export interface RemoveConversationOptions {
  /** The session's whole footprint under every managed profile: the transcripts, `file-history/<sid>/` and the rest (TF 3.1). */
  transcripts?: boolean;
  /**
   * The app-created worktree, including the uncommitted changes and ignored files the owner reviewed. A worktree MuxCode did not
   * create is never touched. There is deliberately no `worktree: true`: `expected` is the `RemoveConversationPreview.worktree` the
   * confirmation listed, and it is required for the same reason `RemoveWorktreeOptions.expected` is. Main refuses ("The worktree
   * changed since you reviewed it") when git now reports a changed or ignored path that is not in it, so a file an agent wrote after
   * the dialog was read is never deleted unseen. Pass `preview.worktree` straight through.
   */
  worktree?: { expected: ReviewedWorktreeLists };
}

/**
 * Why one thing a removal was asked to destroy is still on disk. `kind` is what lets the confirmation and the notice weigh it: only a
 * surviving `transcript` means the session can still be resumed, and `file-history` is copies of the owner's own source files, not chat.
 */
export interface RemovalObstacle {
  what: string;                    // absolute path (the worktree's path for kind 'worktree')
  reason: string;                  // one sentence, written for a person
  kind: 'transcript' | 'file-history' | 'worktree' | 'other';
}

/** What a full removal would destroy, so the dialog can name it before the owner agrees (conversations.previewRemove). Read-only. */
export interface RemoveConversationPreview {
  /**
   * Every file holding this session's conversation text that would really be deleted, oldest segment first: each segment's
   * `<sid>.jsonl` and each `<sid>.jsonl.superseded-*` beside it, which is a verbatim copy of the same transcript (TF 3.1).
   */
  transcripts: { path: string; accountAlias: string; sizeBytes: number }[];
  /** `file-history/<sid>/` directories that would be deleted: the CLI's pre-edit copies of the owner's OWN source files (TF 3.1). Named apart from the transcripts because they are the owner's code, not the conversation. */
  fileHistory: { path: string; fileCount: number }[];
  /** The rest of the per-session footprint that goes with them: the `<sid>/` sidecar, `<sid>.{desktop-released,ccr-tip,precompact,dir-sync}.json`, `<sid>.cast`, `<sid>.jsonl.compact.tmp.*`, `tasks/<sid>/`, `session-env/<sid>/`, `debug/<sid>.txt` and the tmp mirror (TF 3.1, TF 3.7). Absolute paths. */
  otherPaths: string[];
  /** The app-created worktree's removal preview (git.previewRemoveWorktree); absent when the session has none the app may remove — then it is in `blocked`. */
  worktree?: WorktreeRemovalPreview;
  /** Everything that will be left behind, each with a reason a person can read. Never silently skipped. */
  blocked: RemovalObstacle[];
}

/**
 * What `conversations.remove` really did. A removal that deleted nothing must not read as a success (DESIGN §0 R1), and `Promise<void>`
 * cannot carry that: `deleted` is every path that is actually gone and `blocked` is everything still on disk with the reason why, so
 * the notice can say which of the two happened instead of one fixed sentence.
 */
export interface RemoveConversationResult {
  /** The app's record was dropped and MuxCode has forgotten the session. Always true when `remove` resolves: a file MuxCode cannot delete must not bring a removed session back (ARCHITECTURE §5.8). */
  removed: boolean;
  /** Every path really deleted: the transcripts, `file-history/<sid>/`, the rest of the footprint, and the worktree. Empty when `remove` was called without options. */
  deleted: string[];
  /** True when the app-created worktree is gone from disk. */
  worktreeRemoved: boolean;
  /** Everything left behind, same shape and same reasons as `RemoveConversationPreview.blocked`. Empty = the removal did everything it said. */
  blocked: RemovalObstacle[];
}

/**
 * What every surface says when something is asked of an archived session. Lives here, beside `Conversation.archived`, because the Mac
 * throws it and the phone's composer says it *before* the round trip — two copies of one sentence would drift the moment one is reworded.
 */
export const ARCHIVED_MESSAGE = 'This session is archived. Restore it before using it again.';

// ---- storage: what MuxCode still holds on disk, and the way back from an archive (storage.archived / storage.scan) ----

/**
 * One archived session, for Settings › Storage › Archived (`storage.archived`). Archiving hides a session from every other list, so
 * this is the only route back to it: without it, Archive is a trapdoor that keeps every byte and shows nothing.
 *
 * Deliberately cheap: the record, its project's name, and one `stat` per segment transcript. The exact footprint — `file-history/`,
 * the sidecars, the worktree — costs a directory walk and is what `conversations.previewRemove` is for, so the delete dialog asks for
 * it and this list does not.
 */
export interface ArchivedSession {
  conversation: Conversation;
  projectName: string;
  /** The account of its newest segment, for the row's meta line; absent for a session archived before it ever ran. */
  accountAlias?: string;
  /** Sum of the segment transcripts that could be stat'd. 0 with `transcriptsGone` true means nothing of the conversation is left. */
  transcriptBytes: number;
  /** No segment transcript is on disk any more: it cannot be resumed, only forgotten. The row says so instead of showing "0 B". */
  transcriptsGone: boolean;
}

/**
 * Why nothing in MuxCode claims a Claude session on disk (`storage.scan`). Never a judgement about age: `lastModified` is shown and
 * sortable, and the review's "older than" control is a FILTER, never a criterion for what may be deleted.
 */
export type StaleReason =
  | 'no-record'      // the transcript is there and no conversation on record lists it (by path, by dev:ino or by session id)
  | 'sidecar-only';  // the transcript is already gone and the files keyed to its id are not: what the CLI's own uneven sweep left (TF 3.7)

/** One path a stale removal would unlink, weighted by the same `kind` the removal dialogs read. */
export interface StalePath {
  path: string;
  kind: 'transcript' | 'file-history' | 'other';
  dir: boolean;
  sizeBytes: number;
  fileCount?: number;
}

/** One unclaimed session, with exactly what deleting it would unlink. Read-only: `storage.scan` never changes anything. */
export interface StaleSession {
  sessionId: string;
  configDir: string | null;
  accountAlias: string;
  reason: StaleReason;
  transcriptPath?: string;         // absent for 'sidecar-only'
  cwd?: string;                    // the folder the session ran in, as the transcript recorded it
  title: string;
  firstPrompt?: string;
  lastModified: number;            // epoch ms
  sizeBytes: number;
  fileCount: number;
  paths: StalePath[];
  blocked: RemovalObstacle[];      // what would be left behind, each with a reason
  deletable: boolean;              // false when `blocked` covers everything: the row's tick is disabled with the reason
}

/**
 * What `storage.scan` found. `truncated` and `unreadable` are the point of this shape: the scanner swallows every filesystem error, so
 * an empty answer must never read as "there is nothing there".
 */
export interface StaleScan {
  scannedAt: number;               // epoch ms
  profiles: number;                // managed profiles scanned
  onDisk: number;                  // transcripts seen across them all
  claimed: number;                 // of those, how many a MuxCode record claims (an archived session is a record, so it is claimed)
  liveSkipped: number;             // held by a running Claude Code right now, so never offered
  sessions: StaleSession[];
  totalBytes: number;
  truncated: boolean;              // more unclaimed sessions than the cap: the list is the newest of them
  unreadable: { path: string; reason: string }[];
}

/**
 * The rows the owner ticked, handed back with the request for the same reason `ReviewedWorktreeLists` is. Main re-derives each row and
 * deletes ONLY paths present here (it intersects its fresh footprint with this list; it never iterates this list and unlinks), and
 * refuses the whole call when a reviewed row gained a path, became claimed by a record, or now has a live holder. There is deliberately
 * no "delete everything stale": a removal that generated its own `expected` would be comparing a list against itself.
 */
export interface ReviewedStaleSessions {
  scannedAt: number;
  sessions: { sessionId: string; configDir: string | null; paths: string[]; lastModified: number }[];
}

/** What `storage.remove` really did. Same contract as RemoveConversationResult: a removal that deleted nothing must not read as a success (DESIGN §0 R1). */
export interface RemoveStaleResult {
  deleted: string[];
  freedBytes: number;
  removedSessions: number;
  blocked: RemovalObstacle[];
}

/** How a segment was started from the previous one (DESIGN §6.3). */
export type HandoffMode = 'full_history' | 'summary' | 'clean';

export type SegmentEndReason = 'limit_5h' | 'limit_week' | 'limit_model' | 'manual' | 'auth' | 'closed';
/**
 * One run of the conversation on one account. `provider: 'grok'` marks a Grok segment and `provider: 'copilot'` a Copilot one.
 * ConversationStore holds `(provider === 'grok') === isGrokTranscriptPath(transcriptPath)` and
 * `(provider === 'copilot') === isCopilotTranscriptPath(transcriptPath)`, so the readers that go by the path and the code that goes by
 * the provider can never disagree (§2e). Absent provider is Claude, and a Claude path matches neither test.
 */
export interface Segment extends ProviderTagged {
  id: string; index: number;
  accountId: AccountId; configDir: string | null;
  /** The agent CLI's session id, Claude's, Grok's or Copilot's (the name is kept: an older build drops a segment without it). */
  claudeSessionId: string;
  /** Absolute. claude: <profile>/projects/<slug>/<sid>.jsonl · grok: <home>/sessions/…/updates.jsonl · copilot: <userData>/copilot-sessions/…/updates.jsonl (first build: <home>/muxcode-sessions/…) */
  transcriptPath: string;
  /** Grok only: the exact cwd string given to session/new; resume and load repeat it byte for byte (TF 10.4). Absolute. */
  grokCwd?: string;
  /** Copilot only: the exact cwd string given to session/new; resume repeats it. Absolute. Not grokCwd. */
  copilotCwd?: string;
  /** Codex only: the exact cwd string given to thread/start; resume repeats it. Absolute. */
  codexCwd?: string;
  startedAt: number; endedAt?: number; endReason?: SegmentEndReason;
  forkedFromSegmentId?: string;
  firstTurnCacheCreationTokens?: number;
  handoffMode?: HandoffMode;       // undefined for the first segment (and v1 data = full_history)
  /**
   * This segment began because the owner cleared the context (§5.8d), not because the account changed. It carries
   * `handoffMode: 'clean'` — the spawn is the same one, a new session id with no `--resume` — and `accountId` is the SAME as the
   * segment before it, which no handoff can produce. Kept as its own flag rather than a new `HandoffMode` value: a new value would be
   * a mode `continueOn` can never be passed, and would fall out of the no-dedupe set in `history.ts` that `'clean'` already sits in.
   */
  cleared?: true;
}

export interface Conversation {
  id: string; projectId: string; title: string;
  cwd: string;                     // worktree?.path ?? project.path
  createdAt: number; updatedAt: number;
  model?: string; permissionMode: PermissionMode;
  segments: Segment[];
  origin: 'app' | 'imported';
  archived?: boolean;             // read-only until restored; the refusal both surfaces say is ARCHIVED_MESSAGE below
  archivedAt?: number;            // epoch ms, when it was archived; cleared with `archived` by conversations.unarchive. `updatedAt` cannot stand in for it: archiving bumps that too, and so does browser.removeProfile's sweep
  initialAccountId?: AccountId;    // account picked at creation; used until the first segment exists
  worktree?: WorktreeInfo;
  titleSource?: 'auto' | 'user';   // §9.4: undefined = 'auto' (SessionManager may update the title); 'user' = renamed, never auto-titled
  effort?: EffortLevel | null;     // requested reasoning effort; undefined/null = the model's default. Clamped per model at use (shared/effort.ts)
  ultracode?: boolean;             // requested session ultracode (workflow orchestration at any effort level, independent of `effort`); persisted app-side, re-applied on every spawn. Needs an xhigh-capable model (shared/effort.ts supportsUltracode)
  chrome?: boolean;                // Claude in Chrome: every spawn passes --chrome (TF 5.13). Only true is stored; set at creation from settings.claudeInChrome
  browserProfileId?: string;       // the agent browser profile the session drives (§5.19); set at creation from settings.defaultBrowserProfileId
  computer?: boolean;              // computer control for this session (§5.21): the chat's process declares muxcode-computer. Only true is stored; set at creation from settings.computerControl && settings.computerNewSessions
  routineId?: string;              // the routine whose run created it (§5.17); set only in main (RoutineService, and the startup backfill, which gives a gone routine's runs `removed:<name>`). Listed on the Routines page's Runs tab, not in its project's groups
  /**
   * Other providers' choices (§2e): `model`, `effort`, `ultracode`, `chrome`, `browserProfileId` and `computer` above stay Claude's, so a
   * round trip through Grok or Copilot keeps the Claude model. Only set keys are stored.
   */
  agentSettings?: {
    grok?: { model?: string; effort?: EffortLevel | null };
    copilot?: { model?: string; effort?: EffortLevel | null };
    codex?: { model?: string; effort?: EffortLevel | null };
  };
}

export interface DiscoveredSession {
  configDir: string | null; accountId?: AccountId;
  sessionId: string; transcriptPath: string; cwd: string;
  title: string; firstPrompt?: string; gitBranch?: string;
  lastModified: number; sizeBytes: number; entrypoint?: string;
  linkedConversationId?: string;
}

// ---- live session ----
export type SessionPhase =
  | 'closed' | 'starting' | 'idle' | 'running' | 'requires_action' | 'limited' | 'switching' | 'error';
export interface PermissionRequest {
  requestId: string; toolName: string; displayName?: string; input: unknown; toolUseId: string;
  title?: string; description?: string; decisionReason?: string; blockedPath?: string;
  paths?: string[];                    // files the call names, each shown in full (an agent browser upload, §5.19); blockedPath joins them
  suggestions?: unknown[];
  requiresUserInteraction?: boolean;   // can_use_tool requires_user_interaction: the card IS the answer (AskUserQuestion, TF 5.5), never auto-allowed
  suppressAlwaysAllowRule?: boolean;   // can_use_tool suppress_always_allow_rule: no lasting rule. Main keeps no suggestions and refuses updatedPermissions (TF 5.5)
  defaultToNo?: boolean;               // can_use_tool default_to_no: confirmed deliberately — Deny first and the default, never allowed by one key or tap (TF 5.5)
  computer?: ComputerAccessRequest;    // MuxCode's own computer control card (§5.21): raised by the muxcode-computer server, never by the CLI; answered with one ComputerGrantSuggestion
  createdAt?: number;                  // epoch ms MuxCode received the can_use_tool request (Mission Control "waiting", oldest first); a re-sent request keeps its first stamp. Optional: older data and phones may lack it
  /** Grok: denying ends the whole turn (TF 10.5). Clients say so; a typed note is queued as the next message. Only `true` is sent. */
  denyEndsTurn?: true;
  /**
   * Grok: one of the session's subagents asked, not the session itself (`_meta['x.ai/requestingSessionId']` names another session,
   * TF 10.12). Clients label the card ("Allow Grok's subagent to use …"). Only `true` is sent.
   */
  fromSubagent?: true;
}
/** `provider: 'grok'` or `'copilot'` when the session runs on that agent: from the live tag, else the latest segment, else the account (§2e); absent = Claude. */
export interface LiveSessionState extends ProviderTagged {
  conversationId: string; phase: SessionPhase; mode: 'chat' | 'terminal';
  accountId: AccountId; pid?: number; model?: string; permissionMode: PermissionMode;
  contextTokens?: number; costUsd?: number;
  contextWindow?: number;          // resolved context-window total in tokens (get_context_usage); undefined when unknown
  autoCompactPct?: number;         // 0-100, the % at which the CLI auto-compacts (get_context_usage); undefined when unknown
  pendingPermissions: PermissionRequest[];
  limit?: LimitBlock; warning?: LimitWarning;
  scheduledResumeAt?: number;
  lastError?: string;
  mcpServers?: McpServerInfo[];    // from the running process's system/init.mcp_servers (live status)
  /** requested: the level MuxCode sent the process (clamped to its model; null = model default); applied: what the CLI reports it
   *  sends (get_settings applied.effort, after model downgrades and org caps; null = no effort parameter; absent = not known yet). */
  effort?: { requested?: EffortLevel | null; applied?: EffortLevel | null };
  /** requested: the ultracode state MuxCode sent the process (apply_flag_settings; true = on, false/absent = off); applied: what the
   *  CLI reports (get_settings; optimistically = requested when get_settings does not report ultracode). Needs an xhigh-capable model. */
  ultracode?: { requested?: boolean; applied?: boolean };
  /** a permission-mode change (a bypass respawn, or a bypass-off drop) is queued for the next idle boundary and has NOT taken effect yet. */
  permissionModePending?: boolean;
  backgroundTasks?: { running: number; total: number };   // live sub-agents/workflows/background tasks (backgroundCounts; src/shared/transcript/background.ts)
  /** messages sent while a turn was running, held by MuxCode until it ends (oldest first; an older CLI's send now leads); absent when none. */
  queuedMessages?: QueuedMessage[];
  /** Claude in Chrome for the running process (TF 5.13); absent when the session doesn't use Chrome and no change is pending. */
  chrome?: ChromeSessionState;
  /** The agent browser for the running process (§5.19): its profile and the sites approved for this session; absent without one. */
  browser?: AgentBrowserSessionState;
  /** Computer control for this session (§5.21): the grants, what Claude is doing, whether it holds the one-session lock. No pixels. */
  computer?: ComputerSessionState;
  /**
   * Grok only (grok design R1, TF 10.12): a non-default `permissions.defaultMode` in Claude's settings that Grok applies over ACP whatever
   * MuxCode sends — `~/.claude/settings.json` or `settings.local.json` (`user`), or the project's `.claude/settings{,.local}.json`
   * (`project`). Clients show it as a warning beside the mode ("Grok also follows ~/.claude's default mode: Accept edits"). An inherited
   * bypass never gets here: the launch refuses it. Absent when there is none, and always on a Claude session.
   */
  inheritedPermissionMode?: InheritedPermissionMode;
}

/** LiveSessionState.inheritedPermissionMode: the mode, and which settings it came from (the user's ~/.claude, or the project's .claude). */
export interface InheritedPermissionMode {
  mode: PermissionMode;
  source: 'user' | 'project';
}

export interface AgentBrowserSessionState {
  profileId: string;
  connected: boolean;              // the running process was started with the muxcode-browser server (false: a change waits for a restart)
  sites: string[];                 // sites the user allowed for this session ("Allow on <site> for this session")
}

/** A browser whose Claude in Chrome extension is signed in to the session's claude.ai account (list_connected_browsers, TF 5.13). */
export interface ChromeBrowser {
  deviceId: string;
  name: string;
  osPlatform?: string;
  connectedAt?: number;            // epoch ms
  isLocal?: boolean;               // the CLI's guess that it runs on this Mac (same OS name)
}

/** LiveSessionState.chrome. `status` comes from the last check (conversations.checkChrome, also run once a process with Chrome starts). */
export interface ChromeSessionState {
  launched: boolean;               // the running process was started with --chrome (false: none yet, or started without it)
  pending?: boolean;               // turning Chrome on or off waits for the running task to finish (the process restarts then)
  status?: 'checking' | 'connected' | 'not_connected' | 'unavailable';
  browsers?: ChromeBrowser[];      // status connected: the account's connected browsers
  pairedDeviceId?: string;         // the browser the account uses when several are connected (saved by select_browser)
  message?: string;                // not_connected / unavailable: why, in the CLI's words
  checkedAt?: number;              // epoch ms of the last finished check
}

/** A message waiting for the running turn to end (ARCHITECTURE §5.8 message queue). */
export interface QueuedMessage {
  id: string;            // the user frame's uuid once sent (so also the transcript item id)
  text: string;
  ts: number;            // when it was queued (epoch ms)
  interrupt?: boolean;   // send now on a CLI without it (no interrupt_send_now_v1): the running turn was interrupted for it, and it goes out alone, first
}

/** A composer attachment chip, sent as an @-mention: cwd-relative for repository files, absolute for dropped or picked files. */
export interface PromptAttachment {
  path: string;
  kind: 'file' | 'image';
}

/** A message sent from a composer, recalled with ↑ / ↓ (ARCHITECTURE §5.18 prompt history, TF 5.12). */
export interface PromptHistoryEntry {
  text: string;                        // the draft as sent (trimmed), without the attachments' @-mention line
  attachments?: PromptAttachment[];    // the chips it was sent with
  projectId: string;
  conversationId: string;
  at: number;                          // when it was sent (epoch ms)
}
export type PromptHistoryInput = Pick<PromptHistoryEntry, 'text' | 'attachments'>;

export type TerminalKind = 'shell' | 'claude';

/** What a SwitchPreview warning is about, so a screen that already shows that fact elsewhere (a banner, the org notice) can skip it. */
export type SwitchWarningKind = 'same_account' | 'disconnected' | 'limited' | 'project_policy' | 'cross_org' | 'model' | 'large_context' | 'effort';

/** The session's effort on the target: `requested` (Conversation.effort), `target` = clamped to the target's model, `lowered` when they differ. */
export interface SwitchEffort { requested: EffortLevel | null; target: EffortLevel | null; lowered: boolean }

export interface SwitchPreview {
  fromAccountId: AccountId; toAccountId: AccountId;
  crossesOrgBoundary: boolean;
  blockedByProjectPolicy: boolean;
  modelAvailable: boolean | null;  // null = unknown
  contextTokens?: number;
  configDiffs: string[];           // human-readable "what changes" lines
  targetUsage?: UsageSnapshot;
  warnings: string[];
  warningKinds?: SwitchWarningKind[];   // warningKinds[i] is the kind of warnings[i] (same length and order)
  effort?: SwitchEffort;           // the effort the session uses on the target (warning kind 'effort' when lowered)
  /** Modes the target cannot take, with the reason a disabled card shows (handoffModeUnavailableReason, §2e); recommendedMode is never one of them. */
  unavailableModes?: Partial<Record<HandoffMode, string>>;
  /** Set when the target cannot host the handoff summary's regenerate turn (a Grok target, §2e): why. */
  regenerateUnavailable?: string;
  /**
   * Set when the target runs another provider than the session (Claude ↔ Grok, §2e): what the handoff hands over goes to another company,
   * so the acknowledgement (`acknowledgeCrossOrg`) is required whatever `confirmCrossOrgSwitch` says (grok design R6).
   */
  crossesProvider?: true;
}

// ---- handoff (continue with another account; DESIGN §6.3) ----
export type ContextItemKey = 'objective' | 'conversation' | 'files' | 'working_tree' | 'decisions' | 'tasks';
export interface HandoffContextItem { key: ContextItemKey; label: string; detail: string; included: boolean }
export interface HandoffSections { project: string; objective: string; decisions: string; next: string }   // editable summary
export interface HandoffPackage {
  items: HandoffContextItem[];     // always the six keys, in ContextItemKey order
  sections: HandoffSections;
  wordCount: number;               // words in sections
  messageCount: number;            // human + assistant text messages summarised
  generatedBy: 'local' | 'claude';
  generatedAt: number;
}
export interface HandoffPreview extends SwitchPreview {
  mcpBefore: string[];             // server names on the source account (for this cwd)
  mcpAfter: string[];              // server names on the target account (for this cwd)
  recommendedMode: HandoffMode;    // recommendMode(contextTokens)
  package: HandoffPackage;         // buildHandoffPackage(), local and deterministic
}

// ---- mission control / sidebar / home ----
export type MissionStatus = 'running' | 'awaiting' | 'review' | 'idle';
export interface SessionActivity { kind: 'tool' | 'question' | 'finished' | 'error' | 'limited'; text: string; at: number }
export interface SessionSummary {
  conversation: Conversation;
  live?: LiveSessionState;
  status: MissionStatus;           // missionStatus() in src/shared/transcript/mission.ts
  accountId?: AccountId;           // latest segment's account ?? initialAccountId ?? project default
  branch?: string;                 // worktree branch, else the cwd's current branch
  activity?: SessionActivity;
  changes?: { files: number; additions: number; deletions: number };   // uncommitted changes in cwd
  backgroundTasks?: { running: number; total: number };   // running/total sub-agents & workflows (backgroundCounts; src/shared/transcript/background.ts)
  backgroundLimit?: SessionBackgroundLimit;   // a background command near or at its time limit (summaryLimit; src/shared/agents/backgroundLimit.ts)
}

/**
 * The background time limit a session summary carries (ARCHITECTURE §2 · §5.8; TF 5.8): the notice main would show above the composer
 * (`pickLimitNotice` with no window's dismissals, less a command handed to a terminal on the Mac), worded for a client that has neither
 * the task list nor the Bash calls — the phone's Inbox deck — and the verdict the phone's session notice defers to (docs/REMOTE.md
 * §7.1). Every time in it but `at` of a stop is an ESTIMATE. Optional, and read leniently (`readSummaryLimit`): an older client ignores
 * it, a newer Mac may add to it.
 */
export interface SessionBackgroundLimit {
  state: 'soon' | 'stopped' | 'several';
  /** The command's task; for several the first: the soonest to stop, else the latest stopped. */
  taskId: string;
  /** How the command is named (`limitName`): "The dev server", or the command in mono. For several, the first's. */
  name: { title: string; phrase: string; mono: boolean };
  /** The Bash call's command, when known and at most TYPE_IN_MAX_CHARS long: what the restart message names. */
  command?: string;
  /** soon, and several while one is soon: the estimated stop (epoch ms). Absent once only stops remain. */
  stopAt?: number;
  /** With stopAt: the rest of that estimate (`LimitEstimate`), for the card's time bar and its sentence. */
  startAt?: number;
  timeoutMs?: number;
  fromCall?: boolean;
  moved?: boolean;
  /** When it began to need the owner (epoch ms): the soon edge (stopAt − LIMIT_SOON_MS), or the stop itself (the task's endedAt). */
  at: number;
  /** several: every command it counts, soonest first, then the latest stopped; and how many of them already stopped. */
  taskIds?: string[];
  stoppedCount?: number;
}

export type ActivityKind =
  | 'account_switched' | 'handoff_summarised' | 'committed' | 'account_connected' | 'workspace_created'
  | 'session_created' | 'limit_hit' | 'account_disconnected' | 'routine_ran'
  // Remote control (docs/REMOTE.md §4). These three are the owner's record of what a phone was granted: pairing, arming a
  // capability and revoking all happen at the Mac, but often while the owner is not at it later on, and a toast that has gone is
  // no record at all.
  | 'device_paired' | 'device_allowed' | 'device_revoked'
  // Computer control (§5.21): one entry each time a session stops using the Mac, naming the apps and how many actions it took.
  | 'computer_used';
export interface ActivityEntry {
  id: string; ts: number;
  kind: ActivityKind;
  text: string;                    // "Switched Harbor to claude-work"
  projectId?: string; conversationId?: string; accountId?: AccountId;
}

// ---- git / files / tasks ----
export type GitFileStatus = 'M' | 'A' | 'D' | 'R' | 'C' | 'U' | '?';   // U = unmerged, ? = untracked
export interface GitFileChange {
  path: string;                    // repo-root relative, posix separators
  oldPath?: string;                // renames/copies
  status: GitFileStatus;
  staged: boolean;                 // the index differs from HEAD for it
  unstaged: boolean;               // the working tree differs from the index (untracked and conflicted files too); both for a partly staged file
  additions: number; deletions: number; binary?: boolean;
}
export interface GitStatus {
  isRepo: boolean; root?: string; branch?: string; head?: string; upstream?: string;
  ahead: number; behind: number;
  files: GitFileChange[];
  additions: number; deletions: number;   // totals over files
  error?: string;
}
export interface GitDiff { path: string; patch: string; truncated: boolean; binary: boolean }
export interface GitCommitResult {
  ok: boolean; commit?: string; summary?: string; error?: string;
  warnings?: string[];             // what git warned about on a successful commit (an embedded repository, an automatic identity, …)
}
/** git.commit options: `staged` commits exactly what is staged (no add, no paths). */
export interface GitCommitOptions { staged?: boolean }
export interface GitBranches { current?: string; local: string[] }
export interface RecentRepo { path: string; name: string; branch?: string; lastCommitSubject?: string; lastCommitAt?: number }
export interface FileEntry {
  path: string;                    // cwd-relative, posix separators
  name: string; type: 'file' | 'dir'; size?: number; ignored?: boolean;
}
export interface FilePreview {
  path: string;                    // cwd-relative
  content: string;                 // '' when binary
  truncated: boolean; binary: boolean; language?: string;
  size: number;                    // bytes on disk
}
/** A file's modification time and size: cheap to compare (files.versions). */
export interface FileStamp { mtimeMs: number; size: number }
/** A file's version on disk, which a save is checked against (files.open / files.write). */
export interface FileVersion extends FileStamp {
  hash: string;                    // sha1 hex of the bytes; '' when the file was too large to read
}
/** files.open: a file loaded into the editor (ARCHITECTURE §5.12 editing). */
export interface EditableFile {
  path: string;                    // cwd-relative
  content: string;                 // without a BOM; '' when binary or too large
  version: FileVersion;
  binary: boolean;                 // NUL bytes, or not valid UTF-8: not editable here
  tooLarge: boolean;               // over FILE_EDIT_MAX_BYTES: not editable here
  bom: boolean;                    // starts with a UTF-8 byte order mark (kept on save)
  eol: 'lf' | 'crlf';              // the file's line endings (the more common one)
  readOnly: boolean;               // no write permission
  language?: string;               // shiki id (languageForPath)
}
/** files.write options: `expected` refuses the save when the file changed on disk since (shared/files FILE_CHANGED_MESSAGE); `bom` writes one. */
export interface FileWriteOptions { expected?: FileVersion; bom?: boolean }
export interface TaskItem { id: string; content: string; activeForm?: string; status: 'pending' | 'in_progress' | 'completed' }

/**
 * Settings › Notifications (docs/ARCHITECTURE.md §5.8b). Three switches for the three things worth telling the owner about, one for
 * the dock badge, and a macOS system sound per family ("needs you" / "done"). `null` means silent; an unknown name falls back to the
 * default, so a hand-edited settings.json can never leave a family mute by accident.
 *
 * Every field is optional so an older settings.json migrates without a version bump, but `app.updateSettings` merges a
 * `notifications` patch field by field and stores the whole object, so what main reads is always complete.
 */
export interface NotificationSettings {
  approvals?: boolean;             // default true: a permission card or a question is waiting
  turns?: boolean;                 // default true: Claude stopped and the session is idle
  limits?: boolean;                // default true: a usage limit, an error, or a routine that could not start
  badge?: boolean;                 // default true: the dock badge (and the bounce that comes with it)
  needsYouSound?: string | null;   // default 'Glass' (SYSTEM_SOUNDS); null = silent
  doneSound?: string | null;       // default 'Tink' (SYSTEM_SOUNDS); null = silent
}

export interface AppSettings {
  onboardingComplete: boolean;
  claudeBinary: 'bundled' | 'system' | 'custom';
  customBinaryPath?: string;
  idlePollMinutes: number;         // default 10
  warnThresholdPct: number;        // default 85
  confirmCrossOrgSwitch: boolean;  // default true
  theme: 'system' | 'light' | 'dark';
  uiScale?: number;                // default 1: app-wide UI scale, snapped to ZOOM_STEPS (0.9-1.5, shared/zoom.ts). The window's
                                   // Chromium page-zoom factor, applied by main (ARCHITECTURE §5.10) - never a CSS transform.
  newAccountDirPrefix: string;     // default "<home>/.claude-" (absolute, resolved at use)
  defaultPermissionMode: PermissionMode;  // default 'default' (only default|acceptEdits|plan|auto are valid; see permissionModes.isDefaultableMode)
  allowBypassPermissions?: boolean;       // opt-in launch gate for bypassPermissions mode; undefined = false (off). See docs/ARCHITECTURE.md §5.3 / §5.8
  bypassConfirmed?: boolean;              // the in-app "Don't ask again" for the bypass confirmation dialog (NOT the CLI's own one-time consent)
  defaultAccountId?: AccountId;    // "All new sessions" (accounts.setDefault); undefined = first ready account
  worktreesRoot: string;           // default "<home>/.muxcode/worktrees"
  reposRoots: string[];            // default: the existing ones of ~/Projects ~/Developer ~/code ~/src
  rightPanelOpen: boolean;         // default true
  offerShellAliases: boolean;      // default true
  defaultEffort?: EffortLevel | null;   // default null = the model's default; new sessions clamp it to their model
  claudeInChrome?: boolean;        // default false: new sessions start with Claude in Chrome on (Conversation.chrome, TF 5.13)
  defaultBrowserProfileId?: string;   // new sessions drive this agent browser profile (Conversation.browserProfileId, §5.19); undefined: none
  remoteEnabled?: boolean;         // default false: the remote listener is bound only while this is on (docs/REMOTE.md §4.3, §5.1)
  remoteTailscale?: boolean;       // default false: a phone may reach the listener over Tailscale, from anywhere (docs/REMOTE.md §5.6)
  remotePort?: number;             // default REMOTE_DEFAULT_PORT (7845); the app falls back to an ephemeral port when it is taken (§2.2)
  notifications?: NotificationSettings;   // Settings › Notifications (§5.8b); every field defaulted by main/settings.ts
  agentsView?: AgentsViewKind;     // default 'graph' (undefined reads as 'graph'): the view a session's Agents tab opens with (DESIGN §6.1)
  graphMouseWheel?: GraphMouseWheel;   // default 'zoom' (undefined reads as 'zoom'): what a plain mouse-wheel notch does on the Agents graph (DESIGN §6.1)
  agentPageSnapshots?: boolean;   // default true (undefined reads as true): WebFetch monitors show MuxCode's own snapshot of the page (§5.8f, DESIGN §6.1)
  computerControl?: boolean;       // default false: Settings › Computer control's master switch "Let Claude use apps on this Mac" (§5.21)
  computerNewSessions?: boolean;   // default false: new sessions start with computer control on (Conversation.computer)
  computerSetupDone?: boolean;     // default false: the first-run setup (helper, Screen Recording, a test screenshot) was finished
  grokBinary?: 'system' | 'custom';   // default 'system' (undefined reads as 'system'): which grok runs Grok sessions (§2e)
  customGrokBinaryPath?: string;      // absolute; used when grokBinary is 'custom'
  newGrokAccountDirPrefix?: string;   // default "<home>/.grok-" (undefined: resolved at use): where Add Grok account creates a GROK_HOME
  copilotBinary?: 'system' | 'custom';   // default 'system' (undefined reads as 'system'): which copilot runs Copilot sessions (§2e)
  customCopilotBinaryPath?: string;      // absolute; used when copilotBinary is 'custom'
  newCopilotAccountDirPrefix?: string;   // default "<home>/.copilot-" (undefined: resolved at use): where Add Copilot account creates a COPILOT_HOME
  codexBinary?: 'system' | 'custom';     // default 'system': which codex runs Codex sessions (§2e)
  customCodexBinaryPath?: string;        // absolute; used when codexBinary is 'custom'
  newCodexAccountDirPrefix?: string;     // default "<home>/.codex-": where Add Codex account creates a CODEX_HOME
}

/** The Agents tab's views (DESIGN §6.1 "Agents view styles"): the phase graph, the 3D night-shift office, the plain list. */
export type AgentsViewKind = 'graph' | 'office' | 'list';

/**
 * Settings › Appearance › Mouse wheel (DESIGN §6.1 "Live graph", Zoom): with 'zoom' a plain mouse-wheel notch zooms the Agents graph
 * about the pointer; with 'scroll' it pans, as a trackpad's two-finger scroll always does. ⌘ / Ctrl + wheel and a pinch zoom either way.
 */
export type GraphMouseWheel = 'zoom' | 'scroll';

// ---- remote control (docs/REMOTE.md) ----
// These live here rather than in `packages/protocol` because both the wire contract and the desktop's own `remote` IPC group need
// them, and `@muxcode/protocol` may import `@muxcode/shared` but never the other way round. `packages/protocol` re-exports them.

/** The four capabilities a device may be granted, each armed separately at the Mac (docs/REMOTE.md §3.2). All default off. */
export type RemoteCap = 'write' | 'shell' | 'bypass' | 'rules';
export type RemoteCaps = Readonly<Record<RemoteCap, boolean>>;

/** A phone as it introduces itself in `hello`. Never a key and never a token: those are in the handshake. */
export interface RemoteDeviceInfo {
  id: string;
  name: string;
  platform: 'ios' | 'android';
  /** The phone build, e.g. "1.0.3 (42)", shown beside the device on the Mac. */
  app: string;
}

/**
 * A paired device as the Mac's renderer and the phone see it. Never a key, a token or a push ref: those stay inside the encrypted
 * registry on the Mac (docs/REMOTE.md §4.4).
 */
export interface RemoteDeviceView {
  id: string;
  name: string;
  platform: 'ios' | 'android';
  /** The phone build it last connected with. */
  app?: string;
  pairedAt: number;
  lastSeenAt?: number;
  /** A socket is open right now. "Idle" and "asleep" are read off `lastSeenAt` on screen, not stored. */
  connected: boolean;
  caps: RemoteCaps;
  /** Epoch ms at which the armed capabilities expire; the UI shows the countdown. */
  capsUntil?: number;
  notify: boolean;
  revokedAt?: number;
}

/** The pairing attempt in flight. Step 2 of the Pair-a-device dialog renders from this. */
export interface RemotePairingState {
  attemptId: string;
  expiresAt: number;
  /**
   * Set once a device has driven the pairing handshake to completion. The SAS itself is deliberately NOT here: the phone displays
   * the six digits and the owner types them at the Mac, which is what defeats confirming without looking (docs/REMOTE.md §4.1). A
   * Mac that could render them would turn this into compare-and-tap.
   */
  claim?: {
    device: RemoteDeviceInfo;
    /** The address the device connected from — what a LAN gives us in place of the relay design's observed region. */
    from?: string;
  };
}

/** What Settings › Remote renders, and what the `remote.state` event carries. */
export interface RemoteState {
  /** The master switch (`AppSettings.remoteEnabled`). Off means the socket is not bound at all. */
  enabled: boolean;
  /** The address to type on the phone, as the phone will use it: an IPv4 literal or an mDNS name. Empty while not listening. */
  host: string;
  /** The port actually bound, which may be the ephemeral fallback rather than `AppSettings.remotePort` (docs/REMOTE.md §2.2). */
  port: number;
  /** Every address the listener answers on, so the UI can offer the right one on a multi-homed Mac. */
  addresses: string[];
  /** `AppSettings.remoteTailscale`: a phone may reach this Mac over Tailscale, from anywhere (docs/REMOTE.md §5.6). */
  tailscale: boolean;
  /** This Mac's Tailscale IPv4 address, while the switch is on and the listener bound. Absent with the switch on: Tailscale is not up here. */
  tailnetAddress?: string;
  phase: 'off' | 'starting' | 'listening' | 'error';
  devices: RemoteDeviceView[];
  lastError?: string;
  pairing?: RemotePairingState;
}

/** `remote.beginPairing`'s result: the renderer draws the QR from `url` itself, so no image ever crosses IPC. */
export interface RemotePairingInvite {
  attemptId: string;
  /**
   * `muxcode://pair?v=1&h=<host>&p=<port>&s=<mac static pub>&k=<psk>`: where to connect, the Mac's *public* static key, and a psk
   * that is fresh per attempt and never persisted. No private key, no token, no session data (docs/REMOTE.md §4.1).
   */
  url: string;
  expiresAt: number;
}

export interface AppInfo {
  name: 'MuxCode'; version: string; platform: string;
  home: string; userDataDir: string; binary: BinaryInfo; settings: AppSettings;
  git?: GitInstallInfo;            // GitService.info(), cached
  grokBinary?: BinaryInfo;         // the grok CLI (§2e, §5.3b): `path: ''` when none was found; absent only when resolving it failed (or an older Mac)
  copilotBinary?: BinaryInfo;      // the copilot CLI (§2e): `path: ''` when none was found; absent only when resolving it failed (or an older Mac)
  codexBinary?: BinaryInfo;        // the codex CLI (§2e), the same way
}
