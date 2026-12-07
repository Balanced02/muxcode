// Live chat sessions: spawn, frames, permissions, limits, continueOn (docs/ARCHITECTURE.md §5.8, TF 3.5).
// v2: create (+ worktree), handoff preview/regenerate, continueOn modes, summaries, tasks, removeWorktree (§5.8, §5.16), titles (§9.4).
//
// One Live entry per conversation the app touched: its LiveSessionState, the transcript items (history from every segment's own
// transcript + live frames through the shared reducer), and at most one ClaudeProcess (§0 rule 6). Processes start lazily on send;
// every spawn first checks the app lock (shared with TerminalManager through `lock`) and every managed profile's live registry.
// The app never writes a transcript: the CLI does, in the profile of the account that runs the segment (TF 3.4, 3.5).

import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, promises as fsp, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ARCHIVED_MESSAGE } from '@shared/models';
import { CLEAR_BACKGROUND_MESSAGE, CLEAR_BUSY_MESSAGE, CLEAR_QUEUED_MESSAGE } from '@shared/slashCommands';
import type {
  Account, AccountModel, AccountUsageState, AppSettings, ArchivedSession, BinaryInfo, ChromeSessionState, Conversation, DiscoveredSession, GitStatus, HandoffMode, HandoffPackage, HandoffPreview, LimitBlock,
  LiveSessionState, McpServerInfo, PermissionMode, PermissionRequest, Project, QueuedMessage, RemovalObstacle, RemoveConversationOptions,
  RemoveConversationPreview, RemoveConversationResult, Segment,
  SessionActivity, SessionBackgroundLimit, SessionSummary, SlashCommandInfo, SwitchPreview, SwitchWarningKind, TaskItem, WorktreeRemovalPreview,
} from '@shared/models';
import type { ChatItem } from '@shared/chat';
import { NO_BASH_CALLS, indexBashCalls, limitEdges, summaryLimit } from '@shared/agents/backgroundLimit';
import {
  COMPUTER_GRANT_SUGGESTION, COMPUTER_MCP_SERVER, COMPUTER_TOOL_PREFIX, isComputerTool,
  type ComputerAccessRequest, type ComputerGrantSuggestion, type ComputerLevel, type ComputerSessionState,
} from '@shared/computer';
import { COMPUTER_DISCONNECTED_MESSAGE, COMPUTER_UNKNOWN_TOOL_MESSAGE } from '../computer/messages';
import type { EffortLevel } from '@shared/models';
import type { GetSettingsResponse, InitializeResponse } from '@shared/protocol';
import { effortForModel, isEffortLevel, switchEffort } from '@shared/effort';
import { homeDefaultModel } from '@shared/modelNames';
import type { ContinueOnOptions, CreateConversationOptions, EarlierHistory, InterruptOptions, MuxApi, MuxEvent, OpenConversationResult, RemoveWorktreeOptions, SendOptions } from '@shared/ipc';
import {
  applyFrame, CONTINUE_PROMPT, createTranscriptState, itemsFromRecords, takeRemovedIds, type ToolImageSink,
} from '@shared/transcript/reducer';
import {
  applyBackgroundFrame, applyDiskAgentMeta, backgroundCounts, backgroundTasks as materialiseBackground, createBackgroundState,
  type BackgroundTask,
} from '@shared/transcript/background';
import { notConnectedText, orgLabel, signInEndFromCli, signInLossFromText } from '@shared/accounts';
import {
  ACP_OPTION_SUGGESTION, matchingExitPlanModeSuggestions, matchingPermissionSuggestions, PERMISSION_UPDATE_MISMATCH, refuseSuppressedUpdates,
} from '@shared/permissions';
import { ASK_UNANSWERED_CAPABILITY, ASK_USER_QUESTION, sanitizeAnswers, unansweredAnnotations } from '@shared/askUserQuestion';
import { CHROME_LIST_BROWSERS_TOOL, CHROME_MCP_SERVER, CHROME_SELECT_BROWSER_TOOL, mcpResultText, parseConnectedBrowsers } from '@shared/chrome';
import {
  BROWSER_MCP_SERVER, BROWSER_SITE_SUGGESTION, BROWSER_TOOL_PREFIX, BROWSER_UPLOAD_PATHS_MESSAGE, browserActionLabel, isAgentBrowserTool,
  uploadPaths,
} from '@shared/browser';
import { McpServerSession, type McpTool, type McpToolResult } from '../browser/mcpServer';
import { deleteFootprintEntries } from './footprintDelete';
import { isPermissionMode, modeLabel } from '@shared/permissionModes';
import {
  runsOnDriver, availableHandoffMode, CODEX_NO_TERMINAL, CODEX_SESSIONS_UNAVAILABLE, codexMessageRefusal, codexSessionsUnavailable, codexSlashMenu, COPILOT_NO_TERMINAL, COPILOT_SESSIONS_UNAVAILABLE, copilotMessageRefusal, copilotSessionsUnavailable, copilotSlashMenu,
  crossProviderModelLine, featureUnavailableReason, GROK_NO_TERMINAL, GROK_SESSIONS_UNAVAILABLE, grokMessageRefusal,
  grokSessionsUnavailable, grokSlashMenu, handoffModeUnavailableReason, permissionModeUnavailableReason, PROVIDER_CAPS, providerOf,
  regenerateUnavailableReason, sessionModelSettings, type AgentProvider, type ProviderFeature, type ProviderTagged,
} from '@shared/providers';
import { denyEndsTurnNote } from '@shared/permissionRequest';
import { releaseAcpCursor } from '@shared/transcript/acp';
import { tasksFromItems } from '@shared/transcript/tasks';
import { activityFromItems, lastTurnMadeEdits, missionActivity, missionStatus } from '@shared/transcript/mission';
import { HISTORY_PAGE_ITEMS, historyWindow } from '@shared/transcript/window';
import { classifyRateLimitEvent, classifyResultFrame } from '@shared/usage/classify';
import { formatResetsIn } from '@shared/usage/format';
import { activeBlockFor, blockAppliesToModel as blockApplies, modelOffered, rankAccounts } from '@shared/usage/rank';
import { DEFAULT_CONVERSATION_TITLE, type ConversationStore, type NewSegmentInput } from './ConversationStore';
import type { AgentDriver, AgentEvent, PromptPart } from '../agent/types';
import { grokPromptBlocks } from '../grok/promptImages';
import { GrokDriver, GrokStartError, GROK_EFFORT_LEVELS, GROK_FRESH_SESSION_WAY_ON, grokYoloFor } from '../grok/GrokDriver';
import { CodexDriver, CodexStartError, codexYoloFor } from '../codex/CodexDriver';
import { codexHomeDir, codexUpdatesPath, isCodexTranscriptPath } from '../codex/paths';
import { CopilotDriver, CopilotStartError, copilotAllowAllFor } from '../copilot/CopilotDriver';
import { copilotHomeDir, copilotUpdatesPath, isCopilotTranscriptPath } from '../copilot/paths';
import { newGrokSessionId } from '../grok/ids';
import { grokAuthFileExists, grokHomeDir, grokSessionsDir, grokUpdatesPath, GROK_UPDATES_FILE } from '../grok/paths';
import type { Live, QueuedEntry } from './live';
import { readerFor } from './segmentReaders';
import type { TranscriptIndex } from './TranscriptIndex';
import { LiveLock } from './liveLock';
import { diffProfiles, globalConfigPath } from './configDiff';
import { extractTitle, readHeadTail, readJsonlRecords } from './jsonl';
import { backgroundDisk, mergeBackgroundTasks } from './backgroundDisk';
import type { TaskOutputResult } from '@shared/agents/taskOutput';
import { buildHandoffPackage, recommendMode, regenerateWithClaude, renderHandoffSummary, transcriptExcerpt } from './handoff';
import {
  contextTokensFromUsage, crossesOrgBoundary, endReasonForBlock, findTranscript, isLimitEndReason, limitItemId, limitLabel,
  loadConversationItems, orphanFootprint, profileDirFor, promptTitle, realCwd, sessionFootprint, shellQuote, switchItemId,
  TAIL_BYTES, tmpMirrorRoot, transcriptPathFor, type Footprint, type FootprintEntry,
} from './history';
import { approvalBody, limitBody, TURN_DONE_BODY, type NotifyKind, type SessionNotifications } from './notifier';
import { needsCandidateBoost, type UsageMonitor } from '../usage/UsageMonitor';
import type { GitService } from '../git/GitService';
import type { ActivityLog } from '../activity/ActivityLog';
import { ClaudeProcess, ControlRequestError } from '../claude/ClaudeProcess';
import type { CliRegistry } from '../claude/cliRegistry';
import { commandsFromList, modelsFromList } from '../claude/probe';
import { stderrForUi } from '../claude/stderrForUi';
import { settingsErrorsOf, settingsSkippedNotes } from '../claude/settingsErrors';
import { startupFailureMessage, startupFailureOf } from '../claude/startupFailure';
import { sessionArgs } from '../claude/args';
import { assertValidConfigDir, buildChildEnv } from '../env/childEnv';
import { listMcpServers, mergeLiveMcpStatus } from '../accounts/mcp';

/** Decision payload of MuxApi conversations.respondPermission. */
export type PermissionDecision = Parameters<MuxApi['conversations']['respondPermission']>[2];

export interface SessionManagerOptions {
  store: ConversationStore;
  accounts: () => Account[];
  binary: () => BinaryInfo;
  baseEnv: () => Record<string, string | undefined>;
  usage: UsageMonitor;
  index: TranscriptIndex;
  home: string;
  /** `<userData>/copilot-sessions`: where a Copilot session's updates.jsonl is kept (never in the Copilot home). */
  copilotSessionsRoot: string;
  /** `<userData>/codex-sessions`: where a Codex session's updates.jsonl is kept (never in the Codex home). */
  codexSessionsRoot: string;
  git: GitService;
  activity: ActivityLog;
  settings: () => AppSettings;                       // worktreesRoot, defaultPermissionMode, confirmCrossOrgSwitch, defaultAccountId
  now?: () => number;
  newId?: () => string;                              // uuid v4 for --session-id
  mcpServers?: (account: Account, cwd: string) => Promise<McpServerInfo[]>;   // default: accounts/mcp listMcpServers
  regenerate?: typeof regenerateWithClaude;          // injectable for tests
  /**
   * A live session's `initialize` response (account + the CLI's model list). services.ts merges it into the account like a probe
   * result, so an account whose first probe was skipped because a session was already active (TF 4.7) still gets its models.
   */
  onInitialize?: (accountId: string, init: InitializeResponse) => void;
  /**
   * The commands a session of `account` in `cwd` would list, for the "/" menu while the session has no running process (services.ts:
   * claude/projectCommands ProjectCommands.list, which includes the project's .claude/commands and skills); undefined when unknown.
   */
  projectCommands?: (account: Account, cwd: string) => Promise<SlashCommandInfo[] | undefined>;
  /** Keeps tool-result images (screenshots) and returns the URL items carry (sessions/toolImages.ts); without it images are not shown. */
  toolImages?: ToolImageSink;
  /** Deletes the cached images the given transcript paths carried (ToolImageStore.forgetFrom), just before a removal unlinks them. */
  forgetToolImages?: (paths: readonly string[]) => Promise<unknown>;
  /** The agent browser (§5.19): services.ts backs it with AgentBrowser + browserTools; without it no session gets browser tools. */
  browser?: SessionBrowserHost;
  /** Computer control (§5.21): services.ts backs it with ComputerService; without it no session gets computer tools. */
  computer?: SessionComputerHost;
  /**
   * The crash registry (§5.4, claude/cliRegistry.ts): every session CLI is recorded while it runs, and a previous run's CLI holding a
   * session is reaped before the "open in another Claude Code process" refusal. Without it, neither.
   */
  cliRegistry?: Pick<CliRegistry, 'record' | 'forget' | 'reapLeftover'>;
  /**
   * The grok CLI Grok sessions run on (§5.8 Grok sessions; services.ts `grokBinary`, AppInfo.grokBinary): undefined when none was
   * resolved at all (services: the resolve threw; the harness's default), when every Grok session path refuses with
   * GROK_SESSIONS_UNAVAILABLE; `path: ''` when none was found (its `warning` says why, and is the refusal of a start). Read at each start.
   */
  grokBinary?: () => BinaryInfo | undefined;
  /**
   * The copilot CLI Copilot sessions run on. undefined when none was resolved at all, when every Copilot session path refuses with
   * COPILOT_SESSIONS_UNAVAILABLE; `path: ''` when none was found (its `warning` says why). Read at each start.
   */
  copilotBinary?: () => BinaryInfo | undefined;
  /** The codex CLI Codex sessions run on, the same way (CODEX_SESSIONS_UNAVAILABLE when undefined). */
  codexBinary?: () => BinaryInfo | undefined;
}

/** What SessionManager needs of the agent browser (§5.19). */
export interface SessionBrowserHost {
  hasProfile(profileId: string): boolean;
  tools(): McpTool[];
  instructions: string;
  version: string;
  /** Runs a browser tool on the conversation's own tabs in the profile's Chrome; upload_file reads files only under `ctx.uploadRoots`. */
  call(conversationId: string, profileId: string, tool: string, args: Record<string, unknown>, ctx: { uploadRoots: string[] }): Promise<McpToolResult>;
  /** The site a call reads or acts on; undefined when it touches no page content. Throws for a URL that is not a web page. */
  siteFor(conversationId: string, profileId: string, tool: string, args: Record<string, unknown>): string | undefined;
  /** Closes the conversation's tabs (a profile change, archive, removal). */
  release(conversationId: string): Promise<void>;
}

/**
 * What SessionManager needs of computer control (§5.21): whether a conversation's process declares the in-process `muxcode-computer`
 * server, its tools, and the guard every call goes through. ComputerService is the one implementation.
 */
export interface SessionComputerHost {
  /** settings.computerControl && conversation.computer && the helper is included in this build. */
  declared(conversation: Conversation): boolean;
  tools(): McpTool[];
  instructions: string;
  version: string;
  call(ctx: ComputerCallContext, tool: string, args: Record<string, unknown>): Promise<McpToolResult>;
  release(conversationId: string, why: 'stop' | 'exit' | 'archive' | 'off' | 'turnEnd'): Promise<void>;
  /** onResult / idle: releases the lock (not the grants). */
  turnEnded(conversationId: string): void;
  /** The session's permission mode changed (from emitState, the one choke point): leaving bypass mode takes back bypass mode's grants. */
  permissionModeChanged?(conversationId: string, mode: PermissionMode): void;
}

/** One computer tool call, as SessionManager hands it to the host: who is asking, in which mode, and how to raise MuxCode's card. */
export interface ComputerCallContext {
  conversationId: string;
  accountId: string;
  accountAlias: string;
  sessionTitle: string;
  /** live.state.permissionMode at call time. */
  permissionMode: PermissionMode;
  toolUseId?: string;
  signal: AbortSignal;
  /** Raises the synthetic `pendingPermissions` card from the server's call path, so it works in every permission mode. */
  ask(req: ComputerAccessRequest, signal: AbortSignal): Promise<ComputerAccessAnswer>;
}

export type ComputerAccessAnswer = { granted: ComputerLevel; by: 'owner' | 'phone' } | { denied: true; message?: string } | { cancelled: true };

/** System notes when a session restarts to connect or disconnect computer control (its server is declared at start, like the browser's). */
export const COMPUTER_ON_NOTE = 'Restarting session to connect computer control';
export const COMPUTER_OFF_NOTE = 'Restarting session to disconnect computer control';
export const COMPUTER_PENDING_NOTE = 'Computer control changes when the current task finishes.';
export const COMPUTER_PENDING_BACKGROUND_NOTE = 'Computer control changes when the background work finishes.';
export { COMPUTER_DISCONNECTED_MESSAGE, COMPUTER_UNKNOWN_TOOL_MESSAGE };
/** A computer control tool call's limit: request_access may wait for the owner (the card answers NO_ANSWER at 590 s). */
const COMPUTER_TOOL_TIMEOUT_MS = 600_000;
/** An allow of a computer control card must pick exactly one of the levels it offered. */
export const computerPickMessage = (app: string): string => `Pick what Claude may do in ${app}.`;
/** A phone may only ever allow viewing (§5.21; the protocol guard refuses it first). */
export const COMPUTER_PHONE_SEE_ONLY_MESSAGE = 'Letting Claude click or type in an app is only given at your Mac.';

/** An IPC caller, for the answers that depend on who gives them (a paired phone is `remote:<deviceId>`). */
export interface PermissionAnswerOptions { owner?: string }

/** Frames are coalesced into one `session.items` event per ~30 fps while text streams; committed blocks flush at once. */
export const STREAM_FLUSH_MS = 33;
export const SUMMARIES_DEBOUNCE_MS = 500;
/** `session.background` is throttled to at most one every this many ms (≤4/s), except a task_notification flushes at once (§B). */
export const BG_THROTTLE_MS = 250;
/** summaries()'s bounded disk-background check is cached this long per session (parent-liveness can change without a dir mtime change). */
const BG_COUNTS_TTL_MS = 10_000;
/** The time-limit timer fires this long after a soon edge (§5.8 summaries), never before it: an early one would recompute the same summary. */
const LIMIT_EDGE_SLACK_MS = 50;
/** The CLI's own rejection text: the reducer recognises it as a denial (§3). */
/** Why a continueOn stopped by `stop` (archive, project removal, Stop) rejects. */
export const SWITCH_CANCELLED_MESSAGE = 'The account switch was cancelled because the session was stopped';
/** Why removing a conversation keeps a Grok segment's session dir (§5.8 Grok fences): MuxCode deletes nothing in a Grok home yet. */
export const GROK_SESSION_FILES_KEPT = 'Grok session files stay in their Grok home; MuxCode does not delete them yet.';
/** What a Grok start says when no grok binary was found (and its resolve left no warning). */
export const GROK_BINARY_MISSING = 'The grok CLI was not found on this Mac';
export const COPILOT_BINARY_MISSING = 'The copilot CLI was not found on this Mac';
/** The alert a Grok session that ends by itself mid-turn rings (§5.8b), as Claude's "Claude Code stopped unexpectedly". */
export const GROK_CRASH_ALERT = 'Grok stopped unexpectedly';
export const COPILOT_CRASH_ALERT = 'Copilot stopped unexpectedly';
export const CODEX_BINARY_MISSING = 'The codex CLI was not found on this Mac';
export const CODEX_CRASH_ALERT = 'Codex stopped unexpectedly';
/** Distinct from the bypass notes, so a model or effort restart is not treated as a bypass requeue. */
export const COPILOT_MODEL_RESTART_NOTE = 'Restarting session to use the Copilot model you picked';
export const COPILOT_EFFORT_RESTART_NOTE = 'Restarting session to use the Copilot effort you picked';
/**
 * The note when a Grok session restarts to leave Bypass (grok design §7.3): Grok's always-approve is a launch flag (`_meta.yoloMode`,
 * TF 10.7), so unlike Claude it cannot leave it live. Entering it is BYPASS_RESTART_NOTE, as for Claude.
 */
export const GROK_BYPASS_LEAVE_NOTE = 'Restarting session to turn off bypass permissions';
/**
 * The warn note when a driver leaves Bypass over running background work (§5.8 Modes): it cannot leave always-approve live, and waiting
 * for the work would keep every tool approved while the session shows Ask, so the restart goes ahead and ends that work.
 */
export const GROK_BYPASS_LEAVE_BACKGROUND_NOTE = "Grok's background work ends with this restart: leaving bypass permissions doesn't wait for it.";
/**
 * The way on a driver's transient note ends with (an overload, or a limit the credits don't confirm, R3): nothing marks the account
 * limited, so the note says what the owner can do — try again, or move the session (the switcher, ⌘⇧A on the Mac).
 */
export const AGENT_TRANSIENT_WAY_ON = 'Send it again in a moment, or continue this session on another account.';
/** The note a driver's turn that failed with no limit and no overload leaves: what the agent said (grok design §4.5). */
export const agentTurnFailedText = (agent: string, why: string): string => `${agent}'s turn failed: ${why}`;
/**
 * Whether a session launches with Claude in Chrome (`--chrome`, TF 5.13). An agent browser profile supersedes it (§5.19). Both hand the
 * model a browser, and with both it picks whichever it likes — but Claude in Chrome's is the owner's OWN Chrome, driven through its
 * extension on their own desktop, where it comes to the front: the one thing the agent browser is built not to do. The stored choice is
 * kept, so clearing the profile brings Claude in Chrome straight back.
 *
 * Chat sessions only. The Claude TUI terminal and the copied terminal command have no agent browser — it is declared in the chat's
 * `initialize` (TF 5.14) — so there Claude in Chrome is the only browser on offer, and the stored choice stands.
 */
export function claudeInChromeFor(conv: Pick<Conversation, 'chrome' | 'browserProfileId'> | undefined): boolean {
  return conv?.chrome === true && !conv.browserProfileId;
}

/** An archived session is put away: MuxCode will not start it again until it is restored (§5.8). Re-exported so main's own callers and
 *  its tests keep one import site; the sentence itself is shared with the phone (`@shared/models`). */
export { ARCHIVED_MESSAGE };
/** /clear's refusals (§5.8d), re-exported like ARCHIVED_MESSAGE: the sentences live in `@shared/slashCommands`, which the browser mock
 *  refuses with too. */
export { CLEAR_BACKGROUND_MESSAGE, CLEAR_BUSY_MESSAGE, CLEAR_QUEUED_MESSAGE };
/**
 * The system/init capability of a CLI whose `priority: "now"` moves the running tools to the background to deliver a person's message
 * (2.1.292, TF 5.4): ⌘↵ and Send now write the message with it and send no interrupt (§5.8 message queue).
 */
export const SEND_NOW_CAPABILITY = 'interrupt_send_now_v1';
/**
 * A respawn deferred behind background work runs this long after the work ended: the CLI starts a turn of its own to tell Claude a task
 * finished (its system/init comes a few ms after the last task_notification, TF 5.4), and that turn runs first.
 */
const WAKE_GRACE_MS = 1_500;
export const DENY_MESSAGE = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";
const INIT_TIMEOUT_MS = 60_000;
/** §5.8f: tool calls remembered as denied without a prompt (permissionPending), per live session. */
const DENIED_KEPT = 64;
/** Sub-agent tool calls remembered by tool_use id (agentToolUses), per process, oldest dropped first. */
const AGENT_TOOL_USES_KEPT = 256;
const CONTROL_TIMEOUT_MS = 10_000;
const CONTEXT_USAGE_TIMEOUT_MS = 3_000;
const INTERRUPT_WAIT_MS = 5_000;
const STOP_WAIT_MS = 5_000;
const DISPOSE_WAIT_MS = 2_000;
const GIT_STATUS_TTL_MS = 15_000;
/** What a session summary shows of a git status (SessionSummary.branch / changes, and `review` needs files). */
const gitCountsKey = (s: GitStatus): string => JSON.stringify([s.isRepo, s.branch ?? null, s.files.length, s.additions, s.deletions]);
/** Resume a limited session this long after its reset (the usage monitor re-probes at resetsAt + 60 s, TF 4.7). */
const RESUME_AFTER_RESET_MS = 60_000;
/** Timers never sleep longer than this: they do not run while the Mac sleeps, so wall-clock deadlines are re-checked (TF 4.7). */
const MAX_TIMER_STEP_MS = 5 * 60_000;
/** System note while a session respawns to pick up the bypass launch gate (research §Bypass: bypass cannot be entered mid-session
 *  on a process that was not launched with the flag). */
export const BYPASS_RESTART_NOTE = 'Restarting session to enable bypass permissions';
/** System note when the Settings bypass gate is turned off under a session that was running in bypass. */
export const BYPASS_OFF_NOTE = 'Bypass permissions is off in Settings; restarting this session without it';
/** System note pushed when a bypass respawn is DEFERRED behind an active turn (B2): the mode change has NOT taken effect yet. */
export const BYPASS_PENDING_NOTE = 'Bypass permissions will start when the current task finishes.';
/** System note pushed when a bypass-OFF respawn (Settings gate turned off) is DEFERRED behind an active turn (B2). */
export const BYPASS_OFF_PENDING_NOTE = 'Bypass permissions turns off when the current task finishes.';
/** The same two notes when no turn runs but background work does: a restart would end it (§5.8 respawns, TF 5.8). */
export const BYPASS_PENDING_BACKGROUND_NOTE = 'Bypass permissions will start when the background work finishes.';
export const BYPASS_OFF_PENDING_BACKGROUND_NOTE = 'Bypass permissions turns off when the background work finishes.';
/** System notes when a session restarts to turn Claude in Chrome on or off (a launch flag, TF 5.13), and when that waits for the task. */
export const CHROME_ON_NOTE = 'Restarting session to turn on Claude in Chrome';
export const CHROME_OFF_NOTE = 'Restarting session to turn off Claude in Chrome';
export const CHROME_PENDING_NOTE = 'Claude in Chrome changes when the current task finishes.';
export const CHROME_PENDING_BACKGROUND_NOTE = 'Claude in Chrome changes when the background work finishes.';
/** Why a process started with --chrome has no claude-in-chrome server (TF 5.13: a claude.ai sign-in with user:inference; org policy). */
export const CHROME_NOT_WIRED_MESSAGE = "Claude Code didn't start Claude in Chrome for this account. It needs a claude.ai sign-in, and an organization can turn it off.";
/** System notes when a session restarts to connect or disconnect the agent browser (its tools are declared at start, TF 5.14). */
export const BROWSER_ON_NOTE = 'Restarting session to connect the agent browser';
export const BROWSER_OFF_NOTE = 'Restarting session to disconnect the agent browser';
export const BROWSER_PENDING_NOTE = 'The agent browser changes when the current task finishes.';
export const BROWSER_PENDING_BACKGROUND_NOTE = 'The agent browser changes when the background work finishes.';
/** The answer to a browser tool request from a process that still has the tools after the session's profile was cleared (§5.19). */
export const BROWSER_DISCONNECTED_MESSAGE = 'The agent browser was disconnected for this session.';
/**
 * The answer to a call under MuxCode's browser prefix that is not one of MuxCode's browser tools (§5.19).
 *
 * `mcp__muxcode-browser__` is a NAME, not a proof of origin: the CLI namespaces every MCP server's tools that way, so a server the
 * project supplies could be called `muxcode-browser` too. Everything below this point treats a browser call as MuxCode's own and
 * answers it without the CLI's card, so a tool this app does not recognise must never reach that code — before this check an unknown
 * name fell through `siteFor`'s "no page content" branch and was answered `allow`, with no card shown at all.
 */
export const BROWSER_UNKNOWN_TOOL_MESSAGE = 'That is not one of MuxCode\'s agent browser tools.';
/** A browser tool call's limit (sdkMcpServerConfigs timeout; the CLI's own default is about 27 hours, TF 5.14). */
const BROWSER_TOOL_TIMEOUT_MS = 120_000;
/** list_connected_browsers opens the bridge and waits up to 10 s for an extension (TF 5.13). */
const CHROME_CHECK_TIMEOUT_MS = 30_000;
/**
 * Warn notice when ultracode cannot run on the session (get_settings `applied.ultracodeAvailable: false`, TF 5.10): it needs workflows
 * enabled AND a model that supports it, which is an xhigh-capable one (shared/effort.ts supportsUltracode).
 */
export const ULTRACODE_UNAVAILABLE_NOTE = 'Ultracode needs workflows enabled and an xhigh-capable model on this account';

type LimitItem = Extract<ChatItem, { kind: 'limit' }>;
type SwitchItem = Extract<ChatItem, { kind: 'account_switch' }>;
type UserItem = Extract<ChatItem, { kind: 'user' }>;
type NoteItem = Extract<ChatItem, { kind: 'system_note' }>;

/** The known mid-session `set_permission_mode` rejection strings (research §2/§4): match a control_response error to revert the UI. */
function isPermissionModeRejection(msg: string): boolean {
  return /cannot set permission mode/i.test(msg) || /not supported in restricted mode/i.test(msg);
}

/**
 * An ultracode-unavailable rejection (code `ultracode_unavailable`, text "ultracode is not available"): revert + warn. Kept as a lenient
 * fallback: the 2.1.280 and 2.1.284 binaries send it only from the Remote Control bridge, and over stream-json answer success and report
 * `applied.ultracodeAvailable: false` instead (TF 5.10), which syncUltracode reads first.
 */
function isUltracodeUnavailable(msg: string): boolean {
  return /ultracode is not available/i.test(msg) || /ultracode_unavailable/i.test(msg);
}

/** Text the CLI treats as a slash command (TF 5.4: never folded, merged or sent now). */
const isSlashText = (text: string): boolean => text.trimStart().startsWith('/');

/**
 * Main-thread output only a running turn produces (TF 5.4: no system/init before the first prompt, and one per turn; system/status
 * `requesting` opens each model request). Seen while MuxCode knows of no turn, it is one the CLI started by itself.
 */
function startsTurn(frame: Record<string, any>): boolean {
  if (frame.type === 'system') return frame.subtype === 'init' || (frame.subtype === 'status' && frame.status === 'requesting');
  if (frame.type === 'assistant' || frame.type === 'stream_event') return !frame.parent_tool_use_id;
  return false;
}

/** One in-process MCP server's part of `initialize` (TF 5.14). */
interface SdkServerInit {
  sdkMcpServers: string[];
  sdkMcpServerConfigs: Record<string, unknown>;
  sdkMcpServerManifests: Record<string, unknown>;
}

interface SpawnPlan {
  account: Account;
  configDir: string | null;
  cwd: string;
  args: string[];
  sessionId: string;                 // the id this process writes (locked)
  holderIds: string[];               // ids no other process may hold (§0 rule 6)
  segment?: Segment;                 // resume an existing segment
  newSegment?: NewSegmentInput;      // or record a new one once the process is up
  effort?: EffortLevel | null;       // the `--effort` in args (already clamped to the model; null = the model's default)
}

/** One segment's part of the history key (Live.historyKey): its record and its reader's statKey (what its history reads, on disk). */
function segmentKey(seg: Segment, statKey: string): string {
  return JSON.stringify([seg.id, seg.accountId, seg.transcriptPath, seg.endReason ?? null, seg.endedAt ?? null, seg.handoffMode ?? null,
    seg.firstTurnCacheCreationTokens ?? null, statKey]);
}

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
/** A renderer/wire-supplied id (agentId, runId) safe to join into a filesystem path: no separators, NUL, or `..` traversal. */
const isSafeIdSegment = (s: string): boolean =>
  s.length > 0 && s.length <= 128 && !/[/\\\0]/.test(s) && s !== '.' && s !== '..' && !s.includes('..');
/** True when `p` resolves strictly inside `base` (defence in depth after isSafeIdSegment). */
const isInsideDir = (base: string, p: string): boolean => {
  const rel = path.relative(base, p);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};
const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const ownerOf = (conversationId: string): string => `chat:${conversationId}`;

/** The text blocks of an `assistant` frame, joined (an API error's frame carries one: the CLI's message, TF 4.2). */
function assistantText(frame: Record<string, any>): string {
  const content = isObject(frame.message) ? frame.message.content : undefined;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => isObject(b) && b.type === 'text' && typeof b.text === 'string').map((b) => b.text as string).join('\n');
}

/** One path a removal may delete, with the account whose profile holds it (the confirmation groups transcripts by alias). */
type DoomedPath = FootprintEntry & { accountAlias: string };

/** What removing one conversation would touch: everything deletable, and everything that stays with the reason why. */
interface RemovalPlan { entries: DoomedPath[]; blocked: RemovalObstacle[] }

/**
 * Identity of a file for the "is this the same file?" question, which a path string cannot answer: two profiles can reach one
 * transcript through a shared or symlinked `projects/` (TF 3.7). `dev:ino` of the stat'd file (symlinks followed), the same key
 * TranscriptIndex dedupes candidates by; the realpath, then the resolved path, when the filesystem reports no inode.
 */
async function fileIdentity(p: string): Promise<{ key: string; sizeBytes: number; exists: boolean }> {
  try {
    const st = await fsp.stat(p);
    const key = st.ino ? `${st.dev}:${st.ino}` : await fsp.realpath(p).catch(() => path.resolve(p));
    return { key, sizeBytes: st.size, exists: st.isFile() };
  } catch {
    return { key: path.resolve(p), sizeBytes: 0, exists: false };
  }
}

/** The reviewed lists of RemoveWorktreeOptions.expected (renderer input): string arrays, else undefined. */
function reviewedWorktreeLists(v: unknown): { changedFiles: Set<string>; ignoredFiles: Set<string>; ignoredTruncated: boolean } | undefined {
  if (!isObject(v)) return undefined;
  const strings = (x: unknown): string[] | undefined => (Array.isArray(x) && x.every((p) => typeof p === 'string') ? x : undefined);
  const changedFiles = strings(v.changedFiles);
  const ignoredFiles = strings(v.ignoredFiles);
  if (!changedFiles || !ignoredFiles) return undefined;
  return { changedFiles: new Set(changedFiles), ignoredFiles: new Set(ignoredFiles), ignoredTruncated: v.ignoredTruncated === true };
}

/** §0 rule 1: stderr lines shown in the UI are redacted (src/main/claude/stderrForUi.ts); re-exported for existing importers. */
export { stderrForUi };

/** A usable page size (positive integer, at most 100 000), else undefined. */
function pageLimit(limit: unknown): number | undefined {
  return typeof limit === 'number' && Number.isInteger(limit) && limit >= 1 ? Math.min(limit, 100_000) : undefined;
}

/** Cheap change signature (size + mtime) of a dir for the summaries() background cache; '-' when it does not exist. */
function dirStatSig(p: string): string {
  try {
    const st = statSync(p);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return '-';
  }
}

function lastTurnOk(items: ChatItem[]): boolean {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.kind === 'turn_result') return !it.isError;
    if (it.kind === 'user') return false;
  }
  return false;
}

export class SessionManager extends EventEmitter {   // emits 'event' (MuxEvent: session.items/state, summaries.changed, notice)
  // Additional events: 'auth-failed' ({ accountId, conversationId, reason: SignInLoss }) when a session gets authentication_failed,
  // 'auth-ok' ({ accountId, conversationId }) when a turn the API answered ends on an account marked `signInLost` (§5.6), and
  // 'sign-in-ends' ({ accountId, conversationId, endsAt }) for every result that dates the account's sign-in (credential_expires_at).
  /** The app's single-writer lock (§0 rule 6). Pass this instance to TerminalManager (`lock`). */
  readonly lock = new LiveLock();
  /**
   * The notifications service (§5.8b; index.ts builds it with createNotificationService). It decides whether an event is shown at
   * all — this class only says what happened. None by default, so a headless graph is silent.
   */
  notifications?: SessionNotifications;

  private readonly o: SessionManagerOptions;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly lives = new Map<string, Live>();
  private readonly timers = new Set<NodeJS.Timeout>();
  private readonly activeAccounts = new Map<string, number>();
  /** conversationId -> the permission mode computer control last heard of (emitState tells it of each change). */
  private readonly computerModes = new Map<string, PermissionMode>();
  /** The in-process MCP servers whose manifest the CLI did not replay, already warned about (warnLiveHandshake). */
  private readonly liveHandshakes = new WeakSet<McpServerSession>();
  /** cwd -> the git status summaries() uses: `value` once it has resolved (noteGitStatus compares against it). */
  private readonly gitCache = new Map<string, { at: number; status: Promise<GitStatus | undefined>; value?: GitStatus }>();
  private readonly tailCache = new Map<string, { key: string; activity?: SessionActivity }>();
  /** conversationId -> a short-TTL cache of the bounded disk background counts for summaries() (§B). */
  private readonly bgCountsCache = new Map<string, { at: number; sig: string; counts: { running: number; total: number } | undefined }>();
  /** transcriptPath -> the importDiscovered call importing it (one conversation per Claude session, even for concurrent calls). */
  private readonly importsInFlight = new Map<string, Promise<Conversation>>();
  /** taskOutput (§B): per CLI process, the get_task_output read in flight for each task id, so a poll never stacks a second one. */
  private readonly taskOutputReads = new WeakMap<ClaudeProcess, Map<string, Promise<TaskOutputResult>>>();
  /** taskOutput (§B): CLI processes that answered get_task_output as an unknown subtype (2.1.284): never asked again. */
  private readonly taskOutputUnsupported = new WeakSet<ClaudeProcess>();
  private summariesTimer?: NodeJS.Timeout;
  /** When the last recompute started, for the leading edge, and the payload it produced, so an identical array is not sent again. */
  private lastSummariesAt = 0;
  private lastSummariesJson: string | undefined;
  /** Only the newest recompute may emit: an older in-flight summaries() resolving late would roll a phone's whole list back. */
  private summariesSeq = 0;
  /**
   * §5.8 summaries, SessionSummary.backgroundLimit: the next moment a background command's time limit changes by the clock alone (its
   * soon edge, or the end of "may stop any moment") across every session, and the timer that re-summarises then.
   */
  private limitTimer?: NodeJS.Timeout;
  private limitTimerAt?: number;
  private disposed = false;
  private disposing?: Promise<void>;

  private readonly onGitChanged = (cwd: string): void => {
    this.gitCache.delete(cwd);
    this.scheduleSummaries();
  };
  private readonly onStoreChanged = (): void => this.scheduleSummaries();
  /**
   * A conversation record changed. For a loaded session no process runs (e.g. a Claude terminal appended a segment with switchAccount,
   * or ended one on a limit), the history and idle state are brought up to date in the background, so an open chat view follows (§5.8).
   */
  private readonly onConversationChanged = (conversation?: Conversation): void => {
    this.scheduleSummaries();
    const live = conversation?.id ? this.lives.get(conversation.id) : undefined;
    if (live?.loaded && this.isIdle(live)) void this.refreshHistory(live.id);
  };

  constructor(o: SessionManagerOptions) {
    super();
    this.o = o;
    this.now = o.now ?? Date.now;
    this.newId = o.newId ?? randomUUID;
    o.git.on('changed', this.onGitChanged);
    o.store.on('conversation', this.onConversationChanged);
    o.store.on('projects', this.onStoreChanged);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // create / open / rename / import

  /**
   * conversations.create: permissionMode defaults to settings.defaultPermissionMode. With `worktree`, GitService.addWorktree
   * (root = settings.worktreesRoot, base = baseBranch ?? current branch) runs first; cwd = worktree path. Stores
   * initialAccountId = opts.accountId. Logs activity session_created. No process is spawned until the first send.
   * `internal` is for main-process callers only: RoutineService passes `{ routineId }` so the session is its run (§5.17). The IPC handler
   * passes two arguments, and nothing inside `opts` is read for it, so the renderer (or a phone) can never tag a session.
   */
  async create(projectId: string, opts: CreateConversationOptions, internal: { routineId?: string } = {}): Promise<Conversation> {
    this.assertNotDisposed();
    const project = this.o.store.getProject(projectId);
    if (!project) throw new Error(`Unknown project: ${projectId}`);
    const account = this.requireAccount(opts?.accountId);
    const createdProvider = providerOf(account);
    const grok = createdProvider === 'grok';
    if (grok) this.assertGrokSessions();   // its first send could not run without them (§5.8 Grok sessions)
    if (createdProvider === 'copilot') this.assertCopilotSessions();
    if (createdProvider === 'codex') this.assertCodexSessions();
    if (project.allowedAccountIds && !project.allowedAccountIds.includes(account.id)) {
      throw new Error(`${account.alias} is not allowed in ${project.name}`);
    }
    const settings = this.o.settings();
    const permissionMode = isPermissionMode(opts.permissionMode) ? opts.permissionMode : settings.defaultPermissionMode;
    let worktree;
    if (opts.worktree) {
      const branch = typeof opts.worktree.branch === 'string' ? opts.worktree.branch.trim() : '';
      if (!branch) throw new Error('A branch name is required for a worktree');
      const baseBranch = typeof opts.worktree.baseBranch === 'string' && opts.worktree.baseBranch.trim() ? opts.worktree.baseBranch.trim() : undefined;
      worktree = await this.o.git.addWorktree({ repo: project.path, branch, baseBranch, root: settings.worktreesRoot });
    }
    const model = typeof opts.model === 'string' && opts.model.trim() ? opts.model.trim() : undefined;
    // Effort: the explicit pick (null = the model's default), else settings.defaultEffort; clamped to what the model accepts on this account.
    const requestedEffort = opts.effort === null || isEffortLevel(opts.effort) ? opts.effort : settings.defaultEffort;
    if (grok) {
      // A Grok session's model and effort are agentSettings.grok's (§2e, grok design D20): Conversation.model, effort and ultracode stay
      // Claude's, and Claude in Chrome, the agent browser and computer control are Claude's own. Nothing chosen = the home's default.
      const grokEffort = effortForModel(requestedEffort, account.models, model ?? homeDefaultModel(account.models));
      const effort = grokEffort && GROK_EFFORT_LEVELS.includes(grokEffort) ? grokEffort : undefined;   // Grok's end at xhigh (TF 10.5)
      const conversation = this.o.store.createConversation({
        projectId, title: opts.title, permissionMode, origin: 'app', initialAccountId: account.id, worktree, routineId: internal?.routineId,
        agentSettings: { grok: { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } },
      });
      return this.created(conversation, opts, project, account);
    }
    if (createdProvider === 'copilot') {
      // A Copilot session's model and effort are agentSettings.copilot's. Conversation.model, effort, ultracode, Chrome, the agent
      // browser and computer control stay Claude's. Nothing chosen = the CLI's home default. An empty catalog does not refuse a model.
      const copilotEffort = effortForModel(requestedEffort, account.models, model ?? homeDefaultModel(account.models));
      const conversation = this.o.store.createConversation({
        projectId, title: opts.title, permissionMode, origin: 'app', initialAccountId: account.id, worktree, routineId: internal?.routineId,
        agentSettings: { copilot: { ...(model ? { model } : {}), ...(copilotEffort ? { effort: copilotEffort } : {}) } },
      });
      return this.created(conversation, opts, project, account);
    }
    if (createdProvider === 'codex') {
      // The same rule as Copilot: agentSettings.codex, nothing Claude's. Nothing chosen = the home's default.
      const codexEffort = effortForModel(requestedEffort, account.models, model ?? homeDefaultModel(account.models));
      const conversation = this.o.store.createConversation({
        projectId, title: opts.title, permissionMode, origin: 'app', initialAccountId: account.id, worktree, routineId: internal?.routineId,
        agentSettings: { codex: { ...(model ? { model } : {}), ...(codexEffort ? { effort: codexEffort } : {}) } },
      });
      return this.created(conversation, opts, project, account);
    }
    const effort = effortForModel(requestedEffort, account.models, model);
    let conversation = this.o.store.createConversation({
      projectId, title: opts.title, model, permissionMode, origin: 'app', initialAccountId: account.id, worktree, effort,
      chrome: settings.claudeInChrome === true,   // Claude in Chrome for new sessions (TF 5.13)
      // The default agent browser profile, while it exists (§5.19).
      browserProfileId: settings.defaultBrowserProfileId && this.o.browser?.hasProfile(settings.defaultBrowserProfileId) ? settings.defaultBrowserProfileId : undefined,
      // Computer control for new sessions only when it is on at all AND the owner chose "Turn on for new sessions" (§5.21); never for a
      // routine's run, which nobody is watching.
      computer: !!this.o.computer && settings.computerControl === true && settings.computerNewSessions === true && !internal?.routineId,
      routineId: internal?.routineId,
    });
    return this.created(conversation, opts, project, account);
  }

  /** create's tail, for either provider: the owner's title (§9.4), the activity entry, the summaries. */
  private created(conversation: Conversation, opts: CreateConversationOptions, project: Project, account: Account): Conversation {
    if (typeof opts.title === 'string' && opts.title.trim()) conversation = this.o.store.renameConversation(conversation.id, opts.title);
    this.o.activity.add({
      kind: 'session_created', text: `Started ${conversation.title} in ${project.name}`, projectId: project.id, conversationId: conversation.id, accountId: account.id,
    });
    this.scheduleSummaries();
    return conversation;
  }

  /**
   * conversations.open. With `limit` (a positive integer) only the newest page of items is returned (historyWindow: at most `limit`
   * items, never splitting a subagent from its tool card) plus `earlier` (what is left: count, message count, task tool calls);
   * loadEarlier returns the pages before it. Without `limit`, every item.
   */
  async open(conversationId: string, opts?: { limit?: number }): Promise<OpenConversationResult> {
    const conv = this.conv(conversationId);
    const live = this.getLive(conversationId);
    // ensureLoaded re-reads the transcripts when a terminal or another app continued the session since (segments, transcript size or
    // mtime changed) and syncs the idle state; browsing back to an unchanged session does not parse its history again.
    await this.ensureLoaded(live);
    const latest = this.o.store.latestSegment(conversationId);
    if (latest && conv.titleSource !== 'user') await this.applyAiTitle(conversationId, latest);
    const limit = pageLimit(opts?.limit);
    const result: OpenConversationResult = { conversation: this.conv(conversationId), items: [...live.tx.items], live: structuredClone(live.state) };
    if (limit === undefined) return result;
    const page = historyWindow(live.tx.items, live.tx.items.length, limit);
    result.items = page.items;
    if (page.earlier) result.earlier = page.earlier;
    return result;
  }

  /**
   * conversations.loadEarlier (additive): the page of items before `beforeItemId` (historyWindow, default HISTORY_PAGE_ITEMS) and what
   * is left before that page. Rejects when the item is no longer part of the conversation (e.g. its output was retracted): reopen.
   */
  async loadEarlier(conversationId: string, beforeItemId: string, limit?: number): Promise<{ items: ChatItem[]; earlier?: EarlierHistory }> {
    this.conv(conversationId);
    const live = this.getLive(conversationId);
    await this.ensureLoaded(live);
    const at = typeof beforeItemId === 'string' ? live.tx.items.findIndex((i) => i.id === beforeItemId) : -1;
    if (at < 0) throw new Error('This part of the conversation changed. Open the session again to load it.');
    const page = historyWindow(live.tx.items, at, pageLimit(limit) ?? HISTORY_PAGE_ITEMS);
    return page.earlier ? { items: page.items, earlier: page.earlier } : { items: page.items };
  }

  /**
   * conversations.rename (§9.4): titleSource 'user' (auto-titles never overwrite it), `rename_session` when a process is live.
   * ConversationStore emits 'conversation' (-> conversation.updated); summaries.changed follows (debounced).
   */
  async rename(conversationId: string, title: string): Promise<Conversation> {
    const conversation = this.o.store.renameConversation(conversationId, title);
    const live = this.lives.get(conversationId);
    if (live && this.claudeAlive(live)) {
      try {
        await live.proc!.request('rename_session', { title: conversation.title }, CONTROL_TIMEOUT_MS);
      } catch (e) {
        console.warn('[SessionManager] rename_session failed', errorMessage(e));
      }
    }
    this.scheduleSummaries();
    return conversation;
  }

  /**
   * conversations.importDiscovered (additive): one `imported` conversation with one segment for a transcript found by
   * TranscriptIndex.scanProject. An already linked session returns its conversation. A `custom-title` makes the title 'user' (§9.4).
   * The renderer's copy is not trusted: the project (and its app worktrees) are scanned again and the session is matched by
   * `transcriptPath`, so a forged `cwd`, `configDir` or path can never become a conversation (§4 cwd guard).
   */
  async importDiscovered(projectId: string, requested: DiscoveredSession): Promise<Conversation> {
    const key = typeof requested?.transcriptPath === 'string' ? requested.transcriptPath : '';
    const inFlight = this.importsInFlight.get(key);
    if (inFlight) {
      // The same transcript is being imported (a second window, the overview and Mission Control): one conversation per Claude session.
      const conversation = await inFlight.catch(() => undefined);
      if (conversation?.projectId === projectId && this.o.store.getConversation(conversation.id)) return this.conv(conversation.id);
    }
    const p = this.importDiscoveredOnce(projectId, requested);
    this.importsInFlight.set(key, p);
    try {
      return await p;
    } finally {
      if (this.importsInFlight.get(key) === p) this.importsInFlight.delete(key);
    }
  }

  private async importDiscoveredOnce(projectId: string, requested: DiscoveredSession): Promise<Conversation> {
    const project = this.o.store.getProject(projectId);
    if (!project) throw new Error(`Unknown project: ${projectId}`);
    const transcriptPath = typeof requested?.transcriptPath === 'string' ? requested.transcriptPath : '';
    const roots = [project.path, ...this.o.store.listConversations(projectId, { includeArchived: true }).flatMap((c) => (c.worktree ? [c.worktree.path] : []))];
    let session: DiscoveredSession | undefined;
    for (const root of new Set(roots)) {
      session = (await this.o.index.scanProject(root)).find((d) => d.transcriptPath === transcriptPath);
      if (session) break;
    }
    if (!session) throw new Error(`This session was not found in ${project.name}`);
    const linked = this.o.store.findBySessionId(session.sessionId);
    if (linked) return linked.conversation;
    // A Claude transcript belongs to a Claude account only: a Grok account's configDir null is ~/.grok, not this profile (§2e).
    const accounts = this.o.accounts().filter((a) => providerOf(a) === 'claude');
    const account = accounts.find((a) => a.id === session.accountId) ?? accounts.find((a) => a.configDir === session.configDir);
    if (!account) throw new Error('The account of this session is not connected to MuxCode');
    const { head, tail } = await readHeadTail(session.transcriptPath, 40, TAIL_BYTES);
    // Checked again after the read: another call may have linked the session meanwhile. From here to createConversation nothing awaits.
    const linkedNow = this.o.store.findBySessionId(session.sessionId);
    if (linkedNow) return linkedNow.conversation;
    if (!this.o.store.getProject(projectId)) throw new Error(`Unknown project: ${projectId}`);
    const firstTs = head.map((r) => (typeof r?.timestamp === 'string' ? Date.parse(r.timestamp) : NaN)).find(Number.isFinite);
    const customTitle = [...tail, ...head].reverse().find((r) => r?.type === 'custom-title' && typeof r.customTitle === 'string' && r.customTitle.trim());
    const title = extractTitle(head, tail) || session.title;
    const cwd = typeof session.cwd === 'string' && path.isAbsolute(session.cwd) ? session.cwd : project.path;
    const conv = this.o.store.createConversation({
      projectId, title, permissionMode: this.o.settings().defaultPermissionMode, origin: 'imported', initialAccountId: account.id, cwd,
    });
    this.o.store.appendSegment(conv.id, {
      accountId: account.id, configDir: account.configDir, claudeSessionId: session.sessionId, transcriptPath: session.transcriptPath,
      startedAt: firstTs ?? session.lastModified,
    });
    if (customTitle) this.o.store.renameConversation(conv.id, title);
    this.scheduleSummaries();
    return this.conv(conv.id);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // send / interrupt / stop / model / permissions

  /**
   * `internal` is for main-process callers only, like `create`'s: `generated` marks a prompt MuxCode wrote (the scheduled resume's
   * continuation prompt), which never carries origin human (TF 5.4). The IPC handler passes three arguments, so the renderer and a phone
   * always send the owner's own words.
   */
  async send(conversationId: string, text: string, opts: SendOptions = {}, internal: { generated?: boolean } = {}): Promise<void> {   // lazily spawns: new session => --session-id <uuid>; existing => --resume <sid> (same profile)
    if (typeof text !== 'string' || !text.trim()) throw new Error('A message is required');
    this.assertNotDisposed();
    const conv = this.assertNotArchived(conversationId);
    // A Grok session only while Grok sessions are on, and never with a command MuxCode refuses there (grok design D12): refused before
    // anything loads or queues. An image is read when the prompt is sent. Claude's checks are startForSend's, after the awaits.
    if (this.providerOfSession(conv) === 'grok') this.assertGrokMessage(text);
    else if (this.providerOfSession(conv) === 'copilot') this.assertCopilotMessage(text);
    else if (this.providerOfSession(conv) === 'codex') this.assertCodexMessage(text);
    const live = this.getLive(conversationId);
    await this.ensureLoaded(live);
    await this.waitStarting(live);
    if (live.switching) throw new Error('This session is switching accounts');
    const human = internal.generated !== true;
    // §5.8 message queue: while a turn runs the message waits for it to end. Written now it would take the CLI's default priority
    // "next", which folds it into the running turn at the next tool result (TF 5.4). Send now (⌘↵, the queue row's Send now, the phone's
    // send-now) reaches Claude at once instead. A slash command never does: the CLI never sends one now (TF 5.4), so it waits like ↵.
    if (this.agentAlive(live) && this.isTurnActive(live)) {
      const now = opts.interrupt === true && !isSlashText(text);
      if (now && this.canSendNow(live)) {
        // 2.1.292 (TF 5.4): priority "now" from a person moves the running tools to the background and delivers the message; it never
        // stops background work. No interrupt: that would stop the turn's own foreground work as well. What an interrupt held goes when
        // this turn ends, as with any send of the owner's.
        live.queueHeld = false;
        this.writeUser(live, text, { priority: 'now', human });
        return;
      }
      // An older CLI: queued ahead of the rest, then the turn is interrupted (with perTaskStopAffordance that stops the turn only, TF 5.8)
      // and the interrupted turn's end sends it.
      this.enqueue(live, text, now, !human);
      if (now && live.agent) {
        // Grok has no send now (PROVIDER_CAPS.sendNow false): the message leads the queue and the turn is cancelled (session/cancel), so
        // the cancelled turn's end sends it (grok design §7.1).
        live.agent.interrupt();
      } else if (now) {
        await live.proc!.request('interrupt', {}, CONTROL_TIMEOUT_MS).catch((e) => {
          this.notice('warn', `Couldn't interrupt the running turn (${errorMessage(e)}); the message is sent when it ends`, live.id);
        });
      }
      return;
    }
    this.checkLimit(live);
    await this.ensureProcess(live, () => this.startForSend(live));
    if (live.queue.length) {
      // Messages still held (their turn ended while nothing could be sent, e.g. the process exited) go out first, in order.
      this.enqueue(live, text, false, !human);
      this.flushQueue(live, { force: true });
      return;
    }
    this.writeUser(live, text, { human });
  }

  /** The live CLI delivers a `priority: "now"` message without an interrupt (SEND_NOW_CAPABILITY in its system/init, TF 5.4). */
  private canSendNow(live: Live): boolean {
    return this.claudeAlive(live) && live.capabilities?.includes(SEND_NOW_CAPABILITY) === true;
  }

  /** conversations.dequeue (§5.8): takes one queued message (all when `messageId` is omitted) back out and returns the texts, oldest first. */
  async dequeue(conversationId: string, messageId?: string): Promise<string[]> {
    this.conv(conversationId);
    const live = this.lives.get(conversationId);
    if (!live?.queue.length) return [];
    let taken: QueuedMessage[];
    if (messageId === undefined) {
      taken = live.queue.splice(0);
    } else {
      const at = live.queue.findIndex((m) => m.id === messageId);
      taken = at < 0 ? [] : live.queue.splice(at, 1);
    }
    if (taken.length) {
      this.syncQueueState(live);
      this.emitState(live, { summaries: false });
    }
    return taken.map((m) => m.text);
  }

  /**
   * Stops the running turn, and only the turn: every initialize declares perTaskStopAffordance, so the session's background agents and
   * workflows keep running (TF 5.8; stopBackgroundTask stops one). With no turn running it does nothing: there is nothing to stop.
   * `holdQueue` (§5.8): what is queued stays queued when the interrupted turn ends, instead of going out as the next turn — a stop from a
   * window that does not hold the session, which cannot take the queue into that window's draft first (§6 session windows).
   */
  async interrupt(conversationId: string, o: InterruptOptions = {}): Promise<void> {
    this.conv(conversationId);
    const live = this.lives.get(conversationId);
    if (!live || !this.agentAlive(live) || !this.isTurnActive(live)) return;
    live.turnNotify = false;   // the owner stopped this turn themselves: they do not need telling it stopped
    live.awaitingStart = false;   // whatever the CLI answers an interrupt with ends the turn, even before it said it started
    this.cancelComputerAsks(live, { keepKept: true });
    const held = live.queueHeld;
    // Before the request: the interrupted turn's result may come before the request's own answer.
    if (o.holdQueue === true && live.queue.length) live.queueHeld = true;
    if (live.agent) {
      // A driver cancels the turn itself (session/cancel) and answers its cards `cancelled`, withdrawing each (agent/types.ts interrupt).
      live.agent.interrupt();
    } else {
      try {
        await live.proc!.request('interrupt', {}, CONTROL_TIMEOUT_MS);
      } catch (e) {
        live.queueHeld = held;   // nothing was stopped: the queue goes when the turn ends, as it would have
        throw e;
      }
    }
    // The CLI withdraws the turn's pending asks (control_cancel_request); drop them here as well. A background agent's ask stays.
    const kept = live.state.pendingPermissions.filter((p) => live.keptAsks?.has(p.requestId));
    if (kept.length !== live.state.pendingPermissions.length) {
      live.state.pendingPermissions = kept;
      this.emitState(live);
    }
  }

  /**
   * Computer control's emergency Stop (§5.21): `stop_task` for each of the session's running background agents and workflows. An interrupt
   * no longer ends them (perTaskStopAffordance, TF 5.8), and one left running could ask for the Mac again — granted without a card in bypass
   * mode or by a standing rule. Background commands are left alone (they cannot call a tool). Never rejects.
   */
  async stopBackgroundAgents(conversationId: string): Promise<void> {
    const live = this.lives.get(conversationId);
    if (!live || !this.claudeAlive(live)) return;
    const proc = live.proc!;
    const ids = materialiseBackground(live.bg, { parentAlive: true })
      .filter((t) => (t.kind === 'agent' || t.kind === 'workflow') && !t.ambient && t.background !== false
        && (t.status === 'running' || t.status === 'queued' || t.status === 'paused'))
      .map((t) => t.id);
    await Promise.allSettled(ids.map((id) => proc.request('stop_task', { task_id: id }, CONTROL_TIMEOUT_MS)));
  }

  /**
   * Interrupts a running turn, closes stdin, waits, releases the lock. The process ends, and every background agent, workflow and command
   * with it: a CLI with background work holds after stdin closes until the SIGTERM (TF 5.8). So do continueOn, releaseForTerminal, archive
   * and remove, which stop the process the same way.
   */
  async stop(conversationId: string): Promise<void> {
    this.conv(conversationId);
    const live = this.lives.get(conversationId);
    if (!live) return;
    this.cancelScheduledResume(conversationId);   // an explicit stop also ends a pending "resume at reset"
    // A switch in flight is cancelled: continueOn checks this before it starts its target and before it records or uses one, so a
    // session archived or removed right after `stop` never runs on (or leaks a process for) the target account.
    if (live.switching) live.switchAborted = true;
    live.turnNotify = false;   // as with interrupt: a stop the owner asked for is not news
    this.cancelComputerAsks(live);
    this.cancelRespawn(live);
    await this.waitStarting(live);
    await this.stopProcess(live, true, STOP_WAIT_MS);
    // A Stop takes back the session's computer grants (a respawn, which stops the process too, keeps them: it never comes through here).
    await this.o.computer?.release(conversationId, 'stop').catch(() => undefined);
  }

  async setModel(conversationId: string, model: string): Promise<void> {
    if (typeof model !== 'string' || !model.trim()) throw new Error('A model is required');
    const value = model.trim();
    const conv = this.conv(conversationId);
    const live = this.lives.get(conversationId);
    if (this.providerOfSession(conv) === 'grok') {
      // Grok (§2e, grok design D20): agentSettings.grok's model, the Claude model kept for a later Claude segment. A running session gets
      // session/set_config_option, which persists in the home (TF 10.5): only this pick of the owner's, and only when it differs
      // (GrokDriver.setModel). A model the session (or else the account) does not offer is refused. A pick while the engine starts waits
      // for the start, as the other setters do: until its session is open the driver takes no set_config_option, and the pick it was
      // built with is the one stored before.
      if (live) await this.waitStarting(live);
      const driver = live?.agent && !live.agent.exited ? live.agent : undefined;
      const offered = driver && driver.models().length > 0 ? driver.models() : this.accountOf(conv)?.models ?? [];
      if (offered.length > 0 && !offered.some((m) => m.value === value)) throw new Error(`Grok doesn't offer ${value} on this account`);
      if (driver) await driver.setModel(value);
      this.setGrokSettings(conversationId, { model: value });
      if (live) {
        live.state.model = value;
        this.emitState(live, { summaries: false });
      }
      return;
    }
    if (this.providerOfSession(conv) === 'copilot') {
      // Copilot takes a model only as a launch flag. Store it and restart; do not call set_model or the driver's setModel.
      if (live) await this.waitStarting(live);
      const driver = live?.agent?.provider === 'copilot' && !live.agent.exited ? live.agent : undefined;
      const offered = driver && driver.models().length > 0 ? driver.models() : this.accountOf(conv)?.models ?? [];
      if (offered.length > 0 && !offered.some((m) => m.value === value)) throw new Error(`Copilot doesn't offer ${value} on this account`);
      this.setCopilotSettings(conversationId, { model: value });
      if (live) {
        live.state.model = value;
        this.emitState(live, { summaries: false });
        await this.restartCopilotIfNeeded(live);
      }
      return;
    }
    if (this.providerOfSession(conv) === 'codex') {
      // The next turn carries it (TF 13.8): stored, and the running driver told. No restart.
      if (live) await this.waitStarting(live);
      const driver = live?.agent?.provider === 'codex' && !live.agent.exited ? live.agent : undefined;
      const offered = driver && driver.models().length > 0 ? driver.models() : this.accountOf(conv)?.models ?? [];
      if (offered.length > 0 && !offered.some((m) => m.value === value)) throw new Error(`Codex doesn't offer ${value} on this account`);
      this.setCodexSettings(conversationId, { model: value });
      if (driver) await driver.setModel(value);
      if (live) {
        live.state.model = value;
        this.emitState(live, { summaries: false });
      }
      return;
    }
    if (live && this.agentAlive(live)) await live.proc!.request('set_model', { model: value }, CONTROL_TIMEOUT_MS);
    this.o.store.updateConversation(conversationId, { model: value });
    if (live) {
      live.state.model = value;
      // The CLI's applied level and ultracode are read first (the level downgrades per model, and ultracode follows the model by itself,
      // TF 5.10); then the requested effort is re-clamped to the new model and sent when that changes what the process runs, or ultracode
      // is paired when the settings file or the conversation wants it and the model can run it. A failure there leaves the model change
      // in place.
      await this.syncEffort(live, this.conv(conversationId).effort, { model: true }).catch((e) => console.warn('[SessionManager] effort after set_model failed', errorMessage(e)));
      // The context window follows the model (a [1m] model has a larger one): re-read it from a live process, else it is unknown until the
      // next turn rather than the previous model's.
      if (this.agentAlive(live)) {
        this.refreshContextWindow(live);
      } else {
        delete live.state.contextWindow;
        delete live.state.autoCompactPct;
      }
      this.emitState(live, { summaries: false });
    }
  }

  /**
   * conversations.listModels (additive; SPEC FEATURE 2): the session's selectable model catalog. A live process answers the
   * `list_models` control request and its `.models` are mapped through the probe's shared mapper (modelsFromList), so it matches
   * Account.models exactly. With no live process, or when the live CLI refuses `list_models` or answers without models, the account's
   * cached `Account.models` (from the probe / a prior live initialize) is returned — best-effort like the probe. Returns `[]` rather than
   * throwing when nothing is known.
   */
  async listModels(conversationId: string): Promise<AccountModel[]> {
    const conv = this.conv(conversationId);
    const cached = this.o.accounts().find((a) => a.id === this.accountIdFor(conv))?.models ?? [];
    const live = this.lives.get(conversationId);
    if (live?.agent && !live.agent.exited) {
      // A driver lists its session's own catalog (Grok: initialize's modelState, TF 10.5), with no request.
      const models = live.agent.models();
      return models.length ? models : cached;
    }
    if (!live || !this.agentAlive(live)) return cached;
    try {
      const r = await live.proc!.request<{ models?: unknown }>('list_models', {}, CONTROL_TIMEOUT_MS);
      const models = modelsFromList(r?.models);
      return models?.length ? models : cached;
    } catch {
      return cached;
    }
  }

  /**
   * conversations.slashCommands: what the composer's "/" menu offers — while the session's process runs, its own list (initialize.commands,
   * kept current by system/commands_changed: project commands, skills, plugins and MCP prompts); otherwise what a session of its account in
   * its folder would list (`projectCommands`: the project's commands and skills, no MCP prompts), else the last process's list, else the
   * account's list from its last probe (a neutral folder: no project commands). `[]` when none is known.
   */
  async slashCommands(conversationId: string): Promise<SlashCommandInfo[]> {
    const conv = this.conv(conversationId);
    const live = this.lives.get(conversationId);
    const copy = (list: SlashCommandInfo[]) => list.map((c) => ({ ...c, ...(c.aliases ? { aliases: [...c.aliases] } : {}) }));
    if (live?.commands && this.agentAlive(live)) return copy(live.commands);
    const account = this.o.accounts().find((a) => a.id === (live?.segment?.accountId ?? this.accountIdFor(conv)));
    const listed = account && this.o.projectCommands ? await this.o.projectCommands(account, conv.cwd).catch(() => undefined) : undefined;
    const list = listed ?? live?.commands ?? account?.slashCommands ?? [];
    // A Grok session's menu never offers a command MuxCode refuses there (grok design D12), whichever list it came from.
    const menuProvider = this.providerOfSession(conv);
    const menu = menuProvider === 'grok' ? grokSlashMenu(list) : menuProvider === 'copilot' ? copilotSlashMenu(list) : menuProvider === 'codex' ? codexSlashMenu(list) : list;
    return copy(menu);
  }

  /**
   * conversations.setEffort (additive): stores Conversation.effort (null = the model's default). A live process first gets
   * `apply_flag_settings { settings: { effortLevel } }` with the level clamped to its model (null resets it; a rejected request stores
   * nothing), then `get_settings` reads back `applied.effort` into live.effort.applied (org caps, model downgrades), and session.state
   * is emitted.
   *
   * A level never turns ultracode off (§5.8): while it is on, syncEffort sends `ultracode: true` beside the level, which a bare level that
   * moves the session's level would otherwise turn off in the CLI (TF 5.10). Conversation.ultracode is setUltracode's alone.
   */
  async setEffort(conversationId: string, effort: EffortLevel | null): Promise<void> {
    if (effort !== null && !isEffortLevel(effort)) throw new Error(`Unknown effort level: ${String(effort)}`);
    const conv = this.conv(conversationId);
    const live = this.lives.get(conversationId);
    if (this.providerOfSession(conv) === 'grok') {
      await this.setGrokEffort(conv, live, effort);
      return;
    }
    if (this.providerOfSession(conv) === 'copilot') {
      await this.setCopilotEffort(conv, live, effort);
      return;
    }
    if (this.providerOfSession(conv) === 'codex') {
      await this.setCodexEffort(conv, live, effort);
      return;
    }
    if (live) await this.syncEffort(live, effort, { force: true });
    this.o.store.updateConversation(conversationId, { effort });
    if (live) this.emitState(live, { summaries: false });
  }

  /**
   * setEffort on a Grok session (§2e, grok design D20): agentSettings.grok's effort, Conversation.effort kept for a later Claude segment.
   * A running session gets session/set_config_option `reasoning_effort`, which persists in the home (TF 10.5), only when the level differs,
   * and reads back the level it applies; a level its model does not take is refused there (GrokDriver.setEffort) and nothing is stored.
   * Grok's levels end at xhigh (TF 10.5). null (the model's default) sends nothing: Grok has no "unset". A level picked while the engine
   * starts waits for the start (setModel's rule).
   */
  private async setGrokEffort(conv: Conversation, live: Live | undefined, effort: EffortLevel | null): Promise<void> {
    if (effort !== null && !GROK_EFFORT_LEVELS.includes(effort)) throw new Error(`Grok's models have no ${effort} effort`);
    if (live) await this.waitStarting(live);
    const driver = live?.agent && !live.agent.exited ? live.agent : undefined;
    const applied = driver ? await driver.setEffort(effort) : undefined;
    this.setGrokSettings(conv.id, { effort });
    if (!live) return;
    const kept = applied !== undefined ? applied : live.state.effort?.applied;
    live.state.effort = { requested: effort, ...(kept !== undefined ? { applied: kept } : {}) };
    this.emitState(live, { summaries: false });
  }

  /**
   * setEffort on a Copilot session: agentSettings.copilot's effort. The running process is not told (the CLI only takes the flag at
   * launch); a difference restarts it. An empty catalog allows any level, including max. A catalog model that lists levels refuses the rest.
   */
  private async setCopilotEffort(conv: Conversation, live: Live | undefined, effort: EffortLevel | null): Promise<void> {
    if (live) await this.waitStarting(live);
    const driver = live?.agent?.provider === 'copilot' && !live.agent.exited ? live.agent : undefined;
    const models = driver && driver.models().length > 0 ? driver.models() : this.accountOf(conv)?.models ?? [];
    const chosen = sessionModelSettings(conv, 'copilot').model ?? homeDefaultModel(models);
    const row = chosen ? models.find((m) => m.value === chosen) : undefined;
    const levels = row?.supportedEffortLevels;
    if (effort !== null && levels && levels.length > 0 && !levels.includes(effort)) {
      throw new Error(`Copilot's ${chosen ?? 'model'} offers ${levels.join(', ')} effort, not ${effort}`);
    }
    this.setCopilotSettings(conv.id, { effort });
    if (!live) return;
    live.state.effort = { requested: effort, ...(live.state.effort?.applied !== undefined ? { applied: live.state.effort.applied } : {}) };
    this.emitState(live, { summaries: false });
    await this.restartCopilotIfNeeded(live);
  }

  /** setEffort on a Codex session: agentSettings.codex's effort, and the next turn carries it (TF 13.8). A model that lists levels refuses the rest. */
  private async setCodexEffort(conv: Conversation, live: Live | undefined, effort: EffortLevel | null): Promise<void> {
    if (live) await this.waitStarting(live);
    const driver = live?.agent?.provider === 'codex' && !live.agent.exited ? live.agent : undefined;
    const models = driver && driver.models().length > 0 ? driver.models() : this.accountOf(conv)?.models ?? [];
    const chosen = sessionModelSettings(conv, 'codex').model ?? homeDefaultModel(models);
    const levels = chosen ? models.find((m) => m.value === chosen)?.supportedEffortLevels : undefined;
    if (effort !== null && levels && levels.length > 0 && !levels.includes(effort)) {
      throw new Error(`Codex's ${chosen ?? 'model'} offers ${levels.join(', ')} effort, not ${effort}`);
    }
    this.setCodexSettings(conv.id, { effort });
    if (driver) await driver.setEffort(effort);
    if (!live) return;
    live.state.effort = { requested: effort, ...(live.state.effort?.applied !== undefined ? { applied: live.state.effort.applied } : {}) };
    this.emitState(live, { summaries: false });
  }

  /** Stores the choice, then restarts a running Copilot process when its launch flags no longer match. */
  private async restartCopilotIfNeeded(live: Live): Promise<void> {
    if (!live.agent || live.agent.provider !== 'copilot') return;
    const note = this.respawnNeeded(live);
    if (!note) {
      this.requeueRespawn(live);
      return;
    }
    if (this.respawnWaits(live)) {
      live.pendingRespawn = { note };
      this.emitState(live, { summaries: false });
      return;
    }
    await this.runRespawn(live, note);
  }

  /**
   * conversations.setUltracode (additive; mirrors setEffort): stores Conversation.ultracode (session ultracode = standing workflow
   * orchestration at the session's own effort level; re-applied on every spawn). A live process is brought in line via
   * `syncUltracode({ force })`: on is `apply_flag_settings { settings: { ultracode: true } }`, off is `{ ultracode: null }`, neither
   * touching the level (TF 5.10); a session that cannot run it (get_settings
   * `applied.ultracodeAvailable: false`, or an "ultracode is not available" rejection) reverts the stored value with a warn notice.
   * session.state is emitted.
   */
  async setUltracode(conversationId: string, on: boolean): Promise<void> {
    const conv = this.conv(conversationId);
    // Claude Code's own (§2e): a Grok session refuses it, and turning it off there changes nothing (the stored choice is Claude's).
    const ultracodeProvider = this.providerOfSession(conv);
    if (ultracodeProvider !== 'claude') {
      if (on === true) throw new Error(featureUnavailableReason('ultracode', ultracodeProvider));
      return;
    }
    const prev = conv.ultracode === true;
    const next = on === true;
    this.o.store.updateConversation(conversationId, { ultracode: next });
    const live = this.lives.get(conversationId);
    if (live) {
      try {
        // syncUltracode reverts the store itself when the session cannot run ultracode; on any OTHER (unexpected) error it rethrows,
        // so undo the optimistic store write here to keep it in step with the live process.
        await this.syncUltracode(live, next, { force: true });
      } catch (e) {
        this.o.store.updateConversation(conversationId, { ultracode: prev });
        throw e;
      }
      this.emitState(live, { summaries: false });
    }
  }

  /**
   * The in-process MCP servers for the process about to start, merged into ONE `initialize` params object (§5.8, TF 5.14): the agent
   * browser's and computer control's `sdkMcpServers`, `sdkMcpServerConfigs` and `sdkMcpServerManifests`. Undefined with neither.
   */
  private sdkServersInit(live: Live): Record<string, unknown> | undefined {
    const parts = [this.browserInit(live), this.computerInit(live)].filter((p): p is SdkServerInit => !!p);
    if (!parts.length) return undefined;
    return {
      sdkMcpServers: parts.flatMap((p) => p.sdkMcpServers),
      sdkMcpServerConfigs: Object.assign({}, ...parts.map((p) => p.sdkMcpServerConfigs)),
      sdkMcpServerManifests: Object.assign({}, ...parts.map((p) => p.sdkMcpServerManifests)),
    };
  }

  /**
   * After initialize (TF 5.14), diagnostics only: each server whose manifest 2.1.292 reports anything but 'parked' in
   * sdk_mcp_manifests_parked (an older CLI sends no such key) handshakes over mcp_message instead, which its McpServerSession answers
   * anyway — but its tools may reach the first turn late. Server names are MuxCode's own, so the log holds nothing personal.
   */
  private warnUnusedManifests(serversInit: Record<string, unknown> | undefined, init: InitializeResponse | undefined): void {
    const outcomes: unknown = init?.sdk_mcp_manifests_parked;
    const manifests = serversInit?.sdkMcpServerManifests;
    if (!isObject(outcomes) || !isObject(manifests)) return;
    for (const name of Object.keys(manifests)) {
      const outcome: unknown = outcomes[name];
      if (outcome !== undefined && outcome !== 'parked') console.warn('[SessionManager] sdk MCP manifest not used', name, outcome);
    }
  }

  /**
   * The CLI asking a server whose manifest went out to `initialize` over mcp_message (TF 5.14): the manifest was not replayed — 2.1.292
   * still reports 'parked' when its connect-time check drops one, so warnUnusedManifests cannot see it — and the server handshakes live.
   * Diagnostics only, once per process's server.
   */
  private warnLiveHandshake(server: McpServerSession, name: string, message: unknown): void {
    if (!server.manifestSent || this.liveHandshakes.has(server) || !isObject(message) || message.method !== 'initialize') return;
    this.liveHandshakes.add(server);
    console.warn('[SessionManager] sdk MCP manifest not replayed; live handshake', name);
  }

  /**
   * Computer control for the process about to start (§5.21): declared only when Settings › Computer control is on, the conversation has it
   * on and this build has the helper — never in the Claude TUI terminal or the copied command, like the agent browser. A fresh
   * McpServerSession answers its `mcp_message` requests; every call goes to the host's guard with a context that can raise MuxCode's own
   * card. Sets live.computerMcp and live.state.computer.
   */
  private computerInit(live: Live): SdkServerInit | undefined {
    const host = this.o.computer;
    const conv = this.o.store.getConversation(live.id);
    live.computerAsks ??= new Map();
    if (!host || !conv || !host.declared(conv)) {
      live.computerMcp = undefined;
      this.syncComputerState(live);
      return undefined;
    }
    live.computerMcp = new McpServerSession({
      name: COMPUTER_MCP_SERVER, version: host.version, instructions: host.instructions, tools: () => host.tools(),
      call: (tool, args, meta) => {
        const current = this.o.store.getConversation(live.id);
        if (!current?.computer) return Promise.resolve({ content: [{ type: 'text', text: COMPUTER_DISCONNECTED_MESSAGE }], isError: true });
        const accountId = live.segment?.accountId ?? live.state.accountId;
        return host.call({
          conversationId: live.id,
          accountId,
          accountAlias: this.o.accounts().find((a) => a.id === accountId)?.alias ?? accountId,
          sessionTitle: current.title,
          permissionMode: live.state.permissionMode,
          ...(meta.toolUseId ? { toolUseId: meta.toolUseId } : {}),
          signal: meta.signal,
          ask: (req, signal) => this.askComputer(live, req, meta.toolUseId, signal),
        }, tool, args);
      },
    });
    this.syncComputerState(live);
    return {
      sdkMcpServers: [COMPUTER_MCP_SERVER],
      sdkMcpServerConfigs: { [COMPUTER_MCP_SERVER]: { timeout: COMPUTER_TOOL_TIMEOUT_MS } },
      // The server's own handshake answers at MCP_MANIFEST_PROTOCOL_VERSION, the version the CLI's client asks (TF 5.14).
      sdkMcpServerManifests: { [COMPUTER_MCP_SERVER]: live.computerMcp.manifest() },
    };
  }

  /**
   * MuxCode's own computer control card (§5.21): a synthetic `pendingPermissions` entry raised from the server's call path, so it works in
   * every permission mode (the CLI never asks the host in bypass, or when its classifier or a rule allows a call). It never reaches the
   * CLI: respondPermission recognises it and resolves the waiting call. Interrupt, Stop, exit and the call's own cancellation withdraw it.
   */
  private askComputer(live: Live, req: ComputerAccessRequest, toolUseId: string | undefined, signal: AbortSignal): Promise<ComputerAccessAnswer> {
    if (signal.aborted) return Promise.resolve({ cancelled: true });
    return new Promise<ComputerAccessAnswer>((resolve) => {
      const requestId = `computer-${randomUUID()}`;
      const app = req.app.name;
      const verb = req.asked === 'see' ? 'see' : req.asked === 'click' ? 'click in' : 'type in';
      const suggestions: ComputerGrantSuggestion[] = req.options.map((level) => ({
        type: COMPUTER_GRANT_SUGGESTION, bundleId: req.app.bundleId, teamId: req.app.teamId, level, destination: 'session',
      }));
      const request: PermissionRequest = {
        requestId, toolName: `${COMPUTER_TOOL_PREFIX}request_access`, displayName: 'Computer', toolUseId: toolUseId ?? '',
        input: { app: req.app.bundleId, level: req.asked, reason: req.reason },
        // The card's own words for what Claude asked, so a request to look never reads as "control" (notifications and phones show it).
        title: req.asked === 'see' ? `Let Claude see ${app}?` : req.asked === 'click' ? `Let Claude click in ${app}?` : `Let Claude control ${app}?`,
        description: `Allow Claude to ${verb} ${app} for this session?`,
        computer: req, suggestions, createdAt: this.now(),
      };
      const finish = (answer: ComputerAccessAnswer) => {
        signal.removeEventListener('abort', onAbort);
        if (!live.computerAsks?.delete(requestId)) return;
        this.dropPending(live, requestId);
        resolve(answer);
      };
      const onAbort = () => finish({ cancelled: true });
      signal.addEventListener('abort', onAbort, { once: true });
      (live.computerAsks ??= new Map()).set(requestId, { request, resolve: finish });
      const wasWaiting = live.state.pendingPermissions.length > 0;
      live.state.pendingPermissions = [...live.state.pendingPermissions, request];
      // A call with no turn running is a background agent's (the main thread calls tools only inside a turn): kept, no phase. So is one a
      // background agent makes during a turn, known by its call's tool_use id (agentToolUses). Any other call during a turn is the turn's —
      // a foreground sub-agent's too, which ends with it — and its end and an interrupt withdraw it, as before (the CLI's own
      // notifications/cancelled for it is still unverified, TF 5.17 B7).
      this.askArrived(live, requestId, !live.turnRunning || this.backgroundAgentCall(live, toolUseId));
      this.flushItems(live);
      this.emitState(live);
      if (!wasWaiting) this.notify('approval', live.id, approvalBody(request));
    });
  }

  /**
   * The tool call is a background agent's: a sub-agent's frame named it (agentToolUses) and the agent is a background task of this
   * process (a local_agent's task id is its agent id, TF 5.8). A foreground sub-agent (`is_backgrounded:false`) is the turn's.
   */
  private backgroundAgentCall(live: Live, toolUseId: string | undefined): boolean {
    const agentId = toolUseId ? live.agentToolUses?.get(toolUseId) : undefined;
    if (!agentId) return false;
    return materialiseBackground(live.bg, { parentAlive: true }).some((t) => t.id === agentId && t.kind === 'agent' && t.background !== false);
  }

  /** Records the tool calls of a forwarded sub-agent assistant frame (`agent_id`, TF 5.8) for backgroundAgentCall. */
  private noteAgentToolUses(live: Live, frame: Record<string, any>): void {
    const agentId = frame.agent_id;
    if (typeof agentId !== 'string' || !agentId || !isObject(frame.message) || !Array.isArray(frame.message.content)) return;
    for (const block of frame.message.content) {
      if (!isObject(block) || block.type !== 'tool_use' || typeof block.id !== 'string') continue;
      const uses = (live.agentToolUses ??= new Map());
      uses.set(block.id, agentId);
      if (uses.size > AGENT_TOOL_USES_KEPT) uses.delete(uses.keys().next().value!);
    }
  }

  /** Removes one card from the session's pending list (a computer card answered or withdrawn). */
  private dropPending(live: Live, requestId: string): void {
    const before = live.state.pendingPermissions.length;
    live.state.pendingPermissions = live.state.pendingPermissions.filter((p) => p.requestId !== requestId);
    if (live.state.pendingPermissions.length === before) return;
    this.asksSettled(live);
    this.emitState(live);
  }

  /**
   * Every computer card of the session answered as cancelled (interrupt, a turn's end, the process gone). `keepKept`: a card that came with
   * no turn running is a background agent's, which neither the turn's end nor its interrupt ends (TF 5.8).
   */
  private cancelComputerAsks(live: Live, o: { keepKept?: boolean } = {}): void {
    if (!live.computerAsks?.size) return;
    for (const [requestId, { resolve }] of [...live.computerAsks]) {
      if (!o.keepKept || !live.keptAsks?.has(requestId)) resolve({ cancelled: true });
    }
  }

  /**
   * A card arrived (can_use_tool, or MuxCode's own computer card). With a CLI turn running the session waits on it (`requires_action`). A
   * background agent can ask after the turn's result (can_use_tool `agent_id`, TF 5.4): its card shows, but no turn runs, so the phase stays
   * where it was — ↵ still sends, and no Stop shows for a turn that is not there. A subagent's card is kept past the turn's end either way
   * (`keptAsks`): a background one still waits on it. A main-thread ask with no turn known is a turn the CLI started by itself.
   */
  private askArrived(live: Live, requestId: string, fromAgent: boolean): void {
    if (!live.turnRunning && !fromAgent) this.beginCliTurn(live);
    if (fromAgent || !live.turnRunning) (live.keptAsks ??= new Set()).add(requestId);
    if (!live.turnRunning) return;
    if (!live.switching && live.state.phase !== 'limited' && live.state.phase !== 'error') live.state.phase = 'requires_action';
  }

  /**
   * A card was answered or withdrawn: the phase goes back to the turn once no card is left (a kept one shown during the turn waits on the
   * owner as much as the turn's own, as askArrived said), or to idle with no turn.
   */
  private asksSettled(live: Live): void {
    const pending = new Set(live.state.pendingPermissions.map((p) => p.requestId));
    for (const id of [...(live.keptAsks ?? [])]) if (!pending.has(id)) live.keptAsks!.delete(id);
    if (live.state.phase !== 'requires_action') return;
    if (!live.turnRunning) live.state.phase = 'idle';
    else if (pending.size === 0) live.state.phase = 'running';
  }

  /** A turn ended (its result, the CLI's idle): its cards go, a subagent's and a no-turn card stay (TF 5.4). */
  private clearTurnAsks(live: Live): void {
    this.cancelComputerAsks(live, { keepKept: true });
    live.state.pendingPermissions = live.state.pendingPermissions.filter((p) => live.keptAsks?.has(p.requestId));
  }

  /** LiveSessionState.computer: what ComputerService published, and whether the running process has the server. Absent when off. */
  private syncComputerState(live: Live): void {
    const conv = this.o.store.getConversation(live.id);
    if (!this.o.computer || !conv?.computer) {
      live.state.computer = undefined;
      return;
    }
    const base: ComputerSessionState = live.computerState ?? { connected: false, grants: [], phase: 'idle', holdsLock: false, actions: 0 };
    live.state.computer = { ...base, connected: !!live.computerMcp };
  }

  /** ComputerService publishes a session's computer state (grants, phase, the action line); it rides on LiveSessionState. */
  setComputerState(conversationId: string, state: ComputerSessionState | undefined): void {
    const live = this.lives.get(conversationId);
    if (!live) return;
    live.computerState = state;
    const before = JSON.stringify(live.state.computer);
    this.syncComputerState(live);
    if (JSON.stringify(live.state.computer) !== before) this.emitState(live, { summaries: false });
  }

  /**
   * conversations.setComputer (§5.21). The choice is stored; turning it off also takes back the session's grants and frees the lock. Its
   * server is declared at start, so a running process restarts to match — at once when idle, else when the running task finishes.
   */
  async setComputer(conversationId: string, on: boolean): Promise<void> {
    const stored = this.conv(conversationId);
    const next = on === true;
    if (next) this.refuseOnGrok(stored, 'computer');   // its server is declared in Claude's initialize (§2e); off is the stored choice only
    this.o.store.updateConversation(conversationId, { computer: next || undefined });
    if (!next) await this.o.computer?.release(conversationId, 'off').catch(() => undefined);
    const live = this.lives.get(conversationId);
    if (!live) return;
    if (!next) this.cancelComputerAsks(live);
    await this.waitStarting(live);
    const host = this.o.computer;
    const conv = this.o.store.getConversation(conversationId);
    const want = !!host && !!conv && host.declared(conv);
    const computerNote = (note: string | undefined) => note === COMPUTER_ON_NOTE || note === COMPUTER_OFF_NOTE;
    if (!this.claudeAlive(live) || live.switching) {
      this.syncComputerState(live);
      this.emitState(live, { summaries: false });
      return;
    }
    this.syncComputerState(live);
    if (!!live.computerMcp === want) {
      if (computerNote(live.pendingRespawn?.note)) this.requeueRespawn(live);
      this.emitState(live, { summaries: false });
      return;
    }
    const note = want ? COMPUTER_ON_NOTE : COMPUTER_OFF_NOTE;
    if (this.respawnWaits(live)) {
      if (!live.pendingRespawn || computerNote(live.pendingRespawn.note)) live.pendingRespawn = { note };
      this.emitState(live, { summaries: false });
      const pending = this.pendingNote(live, COMPUTER_PENDING_NOTE, COMPUTER_PENDING_BACKGROUND_NOTE);
      if (pending) this.pushSystemNote(live, 'info', pending);
      return;
    }
    this.emitState(live, { summaries: false });
    await this.runRespawn(live, note);
  }

  /**
   * The agent browser for the process about to start (§5.19, TF 5.14): with a profile, `initialize` declares the in-process `muxcode-browser`
   * server with its manifest (tools listed up front, so the first turn has them) and a tool timeout, and a fresh McpServerSession answers the
   * CLI's `mcp_message` requests. Undefined params without one. Sets live.browserMcp and live.state.browser.
   */
  private browserInit(live: Live): SdkServerInit | undefined {
    const host = this.o.browser;
    const profileId = this.o.store.getConversation(live.id)?.browserProfileId;
    live.browserSites ??= new Set();
    live.browserCallSites = new Map();
    live.browserAsks = new Map();
    const connect = !!host && !!profileId && host.hasProfile(profileId);
    live.state.browser = profileId ? { profileId, connected: connect, sites: [...live.browserSites] } : undefined;
    if (!connect || !host) {
      live.browserMcp = undefined;
      return undefined;
    }
    live.browserMcp = new McpServerSession({
      name: BROWSER_MCP_SERVER, version: host.version, instructions: host.instructions, tools: () => host.tools(),
      call: async (tool, args, meta) => {
        const toolUseId = meta.toolUseId;
        const calls = live.browserCallSites;
        try {
          const current = this.o.store.getConversation(live.id)?.browserProfileId;
          if (!current || !host.hasProfile(current)) {
            return { content: [{ type: 'text', text: 'No agent browser profile is selected for this session.' }], isError: true };
          }
          if (toolUseId !== undefined && calls?.has(toolUseId)) {
            // The site is checked again as the call runs (§5.19): the CLI answers can_use_tool for parallel read-only calls before any of
            // them runs, and a select_tab, popup or redirect can move the current tab meanwhile. A site the session hasn't allowed that the
            // check didn't name is refused, so calling again asks for it. A call the CLI allowed by its own rule or mode has no record.
            let site: string | undefined;
            try {
              site = host.siteFor(live.id, current, tool, args);
            } catch {
              site = undefined;   // not a web page: the tool refuses it itself
            }
            if (site && !live.browserSites?.has(site) && site !== calls.get(toolUseId)) {
              return { content: [{ type: 'text', text: `The current tab is on ${site}, which this session hasn't allowed yet. Call the tool again to ask.` }], isError: true };
            }
          }
          return await host.call(live.id, current, tool, args, { uploadRoots: this.uploadRoots(live) });
        } finally {
          if (toolUseId !== undefined) calls?.delete(toolUseId);
        }
      },
    });
    return {
      sdkMcpServers: [BROWSER_MCP_SERVER],
      sdkMcpServerConfigs: { [BROWSER_MCP_SERVER]: { timeout: BROWSER_TOOL_TIMEOUT_MS } },
      // The server's own handshake answers at MCP_MANIFEST_PROTOCOL_VERSION, the version the CLI's client asks (TF 5.14).
      sdkMcpServerManifests: { [BROWSER_MCP_SERVER]: live.browserMcp.manifest() },
    };
  }

  /**
   * conversations.setBrowserProfile (§5.19). The profile (or none) is stored; the conversation's tabs close when it changes and the sites it
   * approved are forgotten. Connecting or disconnecting the browser restarts a running process (its tools are declared at start), at once
   * when idle or when the running task finishes; moving between two profiles needs no restart (calls go to the current profile). The same
   * choice again changes nothing, unless the running process still differs from it: then it restarts too.
   */
  async setBrowserProfile(conversationId: string, profileId: string | null): Promise<void> {
    const conv = this.conv(conversationId);
    const host = this.o.browser;
    if (profileId !== null) this.refuseOnGrok(conv, 'agentBrowser');   // declared in Claude's initialize (§2e); clearing it closes the tabs only
    if (profileId !== null && (!host || !host.hasProfile(profileId))) throw new Error('Unknown browser profile');
    const next = profileId ?? undefined;
    const same = conv.browserProfileId === next;
    if (same) {
      const running = this.lives.get(conversationId);
      if (!running || !this.claudeAlive(running) || running.switching || !!running.browserMcp === !!next) return;
    } else {
      this.o.store.updateConversation(conversationId, { browserProfileId: next });
      await host?.release(conversationId).catch(() => undefined);
    }
    const live = this.lives.get(conversationId);
    if (!live) return;
    if (!same) {
      live.browserSites = new Set();
      live.browserCallSites?.clear();
      live.browserAsks?.clear();
    }
    await this.waitStarting(live);
    const connected = !!live.browserMcp;
    const sites = [...(live.browserSites ?? [])];
    if (!this.claudeAlive(live) || live.switching) {
      live.state.browser = next ? { profileId: next, connected: false, sites } : undefined;
      this.emitState(live, { summaries: false });
      return;
    }
    live.state.browser = next ? { profileId: next, connected, sites } : undefined;
    const browserNote = (note: string | undefined) => note === BROWSER_ON_NOTE || note === BROWSER_OFF_NOTE;
    if (connected === !!next) {
      // Changed back before the restart ran: a restart another change still needs stays queued.
      if (browserNote(live.pendingRespawn?.note)) this.requeueRespawn(live);
      this.emitState(live, { summaries: false });
      return;
    }
    const note = next ? BROWSER_ON_NOTE : BROWSER_OFF_NOTE;
    if (this.respawnWaits(live)) {
      if (!live.pendingRespawn || browserNote(live.pendingRespawn.note)) live.pendingRespawn = { note };
      this.emitState(live, { summaries: false });
      const pending = this.pendingNote(live, BROWSER_PENDING_NOTE, BROWSER_PENDING_BACKGROUND_NOTE);
      if (pending) this.pushSystemNote(live, 'info', pending);
      return;
    }
    this.emitState(live, { summaries: false });
    await this.runRespawn(live, note);
  }

  /** The folders an agent browser upload may read files from (§5.19): the conversation's cwd and its project's folder. */
  private uploadRoots(live: Live): string[] {
    const conv = this.o.store.getConversation(live.id);
    const project = conv ? this.o.store.getProject(conv.projectId) : undefined;
    return [...new Set([conv?.cwd, project?.path].filter((p): p is string => typeof p === 'string' && path.isAbsolute(p)).map((p) => path.resolve(p)))];
  }

  /**
   * The note of the restart the running process needs to match the stored choices, undefined when it matches (or no process runs): the
   * agent browser (declared in initialize, TF 5.14), Claude in Chrome (a launch flag, TF 5.13), then the bypass gate flag. `mode` is a
   * permission mode about to be stored.
   *
   * The agent browser is checked FIRST because it can be the cause of the other: picking a profile also turns Claude in Chrome off
   * (`claudeInChromeFor`), and the note should name what the owner did, not its side effect. One restart applies both either way.
   */
  private respawnNeeded(live: Live, mode?: PermissionMode): string | undefined {
    const conv = this.o.store.getConversation(live.id);
    if (!conv || !this.agentAlive(live)) return undefined;
    if (live.agent) {
      // A driver restarts for its launch flags only. The agent browser, computer control and Chrome are Claude's: compared here they
      // would restart it forever. Grok restarts only when always-approve changes. Copilot also restarts when the model or effort flag differs.
      const allowBypass = this.o.settings().allowBypassPermissions === true;
      if (live.agent.provider === 'copilot') {
        const yolo = copilotAllowAllFor(mode ?? conv.permissionMode, allowBypass);
        if (yolo !== live.agent.launched.yolo) return yolo ? BYPASS_RESTART_NOTE : allowBypass ? GROK_BYPASS_LEAVE_NOTE : BYPASS_OFF_NOTE;
        const choice = sessionModelSettings(conv, 'copilot');
        if ((choice.model ?? null) !== live.agent.launchedModel) return COPILOT_MODEL_RESTART_NOTE;
        const wantEffort = choice.effort === undefined ? null : choice.effort;
        if (wantEffort !== live.agent.launchedEffort) return COPILOT_EFFORT_RESTART_NOTE;
        return undefined;
      }
      const yolo = live.agent.provider === 'codex' ? codexYoloFor(mode ?? conv.permissionMode, allowBypass) : grokYoloFor(mode ?? conv.permissionMode, allowBypass);
      if (yolo === live.agent.launched.yolo) return undefined;
      return yolo ? BYPASS_RESTART_NOTE : allowBypass ? GROK_BYPASS_LEAVE_NOTE : BYPASS_OFF_NOTE;
    }
    const host = this.o.browser;
    const browser = !!host && !!conv.browserProfileId && host.hasProfile(conv.browserProfileId);
    if (!!live.browserMcp !== browser) return browser ? BROWSER_ON_NOTE : BROWSER_OFF_NOTE;
    const computer = !!this.o.computer && this.o.computer.declared(conv);
    if (!!live.computerMcp !== computer) return computer ? COMPUTER_ON_NOTE : COMPUTER_OFF_NOTE;
    // What the process SHOULD have launched with, not the stored choice: with an agent profile the two differ on purpose, and comparing
    // against the stored one would restart a process that is already right, forever.
    const chrome = claudeInChromeFor(conv);
    if ((live.state.chrome?.launched === true) !== chrome) return chrome ? CHROME_ON_NOTE : CHROME_OFF_NOTE;
    const bypass = (mode ?? conv.permissionMode) === 'bypassPermissions' && this.o.settings().allowBypassPermissions === true;
    return bypass && !live.spawnedWithBypassFlag ? BYPASS_RESTART_NOTE : undefined;
  }

  /** A change was undone before its queued restart ran: the restart stays queued (with the note of what still differs) or is dropped. */
  private requeueRespawn(live: Live, mode?: PermissionMode): void {
    const note = this.respawnNeeded(live, mode);
    live.pendingRespawn = note ? { note } : undefined;
  }

  /** Closes the conversation's agent browser tabs (archive, removal). */
  async releaseBrowser(conversationId: string): Promise<void> {
    await this.o.browser?.release(conversationId).catch(() => undefined);
    const live = this.lives.get(conversationId);
    if (live?.browserSites?.size) {
      live.browserSites.clear();
      if (live.state.browser) live.state.browser = { ...live.state.browser, sites: [] };
      this.emitState(live, { summaries: false });
    }
  }

  /** Whether spawns of this session pass --chrome (the stored choice, re-read so a toggle during a start counts). */
  private chromeFor(live: Live): boolean {
    return claudeInChromeFor(this.o.store.getConversation(live.id));
  }

  /**
   * conversations.setChrome (TF 5.13). Claude in Chrome is a launch flag: the choice is stored, and a running process that was started
   * the other way restarts (resuming the session) at once when idle, or when the running task finishes. Turning it back before that
   * cancels a restart queued only for Chrome.
   */
  async setChrome(conversationId: string, on: boolean): Promise<void> {
    const conv = this.conv(conversationId);
    if (on === true) this.refuseOnGrok(conv, 'chrome');   // a `claude` launch flag (TF 5.13, §2e); off is the stored choice only
    this.o.store.updateConversation(conversationId, { chrome: on === true });
    // What the process should launch with, which is not always what was just stored: an agent browser profile supersedes it.
    const next = claudeInChromeFor(this.o.store.getConversation(conversationId));
    const live = this.lives.get(conversationId);
    if (!live) return;
    await this.waitStarting(live);
    // No process, or a switch owns the next one: the next spawn reads the stored choice.
    if (!this.claudeAlive(live) || live.switching) {
      this.emitState(live, { summaries: false });
      return;
    }
    const launched = live.state.chrome?.launched === true;
    const chromeNote = (note: string | undefined) => note === CHROME_ON_NOTE || note === CHROME_OFF_NOTE;
    if (launched === next) {
      if (chromeNote(live.pendingRespawn?.note)) this.requeueRespawn(live);   // a restart another change still needs stays queued
      if (live.state.chrome?.pending) live.state.chrome = { ...live.state.chrome, pending: undefined };
      this.emitState(live, { summaries: false });
      return;
    }
    const note = next ? CHROME_ON_NOTE : CHROME_OFF_NOTE;
    if (this.respawnWaits(live)) {
      // A queued restart (a bypass change) already restarts with the stored choice; otherwise queue one for the idle boundary.
      if (!live.pendingRespawn || chromeNote(live.pendingRespawn.note)) live.pendingRespawn = { note };
      live.state.chrome = { ...(live.state.chrome ?? { launched }), pending: true };
      this.emitState(live, { summaries: false });
      const pending = this.pendingNote(live, CHROME_PENDING_NOTE, CHROME_PENDING_BACKGROUND_NOTE);
      if (pending) this.pushSystemNote(live, 'info', pending);
      return;
    }
    await this.runRespawn(live, note);
  }

  /**
   * conversations.checkChrome (TF 5.13): asks the running process which of the account's browsers are connected (`mcp_call`
   * list_connected_browsers, no model turn) and keeps the answer in LiveSessionState.chrome. Undefined when no process runs with Chrome.
   */
  async checkChrome(conversationId: string): Promise<ChromeSessionState | undefined> {
    this.conv(conversationId);
    const live = this.lives.get(conversationId);
    if (!live) return undefined;
    await this.waitStarting(live);
    const proc = live.proc;
    if (!proc || !this.claudeAlive(live) || !live.state.chrome?.launched) return live.state.chrome ? structuredClone(live.state.chrome) : undefined;
    live.state.chrome = { ...live.state.chrome, status: 'checking' };
    this.emitState(live, { summaries: false });
    let next: ChromeSessionState;
    try {
      const res = await proc.request('mcp_call', { tool: CHROME_LIST_BROWSERS_TOOL, arguments: {} }, CHROME_CHECK_TIMEOUT_MS);
      const { browsers, message } = parseConnectedBrowsers(res);
      next = { launched: true, status: browsers.length > 0 ? 'connected' : 'not_connected', browsers, checkedAt: this.now() };
      if (message && browsers.length === 0) next.message = message;
      const paired = browsers.length > 1 ? await this.pairedChromeDevice(live) : undefined;
      if (paired && browsers.some((b) => b.deviceId === paired)) next.pairedDeviceId = paired;
    } catch (e) {
      next = { launched: true, status: 'unavailable', message: errorMessage(e), checkedAt: this.now() };
    }
    if (live.proc !== proc) return live.state.chrome ? structuredClone(live.state.chrome) : undefined;   // restarted meanwhile
    live.state.chrome = { ...next, ...(live.state.chrome?.pending ? { pending: true } : {}) };
    this.emitState(live, { summaries: false });
    return structuredClone(live.state.chrome);
  }

  /** conversations.selectChromeBrowser (TF 5.13): `mcp_call` select_browser (the CLI saves it for the account), then checks again. */
  async selectChromeBrowser(conversationId: string, deviceId: string): Promise<ChromeSessionState | undefined> {
    if (typeof deviceId !== 'string' || !deviceId.trim()) throw new Error('A browser is required');
    this.conv(conversationId);
    const live = this.lives.get(conversationId);
    if (!live || !live.proc || !this.claudeAlive(live) || !live.state.chrome?.launched) throw new Error('Claude in Chrome is not running in this session');
    const res = await live.proc.request('mcp_call', { tool: CHROME_SELECT_BROWSER_TOOL, arguments: { deviceId } }, CHROME_CHECK_TIMEOUT_MS);
    if (isObject(res) && res.isError === true) throw new Error(mcpResultText(res) || "Couldn't select that browser");
    return this.checkChrome(conversationId);
  }

  /** The browser the session's account picked earlier (`chromeExtension.pairedDeviceId` in its global config; not a secret). */
  private async pairedChromeDevice(live: Live): Promise<string | undefined> {
    const configDir = live.segment?.configDir ?? this.o.accounts().find((a) => a.id === live.state.accountId)?.configDir;
    if (configDir === undefined) return undefined;
    try {
      const raw = JSON.parse(await fsp.readFile(await globalConfigPath(configDir, this.o.home), 'utf8')) as unknown;
      const ext = isObject(raw) && isObject(raw.chromeExtension) ? raw.chromeExtension : undefined;
      return ext && typeof ext.pairedDeviceId === 'string' && ext.pairedDeviceId ? ext.pairedDeviceId : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * conversations.setPermissionMode (docs/ARCHITECTURE.md §5.8, research §2/§Bypass). Every mode is stored on the conversation so a
   * resume/continueOn/terminal starts in it. Bypass is gated: it is refused unless the Settings opt-in is on, and entering it on a
   * process that was not launched with the gate flag respawns at the next idle boundary WITH the flag (never mid-turn). Other modes
   * switch live via `set_permission_mode`, reverting to the last-confirmed mode on a known control_response rejection.
   */
  async setPermissionMode(conversationId: string, mode: PermissionMode): Promise<void> {
    if (!isPermissionMode(mode)) throw new Error(`Unknown permission mode: ${String(mode)}`);
    const conv = this.conv(conversationId);
    const live = this.lives.get(conversationId);
    const prevMode = conv.permissionMode;

    // (a) Bypass requested but the Settings opt-in is off: refuse, touch no process (§0 rule 4; research §Bypass — the gate is a launch flag).
    if (mode === 'bypassPermissions' && this.o.settings().allowBypassPermissions !== true) {
      throw new Error("Enable ‘Allow bypass permissions’ in Settings › Permissions first");
    }
    // A Grok session takes Ask and Bypass only (§2e, TF 10.7): the other four are refused with the reason the mode menu shows.
    const modeProvider = this.providerOfSession(conv);
    const grok = modeProvider === 'grok';
    const copilot = modeProvider === 'copilot' || modeProvider === 'codex';
    const unavailable = grok || copilot ? permissionModeUnavailableReason(mode, modeProvider) : undefined;
    if (unavailable) throw new Error(unavailable);

    // Coalesce behind an in-flight spawn (like stop/continueOn): a mode change during the first send's init window must not tear down
    // the half-initialised process and drop the user's first message.
    if (live) await this.waitStarting(live);

    // A switch owns the next process: only persist. continueOn's spawn (spawnPermissionMode) starts the target in this mode with the
    // gate flag when bypass, so nothing here may set-mode or respawn the process being torn down.
    if (live?.switching) {
      this.o.store.updateConversation(conversationId, { permissionMode: mode });
      live.state.permissionMode = mode;
      this.emitState(live, { summaries: false });
      return;
    }

    if (grok || copilot) {
      // Always-approve is a launch flag (Grok: `_meta.yoloMode`, TF 10.7; Copilot: `--allow-all`): Ask ↔ Bypass restarts the engine
      // with the other one at the next idle boundary (respawnNeeded), never mid-turn, never over background work. Stored either way.
      this.o.store.updateConversation(conversationId, { permissionMode: mode });
      if (!live) return;
      live.state.permissionMode = mode;
      this.emitState(live, { summaries: false });
      if (!live.agent) return;   // no engine: the next start launches with the stored mode
      const note = this.respawnNeeded(live, mode);
      if (note !== BYPASS_RESTART_NOTE && note !== GROK_BYPASS_LEAVE_NOTE) {
        // Changed back before a queued restart ran: it stays only if something else still differs.
        if (live.pendingRespawn?.note === BYPASS_RESTART_NOTE || live.pendingRespawn?.note === GROK_BYPASS_LEAVE_NOTE) {
          this.requeueRespawn(live, mode);
          this.clearPermissionModePending(live);
        }
        return;
      }
      const entering = note === BYPASS_RESTART_NOTE;
      // Leaving waits for a running turn only, never for background work (leavesAlwaysApprove).
      const pending = entering
        ? this.pendingNote(live, BYPASS_PENDING_NOTE, BYPASS_PENDING_BACKGROUND_NOTE)
        : this.pendingNote(live, BYPASS_OFF_PENDING_NOTE, undefined);
      if (pending) {
        live.pendingRespawn = { note };
        live.state.permissionModePending = true;
        this.emitState(live, { summaries: false });
        this.pushSystemNote(live, 'info', pending);
        return;
      }
      await this.runRespawn(live, note);
      return;
    }

    // (b) Bypass allowed, but the live process was not launched with the gate flag: it cannot enter bypass mid-session (research §2).
    //     Persist the mode and respawn WITH the flag at the next idle boundary; if a turn is running, defer (never mid-turn), and while
    //     background work runs too (the restart would end it, TF 5.8).
    if (mode === 'bypassPermissions' && live && this.agentAlive(live) && !live.spawnedWithBypassFlag) {
      this.o.store.updateConversation(conversationId, { permissionMode: mode });
      live.state.permissionMode = mode;
      this.emitState(live, { summaries: false });
      const pending = this.pendingNote(live, BYPASS_PENDING_NOTE, BYPASS_PENDING_BACKGROUND_NOTE);
      if (pending) {
        live.pendingRespawn = { note: BYPASS_RESTART_NOTE };   // picked up by maybeRunPendingRespawn at the idle boundary
        // B2: the bypass respawn is queued, not live yet — flag it (the ModeChip shows a pending affordance) and say so in the transcript.
        live.state.permissionModePending = true;
        this.emitState(live, { summaries: false });
        this.pushSystemNote(live, 'info', pending);
        return;
      }
      await this.runRespawn(live, BYPASS_RESTART_NOTE);
      return;
    }

    // The user abandoned a queued bypass switch by picking another mode: cancel the deferred bypass-ENABLE respawn so it does not fire
    // spuriously at the next idle boundary (a needless restart with a false "enable bypass" note) and clear the stale pending chip. A
    // genuine bypass-OFF drop respawn (BYPASS_OFF_NOTE) is left alone, and so is a restart a Chrome or browser change still needs.
    if (live && mode !== 'bypassPermissions' && live.pendingRespawn?.note === BYPASS_RESTART_NOTE) {
      this.requeueRespawn(live, mode);
      this.clearPermissionModePending(live);
    }

    // (c) Other modes, and bypass on a process already launched with the flag: switch the running process live + persist, with a revert
    //     on a known rejection. Without a live process only the stored mode changes (the next spawn passes it + the gate flag when bypass).
    if (live && this.agentAlive(live)) {
      await this.setModeLive(conversationId, live, mode, prevMode);
      return;
    }
    this.o.store.updateConversation(conversationId, { permissionMode: mode });
    if (live) {
      live.state.permissionMode = mode;
      this.emitState(live, { summaries: false });
    }
  }

  /**
   * Sends `set_permission_mode` to the running process after optimistically storing the mode (so the header updates at once). On a
   * control_response error whose text is a known permission-mode rejection (research §2/§4) the stored + live mode revert to
   * `prevMode` and the CLI message surfaces as a `warn` notice (with a terminal-consent remediation for the bypass case); any other
   * failure reverts and rethrows.
   */
  private async setModeLive(conversationId: string, live: Live, mode: PermissionMode, prevMode: PermissionMode): Promise<void> {
    this.o.store.updateConversation(conversationId, { permissionMode: mode });
    live.state.permissionMode = mode;
    this.emitState(live, { summaries: false });
    try {
      await live.proc!.request('set_permission_mode', { mode }, CONTROL_TIMEOUT_MS);
    } catch (e) {
      this.o.store.updateConversation(conversationId, { permissionMode: prevMode });
      live.state.permissionMode = prevMode;
      this.emitState(live, { summaries: false });
      const msg = errorMessage(e);
      if (e instanceof ControlRequestError && e.kind === 'error' && isPermissionModeRejection(msg)) {
        const remediation = mode === 'bypassPermissions' && /not launched with --dangerously-skip-permissions/i.test(msg)
          ? ' — run `claude --dangerously-skip-permissions` once in a terminal to accept the disclaimer'
          : '';
        this.notice('warn', `${msg}${remediation}`, conversationId);
        return;
      }
      throw e;
    }
  }

  /** A turn is in progress (a live `set_permission_mode` or respawn must wait for the idle boundary — never mid-turn). */
  private isTurnActive(live: Live): boolean {
    return live.turnRunning || live.state.phase === 'running' || live.state.phase === 'requires_action';
  }

  /**
   * Background work runs in the process (§B, TF 5.8): an agent, a workflow or a background command still running, queued or paused. It
   * is no turn — ↵ sends and Stop stops nothing of it — but the process ending ends all of it, so a respawn waits for it and /clear refuses.
   */
  private hasRunningBackground(live: Live): boolean {
    // A driver's work is its own count (Grok's background_tasks, TF 10.9; grok design R8): Claude's reducer never sees it.
    return this.agentAlive(live) && (live.agent ? (live.state.backgroundTasks?.running ?? 0) > 0
      : backgroundCounts(materialiseBackground(live.bg, { parentAlive: true })).running > 0);
  }

  /**
   * A queued respawn has to wait: a turn runs, the session is limited or in error, or background work runs that the restart would end —
   * except a driver's restart out of always-approve (leavesAlwaysApprove), which never waits for background work.
   */
  private respawnWaits(live: Live, note: string | undefined = live.pendingRespawn?.note): boolean {
    return this.isTurnActive(live) || live.state.phase === 'limited' || live.state.phase === 'error'
      || (!this.leavesAlwaysApprove(live, note) && this.hasRunningBackground(live));
  }

  /**
   * The restart takes a driver out of always-approve (§5.8 Modes, §0 rule 4): Grok cannot leave it live (a launch flag, TF 10.7), so while
   * the restart waited every tool — the owner's next message's, a turn Grok starts by itself — would run unasked under an Ask chip. It waits
   * for the running turn only; the background work ends with the restart (GROK_BYPASS_LEAVE_BACKGROUND_NOTE). Claude leaves bypass live.
   */
  private leavesAlwaysApprove(live: Live, note: string | undefined): boolean {
    return !!live.agent && live.agent.launched.yolo && (note === BYPASS_OFF_NOTE || note === GROK_BYPASS_LEAVE_NOTE);
  }

  /**
   * The note a deferred respawn leaves in the transcript: the task's while a turn runs, the background work's when only that holds it (none
   * when background work does not hold this restart).
   */
  private pendingNote(live: Live, turnNote: string, backgroundNote: string | undefined): string | undefined {
    if (this.isTurnActive(live)) return turnNote;
    return backgroundNote !== undefined && this.hasRunningBackground(live) ? backgroundNote : undefined;
  }

  /**
   * Called after settings change (wire from index.ts `onSettingsChanged`): a live session still running in bypass while the Settings
   * gate is now off drops to Ask at once, live, and respawns without the gate flag at the next idle boundary (research §Bypass /
   * managed-policy fallback).
   */
  applySettingsChanged(): void {
    if (this.disposed || this.o.settings().allowBypassPermissions === true) return;
    for (const live of this.lives.values()) {
      if (!this.agentAlive(live)) continue;
      if (this.o.store.getConversation(live.id)?.permissionMode !== 'bypassPermissions') continue;
      this.o.store.updateConversation(live.id, { permissionMode: 'default' });
      live.state.permissionMode = 'default';
      this.emitState(live, { summaries: false });
      if (live.agent) {
        // A driver leaves always-approve by the restart alone (a launch flag, TF 10.7): while it waits for the turn, the pending chip and a
        // note say so. It never waits for background work (leavesAlwaysApprove): the restart ends it.
        const pending = this.pendingNote(live, BYPASS_OFF_PENDING_NOTE, undefined);
        if (pending) {
          live.state.permissionModePending = true;
          this.emitState(live, { summaries: false });
          this.pushSystemNote(live, 'info', pending);
        }
      } else {
        this.leaveBypassLive(live);
      }
      this.requestRespawn(live, BYPASS_OFF_NOTE);
    }
  }

  /**
   * Bypass turned off in Settings: the running process leaves it now with `set_permission_mode` (leaving needs no launch flag; setModeLive
   * does the same mid-turn). The restart that drops the gate flag can wait for hours behind background work (respawnWaits), and every turn
   * the old process runs meanwhile — the owner's, a wake turn — starts with a system/init carrying the CLI's mode (TF 5.8), which computer
   * control's guard follows (§5.21). Should the switch fail, bypass holds until that restart: the pending affordance says so.
   */
  private leaveBypassLive(live: Live): void {
    const proc = live.proc!;
    void proc.request('set_permission_mode', { mode: 'default' }, CONTROL_TIMEOUT_MS).catch((e) => {
      if (live.proc !== proc || proc.exited || live.pendingRespawn?.note !== BYPASS_OFF_NOTE) return;   // the restart is under way or done
      console.warn('[SessionManager] leaving bypass live failed; the restart without the flag ends it', errorMessage(e));
      const pending = this.pendingNote(live, BYPASS_OFF_PENDING_NOTE, BYPASS_OFF_PENDING_BACKGROUND_NOTE);
      if (!pending) return;
      // B2: the mode drop is queued behind an active turn or background work — flag it and note it in the transcript (cleared when
      // runRespawn fires).
      live.state.permissionModePending = true;
      this.emitState(live, { summaries: false });
      this.pushSystemNote(live, 'info', pending);
    });
  }

  /**
   * Queue the restart that drops the bypass gate flag for the next idle boundary; runs at once when the session is already idle. The mode
   * itself has already left bypass live (leaveBypassLive), so nothing about it is pending.
   */
  private requestRespawn(live: Live, note: string): void {
    if (!this.agentAlive(live)) return;   // no process: the next send spawns fresh with the right flags
    live.pendingRespawn = { note };
    this.maybeRunPendingRespawn(live);
  }

  /**
   * A stop (Stop, archive, removal, a Claude terminal taking over) ends the process for good: no queued restart may start a new one after
   * it — neither one waiting for the turn's end, which the stop's interrupt brings about, nor one already stopping the old process.
   */
  private cancelRespawn(live: Live): void {
    live.stops = (live.stops ?? 0) + 1;
    live.pendingRespawn = undefined;
    this.cancel(live.respawnTimer);
    live.respawnTimer = undefined;
  }

  /** B2: clear a queued permission-mode-pending flag (the respawn was cancelled or superseded), emitting only when it was set. */
  private clearPermissionModePending(live: Live): void {
    if (!live.state.permissionModePending) return;
    live.state.permissionModePending = undefined;
    this.emitState(live, { summaries: false });
  }

  /**
   * Runs a queued respawn once the process is idle: not mid-turn, not switching, not blocked, and with no background work running — a
   * restart ends the process and every agent, workflow and background command in it (TF 5.8), so it waits for them (respawnAfterBackground).
   */
  private maybeRunPendingRespawn(live: Live): void {
    const pending = live.pendingRespawn;
    if (!pending || live.respawning) return;
    if (!this.agentAlive(live)) { live.pendingRespawn = undefined; this.clearPermissionModePending(live); return; }
    // A process being stopped (the turn a Stop interrupted just ended) is never restarted: onExit drops what was queued.
    if (live.switching || live.stopping || this.disposed || this.respawnWaits(live)) return;
    void this.runRespawn(live, pending.note);
  }

  /**
   * Background work just changed with a respawn waiting for it: once none runs, the respawn gets its chance WAKE_GRACE_MS later — the CLI
   * starts a turn of its own to tell Claude a task finished (TF 5.4), and the restart waits for that turn too.
   */
  private respawnAfterBackground(live: Live): void {
    if (!live.pendingRespawn || live.respawnTimer || this.hasRunningBackground(live)) return;
    live.respawnTimer = this.later(() => {
      live.respawnTimer = undefined;
      this.maybeRunPendingRespawn(live);
    }, WAKE_GRACE_MS);
  }

  /**
   * Stops the live process and resumes it through the normal send path (startForSend), so the new process is launched with the current
   * conversation mode + gate flag (research §Bypass). Keeps the single-writer lock, model and effort (all read from the segment/record).
   * A `system_note` marks the restart; phase is 'starting' until it is up.
   */
  private runRespawn(live: Live, note: string): Promise<void> {
    if (live.respawning) return live.respawning;
    const stops = live.stops;
    const p = (async () => {
      live.pendingRespawn = undefined;
      this.cancel(live.respawnTimer);
      live.respawnTimer = undefined;
      live.state.permissionModePending = undefined;   // B2: the queued mode change is now being applied (the respawn carries it)
      if (this.leavesAlwaysApprove(live, note) && this.hasRunningBackground(live)) this.pushSystemNote(live, 'warn', GROK_BYPASS_LEAVE_BACKGROUND_NOTE);
      await this.stopProcess(live, true, STOP_WAIT_MS);   // idle: interrupt is a no-op, just closeInput + wait
      // A stop that came while the old process was ending (Stop, archive, a Claude terminal) wins: nothing starts after it.
      if (live.stops !== stops || this.disposed) return;
      this.pushSystemNote(live, 'info', note);
      if (!live.switching) live.state.phase = 'starting';
      live.state.lastError = undefined;
      this.emitState(live);
      await this.ensureProcess(live, () => this.startForSend(live));
    })().catch((e) => {
      this.notice('error', `Couldn't restart the session: ${errorMessage(e)}`, live.id);
      // A failed respawn must not leave the session pinned at 'starting' (a permanent spinner, and a contradictory idle). Land it in a
      // real resting state (like continueOn's failure recovery) so the next send can retry.
      if (!live.switching && live.state.phase === 'starting') {
        live.state.phase = live.state.limit ? 'limited' : 'idle';
        live.state.lastError = errorMessage(e);
        this.emitState(live);
      }
    }).finally(() => {
      if (live.respawning === p) live.respawning = undefined;
      if (live.stops !== stops) return;   // stopped meanwhile: neither a restart nor the queue goes to a process a stop is ending
      // A change made while this restart started asked for a restart this one already covered (runRespawn returned it), and spawnProcess
      // queued what the new process still lacks: that runs now rather than after a turn that may never come.
      this.maybeRunPendingRespawn(live);
      this.flushQueue(live);   // §5.8: what was queued behind the turn that triggered the respawn goes to the new process
    });
    live.respawning = p;
    return p;
  }

  /** Appends a transient host `system_note` item to the live transcript (not persisted to the CLI transcript). */
  private pushSystemNote(live: Live, level: 'info' | 'warn' | 'error', text: string): void {
    const item: NoteItem = { kind: 'system_note', id: `note-${randomUUID()}`, level, text, ts: this.now(), segmentIndex: live.segment?.index ?? 0 };
    this.putItem(live, item);
    this.queueItems(live, [item], true);
  }

  /**
   * TF 5.5: allow -> {behavior, updatedInput (the original input), updatedPermissions?, toolUseID}; deny -> {behavior, message, interrupt?,
   * toolUseID}. An AskUserQuestion allow carries the user's answers in updatedInput.answers (keyed by question text; none = "The user did not
   * answer the questions.").
   */
  async respondPermission(conversationId: string, requestId: string, decision: PermissionDecision, opts: PermissionAnswerOptions = {}): Promise<void> {
    this.conv(conversationId);
    const live = this.lives.get(conversationId);
    const request = live?.state.pendingPermissions.find((p) => p.requestId === requestId);
    if (!live || !request) throw new Error(`No pending permission request ${requestId}`);
    const computerAsk = live.computerAsks?.get(requestId);
    if (computerAsk) {
      this.answerComputer(computerAsk, decision, opts);
      return;
    }
    if (!this.agentAlive(live)) throw new Error('The session is not running');
    if (live.agent) {
      this.answerAgent(live, live.agent, request, decision);
      return;
    }
    let response: Record<string, unknown>;
    let mode: PermissionMode | undefined;
    if (decision?.behavior === 'allow') {
      response = { behavior: 'allow', toolUseID: request.toolUseId };
      if (isObject(request.input)) response.updatedInput = request.input;
      if (request.toolName === ASK_USER_QUESTION && isObject(request.input)) {
        // The answer IS the allow: the CLI reads updatedInput.answers (only the asked questions' keys pass, TF 5.5). A CLI that says it
        // reads them also gets the questions left unanswered marked as skipped (2.1.312's ask_user_question_unanswered_v1).
        const answers = sanitizeAnswers(request.input, decision.answers);
        const annotations = live.capabilities?.includes(ASK_UNANSWERED_CAPABILITY) ? unansweredAnnotations(request.input, answers) : undefined;
        response.updatedInput = { ...request.input, answers, ...(annotations ? { annotations } : {}) };
      }
      if (Array.isArray(decision.updatedPermissions) && decision.updatedPermissions.length) {
        // A request the CLI marked suppress_always_allow_rule takes no lasting answer at all, not even one it suggested (TF 5.5): the
        // CLI's own strip would still write a content rule, another tool's rule, addDirectories or setMode. Only an ExitPlanMode
        // approval's two session-scoped setMode answers pass. Thrown before anything reaches the CLI: the request stays pending.
        refuseSuppressedUpdates(request, decision.updatedPermissions);
        // "Always allow" may only accept what the CLI itself suggested for THIS request: a forged rule (e.g. allow Bash in
        // userSettings, or setMode bypassPermissions) would be written into the account's profile for good (§0 rule 4). The one
        // exception is an ExitPlanMode approval, where the two documented session-scoped setMode answers (acceptEdits/default,
        // research §6) are accepted even if the CLI's permission_suggestions omit one — that relaxation is scoped to ExitPlanMode only.
        let updates = request.toolName === 'ExitPlanMode'
          ? matchingExitPlanModeSuggestions(decision.updatedPermissions, request.suggestions)
          : matchingPermissionSuggestions(decision.updatedPermissions, request.suggestions);
        // Bypass is entered ONLY through the Settings opt-in (setPermissionMode branch a) — never via an Always-allow/setMode
        // suggestion, even one the CLI offered. Drop a setMode->bypass update unless the opt-in is on AND this process was launched
        // with the gate flag, so every mode-change path enforces the opt-in (§0 rule 4).
        if (this.o.settings().allowBypassPermissions !== true || !live.spawnedWithBypassFlag) {
          updates = updates.filter((u) => !(isObject(u) && u.type === 'setMode' && u.mode === 'bypassPermissions'));
        }
        // An agent browser request takes nothing but MuxCode's site approval (§5.19): a lasting rule for its tools would skip every site check.
        if (isAgentBrowserTool(request.toolName)) updates = updates.filter((u) => isObject(u) && u.type === BROWSER_SITE_SUGGESTION);
        // An agent browser site approval is MuxCode's own (§5.19): remembered for the session, never passed to the CLI.
        const sites = updates.filter((u): u is { type: string; site: string } => isObject(u) && u.type === BROWSER_SITE_SUGGESTION && typeof u.site === 'string');
        if (sites.length) {
          live.browserSites ??= new Set();
          for (const s of sites) live.browserSites.add(s.site);
          if (live.state.browser) live.state.browser = { ...live.state.browser, sites: [...live.browserSites] };
          updates = updates.filter((u) => !(isObject(u) && u.type === BROWSER_SITE_SUGGESTION));
        }
        if (updates.length) response.updatedPermissions = updates;
        for (const u of updates) {
          if (isObject(u) && u.type === 'setMode' && isPermissionMode(u.mode)) mode = u.mode;
        }
      }
    } else if (decision?.behavior === 'deny') {
      const message = typeof decision.message === 'string' && decision.message.trim() ? decision.message.trim() : DENY_MESSAGE;
      response = { behavior: 'deny', message, toolUseID: request.toolUseId };
      if (decision.interrupt) response.interrupt = true;
      live.denied.add(request.toolUseId);
    } else {
      throw new Error('A permission decision needs behavior allow or deny');
    }
    if (live.browserAsks?.has(requestId)) {
      // The site the card named is checked again when the allowed call runs (§5.19).
      if (response.behavior === 'allow' && request.toolUseId) (live.browserCallSites ??= new Map()).set(request.toolUseId, live.browserAsks.get(requestId));
      live.browserAsks.delete(requestId);
    }
    live.proc!.respond(requestId, response);
    if (mode) {
      // The CLI switched its mode (TF 5.5 setMode). Stored like setPermissionMode, so a resume, continueOn or Claude terminal starts in it
      // (every spawn passes --permission-mode from the conversation) and an idle open does not flip the header back.
      live.state.permissionMode = mode;
      if (this.o.store.getConversation(conversationId)?.permissionMode !== mode) this.o.store.updateConversation(conversationId, { permissionMode: mode });
    }
    live.state.pendingPermissions = live.state.pendingPermissions.filter((p) => p.requestId !== requestId);
    this.asksSettled(live);
    this.emitState(live);
  }

  /**
   * An answer to a driver's card (grok design §7.2, D26, D27): Allow is `allow_once`; Allow for this session the request's one
   * session-scoped option (an `acpOption` suggestion echoed back exactly, matchingPermissionSuggestions); Deny is `reject_once`, which ends
   * Grok's whole turn (TF 10.5), and a note typed with it (denyEndsTurnNote) is queued as the next message — checked as a send first, so a
   * refused command is refused before anything is answered, and the card stays. MuxCode never picks an option itself. A
   * question's answers or a plan's mode are not Grok's (no such cards): ignored. A request the driver no longer holds throws, its card
   * withdrawn.
   */
  private answerAgent(live: Live, driver: AgentDriver, request: PermissionRequest, decision: PermissionDecision): void {
    if (decision?.behavior === 'allow') {
      const updates = Array.isArray(decision.updatedPermissions) ? decision.updatedPermissions : [];
      if (updates.length > 0) {
        const picked = matchingPermissionSuggestions(updates, request.suggestions);
        const only = picked.length === 1 ? picked[0] : undefined;
        if (!isObject(only) || only.type !== ACP_OPTION_SUGGESTION || typeof only.optionId !== 'string') throw new Error(PERMISSION_UPDATE_MISMATCH);
        driver.answer(request.requestId, { optionId: only.optionId });
      } else {
        driver.answer(request.requestId, { kind: 'allow_once' });
      }
    } else if (decision?.behavior === 'deny') {
      const note = request.denyEndsTurn ? denyEndsTurnNote(decision.message) : undefined;
      const refused = note !== undefined ? grokMessageRefusal(note) : undefined;
      if (refused !== undefined) throw new Error(refused);
      driver.answer(request.requestId, { kind: 'reject_once' });
      // The note is the owner's next message (ACP's answer has no room for one, TF 10.5): queued, shown in the composer's queue, and
      // sent once the turn the deny ended is over (flushQueue at its end; at once when none runs).
      if (note !== undefined) {
        this.enqueue(live, note, false);
        this.flushQueue(live);
      }
    } else {
      throw new Error('A permission decision needs behavior allow or deny');
    }
    live.state.pendingPermissions = live.state.pendingPermissions.filter((p) => p.requestId !== request.requestId);
    this.asksSettled(live);
    this.emitState(live);
  }

  /**
   * An answer to MuxCode's own computer control card (§5.21). Never written to the CLI: it resolves the waiting call. An allow must carry
   * exactly one of the card's own grant suggestions (the level the owner picked); a `remote:` owner may only allow `see` (the protocol
   * guard refuses a phone first — this is the second line).
   */
  private answerComputer(ask: { request: PermissionRequest; resolve: (a: ComputerAccessAnswer) => void }, decision: PermissionDecision,
    opts: PermissionAnswerOptions): void {
    const app = ask.request.computer?.app.name ?? 'the app';
    if (decision?.behavior === 'deny') {
      const message = typeof decision.message === 'string' && decision.message.trim() ? decision.message.trim().slice(0, 1_000) : undefined;
      ask.resolve(message ? { denied: true, message } : { denied: true });
      return;
    }
    if (decision?.behavior !== 'allow') throw new Error('A permission decision needs behavior allow or deny');
    let picked: ComputerGrantSuggestion[] = [];
    try {
      picked = Array.isArray(decision.updatedPermissions)
        ? matchingPermissionSuggestions(decision.updatedPermissions, ask.request.suggestions)
          .filter((u): u is ComputerGrantSuggestion => isObject(u) && u.type === COMPUTER_GRANT_SUGGESTION)
        : [];
    } catch {
      picked = [];   // a grant the card did not offer
    }
    if (picked.length !== 1 || (decision.updatedPermissions as unknown[]).length !== 1) throw new Error(computerPickMessage(app));
    const remote = typeof opts.owner === 'string' && opts.owner.startsWith('remote:');
    if (remote && picked[0]!.level !== 'see') throw new Error(COMPUTER_PHONE_SEE_ONLY_MESSAGE);
    ask.resolve({ granted: picked[0]!.level, by: remote ? 'phone' : 'owner' });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // switching

  previewSwitch(conversationId: string, toAccountId: string): Promise<SwitchPreview> {
    return this.switchPreview(conversationId, toAccountId).then((r) => r.preview);
  }

  /**
   * conversations.handoffPreview: previewSwitch + mcpBefore/mcpAfter (server names for cwd) + recommendMode(contextTokens)
   * + buildHandoffPackage(conversation, items, git status of cwd, tasks). No model call.
   */
  async handoffPreview(conversationId: string, toAccountId: string): Promise<HandoffPreview> {
    const { preview, from, to, conv, live, grokSide } = await this.switchPreview(conversationId, toAccountId);
    await this.ensureLoaded(live);
    const list = this.mcpLister();
    const names = (servers: McpServerInfo[]) => servers.map((s) => s.name);
    // A Grok or Copilot side has no MCP servers MuxCode reads (its home is no Claude profile, §5.6): both lists stay empty.
    const [before, after, git] = await Promise.all([
      from && !grokSide ? list(from, conv.cwd).catch(() => []) : Promise.resolve([] as McpServerInfo[]),
      grokSide ? Promise.resolve([] as McpServerInfo[]) : list(to, conv.cwd).catch(() => []),
      this.o.git.status(conv.cwd).catch(() => undefined),
    ]);
    // The session's items include a Grok segment's (its reader maps Grok's tools onto the canonical cards, §5.8), so the files, tasks and
    // decisions come out the same whichever provider wrote them.
    const items = live.tx.items;
    return {
      ...preview,
      mcpBefore: names(before),
      mcpAfter: names(after),
      // Never a mode the target can't take (§2e handoffModes): across providers that is a summary, whatever the context size.
      recommendedMode: availableHandoffMode(recommendMode(preview.contextTokens), preview.unavailableModes),
      package: buildHandoffPackage(conv, items, git, tasksFromItems(items), this.now()),
    };
  }

  /**
   * conversations.regenerateHandoffSummary: regenerateWithClaude on the TARGET account. Logs activity handoff_summarised.
   * A target that needs sign-in or is limited rejects before any call; a failed model call keeps the local package (with a notice).
   * The excerpt goes to the target account, so the project policy and the cross-organization confirmation (`acknowledgeCrossOrg`,
   * like continueOn) apply before any call (§0 rule 7).
   */
  async regenerateHandoffSummary(conversationId: string, toAccountId: string, o?: { acknowledgeCrossOrg?: boolean }): Promise<HandoffPackage> {
    const conv = this.conv(conversationId);
    const to = this.requireAccount(toAccountId);
    const fromId = this.accountIdFor(conv);
    const from = fromId ? this.o.accounts().find((a) => a.id === fromId) : undefined;
    // A handoff to or from Grok, its regenerate included, runs only while Grok sessions are on (§5.8 Grok sessions).
    const latest = this.o.store.latestSegment(conversationId);
    if (grokSessionsUnavailable(latest, from, to)) this.assertGrokSessions();
    // regenerateWithClaude runs `claude` on the target: never in a Grok home (§2e regenerateOnTarget). A Grok session's summary may be
    // rewritten by a Claude target: the excerpt is its items, whichever provider wrote them.
    const refused = regenerateUnavailableReason(providerOf(to), to.alias);
    if (refused) throw new Error(refused);
    this.assertConnected(to);
    // The excerpt is sent to the target account: the project policy applies before any call (§0 rule 7).
    const project = this.o.store.getProject(conv.projectId);
    if (project?.allowedAccountIds && !project.allowedAccountIds.includes(to.id)) throw new Error(`${to.alias} is not allowed in ${project.name}`);
    this.assertAcknowledged(`Regenerating on ${to.alias}`, this.providerOfSession(conv), from, to, fromId !== to.id && o?.acknowledgeCrossOrg !== true);
    this.assertNotBlocked(to, undefined);
    const live = this.getLive(conversationId);
    await this.ensureLoaded(live);
    const git = await this.o.git.status(conv.cwd).catch(() => undefined);
    const items = live.tx.items;
    const local = buildHandoffPackage(conv, items, git, tasksFromItems(items), this.now());
    const binary = this.o.binary();
    if (!binary?.path) throw new Error(binary?.warning ?? 'The Claude Code binary was not found');
    const regenerate = this.o.regenerate ?? regenerateWithClaude;
    try {
      const pkg = await regenerate({
        binary: binary.path, binarySource: binary.source, binaryBundled: binary.bundled, account: { configDir: to.configDir }, baseEnv: { ...this.o.baseEnv(), HOME: this.o.home }, cwd: conv.cwd,
        package: local, excerpt: transcriptExcerpt(items), now: this.now,
      });
      this.o.activity.add({ kind: 'handoff_summarised', text: 'Summarised session for handoff', projectId: conv.projectId, conversationId, accountId: to.id });
      return pkg;
    } catch (e) {
      this.notice('warn', `Couldn't regenerate the summary on ${to.alias}: ${errorMessage(e)}. The local summary is kept.`, conversationId);
      return local;
    }
  }

  /**
   * Every check continueOn makes before it stops anything, without side effects (no live entry is created, nothing loads): a handoff mode,
   * a known session and target, no switch in flight, a target other than the current account, connected, allowed by the project,
   * the cross-organization acknowledgement (§0 rule 7) and not limited for the session's model; for a Grok or Copilot target, its CLI to start
   * and a first message it takes (no refused command, every image readable).
   * The IPC glue calls it — and `assertTargetSignedIn` — before it closes a Claude terminal for a summary or clean handoff (§5.10), so a
   * refused handoff never kills running work. `check.terminalFork`: the IPC glue's Claude TUI `full_history` fork, judged against
   * account-wide blocks only — TerminalManager.switchAccount judges a model-scoped one against the model the fork runs (the conversation's,
   * else the TUI transcript's newest), before the TUI stops; the chat state's model may be one the TUI has since moved off (`/model`).
   */
  assertCanContinueOn(conversationId: string, toAccountId: string, o: ContinueOnOptions, check?: { terminalFork?: boolean }): { mode: HandoffMode; to: Account; fromId: string | undefined } {
    this.assertNotDisposed();
    const mode = o?.mode;
    if (mode !== 'full_history' && mode !== 'summary' && mode !== 'clean') throw new Error('A handoff mode is required');
    const conv = this.conv(conversationId);
    const to = this.requireAccount(toAccountId);
    const live = this.lives.get(conversationId);
    if (live?.switching) throw new Error('This session is already switching accounts');
    const fromId = this.accountIdFor(conv);
    const from = fromId ? this.o.accounts().find((a) => a.id === fromId) : undefined;
    // A handoff to or from Grok runs only while Grok sessions are on (§5.8 Grok sessions), and takes the modes the pair can (§2e
    // handoffModes, D17): Claude ↔ Grok and Grok → Grok a summary or a clean start, never the whole history (TF 10.4). Refused here, so
    // the IPC glue and the phone's stale full_history are refused before the source — chat or Claude TUI — stops.
    const latest = this.o.store.latestSegment(conversationId);
    if (grokSessionsUnavailable(latest, from, to)) this.assertGrokSessions();
    if (copilotSessionsUnavailable(latest, from, to)) this.assertCopilotSessions();
    if (codexSessionsUnavailable(latest, from, to)) this.assertCodexSessions();
    // A Grok or Copilot target needs its CLI (none found, or a custom path gone): refused before the source stops. A running source
    // proves its own binary; the other CLI has no such link to it.
    const grokBinary = providerOf(to) === 'grok' ? this.o.grokBinary?.() : undefined;
    if (grokBinary && !grokBinary.path) throw new Error(grokBinary.warning ?? GROK_BINARY_MISSING);
    const copilotBinary = providerOf(to) === 'copilot' ? this.o.copilotBinary?.() : undefined;
    if (copilotBinary && !copilotBinary.path) throw new Error(copilotBinary.warning ?? COPILOT_BINARY_MISSING);
    const codexBinary = providerOf(to) === 'codex' ? this.o.codexBinary?.() : undefined;
    if (codexBinary && !codexBinary.path) throw new Error(codexBinary.warning ?? CODEX_BINARY_MISSING);
    const fromProvider = this.providerOfSession(conv);
    const unavailable = handoffModeUnavailableReason(mode, fromProvider, providerOf(to), to.alias);
    if (unavailable) throw new Error(unavailable);
    // The first prompt a Grok or Copilot target is sent: a refused command is refused now, not once the source has stopped.
    const firstMessage = typeof o.message === 'string' ? o.message.trim() : '';
    const targetProvider = providerOf(to);
    const refusedMessage = targetProvider === 'grok' && firstMessage ? grokMessageRefusal(firstMessage)
      : targetProvider === 'copilot' && firstMessage ? copilotMessageRefusal(firstMessage)
        : targetProvider === 'codex' && firstMessage ? codexMessageRefusal(firstMessage)
          : undefined;
    if (refusedMessage !== undefined) throw new Error(refusedMessage);
    // Its image @mentions are read now, as the driver will read them (and the bytes dropped): one it can't read is refused here too.
    // A handoff always opens a new session, in the conversation's cwd.
    if (runsOnDriver(targetProvider) && firstMessage) grokPromptBlocks(firstMessage, conv.cwd);
    const project = this.o.store.getProject(conv.projectId);
    if (fromId === to.id) throw new Error(`This session already uses ${to.alias}`);
    this.assertConnected(to);
    if (project?.allowedAccountIds && !project.allowedAccountIds.includes(to.id)) throw new Error(`${to.alias} is not allowed in ${project.name}`);
    this.assertAcknowledged(`Continuing on ${to.alias}`, fromProvider, from, to, o.acknowledgeCrossOrg !== true);
    // The model the target would run: the session's for a Claude → Claude move; across providers the target's own (D20), as continueOn. A
    // Claude TUI fork: no model here (account-wide blocks only), since switchAccount checks the fork's own model before the TUI stops.
    const blockModel = check?.terminalFork === true && mode === 'full_history' ? undefined
      : fromProvider === providerOf(to) && providerOf(to) !== 'copilot' && providerOf(to) !== 'codex' ? conv.model ?? live?.state.model : sessionModelSettings(conv, providerOf(to)).model;
    this.assertNotBlocked(to, blockModel);
    return { mode, to, fromId };
  }

  /**
   * A Grok target's home holds its credential file — a stat, never a read (TF 10.3, D13) — checked before the source stops: the driver's own
   * preflight would refuse a signed-out home only once it had. A Claude target is judged by its saved status (`assertConnected`). Read-only:
   * the account is not marked (a turn or a probe that meets the lost sign-in does that, §5.6).
   */
  async assertTargetSignedIn(toAccountId: string): Promise<void> {
    this.assertNotDisposed();
    const to = this.requireAccount(toAccountId);
    if (providerOf(to) !== 'grok') return;
    if (!(await grokAuthFileExists(grokHomeDir(to.configDir, this.o.home)))) throw new Error(`${to.alias} needs to sign in again`);
  }

  /**
   * The acknowledgement a move needs before anything is sent (§0 rule 7), unless `acknowledged`: a change of provider always (what it
   * carries goes to another company, grok design R6, whatever `confirmCrossOrgSwitch` says), else an organisation crossing while the
   * Settings confirmation is on. `doing` opens the refusal ("Continuing on grok-work").
   */
  private assertAcknowledged(doing: string, fromProvider: AgentProvider, from: Account | undefined, to: Account, missing: boolean): void {
    if (!missing) return;
    if (fromProvider !== providerOf(to)) {
      const source: ProviderTagged | undefined = runsOnDriver(fromProvider) ? { provider: fromProvider } : undefined;
      throw new Error(`${doing} sends this conversation to ${orgLabel(to, source)}. Confirm the provider change first.`);
    }
    if (this.o.settings().confirmCrossOrgSwitch !== false && crossesOrgBoundary(from, to)) {
      throw new Error(`${doing} sends this conversation to ${orgLabel(to)}. Confirm the organization change first.`);
    }
  }

  /**
   * conversations.continueOn. Rejects when the target is blocked by project policy, needs sign-in, is limited, or crosses an org
   * boundary without acknowledgeCrossOrg (when settings.confirmCrossOrgSwitch). Every mode: stop source -> check live holders ->
   * new Segment with handoffMode -> account_switch item (with handoffMode) -> activity account_switched.
   * - full_history (TF 3.5): spawn target with --resume <abs transcript> --fork-session --session-id <uuid> --model <m>;
   *   send message ?? "Continue from where you left off."; record cache_creation tokens of the first result.
   * - summary: new session on the target (--session-id <uuid>, no resume); first user frame = renderHandoffSummary(package ?? built, message).
   * - clean: new session on the target; first user frame = message ?? "Let's continue working on this project.".
   */
  async continueOn(conversationId: string, toAccountId: string, o: ContinueOnOptions): Promise<void> {
    this.assertCanContinueOn(conversationId, toAccountId, o);   // fail fast, before the history loads
    await this.assertTargetSignedIn(toAccountId);                  // a signed-out Grok home, before anything stops
    const conv = this.conv(conversationId);
    const live = this.getLive(conversationId);
    await this.ensureLoaded(live);
    await this.waitStarting(live);
    // Checked again after the awaits (a switch or a limit may have started meanwhile, or the session was archived / removed).
    const { mode, to, fromId } = this.assertCanContinueOn(conversationId, toAccountId, o);
    if (this.conv(conversationId).archived) throw new Error(ARCHIVED_MESSAGE);
    const project = this.o.store.getProject(conv.projectId);
    // Renderer input: a message that is not a string is ignored.
    const message = typeof o.message === 'string' && o.message.trim() ? o.message.trim() : undefined;

    live.switching = true;
    live.switchAborted = false;
    // A resume scheduled on the source account must not later send "Continue from where you left off." to the target.
    this.cancel(live.resumeTimer);
    live.resumeTimer = undefined;
    delete live.state.scheduledResumeAt;
    live.state.phase = 'switching';
    live.state.lastError = undefined;
    this.emitState(live);
    try {
      // A send that passed its checks before the switch began may still be spawning: let it finish (it is stopped below), so no
      // process is ever orphaned (§0 rule 6).
      await this.waitStarting(live);
      const source = this.o.store.latestSegment(conversationId);
      const now = this.now();
      // Which engine stops and which starts (§2e): a Grok target runs GrokDriver with MuxCode's UUIDv7 (D19) in the conversation's cwd as
      // stored, never a realpath (TF 10.4). A Copilot target runs CopilotDriver the same way, and the server assigns the session id.
      // A Grok or Copilot source stops through the same stopProcess, and its id is held by the app lock alone.
      const toGrok = providerOf(to) === 'grok';
      const toCopilot = providerOf(to) === 'copilot';
      const toCodex = providerOf(to) === 'codex';
      const toClaude = !toGrok && !toCopilot && !toCodex;
      const sourceGrok = !!source && providerOf(source) === 'grok';
      const sourceCopilot = !!source && (providerOf(source) === 'copilot' || providerOf(source) === 'codex');
      const crossProvider = this.providerOfSession(this.conv(conversationId)) !== providerOf(to);
      const newSid = toGrok ? newGrokSessionId(now) : this.newId();
      const real = toClaude ? await realCwd(conv.cwd) : undefined;
      const sourceTranscript = source ? await this.locateTranscript(live, source) : undefined;
      // Nothing on disk to fork (the session never ran): continue as a clean session.
      const effective: HandoffMode = mode === 'full_history' && !sourceTranscript ? 'clean' : mode;
      // Across providers no model crosses (D20): a Claude target runs the conversation's own Claude model. A Grok or Copilot target's
      // model and effort stay in agentSettings (spawnGrok / spawnCopilot read them). The source engine's model is never passed on.
      const sourceModel = toClaude ? crossProvider ? conv.model : conv.model ?? live.state.model
        ?? (source && sourceTranscript ? (await readerFor(source).tail({ ...source, transcriptPath: sourceTranscript })).model : undefined) : undefined;
      // A model the target's CLI model list lacks (e.g. Fable on an account that does not list it) is not forced on it: the target's default
      // model runs (SwitchPreview.modelAvailable false, the handoff screen says so).
      const dropModel = toClaude && modelOffered(to, sourceModel) === false;
      const model = dropModel ? undefined : sourceModel;
      // The requested effort, clamped to what the model accepts on the TARGET (SwitchPreview.effort warns when that lowers it). The
      // conversation keeps its request, so a later switch back to a model that has the level uses it again. A driver target's is its own.
      const effort = toClaude ? effortForModel(conv.effort, to.models, model) : undefined;
      // Everything that can fail on input is prepared before the source is stopped. A clean continuation with nothing typed sends
      // nothing at all: §5.8d rule 6 holds across accounts too — a prompt MuxCode wrote would be the first thing inside a context the
      // owner asked to be empty. What that trades away is TF 3.5 step 5's incidental proof that the target account still works, which
      // arrived as the first assistant frame; `assertCanContinueOn` has already refused a target that is disconnected or limited.
      let firstText: string | undefined;
      if (effective === 'summary') {
        const pkg = isHandoffPackage(o.package)
          ? o.package
          : buildHandoffPackage(conv, live.tx.items, await this.o.git.status(conv.cwd).catch(() => undefined), tasksFromItems(live.tx.items), now);
        firstText = renderHandoffSummary(pkg, message);
      } else if (effective === 'full_history') {
        firstText = message ?? CONTINUE_PROMPT;   // a fork resumes mid-conversation: something has to tell the target to pick it up
      } else {
        firstText = message;
      }
      // The stored mode rides along to the target; the bypass gate flag too when in bypass (dropped to Ask if the Settings gate is off).
      const { permissionMode, allowBypass } = this.spawnPermissionMode(live);
      let args: string[] = [];
      let newSegment: NewSegmentInput | undefined;
      if (toClaude) {
        args = effective === 'full_history'
          // TF 3.5 step 4: resume the ABSOLUTE source path, fork into the target profile with an id the app picks, explicit model.
          ? sessionArgs({ permissionMode, allowBypass, model, effort, resume: sourceTranscript, forkSession: true, sessionId: newSid, includePartialMessages: true, chrome: this.chromeFor(live) })
          : sessionArgs({ permissionMode, allowBypass, model, effort, sessionId: newSid, includePartialMessages: true, chrome: this.chromeFor(live) });
        newSegment = {
          accountId: to.id, configDir: to.configDir, claudeSessionId: newSid, transcriptPath: transcriptPathFor(to.configDir, this.o.home, real!, newSid),
          startedAt: now, handoffMode: effective,
        };
        if (effective === 'full_history' && source) newSegment.forkedFromSegmentId = source.id;
      }

      // TF 3.5 step 3: stop the source cleanly, then make sure no process anywhere still holds its session id (§0 rule 6). A Grok or
      // Copilot source's stop is its own sequence; neither keeps a process registry, so its id is checked in the lock only.
      await this.stopProcess(live, true, STOP_WAIT_MS);
      if (sourceGrok || sourceCopilot) await this.assertNoHolders(live, [source!.claudeSessionId], { lockOnly: true });
      else if (source) await this.assertNoHolders(live, [source.claudeSessionId]);
      this.assertSwitchGoesOn(live);   // `stop` (archive, project removal) ran meanwhile: the target never starts

      if (toGrok) {
        // A new Grok session on the target's home (§5.8 Grok sessions): the segment, with its handoff mode, once it is open (spawnGrok,
        // which also drops a Claude model from the state, and puts it back if the start fails).
        await this.spawnGrok(live, this.conv(conversationId), undefined, to, { permissionMode, allowBypass }, { sessionId: newSid, handoffMode: effective });
      } else if (toCopilot) {
        // A new Copilot session. The server assigns the id (spawnCopilot). The segment records the handoff once it is open.
        await this.spawnCopilot(live, this.conv(conversationId), undefined, to, { permissionMode, allowBypass }, { handoffMode: effective });
      } else if (toCodex) {
        // A new Codex thread. The server assigns the id (spawnCodex). The segment records the handoff once it is open.
        await this.spawnCodex(live, this.conv(conversationId), undefined, to, { permissionMode, allowBypass }, { handoffMode: effective });
      } else {
        await this.spawnProcess(live, {
          account: to, configDir: to.configDir, cwd: conv.cwd, args, sessionId: newSid,
          holderIds: source && !sourceGrok && !sourceCopilot ? [source.claudeSessionId, newSid] : [newSid], newSegment, effort,
        });
        if (crossProvider) {
          // Another provider's model is no Claude one: the state shows what this process was started with, until its first turn's init says.
          if (model) live.state.model = model;
          else delete live.state.model;
        }
      }
      const segment = live.segment!;
      if (source) this.o.store.endSegment(conversationId, source.id, 'manual');   // an earlier limit/auth end stays (idempotent)
      if (dropModel && this.conv(conversationId).model !== undefined) this.o.store.updateConversation(conversationId, { model: undefined });
      const divider: SwitchItem = {
        kind: 'account_switch', id: switchItemId(segment.id), fromAccountId: source?.accountId ?? fromId ?? to.id, toAccountId: to.id,
        ts: now, segmentIndex: segment.index, handoffMode: effective,
      };
      this.putItem(live, divider);
      this.queueItems(live, [divider], true);
      // The switch cost is the first Claude result's cache creation (TF 3.5 step 5); a driver turn reports none.
      if (toClaude) live.pendingCost = { segmentId: segment.id };
      live.state.limit = undefined;
      live.state.warning = undefined;
      live.state.contextTokens = undefined;
      // The target account may resolve another window: a Claude one is re-read after its first turn. A driver target says its own as it
      // opens, and nothing would say it again.
      if (toClaude) live.state.contextWindow = undefined;
      live.state.autoCompactPct = undefined;
      live.state.costUsd = undefined;
      live.state.accountId = to.id;
      this.o.activity.add({
        kind: 'account_switched', text: `Switched ${project?.name ?? conv.title} to ${to.alias}`, projectId: conv.projectId, conversationId, accountId: to.id,
      });
      if (effective === 'summary') {
        this.o.activity.add({ kind: 'handoff_summarised', text: 'Summarised session for handoff', projectId: conv.projectId, conversationId, accountId: to.id });
      }
      live.switching = false;
      live.switchAborted = false;
      live.state.phase = 'idle';
      // Emitted here rather than left to `writeUser`: a clean continuation may send nothing, and the renderer would otherwise hold
      // `phase: 'switching'` until the owner typed.
      this.emitState(live);
      // TF 3.5 step 6: a fork does not copy custom titles; re-apply a user title — before the message below, so a turn that starts at
      // once cannot race the rename.
      const current = this.conv(conversationId);
      if (current.titleSource === 'user' && this.claudeAlive(live)) {
        live.proc!.request('rename_session', { title: current.title }, CONTROL_TIMEOUT_MS).catch(() => undefined);
      }
      // Only a message the user wrote may name an unnamed session (§9.4), or carry origin human (TF 5.4): never the summary or the fork's
      // resume prompt.
      if (firstText !== undefined) {
        const own = effective !== 'summary' && message !== undefined;
        this.writeUser(live, firstText, { handoffSummary: effective === 'summary', autoTitle: own, human: own });
      }
      this.scheduleSummaries();   // a clean continuation that sends nothing has no turn to schedule them
    } catch (e) {
      live.switching = false;
      live.switchAborted = false;
      if (live.state.phase === 'switching') {
        // A failure before the source was stopped leaves it running: restore what it was doing (a card with no turn is no turn, askArrived).
        const alive = this.agentAlive(live);
        live.state.phase = alive && live.turnRunning && live.state.pendingPermissions.length ? 'requires_action'
          : alive && live.turnRunning ? 'running'
            : live.state.limit ? 'limited'
              : alive && live.authFailed ? 'error'
                : alive ? 'idle' : 'closed';
        live.state.lastError = errorMessage(e);
      }
      this.emitState(live);
      throw e;
    }
  }

  /**
   * Every check `clearContext` makes before it stops anything, without side effects. Deliberately NOT `assertCanContinueOn`: that one
   * refuses the same account, which is the whole point here, and weighs an org boundary and a sign-in that a clear never crosses.
   *
   * A limited account is deliberately NOT refused: clearing makes no API call, and an owner waiting out a limit is exactly who wants
   * to start the next turn from an empty context.
   */
  private assertCanClearContext(conversationId: string): void {
    this.assertNotDisposed();
    // The fresh context is a new session of the same engine on the same account: a Grok one only while Grok sessions are on (§5.8d).
    const conv = this.assertNotArchived(conversationId);
    const clearProvider = this.providerOfSession(conv);
    if (clearProvider === 'grok') this.assertGrokSessions();
    else if (clearProvider === 'copilot') this.assertCopilotSessions();
    else if (clearProvider === 'codex') this.assertCodexSessions();
    else this.assertClaudeSession(conv);
    const live = this.lives.get(conversationId);
    if (live?.switching) throw new Error('This session is switching accounts');
    // A clear would interrupt the turn and then hand the queue an emptied context: the messages were written for what is on screen
    // now, so the owner is asked to land them first rather than have them arrive somewhere they were not meant for.
    if (live && this.isTurnActive(live)) throw new Error(CLEAR_BUSY_MESSAGE);
    // A clear ends the process, and every background agent, workflow and command with it (TF 5.8): the owner stops them, or waits.
    if (live && this.hasRunningBackground(live)) throw new Error(CLEAR_BACKGROUND_MESSAGE);
    if (live && (live.state.queuedMessages?.length ?? 0) > 0) throw new Error(CLEAR_QUEUED_MESSAGE);
  }

  /**
   * conversations.clearContext (§5.8d): a fresh Claude context in the SAME session, on the SAME account — what `/clear` does.
   *
   * It is `continueOn`'s clean handoff minus every account-change step: the process stops, no process anywhere still holds the old
   * session id (§0 rule 6), and a new one spawns with `--session-id <uuid>` and NO `--resume`, so the CLI's context really is empty.
   * Everything the conversation owns is re-passed from the record rather than inherited from the dying process — cwd, model, effort,
   * permission mode, Chrome — so the new segment agrees with what the header shows.
   *
   * Nothing is deleted. The previous segment, its transcript on disk and every item above the seam stay, and the reload path already
   * concatenates them: `history.ts` emits a divider for any segment carrying a `handoffMode`, and already exempts `'clean'` from fork
   * dedupe.
   *
   * MuxCode invents no first message — a prompt it wrote would be the first thing inside a context the owner asked to empty. But
   * `o.message` is not invented: it is the rest of the line they typed after `/clear`, and it is sent into the fresh context so the
   * clear does not cost them what they had already written.
   */
  async clearContext(conversationId: string, o: { message?: string } = {}): Promise<void> {
    this.assertCanClearContext(conversationId);   // fail fast, before the history loads
    const conv = this.conv(conversationId);
    // Renderer input: a message that is not a string is ignored, like continueOn's.
    const message = typeof o.message === 'string' && o.message.trim() ? o.message.trim() : undefined;
    // What a Grok session refuses to be sent (a refused command) is refused before its engine stops, not after (grok design D12).
    const clearMessageProvider = this.providerOfSession(conv);
    const refused = message !== undefined && clearMessageProvider === 'grok' ? grokMessageRefusal(message)
      : message !== undefined && clearMessageProvider === 'copilot' ? copilotMessageRefusal(message)
        : message !== undefined && clearMessageProvider === 'codex' ? codexMessageRefusal(message)
          : undefined;
    if (refused !== undefined) throw new Error(refused);
    const live = this.getLive(conversationId);
    await this.ensureLoaded(live);
    await this.waitStarting(live);
    this.assertCanClearContext(conversationId);   // again after the awaits: a turn or a switch may have started meanwhile

    live.switching = true;
    live.switchAborted = false;
    // A resume scheduled for a limit reset would send "Continue from where you left off." into the context just emptied.
    this.cancel(live.resumeTimer);
    live.resumeTimer = undefined;
    delete live.state.scheduledResumeAt;
    live.state.phase = 'switching';
    live.state.lastError = undefined;
    this.emitState(live);
    try {
      await this.waitStarting(live);
      const source = this.o.store.latestSegment(conversationId);
      const now = this.now();
      const account = this.requireAccount(this.accountIdFor(conv) ?? live.state.accountId);
      const clearEngine = providerOf(source ?? account);
      if (clearEngine === 'grok') {
        await this.clearGrokContext(live, source, account, message);
        return;
      }
      if (clearEngine === 'copilot' || clearEngine === 'codex') {
        await this.clearCopilotContext(live, source, account, message);
        return;
      }
      const newSid = this.newId();
      const real = await realCwd(conv.cwd);
      const model = conv.model ?? live.state.model;
      const effort = effortForModel(conv.effort, account.models, model);
      const { permissionMode, allowBypass } = this.spawnPermissionMode(live);
      const args = sessionArgs({
        permissionMode, allowBypass, model, effort, sessionId: newSid, includePartialMessages: true, chrome: this.chromeFor(live),
      });
      const newSegment: NewSegmentInput = {
        accountId: account.id, configDir: account.configDir, claudeSessionId: newSid,
        transcriptPath: transcriptPathFor(account.configDir, this.o.home, real, newSid),
        startedAt: now, handoffMode: 'clean', cleared: true,
      };

      await this.stopProcess(live, true, STOP_WAIT_MS);
      if (source) await this.assertNoHolders(live, [source.claudeSessionId]);
      this.assertSwitchGoesOn(live);   // `stop` (archive, project removal) ran meanwhile

      await this.spawnProcess(live, {
        account, configDir: account.configDir, cwd: conv.cwd, args, sessionId: newSid,
        holderIds: source ? [source.claudeSessionId, newSid] : [newSid], newSegment, effort,
      });
      const segment = live.segment!;
      // Only after the spawn resolved: a clear that failed leaves the old segment open and resumable.
      if (source) this.o.store.endSegment(conversationId, source.id, 'manual');

      // Both accounts are the same one, which no handoff can produce; `cleared` is what every renderer reads, so none of them has to
      // infer it from that coincidence.
      const divider: SwitchItem = {
        kind: 'account_switch', id: switchItemId(segment.id), fromAccountId: account.id, toAccountId: account.id,
        ts: now, segmentIndex: segment.index, handoffMode: 'clean', cleared: true,
      };
      this.putItem(live, divider);
      this.queueItems(live, [divider], true);

      // A fresh context really is zero. The account's limit and the model's context window are not facts about the context, so they
      // stay; `pendingCost` is deliberately not armed, since re-caching an empty context is not a switch cost worth naming.
      live.state.contextTokens = undefined;
      live.state.autoCompactPct = undefined;
      live.state.costUsd = undefined;
      live.state.warning = undefined;
      live.switching = false;
      live.switchAborted = false;
      live.state.phase = 'idle';
      this.emitState(live);
      // TF 3.5 step 6: a new CLI session has no custom title, so a user title is re-applied — before the message below, so a turn
      // that starts at once cannot race the rename.
      const current = this.conv(conversationId);
      if (current.titleSource === 'user' && this.claudeAlive(live)) {
        live.proc!.request('rename_session', { title: current.title }, CONTROL_TIMEOUT_MS).catch(() => undefined);
      }
      // What the owner typed after `/clear`. Sent here rather than by the caller so the fresh context cannot be written to by anything
      // else in between, and `autoTitle` is true because these are the owner's own words (§9.4) — unlike the prompt a handoff invents.
      if (message) this.writeUser(live, message, { autoTitle: true, human: true });
      this.scheduleSummaries();
    } catch (e) {
      live.switching = false;
      live.switchAborted = false;
      if (live.state.phase === 'switching') {
        const alive = this.agentAlive(live);
        live.state.phase = alive && live.turnRunning && live.state.pendingPermissions.length ? 'requires_action'
          : alive && live.turnRunning ? 'running'
            : live.state.limit ? 'limited'
              : alive && live.authFailed ? 'error'
                : alive ? 'idle' : 'closed';
        live.state.lastError = errorMessage(e);
      }
      this.emitState(live);
      throw e;
    }
  }

  /**
   * clearContext on a Grok session (§5.8d; grok design §7.5): the same seam on the same account, in Grok's terms. The engine stops with its
   * own sequence (cancel, `session/close`, EOF, D21), the old id must be free in the app lock (grok keeps no process registry, §0 rule 6),
   * and a NEW Grok session starts with MuxCode's UUIDv7 in the conversation's cwd as stored (TF 10.4) — `session/new`, never a resume, so
   * Grok's context really is empty. The old session's folder in the home is never touched: it stays the earlier segment's history. Runs
   * inside clearContext's switching window; its catch lands the phase.
   */
  private async clearGrokContext(live: Live, source: Segment | undefined, account: Account, message: string | undefined): Promise<void> {
    const conversationId = live.id;
    const now = this.now();
    const newSid = newGrokSessionId(now);
    const { permissionMode, allowBypass } = this.spawnPermissionMode(live);
    await this.stopProcess(live, true, STOP_WAIT_MS);
    if (source) await this.assertNoHolders(live, [source.claudeSessionId], { lockOnly: true });
    this.assertSwitchGoesOn(live);   // `stop` (archive, project removal) ran meanwhile
    await this.spawnGrok(live, this.conv(conversationId), undefined, account, { permissionMode, allowBypass },
      { sessionId: newSid, handoffMode: 'clean', cleared: true });
    const segment = live.segment!;
    // Only after the start resolved: a clear that failed leaves the old segment open and resumable.
    if (source) this.o.store.endSegment(conversationId, source.id, 'manual');
    const divider: SwitchItem = {
      kind: 'account_switch', id: switchItemId(segment.id), fromAccountId: account.id, toAccountId: account.id,
      ts: now, segmentIndex: segment.index, handoffMode: 'clean', cleared: true,
    };
    this.putItem(live, divider);
    this.queueItems(live, [divider], true);
    // As Claude's: a fresh context is zero; the account's limit and the model's window are not facts about the context, so they stay.
    live.state.contextTokens = undefined;
    live.state.autoCompactPct = undefined;
    live.state.costUsd = undefined;
    live.state.warning = undefined;
    live.switching = false;
    live.switchAborted = false;
    live.state.phase = 'idle';
    this.emitState(live);
    // A Grok session's title is MuxCode's alone (no rename_session, §2e renameInCli): nothing to re-apply. The rest of the line is the
    // owner's own first message, as on Claude.
    if (message) this.writeUser(live, message, { autoTitle: true, human: true });
    this.scheduleSummaries();
  }

  /**
   * clearContext on a Copilot or Codex session: the same seam on the same account. The engine stops, the old id must be free in the app lock,
   * and a NEW Copilot session starts in the conversation's cwd as stored — `session/new`, never a resume. The server assigns the id.
   * The old session folder stays the earlier segment's history.
   */
  private async clearCopilotContext(live: Live, source: Segment | undefined, account: Account, message: string | undefined): Promise<void> {
    const conversationId = live.id;
    const now = this.now();
    const { permissionMode, allowBypass } = this.spawnPermissionMode(live);
    await this.stopProcess(live, true, STOP_WAIT_MS);
    if (source) await this.assertNoHolders(live, [source.claudeSessionId], { lockOnly: true });
    this.assertSwitchGoesOn(live);
    const spawn = providerOf(account) === 'codex' ? this.spawnCodex : this.spawnCopilot;
    await spawn.call(this, live, this.conv(conversationId), undefined, account, { permissionMode, allowBypass }, { handoffMode: 'clean', cleared: true });
    const segment = live.segment!;
    if (source) this.o.store.endSegment(conversationId, source.id, 'manual');
    const divider: SwitchItem = {
      kind: 'account_switch', id: switchItemId(segment.id), fromAccountId: account.id, toAccountId: account.id,
      ts: now, segmentIndex: segment.index, handoffMode: 'clean', cleared: true,
    };
    this.putItem(live, divider);
    this.queueItems(live, [divider], true);
    live.state.contextTokens = undefined;
    live.state.autoCompactPct = undefined;
    live.state.costUsd = undefined;
    live.state.warning = undefined;
    live.switching = false;
    live.switchAborted = false;
    live.state.phase = 'idle';
    this.emitState(live);
    if (message) this.writeUser(live, message, { autoTitle: true, human: true });
    this.scheduleSummaries();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // scheduled resume, terminal, tasks, summaries, worktrees

  /** Resumes the session on the same account shortly after its limit resets (sends "Continue from where you left off."). */
  scheduleResumeAtReset(conversationId: string): void {
    this.assertNotDisposed();
    this.assertNotArchived(conversationId);
    const live = this.getLive(conversationId);
    if (live.switching) throw new Error('This session is switching accounts');
    const accountId = live.state.limit?.accountId ?? live.state.accountId;
    const block = live.state.limit ?? this.o.usage.getAll().find((s) => s.accountId === accountId)?.block;
    const resetsAt = block?.resetsAt;
    if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt)) throw new Error('The reset time of this limit is not known yet');
    this.cancel(live.resumeTimer);
    live.state.scheduledResumeAt = resetsAt;
    this.armResume(live, resetsAt + RESUME_AFTER_RESET_MS);
    this.emitState(live);
  }

  /**
   * UsageMonitor 'changed' (services): a Claude session's limit the monitor no longer holds before its reset — a fresh reading saw an
   * early reset, the owner's usage-limit reset credit (TF 4.5) — ends now, as checkLimit would end it on the next send: a scheduled
   * resume runs at once, else the session leaves 'limited'. A limit the monitor still holds for the session's model — any of the account's
   * blocks (UsageMonitor.blockFor), not only the one `states` expose — stays; so does every Grok, Copilot and Codex session's (their limits
   * keep their own rules).
   */
  usageChanged(states: AccountUsageState[]): void {
    if (this.disposed || !Array.isArray(states)) return;
    const now = this.now();
    for (const live of [...this.lives.values()]) {
      const limit = live.state.limit;
      if (!limit || live.switching || this.isTurnActive(live)) continue;
      if (limit.resetsAt !== null && limit.resetsAt <= now) continue;          // its reset passed: its own timers and checkLimit end it
      if (live.state.accountId !== limit.accountId) continue;                  // moved on (checkLimit drops it on the next send)
      const account = this.o.accounts().find((a) => a.id === limit.accountId);
      if (!account || providerOf(account) !== 'claude' || live.state.provider !== undefined) continue;
      const state = states.find((s) => s.accountId === limit.accountId);
      if (!state) continue;                                                    // the monitor does not know the account: nothing to say
      const block = this.o.usage.blockFor(limit.accountId, live.state.model);
      if (block && (block.resetsAt === null || block.resetsAt > now)) continue;
      if (live.state.scheduledResumeAt !== undefined) {
        this.cancel(live.resumeTimer);
        live.resumeTimer = undefined;
        this.runScheduledResume(live);
        continue;
      }
      delete live.state.limit;
      if (live.state.phase === 'limited') live.state.phase = this.agentAlive(live) ? 'idle' : 'closed';
      this.emitState(live);
    }
  }

  cancelScheduledResume(conversationId: string): void {
    this.conv(conversationId);
    const live = this.lives.get(conversationId);
    if (!live) return;
    this.cancel(live.resumeTimer);
    live.resumeTimer = undefined;
    if (live.state.scheduledResumeAt !== undefined) {
      delete live.state.scheduledResumeAt;
      this.emitState(live);
    }
  }

  /**
   * Copyable `cd <cwd> && CLAUDE_CONFIG_DIR=<dir> claude --resume <sid>` (no CLAUDE_CONFIG_DIR for the default profile). A Grok session
   * has none (GROK_NO_TERMINAL): `claude --resume` cannot open it, and a `grok` the owner ran on it could not be detected (§0 rule 6).
   */
  terminalCommand(conversationId: string): string {
    const conv = this.conv(conversationId);
    this.assertClaudeSession(conv, GROK_NO_TERMINAL);
    const latest = this.o.store.latestSegment(conversationId);
    const accountId = latest?.accountId ?? this.accountIdFor(conv);
    const configDir = latest ? latest.configDir : this.o.accounts().find((a) => a.id === accountId)?.configDir ?? null;
    const parts = ['cd', shellQuote(conv.cwd), '&&'];
    if (configDir !== null) parts.push(`CLAUDE_CONFIG_DIR=${shellQuote(configDir)}`);
    parts.push('claude');
    if (latest) parts.push('--resume', shellQuote(latest.claudeSessionId));
    if (conv.chrome === true) parts.push('--chrome');
    return parts.join(' ');
  }

  /** conversations.tasks: tasksFromItems(items of the conversation). */
  async tasks(conversationId: string): Promise<TaskItem[]> {
    this.conv(conversationId);
    const live = this.getLive(conversationId);
    await this.ensureLoaded(live);
    return tasksFromItems(live.tx.items);
  }

  /**
   * conversations.backgroundTasks (§B): the session's sub-agents / workflows / background tasks. For a chat session the live-frame
   * reducer state (accurate for the current epoch) is merged live-wins with the on-disk journals/snapshots; a terminal/external session
   * reads from disk only, with parent liveness from findLiveHolders (unfinished work is `running` only while a parent process lives).
   */
  async backgroundTasks(conversationId: string): Promise<BackgroundTask[]> {
    this.conv(conversationId);
    const live = this.lives.get(conversationId);
    if (live) {
      const parentAlive = this.claudeAlive(live);
      const disk = await this.backgroundDiskFor(conversationId, parentAlive);
      applyDiskAgentMeta(live.bg, disk); // an agent's meta facts (model, worktree) stick to its live task, see emitBackground
      return mergeBackgroundTasks(materialiseBackground(live.bg, { parentAlive }), disk);
    }
    const parentAlive = await this.parentAliveFromDisk(conversationId);
    return this.backgroundDiskFor(conversationId, parentAlive);
  }

  /**
   * conversations.stopBackgroundTask (§B): chat/live only. Sends the `stop_task` control request (research-agents §1.3); the CLI answers
   * `{}` and later emits a `stopped` task_notification. A terminal/external session is read-only (stop it with /tasks in the terminal).
   * It is the only way the owner stops one background task (the Agents view's Stop, and its Stop all one by one): an interrupt stops the
   * turn alone (perTaskStopAffordance, TF 5.8).
   */
  async stopBackgroundTask(conversationId: string, taskId: string): Promise<void> {
    this.refuseOnGrok(this.conv(conversationId), 'backgroundAgents');   // Grok's background work is not shown (TF 10.9)
    if (typeof taskId !== 'string' || !taskId) throw new Error('A task id is required');
    const live = this.lives.get(conversationId);
    if (!live || !this.claudeAlive(live)) throw new Error('Only a running chat session can stop a background task');
    await live.proc!.request('stop_task', { task_id: taskId }, CONTROL_TIMEOUT_MS);
  }

  /**
   * conversations.taskOutput (§B · TF 5.8): the tail of one background shell's output, from the `get_task_output` control request
   * (CLI 2.1.292+): at most the last 8 KiB, escape codes included, readable after the command ended. The live chat process only, and
   * never the task's output_file on disk. Answers rather than throws for what a poll should stop on: `not-live` (no live chat process),
   * `unknown-task` (not a shell this process announced: the CLI reads only `local_bash` tasks, so an agent's or a remote monitor's id is
   * refused without a round trip, as is the CLI's own "no shell or Monitor task"), `unsupported` (a CLI without the request, remembered
   * per process) and `unavailable` (a lane that redacts what it persists). A timeout rejects: the next poll may do better. One read per
   * task is in flight per process; a second call shares it.
   */
  async taskOutput(conversationId: string, taskId: string): Promise<TaskOutputResult> {
    this.conv(conversationId);
    // A shell's id: `b` + 8 base36 (TF 5.8 task ids).
    if (typeof taskId !== 'string' || !/^b[0-9a-z]{8}$/.test(taskId)) return { ok: false, reason: 'unknown-task' };
    const live = this.lives.get(conversationId);
    if (!live || !this.claudeAlive(live)) return { ok: false, reason: 'not-live' };
    const proc = live.proc!;
    if (this.taskOutputUnsupported.has(proc)) return { ok: false, reason: 'unsupported' };
    // Only a task this process announced: the CLI answers ANY unknown id of a shell's shape with an empty output (TF 5.8), so a row
    // left from the previous process after a respawn would read as "printed nothing".
    const known = materialiseBackground(live.bg, { parentAlive: true }).find((t) => t.id === taskId);
    if (!known || (known.wireType !== undefined && known.wireType !== 'local_bash')) return { ok: false, reason: 'unknown-task' };
    let reads = this.taskOutputReads.get(proc);
    if (!reads) this.taskOutputReads.set(proc, (reads = new Map()));
    const inFlight = reads.get(taskId);
    if (inFlight) return inFlight;
    const read = this.readTaskOutput(proc, taskId).finally(() => reads!.delete(taskId));
    reads.set(taskId, read);
    return read;
  }

  private async readTaskOutput(proc: ClaudeProcess, taskId: string): Promise<TaskOutputResult> {
    let r: unknown;
    try {
      r = await proc.request('get_task_output', { task_id: taskId }, CONTROL_TIMEOUT_MS);
    } catch (e) {
      if (e instanceof ControlRequestError && (e.kind === 'exit' || e.kind === 'not_sent')) return { ok: false, reason: 'not-live' };
      if (!(e instanceof ControlRequestError) || e.kind !== 'error') throw e;
      const msg = errorMessage(e);
      if (/unsupported control request subtype/i.test(msg)) {
        this.taskOutputUnsupported.add(proc);
        return { ok: false, reason: 'unsupported' };
      }
      if (/no shell or monitor task/i.test(msg)) return { ok: false, reason: 'unknown-task' };
      return { ok: false, reason: 'unavailable' }; // "get_task_output is not available on this connection", or anything else it refuses
    }
    // Lenient: SDK 0.3.292 declares { output, total_bytes, truncated }.
    const o = isObject(r) ? r : {};
    const output = typeof o.output === 'string' ? o.output : '';
    const totalBytes = typeof o.total_bytes === 'number' && Number.isFinite(o.total_bytes) ? o.total_bytes : Buffer.byteLength(output);
    return { ok: true, output, totalBytes, truncated: o.truncated === true, at: this.now() };
  }

  /**
   * conversations.agentTranscript (§B): the read-only transcript of one sub-agent (or workflow agent) for the drawer. Resolves
   * `agent-<id>.jsonl` from the agentId (a local_agent's task id IS its agentId) and, for a workflow agent, its runId, then reduces the
   * records to ChatItems capped to the newest `limit` (default 200). Returns [] when the transcript is not on disk.
   */
  async agentTranscript(conversationId: string, opts: { taskId?: string; agentId?: string; runId?: string; limit?: number }): Promise<ChatItem[]> {
    this.conv(conversationId);
    const agentId = (typeof opts?.agentId === 'string' && opts.agentId) || (typeof opts?.taskId === 'string' && opts.taskId) || undefined;
    if (!agentId) return [];
    const runId = typeof opts?.runId === 'string' && opts.runId ? opts.runId : undefined;
    const file = await this.locateAgentTranscript(conversationId, agentId, runId);
    if (!file) return [];
    const records = await readJsonlRecords(file).catch(() => [] as unknown[]);
    // An agent transcript's records are `isSidechain:true` with no parent tool id (it lives in the meta, research-agents §2.2), which the
    // reducer skips. For the standalone drawer we render the agent's own turns as a top-level conversation, so clear isSidechain.
    const own = records.map((r) => (isObject(r) && r.isSidechain === true ? { ...r, isSidechain: false } : r));
    const items = itemsFromRecords(own, { segmentIndex: 0 }, { images: this.o.toolImages });
    const limit = pageLimit(opts?.limit) ?? 200;
    return items.length > limit ? items.slice(items.length - limit) : items;
  }

  /**
   * projects.summaries: one SessionSummary per non-archived conversation, newest first. status = missionStatus(live,
   * {lastTurnOk, hasUncommittedChanges: the cwd has uncommitted changes AND lastTurnMadeEdits(items)}); activity = missionActivity(items, live) for loaded sessions, else from the latest transcript's
   * tail; changes/branch from GitService.status(cwd) (one cached status call per distinct cwd, dropped on git.changed); backgroundLimit
   * from the live tasks and the loaded Bash calls (backgroundLimitOf), and the time-limit timer armed for the next clock edge.
   */
  async summaries(): Promise<SessionSummary[]> {
    const conversations = this.o.store.listAllConversations();
    const usageStates = this.o.usage.getAll();
    const statuses = new Map<string, Promise<GitStatus | undefined>>();
    for (const c of conversations) if (!statuses.has(c.cwd)) statuses.set(c.cwd, this.gitStatusCached(c.cwd));
    const edges: number[] = [];
    const out = await Promise.all(conversations.map(async (c): Promise<SessionSummary> => {
      const live = this.lives.get(c.id);
      const git = await statuses.get(c.cwd);
      let activity: SessionActivity | undefined;
      let turnOk = false;
      let madeEdits = false;
      if (live?.loaded) {
        activity = missionActivity(live.tx.items, live.state);
        turnOk = lastTurnOk(live.tx.items);
        madeEdits = lastTurnMadeEdits(live.tx.items);
      } else {
        activity = live?.state.pendingPermissions.length ? missionActivity([], live.state) : await this.tailActivity(c);
      }
      // "Ready to review" belongs to the session that changed the files: sessions sharing a folder see the same git status.
      const hasUncommittedChanges = madeEdits && !!git?.isRepo && git.files.length > 0;
      // A session no process runs whose account is still limited counts as limited (awaiting), also after a restart.
      const resting = live ? undefined : this.restingLimit(c, usageStates);
      const state: LiveSessionState | undefined = live?.state ?? (resting ? {
        conversationId: c.id, phase: 'limited', mode: 'chat', accountId: resting.accountId, permissionMode: c.permissionMode, pendingPermissions: [], limit: resting,
      } : undefined);
      // §B: a running background task keeps the session `running` even when its turn is idle. Live counts are maintained by
      // emitBackground; a non-running session gets a bounded, cached disk check gated on a live parent so summaries() stays cheap.
      const backgroundTasks = live && this.agentAlive(live) ? live.state.backgroundTasks : await this.diskBackgroundCounts(c);
      const summary: SessionSummary = {
        conversation: c,
        status: missionStatus(state, { lastTurnOk: turnOk, hasUncommittedChanges, ...(backgroundTasks ? { backgroundTasks } : {}) }),
      };
      if (backgroundTasks) summary.backgroundTasks = backgroundTasks;
      if (live) summary.live = structuredClone(live.state);
      const accountId = this.o.store.currentAccountId(c.id);
      if (accountId) summary.accountId = accountId;
      const branch = c.worktree?.branch ?? git?.branch;
      if (branch) summary.branch = branch;
      if (activity) summary.activity = activity;
      if (git?.isRepo) summary.changes = { files: git.files.length, additions: git.additions, deletions: git.deletions };
      const limit = live ? this.backgroundLimitOf(live, edges) : undefined;
      if (limit) summary.backgroundLimit = limit;
      return summary;
    }));
    this.armLimitTimer(edges);
    return out;
  }

  /**
   * SessionSummary.backgroundLimit (§5.8 summaries; TF 5.8): the time-limit notice main would show for a session's background commands
   * (summaryLimit — the renderer's pickLimitNotice with no window's dismissals, less the commands handed to a terminal that still lives:
   * noteLimitHandoff), from the live reducer's tasks and the loaded Bash calls;
   * the moments it next changes by the clock alone go into `edges`. Only live tasks can have a limit (a terminal session's are read from
   * disk), so a session with no live `local_bash` task costs nothing here.
   */
  private backgroundLimitOf(live: Live, edges: number[]): SessionBackgroundLimit | undefined {
    const tasks = materialiseBackground(live.bg, { parentAlive: this.agentAlive(live) });
    if (!tasks.some((t) => t.wireType === 'local_bash')) return undefined;
    const calls = live.loaded ? indexBashCalls(live.tx.items) : NO_BASH_CALLS;
    const now = this.now();
    const handedOff = live.limitHandoffs?.size ? new Set(live.limitHandoffs.keys()) : undefined;
    edges.push(...limitEdges(tasks, calls, now, handedOff));
    return summaryLimit(tasks, calls, now, handedOff);
  }

  /**
   * A background command the owner handed to a MuxCode terminal on the Mac — "Run it in a terminal" or "Move it to a terminal" typed it
   * into a new shell (terminal.open `limitTaskId`, DESIGN §6.1) — runs there now, or waits there for ↵. While that terminal lives, the
   * summary leaves its time limit out (§5.8 summaries), so neither the phone's deck card nor its session notice, which defers to the
   * summary, offers to have Claude start a second copy (docs/REMOTE.md §7.1). Only a background command of the session's current process
   * counts; anything else is ignored.
   */
  noteLimitHandoff(conversationId: string, taskId: string, terminalId: string): void {
    const live = this.lives.get(conversationId);
    if (!live || live.limitHandoffs?.get(taskId) === terminalId) return;
    const tasks = materialiseBackground(live.bg, { parentAlive: this.agentAlive(live) });
    if (!tasks.some((t) => t.id === taskId && t.wireType === 'local_bash')) return;
    (live.limitHandoffs ??= new Map()).set(taskId, terminalId);
    this.scheduleSummaries();
  }

  /**
   * The terminal a command was handed to has gone (terminal.exit: closed, or its shell ended): nothing holds the command there any more —
   * a tab closed before its ↵ never ran it, and one closed after took it down with the shell — so the summary may speak of it again, as
   * the Mac's notice does for a tab closed before its ↵.
   */
  endLimitHandoffs(terminalId: string): void {
    let changed = false;
    for (const live of this.lives.values()) {
      for (const [taskId, held] of live.limitHandoffs ?? []) {
        if (held !== terminalId) continue;
        live.limitHandoffs!.delete(taskId);
        changed = true;
      }
    }
    if (changed) this.scheduleSummaries();
  }

  /**
   * "Soon" is a time edge, not a frame: nothing the CLI sends marks the moment a background command comes within 5 minutes of its
   * estimated stop (TF 5.8), so a client that sees only summaries — a phone on its Inbox — would never hear of it. One timer, for the
   * earliest edge any session has, re-summarises then (and summaries.changed goes out only if a summary really changed).
   */
  private armLimitTimer(edges: readonly number[]): void {
    if (this.disposed) return;
    const next = edges.length ? Math.min(...edges) : undefined;
    if (next === this.limitTimerAt && (next === undefined || this.limitTimer)) return;
    this.cancel(this.limitTimer);
    this.limitTimer = undefined;
    this.limitTimerAt = next;
    if (next === undefined) return;
    this.limitTimer = this.later(() => {
      this.limitTimer = undefined;
      this.limitTimerAt = undefined;
      this.scheduleSummaries();
    }, next - this.now() + LIMIT_EDGE_SLACK_MS);
  }

  /**
   * storage.archived (§5.8c): every archived session, newest `archivedAt` first. Archiving hides a session from `summaries`,
   * `projects.sessions` and the sidebar, so this is the only list one appears in — and therefore the only route back to it.
   *
   * Cheap on purpose: the records, their project names, and one `stat` per segment transcript. The full footprint is a directory walk
   * and belongs to `previewRemove`, which the delete dialog already asks for.
   */
  async archivedSessions(): Promise<ArchivedSession[]> {
    const accounts = this.o.accounts();
    return Promise.all(this.o.store.listArchivedConversations().map(async (conversation): Promise<ArchivedSession> => {
      const project = this.o.store.getProject(conversation.projectId);
      let transcriptBytes = 0;
      let found = 0;
      // Every segment, because each account handoff wrote its own transcript under its own profile (TF 3.1).
      await Promise.all(conversation.segments.map(async (seg) => {
        try {
          const st = await fsp.stat(seg.transcriptPath);
          if (!st.isFile()) return;
          transcriptBytes += st.size;
          found += 1;
        } catch {
          // Gone, unreadable, or never written: counted as absent rather than as zero bytes.
        }
      }));
      const newest = conversation.segments[conversation.segments.length - 1];
      const alias = newest ? accounts.find((a) => a.id === newest.accountId)?.alias : undefined;
      const out: ArchivedSession = {
        conversation,
        projectName: project?.name ?? 'Unknown project',
        transcriptBytes,
        transcriptsGone: found === 0,
      };
      if (alias) out.accountAlias = alias;
      return out;
    }));
  }

  /**
   * Additive (§5.10 `usage.rankFor`): a copy of the live state of a conversation MuxCode has opened or started in this run
   * (its model is the running process's `system/init` model, or the one set with setModel); undefined otherwise. Cheap: no I/O.
   */
  liveState(conversationId: string): LiveSessionState | undefined {
    const live = this.lives.get(conversationId);
    return live ? structuredClone(live.state) : undefined;
  }

  /**
   * Additive (§5.7 UsageMonitor and §5.6 AccountService `homeBusy`, grok design D14): a Grok engine of this app runs or starts in this
   * Grok account's home. Every grok start rewrites the home's sign-in file (TF 10.3), so a probe — idle or a refresh — waits or is skipped
   * rather than run beside one; the engine reports the credits itself (ingestLiveWindows). False for a Claude account. Cheap: no I/O.
   */
  grokHomeBusy(account: ProviderTagged & Pick<Account, 'configDir'>): boolean {
    const provider = providerOf(account);
    if (provider !== 'grok' && provider !== 'codex') return false;
    for (const live of this.lives.values()) {
      if (!live.agent || live.agent.exited || !live.accountActive) continue;
      const running = this.o.accounts().find((a) => a.id === live.accountActive);
      if (running && providerOf(running) === provider && running.configDir === account.configDir) return true;
    }
    return false;
  }

  /**
   * §5.8f: whether this tool call may still be waiting on (or was refused by) a permission decision, as a live CHAT process shows it:
   * true while its prompt is open (a sub-agent's included: its can_use_tool carries the call's tool_use_id) and once the CLI reported
   * denying it without one (system/permission_denied); false when neither. Undefined when MuxCode cannot know: no live chat process (a
   * terminal session's prompts are invisible to it), or the session is in `auto` mode, where a classifier decides without a prompt and
   * may take seconds to refuse (TF 5.9). Cheap (no clone): the agent watcher asks on every emit.
   */
  permissionPending(conversationId: string, toolUseId: string): boolean | undefined {
    const live = this.lives.get(conversationId);
    if (!live || live.state.mode !== 'chat' || !this.agentAlive(live)) return undefined;
    if (live.state.pendingPermissions.some((p) => p.toolUseId === toolUseId) || live.deniedCalls?.includes(toolUseId)) return true;
    return live.state.permissionMode === 'auto' ? undefined : false;
  }

  /**
   * git.previewRemoveWorktree (additive): what removing the session's app-created worktree deletes. `changedFiles` from its git status,
   * `ignoredFiles` from GitService.ignoredFiles (`git worktree remove` deletes those silently, even without --force).
   */
  async previewRemoveWorktree(conversationId: string): Promise<WorktreeRemovalPreview> {
    const { worktree } = this.removableWorktree(conversationId);
    const r = await this.o.git.worktreeRemovalPreview(worktree.path);
    return { path: worktree.path, branch: worktree.branch, ...r };
  }

  /**
   * Rejects (before anything stops) when removing the worktree would delete files the user did not confirm. Without `force`: any changed or
   * ignored file (the caller needs `force` after the user confirmed the previewRemoveWorktree lists). With `force`: `expected` (the lists the
   * user reviewed) is required, and every changed and ignored path git reports now must be one of them; an agent or a shell may have
   * written more since the preview. A worktree git cannot inspect (e.g. its folder is gone) passes.
   */
  async assertWorktreeRemovable(conversationId: string, opts?: RemoveWorktreeOptions): Promise<void> {
    const { worktree } = this.removableWorktree(conversationId);
    const force = opts?.force === true;
    const expected = force ? reviewedWorktreeLists(opts?.expected) : undefined;
    if (force && !expected) throw new Error('Removing this worktree with its files needs the lists you reviewed. Review the worktree again.');
    const preview = await this.o.git.worktreeRemovalPreview(worktree.path).catch(() => undefined);
    if (!preview) return;
    const { changedFiles, ignoredFiles, ignoredTruncated } = preview;
    if (expected) {
      const newChanged = changedFiles.filter((f) => !expected.changedFiles.has(f));
      // A reviewed list that ended in "…and more" covers any ignored entry; otherwise a longer (truncated) list is new too.
      const newIgnored = expected.ignoredTruncated ? [] : ignoredFiles.filter((f) => !expected.ignoredFiles.has(f));
      if (newChanged.length === 0 && newIgnored.length === 0 && (expected.ignoredTruncated || !ignoredTruncated)) return;
      const n = newChanged.length + newIgnored.length;
      const what = n > 0 ? ` (${[...newChanged, ...newIgnored].slice(0, 3).join(', ')}${n > 3 ? ', …' : ''})` : '';
      throw new Error(`The worktree changed since you reviewed it${what}. Review the list again before removing it.`);
    }
    if (!force) {
      if (changedFiles.length === 0 && ignoredFiles.length === 0) return;
      const parts: string[] = [];
      if (changedFiles.length) parts.push(`${changedFiles.length} changed ${changedFiles.length === 1 ? 'file' : 'files'}`);
      if (ignoredFiles.length) {
        const n = `${ignoredFiles.length}${ignoredTruncated ? '+' : ''}`;
        parts.push(`${n} ignored ${ignoredFiles.length === 1 && !ignoredTruncated ? 'entry' : 'entries'} (${ignoredFiles.slice(0, 3).join(', ')}${ignoredFiles.length > 3 || ignoredTruncated ? ', …' : ''})`);
      }
      throw new Error(`Removing this worktree deletes ${parts.join(' and ')}. Review the list and confirm to remove it.`);
    }
  }

  /**
   * git.removeWorktree: app-created worktrees only. assertWorktreeRemovable(opts) first (nothing stops for a refused removal), then stops
   * the session, checks again (the stopped process may have written files meanwhile), GitService.removeWorktree(force), clears
   * conversation.worktree (cwd -> project path).
   */
  async removeWorktree(conversationId: string, opts?: RemoveWorktreeOptions): Promise<void> {
    const { conv, worktree } = this.removableWorktree(conversationId);
    const project = this.o.store.getProject(conv.projectId);
    if (!project) throw new Error(`Unknown project: ${conv.projectId}`);
    const force = opts?.force === true;
    await this.assertWorktreeRemovable(conversationId, opts);
    const live = this.lives.get(conversationId);
    if (live) {
      await this.waitStarting(live);
      await this.stopProcess(live, true, STOP_WAIT_MS);
      await this.assertWorktreeRemovable(conversationId, opts);
    }
    await this.o.git.removeWorktree(project.path, worktree.path, { force });
    this.gitCache.delete(worktree.path);
    this.o.store.updateConversation(conversationId, { worktree: undefined });
    this.scheduleSummaries();
  }

  /**
   * The one place that decides what a removal may do about this conversation's worktree, so `previewRemove` and `remove` can never
   * disagree: the preview says it stays and the removal then destroys it anyway (the old behaviour) is the worst possible pair.
   * `undefined` = no worktree. A worktree the app did not create, or one git cannot inspect right now (a stale `index.lock`, a damaged
   * `.git`), is an obstacle in both: MuxCode will not force-remove a worktree whose contents it could not show the owner first.
   */
  private async worktreeDecision(conv: Conversation, conversationId: string):
  Promise<{ removable: WorktreeRemovalPreview } | { blocked: RemovalObstacle } | undefined> {
    if (!conv.worktree) return undefined;
    // §0: never delete something the app did not create. Said out loud in `blocked` rather than skipped quietly.
    if (conv.worktree.createdByApp !== true) {
      return { blocked: { what: conv.worktree.path, kind: 'worktree', reason: 'MuxCode did not create this worktree, so it is left exactly where it is.' } };
    }
    try {
      return { removable: await this.previewRemoveWorktree(conversationId) };
    } catch (e) {
      return { blocked: { what: conv.worktree.path, kind: 'worktree', reason: `Its worktree cannot be inspected right now (${errorMessage(e)}), so it stays.` } };
    }
  }

  /**
   * conversations.previewRemove (additive, §5.8 "Removing a session"): what removing this conversation would destroy, so the
   * confirmation can name it before the owner agrees. The transcripts (each segment's `.jsonl` and every `.jsonl.superseded-*` beside
   * it, which is a verbatim copy of the same text), `file-history/<sid>/` on its own because it holds pre-edit copies of the owner's own
   * source files rather than conversation, the rest of the per-session footprint, the app-created worktree's own removal preview, and
   * everything that will survive in `blocked` with a reason a person can read. Read-only: nothing here writes or deletes.
   */
  async previewRemove(conversationId: string): Promise<RemoveConversationPreview> {
    const conv = this.conv(conversationId);
    const out: RemoveConversationPreview = { transcripts: [], fileHistory: [], otherPaths: [], blocked: [] };
    const decision = await this.worktreeDecision(conv, conversationId);
    if (decision && 'removable' in decision) out.worktree = decision.removable;
    if (decision && 'blocked' in decision) out.blocked.push(decision.blocked);
    const plan = await this.removalPlan(conv);
    for (const e of plan.entries) {
      if (e.kind === 'transcript') out.transcripts.push({ path: e.path, accountAlias: e.accountAlias, sizeBytes: e.sizeBytes });
      else if (e.kind === 'file-history') out.fileHistory.push({ path: e.path, fileCount: e.fileCount ?? 0 });
      else out.otherPaths.push(e.path);
    }
    out.blocked.push(...plan.blocked);
    return out;
  }

  /**
   * conversations.remove (additive): stops the chat process like `stop` (a scheduled resume is cancelled), forgets the live entry
   * and removes the app record (ConversationStore.removeConversation). Rejects while a switch is in flight. Claude terminals of the
   * conversation are closed by the IPC glue first (TerminalManager).
   *
   * Without `opts` nothing on disk is touched: transcripts and an app-created worktree stay, exactly as before. With `opts` the removal
   * goes further, in this order and no other — the worktree, then the session's files, then the record — so a failure part-way never
   * leaves a record pointing at files that are already gone.
   *
   * Two properties this method has to keep:
   * - **A refusal changes nothing.** The worktree's reviewed lists are compared before anything stops, so "the worktree changed since
   *   you reviewed it" leaves the session running and every file where it was; the dialog re-reads the preview and asks again.
   * - **The plan is made after the stop.** A segment is only appended to the store once `initialize` has returned, so a plan frozen
   *   before `waitStarting` missed the transcript a starting spawn was about to write, and `claude --resume <newsid>` still opened it.
   *
   * The result says what really happened: `Promise<void>` cannot tell the owner that an immutable file or a read-only volume left the
   * conversation on disk, and a dialog that quietly does less than it says is worse than one that does nothing (DESIGN §0 R1).
   */
  async remove(conversationId: string, opts?: RemoveConversationOptions): Promise<RemoveConversationResult> {
    const before = this.conv(conversationId);
    const wantsFiles = opts?.transcripts === true;
    const wantsWorktree = !!opts?.worktree;
    const blocked: RemovalObstacle[] = [];
    const deleted: string[] = [];

    // The lists the OWNER reviewed, not ones this method generated for itself a line earlier: that is the whole point of the check.
    const expected = wantsWorktree ? opts!.worktree!.expected : undefined;
    if (wantsWorktree && !reviewedWorktreeLists(expected)) {
      throw new Error('Removing this session’s worktree needs the lists you reviewed. Review the list again before removing it.');
    }
    const decision = wantsWorktree ? await this.worktreeDecision(before, conversationId) : undefined;
    if (decision && 'blocked' in decision) blocked.push(decision.blocked);
    const removingWorktree = !!decision && 'removable' in decision;
    // Refuse before anything stops, exactly as the "Remove worktree…" dialog does.
    if (removingWorktree) await this.assertWorktreeRemovable(conversationId, { force: true, expected });

    const live = this.lives.get(conversationId);
    if (live) {
      if (live.switching) throw new Error('This session is switching accounts. Try again when the switch has finished.');
      this.cancelScheduledResume(conversationId);
      await this.waitStarting(live);
      if (live.switching) throw new Error('This session is switching accounts. Try again when the switch has finished.');
      await this.stopProcess(live, true, STOP_WAIT_MS);
      this.cancel(live.flushTimer);
      live.flushTimer = undefined;
      this.cancel(live.bgTimer);
      live.bgTimer = undefined;
      this.lives.delete(conversationId);
      this.computerModes.delete(conversationId);
    }

    // Only now, with the process stopped and the live entry gone, can the store's segment list be complete.
    const conv = this.o.store.getConversation(conversationId) ?? before;
    const plan = wantsFiles ? await this.removalPlan(conv) : { entries: [], blocked: [] };
    blocked.push(...plan.blocked);

    let worktreeRemoved = false;
    if (removingWorktree) {
      // The option means "including uncommitted changes and ignored files", which is what the confirmation listed, so this is forced —
      // and `expected` is that list, so removeWorktree's second check (after the stop) really does compare against what was reviewed.
      await this.removeWorktree(conversationId, { force: true, expected });
      worktreeRemoved = true;
      if (before.worktree) deleted.push(before.worktree.path);
    }
    if (wantsFiles) {
      // Read before the transcripts go: the screenshots they carried are the session's content too (sessions/toolImages.ts).
      const carriers = plan.entries.filter((e) => e.kind === 'transcript' || e.dir).map((e) => e.path);
      await this.o.forgetToolImages?.(carriers)?.catch((err: unknown) => console.warn('[tool-images] could not remove', conversationId, err));
      const done = await this.deleteFootprint(plan.entries);
      deleted.push(...done.deleted);
      blocked.push(...done.blocked);
    }

    // The record goes even when a file could not be deleted, and that is a decision, not an oversight. Keeping it would mean the owner's
    // "delete" did nothing at all for one locked file, would put the session back in the sidebar they just removed it from, and would make
    // every retry hit the same file. Instead the record goes and the result names every path that survived, so the notice can say so, the
    // owner can deal with them in Finder, and MuxCode's own scan (conversations.importDiscovered) can still find the session if they want
    // it back. What must never happen is the silent version: dropping the record AND reporting success over a transcript still on disk.
    this.bgCountsCache.delete(conversationId);
    this.notifications?.forget(conversationId);
    this.o.store.removeConversation(conversationId);
    this.scheduleSummaries();
    return { removed: true, deleted, worktreeRemoved, blocked };
  }

  /**
   * Everything removing `conv` may really delete, and everything that has to stay with the reason why. Ordered by segment index.
   *
   * Per segment it takes the transcript's whole per-session footprint (`sessionFootprint`, TF 3.1 read with TF 3.7's description of the
   * CLI's own retention sweep): the `.jsonl`, every `.jsonl.superseded-*` verbatim copy of it, the `<sid>/` sidecar, the small `<sid>.*`
   * sidecar files, `file-history/<sid>/`, `tasks/<sid>/`, `session-env/<sid>/`, `debug/<sid>.txt` and the tmp mirror.
   *
   * Deletion is refused for: a path outside every profile MuxCode manages (it was not this app's session that wrote it), a transcript
   * ANOTHER conversation in the store still lists, and any symlinked entry (`sessionFootprint` never follows one out). The sharing check
   * is why identity is `dev:ino` of the stat'd file rather than the string (the same idea as TranscriptIndex's `fileKey`): two profiles
   * can reach one transcript through a shared or symlinked `projects/` (TF 3.7), and unlinking it would silently destroy an unrelated
   * session. A session id another conversation lists counts too, because the rest of the footprint is keyed by that id and not by path.
   * Two segments of THIS conversation that reach the same file are planned once.
   */
  private async removalPlan(conv: Conversation): Promise<RemovalPlan> {
    const accounts = this.o.accounts();
    // Claude profiles only: a Grok account's configDir null is ~/.grok, and read as a Claude one it would claim ~/.claude (§2e).
    const profiles = accounts.filter((a) => providerOf(a) === 'claude').map((a) => ({ root: profileDirFor(a.configDir, this.o.home) }));
    // A segment of an account that has since been removed from MuxCode (accounts.forget keeps its profile on disk): MuxCode's own
    // process wrote that session into the config dir the segment recorded, so its copy goes with the rest of the conversation. Only that
    // recorded dir becomes a root, and only once it passes the same check as any config dir (TF 1.3). Never a Grok segment's: its
    // configDir is a Grok home, and its null is ~/.grok, not ~/.claude (§2e).
    for (const seg of conv.segments) {
      if (runsOnDriver(providerOf(seg)) || accounts.some((a) => a.id === seg.accountId)) continue;
      const root = this.segmentProfileRoot(seg);
      if (root && !profiles.some((r) => r.root === root)) profiles.push({ root });
    }
    const tmpRoot = tmpMirrorRoot(os.tmpdir(), process.getuid?.());
    const others = await this.transcriptsOfOtherConversations(conv.id);
    const out: RemovalPlan = { entries: [], blocked: [] };
    const plannedSessions = new Set<string>();
    const plannedPaths = new Set<string>();
    const plan = (footprint: Footprint, alias: string): void => {
      out.blocked.push(...footprint.blocked);
      for (const e of footprint.entries) {
        if (plannedPaths.has(e.path)) continue;
        plannedPaths.add(e.path);
        out.entries.push({ ...e, accountAlias: alias });
      }
    };
    for (const seg of [...conv.segments].sort((a, b) => a.index - b.index)) {
      if (providerOf(seg) === 'grok') {
        // A Grok session's files are its home's (`sessions/<cwd>/<id>/`, TF 10.4), and MuxCode deletes none of them yet (§5.8 Grok fences).
        if (seg.transcriptPath) out.blocked.push({ what: path.dirname(seg.transcriptPath), kind: 'transcript', reason: GROK_SESSION_FILES_KEPT });
        continue;
      }
      if (providerOf(seg) === 'copilot' || providerOf(seg) === 'codex') {
        // MuxCode wrote this session's updates.jsonl. Delete that session folder only, never the provider's home or its files.
        const p = seg.transcriptPath;
        const alias = accounts.find((a) => a.id === seg.accountId)?.alias ?? 'a removed account';
        if (p && (isCopilotTranscriptPath(p) || isCodexTranscriptPath(p))) {
          const dir = path.dirname(p);
          const owner = others.get(path.resolve(p)) ?? others.get(`sid:${seg.claudeSessionId}`);
          if (owner !== undefined) out.blocked.push({ what: dir, kind: 'transcript', reason: `Another session (“${owner}”) uses the same transcript file, so it stays.` });
          else if (!existsSync(dir)) out.blocked.push({ what: dir, kind: 'transcript', reason: 'Already gone from disk.' });
          else if (!plannedPaths.has(dir)) {
            plannedPaths.add(dir);
            out.entries.push({ path: dir, kind: 'transcript', dir: true, sizeBytes: 0, accountAlias: alias });
          }
        }
        continue;
      }
      const alias = accounts.find((a) => a.id === seg.accountId)?.alias ?? 'a removed account';
      // A recorded path the transcript is no longer at: the session id finds it again in the segment's own profile, as locateTranscript
      // does for a resume, so a copy is never reported "already gone" while it sits under another slug.
      const recorded = seg.transcriptPath;
      const p = recorded && existsSync(recorded)
        ? recorded
        : (seg.claudeSessionId ? await findTranscript(seg.configDir, this.o.home, seg.claudeSessionId) : undefined) ?? recorded;
      if (!p) {
        // No transcript recorded or found: what the CLI keys to the session id alone (file-history, tasks, todos, …) still goes.
        const root = this.segmentProfileRoot(seg);
        const sid = seg.claudeSessionId;
        if (!root || !sid || !profiles.some((r) => r.root === root) || others.has(`sid:${sid}`) || plannedSessions.has(`sid:${sid}`)) continue;
        plannedSessions.add(`sid:${sid}`);
        plan(await orphanFootprint(sid, root, tmpRoot), alias);
        continue;
      }
      const profile = profiles.find((r) => isInsideDir(path.join(r.root, 'projects'), p));
      if (!profile) {
        out.blocked.push({ what: p, kind: 'transcript', reason: 'Outside every profile MuxCode manages, so MuxCode does not delete it.' });
        continue;
      }
      const id = await fileIdentity(p);
      const owner = others.get(id.key) ?? others.get(path.resolve(p)) ?? others.get(`sid:${seg.claudeSessionId}`);
      if (owner !== undefined) {
        out.blocked.push({ what: p, kind: 'transcript', reason: `Another session (“${owner}”) uses the same transcript file, so it stays.` });
        continue;
      }
      if (plannedSessions.has(id.key)) continue;                   // two segments of this conversation, one file on disk
      plannedSessions.add(id.key);
      plannedSessions.add(`sid:${seg.claudeSessionId}`);
      const footprint = await sessionFootprint(p, profile.root, tmpRoot);
      plan(footprint, alias);
      // The `.jsonl` itself being gone is worth saying: the rest of the footprint may still be there and is planned above.
      if (!footprint.entries.some((e) => e.path === p)) out.blocked.push({ what: p, kind: 'transcript', reason: 'Already gone from disk.' });
    }
    return out;
  }

  /** The profile root a segment ran in, from its recorded config dir; undefined for a config dir that fails the TF 1.3 check. */
  private segmentProfileRoot(seg: Segment): string | undefined {
    if (seg.configDir === null) return profileDirFor(null, this.o.home);
    try {
      assertValidConfigDir(seg.configDir, this.o.home);
    } catch {
      return undefined;
    }
    return profileDirFor(seg.configDir, this.o.home);
  }

  /**
   * Every transcript every OTHER conversation on record lists, by `dev:ino`, by absolute path and by Claude session id, mapped to that
   * session's title. `everyConversation` and not `listAllConversations`: the latter hides a conversation whose project row is missing
   * (the crash window in removeProject), and a check whose job is to stop a deletion must not be narrower than the records the app can
   * still act on — `getConversation` does not filter, so such a session can still be opened, resumed and removed.
   */
  private async transcriptsOfOtherConversations(exceptId: string): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const c of this.o.store.everyConversation()) {
      if (c.id === exceptId) continue;
      for (const seg of c.segments) {
        if (!seg.transcriptPath) continue;
        const id = await fileIdentity(seg.transcriptPath);
        if (!out.has(id.key)) out.set(id.key, c.title);
        const abs = path.resolve(seg.transcriptPath);
        if (!out.has(abs)) out.set(abs, c.title);
        const sid = `sid:${seg.claudeSessionId}`;
        if (seg.claudeSessionId && !out.has(sid)) out.set(sid, c.title);
      }
    }
    return out;
  }

  /**
   * Deletes each planned path and reports, per path, which of the two happened. Transcripts first, so the conversation text goes even if
   * something later fails. `rm` is given the entry's own kind (`recursive` only for a directory) and never follows a symlink, and the
   * path is checked again afterwards: a swallowed error over a file still on disk is exactly the failure this returns instead.
   */
  private async deleteFootprint(entries: readonly DoomedPath[]): Promise<{ deleted: string[]; blocked: RemovalObstacle[] }> {
    // One deleter for both callers (footprintDelete.ts): a session removal and a storage cleanup must not verify differently.
    const { deleted, blocked } = await deleteFootprintEntries(entries);
    return { deleted, blocked };
  }

  async releaseForTerminal(conversationId: string): Promise<void> {          // stop chat process so the terminal becomes the single writer
    // A Grok session never hands over to a terminal (GROK_NO_TERMINAL): refused before anything stops, so its chat keeps running.
    this.assertClaudeSession(this.conv(conversationId), GROK_NO_TERMINAL);
    const live = this.lives.get(conversationId);
    if (!live) return;
    // During a switch the process being started belongs to the NEW segment: the terminal would pick the wrong session id.
    if (live.switching) throw new Error('This session is switching accounts. Try again when the switch has finished.');
    this.cancelScheduledResume(conversationId);   // the terminal becomes the writer: a later chat resume would collide with it
    this.cancelRespawn(live);
    await this.waitStarting(live);
    if (live.switching) throw new Error('This session is switching accounts. Try again when the switch has finished.');
    await this.stopProcess(live, true, STOP_WAIT_MS);
  }

  /**
   * Additive (§5.8, §5.9): brings a session MuxCode has loaded up to date after something else wrote it, while no chat process runs.
   * TerminalManager calls it when a Claude terminal exits; a conversation record change (a terminal switchAccount segment, a limit end)
   * triggers it too. When the transcripts or segments changed, the history is re-read and sent as a `session.items` `reset` (the newest
   * page plus `earlier`), and the idle state (account, a limit of an account the session no longer runs on) follows the record.
   * A session never loaded, running, starting or switching is left alone. Never rejects.
   */
  refreshHistory(conversationId: string): Promise<void> {
    const live = this.lives.get(conversationId);
    if (!live?.loaded || this.disposed) return Promise.resolve();
    if (live.refreshing) {
      live.refreshAgain = true;
      return live.refreshing;
    }
    const run = (async () => {
      do {
        live.refreshAgain = false;
        if (this.disposed || !this.o.store.getConversation(conversationId) || !this.isIdle(live)) return;
        await this.ensureLoaded(live);
      } while (live.refreshAgain);
    })().catch((e) => console.warn('[SessionManager] refreshing the history failed', errorMessage(e))).finally(() => {
      if (live.refreshing === run) live.refreshing = undefined;   // settles after `refreshing` was set, even when nothing awaited
    });
    live.refreshing = run;
    return run;
  }

  dispose(): Promise<void> {
    this.disposing ??= (async () => {
      this.disposed = true;
      this.o.git.off('changed', this.onGitChanged);
      this.o.store.off('conversation', this.onConversationChanged);
      this.o.store.off('projects', this.onStoreChanged);
      this.cancel(this.summariesTimer);
      this.summariesTimer = undefined;
      this.cancel(this.limitTimer);
      this.limitTimer = undefined;
      await Promise.all([...this.lives.values()].map(async (live) => {
        this.cancel(live.resumeTimer);
        live.resumeTimer = undefined;
        this.cancel(live.bgTimer);
        live.bgTimer = undefined;
        await live.starting?.catch(() => undefined);
        try {
          await this.stopProcess(live, true, DISPOSE_WAIT_MS);
        } catch (e) {
          console.error('[SessionManager] stopping a session failed', e);
        }
        this.flushItems(live);
      }));
      for (const t of this.timers) clearTimeout(t);
      this.timers.clear();
    })();
    return this.disposing;
  }

  /** @internal Test seam: timers armed by this manager that have neither fired nor been cleared. */
  activeTimerCount(): number {
    return this.timers.size;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // internals: entries, history, events

  private conv(id: string): Conversation {
    const c = this.o.store.getConversation(id);
    if (!c) throw new Error(`Unknown conversation: ${id}`);
    return c;
  }

  /**
   * Archived means read-only, not merely hidden: nothing may start or queue work on a session that is in no list until it is restored.
   * `open`, `rename`, `tasks`, `previewRemove` and `remove` deliberately do NOT use this — an archived session must stay readable and
   * deletable, which is the whole point of the Archived list (§5.8).
   */
  private assertNotArchived(id: string): Conversation {
    const c = this.conv(id);
    if (c.archived) throw new Error(ARCHIVED_MESSAGE);
    return c;
  }

  private removableWorktree(conversationId: string): { conv: Conversation; worktree: NonNullable<Conversation['worktree']> } {
    const conv = this.conv(conversationId);
    if (!conv.worktree) throw new Error('This session has no worktree');
    if (!conv.worktree.createdByApp) throw new Error('Only worktrees created by MuxCode can be removed here');
    return { conv, worktree: conv.worktree };
  }

  private assertNotDisposed(): void {
    if (this.disposed) throw new Error('MuxCode is shutting down');
  }

  /**
   * Latest segment's account, else initialAccountId / project default, else the settings default, else the first ready Claude account
   * (a Grok one is never picked for a session that named none, §5.8 Grok fences).
   */
  private accountIdFor(conv: Conversation): string | undefined {
    return this.o.store.currentAccountId(conv.id) ?? this.o.settings().defaultAccountId
      ?? this.o.accounts().find((a) => a.status === 'ready' && providerOf(a) === 'claude')?.id;
  }

  /**
   * Nothing that runs `claude` for a session, or moves one, takes a Grok account or a Grok segment (§2e, §5.8 Grok fences): the Grok
   * home would become CLAUDE_CONFIG_DIR, its session id `claude --resume`'s. Throws GROK_SESSIONS_UNAVAILABLE when any of `tagged` is Grok.
   */
  private assertNoGrok(...tagged: (ProviderTagged | null | undefined)[]): void {
    const refusal = grokSessionsUnavailable(...tagged) ?? copilotSessionsUnavailable(...tagged) ?? codexSessionsUnavailable(...tagged);
    if (refusal) throw new Error(refusal);
  }

  /**
   * The provider a session runs on (§2e, LiveSessionState.provider's rule): its latest segment's, else the account it would start on
   * (accountIdFor's).
   */
  private providerOfSession(conv: Conversation): AgentProvider {
    const latest = this.o.store.latestSegment(conv.id);
    return providerOf(latest ?? this.accountOf(conv));
  }

  /** The account a session runs on: its latest segment's, else accountIdFor's; undefined when it is not (or no longer) connected. */
  private accountOf(conv: Conversation): Account | undefined {
    const id = this.accountIdFor(conv);
    return id ? this.o.accounts().find((a) => a.id === id) : undefined;
  }

  /**
   * Grok sessions are on (§5.8 Grok sessions): `grokBinary` was resolved (AppInfo.grokBinary present, what every client reads). Without
   * it every path that would start or run one refuses with GROK_SESSIONS_UNAVAILABLE. A resolve that found no grok still counts: a start
   * then refuses with its `warning` (spawnGrok), and a Grok session can still move to a Claude account.
   */
  private assertGrokSessions(): void {
    if (this.o.grokBinary?.() === undefined) throw new Error(GROK_SESSIONS_UNAVAILABLE);
  }

  /** A message for a Grok session: Grok sessions on, and not a refused command (grokMessageRefusal, grok design D12). */
  private assertGrokMessage(text: string): void {
    this.assertGrokSessions();
    const refused = grokMessageRefusal(text);
    if (refused !== undefined) throw new Error(refused);
  }

  /** Stores a Grok pick in agentSettings.grok, keeping what else is set there (§2e: a patch replaces the whole value). */
  private setGrokSettings(conversationId: string, patch: { model?: string; effort?: EffortLevel | null }): void {
    const conv = this.conv(conversationId);
    this.o.store.updateConversation(conversationId, { agentSettings: { ...conv.agentSettings, grok: { ...conv.agentSettings?.grok, ...patch } } });
  }

  /** Stores a Copilot pick in agentSettings.copilot, keeping what else is set there (§2e: a patch replaces the whole value). */
  private setCopilotSettings(conversationId: string, patch: { model?: string; effort?: EffortLevel | null }): void {
    const conv = this.conv(conversationId);
    this.o.store.updateConversation(conversationId, { agentSettings: { ...conv.agentSettings, copilot: { ...conv.agentSettings?.copilot, ...patch } } });
  }

  /**
   * Copilot sessions are on: `copilotBinary` was resolved (AppInfo.copilotBinary present). Without it every path that would start or
   * run one refuses with COPILOT_SESSIONS_UNAVAILABLE. A resolve that found no copilot still counts: a start then refuses with its
   * `warning` (spawnCopilot), and a Copilot session can still move to a Claude account.
   */
  private assertCopilotSessions(): void {
    if (this.o.copilotBinary?.() === undefined) throw new Error(COPILOT_SESSIONS_UNAVAILABLE);
  }

  /** Stores a Codex pick in agentSettings.codex, keeping what else is set there. */
  private setCodexSettings(conversationId: string, patch: { model?: string; effort?: EffortLevel | null }): void {
    const conv = this.conv(conversationId);
    this.o.store.updateConversation(conversationId, { agentSettings: { ...conv.agentSettings, codex: { ...conv.agentSettings?.codex, ...patch } } });
  }

  /** Codex sessions are on: `codexBinary` was resolved. As assertCopilotSessions. */
  private assertCodexSessions(): void {
    if (this.o.codexBinary?.() === undefined) throw new Error(CODEX_SESSIONS_UNAVAILABLE);
  }

  /** A message for a Codex session: Codex sessions on, and not a refused command. */
  private assertCodexMessage(text: string): void {
    this.assertCodexSessions();
    const refused = codexMessageRefusal(text);
    if (refused) throw new Error(refused);
  }

  /** A message for a Copilot session: Copilot sessions on, and not a refused command. */
  private assertCopilotMessage(text: string): void {
    this.assertCopilotSessions();
    const refused = copilotMessageRefusal(text);
    if (refused !== undefined) throw new Error(refused);
  }

  /** A Claude-only control on a session whose provider does not have it (§2e PROVIDER_CAPS). Grok keeps its own wording. */
  private refuseOnGrok(conv: Conversation, feature: ProviderFeature): void {
    const reason = featureUnavailableReason(feature, this.providerOfSession(conv));
    if (reason) throw new Error(reason);
  }

  /**
   * assertNoGrok for a session: its latest segment, and the account it runs on (the latest segment's, else accountIdFor's).
   * `message` replaces the Grok refusal (the terminal's GROK_NO_TERMINAL). A Copilot session gets COPILOT_NO_TERMINAL for that one
   * call, and its own refusal otherwise, so a Copilot id is never handed to `claude --resume`.
   */
  private assertClaudeSession(conv: Conversation, message?: string): void {
    const latest = this.o.store.latestSegment(conv.id);
    const accountId = latest?.accountId ?? this.accountIdFor(conv);
    const account = accountId ? this.o.accounts().find((a) => a.id === accountId) : undefined;
    const grokRefusal = grokSessionsUnavailable(latest, account);
    if (grokRefusal) throw new Error(message ?? grokRefusal);
    const copilotRefusal = copilotSessionsUnavailable(latest, account);
    if (copilotRefusal) throw new Error(message === GROK_NO_TERMINAL ? COPILOT_NO_TERMINAL : message ?? copilotRefusal);
    const codexRefusal = codexSessionsUnavailable(latest, account);
    if (codexRefusal) throw new Error(message === GROK_NO_TERMINAL ? CODEX_NO_TERMINAL : message ?? codexRefusal);
  }

  private requireAccount(id: string | undefined): Account {
    const account = id ? this.o.accounts().find((a) => a.id === id) : undefined;
    if (!account) throw new Error(id ? `Unknown account: ${id}` : 'No account is selected for this session');
    return account;
  }

  private assertConnected(a: Account): void {
    if (a.status === 'needs_signin' || a.status === 'error') throw new Error(notConnectedText(a));
  }

  /** An unexpired block on the account that limits `model` (a model-scoped block still lets other models run, TF 4.5). */
  private assertNotBlocked(a: Account, model: string | undefined): void {
    const now = this.now();
    const block = activeBlockFor(this.o.usage.getAll(), a.id, model, now);
    if (!block) return;
    throw new Error(`${a.alias} is limited${block.resetsAt !== null ? ` · ${formatResetsIn(block.resetsAt, now)}` : ''}`);
  }

  /** continueOn after every await before its target runs: a `stop` meanwhile (switchAborted), an archived or removed session cancel it. */
  private assertSwitchGoesOn(live: Live): void {
    const conv = this.o.store.getConversation(live.id);
    if (!conv) throw new Error('This session was removed');
    if (live.switchAborted || conv.archived) throw new Error(SWITCH_CANCELLED_MESSAGE);
  }

  private getLive(id: string): Live {
    let live = this.lives.get(id);
    if (live) return live;
    const conv = this.conv(id);
    const state: LiveSessionState = {
      conversationId: id, phase: 'closed', mode: 'chat', accountId: this.accountIdFor(conv) ?? '', permissionMode: conv.permissionMode,
      pendingPermissions: [],
    };
    // §2e: a Grok or Copilot session says so, and shows its own model (agentSettings); a Claude state carries no tag, as before.
    const sessionProvider = this.providerOfSession(conv);
    if (runsOnDriver(sessionProvider)) {
      state.provider = sessionProvider;
      const model = sessionModelSettings(conv, sessionProvider).model;
      if (model) state.model = model;
    } else if (conv.model) state.model = conv.model;
    const limit = this.restingLimit(conv);
    if (limit) {
      state.phase = 'limited';
      state.limit = limit;
    }
    live = {
      id, state, tx: createTranscriptState({ images: this.o.toolImages }), loaded: false, newSegment: false, stopping: false, switching: false, turnRunning: false, authFailed: false,
      denied: new Set(), pendingItems: new Map(), pendingRemoved: new Set(), turnWaiters: [], bg: createBackgroundState(), queue: [],
      outstanding: new Set(),
    };
    this.lives.set(id, live);
    this.syncComputerState(live);
    return live;
  }

  /**
   * The limit of a session no process runs (e.g. after an app restart): its latest segment ended on a limit and the usage monitor
   * still holds an unexpired block for that account that applies to the session's model.
   */
  private restingLimit(conv: Conversation, states?: AccountUsageState[]): LimitBlock | undefined {
    const latest = conv.segments.reduce<Segment | undefined>((a, b) => (!a || b.index > a.index ? b : a), undefined);
    if (!latest || !isLimitEndReason(latest.endReason)) return undefined;
    const block = (states ?? this.o.usage.getAll()).find((x) => x.accountId === latest.accountId)?.block;
    if (!block || (block.resetsAt !== null && block.resetsAt <= this.now()) || !blockApplies(block, conv.model)) return undefined;
    return { ...block };
  }

  /**
   * Account / permission mode / model of a session without a process follow the stored conversation. A limit of an account the session no
   * longer runs on (a Claude terminal continued it on another account, §5.9 switchAccount) is dropped with that account's warning, cost
   * and context size. Returns whether anything changed.
   */
  private syncIdleState(live: Live, conv: Conversation): boolean {
    const before = JSON.stringify(live.state);
    const accountId = this.accountIdFor(conv) ?? live.state.accountId;
    if (accountId !== live.state.accountId) {
      delete live.state.warning;
      delete live.state.costUsd;
      delete live.state.contextTokens;
    }
    live.state.accountId = accountId;
    live.state.permissionMode = conv.permissionMode;
    const idleProvider = this.providerOfSession(conv);
    if (idleProvider === 'grok') {
      live.state.provider = 'grok';
      const model = sessionModelSettings(conv, 'grok').model;
      if (model) live.state.model = model;
    } else if (idleProvider === 'copilot' || idleProvider === 'codex') {
      live.state.provider = idleProvider;
      delete live.state.inheritedPermissionMode;   // Grok only (§2 LiveSessionState)
      const model = sessionModelSettings(conv, idleProvider).model;
      if (model) live.state.model = model;
    } else {
      delete live.state.provider;
      delete live.state.inheritedPermissionMode;   // Grok only (§2 LiveSessionState): an engine that ran before a handoff onto Claude
      if (conv.model) live.state.model = conv.model;
    }
    const current = this.o.store.currentAccountId(conv.id);
    if (live.state.limit && current && live.state.limit.accountId !== current) {
      delete live.state.limit;
      if (live.state.phase === 'limited') live.state.phase = 'closed';
    }
    return JSON.stringify(live.state) !== before;
  }

  /**
   * Claude's process runs (grok design D2). The guard of everything only a Claude process has: its control requests (rename_session,
   * stop_task, get_task_output, mcp_call, get_context_usage) and its launch flags (Chrome, the agent browser, computer control). A Grok
   * session never passes it, as `live.proc` is never set for one.
   */
  private claudeAlive(live: Live): boolean {
    return !!live.proc && !live.proc.exited;
  }

  /**
   * Either engine runs: Claude's process or another provider's driver (grok design D2). The guard of everything generic — the queue, the
   * phases, the spawn guards (one engine per session, §0 rule 6), respawns, limits and summaries — so none of it stalls for a driver. A
   * method that then talks to the engine splits on `live.agent` first. The completeness pin (tests/unit/main/sessions/agentSeam.pin.test.ts)
   * holds every call site of both to its class.
   */
  private agentAlive(live: Live): boolean {
    return this.claudeAlive(live) || (!!live.agent && !live.agent.exited);
  }

  /** No process runs, starts or is being switched to: the stored conversation and the transcripts on disk are the truth. */
  private isIdle(live: Live): boolean {
    return !this.agentAlive(live) && !live.starting && !live.switching;
  }

  /**
   * For an idle session: syncs the idle state with the record, and marks loaded items stale when the history key changed (a terminal, a
   * switchAccount segment or another app wrote the session since they were read). Emits `session.state` when the state changed.
   */
  private async checkFresh(live: Live): Promise<void> {
    if (!this.isIdle(live)) return;
    let conv = this.o.store.getConversation(live.id);
    if (!conv) return;
    let changed = false;
    if (live.loaded && !live.loading) {
      const key = await this.historyKey(conv);
      conv = this.o.store.getConversation(live.id);
      if (!conv || !this.isIdle(live)) return;
      if (live.loaded && !live.loading && live.historyKey !== key) {
        live.loaded = false;
        live.stale = true;
        // The context size of the last chat turn is older than the transcript tail now (contextTokens() falls back to the tail).
        if (live.state.contextTokens !== undefined) {
          delete live.state.contextTokens;
          changed = true;
        }
      }
    }
    if (this.syncIdleState(live, conv) || changed) this.emitState(live);
  }

  private async ensureLoaded(live: Live): Promise<void> {
    await this.checkFresh(live);
    while (!live.loaded) {
      if (!live.loading) {
        const p = this.loadHistory(live).finally(() => {
          if (live.loading === p) live.loading = undefined;
        });
        live.loading = p;
      }
      await live.loading;
    }
  }

  private async loadHistory(live: Live): Promise<void> {
    const conv = this.conv(live.id);
    const key = await this.historyKey(conv);            // taken before reading: a write during the read changes it again
    const items = await loadConversationItems(conv.segments, undefined, undefined, { images: this.o.toolImages, readerFor });
    const reload = live.stale === true;
    live.stale = false;
    if (this.agentAlive(live) || live.starting) {
      // A process started while the transcripts were read: its items are newer.
      live.loaded = true;
      live.historyKey = undefined;
      return;
    }
    this.flushItems(live);
    // Grok: the segments whose history holds a prompt are written (spawnGrok's transcriptWritten); a later read that finds less keeps them.
    for (const seg of conv.segments) {
      if ((runsOnDriver(providerOf(seg))) && items.some((i) => i.kind === 'user' && i.segmentIndex === seg.index)) (live.sentOn ??= new Set()).add(seg.id);
    }
    // no `internal`: the reducer rebuilds its tool map
    live.tx = { items, index: new Map(items.map((it, i) => [it.id, i])), ...(this.o.toolImages ? { images: this.o.toolImages } : {}) };
    live.denied.clear();
    live.loaded = true;
    live.historyKey = key;
    if (reload) {
      // Items shown from the earlier read are outdated (e.g. turns typed in a Claude terminal): replace them in every window.
      const page = historyWindow(items, items.length, HISTORY_PAGE_ITEMS);
      this.emitEvent({ type: 'session.items', conversationId: live.id, items: page.items, reset: true, ...(page.earlier ? { earlier: page.earlier } : {}) });
      this.scheduleSummaries();
    }
  }

  /**
   * What the loaded history depends on: every segment (ids, paths, end, handoff data) and what its provider's reader reads (statKey: a
   * Claude transcript's and subagents dir's size + mtime, a Grok session's `updates.jsonl`'s).
   */
  private async historyKey(conv: Conversation): Promise<string> {
    const parts = await Promise.all([...conv.segments].sort((a, b) => a.index - b.index)
      .map(async (seg) => segmentKey(seg, await readerFor(seg).statKey(seg))));
    return parts.join('\n');
  }

  /** historyKey, synchronously: taken in onExit, before a Claude terminal (which waits for the exit) can write the session. */
  private historyKeySync(conv: Conversation): string {
    return [...conv.segments].sort((a, b) => a.index - b.index).map((seg) => segmentKey(seg, readerFor(seg).statKeySync(seg))).join('\n');
  }

  private async waitStarting(live: Live): Promise<void> {
    while (live.starting) await live.starting.catch(() => undefined);
  }

  private async ensureProcess(live: Live, start: () => Promise<void>): Promise<void> {
    for (;;) {
      if (live.starting) {
        await live.starting.catch(() => undefined);
        continue;
      }
      if (this.agentAlive(live)) return;
      const p = start();
      live.starting = p;
      try {
        await p;
      } finally {
        if (live.starting === p) live.starting = undefined;
      }
      return;
    }
  }

  private emitEvent(e: MuxEvent): void {
    try {
      this.emit('event', e);
    } catch (err) {
      console.error('[SessionManager] an event listener threw', err);
    }
  }

  /**
   * A notice for the owner. `conversationId` (required, so a new call site has to choose) names the session it is about: the window that
   * holds that session shows it, prefixed with the session's title wherever that session is not what the window shows (§5.10 session
   * windows). null: about MuxCode itself (every notice here today is about one session).
   */
  private notice(level: 'info' | 'warn' | 'error', message: string, conversationId: string | null): void {
    this.emitEvent({ type: 'notice', level, message, ...(conversationId !== null ? { conversationId } : {}) });
  }

  private emitState(live: Live, o: { summaries?: boolean } = {}): void {
    this.emitEvent({ type: 'session.state', state: structuredClone(live.state) });
    // Every mode change (the owner, a phone, the CLI's init, bypass switched off in Settings) is emitted here: computer control hears of
    // each, so a grant bypass mode gave never outlives it (§5.21). After the event, since the host may emit a computer state of its own.
    const mode = live.state.permissionMode;
    if (this.computerModes.get(live.id) !== mode) {
      this.computerModes.set(live.id, mode);
      try {
        this.o.computer?.permissionModeChanged?.(live.id, mode);
      } catch (e) {
        console.error('[SessionManager] computer permissionModeChanged threw', e);
      }
    }
    // The dock badge counts sessions waiting for the owner, and every path that adds or clears a card ends here (answered, cancelled,
    // the turn ending, a limit, the process exiting). Hooking the one choke point is why no card can leave the badge stuck (§5.8b).
    this.notifications?.waiting(live.id, live.state.pendingPermissions.length);
    if (o.summaries !== false) this.scheduleSummaries();
  }

  /** Where an event happened, for the notification headline: the project's name and the session's title. */
  private where(conversationId: string): { project?: string; session?: string } {
    const conv = this.o.store.getConversation(conversationId);
    if (!conv) return {};
    const project = this.o.store.getProject(conv.projectId);
    return { ...(project ? { project: project.name } : {}), session: conv.title };
  }

  /**
   * A turn ended: tell the owner, once. `turnNotify` is armed when the prompt goes out and spent here, so a CLI that sends both a
   * `result` and a `session_state_changed: idle` still pings once. It only fires when the session really came to rest: a limit, an
   * error, a switch, a message still queued or an owner-pressed Stop each have their own story, and none of them is "Claude finished".
   * A restart queued for the turn's end is not one of them: the callers ring before it runs, and one deferred behind background work
   * would otherwise swallow the news for as long as that work runs. A turn that ends while the owner is in the app is silent anyway —
   * §5.8b only notifies turns while unfocused.
   */
  private maybeNotifyTurnEnd(live: Live): void {
    if (!live.turnNotify || live.turnRunning) return;
    if (live.switching || live.stopping || live.respawning) return;
    if (live.queue.length || live.state.phase !== 'idle') return;
    live.turnNotify = false;
    this.notify('turn', live.id, TURN_DONE_BODY);
  }

  /** Raises one notification event. The service decides whether it is shown; a listener that throws never breaks a turn. */
  private notify(kind: NotifyKind, conversationId: string, body: string): void {
    if (!this.notifications) return;
    try {
      this.notifications.notify({ kind, conversationId, ...this.where(conversationId), body });
    } catch (e) {
      console.error('[SessionManager] notifications threw', e);
    }
  }

  private later(fn: () => void, ms: number, unref = true): NodeJS.Timeout {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, Math.max(0, Math.min(ms, 2 ** 31 - 1)));
    if (unref) t.unref?.();
    this.timers.add(t);
    return t;
  }

  private cancel(t: NodeJS.Timeout | undefined): void {
    if (!t) return;
    clearTimeout(t);
    this.timers.delete(t);
  }

  /**
   * `summaries.changed`, throttled to one recompute per SUMMARIES_DEBOUNCE_MS — **with a leading edge**. Without one the typical case
   * was the worst case: the first change in a quiet window armed a fresh 500 ms timer, so a phone parked on the Sessions list always
   * paid the full half second for a lone status change, which is the only case that matters on that screen. The window still exists
   * for the reason it was added — it stops a full N-session recompute per streaming frame — it just no longer delays the first one.
   * A 0 ms timer rather than a synchronous emit, so the several callers that fire in one tick (emitState, the store's 'conversation'
   * event, a git change) still collapse into one recompute, and the dock badge's own synchronous path off emitState is left alone.
   *
   * Two guards on the way out. Only the newest recompute may emit: two windows can have two summaries() in flight, they await a real
   * `git status`, and the slower one resolving last would silently roll a phone's list back, because `summaries.changed` is a full
   * replace. And an array byte-identical to the last one is not emitted at all, so a trigger that moved nothing a summary carries —
   * a project opened, a `git.changed` whose counts did not move — no longer costs a phone a frame. It does NOT suppress an
   * `updatedAt` bump: that is in the payload and really did change. Note this makes the event conditional for the RENDERER too:
   * nothing treats it as a liveness poke today (every consumer patches from the payload), but it is a behaviour change outside the
   * remote path.
   */
  private scheduleSummaries(): void {
    if (this.disposed || this.summariesTimer) return;
    const wait = Math.max(0, Math.min(SUMMARIES_DEBOUNCE_MS, this.lastSummariesAt + SUMMARIES_DEBOUNCE_MS - this.now()));
    this.summariesTimer = this.later(() => {
      this.summariesTimer = undefined;
      // The window paces the recompute, not the emit: stamped here rather than after the emit, so a suppressed identical array cannot
      // re-open it and let a burst of no-op triggers run summaries() — and a cold `git status` per cwd — on every one of them.
      this.lastSummariesAt = this.now();
      const seq = ++this.summariesSeq;
      this.summaries().then((summaries) => {
        if (this.disposed || seq !== this.summariesSeq) return;
        const json = JSON.stringify(summaries);
        if (json === this.lastSummariesJson) return;   // nothing visible changed: no event, no frame, no radio
        this.lastSummariesJson = json;
        this.emitEvent({ type: 'summaries.changed', summaries });
      }, (err) => console.error('[SessionManager] summaries failed', err));
    }, wait);
  }

  private gitStatusCached(cwd: string): Promise<GitStatus | undefined> {
    const now = this.now();
    const hit = this.gitCache.get(cwd);
    if (hit && now - hit.at < GIT_STATUS_TTL_MS) return hit.status;
    const status = this.o.git.status(cwd).catch(() => undefined);
    const entry: { at: number; status: Promise<GitStatus | undefined>; value?: GitStatus } = { at: now, status };
    this.gitCache.set(cwd, entry);
    void status.then((value) => {
      if (value) entry.value = value;
    });
    return status;
  }

  /**
   * git.status answered for `cwd` (the Changes panel, the Git tab, Home, Mission Control's watches): summaries use that answer from now on
   * rather than an older cached one, and summaries.changed goes out again when a session in that folder would show other counts or another
   * branch. Without this, a folder nobody watched kept its old counts on Mission Control, the toolbar and the palette (§5.8 summaries).
   */
  noteGitStatus(cwd: string, status: GitStatus): void {
    if (this.disposed) return;
    const prev = this.gitCache.get(cwd);
    this.gitCache.set(cwd, { at: this.now(), status: Promise.resolve(status), value: status });
    if (prev?.value && gitCountsKey(prev.value) === gitCountsKey(status)) return;
    if (this.o.store.listAllConversations().some((c) => c.cwd === cwd)) this.scheduleSummaries();
  }

  /** Activity of a session without loaded items: from the latest transcript's tail (cached by size + mtime). */
  private async tailActivity(c: Conversation): Promise<SessionActivity | undefined> {
    const latest = c.segments.reduce<Segment | undefined>((a, b) => (!a || b.index > a.index ? b : a), undefined);
    if (!latest) return undefined;
    let key: string;
    try {
      const st = await fsp.stat(latest.transcriptPath);
      key = `${st.size}:${st.mtimeMs}:${latest.endReason ?? ''}`;
    } catch {
      return undefined;
    }
    const hit = this.tailCache.get(latest.transcriptPath);
    if (hit?.key === key) return hit.activity;
    const { items } = await readerFor(latest).tail(latest, { items: true });
    const activity = activityFromItems(items ?? []);
    this.tailCache.set(latest.transcriptPath, { key, activity });
    return activity;
  }

  private mcpLister(): (account: Account, cwd: string) => Promise<McpServerInfo[]> {
    return this.o.mcpServers ?? ((a, cwd) => listMcpServers({ configDir: a.configDir, home: this.o.home, cwd }));
  }

  // ---------------------------------------------------------------------------------------------------------------
  // internals: background work (sub-agents / workflows; §B, research-agents §1–2)

  /** Every segment's transcript dir `projects/<slug>/<sid>` (deduped across profiles) — where the CLI writes this session's sub-agents/workflows. */
  private sessionDirs(conv: Conversation): string[] {
    const set = new Set<string>();
    for (const seg of conv.segments) {
      // A Grok segment's background work is not read (its format is unknown, TF 10.9). A Copilot segment's file is MuxCode's ACP log, not a Claude sidecar.
      if (!seg.transcriptPath || runsOnDriver(providerOf(seg))) continue;
      set.add(path.join(path.dirname(seg.transcriptPath), path.basename(seg.transcriptPath, '.jsonl')));
    }
    return [...set];
  }

  private async backgroundDiskFor(conversationId: string, parentAlive: boolean): Promise<BackgroundTask[]> {
    const conv = this.o.store.getConversation(conversationId);
    if (!conv) return [];
    const dirs = this.sessionDirs(conv);
    if (dirs.length === 0) return [];
    return backgroundDisk({ dirs, parentAlive, now: this.now() }).catch((e) => {
      console.warn('[SessionManager] background disk read failed', errorMessage(e));
      return [] as BackgroundTask[];
    });
  }

  /** Whether a live CLI process (chat or a terminal TUI) still holds any of this session's ids (research-agents §4.4). */
  private async parentAliveFromDisk(conversationId: string): Promise<boolean> {
    const conv = this.o.store.getConversation(conversationId);
    if (!conv) return false;
    for (const sid of new Set(conv.segments.map((s) => s.claudeSessionId).filter(Boolean))) {
      const holders = await this.o.index.findLiveHolders(sid).catch(() => []);
      if (holders.length > 0) return true;
    }
    return false;
  }

  /** Resolves a sub-agent transcript file (`agent-<id>.jsonl`) across the session's dirs; a workflow agent lives under `subagents/workflows/<runId>/`. */
  private async locateAgentTranscript(conversationId: string, agentId: string, runId: string | undefined): Promise<string | undefined> {
    const conv = this.o.store.getConversation(conversationId);
    if (!conv) return undefined;
    // agentId / runId arrive from the renderer and the CLI wire (task_started.task_id, workflow_progress.agentId, runId). Reject any
    // that could escape the session dir BEFORE joining them into a path — a traversal here would read an arbitrary .jsonl on disk,
    // e.g. another account's chat transcript (real names/emails), violating "never read a profile the app did not create".
    if (!isSafeIdSegment(agentId) || (runId !== undefined && !isSafeIdSegment(runId))) return undefined;
    const file = `agent-${agentId}.jsonl`;
    for (const dir of this.sessionDirs(conv)) {
      const base = path.join(dir, 'subagents');
      const direct = runId ? path.join(base, 'workflows', runId, file) : path.join(base, file);
      if (isInsideDir(base, direct) && existsSync(direct)) return direct;
      if (!runId) {
        // A workflow agent whose runId was not supplied: scan the run dirs for its file.
        let runIds: string[] = [];
        try {
          runIds = await fsp.readdir(path.join(base, 'workflows'));
        } catch {
          runIds = [];
        }
        for (const rid of runIds) {
          if (!isSafeIdSegment(rid)) continue;
          const p = path.join(base, 'workflows', rid, file);
          if (isInsideDir(base, p) && existsSync(p)) return p;
        }
      }
    }
    return undefined;
  }

  /** session.background throttle (§B): a task_notification flushes at once; anything else coalesces to at most one emit per BG_THROTTLE_MS. */
  private scheduleBackgroundEmit(live: Live, flush: boolean): void {
    if (this.disposed) return;
    if (flush) {
      this.cancel(live.bgTimer);
      live.bgTimer = undefined;
      void this.emitBackground(live);
      return;
    }
    if (live.bgTimer) return;
    const since = this.now() - (live.bgLastEmit ?? 0);
    const wait = since >= BG_THROTTLE_MS ? 0 : BG_THROTTLE_MS - since;
    live.bgTimer = this.later(() => {
      live.bgTimer = undefined;
      void this.emitBackground(live);
    }, wait, false);
  }

  /** Materialise the merged (live-wins) task list, update the live counts, emit session.background, and refresh summaries on a running-count change. */
  private async emitBackground(live: Live): Promise<void> {
    if (this.disposed || this.lives.get(live.id) !== live) return;
    live.bgLastEmit = this.now();
    const parentAlive = this.agentAlive(live);
    const disk = await this.backgroundDiskFor(live.id, parentAlive);
    if (this.disposed || this.lives.get(live.id) !== live) return;
    // Re-sample liveness AFTER the disk await and materialise the live tasks then: the process may have exited (or another emit may
    // have overtaken us) while we awaited, and a late emit must not publish a stale 'running' snapshot as the final state — that would
    // leave the Agents panel showing live tasks with a dead Stop button until the next frame or a refetch.
    const parentAliveNow = this.agentAlive(live);
    // The disk meta's static facts (model, worktree…) go onto the reducer's own task, not just this merge: the disk reader only lists an
    // agent while it can tell it runs, so a fill at merge time would vanish once the agent finished or went quiet (TF 5.8).
    applyDiskAgentMeta(live.bg, disk);
    const liveTasks = materialiseBackground(live.bg, { parentAlive: parentAliveNow });
    const tasks = mergeBackgroundTasks(liveTasks, disk);
    // A session that has never had any background task (a plain chat turn: its process's first system/init reports a change once; or the
    // empty level signal the CLI sends after a repeated initialize) stays untouched — no session.background and no backgroundTasks on its
    // state/summary. Once any task exists, `total` keeps this truthy.
    if (tasks.length === 0 && !live.state.backgroundTasks) return;
    const counts = backgroundCounts(tasks);
    const prevRunning = live.state.backgroundTasks?.running;
    live.state.backgroundTasks = counts;
    this.emitEvent({ type: 'session.background', conversationId: live.id, tasks });
    if (prevRunning !== counts.running) this.scheduleSummaries();
  }

  /**
   * Bounded background-task counts for summaries() (§B): live counts when a chat process runs; otherwise a disk check gated on a live
   * parent, with a cheap fast-path (no subagents/workflows dir -> no background work) and a short TTL cache so repeated summaries stay cheap.
   */
  private async diskBackgroundCounts(conv: Conversation): Promise<{ running: number; total: number } | undefined> {
    const dirs = this.sessionDirs(conv).filter((d) => existsSync(path.join(d, 'subagents')) || existsSync(path.join(d, 'workflows')));
    if (dirs.length === 0) return undefined; // never ran background work: cheap fast-path
    const sig = dirs.map((d) => `${d}:${dirStatSig(path.join(d, 'subagents'))}:${dirStatSig(path.join(d, 'workflows'))}`).join('|');
    const now = this.now();
    const hit = this.bgCountsCache.get(conv.id);
    if (hit && hit.sig === sig && now - hit.at < BG_COUNTS_TTL_MS) return hit.counts;
    const parentAlive = await this.parentAliveFromDisk(conv.id);
    const tasks = await backgroundDisk({ dirs, parentAlive, now: this.now() }).catch(() => [] as BackgroundTask[]);
    const raw = backgroundCounts(tasks);
    const counts = raw.running === 0 && raw.total === 0 ? undefined : raw; // nothing to show -> leave the summary field absent
    this.bgCountsCache.set(conv.id, { at: now, sig, counts });
    return counts;
  }

  private putItem(live: Live, item: ChatItem): void {
    const tx = live.tx;
    const at = tx.index.get(item.id);
    if (at !== undefined && tx.items[at]?.id === item.id) {
      tx.items[at] = item;
      return;
    }
    const found = tx.items.findIndex((i) => i.id === item.id);
    if (found >= 0) {
      tx.items[found] = item;
      tx.index.set(item.id, found);
    } else {
      tx.index.set(item.id, tx.items.length);
      tx.items.push(item);
    }
  }

  private queueItems(live: Live, items: ChatItem[], urgent: boolean): void {
    for (const it of items) {
      live.pendingItems.set(it.id, it);
      live.pendingRemoved.delete(it.id);
    }
    if (live.pendingItems.size === 0 && live.pendingRemoved.size === 0) return;
    if (urgent) {
      this.flushItems(live);
      return;
    }
    live.flushTimer ??= this.later(() => {
      live.flushTimer = undefined;
      this.flushItems(live);
    }, STREAM_FLUSH_MS, false);
  }

  /** Retracted items (reducer takeRemovedIds): dropped from the queue and sent as `removedIds` right away. */
  private queueRemovals(live: Live, ids: string[]): void {
    if (ids.length === 0) return;
    for (const id of ids) {
      live.pendingItems.delete(id);
      live.pendingRemoved.add(id);
    }
    this.flushItems(live);
  }

  private flushItems(live: Live): void {
    this.cancel(live.flushTimer);
    live.flushTimer = undefined;
    if (live.pendingItems.size === 0 && live.pendingRemoved.size === 0) return;
    const items = [...live.pendingItems.values()];
    const removedIds = [...live.pendingRemoved];
    live.pendingItems.clear();
    live.pendingRemoved.clear();
    this.emitEvent({ type: 'session.items', conversationId: live.id, items, ...(removedIds.length ? { removedIds } : {}) });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // internals: processes

  private markActive(live: Live, accountId: string): void {
    if (live.accountActive === accountId) return;
    this.unmarkActive(live);
    live.accountActive = accountId;
    const n = (this.activeAccounts.get(accountId) ?? 0) + 1;
    this.activeAccounts.set(accountId, n);
    if (n === 1) this.o.usage.markActive(accountId, true);    // TF 4.7: live sessions report usage; no polling
  }

  private unmarkActive(live: Live): void {
    const id = live.accountActive;
    if (!id) return;
    live.accountActive = undefined;
    const n = (this.activeAccounts.get(id) ?? 1) - 1;
    if (n > 0) this.activeAccounts.set(id, n);
    else {
      this.activeAccounts.delete(id);
      this.o.usage.markActive(id, false);
    }
  }

  /**
   * §0 rule 6 before a spawn: no other owner holds an id in the app lock, nor any CLI in a managed profile's live registry. `lockOnly`: a
   * Grok id, which no Claude registry can hold and Grok keeps no registry for (TF 10.11 q9): the lock is the whole check (§0 rule 6).
   */
  private async assertNoHolders(live: Live, ids: string[], o: { lockOnly?: boolean } = {}): Promise<void> {
    const owner = ownerOf(live.id);
    for (const sid of new Set(ids)) {
      const holder = this.lock.holder(sid);
      if (holder !== undefined && holder !== owner) {
        throw new Error(holder.startsWith('terminal:') ? 'This session is open in a terminal. Close it first.' : 'This session is already open in MuxCode.');
      }
      if (o.lockOnly) continue;
      let holders = await this.o.index.findLiveHolders(sid);
      // MuxCode's own CLI from before a crash, still holding the session for a background shell (TF 5.4 Exit): reaped, then asked once more.
      const registry = this.o.cliRegistry;
      if (holders.length > 0 && registry && (await Promise.all(holders.map((h) => registry.reapLeftover(h.pid)))).some(Boolean)) {
        holders = await this.o.index.findLiveHolders(sid);
      }
      if (holders.length > 0) throw new Error(`This session is open in another Claude Code process (pid ${holders[0]!.pid})`);
    }
  }

  /**
   * The segment's transcript on disk: its recorded path, else `<profile>/projects/*\/<sid>.jsonl` (the recorded path is then corrected,
   * so history and later forks read the right file). undefined when the session was never written.
   */
  private async locateTranscript(live: Live, seg: Segment): Promise<string | undefined> {
    if (existsSync(seg.transcriptPath)) return seg.transcriptPath;
    // Claude: `<profile>/projects/*/<sid>.jsonl`; Grok: `<home>/sessions/*/<sid>/updates.jsonl` (the segment's reader, §5.8).
    const found = await readerFor(seg).locate(seg, this.o.home, { copilotSessionsRoot: this.o.copilotSessionsRoot, codexSessionsRoot: this.o.codexSessionsRoot });
    if (found && this.o.store.getConversation(live.id)?.segments.some((x) => x.id === seg.id)) {
      const updated = this.o.store.updateSegment(live.id, seg.id, { transcriptPath: found });
      if (live.segment?.id === seg.id) live.segment = updated;
    }
    return found;
  }

  /** Where the next send runs: a new session, or the latest segment resumed in its own profile. */
  private async startForSend(live: Live): Promise<void> {
    // A send that waited on another start must not spawn once a switch has begun (continueOn owns the next process).
    if (live.switching) throw new Error('This session is switching accounts');
    const conv = this.conv(live.id);
    try {
      if (!(await fsp.stat(conv.cwd)).isDirectory()) throw new Error('not a folder');
    } catch {
      throw new Error(`The session folder ${conv.cwd} no longer exists`);
    }
    const project = this.o.store.getProject(conv.projectId);
    const latest = this.o.store.latestSegment(live.id);
    const account = this.requireAccount(latest?.accountId ?? this.accountIdFor(conv));
    const engine = providerOf(latest ?? account);
    const grok = engine === 'grok';
    const copilot = engine === 'copilot';
    const codex = engine === 'codex';
    // A Copilot or Codex session keeps the cwd it was opened with. realpath is Claude's resume key, and Grok's existing check.
    const real = copilot || codex ? undefined : await realCwd(conv.cwd);
    if (grok) {
      // A Grok segment runs on its own Grok account, and only while Grok sessions are on (§5.8 Grok sessions).
      this.assertGrokSessions();
      if (providerOf(account) !== 'grok') throw new Error(`${account.alias} is not a Grok account`);
    } else if (copilot) {
      this.assertCopilotSessions();
      if (providerOf(account) !== 'copilot') throw new Error(`${account.alias} is not a Copilot account`);
    } else if (codex) {
      this.assertCodexSessions();
      if (providerOf(account) !== 'codex') throw new Error(`${account.alias} is not a Codex account`);
    } else {
      this.assertNoGrok(latest, account);   // checked again here, after the awaits: `claude` never spawns for a Grok or Copilot session
    }
    this.assertConnected(account);
    if (project?.allowedAccountIds && !project.allowedAccountIds.includes(account.id)) {
      throw new Error(`${account.alias} is not allowed in ${project.name}`);
    }
    // The stored mode + bypass gate flag (dropped to Ask if the Settings gate is off); computed once for whichever branch spawns.
    const { permissionMode, allowBypass } = this.spawnPermissionMode(live);
    if (grok) {
      await this.spawnGrok(live, conv, latest, account, { permissionMode, allowBypass });
      return;
    }
    if (copilot) {
      await this.spawnCopilot(live, conv, latest, account, { permissionMode, allowBypass });
      return;
    }
    if (codex) {
      await this.spawnCodex(live, conv, latest, account, { permissionMode, allowBypass });
      return;
    }
    if (real === undefined) throw new Error(`The session folder ${conv.cwd} no longer exists`);
    if (!latest) {
      const sid = this.newId();
      const effort = effortForModel(conv.effort, account.models, conv.model);   // clamped to the model on this account (shared/effort.ts)
      await this.spawnProcess(live, {
        account, configDir: account.configDir, cwd: conv.cwd, sessionId: sid, holderIds: [sid], effort,
        args: sessionArgs({ permissionMode, allowBypass, model: conv.model, effort, sessionId: sid, includePartialMessages: true, chrome: claudeInChromeFor(conv) }),
        newSegment: {
          accountId: account.id, configDir: account.configDir, claudeSessionId: sid,
          transcriptPath: transcriptPathFor(account.configDir, this.o.home, real, sid), startedAt: this.now(),
        },
      });
      return;
    }
    // TF 3.3: `--resume <id>` searches the active profile's cwd slug; anything else resumes by absolute path. A transcript that was
    // never written (nothing sent before a crash) starts with its id instead.
    const sid = latest.claudeSessionId;
    const byId = transcriptPathFor(latest.configDir, this.o.home, real, sid);
    let resume: string | undefined;
    let transcript: string | undefined;
    if (existsSync(byId)) {
      resume = sid;
      transcript = byId;
    } else {
      transcript = await this.locateTranscript(live, latest);
      resume = transcript;
    }
    const model = conv.model ?? live.state.model ?? (transcript ? (await readerFor(latest).tail({ ...latest, transcriptPath: transcript })).model : undefined);
    // The effort is session state of the process (the flag layer): every start passes it again, clamped to the model the session runs.
    const effort = effortForModel(conv.effort, account.models, model);
    await this.spawnProcess(live, {
      account, configDir: latest.configDir, cwd: conv.cwd, sessionId: sid, holderIds: [sid], segment: latest, effort,
      args: sessionArgs({
        permissionMode, allowBypass, model, effort, includePartialMessages: true, ...(resume ? { resume } : { sessionId: sid }), chrome: claudeInChromeFor(conv),
      }),
    });
  }

  /**
   * The permission mode a spawn should use and whether the bypass gate flag may ride along. Reads the current conversation (not a
   * possibly stale snapshot from before the spawn's awaits). A session still marked bypassPermissions while the Settings gate is off
   * drops to Ask — persisted (with a one-time notice) and reflected on the live state — so no spawn ever carries
   * `--allow-dangerously-skip-permissions` without the explicit opt-in (§0 rule 4; research §Bypass).
   */
  private spawnPermissionMode(live: Live): { permissionMode: PermissionMode; allowBypass: boolean } {
    const mode = this.o.store.getConversation(live.id)?.permissionMode ?? live.state.permissionMode;
    const allowBypass = this.o.settings().allowBypassPermissions === true;
    if (mode === 'bypassPermissions' && !allowBypass) {
      this.o.store.updateConversation(live.id, { permissionMode: 'default' });
      live.state.permissionMode = 'default';
      this.notice('warn', 'Bypass permissions is off in Settings, so this session dropped to Ask.', live.id);
      return { permissionMode: 'default', allowBypass };
    }
    return { permissionMode: mode, allowBypass };
  }

  private async spawnProcess(live: Live, plan: SpawnPlan): Promise<ClaudeProcess> {
    this.assertNotDisposed();
    // Never replace a running process: it would keep writing its session with nobody stopping it (§0 rule 6).
    if (this.agentAlive(live)) throw new Error('A Claude Code process is already running for this session');
    const binary = this.o.binary();
    if (!binary?.path) throw new Error(binary?.warning ?? 'The Claude Code binary was not found');
    // §0 rule 6: the app lock (chat + terminal) and every managed profile's live registry, before ANY spawn.
    await this.assertNoHolders(live, [plan.sessionId, ...plan.holderIds]);
    this.assertNotDisposed();
    if (live.switching) this.assertSwitchGoesOn(live);
    if (this.agentAlive(live)) throw new Error('A Claude Code process is already running for this session');
    const owner = ownerOf(live.id);
    if (!this.lock.acquire(plan.sessionId, owner)) throw new Error('This session is open in a terminal. Close it first.');
    let env: Record<string, string>;
    try {
      env = buildChildEnv(this.o.baseEnv(), { configDir: plan.configDir }, { home: this.o.home });
    } catch (e) {
      this.lock.release(plan.sessionId, owner);
      throw e;
    }
    this.resetProcessState(live, plan.sessionId);
    // Whether THIS process can enter bypassPermissions live (research §Bypass): true only when it was launched with the gate flag.
    // Derived from the built argv so it holds for every spawn path (send/resume/continueOn).
    live.spawnedWithBypassFlag = plan.args.includes('--allow-dangerously-skip-permissions');
    const pmArg = plan.args[plan.args.indexOf('--permission-mode') + 1];
    live.launchedPermissionMode = isPermissionMode(pmArg) ? pmArg : undefined;
    // Claude in Chrome runs with this process or not at all (a launch flag, TF 5.13); a fresh spawn also satisfies a pending on/off change.
    live.state.chrome = plan.args.includes('--chrome') ? { launched: true } : undefined;
    live.chromeCheckedProc = undefined;
    // The agent browser rides on this process when the session has a profile, and computer control when the session has it on (their
    // tools are declared in initialize, TF 5.14): one params object for both.
    const serversInit = this.sdkServersInit(live);
    if (!live.switching) live.state.phase = 'starting';
    live.state.lastError = undefined;
    this.emitState(live);

    const proc: ClaudeProcess = ClaudeProcess.spawn({
      binary: binary.path, cwd: plan.cwd, env, args: plan.args,
      onFrame: (frame) => this.onFrame(live, proc, frame),
      onExit: (code, signal) => this.onExit(live, proc, code, signal, env),
      ...(this.o.cliRegistry ? { registry: this.o.cliRegistry } : {}),
    });
    live.proc = proc;
    if (proc.pid !== undefined) live.state.pid = proc.pid;
    this.markActive(live, plan.account.id);
    let segment: Segment;
    try {
      try {
        if (proc.spawnError) throw proc.spawnError;
        // initialize never carries systemPrompt, so Claude Code's default prompt applies (§0 rule 5, TF 5.6). perTaskStopAffordance, in
        // every initialize: an interrupt stops the turn only, never the background agents and workflows — without it the CLI sweeps them
        // all, even at idle (TF 5.8). rapidFollowupPreempt is never declared (TF 5.4).
        const init = await proc.request<InitializeResponse>('initialize', { ...serversInit, perTaskStopAffordance: true }, INIT_TIMEOUT_MS);
        this.warnUnusedManifests(serversInit, init);
        const commands = commandsFromList(init?.commands);   // this cwd's list: project commands and skills included (TF 5.6)
        if (commands) live.commands = commands;
        try {
          this.o.onInitialize?.(plan.account.id, init);
        } catch (err) {
          console.error('[SessionManager] onInitialize failed', err);
        }
      } catch (e) {
        // A switch `stop` cancelled while its target started (that stop killed it) reports the cancellation, not the kill.
        throw new Error(live.switching && live.switchAborted ? SWITCH_CANCELLED_MESSAGE : this.startFailure(live, proc, e, env));
      }
      // Nothing awaits from here until the segment is recorded. A switch cancelled meanwhile, or a conversation removed with its
      // project, must not leave the started process running with nobody to stop it (it would hold the lock and the account, §0 rule 6).
      if (live.switching) this.assertSwitchGoesOn(live);
      if (plan.newSegment) {
        segment = this.o.store.appendSegment(live.id, plan.newSegment);
        live.newSegment = true;
      } else {
        segment = plan.segment!;
        if (segment.endedAt !== undefined) {
          // The same session goes on (a limit reset, a new sign-in): the segment is open again.
          segment = this.o.store.updateSegment(live.id, segment.id, { endedAt: undefined, endReason: undefined });
        }
      }
    } catch (e) {
      const message = errorMessage(e);
      if (!proc.exited) {
        live.stopping = true;
        proc.kill('SIGTERM');
        await proc.waitForExit(DISPOSE_WAIT_MS);
      }
      live.stopping = false;
      if (!live.switching) live.state.phase = 'error';
      live.state.lastError = message;
      this.emitState(live);
      throw new Error(message);
    }
    live.segment = segment;
    live.state.accountId = plan.account.id;
    // A Claude process runs now: a Grok segment before it (a handoff from Grok, §5.16) tagged the state, and may have left the mode Grok
    // inherited (Grok only, §2 LiveSessionState).
    delete live.state.provider;
    delete live.state.inheritedPermissionMode;
    // A choice changed while this process started, after its flags and servers were set (a switch starts its target without making changes
    // wait): the restart that applies it runs at the next idle boundary, unless one is queued already. The state shows the stored profile.
    const needed = this.respawnNeeded(live);
    if (needed && !live.pendingRespawn) {
      live.pendingRespawn = { note: needed };
      if (needed === CHROME_ON_NOTE || needed === CHROME_OFF_NOTE) live.state.chrome = { ...(live.state.chrome ?? { launched: false }), pending: true };
      if (needed === BYPASS_RESTART_NOTE) live.state.permissionModePending = true;
    }
    const storedProfile = this.o.store.getConversation(live.id)?.browserProfileId;
    live.state.browser = storedProfile ? { profileId: storedProfile, connected: !!live.browserMcp, sites: [...(live.browserSites ?? [])] } : undefined;
    if (!live.switching) live.state.phase = 'idle';
    // What this process was started with; the CLI's applied level (org caps, model downgrades) follows from get_settings.
    live.state.effort = { requested: plan.effort ?? null };
    // A fresh CLI process ALWAYS starts with ultracode off (it is session-scoped, not persisted). Reset the live state so the
    // non-force syncUltracode below detects on !== prev and actually re-applies the persisted Conversation.ultracode over the control
    // protocol — otherwise a warm respawn (bypass respawn, continueOn, in-process resume) carries a stale requested:true and skips it.
    live.state.ultracode = { requested: false };
    this.loadMcpBase(live, plan.account, plan.cwd);
    this.emitState(live);
    // Order model -> effort -> ultracode: model + effort ride the launch argv; ultracode has no CLI flag, so re-apply the persisted
    // Conversation.ultracode over the control protocol after the effort readback (§A3). Sequential so the two get_settings do not race.
    // Ultracode the owner's settings file turns on starts at the session's own level and is shown as it is (TF 5.10): nothing to align.
    const ultracode = this.o.store.getConversation(live.id)?.ultracode;
    this.readAppliedEffort(live, proc).then((changed) => {
      if (changed && !this.disposed && live.proc === proc) this.emitState(live, { summaries: false });
    }, () => undefined).then(() => this.syncUltracode(live, ultracode)).then(() => {
      if (!this.disposed && live.proc === proc) this.emitState(live, { summaries: false });
    }, (e) => { if (!this.disposed) console.warn('[SessionManager] ultracode on spawn failed', errorMessage(e)); });
    return proc;
  }

  /**
   * The Grok engine for the next send (§5.8 Grok sessions; grok design §7.1, D13, D19, D21): a new session — MuxCode's UUIDv7 and the
   * conversation's cwd exactly as stored — or the latest Grok segment resumed with its grokCwd byte for byte, never a realpath (TF 10.4).
   * The app lock holds the id before anything starts (§0 rule 6: Grok keeps no process registry, so the lock is the whole check). The
   * driver is `live.agent` BEFORE its start runs, so what it reports on the way (a lost sign-in, the commands, the model, notices) reaches
   * onAgentEvent; its exit is processGone. The segment is appended — or reopened — once the session is open, as spawnProcess does. A
   * failed start lands in `error` with what failed; a signed-out home was said already, by the auth_failed the driver reported first.
   *
   * `fresh` is a new session that continues an earlier segment (a handoff onto Grok, §5.16; a Grok `/clear`, §5.8d): the id the caller
   * picked, and the handoff mode (and `cleared`) its segment records. Until it is open no segment is the engine's, so a sign-in lost on
   * the way never ends, or blames, the segment before it; a failed start leaves that one as it was, and puts back what the state said of
   * its engine (provider, account, model, effort, window).
   */
  private async spawnGrok(live: Live, conv: Conversation, segment: Segment | undefined, account: Account,
    mode: { permissionMode: PermissionMode; allowBypass: boolean },
    fresh?: { sessionId: string; handoffMode: HandoffMode; cleared?: true }): Promise<void> {
    this.assertNotDisposed();
    // Never replace a running engine: it would keep writing its session with nobody stopping it (§0 rule 6).
    if (this.agentAlive(live)) throw new Error('A Grok process is already running for this session');
    const binary = this.o.grokBinary?.();
    if (!binary) throw new Error(GROK_SESSIONS_UNAVAILABLE);
    if (!binary.path) throw new Error(binary.warning ?? GROK_BINARY_MISSING);
    const sid = segment?.claudeSessionId ?? fresh?.sessionId ?? newGrokSessionId(this.now());
    const grokCwd = segment?.grokCwd ?? conv.cwd;
    const configDir = segment ? segment.configDir : account.configDir;
    await this.assertNoHolders(live, [sid], { lockOnly: true });
    this.assertNotDisposed();
    if (live.switching) this.assertSwitchGoesOn(live);
    if (this.agentAlive(live)) throw new Error('A Grok process is already running for this session');
    const owner = ownerOf(live.id);
    if (!this.lock.acquire(sid, owner)) throw new Error('This session is already open in MuxCode.');
    this.resetProcessState(live, sid);
    // Claude's launch facts do not apply to a driver; its own come from the start (launched.yolo, the model it opens on).
    live.spawnedWithBypassFlag = false;
    live.launchedPermissionMode = undefined;
    live.state.chrome = undefined;
    delete live.state.ultracode;
    // The last engine's background work ended with it (TF 10.9): this one reports its own (`background`), which holds a restart.
    if (live.state.backgroundTasks?.running) live.state.backgroundTasks = { ...live.state.backgroundTasks, running: 0 };
    const choice = sessionModelSettings(conv, 'grok');
    // What the state said of the engine before: a `fresh` start that fails puts it back with the segment before it, so a Claude session a
    // handoff onto Grok failed for is not shown on the Grok account, with Grok's controls, nor resumed later with a Grok model.
    const before = {
      provider: live.state.provider, accountId: live.state.accountId, model: live.state.model, effort: live.state.effort,
      contextWindow: live.state.contextWindow,
    };
    live.state.provider = 'grok';
    live.state.accountId = account.id;
    live.state.effort = { requested: choice.effort ?? null };
    // A Claude model is no Grok one (D20): without a Grok choice the driver says the model it opens on.
    if (choice.model) live.state.model = choice.model;
    else if (before.provider !== 'grok') delete live.state.model;
    // A handoff's target says its own window as it opens (GrokDriver's showConfig, once per start): none is kept from the source's engine.
    if (fresh && !fresh.cleared) delete live.state.contextWindow;
    // The segment this engine writes, before its start: a sign-in lost on the way ends it (authFailed). A new one is recorded once open.
    const previous = live.segment;
    if (segment) live.segment = segment;
    else if (fresh) live.segment = undefined;
    let segmentIndex = segment?.index ?? conv.segments.reduce((max, x) => Math.max(max, x.index), -1) + 1;
    if (!live.switching) live.state.phase = 'starting';
    live.state.lastError = undefined;
    this.emitState(live);

    const driver: GrokDriver = new GrokDriver({
      binary: binary.path, configDir, home: this.o.home, baseEnv: this.o.baseEnv(), accountId: account.id,
      mode: segment ? 'resume' : 'new', sessionId: sid, grokCwd,
      // A folder gone from the home is a lost session unless nothing was ever sent on it (then a new session takes the id, as Claude's
      // never-written transcript does, §5.8): D13's fail-closed default otherwise.
      ...(segment ? { transcriptWritten: this.segmentWritten(live, segment) } : {}),
      permissionMode: mode.permissionMode, allowBypass: mode.allowBypass,
      ...(choice.model ? { model: choice.model } : {}), ...(choice.effort !== undefined ? { effort: choice.effort } : {}),
      transcript: () => live.tx, segmentIndex: () => segmentIndex,
      onEvent: (e) => this.onAgentEvent(live, driver, e),
      onExit: (e) => {
        if (live.agent !== driver) return;
        this.processGone(live, { exitedCleanly: e.exitedCleanly, crashText: () => e.crashText, crashAlert: GROK_CRASH_ALERT });
      },
      ...(this.o.cliRegistry ? { registry: this.o.cliRegistry } : {}),
      now: this.now,
    });
    live.agent = driver;
    this.markActive(live, account.id);
    try {
      await driver.start();
      // Gone as soon as it opened (processGone has run and said why): a failed start, never an engine that is not there.
      if (live.agent !== driver || driver.exited) throw new GrokStartError('failed', live.state.lastError ?? 'Grok exited as the session opened');
      // Nothing awaits from here until the segment is recorded (spawnProcess's rule).
      if (live.switching) this.assertSwitchGoesOn(live);
      const home = grokHomeDir(configDir, this.o.home);
      const transcriptPath = driver.transcriptPath ?? grokUpdatesPath(home, grokCwd, driver.sessionId)
        ?? path.join(grokSessionsDir(home), '-', driver.sessionId, GROK_UPDATES_FILE);
      let seg: Segment;
      if (!segment) {
        seg = this.o.store.appendSegment(live.id, {
          provider: 'grok', accountId: account.id, configDir: account.configDir, claudeSessionId: driver.sessionId, grokCwd, transcriptPath,
          startedAt: this.now(), ...(fresh ? { handoffMode: fresh.handoffMode } : {}), ...(fresh?.cleared ? { cleared: true as const } : {}),
        });
        live.newSegment = true;
      } else {
        // The same session goes on (a limit reset, a new sign-in): open again, at the path the driver found it (TF 10.4's long names).
        const patch: Partial<NewSegmentInput> = {};
        if (segment.endedAt !== undefined) Object.assign(patch, { endedAt: undefined, endReason: undefined });
        if (transcriptPath !== segment.transcriptPath) patch.transcriptPath = transcriptPath;
        seg = Object.keys(patch).length > 0 ? this.o.store.updateSegment(live.id, segment.id, patch) : segment;
      }
      segmentIndex = seg.index;
      live.segment = seg;
      if (driver.pid !== undefined) live.state.pid = driver.pid;
      const inherited = driver.inheritedPermissionMode;
      if (inherited) live.state.inheritedPermissionMode = inherited;
      else delete live.state.inheritedPermissionMode;
      // A mode changed while it started, after its launch flag was set: the restart that applies it runs at the next idle boundary.
      const needed = this.respawnNeeded(live);
      if (needed && !live.pendingRespawn) {
        live.pendingRespawn = { note: needed };
        live.state.permissionModePending = true;
      }
      if (!live.switching) live.state.phase = 'idle';
      this.emitState(live);
    } catch (e) {
      const signedOut = e instanceof GrokStartError && e.kind === 'signed_out';
      const message = signedOut ? live.state.lastError ?? e.message
        : e instanceof GrokStartError && e.kind === 'session_missing' ? `This Grok session is no longer in ${account.alias}'s Grok home. ${GROK_FRESH_SESSION_WAY_ON}`
          : errorMessage(e);
      if (!driver.exited) {
        // Opened, then refused (a switch cancelled meanwhile, a segment that could not be recorded): never left running unwatched (§0
        // rule 6). Its exit is processGone's, as a stop's.
        live.stopping = true;
        await driver.stop({ cancelWaitMs: 0, graceMs: DISPOSE_WAIT_MS }).catch(() => undefined);
        live.stopping = false;
      }
      if (fresh && live.segment === undefined) {
        // Nothing was recorded: the earlier segment is still the latest, and the state says its engine again. After authFailed, which
        // blamed this account through state.accountId (no segment was the engine's).
        live.segment = previous;
        Object.assign(live.state, before);
        for (const key of ['provider', 'model', 'effort', 'contextWindow'] as const) if (before[key] === undefined) delete live.state[key];
      }
      if (live.agent === driver) {
        // A start that fails reports no exit (agent/types.ts AgentExit): its lock and its account are let go here, not by processGone.
        live.agent = undefined;
        if (live.lockSid) {
          this.lock.release(live.lockSid, owner);
          live.lockSid = undefined;
        }
        this.unmarkActive(live);
        delete live.state.pid;
      }
      // A signed-out home: authFailed has said so and ended the segment (the driver's auth_failed came first): nothing is said twice.
      if (!signedOut) {
        if (!live.switching) live.state.phase = 'error';
        live.state.lastError = message;
      }
      this.emitState(live);
      throw new Error(message);
    }
  }

  /**
   * The Copilot engine for the next send. A new session does not pass a client id: the server assigns one (`session/new`), and the
   * pre-locked id only stops two starts racing until `session_id` moves the lock. A resume uses the segment's id (`session/resume`,
   * then `session/load`); neither falling through to `session/new`. The cwd is the conversation's, or the segment's `copilotCwd`,
   * byte for byte — never a realpath. No auth-file stat and no `config.json` read.
   *
   * `fresh` is a new session that continues an earlier segment (a handoff onto Copilot, a Copilot `/clear`): the handoff mode (and
   * `cleared`) its segment records. The server still assigns the id.
   */
  private async spawnCopilot(live: Live, conv: Conversation, segment: Segment | undefined, account: Account,
    mode: { permissionMode: PermissionMode; allowBypass: boolean },
    fresh?: { handoffMode: HandoffMode; cleared?: true }): Promise<void> {
    this.assertNotDisposed();
    if (this.agentAlive(live)) throw new Error('A Copilot process is already running for this session');
    const binary = this.o.copilotBinary?.();
    if (!binary) throw new Error(COPILOT_SESSIONS_UNAVAILABLE);
    if (!binary.path) throw new Error(binary.warning ?? COPILOT_BINARY_MISSING);
    const resume = !!segment;
    const copilotCwd = segment?.copilotCwd ?? conv.cwd;
    if (!path.isAbsolute(copilotCwd)) throw new Error(`A Copilot session needs an absolute folder, not ${JSON.stringify(copilotCwd)}`);
    const configDir = segment ? segment.configDir : account.configDir;
    // Pre-lock so two starts cannot race. A new session's server id replaces it. Resume locks the id the server returned before.
    const lockId = segment?.claudeSessionId ?? this.newId();
    await this.assertNoHolders(live, [lockId], { lockOnly: true });
    this.assertNotDisposed();
    if (live.switching) this.assertSwitchGoesOn(live);
    if (this.agentAlive(live)) throw new Error('A Copilot process is already running for this session');
    const owner = ownerOf(live.id);
    if (!this.lock.acquire(lockId, owner)) throw new Error('This session is already open in MuxCode.');
    this.resetProcessState(live, lockId);
    live.spawnedWithBypassFlag = false;
    live.launchedPermissionMode = undefined;
    live.state.chrome = undefined;
    delete live.state.ultracode;
    delete live.state.inheritedPermissionMode;
    if (live.state.backgroundTasks?.running) live.state.backgroundTasks = { ...live.state.backgroundTasks, running: 0 };
    const choice = sessionModelSettings(conv, 'copilot');
    const before = {
      provider: live.state.provider, accountId: live.state.accountId, model: live.state.model, effort: live.state.effort,
      contextWindow: live.state.contextWindow,
    };
    live.state.provider = 'copilot';
    live.state.accountId = account.id;
    live.state.effort = { requested: choice.effort ?? null };
    if (choice.model) live.state.model = choice.model;
    else if (before.provider !== 'copilot') delete live.state.model;
    if (fresh && !fresh.cleared) delete live.state.contextWindow;
    const previous = live.segment;
    // A new session has no segment yet, so session_id can move the pre-lock without warning. Resume keeps the segment.
    if (segment) live.segment = segment;
    else live.segment = undefined;
    let segmentIndex = segment?.index ?? conv.segments.reduce((max, x) => Math.max(max, x.index), -1) + 1;
    if (!live.switching) live.state.phase = 'starting';
    live.state.lastError = undefined;
    this.emitState(live);

    const driver: CopilotDriver = new CopilotDriver({
      binary: binary.path, configDir, home: this.o.home, baseEnv: this.o.baseEnv(), accountId: account.id,
      mode: resume ? 'resume' : 'new', ...(resume ? { sessionId: segment!.claudeSessionId } : {}), copilotCwd,
      sessionsRoot: this.o.copilotSessionsRoot,
      permissionMode: mode.permissionMode, allowBypass: mode.allowBypass,
      ...(choice.model ? { model: choice.model } : {}), ...(choice.effort !== undefined ? { effort: choice.effort } : {}),
      transcript: () => live.tx, segmentIndex: () => segmentIndex,
      onEvent: (e) => this.onAgentEvent(live, driver, e),
      onExit: (e) => {
        if (live.agent !== driver) return;
        this.processGone(live, { exitedCleanly: e.exitedCleanly, crashText: () => e.crashText, crashAlert: COPILOT_CRASH_ALERT });
      },
      ...(this.o.cliRegistry ? { registry: this.o.cliRegistry } : {}),
      now: this.now,
    });
    live.agent = driver;
    this.markActive(live, account.id);
    try {
      await driver.start();
      if (live.agent !== driver || driver.exited) throw new CopilotStartError('failed', live.state.lastError ?? 'Copilot exited as the session opened');
      if (live.switching) this.assertSwitchGoesOn(live);
      const transcriptPath = driver.transcriptPath ?? copilotUpdatesPath(this.o.copilotSessionsRoot, copilotHomeDir(configDir, this.o.home), copilotCwd, driver.sessionId);
      let seg: Segment;
      if (!segment) {
        seg = this.o.store.appendSegment(live.id, {
          provider: 'copilot', accountId: account.id, configDir: account.configDir, claudeSessionId: driver.sessionId, copilotCwd, transcriptPath,
          startedAt: this.now(), ...(fresh ? { handoffMode: fresh.handoffMode } : {}), ...(fresh?.cleared ? { cleared: true as const } : {}),
        });
        live.newSegment = true;
      } else {
        const current = live.segment?.id === segment.id ? live.segment : segment;
        const patch: Partial<NewSegmentInput> = {};
        if (current.endedAt !== undefined) Object.assign(patch, { endedAt: undefined, endReason: undefined });
        if (transcriptPath !== current.transcriptPath) patch.transcriptPath = transcriptPath;
        if (driver.sessionId !== current.claudeSessionId) patch.claudeSessionId = driver.sessionId;
        seg = Object.keys(patch).length > 0 ? this.o.store.updateSegment(live.id, segment.id, patch) : current;
      }
      segmentIndex = seg.index;
      live.segment = seg;
      if (driver.pid !== undefined) live.state.pid = driver.pid;
      const needed = this.respawnNeeded(live);
      if (needed && !live.pendingRespawn) {
        live.pendingRespawn = { note: needed };
        if (needed === BYPASS_RESTART_NOTE || needed === GROK_BYPASS_LEAVE_NOTE || needed === BYPASS_OFF_NOTE) {
          live.state.permissionModePending = true;
        }
      }
      if (!live.switching) live.state.phase = 'idle';
      this.emitState(live);
    } catch (e) {
      const signedOut = e instanceof CopilotStartError && e.kind === 'signed_out';
      const message = signedOut ? live.state.lastError ?? e.message : errorMessage(e);
      if (!driver.exited) {
        live.stopping = true;
        await driver.stop({ cancelWaitMs: 0, graceMs: DISPOSE_WAIT_MS }).catch(() => undefined);
        live.stopping = false;
      }
      if (!segment && live.segment === undefined) {
        live.segment = previous;
        Object.assign(live.state, before);
        for (const key of ['provider', 'model', 'effort', 'contextWindow'] as const) if (before[key] === undefined) delete live.state[key];
      }
      if (live.agent === driver) {
        live.agent = undefined;
        if (live.lockSid) {
          this.lock.release(live.lockSid, owner);
          live.lockSid = undefined;
        }
        this.unmarkActive(live);
        delete live.state.pid;
      }
      if (!signedOut) {
        if (!live.switching) live.state.phase = 'error';
        live.state.lastError = message;
      }
      this.emitState(live);
      throw new Error(message);
    }
  }

  /**
   * The Codex engine for the next send. A new session's id is the server's (`thread/start`); a resume repeats `thread/resume` on the segment's
   * id in its `codexCwd`, never a silent new thread over a transcript. A home another client holds refuses the resume (TF 13.7). `fresh` is
   * a new session that continues an earlier segment (a handoff onto Codex, a Codex `/clear`), as spawnCopilot's.
   */
  private async spawnCodex(live: Live, conv: Conversation, segment: Segment | undefined, account: Account,
    mode: { permissionMode: PermissionMode; allowBypass: boolean },
    fresh?: { handoffMode: HandoffMode; cleared?: true }): Promise<void> {
    this.assertNotDisposed();
    if (this.agentAlive(live)) throw new Error('A Codex process is already running for this session');
    const binary = this.o.codexBinary?.();
    if (!binary) throw new Error(CODEX_SESSIONS_UNAVAILABLE);
    if (!binary.path) throw new Error(binary.warning ?? CODEX_BINARY_MISSING);
    const resume = !!segment;
    const codexCwd = segment?.codexCwd ?? conv.cwd;
    if (!path.isAbsolute(codexCwd)) throw new Error(`A Codex session needs an absolute folder, not ${JSON.stringify(codexCwd)}`);
    const configDir = segment ? segment.configDir : account.configDir;
    // Pre-lock so two starts cannot race. A new session's server id replaces it. Resume locks the id the server returned before.
    const lockId = segment?.claudeSessionId ?? this.newId();
    await this.assertNoHolders(live, [lockId], { lockOnly: true });
    this.assertNotDisposed();
    if (live.switching) this.assertSwitchGoesOn(live);
    if (this.agentAlive(live)) throw new Error('A Codex process is already running for this session');
    const owner = ownerOf(live.id);
    if (!this.lock.acquire(lockId, owner)) throw new Error('This session is already open in MuxCode.');
    this.resetProcessState(live, lockId);
    live.spawnedWithBypassFlag = false;
    live.launchedPermissionMode = undefined;
    live.state.chrome = undefined;
    delete live.state.ultracode;
    delete live.state.inheritedPermissionMode;
    if (live.state.backgroundTasks?.running) live.state.backgroundTasks = { ...live.state.backgroundTasks, running: 0 };
    const choice = sessionModelSettings(conv, 'codex');
    const before = {
      provider: live.state.provider, accountId: live.state.accountId, model: live.state.model, effort: live.state.effort,
      contextWindow: live.state.contextWindow,
    };
    live.state.provider = 'codex';
    live.state.accountId = account.id;
    live.state.effort = { requested: choice.effort ?? null };
    if (choice.model) live.state.model = choice.model;
    else if (before.provider !== 'codex') delete live.state.model;
    if (fresh && !fresh.cleared) delete live.state.contextWindow;
    const previous = live.segment;
    // A new session has no segment yet, so session_id can move the pre-lock without warning. Resume keeps the segment.
    if (segment) live.segment = segment;
    else live.segment = undefined;
    let segmentIndex = segment?.index ?? conv.segments.reduce((max, x) => Math.max(max, x.index), -1) + 1;
    if (!live.switching) live.state.phase = 'starting';
    live.state.lastError = undefined;
    this.emitState(live);

    const driver: CodexDriver = new CodexDriver({
      binary: binary.path, configDir, home: this.o.home, baseEnv: this.o.baseEnv(), accountId: account.id,
      mode: resume ? 'resume' : 'new', ...(resume ? { sessionId: segment!.claudeSessionId } : {}), codexCwd,
      sessionsRoot: this.o.codexSessionsRoot,
      permissionMode: mode.permissionMode, allowBypass: mode.allowBypass,
      ...(choice.model ? { model: choice.model } : {}), ...(choice.effort !== undefined ? { effort: choice.effort } : {}),
      transcript: () => live.tx, segmentIndex: () => segmentIndex,
      onEvent: (e) => this.onAgentEvent(live, driver, e),
      onExit: (e) => {
        if (live.agent !== driver) return;
        this.processGone(live, { exitedCleanly: e.exitedCleanly, crashText: () => e.crashText, crashAlert: CODEX_CRASH_ALERT });
      },
      ...(this.o.cliRegistry ? { registry: this.o.cliRegistry } : {}),
      now: this.now,
    });
    live.agent = driver;
    this.markActive(live, account.id);
    try {
      await driver.start();
      if (live.agent !== driver || driver.exited) throw new CodexStartError('failed', live.state.lastError ?? 'Codex exited as the session opened');
      if (live.switching) this.assertSwitchGoesOn(live);
      const transcriptPath = driver.transcriptPath ?? codexUpdatesPath(this.o.codexSessionsRoot, codexHomeDir(configDir, this.o.home), codexCwd, driver.sessionId);
      let seg: Segment;
      if (!segment) {
        seg = this.o.store.appendSegment(live.id, {
          provider: 'codex', accountId: account.id, configDir: account.configDir, claudeSessionId: driver.sessionId, codexCwd, transcriptPath,
          startedAt: this.now(), ...(fresh ? { handoffMode: fresh.handoffMode } : {}), ...(fresh?.cleared ? { cleared: true as const } : {}),
        });
        live.newSegment = true;
      } else {
        const current = live.segment?.id === segment.id ? live.segment : segment;
        const patch: Partial<NewSegmentInput> = {};
        if (current.endedAt !== undefined) Object.assign(patch, { endedAt: undefined, endReason: undefined });
        if (transcriptPath !== current.transcriptPath) patch.transcriptPath = transcriptPath;
        if (driver.sessionId !== current.claudeSessionId) patch.claudeSessionId = driver.sessionId;
        seg = Object.keys(patch).length > 0 ? this.o.store.updateSegment(live.id, segment.id, patch) : current;
      }
      segmentIndex = seg.index;
      live.segment = seg;
      if (driver.pid !== undefined) live.state.pid = driver.pid;
      const needed = this.respawnNeeded(live);
      if (needed && !live.pendingRespawn) {
        live.pendingRespawn = { note: needed };
        if (needed === BYPASS_RESTART_NOTE || needed === GROK_BYPASS_LEAVE_NOTE || needed === BYPASS_OFF_NOTE) {
          live.state.permissionModePending = true;
        }
      }
      if (!live.switching) live.state.phase = 'idle';
      this.emitState(live);
    } catch (e) {
      const signedOut = e instanceof CodexStartError && e.kind === 'signed_out';
      const message = signedOut ? live.state.lastError ?? e.message : errorMessage(e);
      if (!driver.exited) {
        live.stopping = true;
        await driver.stop({ cancelWaitMs: 0, graceMs: DISPOSE_WAIT_MS }).catch(() => undefined);
        live.stopping = false;
      }
      if (!segment && live.segment === undefined) {
        live.segment = previous;
        Object.assign(live.state, before);
        for (const key of ['provider', 'model', 'effort', 'contextWindow'] as const) if (before[key] === undefined) delete live.state[key];
      }
      if (live.agent === driver) {
        live.agent = undefined;
        if (live.lockSid) {
          this.lock.release(live.lockSid, owner);
          live.lockSid = undefined;
        }
        this.unmarkActive(live);
        delete live.state.pid;
      }
      if (!signedOut) {
        if (!live.switching) live.state.phase = 'error';
        live.state.lastError = message;
      }
      this.emitState(live);
      throw new Error(message);
    }
  }

  /**
   * Whether anything is known to have been sent on a Grok segment (`live.sentOn`: a prompt this run, or its history as read); true until
   * the history is read (fail closed). A folder already gone when the history is first read leaves nothing to lose: as Claude's transcript
   * that is not on disk (startForSend), the session then opens new with its id.
   */
  private segmentWritten(live: Live, seg: Segment): boolean {
    return !live.loaded || live.sentOn?.has(seg.id) === true;
  }

  /**
   * What a new engine starts from (grok design D3), before spawnProcess (or a driver's start) sets what its launch decides: the lock's id,
   * the turn binding, the per-process facts of the last engine, and a fresh background state. A fresh spawn also satisfies any pending
   * respawn and queued mode change (B2: it carries the current mode; the caller emits the state).
   */
  private resetProcessState(live: Live, sessionId: string): void {
    live.lockSid = sessionId;
    live.stopping = false;
    live.authFailed = false;
    live.lastEventBlock = undefined;
    live.lastErrorUuid = undefined;
    live.startupFailure = undefined;
    live.mcpInit = undefined;
    live.memoryProjectDir = undefined;
    live.newSegment = false;
    live.capabilities = undefined;   // this process says its own in its system/init
    live.agentToolUses = undefined;
    live.outstanding.clear();
    live.pendingRespawn = undefined;
    live.state.permissionModePending = undefined;
    // §B: a fresh background state for each process (the CLI resets its background registry on every spawn; research-agents §1.2). This
    // is the only reset: system/init starts every turn, not a process (TF 5.8).
    this.cancel(live.bgTimer);
    live.bgTimer = undefined;
    live.bg = createBackgroundState();
    live.limitHandoffs = undefined;
  }

  /**
   * Brings a live entry's effort in line with `requested` (Conversation.effort) for its current model on its account: the level clamped
   * to what the model accepts (shared/effort.ts). A live process gets `apply_flag_settings { settings: { effortLevel } }` when that level
   * differs from what it was sent (`force`: always; a rejection propagates), then get_settings reads back live.effort.applied. Without a
   * process only `requested` changes (applied is unknown until the next start). Does not emit.
   *
   * Effort and ultracode are independent in MuxCode (§5.8): **a level never turns ultracode off.** The CLI couples them one way (TF
   * 5.10): an `effortLevel` sent without an `ultracode` key that MOVES the session's level — `null`, the model's default, included —
   * turns session ultracode OFF, and one naming the level the session already has leaves it. So whenever ultracode may be on — MuxCode
   * sent it, the conversation wants it, or the last readback said the CLI runs it (the owner's settings turn it on by themselves) — the
   * level goes out in ONE request with `ultracode: true` beside it, and the applied flag is read back beside the applied level. On a
   * session that cannot run ultracode that request only keeps it requested (the CLI answers success and reports it not in effect), so the
   * preference survives a level picked there.
   *
   * `model`: the model just changed (setModel). `set_model` keeps the session's level and ultracode flag, and `applied.ultracode` is the
   * flag AND the new model's availability (TF 5.10), so the model alone can turn ultracode on or off with no level sent. get_settings is
   * read FIRST, before any level goes out; that read is the readback when nothing is sent. The conversation's own ultracode that this
   * process was never sent (a refusal at the spawn, `ultracodeUnavailable`) goes out once a model can run it (`ultracodeAvailable`).
   */
  private async syncEffort(live: Live, requested: EffortLevel | null | undefined, o: { force?: boolean; model?: boolean } = {}): Promise<void> {
    const conv = this.o.store.getConversation(live.id);
    const accountId = live.segment?.accountId ?? live.state.accountId;
    const account = this.o.accounts().find((a) => a.id === accountId);
    const proc = live.proc;
    const modelChange = o.model === true && !o.force;
    if (!proc || proc.exited) {
      live.state.effort = { requested: effortForModel(requested, account?.models, live.state.model ?? conv?.model) };
      return;
    }
    let available = true;
    if (modelChange) {
      const r = await this.getSettings(live, proc);
      if (live.proc !== proc) return;
      if (r) {
        this.setAppliedEffort(live, r);
        this.setAppliedUltracode(live, r);
        available = !(isObject(r.applied) && r.applied.ultracodeAvailable === false);
      }
    }
    const level = effortForModel(requested, account?.models, live.state.model ?? conv?.model);
    const moved = o.force === true || level !== (live.state.effort?.requested ?? null);
    const unsent = modelChange && available && conv?.ultracode === true && live.state.ultracode?.requested !== true;
    if (!moved && !unsent) {
      if (!modelChange) await this.readAppliedEffort(live, proc);
      return;   // a model change: the read above is its readback
    }
    const keep = unsent || (live.state.ultracode?.requested ?? false) || conv?.ultracode === true || live.state.ultracode?.applied === true;
    const settings: Record<string, unknown> = moved ? { effortLevel: level } : {};
    if (keep) settings.ultracode = true;
    try {
      await proc.request('apply_flag_settings', { settings }, CONTROL_TIMEOUT_MS);
    } catch (e) {
      // A CLI that refuses ultracode outright ("ultracode is not available", the Remote Control bridge's reply) applied nothing: the level
      // goes out alone, and the preference waits, as on a spawn (ultracodeUnavailable).
      if (live.proc !== proc || !keep || !(e instanceof ControlRequestError && e.kind === 'error' && isUltracodeUnavailable(errorMessage(e)))) throw e;
      live.state.ultracode = { ...live.state.ultracode, requested: false, applied: false };
      if (!moved) return;
      await proc.request('apply_flag_settings', { settings: { effortLevel: level } }, CONTROL_TIMEOUT_MS);
      if (live.proc !== proc) return;
      live.state.effort = { requested: level };
      await this.readAppliedEffort(live, proc);
      return;
    }
    if (live.proc !== proc) return;
    if (moved) live.state.effort = { requested: level };   // the applied level is read again below
    if (keep) live.state.ultracode = { ...live.state.ultracode, requested: true };   // and the applied flag
    await this.readAppliedEffort(live, proc, { ultracode: keep || modelChange });
  }

  /**
   * get_settings `applied.effort` (2.1.273) into live.effort.applied; true when it changed. A CLI without it leaves applied unknown.
   * `o.ultracode`: read `applied.ultracode` out of the same response too (after an effortLevel request, which the CLI couples to it),
   * so the pair costs one round-trip and not two.
   */
  private async readAppliedEffort(live: Live, proc: ClaudeProcess, o: { ultracode?: boolean } = {}): Promise<boolean> {
    const r = await this.getSettings(live, proc);
    if (live.proc !== proc || !r) return false;
    const changed = o.ultracode ? this.setAppliedUltracode(live, r) : false;
    return this.setAppliedEffort(live, r) || changed;
  }

  /** The `applied.effort` half of a get_settings response; true when it changed. A CLI without the field leaves applied unknown. */
  private setAppliedEffort(live: Live, r: GetSettingsResponse): boolean {
    if (!isObject(r.applied) || !('effort' in r.applied)) return false;
    const applied = isEffortLevel(r.applied.effort) ? r.applied.effort : null;
    if (live.state.effort && 'applied' in live.state.effort && live.state.effort.applied === applied) return false;
    live.state.effort = { ...live.state.effort, applied };
    return true;
  }

  /**
   * Brings a live entry's session ultracode in line with `requested` (Conversation.ultracode). A live process gets `apply_flag_settings`
   * when the state changes (`force`: always), then get_settings reads back live.ultracode.applied and the level. Without a process only
   * `requested` changes (applied is unknown until the next start). Does not emit.
   *
   * Ultracode runs at whatever level the session has (SDK `Settings.ultracode`, "at any effort level"; TF 5.10), and in MuxCode it is a
   * switch of its own (§5.8): ON is `{ ultracode: true }`, OFF is `{ ultracode: null }`, and neither touches the level.
   *
   * Over stream-json the CLI never refuses the request — on a session that cannot run it, it answers success and records it as requested
   * but not in effect, and a later model that can run it turns it on by itself (`set_model` keeps the flag, TF 5.10). So an explicit
   * toggle (`force`) reads get_settings `applied.ultracodeAvailable` first (workflows on and a model that supports it): unavailable sends
   * nothing, reverts the stored + live requested and warns. Re-applying the stored preference on spawn sends it either way. A CLI that does
   * refuse ("ultracode is not available", code ultracode_unavailable; the Remote Control bridge's wording) is handled as unavailable. Any
   * other error propagates.
   */
  private async syncUltracode(live: Live, requested: boolean | undefined, o: { force?: boolean } = {}): Promise<void> {
    const on = requested === true;
    const proc = live.proc;
    const prev = live.state.ultracode?.requested ?? false;
    if (!proc || proc.exited) {
      live.state.ultracode = { ...live.state.ultracode, requested: on };
      return;
    }
    if (o.force || on !== prev) {
      if (on && o.force) {
        const before = await this.getSettings(live, proc);
        if (live.proc !== proc) return;
        if (isObject(before?.applied) && before.applied.ultracodeAvailable === false) {
          this.ultracodeUnavailable(live, on, prev, o);
          return;
        }
      }
      try {
        await proc.request('apply_flag_settings', { settings: { ultracode: on ? true : null } }, CONTROL_TIMEOUT_MS);
      } catch (e) {
        if (live.proc !== proc) throw e;
        if (e instanceof ControlRequestError && e.kind === 'error' && isUltracodeUnavailable(errorMessage(e))) {
          this.ultracodeUnavailable(live, on, prev, o);
          return;
        }
        throw e;
      }
      if (live.proc !== proc) return;
      live.state.ultracode = { ...live.state.ultracode, requested: on };   // the applied state is read again below
    }
    await this.readAppliedUltracode(live, proc);
  }

  /**
   * Ultracode ON that cannot run on this session (syncUltracode). An explicit toggle (`force`) undoes the optimistic store + live requested
   * and warns (§A3). A CLI that refuses a STORED preference re-applied on spawn (resume/continue) keeps the preference (a capable account
   * applies it later) and only marks it inactive here — no notice: the switch's model gating already explains the state.
   */
  private ultracodeUnavailable(live: Live, on: boolean, prev: boolean, o: { force?: boolean }): void {
    if (o.force) {
      this.o.store.updateConversation(live.id, { ultracode: prev });
      live.state.ultracode = { ...live.state.ultracode, requested: prev };
      this.notice('warn', ULTRACODE_UNAVAILABLE_NOTE, live.id);
    } else {
      live.state.ultracode = { ...live.state.ultracode, requested: on, applied: false };
    }
  }

  /**
   * One get_settings round-trip; undefined when it fails or answers with something that is not an object. Every answer is also read for
   * settings files the CLI skipped (noteSkippedSettings).
   */
  private async getSettings(live: Live, proc: ClaudeProcess): Promise<GetSettingsResponse | undefined> {
    try {
      const r = await proc.request<GetSettingsResponse>('get_settings', {}, CONTROL_TIMEOUT_MS);
      if (!isObject(r)) return undefined;
      if (live.proc === proc) this.noteSkippedSettings(live, r);
      return r;
    } catch {
      return undefined;
    }
  }

  /**
   * "Settings not loaded" (TF 5.6 get_settings, TF 8.1 settings skew): a settings file the CLI cannot validate is dropped WHOLE and
   * silently — nothing on stderr or in any frame; get_settings' `errors` is the one place that says so (the pinned 2.1.280 dropped the
   * owner's user settings over `"attribution": false`, which the terminal's newer CLI accepts). Each skipped file becomes one warn note in
   * the transcript, naming the file and the key that did it, once per conversation, file and key while MuxCode runs (every spawn reads
   * get_settings again). Does not emit state.
   */
  private noteSkippedSettings(live: Live, r: GetSettingsResponse): void {
    const fresh = settingsErrorsOf(r).filter((e) => !live.settingsWarned?.has(`${e.file}\n${e.path}`));
    if (fresh.length === 0) return;
    for (const e of fresh) (live.settingsWarned ??= new Set()).add(`${e.file}\n${e.path}`);
    for (const text of settingsSkippedNotes(fresh, this.o.home)) this.pushSystemNote(live, 'warn', text);
  }

  /** get_settings `applied.ultracode` into live.ultracode.applied; true when it changed. get_settings omitting it = applied is `requested`. */
  private async readAppliedUltracode(live: Live, proc: ClaudeProcess): Promise<boolean> {
    const r = await this.getSettings(live, proc);
    if (live.proc !== proc || !r) return false;
    return this.setAppliedUltracode(live, r);
  }

  /** The `applied.ultracode` half of a get_settings response (above, and the one readAppliedEffort already made); true when it changed. */
  private setAppliedUltracode(live: Live, r: GetSettingsResponse): boolean {
    const requested = live.state.ultracode?.requested ?? false;
    const applied = isObject(r.applied) && 'ultracode' in r.applied ? r.applied.ultracode === true : requested;
    if (live.state.ultracode && 'applied' in live.state.ultracode && live.state.ultracode.applied === applied) return false;
    live.state.ultracode = { ...live.state.ultracode, applied };
    return true;
  }

  /**
   * Why a start failed, for the session's error. A start-up failure the CLI named (TF 5.15: `startup_failure_reason`, which buildChildEnv
   * asks for) is said in plain words — the kill switch's stderr would otherwise end on "claude update", which cannot update the binary
   * MuxCode ships. Else the spawn error, the timeout, or the last stderr lines (redacted).
   */
  private startFailure(live: Live, proc: ClaudeProcess, e: unknown, env: Record<string, string>): string {
    if (live.startupFailure) return startupFailureMessage(live.startupFailure, env, this.o.binary());
    const stderr = stderrForUi(proc.stderrTail(), 3, env);
    if (proc.spawnError) return `The claude binary could not be started: ${proc.spawnError.message}`;
    if (e instanceof ControlRequestError && e.kind === 'timeout') return 'Claude Code did not respond while starting';
    if (proc.exited || (e instanceof ControlRequestError && (e.kind === 'exit' || e.kind === 'not_sent'))) {
      return stderr || 'Claude Code exited while starting';
    }
    return errorMessage(e);
  }

  private loadMcpBase(live: Live, account: Account, cwd: string): void {
    const lister = this.mcpLister();
    Promise.resolve().then(() => lister(account, cwd)).then((servers) => {
      if (this.disposed || live.segment?.accountId !== account.id) return;
      live.mcpBase = servers;
      live.state.mcpServers = mergeLiveMcpStatus(servers, live.mcpInit);
      this.emitState(live, { summaries: false });
    }, () => undefined);
  }

  /**
   * §5.8: holds a message for the end of the running turn ("interrupt and send" ones lead, in the order they came; only an older CLI's send
   * now queues one, see send). `generated`: MuxCode wrote it, so it goes out without origin human (TF 5.4). Emits.
   */
  private enqueue(live: Live, text: string, interrupt: boolean, generated = false): void {
    const message: QueuedEntry = { id: randomUUID(), text, ts: this.now(), ...(generated ? { generated: true } : {}) };
    if (interrupt) {
      message.interrupt = true;
      const at = live.queue.findIndex((m) => !m.interrupt);
      live.queue.splice(at < 0 ? live.queue.length : at, 0, message);
    } else {
      live.queue.push(message);
    }
    live.queueHeld = false;   // the owner sent again: what an interrupt held goes with it, in order
    this.syncQueueState(live);
    this.emitState(live, { summaries: false });
  }

  private syncQueueState(live: Live): void {
    if (live.queue.length) live.state.queuedMessages = live.queue.map(({ generated: _generated, ...m }) => ({ ...m }));
    else {
      delete live.state.queuedMessages;
      live.queueHeld = false;
    }
  }

  /**
   * §5.8: sends what the queue holds once no turn runs — an "interrupt and send" message alone (it answers the interruption), otherwise
   * everything queued at once (the CLI merges queued prompts into one turn, TF 5.4). Nothing goes out without a process, during a turn, a
   * start, a stop, a switch or a respawn in flight, nor — unless `force` (the user's own send) — while limited, in error, signed out or
   * held by an interrupt (`queueHeld`): the next turn end, respawn or send retries. A respawn that is only queued does not hold it: one
   * deferred behind background work could wait for hours, and the running process takes the messages meanwhile. Each message keeps its
   * queue id as the frame uuid (the transcript item id) and, but for a prompt MuxCode wrote, origin human (TF 5.4).
   */
  private flushQueue(live: Live, o: { force?: boolean } = {}): void {
    if (!live.queue.length || this.disposed || live.stopping || live.switching || live.respawning) return;
    if (!this.agentAlive(live) || this.isTurnActive(live) || live.state.phase === 'starting') return;
    if (!o.force && (live.state.phase === 'limited' || live.state.phase === 'error' || live.authFailed || live.queueHeld)) return;
    const batch = live.queue[0]!.interrupt ? live.queue.slice(0, 1) : live.queue.slice();
    if (live.agent) {
      // A driver takes the batch as ONE prompt, a part per message (Grok: a text block each, then an image block per image @mention, TF 10.12), each keeping its queue id — but
      // never a slash command with anything else: grok joins the blocks with a blank line (TF 10.12), so a command would take the next
      // message as its argument, or not run at all behind one (Claude's CLI never merges a command either, TF 5.4). A command goes alone,
      // and a batch stops before the next one; the rest goes at the next turn's end, as a send-now message's does.
      const cut = isSlashText(batch[0]!.text) ? 1 : batch.findIndex((m, i) => i > 0 && isSlashText(m.text));
      if (cut > 0) batch.splice(cut);
      for (const m of batch) live.queue.splice(live.queue.indexOf(m), 1);
      this.syncQueueState(live);
      try {
        this.promptAgent(live, live.agent, batch.map((m) => ({ uuid: m.id, text: m.text, human: m.generated !== true })), {});
      } catch (e) {
        live.queue.unshift(...batch);
        this.syncQueueState(live);
        this.emitState(live, { summaries: false });
        this.notice('error', `Couldn't send a queued message: ${errorMessage(e)}`, live.id);
      }
      return;
    }
    for (const m of batch) {
      live.queue.splice(live.queue.indexOf(m), 1);
      this.syncQueueState(live);
      try {
        this.writeUser(live, m.text, { uuid: m.id, human: m.generated !== true });   // emits the state (queue included)
      } catch (e) {
        live.queue.unshift(m);
        this.syncQueueState(live);
        this.emitState(live, { summaries: false });
        this.notice('error', `Couldn't send a queued message: ${errorMessage(e)}`, live.id);
        return;
      }
    }
  }

  /**
   * Writes one prompt. `human`: the owner's own words (typed on the desktop, a phone or the Inbox, a queued message, /clear's rest of the
   * line), stamped origin `{kind:'human'}` — the CLI treats a frame without one as unattributed and fails it closed at its isHuman() gates,
   * and counts only human ones in `queued_turn_count` (TF 5.4); a prompt MuxCode wrote (the continuation prompt, a handoff summary, a
   * scheduled resume) never is. `priority: 'now'` is send now (§5.8): a person's message the CLI delivers into the running turn.
   */
  private writeUser(live: Live, text: string, o: { handoffSummary?: boolean; autoTitle?: boolean; uuid?: string; human?: boolean; priority?: 'now' | 'later' } = {}): void {
    const uuid = o.uuid ?? randomUUID();
    if (live.agent) {
      // A driver's prompt of one part (no priority: a driver is never sent a prompt while its turn runs).
      this.promptAgent(live, live.agent, [{ uuid, text, human: o.human === true }], o);
      return;
    }
    const proc = live.proc;
    // A uuid makes the frame idempotent in the reducer (§3), and the result that ran it names it (user_message_uuids, TF 5.4). Priority
    // "later" (TF 5.4): the CLI never folds it into a turn already running (the default "next" does, at the next tool result); with no turn
    // running it starts one at once. So a race with MuxCode's own turn tracking can't turn a message into a mid-turn interruption either
    // (§5.8 message queue).
    const frame = {
      type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '', uuid, priority: o.priority ?? 'later',
      ...(o.human ? { origin: { kind: 'human' } } : {}),
    };
    if (!proc || !proc.trySend(frame)) throw new Error('Claude Code is not accepting input (the process has exited)');
    this.promptWritten(live, uuid, text, applyFrame(live.tx, frame, { segmentIndex: live.segment?.index ?? 0, now: this.now() }), o);
  }

  /**
   * One prompt to a driver (grok design §7.1): its parts go as one request, and each part's echoed user item reaches promptWritten. Throws,
   * nothing sent, when the driver no longer takes input, while its turn runs, for a refused command, or when an image it mentions can't be read.
   */
  private promptAgent(live: Live, driver: AgentDriver, parts: PromptPart[], o: { handoffSummary?: boolean; autoTitle?: boolean }): void {
    const echoed = driver.prompt(live.tx, parts, { segmentIndex: live.segment?.index ?? 0, now: this.now() });
    if (!echoed) throw new Error(`${PROVIDER_CAPS[driver.provider].name} is not accepting input (the session has ended)`);
    for (const p of parts) this.promptWritten(live, p.uuid, p.text, echoed.filter((i) => i.id === p.uuid), o);
  }

  /**
   * A prompt went to the engine (grok design D3): writeUser's frame, or one part of a driver's prompt batch. `echoed` is its user item as
   * the reducer made it. The turn binding waits for `uuid` (§5.8), the turn runs and owes the owner one "finished" (§5.8b), an ended
   * segment is open again, and the first prompt names an unnamed session (§9.4 (b)).
   */
  private promptWritten(live: Live, uuid: string, text: string, echoed: ChatItem[], o: { handoffSummary?: boolean; autoTitle?: boolean }): void {
    live.outstanding.add(uuid);
    if (live.segment && (runsOnDriver(providerOf(live.segment)))) (live.sentOn ??= new Set()).add(live.segment.id);   // a later resume knows a prompt was written
    let changed = echoed;
    if (o.handoffSummary) {
      changed = changed.map((it) => {
        if (it.kind !== 'user') return it;
        const flagged: UserItem = { ...it, handoffSummary: true };
        this.putItem(live, flagged);
        return flagged;
      });
    }
    this.queueItems(live, changed, true);
    live.turnRunning = true;
    live.turnNotify = true;   // this turn owes the owner one "finished" (§5.8b); a limit, an error or a stop spends it instead
    live.awaitingStart = true;   // until the CLI acknowledges this prompt, an idle is the previous turn's (onSessionState)
    if (live.segment?.endedAt !== undefined) {
      live.segment = this.o.store.updateSegment(live.id, live.segment.id, { endedAt: undefined, endReason: undefined });
    }
    live.authFailed = false;
    if (live.state.phase === 'idle' || live.state.phase === 'closed' || live.state.phase === 'starting' || live.state.phase === 'error') {
      live.state.phase = 'running';
    }
    this.emitState(live);
    // §9.4 (b): until an ai-title exists, the first prompt (one line, ≤ 80 characters) names an unnamed session.
    const conv = this.conv(live.id);
    const title = promptTitle(text);
    if (o.autoTitle !== false && !o.handoffSummary && conv.titleSource !== 'user' && conv.title === DEFAULT_CONVERSATION_TITLE && title
      && text.trim() !== CONTINUE_PROMPT) {
      this.o.store.setAutoTitle(live.id, title);
    } else {
      this.o.store.updateConversation(live.id, {});   // bumps updatedAt (lists are newest first)
    }
  }

  private async stopProcess(live: Live, interrupt: boolean, waitMs: number): Promise<void> {
    const driver = live.agent;
    if (driver) {
      // A driver's own stop sequence (grok design D21): session/cancel and up to `cancelWaitMs` for the turn's end, session/close, EOF,
      // its grace (Grok's 4 s, TF 10.5), SIGTERM, SIGKILL. The cancel waits no longer than this stop's own budget: on quit (DISPOSE_WAIT_MS)
      // the whole sequence stays within 8.5 s, under the 10 s quit timeout.
      live.stopping = true;
      try {
        await driver.stop({ cancelWaitMs: interrupt ? Math.min(INTERRUPT_WAIT_MS, waitMs) : 0, graceMs: waitMs });
      } finally {
        live.stopping = false;
      }
      return;
    }
    const proc = live.proc;
    if (!proc) return;
    live.stopping = true;
    try {
      if (!proc.exited) {
        // The phase alone is not enough: continueOn has already set 'switching' while the source turn may still run.
        if (interrupt && (live.turnRunning || live.state.phase === 'running' || live.state.phase === 'requires_action')) {
          // TF 3.5 step 3.1: interrupt a running turn and wait for its result / idle.
          const ended = this.waitTurnEnd(live, INTERRUPT_WAIT_MS);
          await proc.request('interrupt', {}, INTERRUPT_WAIT_MS).catch(() => undefined);
          await ended;
        }
        proc.closeInput();                      // an idle CLI exits 0 (TF 5.4)
        await proc.waitForExit(waitMs);         // SIGTERM after waitMs, SIGKILL 2 s later
      }
    } finally {
      live.stopping = false;
    }
  }

  private waitTurnEnd(live: Live, ms: number): Promise<void> {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        this.cancel(timer);
        resolve();
      };
      const timer = this.later(finish, ms);
      live.turnWaiters.push(finish);
    });
  }

  private resolveWaiters(live: Live): void {
    for (const w of live.turnWaiters.splice(0)) w();
  }

  private onExit(live: Live, proc: ClaudeProcess, code: number | null, signal: NodeJS.Signals | null, env: Record<string, string>): void {
    if (live.proc !== proc) return;
    live.proc = undefined;
    this.processGone(live, {
      exitedCleanly: code === 0 && signal === null,
      crashText: () => {
        const tail = stderrForUi(proc.stderrTail(), 5, env);
        return live.startupFailure ? startupFailureMessage(live.startupFailure, env, this.o.binary())
          : `Claude Code exited unexpectedly (${signal ?? `code ${code}`})${tail ? `\n${tail}` : ''}`;
      },
      crashAlert: 'Claude Code stopped unexpectedly',
    });
  }

  /**
   * The engine is gone (grok design D3): Claude's process exited (onExit, which has cleared `live.proc`), or a driver's. Releases the lock
   * and the account, ends the turn and its cards, finishes open items, drops what lived with the process (a queued respawn, Chrome, the
   * agent browser's and computer control's servers: never set for a driver) and lands the phase. An exit MuxCode did not ask for
   * (`exitedCleanly` false, no stop, no dispose) is an error: `crashText()` is its lastError, and `crashAlert` rings when it cut a turn
   * short (§5.8b).
   */
  private processGone(live: Live, o: { exitedCleanly: boolean; crashText: () => string; crashAlert: string }): void {
    live.agent = undefined;   // a driver's exit (spawnGrok's onExit); Claude's onExit has cleared `proc`, and `agent` is never set beside it
    if (live.lockSid) {
      this.lock.release(live.lockSid, ownerOf(live.id));
      live.lockSid = undefined;
    }
    this.unmarkActive(live);
    live.turnRunning = false;
    live.awaitingStart = false;
    live.outstanding.clear();
    this.finishOpenItems(live);
    live.state.pendingPermissions = [];
    live.keptAsks?.clear();
    this.cancel(live.respawnTimer);
    live.respawnTimer = undefined;
    delete live.state.pid;
    // A queued bypass respawn is moot now the process is gone (the next send spawns fresh with the persisted mode): drop it and its
    // pending chip so the UI doesn't keep showing "Bypass starts when the current task finishes" on a dead/errored session. (State
    // is emitted below.)
    live.pendingRespawn = undefined;
    live.state.permissionModePending = undefined;
    live.state.chrome = undefined;   // Claude in Chrome lives with the process; the next spawn reads the stored choice (TF 5.13)
    live.browserMcp = undefined;     // so does the agent browser's server (the approved sites stay for the session)
    live.browserCallSites = undefined;
    live.browserAsks = undefined;
    if (live.state.browser) live.state.browser = { ...live.state.browser, connected: false };
    // And computer control's: its calls end, its cards go, the lock is freed; the grants stay for a restart of the session (§5.21).
    live.computerMcp?.abortAll();
    live.computerMcp = undefined;
    this.cancelComputerAsks(live);
    void this.o.computer?.release(live.id, 'exit').catch(() => undefined);
    this.syncComputerState(live);
    // Everything this process wrote is in the items already (live frames): the transcripts as they are now are the loaded history, so an
    // idle session re-reads them only once something else (a Claude terminal, another app) writes the session (checkFresh).
    const conv = this.o.store.getConversation(live.id);
    if (conv && live.loaded && !live.loading && live.historyKey !== undefined) live.historyKey = this.historyKeySync(conv);
    const clean = live.stopping || this.disposed || o.exitedCleanly;
    if (live.switching) {
      // continueOn owns the phase
    } else if (!clean) {
      if (live.state.phase !== 'limited') live.state.phase = 'error';
      live.state.lastError = o.crashText();
      // A crash mid-turn is the other way a session stops needing the owner's attention quietly (§5.8b).
      if (live.turnNotify && !live.authFailed) this.notify('alert', live.id, o.crashAlert);
      live.turnNotify = false;
    } else if (live.state.phase !== 'limited' && !(live.state.phase === 'error' && live.authFailed)) {
      live.state.phase = 'closed';
    }
    this.resolveWaiters(live);
    this.flushItems(live);
    this.emitState(live);
    // §B: the process is gone, so any still-live background task materialises as `ended` (parentAlive is now false) — flush once more.
    if (live.state.backgroundTasks && (live.state.backgroundTasks.running > 0 || live.state.backgroundTasks.total > 0)) {
      this.scheduleBackgroundEmit(live, true);
    }
  }

  /** On exit nothing streams any more and tool calls of this segment that never finished will not. */
  private finishOpenItems(live: Live): void {
    const index = live.segment?.index;
    const changed: ChatItem[] = [];
    live.tx.items.forEach((it, i) => {
      let next: ChatItem | undefined;
      if ((it.kind === 'assistant_text' || it.kind === 'thinking') && it.streaming) next = { ...it, streaming: false };
      else if (it.kind === 'tool_use' && it.status === 'running' && it.segmentIndex === index) {
        next = { ...it, status: 'error', result: it.result ?? { text: 'Interrupted', isError: true } };
      }
      if (next) {
        live.tx.items[i] = next;
        changed.push(next);
      }
    });
    if (changed.length) this.queueItems(live, changed, false);
    // A driver's reducer cursor: the gone process's open calls and prompts drop what they held (a Claude transcript has none).
    releaseAcpCursor(live.tx);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // internals: frames

  private onFrame(live: Live, proc: ClaudeProcess, frame: any): void {
    if (live.proc !== proc || !isObject(frame)) return;
    // A start-up failure's result (TF 5.15) comes before any initialize answer and is no turn: the start's error says it (startFailure).
    // Never the reducer: its errors[] echo the environment verbatim, a proxy URL's password with it.
    const failure = startupFailureOf(frame);
    if (failure) {
      live.startupFailure = failure;
      return;
    }
    // A turn MuxCode did not start: the CLI's own, for a background task that finished (TF 5.4). It runs until its result.
    if (!live.turnRunning && startsTurn(frame)) this.beginCliTurn(live);
    switch (frame.type) {
      case 'command_lifecycle':
        // TF 5.4: a prompt the CLI dropped from its queue gets no result naming it, so the turn binding stops waiting for it.
        if (typeof frame.command_uuid === 'string' && ['cancelled', 'discarded', 'refused'].includes(frame.state)) live.outstanding.delete(frame.command_uuid);
        break;
      case 'control_request':
        this.onControlRequest(live, proc, frame);
        return;
      case 'control_cancel_request':
        this.onControlCancel(live, frame);
        return;
      case 'rate_limit_event':
        this.onRateLimitEvent(live, frame);
        return;
      case 'ai-title':
        if (typeof frame.aiTitle === 'string') this.setAutoTitle(live.id, frame.aiTitle);
        return;
      case 'system':
        if (frame.subtype === 'init') this.onInit(live, frame);
        else if (frame.subtype === 'session_state_changed') this.onSessionState(live, frame.state);
        else if (frame.subtype === 'commands_changed') {
          const commands = commandsFromList(frame.commands);   // the whole list again (TF 5.6)
          if (commands) live.commands = commands;
        }
        else if (frame.subtype === 'ai_title' || frame.subtype === 'ai-title') {
          const t = frame.aiTitle ?? frame.title;
          if (typeof t === 'string') this.setAutoTitle(live.id, t);
        }
        else if (frame.subtype === 'permission_denied' && typeof frame.tool_use_id === 'string') {
          // §5.8f: a call refused without a prompt (a deny rule, dontAsk, an async agent, the auto classifier) is never "allowed".
          (live.deniedCalls ??= []).push(frame.tool_use_id);
          if (live.deniedCalls.length > DENIED_KEPT) live.deniedCalls.splice(0, live.deniedCalls.length - DENIED_KEPT);
        }
        // §B: task_started/updated/progress/notification, background_tasks_changed and init feed the background reducer. applyBackgroundFrame
        // ignores every other subtype. The CLI sends a system/init at the start of EVERY turn (TF 5.8), so it ends nothing (a still-running
        // task stays running across turns); only a fresh state's first one reports a change, so a respawned process's list replaces the
        // previous one's. A task_notification flushes the throttle at once so a completion is not held back up to 250 ms.
        if (applyBackgroundFrame(live.bg, frame, this.now())) {
          this.scheduleBackgroundEmit(live, frame.subtype === 'task_notification');
          this.respawnAfterBackground(live);
        }
        break;
      case 'user':
        // §B: a Workflow launch's tool result is the only live source of its runId/transcriptDir/scriptPath, and an Agent launch's of its
        // resolved model (TF 5.8). applyBackgroundFrame attaches them to the task and ignores every other user frame.
        if (applyBackgroundFrame(live.bg, frame, this.now())) this.scheduleBackgroundEmit(live, false);
        break;
      case 'stream_event':
        // The API accepted a request, so the sign-in works (§5.6). Its start, not its committed `assistant` frame: a reply still streaming
        // when another session's failure resets the flag must not set it again at its end. Every spawn streams (--include-partial-messages);
        // an API error is a `<synthetic>` frame that never streams (TF 4.2), and a sub-agent's request runs on the same login.
        if (isObject(frame.event) && frame.event.type === 'message_start') live.apiAnswered = true;
        break;
      case 'assistant':
        if (typeof frame.error === 'string' && !frame.parent_tool_use_id) {
          if (typeof frame.uuid === 'string') live.lastErrorUuid = frame.uuid;
          if (frame.error === 'authentication_failed') this.onAuthFailed(live, frame);
        }
        if (!frame.parent_tool_use_id && isObject(frame.message) && frame.message.model !== '<synthetic>') {
          // Context size = the usage of the latest main-thread API request (every frame of one message repeats it). A result's usage adds
          // up every request of the turn, so a tool loop would count the context once per call.
          const tokens = contextTokensFromUsage(frame.message.usage);
          if (tokens !== undefined && tokens !== live.state.contextTokens) live.state.contextTokens = tokens;
        }
        // §B: an Agent call's `effort` input (2.1.292) is the only live source of the effort its sub-agent was asked to run at.
        if (applyBackgroundFrame(live.bg, frame, this.now())) this.scheduleBackgroundEmit(live, false);
        this.noteAgentToolUses(live, frame);
        break;
      default:
        break;
    }
    const changed = applyFrame(live.tx, frame, { segmentIndex: live.segment?.index ?? 0, now: this.now() });
    // Output the CLI retracted (refusal fallback, TF 5.3) leaves the renderer before the replacement arrives.
    this.queueRemovals(live, takeRemovedIds(live.tx));
    if (changed.length) this.queueItems(live, this.markDenied(live, changed), frame.type !== 'stream_event' || changed.some((i) => !('streaming' in i && i.streaming)));
    if (frame.type === 'result') this.onResult(live, frame);
  }

  /**
   * A driver's event (grok design D3, agent/types.ts), routed to the tails Claude's frames reach: onFrame's item queue, beginCliTurn,
   * endTurn, raiseAsk, withdrawAsk, followSessionId and authFailed, so the two engines share every rule about turns, cards, the lock and
   * the phase. An event of a driver the session no longer runs is dropped, as onFrame drops a replaced process's frames. spawnGrok sets
   * `live.agent` before the driver's start, so what the start reports arrives here too.
   */
  private onAgentEvent(live: Live, driver: AgentDriver, ev: AgentEvent): void {
    if (live.agent !== driver) return;
    switch (ev.type) {
      case 'items':
        this.queueRemovals(live, ev.removed ?? []);
        if (ev.changed.length) this.queueItems(live, this.markDenied(live, ev.changed), ev.urgent);
        return;
      case 'turn_started':
        this.beginCliTurn(live);
        return;
      case 'answered':
        // The API accepted the turn's request (§5.6): Claude's message_start. Once per turn, so a reply still streaming when another
        // session on the account loses the sign-in (authFailed resets the flag) does not set it again.
        live.apiAnswered = true;
        return;
      case 'turn_ended': {
        const end = ev.end;
        // As onResult: the limit first (it ends the segment and owns the phase), else a turn that went well clears the last error.
        if (end.limit) this.onLimit(live, end.limit, undefined);
        else if (!live.authFailed && live.state.phase !== 'limited' && !end.isError) live.state.lastError = undefined;
        if (end.transient && end.errorText) this.pushSystemNote(live, 'warn', `${end.errorText} ${AGENT_TRANSIENT_WAY_ON}`);
        // A turn that failed for another reason (a JSON-RPC error, retries exhausted) leaves what Grok said; a lost sign-in said its own.
        else if (end.isError && !end.limit && end.errorText && !live.authFailed) this.pushSystemNote(live, 'error', agentTurnFailedText(PROVIDER_CAPS[driver.provider].name, end.errorText));
        for (const id of end.promptIds) live.outstanding.delete(id);
        const ends = live.outstanding.size === 0;
        if (ends) live.awaitingStart = false;
        // As onResult (§5.6): the turn's `answered` counts only while no lost sign-in on the account has reset it since; the flag resets.
        const answered = end.answered && live.apiAnswered === true && !live.authFailed;
        live.apiAnswered = false;
        this.endTurn(live, { ends, answered });
        return;
      }
      case 'ask':
        this.raiseAsk(live, { ...ev.request, createdAt: this.askCreatedAt(live, ev.request.requestId) }, ev.fromAgent);
        return;
      case 'ask_withdrawn':
        this.withdrawAsk(live, ev.requestId);
        return;
      case 'session_id': {
        const seg = live.segment;
        const name = PROVIDER_CAPS[driver.provider].name;
        if (seg && seg.claudeSessionId === live.lockSid) {
          if (ev.sessionId !== seg.claudeSessionId) this.followSessionId(live, seg, ev.sessionId, ev.transcriptPath, name);
        } else if (live.lockSid !== ev.sessionId) {
          // A new session's start (the segment is recorded once it is open, under the id the driver took): the lock follows now.
          // A new Copilot session's id is the server's, not the id MuxCode pre-locked, so that move is not a warning.
          const owner = ownerOf(live.id);
          const asked = live.lockSid;
          if (asked) this.lock.release(asked, owner);
          live.lockSid = this.lock.acquire(ev.sessionId, owner) ? ev.sessionId : undefined;
          if (!((driver.provider === 'copilot' || driver.provider === 'codex') && !seg)) {
            this.notice('warn', `${name} started session ${ev.sessionId} instead of ${asked ?? 'the one MuxCode asked for'}`, live.id);
          }
        }
        return;
      }
      case 'auth_failed':
        this.authFailed(live, ev.text);
        return;
      case 'fatal':
        // The engine is stopped first: its exit lands the phase, which the error then replaces. Fail closed (D12): the driver has sent
        // session/cancel already, so the stop waits for no turn's end before session/close and EOF, and its grace is the driver's own
        // (max(DISPOSE_WAIT_MS, exitGraceMs)): this stop runs first, and the driver's own stop() then joins it.
        void this.stopProcess(live, false, DISPOSE_WAIT_MS).catch(() => undefined).then(() => {
          if (live.switching) return;
          live.state.phase = 'error';
          live.state.lastError = ev.text;
          this.emitState(live);
        });
        return;
      case 'notice':
        // The driver's word about this session (an untested version, a setting it ignored): a note in its transcript.
        this.pushSystemNote(live, ev.level, ev.text);
        return;
      case 'title':
        this.setAutoTitle(live.id, ev.title);
        return;
      case 'commands':
        live.commands = ev.commands;
        return;
      case 'usage': {
        // The account's live windows (weekly credits as seven_day, grok design D9): an active account is not polled (TF 4.7, D14).
        const accountId = live.segment?.accountId ?? live.state.accountId;
        if (accountId) this.o.usage.ingestLiveWindows(accountId, ev.windows, ev.subscriptionType ? { subscriptionType: ev.subscriptionType } : undefined);
        return;
      }
      case 'model':
        live.state.model = ev.model;
        break;
      case 'effort_applied':
        live.state.effort = { ...live.state.effort, applied: ev.effort };
        break;
      case 'context':
        if (ev.tokens !== undefined) live.state.contextTokens = ev.tokens;
        if (ev.window !== undefined) live.state.contextWindow = ev.window;
        break;
      case 'cost':
        live.state.costUsd = ev.totalUsd;
        break;
      case 'background':
        live.state.backgroundTasks = { running: ev.running, total: Math.max(ev.running, live.state.backgroundTasks?.total ?? 0) };
        // The driver's count holds a restart (hasRunningBackground; grok design R8): once none runs, a waiting one gets its chance.
        this.respawnAfterBackground(live);
        break;
      case 'mcp_servers':
        live.state.mcpServers = ev.servers;
        break;
      default: {
        // A new event type fails the typecheck here until someone routes it.
        const never: never = ev;
        void never;
        return;
      }
    }
    this.emitState(live, { summaries: false });
  }

  /** A tool the user denied with a custom message still shows as denied (the reducer only knows the CLI's own texts). */
  private markDenied(live: Live, changed: ChatItem[]): ChatItem[] {
    if (live.denied.size === 0) return changed;
    return changed.map((it) => {
      if (it.kind !== 'tool_use' || it.status !== 'error' || !live.denied.has(it.toolUseId)) return it;
      const next: ChatItem = { ...it, status: 'denied' };
      this.putItem(live, next);
      return next;
    });
  }

  private onControlRequest(live: Live, proc: ClaudeProcess, frame: Record<string, any>): void {
    const requestId = frame.request_id;
    const req = isObject(frame.request) ? frame.request : {};
    if (typeof requestId !== 'string') return;
    if (req.subtype === 'mcp_message' && req.server_name === BROWSER_MCP_SERVER && live.browserMcp && live.proc === proc) {
      // The agent browser's MCP traffic (TF 5.14): answered by the process's McpServerSession, a notification with `{}`.
      const server = live.browserMcp;
      this.warnLiveHandshake(server, BROWSER_MCP_SERVER, req.message);
      server.handle(req.message).then(
        (mcpResponse) => { if (!proc.exited) proc.respond(requestId, { mcp_response: mcpResponse }); },
        (e) => { if (!proc.exited) proc.respondError(requestId, errorMessage(e)); },
      );
      return;
    }
    if (req.subtype === 'mcp_message' && req.server_name === COMPUTER_MCP_SERVER && live.computerMcp && live.proc === proc) {
      // Computer control's MCP traffic (§5.21), the same way. A tools/call may wait minutes for the owner; the CLI cancels it with
      // notifications/cancelled, which the session turns into the call's abort signal.
      const server = live.computerMcp;
      this.warnLiveHandshake(server, COMPUTER_MCP_SERVER, req.message);
      server.handle(req.message).then(
        (mcpResponse) => { if (!proc.exited) proc.respond(requestId, { mcp_response: mcpResponse }); },
        (e) => { if (!proc.exited) proc.respondError(requestId, errorMessage(e)); },
      );
      return;
    }
    if (req.subtype !== 'can_use_tool') {
      proc.respondError(requestId, `MuxCode does not handle ${String(req.subtype)} requests`);
      return;
    }
    const toolName = typeof req.tool_name === 'string' ? req.tool_name : '';
    const toolUseId = typeof req.tool_use_id === 'string' ? req.tool_use_id : '';
    if (isComputerTool(toolName) && this.o.computer) {
      // Computer control answers every can_use_tool of its own tools at once (§5.21): the guard lives in the server's call path, which the
      // CLI reaches in every permission mode, and the CLI's own card would offer "Always allow" for a tool MuxCode must judge per call.
      // A name under the prefix is not proof of origin (§5.19): only MuxCode's own tools, and only for a process that has the server.
      const tool = toolName.slice(COMPUTER_TOOL_PREFIX.length);
      if (!this.o.computer.tools().some((t) => t.name === tool)) {
        proc.respond(requestId, { behavior: 'deny', message: COMPUTER_UNKNOWN_TOOL_MESSAGE, toolUseID: toolUseId });
        return;
      }
      if (!live.computerMcp || !this.o.store.getConversation(live.id)?.computer) {
        proc.respond(requestId, { behavior: 'deny', message: COMPUTER_DISCONNECTED_MESSAGE, toolUseID: toolUseId });
        return;
      }
      proc.respond(requestId, { behavior: 'allow', toolUseID: toolUseId, updatedInput: isObject(req.input) ? req.input : {} });
      return;
    }
    const browserTool = isAgentBrowserTool(toolName) ? toolName.slice(BROWSER_TOOL_PREFIX.length) : undefined;
    let browserSite: string | undefined;
    if (browserTool !== undefined && this.o.browser) {
      // The prefix names a server; it does not prove the tool is ours. Checked FIRST, and against the real tool list, because every
      // branch below answers without the CLI's card — and the "no page content" branch answers `allow`.
      if (!this.o.browser.tools().some((t) => t.name === browserTool)) {
        proc.respond(requestId, { behavior: 'deny', message: BROWSER_UNKNOWN_TOOL_MESSAGE, toolUseID: toolUseId });
        return;
      }
      // MuxCode answers every agent browser request itself (§5.19): the CLI's own card would offer "Always allow", a lasting rule for the
      // tool that skips every later site check. A process that still has the tools after the profile was cleared is refused at once.
      if (!live.state.browser) {
        proc.respond(requestId, { behavior: 'deny', message: BROWSER_DISCONNECTED_MESSAGE, toolUseID: toolUseId });
        return;
      }
      // Per-site approval, like Claude in Chrome: no page content involved, or a site this session allowed, runs without asking.
      try {
        browserSite = this.o.browser.siteFor(live.id, live.state.browser.profileId, browserTool, isObject(req.input) ? req.input : {});
      } catch {
        browserSite = undefined;   // not a web page: the tool refuses it itself
      }
      // An upload always asks, naming the files: approving a site never covers sending local files to it. Nor does it cover a call the CLI
      // marked suppress_always_allow_rule (TF 5.5): the site approval is the lasting answer the CLI refuses for it.
      const siteApproved = !!browserSite && live.browserSites?.has(browserSite) === true && req.suppress_always_allow_rule !== true;
      if (browserTool !== 'upload_file' && (!browserSite || siteApproved)) {
        // The site checked now is checked again when the call runs (the current tab can move in between).
        if (toolUseId) (live.browserCallSites ??= new Map()).set(toolUseId, browserSite);
        proc.respond(requestId, { behavior: 'allow', toolUseID: toolUseId, updatedInput: isObject(req.input) ? req.input : {} });
        return;
      }
      (live.browserAsks ??= new Map()).set(requestId, browserSite);
    }
    const p: PermissionRequest = { requestId, toolName: typeof req.tool_name === 'string' ? req.tool_name : 'tool', input: req.input, toolUseId };
    if (typeof req.display_name === 'string') p.displayName = req.display_name;
    if (typeof req.title === 'string') p.title = req.title;
    if (typeof req.description === 'string') p.description = req.description;
    if (typeof req.decision_reason === 'string') p.decisionReason = req.decision_reason;
    if (typeof req.blocked_path === 'string') p.blockedPath = req.blocked_path;
    if (Array.isArray(req.permission_suggestions)) p.suggestions = req.permission_suggestions;
    if (req.requires_user_interaction === true) p.requiresUserInteraction = true;
    // TF 5.5 flags. default_to_no: the clients draw Deny first and take one-key approval away. suppress_always_allow_rule: no lasting
    // rule. The CLI emits permission_suggestions unfiltered whatever the flag says, and its own strip of an answer drops only whole-tool
    // allow rules, so the suggestions are not kept (every client, an older phone included, then offers no Always allow) and
    // respondPermission refuses updatedPermissions for it.
    if (req.default_to_no === true) p.defaultToNo = true;
    if (req.suppress_always_allow_rule === true) {
      p.suppressAlwaysAllowRule = true;
      delete p.suggestions;
    }
    p.createdAt = this.askCreatedAt(live, requestId);
    if (browserTool !== undefined) {
      // MuxCode's own wording. The CLI's suggestions are dropped (an addRules for mcp__muxcode-browser__* would skip the site checks for
      // good); the only one is approving the site for the rest of the session, never sent to the CLI, and an upload offers none.
      p.title = 'Allow Claude to use the browser?';
      p.displayName = 'Browser';
      delete p.suggestions;
      delete p.blockedPath;
      const where = browserSite ? `on ${browserSite}` : 'in the browser';
      if (browserTool === 'upload_file') {
        // The card names the files and lists their full paths (the tool row shows only the names). The paths are read exactly as the tool
        // reads them, so a card can never leave one out; anything else is refused before the user is asked.
        const paths = uploadPaths(isObject(req.input) ? req.input.paths : undefined);
        if (!paths) {
          proc.respond(requestId, { behavior: 'deny', message: BROWSER_UPLOAD_PATHS_MESSAGE, toolUseID: toolUseId });
          live.browserAsks?.delete(requestId);
          return;
        }
        p.description = `Allow Claude to upload ${paths.map((f) => path.basename(f)).filter(Boolean).join(', ')} ${where}?`;
        p.paths = paths;
        p.blockedPath = paths.join(', ');
      } else {
        p.description = `Allow Claude to ${browserActionLabel(browserTool)} ${where}?`;
        // Withheld when the CLI suppresses lasting answers (TF 5.5): approving the site would be one.
        if (browserSite && !p.suppressAlwaysAllowRule) p.suggestions = [{ type: BROWSER_SITE_SUGGESTION, site: browserSite, destination: 'session' }];
      }
    }
    this.raiseAsk(live, p, typeof req.agent_id === 'string' && req.agent_id !== '');
  }

  /**
   * TF 5.5 can_use_tool: when the request arrived, for Mission Control's "waiting 6m" and oldest-first order (DESIGN §6.8 Inbox). A
   * re-sent request with the same id keeps its first stamp, so re-asking never makes it look newer than it is.
   */
  private askCreatedAt(live: Live, requestId: string): number {
    return live.state.pendingPermissions.find((x) => x.requestId === requestId)?.createdAt ?? this.now();
  }

  /**
   * A card from the engine (grok design D3): a can_use_tool (onControlRequest) or a driver's ask (onAgentEvent), stamped `createdAt`
   * already. It replaces a card with the same id, and `fromAgent` (a subagent's ask) keeps it past the turn's end (askArrived).
   */
  private raiseAsk(live: Live, p: PermissionRequest, fromAgent: boolean): void {
    const requestId = p.requestId;
    const wasWaiting = live.state.pendingPermissions.length > 0;
    live.state.pendingPermissions = [...live.state.pendingPermissions.filter((x) => x.requestId !== requestId), p];
    this.askArrived(live, requestId, fromAgent);
    this.flushItems(live);
    this.emitState(live);
    // Only the first card of a run (§5.8b): the CLI can ask for three tools in one breath, and three chimes is three interruptions
    // for one decision. Once the owner has cleared them all, the next card starts a new run and pings again.
    if (!wasWaiting) this.notify('approval', live.id, approvalBody(p));
  }

  private onControlCancel(live: Live, frame: Record<string, any>): void {
    this.withdrawAsk(live, frame.request_id);
  }

  /** The engine withdrew a card (grok design D3): Claude's control_cancel_request, a driver's ask_withdrawn. */
  private withdrawAsk(live: Live, requestId: string): void {
    live.browserAsks?.delete(requestId);
    const before = live.state.pendingPermissions.length;
    live.state.pendingPermissions = live.state.pendingPermissions.filter((p) => p.requestId !== requestId);
    if (live.state.pendingPermissions.length === before) return;
    this.asksSettled(live);
    this.emitState(live);
  }

  private onRateLimitEvent(live: Live, frame: Record<string, any>): void {
    const accountId = live.segment?.accountId ?? live.state.accountId;
    const info = frame.rate_limit_info;
    this.o.usage.ingestRateLimitEvent(accountId, info);
    const r = classifyRateLimitEvent(accountId, info, this.now());
    if (r.block) live.lastEventBlock = r.block;
    if (r.warning) {
      live.state.warning = r.warning;
      this.emitState(live, { summaries: false });
      this.boostCandidates(live, accountId);
    } else if (isObject(info) && info.status === 'allowed' && live.state.warning) {
      delete live.state.warning;
      this.emitState(live, { summaries: false });
    } else if (needsCandidateBoost(this.o.usage.getAll().find((s) => s.accountId === accountId), this.now())) {
      this.boostCandidates(live, accountId);
    }
  }

  /** TF 4.7: near a limit, poll the two best other accounts every 3 min. */
  private boostCandidates(live: Live, accountId: string): void {
    const conv = this.o.store.getConversation(live.id);
    const project = conv ? this.o.store.getProject(conv.projectId) : undefined;
    const accounts = this.o.accounts();
    const ranked = rankAccounts({
      accounts, states: this.o.usage.getAll(), currentAccountId: accountId, sessionModel: live.state.model, now: this.now(),
      allowedAccountIds: project?.allowedAccountIds,
    });
    const provider = providerOf(accounts.find((a) => a.id === accountId));
    const ids = ranked
      .filter((c) => {
        const a = accounts.find((x) => x.id === c.accountId);
        // Same provider only: a near-limit Claude session never polls a Grok account, whose probes rotate its sign-in (TF 10.3).
        return c.accountId !== accountId && a?.status === 'ready' && providerOf(a) === provider;
      })
      .slice(0, 2)
      .map((c) => c.accountId);
    if (ids.length) this.o.usage.boostCandidates(ids);
  }

  private onInit(live: Live, frame: Record<string, any>): void {
    const seg = live.segment;
    if (seg && typeof frame.session_id === 'string' && frame.session_id && frame.session_id !== seg.claudeSessionId) {
      // TF 3.5 step 5: the CLI did not take the requested id. Follow it, so resume and the live lock use the real one.
      const sid = frame.session_id;
      this.followSessionId(live, seg, sid, path.join(path.dirname(seg.transcriptPath), `${sid}.jsonl`), 'Claude Code');
    }
    if (typeof frame.model === 'string' && frame.model) live.state.model = frame.model;
    // TF 5.3: the process's capabilities; SEND_NOW_CAPABILITY decides how ⌘↵ and Send now reach Claude (§5.8 message queue).
    if (Array.isArray(frame.capabilities)) live.capabilities = frame.capabilities.filter((c: unknown): c is string => typeof c === 'string');
    // Bypass that Settings switched off is never taken back from an init (every turn has one, TF 5.8): a process still in it — its live
    // switch failed, and the restart without the flag waits (leaveBypassLive) — keeps the stored mode, which computer control follows.
    const bypassRefused = frame.permissionMode === 'bypassPermissions' && this.o.settings().allowBypassPermissions !== true;
    if (isPermissionMode(frame.permissionMode) && !bypassRefused) {
      live.state.permissionMode = frame.permissionMode;
      // The CLI can decline the mode this process was LAUNCHED with and start in a fallback — a managed policy
      // (permissions.disableBypassPermissionsMode / disableAutoMode) or the one-time bypass-consent gate (research §Managed / §Bypass).
      // Reconcile so the stored mode matches reality (else every spawn re-attempts the declined mode) and surface the drop. Compare to
      // the LAUNCHED mode (not the stored one — the user may have queued a different mode for the next respawn), and only when the
      // stored mode still equals what we launched, so a re-init or a pending change is never clobbered.
      const launched = live.launchedPermissionMode;
      if (launched !== undefined && frame.permissionMode !== launched && this.o.store.getConversation(live.id)?.permissionMode === launched) {
        this.o.store.updateConversation(live.id, { permissionMode: frame.permissionMode });
        if (launched === 'bypassPermissions') {
          this.notice('warn', `Bypass permissions was declined at launch; the session is running in ${modeLabel(frame.permissionMode)}. Run \`claude --dangerously-skip-permissions\` once in a terminal to accept the disclaimer, then switch to Bypass again.`, live.id);
        } else if (launched === 'auto') {
          this.notice('warn', `Auto mode isn't available here; the session is running in ${modeLabel(frame.permissionMode)}.`, live.id);
        }
      }
    }
    // Hosts that publish it (not stream-json on 2.1.273) carry the level the next request sends; the newest init wins.
    if ('effort' in frame && (frame.effort === null || isEffortLevel(frame.effort))) live.state.effort = { ...live.state.effort, applied: frame.effort };
    if (Array.isArray(frame.mcp_servers)) {
      live.mcpInit = frame.mcp_servers;
      live.state.mcpServers = mergeLiveMcpStatus(live.mcpBase ?? [], frame.mcp_servers);
      // A process started with --chrome: find out once whether a browser is connected (no model turn; TF 5.13). No claude-in-chrome
      // server in init means Claude Code did not wire it for this account.
      if (live.state.chrome?.launched && live.proc && live.chromeCheckedProc !== live.proc) {
        live.chromeCheckedProc = live.proc;
        if (frame.mcp_servers.some((m) => isObject(m) && m.name === CHROME_MCP_SERVER)) void this.checkChrome(live.id).catch(() => undefined);
        else live.state.chrome = { launched: true, status: 'unavailable', message: CHROME_NOT_WIRED_MESSAGE, checkedAt: this.now() };
      }
    }
    // TF 3.2 suggests `memory_paths.auto` (<profile>/projects/<slug>/memory/) for the slug, but auto memory is keyed by the git-root
    // slug (TF 3.1): in a subfolder or worktree it is not the transcript's dir. The computed slug(realpath cwd) path stays; the memory
    // dir is only a hint for afterTurn when that file is missing.
    const auto = isObject(frame.memory_paths) ? frame.memory_paths.auto : undefined;
    const current = live.segment;
    if (live.newSegment && current && typeof auto === 'string' && auto) {
      const projectDir = path.dirname(auto.replace(/\/+$/, ''));
      if (path.dirname(projectDir) === path.join(profileDirFor(current.configDir, this.o.home), 'projects')) live.memoryProjectDir = projectDir;
    }
    this.emitState(live, { summaries: false });
  }

  /**
   * The engine runs another session id than the segment's (grok design D3): Claude's system/init (TF 3.5 step 5), a driver's session_id.
   * The lock, the segment's id and its transcript path follow it, so resume and the single-writer lock use the real one; `agentName`
   * names the engine in the notice.
   */
  private followSessionId(live: Live, seg: Segment, sid: string, transcriptPath: string, agentName: string): void {
    const owner = ownerOf(live.id);
    if (live.lockSid) this.lock.release(live.lockSid, owner);
    live.lockSid = this.lock.acquire(sid, owner) ? sid : undefined;
    live.segment = this.o.store.updateSegment(live.id, seg.id, { claudeSessionId: sid, transcriptPath });
    this.notice('warn', `${agentName} started session ${sid} instead of ${seg.claudeSessionId}`, live.id);
  }

  /**
   * `session_state_changed` (TF 5.3) comes only from a CLI whose env opts in, which MuxCode's never does (buildChildEnv): with it, the CLI
   * would report `running` for as long as background work runs (TF 5.8), and ↵ would queue behind it. Kept for a CLI that sends it anyway.
   */
  private onSessionState(live: Live, state: unknown): void {
    if (state === 'running' || state === 'requires_action') live.awaitingStart = false;
    // The previous turn's trailing idle, arriving after MuxCode already wrote the next prompt (awaitingStart): the new turn is not over.
    else if (state === 'idle' && live.awaitingStart) return;
    if (state === 'running' || state === 'requires_action') live.turnRunning = true;
    else if (state === 'idle') {
      live.turnRunning = false;
      live.outstanding.clear();   // the CLI says its queue is empty: nothing MuxCode wrote is still to run
      this.resolveWaiters(live);
    }
    if (live.switching) return;
    const phase = live.state.phase;
    const blocked = phase === 'limited' || phase === 'error';
    if (state === 'running') {
      if (!blocked) live.state.phase = live.state.pendingPermissions.some((p) => !live.keptAsks?.has(p.requestId)) ? 'requires_action' : 'running';
    } else if (state === 'requires_action') {
      if (!blocked) live.state.phase = 'requires_action';
    } else if (state === 'idle') {
      this.clearTurnAsks(live);
      if (phase === 'running' || phase === 'requires_action' || phase === 'starting') live.state.phase = 'idle';
      this.o.computer?.turnEnded(live.id);   // the lock goes at the turn's end; the grants stay for the session
    } else {
      return;
    }
    if (live.state.phase !== phase || state === 'idle') this.emitState(live);
    if (state === 'idle') {
      this.maybeNotifyTurnEnd(live);
      this.maybeRunPendingRespawn(live);   // a deferred respawn runs at the idle boundary
      this.flushQueue(live);
    }
  }

  /**
   * A turn the CLI started by itself while MuxCode knew of none (TF 5.4): a background task's wake turn, or a main-thread ask with no turn
   * known. It shows as running until its result; nothing of the owner's is in it, so its end rings nothing.
   */
  private beginCliTurn(live: Live): void {
    if (live.turnRunning || live.stopping || live.switching || !this.agentAlive(live) || live.state.phase === 'starting') return;
    live.turnRunning = true;
    if (live.state.phase === 'idle' || live.state.phase === 'closed') live.state.phase = 'running';
    this.emitState(live);
  }

  /**
   * Whether a `result` ends MuxCode's turn (§5.8 turn binding, TF 5.4). It names the prompts it ran (`user_message_uuids`): each leaves
   * `live.outstanding`, and the turn ends once none is left. A send now's preempted turn ends first (aborted_tools or aborted_streaming,
   * `queued_turn_count` ≥ 1) naming only the earlier prompt, so the session stays running for the new one. A turn the CLI started by itself
   * (a background task's wake turn: no uuids, `origin` task-notification) ends only a turn MuxCode did not start. A result without the list
   * (an older CLI, a zeroed delivery failure) ends the turn, as before.
   */
  private resultEndsTurn(live: Live, frame: Record<string, any>): boolean {
    const uuids = Array.isArray(frame.user_message_uuids) ? frame.user_message_uuids.filter((u: unknown): u is string => typeof u === 'string') : undefined;
    const origin = isObject(frame.origin) && typeof frame.origin.kind === 'string' ? frame.origin.kind : undefined;
    if (uuids) {
      for (const u of uuids) live.outstanding.delete(u);
      return live.outstanding.size === 0;
    }
    if (origin !== undefined && origin !== 'human') return live.outstanding.size === 0;
    live.outstanding.clear();
    return true;
  }

  private onResult(live: Live, frame: Record<string, any>): void {
    const ends = this.resultEndsTurn(live, frame);
    if (ends) live.awaitingStart = false;   // the CLI ran what was written: the idle that follows is this turn's own
    const accountId = live.segment?.accountId ?? live.state.accountId;
    const now = this.now();
    if (typeof frame.total_cost_usd === 'number' && Number.isFinite(frame.total_cost_usd)) live.state.costUsd = frame.total_cost_usd;
    // contextTokens comes from the turn's assistant frames (onFrame), never from this usage: it is the sum over the turn's requests.
    const usage = isObject(frame.usage) ? frame.usage : undefined;
    // The first turn after a continuation re-caches the conversation on the new org: that is the switch cost (TF 3.4).
    if (live.pendingCost && live.segment?.id === live.pendingCost.segmentId) {
      const tokens = usage?.cache_creation_input_tokens;
      if (typeof tokens === 'number' && Number.isFinite(tokens)) {
        const seg = live.segment;
        live.segment = this.o.store.updateSegment(live.id, seg.id, { firstTurnCacheCreationTokens: tokens });
        const id = switchItemId(seg.id);
        const at = live.tx.items.findIndex((i) => i.id === id);
        if (at >= 0) {
          const updated: SwitchItem = { ...(live.tx.items[at] as SwitchItem), cacheCreationTokens: tokens };
          live.tx.items[at] = updated;
          this.queueItems(live, [updated], true);
        }
      }
      live.pendingCost = undefined;
    }

    const r = classifyResultFrame(accountId, frame, now, live.lastEventBlock);
    const errorUuid = live.lastErrorUuid;
    live.lastEventBlock = undefined;
    live.lastErrorUuid = undefined;
    if (r.block) this.onLimit(live, r.block, errorUuid ?? (typeof frame.uuid === 'string' ? frame.uuid : undefined));
    else if (!live.authFailed && live.state.phase !== 'limited' && frame.is_error !== true) live.state.lastError = undefined;
    // TF 1.6 (2.1.318+): when the claude.ai sign-in this process sends ends for good, as the CLI read it for this result. Absent (an API
    // key or token, a result it did not number, an older CLI) says nothing; services.ts keeps it on the account (§5.6 signInEndsAt).
    const endsAt = signInEndFromCli(frame.credential_expires_at);
    if (endsAt !== undefined && accountId) {
      try {
        this.emit('sign-in-ends', { accountId, conversationId: live.id, endsAt });
      } catch (e) {
        console.error('[SessionManager] a sign-in-ends listener threw', e);
      }
    }
    // §5.6: a result without authentication_failed, of a turn the API answered, clears the account's lost sign-in; a limited one too
    // when an earlier request of the turn was accepted. A local command's result, or a limit on the turn's first request, proves nothing.
    const answered = live.apiAnswered === true && !live.authFailed;
    live.apiAnswered = false;
    this.endTurn(live, { ends, answered });
  }

  /**
   * The end of a turn, whichever engine ran it (grok design D3): Claude's `result` (onResult) and a driver's turn_ended (onAgentEvent).
   * `answered`: the API answered the turn and the sign-in did not fail meanwhile, so the account's lost sign-in clears (§5.6 auth-ok).
   * `ends`: no prompt MuxCode wrote is still to run (§5.8 turn binding); otherwise the session stays running and nothing goes out yet.
   */
  private endTurn(live: Live, o: { ends: boolean; answered: boolean }): void {
    const accountId = live.segment?.accountId ?? live.state.accountId;
    if (o.answered && accountId && this.o.accounts().find((a) => a.id === accountId)?.signInLost) {
      try {
        this.emit('auth-ok', { accountId, conversationId: live.id });
      } catch (e) {
        console.error('[SessionManager] an auth-ok listener threw', e);
      }
    }
    this.resolveWaiters(live);   // a stop waiting on the interrupted turn has its answer either way
    if (!o.ends) {
      // An earlier prompt's turn ended and MuxCode's newest is still to run (a send now preempted it), or a wake turn ended in front of a
      // prompt of MuxCode's: the session stays running, and nothing is sent, rung or restarted yet.
      this.flushItems(live);
      this.emitState(live);
      return;
    }
    // No session_state_changed (MuxCode's env never opts in, TF 5.3): a result ends the turn.
    live.turnRunning = false;
    if (live.state.phase === 'running' || live.state.phase === 'requires_action') {
      live.state.phase = 'idle';
      this.clearTurnAsks(live);
    }
    this.o.computer?.turnEnded(live.id);
    this.flushItems(live);
    this.emitState(live);
    this.maybeNotifyTurnEnd(live);
    this.maybeRunPendingRespawn(live);   // a respawn deferred mid-turn runs now that the turn ended (never mid-turn, never over background work)
    this.refreshContextWindow(live);
    this.flushQueue(live);               // §5.8: messages queued during the turn go out now (after a respawn instead, when one started)
    void this.afterTurn(live);
  }

  private onLimit(live: Live, block: LimitBlock, uuid: string | undefined): void {
    const conv = this.o.store.getConversation(live.id);
    const seg = live.segment;
    const segmentIndex = seg?.index ?? 0;
    const now = this.now();
    const duplicate = live.tx.items.some((i): i is LimitItem => i.kind === 'limit' && i.segmentIndex === segmentIndex
      && i.block.kind === block.kind && i.block.resetsAt === block.resetsAt);
    if (!duplicate) {
      const item: LimitItem = { kind: 'limit', id: limitItemId(uuid ?? randomUUID()), block, ts: now, segmentIndex };
      this.putItem(live, item);
      this.queueItems(live, [item], true);
    }
    if (!live.switching) live.state.phase = 'limited';   // continueOn owns the phase (its failure path restores 'limited')
    live.state.limit = block;
    delete live.state.warning;
    this.clearTurnAsks(live);   // the turn's cards go; a background agent's stays, the CLI still waits on it (§5.8 phases)
    if (seg) live.segment = this.o.store.endSegment(live.id, seg.id, endReasonForBlock(block));
    this.o.usage.ingestBlock(block);
    this.emitState(live);
    live.turnNotify = false;   // the turn ended, but "reached its session limit" is the thing to say, not "finished"
    if (duplicate || !conv) return;
    const alias = this.o.accounts().find((a) => a.id === block.accountId)?.alias ?? 'This account';
    const project = this.o.store.getProject(conv.projectId);
    const label = limitLabel(block.kind);
    this.o.activity.add({
      kind: 'limit_hit', text: `${alias} reached its ${label} in ${project?.name ?? conv.title}`, projectId: conv.projectId,
      conversationId: conv.id, accountId: block.accountId,
    });
    this.notify('alert', conv.id, limitBody(alias, label, block.resetsAt !== null ? formatResetsIn(block.resetsAt, now) : undefined));
  }

  private onAuthFailed(live: Live, frame: Record<string, any>): void {
    this.authFailed(live, assistantText(frame));
  }

  /**
   * The engine says the account's sign-in failed (grok design D3): Claude's authentication_failed (onAuthFailed), a driver's auth_failed.
   * `text` is the engine's own words, which say whether it was revoked, expired or a plain failure. Once per process.
   */
  private authFailed(live: Live, text: string): void {
    if (live.authFailed) return;
    live.authFailed = true;
    const accountId = live.segment?.accountId ?? live.state.accountId;
    // Revoked, expired or a plain failure, in the CLI's own words (TF 1.6); the error code alone said that it failed.
    const reason = signInLossFromText(text);
    // A request accepted before this failure (another session's turn on the account, its reply maybe still streaming) no longer proves
    // the sign-in works; one accepted after it does.
    for (const other of this.lives.values()) {
      if ((other.segment?.accountId ?? other.state.accountId) === accountId) other.apiAnswered = false;
    }
    const alias = this.o.accounts().find((a) => a.id === accountId)?.alias ?? 'This account';
    if (!live.switching) live.state.phase = 'error';
    live.state.lastError = `${alias} needs to sign in again`;
    this.clearTurnAsks(live);   // as onLimit: a background agent's card stays while the CLI waits on it
    if (live.segment) live.segment = this.o.store.endSegment(live.id, live.segment.id, 'auth');
    this.notice('warn', `${alias} needs to sign in again. Reconnect it in Accounts, or continue this session with another account.`, live.id);
    live.turnNotify = false;
    this.notify('alert', live.id, `${alias} needs to sign in again`);
    try {
      this.emit('auth-failed', { accountId, conversationId: live.id, reason });
    } catch (e) {
      console.error('[SessionManager] an auth-failed listener threw', e);
    }
    this.emitState(live);
  }

  /** After a turn: confirm the transcript is where the segment says (TF 3.5 step 5), then pick up a new ai-title (§9.4). */
  private async afterTurn(live: Live): Promise<void> {
    const seg = live.segment;
    if (!seg) return;
    try {
      let transcriptPath = seg.transcriptPath;
      if (!existsSync(transcriptPath)) {
        const hinted = live.newSegment && live.memoryProjectDir ? path.join(live.memoryProjectDir, `${seg.claudeSessionId}.jsonl`) : undefined;
        // A Grok or Copilot segment is found by its own reader, never in a Claude profile.
        const found = runsOnDriver(providerOf(seg)) ? await readerFor(seg).locate(seg, this.o.home, { copilotSessionsRoot: this.o.copilotSessionsRoot, codexSessionsRoot: this.o.codexSessionsRoot })
          : hinted && existsSync(hinted) ? hinted : await findTranscript(seg.configDir, this.o.home, seg.claudeSessionId);
        if (found && live.segment?.id === seg.id && !this.disposed) {
          live.segment = this.o.store.updateSegment(live.id, seg.id, { transcriptPath: found });
          transcriptPath = found;
        }
      }
      await this.applyAiTitle(live.id, { ...seg, transcriptPath });
    } catch (e) {
      console.warn('[SessionManager] post-turn check failed', errorMessage(e));
    }
  }

  /** The agent's own title from the segment's transcript tail (§9.4: the CLI's ai-title), unless the owner named the session. */
  private async applyAiTitle(conversationId: string, seg: Segment): Promise<void> {
    const conv = this.o.store.getConversation(conversationId);
    if (!conv || conv.titleSource === 'user' || this.disposed) return;
    const { title, titleIsUser } = await readerFor(seg).tail(seg);
    if (title && !titleIsUser) this.setAutoTitle(conversationId, title);
  }

  private setAutoTitle(conversationId: string, title: string): void {
    if (this.disposed || !this.o.store.getConversation(conversationId)) return;
    if (this.o.store.setAutoTitle(conversationId, title)) this.scheduleSummaries();
  }

  /** Throws while the session's limit still applies; clears an expired one, or one of an account the session no longer runs on. */
  private checkLimit(live: Live): void {
    const block = live.state.limit;
    if (!block) return;
    const current = this.o.store.currentAccountId(live.id);
    if (!this.agentAlive(live) && current && block.accountId !== current) {
      // A Claude terminal continued the session on another account (§5.9 switchAccount): the old account's limit does not block it.
      delete live.state.limit;
      if (live.state.phase === 'limited') live.state.phase = 'closed';
      live.state.accountId = current;
      this.emitState(live);
      return;
    }
    const now = this.now();
    const state = this.o.usage.getAll().find((s) => s.accountId === block.accountId);
    const model = live.state.model;
    // Any of the account's blocks that applies to this model, not only the exposed one (an Opus block can hide a Fable block).
    const monitorBlock = state ? this.o.usage.blockFor(block.accountId, model) : undefined;
    // A model-scoped block (Opus, Fable …) no longer applies once the session runs another model (TF 4.5).
    const active = state
      ? !!monitorBlock && (monitorBlock.resetsAt === null || monitorBlock.resetsAt > now)
      : (block.resetsAt === null || block.resetsAt > now) && blockApplies(block, model);
    if (active) {
      const alias = this.o.accounts().find((a) => a.id === block.accountId)?.alias ?? 'This account';
      const resetsAt = monitorBlock?.resetsAt ?? block.resetsAt;
      throw new Error(`${alias} isn't available for new requests${resetsAt !== null ? ` (${formatResetsIn(resetsAt, now)})` : ''}. Continue this session with another account.`);
    }
    delete live.state.limit;
    if (live.state.phase === 'limited') live.state.phase = this.agentAlive(live) ? 'idle' : 'closed';
    this.emitState(live);
  }

  private armResume(live: Live, at: number): void {
    const delay = at - this.now();
    live.resumeTimer = this.later(() => {
      live.resumeTimer = undefined;
      if (this.now() < at) {
        this.armResume(live, at);                 // woke early (timers are capped): check the wall clock again
        return;
      }
      this.runScheduledResume(live);
    }, Math.min(Math.max(0, delay), MAX_TIMER_STEP_MS));
  }

  private runScheduledResume(live: Live): void {
    if (this.disposed) return;
    const accountId = live.state.limit?.accountId ?? live.state.accountId;
    const block = this.o.usage.blockFor(accountId, live.state.model);   // any block of the account that applies, not only the exposed one
    const now = this.now();
    if (block && (block.resetsAt === null || block.resetsAt > now)) {
      // Still limited (a later reset, or unknown): try again after it.
      const next = block.resetsAt !== null ? block.resetsAt + RESUME_AFTER_RESET_MS : now + MAX_TIMER_STEP_MS;
      live.state.scheduledResumeAt = block.resetsAt ?? next;
      this.armResume(live, next);
      this.emitState(live, { summaries: false });
      return;
    }
    delete live.state.scheduledResumeAt;
    delete live.state.limit;
    if (live.state.phase === 'limited') live.state.phase = this.agentAlive(live) ? 'idle' : 'closed';
    this.emitState(live);
    // MuxCode's own words, not the owner's: no origin human (TF 5.4).
    this.send(live.id, CONTINUE_PROMPT, {}, { generated: true }).catch((e) => this.notice('error', `Couldn't resume the session: ${errorMessage(e)}`, live.id));
  }

  private async switchPreview(conversationId: string, toAccountId: string): Promise<{
    preview: SwitchPreview; from?: Account; to: Account; conv: Conversation; live: Live; grokSide: boolean;
  }> {
    this.conv(conversationId);
    const to = this.requireAccount(toAccountId);
    const live = this.getLive(conversationId);
    await this.checkFresh(live);   // a terminal may have continued the session: its account, model and transcript tail count
    const conv = this.conv(conversationId);
    const accounts = this.o.accounts();
    const fromId = this.accountIdFor(conv) ?? '';
    const from = accounts.find((a) => a.id === fromId);
    const project = this.o.store.getProject(conv.projectId);
    const now = this.now();
    // Across providers no model crosses (§2e, D20): the target runs its own provider's choice, so the session's model is never "offered".
    const fromProvider = this.providerOfSession(conv);
    const toProvider = providerOf(to);
    const crossProvider = fromProvider !== toProvider;
    // A Grok session's own model and effort are agentSettings.grok's, never the Claude fields (§2e sessionModelSettings).
    const own = sessionModelSettings(conv, toProvider);
    const model = crossProvider ? own.model : live.state.model ?? (runsOnDriver(toProvider) ? own.model : conv.model);
    const modelAvailable = crossProvider ? false : modelOffered(to, model);
    // A Claude target across providers runs the conversation's Claude model unless its model list lacks it: then its default, and the
    // stored choice is cleared (continueOn's dropModel, §5.16) — the model line and the effort say so, as continueOn starts it.
    const claudeModel = crossProvider && toProvider === 'claude' ? (modelOffered(to, model) === false ? undefined : model) : undefined;
    const contextTokens = await this.contextTokens(live, conv);
    const latest = this.o.store.latestSegment(conversationId);
    const fromDir = latest?.configDir ?? from?.configDir ?? null;
    // Claude profiles only: a Grok side's configDir is a Grok home, a Copilot side's a Copilot home (§5.8). Neither is diffed or listed as MCP.
    const driverSide = !!grokSessionsUnavailable(latest, from, to) || !!copilotSessionsUnavailable(latest, from, to) || !!codexSessionsUnavailable(latest, from, to);
    const configDiffs = driverSide
      ? []
      : await diffProfiles({ configDir: fromDir }, { configDir: to.configDir }, this.o.home).catch(() => [] as string[]);
    const targetState = this.o.usage.getAll().find((s) => s.accountId === to.id);
    const crosses = crossesOrgBoundary(from, to);
    const blockedByProjectPolicy = !!project?.allowedAccountIds && !project.allowedAccountIds.includes(to.id);

    const warnings: string[] = [];
    const warningKinds: SwitchWarningKind[] = [];
    const warn = (kind: SwitchWarningKind, text: string) => {
      warnings.push(text);
      warningKinds.push(kind);
    };
    if (from?.id === to.id) warn('same_account', `This session already uses ${to.alias}`);
    if (to.status === 'needs_signin' || to.status === 'error') warn('disconnected', notConnectedText(to));
    const block = targetState?.block;
    if (block && (block.resetsAt === null || block.resetsAt > now)) {
      warn('limited', `${to.alias} reached its ${limitLabel(block.kind)}${block.resetsAt !== null ? ` · ${formatResetsIn(block.resetsAt, now)}` : ''}`);
    }
    if (blockedByProjectPolicy) warn('project_policy', `${to.alias} is not allowed in ${project!.name}`);
    if (crosses) warn('cross_org', `This conversation's history is sent to ${orgLabel(to, crossProvider ? latest ?? from : undefined)}`);
    // Across providers the one "different provider" line: what runs on the target instead (§2e crossProviderModelLine).
    if (crossProvider) warn('model', crossProviderModelLine(toProvider, to.alias, toProvider === 'claude' ? claudeModel : model));
    else if (modelAvailable === false) warn('model', `${model} may not be available on ${to.alias}`);
    if (typeof contextTokens === 'number' && contextTokens >= 100_000) {
      warn('large_context', `Large context (about ${Math.round(contextTokens / 1000)}k tokens): the first reply on ${to.alias} rebuilds it`);
    }
    // The effort on the target, as continueOn passes it: the request clamped to the model the target runs (its default when it lacks this
    // one). A Grok target across providers runs its own effort (§2e sessionModelSettings): no Claude level is clamped onto it; a Claude
    // one the conversation's own, clamped to the model it runs there.
    const switched = crossProvider ? (toProvider === 'claude' ? switchEffort(own.effort, to, claudeModel) : undefined)
      : switchEffort(runsOnDriver(toProvider) ? own.effort : conv.effort, to, modelAvailable === false ? undefined : model);
    if (switched?.warning) warn('effort', switched.warning);

    const preview: SwitchPreview = {
      fromAccountId: fromId, toAccountId: to.id, crossesOrgBoundary: crosses, blockedByProjectPolicy, modelAvailable, configDiffs, warnings, warningKinds,
      ...(switched ? { effort: switched.effort } : {}),
    };
    if (contextTokens !== undefined) preview.contextTokens = contextTokens;
    if (targetState?.snapshot) preview.targetUsage = targetState.snapshot;
    // The modes the target can't take, with the reason its disabled card shows (§2e handoffModes), and a regenerate a Grok target can't
    // host. Only set when there are any, so a Claude → Claude preview is what it always was.
    const unavailableModes: Partial<Record<HandoffMode, string>> = {};
    for (const mode of ['full_history', 'summary', 'clean'] as const) {
      const reason = handoffModeUnavailableReason(mode, fromProvider, toProvider, to.alias);
      if (reason) unavailableModes[mode] = reason;
    }
    if (Object.keys(unavailableModes).length > 0) preview.unavailableModes = unavailableModes;
    const regenerateUnavailable = regenerateUnavailableReason(toProvider, to.alias);
    if (regenerateUnavailable) preview.regenerateUnavailable = regenerateUnavailable;
    if (crossProvider) preview.crossesProvider = true;
    return { preview, from, to, conv, live, grokSide: driverSide };
  }

  /**
   * get_context_usage when a Claude process is live (TF 3.5 step 2), else the last turn's usage, else the transcript tail. A driver reports
   * its context as it goes (Grok: each response_completed's usage, TF 10.5), so there is nothing to ask it.
   */
  private async contextTokens(live: Live, conv: Conversation): Promise<number | undefined> {
    if (this.agentAlive(live) && live.state.phase !== 'starting' && !live.agent) {
      try {
        const r = await live.proc!.request('get_context_usage', {}, CONTEXT_USAGE_TIMEOUT_MS);
        this.captureContextWindow(live, r);   // SPEC FEATURE 1: the window total + auto-compact threshold ride on the same response
        if (isObject(r) && typeof r.totalTokens === 'number' && Number.isFinite(r.totalTokens)) return r.totalTokens;
      } catch {
        /* fall back */
      }
    }
    if (typeof live.state.contextTokens === 'number') return live.state.contextTokens;
    const latest = this.o.store.latestSegment(conv.id);
    return latest ? (await readerFor(latest).tail(latest)).contextTokens : undefined;
  }

  /**
   * SPEC FEATURE 1: keeps contextWindow / autoCompactPct current in normal use — after every turn and on a model change — not only when a
   * switch preview happens to ask. `detail: 'summary'` answers from the last response's usage and local estimates, without the per-category
   * token-count API calls the default 'full' makes (TF 5.6). Best-effort and fire-and-forget: skipped while starting or switching, a
   * failure keeps the last values, and a reply from a process that has since been replaced is dropped.
   */
  private refreshContextWindow(live: Live): void {
    if (!this.claudeAlive(live) || live.state.phase === 'starting' || live.switching) return;
    const proc = live.proc!;
    proc.request('get_context_usage', { detail: 'summary' }, CONTEXT_USAGE_TIMEOUT_MS).then(
      (r) => {
        if (live.proc === proc && !this.disposed) this.captureContextWindow(live, r);
      },
      () => undefined,
    );
  }

  /**
   * SPEC FEATURE 1: captures the resolved context-window total and the auto-compact threshold from a get_context_usage response onto
   * live.state (contextWindow, autoCompactPct), emitting session.state when either changed — never disturbing contextTokens. In CLI
   * 2.1.273 maxTokens and rawMaxTokens are the same number: the resolved autocompact window (the model's window, or a smaller configured
   * compaction window), the denominator the CLI's own /context shows. autoCompactThreshold is an optional token count (absent when
   * auto-compact is off), so autoCompactPct is left undefined when the response omits it or the window is unknown (TF 5.6). Never throws.
   */
  private captureContextWindow(live: Live, r: unknown): void {
    if (!isObject(r)) return;
    const positive = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);
    const window = positive(r.maxTokens) ?? positive(r.rawMaxTokens);
    const threshold = positive(r.autoCompactThreshold);
    const autoCompactPct = window !== undefined && threshold !== undefined ? Math.round((threshold / window) * 100) : undefined;
    let changed = false;
    if (window !== live.state.contextWindow) { live.state.contextWindow = window; changed = true; }
    if (autoCompactPct !== live.state.autoCompactPct) { live.state.autoCompactPct = autoCompactPct; changed = true; }
    if (changed) this.emitState(live, { summaries: false });
  }
}

function isHandoffPackage(v: unknown): v is HandoffPackage {
  if (!isObject(v) || !isObject(v.sections) || !Array.isArray(v.items)) return false;
  const s = v.sections;
  return typeof s.project === 'string' && typeof s.objective === 'string' && typeof s.decisions === 'string' && typeof s.next === 'string';
}
