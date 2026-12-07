// Contract conformance: every type and module signature in docs/ARCHITECTURE.md §2–§5 is transcribed here and compared
// with the implementation at the type level (checked by `npm run typecheck`; vitest runs the few runtime checks).
// If a contract changes, update ARCHITECTURE.md and this file in the same change.
import { EventEmitter } from 'node:events';
import type { IpcMainInvokeEvent, MenuItemConstructorOptions } from 'electron';
import type { USAGE_LIMIT_ERROR_PREFIXES as SdkUsageLimitPrefixes } from '@anthropic-ai/claude-agent-sdk';
import type { SDKResultError, SDKResultSuccess } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, expectTypeOf, it } from 'vitest';

import type {
  Account, AccountAvailabilityInfo, AccountFlags, AccountId, AccountIdentity, AccountUsageState, ActivityEntry, AgentBrowserSessionState, AppInfo, AppSettings,
  AuthStatus, BinaryInfo, Conversation, DiscoveredSession, FileEntry, FilePreview, GitBranches, GitCommitResult, GitDiff,
  GitInstallInfo, GitStatus, HandoffMode, HandoffPackage, HandoffPreview, HandoffSections, LimitBlock, LimitWarning,
  LiveSessionState, McpServerInfo, MissionStatus, PermissionMode, PermissionRequest, Project, RankedCandidate, RecentRepo, ScanResult, Segment,
  SegmentEndReason, SessionActivity, SessionBackgroundLimit, SessionSummary, ShellAliasInfo, SwitchPreview, TaskItem, UsageSnapshot, UsageWindow,
  RemovalObstacle, RemoveConversationOptions, RemoveConversationPreview, RemoveConversationResult, ReviewedWorktreeLists,
  WorktreeInfo, WorktreeRemovalPreview,
  ArchivedSession, RemoveStaleResult, ReviewedStaleSessions, StalePath, StaleReason, StaleScan,
} from '@shared/models';
import type {
  AccountModel, ChromeBrowser, ChromeSessionState, EditableFile, EffortLevel, FileStamp, FileVersion, FileWriteOptions, GitCommitOptions, PromptAttachment, PromptHistoryEntry, PromptHistoryInput, QueuedMessage,
  ScanCandidate, SlashCommandInfo, SwitchEffort, SwitchWarningKind, TerminalKind, WindowKey,
} from '@shared/models';
import type { EffortLevel as SdkEffortLevel, SDKControlInitializeResponse } from '@anthropic-ai/claude-agent-sdk';
import type * as Effort from '@shared/effort';
import type { ChatItem, ToolResultImage, ToolResultView } from '@shared/chat';
import type { BackgroundTask } from '@shared/transcript/background';
import type * as Background from '@shared/transcript/background';
import type { TaskOutputResult } from '@shared/agents/taskOutput';
import type {
  AgentActivity, AgentActivityState, AgentCurrentTool, AgentToolCall, AgentToolPreview, AgentToolStatus, GrepMode, PageSnapshotReason,
  PageSnapshotRef, PageSnapshotState, ReadContent, WebSearchHit,
} from '@shared/transcript/agentActivity';
import type * as AgentActivityShared from '@shared/transcript/agentActivity';
import type { TestFramework, TestSummary } from '@shared/transcript/testSummary';
import type { Hunk, StringDiff } from '@shared/transcript/tools';
import type {
  BrowserActivity, BrowserClipboardAction, BrowserCursor, BrowserFrame, BrowserInputEvent, BrowserMouseButton, BrowserNavAction, BrowserProfile,
  BrowserProfilePatch, BrowserProfileState, BrowserProfileStatus, BrowserPrompt, BrowserPromptAnswer, BrowserSelectOption, BrowserSiteSuggestion,
  BrowserSurfaceSize, BrowserTab, BrowserView, BrowserViewport, ChromeInstall,
} from '@shared/browser';
import type {
  ContinueOnOptions, CreateConversationOptions, EarlierHistory, IpcChannel, LoginAttemptInfo, MenuAction, MuxApi, MuxEvent, MuxHandlers, MuxLocalKey,
  InterruptOptions, OpenConversationResult, ProjectPatch, RemoveWorktreeOptions, SendOptions, ShellAliasPreview, TerminalOpenOptions,
} from '@shared/ipc';
import { IPC_CHANNELS, splitChannel } from '@shared/ipc';
import type { AttachmentUpload } from '@shared/ipc';
import type { CanUseToolRequest, GetSettingsResponse, GetUsageResponse, HostControlRequest, InitializeResponse, SystemInitFrame } from '@shared/protocol';

import type * as SharedAccounts from '@shared/accounts';
import type * as SharedRoutines from '@shared/routines';
import type * as SharedPrompts from '@shared/promptHistory';
import type * as SharedBrowser from '@shared/browser';
import type * as SessionWindows from '@shared/sessionWindows';
import type { Routine, RoutineInput, RoutineRun, RoutineSchedule, RoutineView } from '@shared/routines';
import type * as Tasks from '@shared/transcript/tasks';
import type * as Mission from '@shared/transcript/mission';
import type * as Reducer from '@shared/transcript/reducer';
import type * as AcpReducer from '@shared/transcript/acp';
import type * as GrokTools from '@shared/grok/tools';
import type * as Classify from '@shared/usage/classify';
import { USAGE_LIMIT_ERROR_PREFIXES } from '@shared/usage/classify';
import type * as Rank from '@shared/usage/rank';
import type * as Format from '@shared/usage/format';
import type { AgentProvider, ProviderCaps, ProviderTagged } from '@shared/providers';
import type * as Providers from '@shared/providers';
import { GROK_BYPASS_VERIFIED, PROVIDER_CAPS, handoffModes } from '@shared/providers';
import type * as GrokPaths from '@shared/grok/paths';
import type * as PermissionModes from '@shared/permissionModes';
import type * as Permissions from '@shared/permissions';
import type * as Mentions from '@shared/mentions';

import type * as Paths from '../../src/main/paths';
import type * as Settings from '../../src/main/settings';
import type * as Store from '../../src/main/store/jsonStore';
import type * as ShellEnv from '../../src/main/env/shellEnv';
import type * as ChildEnv from '../../src/main/env/childEnv';
import type * as Binary from '../../src/main/claude/binary';
import type * as Keychain from '../../src/main/claude/keychain';
import type * as Args from '../../src/main/claude/args';
import type * as Proc from '../../src/main/claude/ClaudeProcess';
import type * as Acp from '../../src/main/acp/AcpProcess';
import type * as GrokBinary from '../../src/main/grok/binary';
import type * as GrokMainPaths from '../../src/main/grok/paths';
import type * as GrokIds from '../../src/main/grok/ids';
import type * as GrokMutex from '../../src/main/grok/homeMutex';
import type * as GrokProbe from '../../src/main/grok/probe';
import type * as GrokLogin from '../../src/main/grok/GrokLoginRunner';
import type * as CodexLogin from '../../src/main/codex/CodexLoginRunner';
import type * as CodexProbe from '../../src/main/codex/probe';
import type * as CopilotLogin from '../../src/main/copilot/CopilotLoginRunner';
import type * as GrokHistory from '../../src/main/grok/history';
import type { AgentDriver, AgentEvent, AgentExit, SegmentReader } from '../../src/main/agent/types';
import type * as GrokDriverMod from '../../src/main/grok/GrokDriver';
import type * as AcpTypes from '@shared/acp/types';
import type * as GrokWire from '@shared/grok/wire';
import type * as GrokUsage from '@shared/usage/grokUsage';
import type * as CliReg from '../../src/main/claude/cliRegistry';
import type * as Probe from '../../src/main/claude/probe';
import type * as Routines from '../../src/main/routines/RoutineService';
import type * as Prompts from '../../src/main/prompts/PromptHistory';
import type * as Notifier from '../../src/main/sessions/notifier';
import type * as ProjectCmds from '../../src/main/claude/projectCommands';
import type * as Rc from '../../src/main/accounts/rcParser';
import type * as GlobalConfig from '../../src/main/accounts/globalConfig';
import type * as AuthStatusMod from '../../src/main/accounts/authStatus';
import type * as Naming from '../../src/main/accounts/naming';
import type * as Scanner from '../../src/main/accounts/scanner';
import type * as Login from '../../src/main/accounts/LoginRunner';
import type * as Accounts from '../../src/main/accounts/AccountService';
import type * as Usage from '../../src/main/usage/UsageMonitor';
import type * as Jsonl from '../../src/main/sessions/jsonl';
import type * as Index from '../../src/main/sessions/TranscriptIndex';
import type * as Stale from '../../src/main/sessions/StaleSessions';
import type * as Conversations from '../../src/main/sessions/ConversationStore';
import type * as ConfigDiff from '../../src/main/sessions/configDiff';
import type * as Lock from '../../src/main/sessions/liveLock';
import type * as BackgroundDisk from '../../src/main/sessions/backgroundDisk';
import type * as Sessions from '../../src/main/sessions/SessionManager';
import type * as Terminal from '../../src/main/terminal/TerminalManager';
import type * as Mirror from '../../src/main/terminal/mirror';
import type * as Parking from '../../src/main/terminal/parking';
import type * as Handlers from '../../src/main/ipc/handlers';
import type * as ServicesMod from '../../src/main/services';
import type * as Register from '../../src/main/ipc/register';
import type * as AudienceMod from '../../src/main/windows/audience';
import type * as MenuMod from '../../src/main/menu';
import type * as Dispatch from '../../src/main/ipc/dispatch';
import type * as Git from '../../src/main/git/GitService';
import type * as Files from '../../src/main/files/FileService';
import type * as Repos from '../../src/main/repos/RecentRepos';
import type * as ShellAlias from '../../src/main/accounts/shellAlias';
import type * as Mcp from '../../src/main/accounts/mcp';
import type * as Activity from '../../src/main/activity/ActivityLog';
import type * as Handoff from '../../src/main/sessions/handoff';
import type * as McpServer from '../../src/main/browser/mcpServer';
import type * as Chrome from '../../src/main/browser/chrome';
import type * as Keys from '../../src/main/browser/keys';
import type * as AgentWatch from '../../src/main/sessions/agentActivity';
import type * as PageSnaps from '../../src/main/agents/PageSnapshots';
import type * as ReadWin from '../../src/main/agents/readWindow';
import type * as SharedComputer from '@shared/computer';
import type * as HelperWire from '../../src/main/computer/wire';
import type * as HelperPaths from '../../src/main/computer/helperPaths';
import type * as HelperClientMod from '../../src/main/computer/HelperClient';
import type * as ComputerSvc from '../../src/main/computer/ComputerService';
import type * as Peercheck from '../../src/main/computer/peercheck';
import type * as HelperInstall from '../../src/main/computer/helperInstall';

type Env = Record<string, string | undefined>;
type ModelEntry = {
  value: string; displayName?: string; description?: string;
  resolvedModel?: string;   // the id the row runs today (`sonnet` → claude-sonnet-5-5 on CLI 2.1.284, TF 5.6)
  supportsEffort?: boolean; supportedEffortLevels?: ('low' | 'medium' | 'high' | 'xhigh' | 'max')[]; supportsAdaptiveThinking?: boolean;
  isDefault?: true;         // Grok only: initialize modelState.currentModelId at probe time (§2e)
};

describe('ARCHITECTURE §3 reducer', () => {
  it('matches', () => {
    expectTypeOf<Reducer.TranscriptState>().toExtend<{ items: ChatItem[]; index: Map<string, number> }>();
    expectTypeOf<typeof Reducer.createTranscriptState>().toEqualTypeOf<(o?: { images?: Reducer.ToolImageSink }) => Reducer.TranscriptState>();
    // tool-result images (§5.8 Tool images): the sink turns a base64 image into a URL the UI loads
    expectTypeOf<Reducer.ToolImageSink>().toEqualTypeOf<(image: { mediaType: string; data: string }) => ToolResultImage | undefined>();
    expectTypeOf<ToolResultView['images']>().toEqualTypeOf<ToolResultImage[] | undefined>();
    expectTypeOf<ToolResultImage>().toEqualTypeOf<{ src: string; mediaType: string }>();
    expectTypeOf<typeof Reducer.applyFrame>().toEqualTypeOf<
      (s: Reducer.TranscriptState, frame: unknown, ctx: { segmentIndex: number; now: number }) => ChatItem[]>();
    expectTypeOf<typeof Reducer.applyRecord>().toEqualTypeOf<
      (s: Reducer.TranscriptState, record: unknown, ctx: { segmentIndex: number }) => ChatItem[]>();
    expectTypeOf<typeof Reducer.itemsFromRecords>().toEqualTypeOf<(records: unknown[], ctx: { segmentIndex: number }, o?: { images?: Reducer.ToolImageSink }) => ChatItem[]>();
  });
});

describe('ARCHITECTURE §3 ACP to ChatItem (grok design D5)', () => {
  it('matches', () => {
    expectTypeOf<AcpReducer.AcpTranscriptState>().toExtend<Reducer.TranscriptState>();
    expectTypeOf<AcpReducer.AcpContext>().toEqualTypeOf<{
      segmentIndex: number; sessionId?: string; now?: number; normaliseTool?: AcpReducer.AcpToolNormaliser; persisted?: boolean; agentName?: string }>();
    expectTypeOf<AcpReducer.AcpToolView>().toEqualTypeOf<{ name: string; input: unknown; result?: ToolResultView; notRun?: 'rejected' | 'cancelled' }>();
    expectTypeOf<AcpReducer.AcpToolNormaliser>().toEqualTypeOf<(call: AcpReducer.AcpToolCall) => AcpReducer.AcpToolView>();
    expectTypeOf<AcpReducer.AcpApplied>().toEqualTypeOf<{ changed: ChatItem[]; removed: string[]; title?: string; turn?: AcpReducer.AcpTurn; contextTokens?: number }>();
    expectTypeOf<AcpReducer.AcpTurn>().toEqualTypeOf<{
      promptId?: string; stopReason: string; cancellationCategory?: string; durationMs?: number; costUsd?: number;
      usage?: { inputTokens?: number; outputTokens?: number; cachedReadTokens?: number; reasoningTokens?: number; totalTokens?: number } }>();
    expectTypeOf<typeof AcpReducer.applyAcpUpdate>().toEqualTypeOf<
      (s: AcpReducer.AcpTranscriptState, env: unknown, ctx: AcpReducer.AcpContext) => AcpReducer.AcpApplied>();
    expectTypeOf<typeof AcpReducer.echoAcpPrompt>().toEqualTypeOf<
      (s: AcpReducer.AcpTranscriptState, parts: readonly { uuid: string; text: string }[], ctx: { segmentIndex: number; now: number }) => ChatItem[]>();
    expectTypeOf<typeof AcpReducer.itemsFromAcpLines>().toEqualTypeOf<
      (lines: readonly unknown[], ctx: Omit<AcpReducer.AcpContext, 'persisted' | 'now'>) => ChatItem[]>();
    expectTypeOf<typeof GrokTools.normaliseGrokTool>().toEqualTypeOf<(call: AcpReducer.AcpToolCall) => { name: string; input: Record<string, unknown> }>();
    expectTypeOf<typeof GrokTools.grokResultView>().toEqualTypeOf<(call: AcpReducer.AcpToolCall) => { result?: ToolResultView; notRun?: 'rejected' | 'cancelled' }>();
    expectTypeOf<typeof GrokTools.grokToolView>().toEqualTypeOf<AcpReducer.AcpToolNormaliser>();
    // §5.8 the agent seam's reader, and Grok's
    expectTypeOf<SegmentReader['statKeySync']>().toEqualTypeOf<(seg: Segment) => string>();
    expectTypeOf<typeof GrokHistory.grokSegmentReader>().toEqualTypeOf<SegmentReader>();
  });
});

describe('ARCHITECTURE §2 domain (v2 additions)', () => {
  it('matches', () => {
    expectTypeOf<Account['monogram']>().toEqualTypeOf<string>();
    expectTypeOf<Account['mcpServers']>().toEqualTypeOf<McpServerInfo[] | undefined>();
    expectTypeOf<Account['shellAlias']>().toEqualTypeOf<ShellAliasInfo | undefined>();
    expectTypeOf<Account['needsNaming']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<McpServerInfo>().toEqualTypeOf<{ name: string; source: 'user' | 'project' | 'local' | 'plugin' | 'claude.ai' | 'unknown';
      status?: 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled' }>();
    expectTypeOf<ShellAliasInfo>().toEqualTypeOf<{ name: string; file: string; line: number; installedByApp: boolean }>();
    expectTypeOf<AccountAvailabilityInfo>().toEqualTypeOf<{
      kind: 'current' | 'available' | 'limited' | 'near_limit' | 'disconnected' | 'overridden'; label: string; resetsAt?: number | null }>();
    expectTypeOf<GitInstallInfo>().toEqualTypeOf<{ installed: boolean; version?: string; userName?: string; userEmail?: string }>();
    expectTypeOf<ScanResult>().toExtend<{ git: GitInstallInfo; recentRepos: RecentRepo[]; reposRoot?: string }>();
    expectTypeOf<Project['lastOpenedAt']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<WorktreeInfo>().toEqualTypeOf<{ path: string; branch: string; baseBranch: string; createdByApp: boolean }>();
    expectTypeOf<HandoffMode>().toEqualTypeOf<'full_history' | 'summary' | 'clean'>();
    expectTypeOf<Segment['handoffMode']>().toEqualTypeOf<HandoffMode | undefined>();
    expectTypeOf<Conversation['worktree']>().toEqualTypeOf<WorktreeInfo | undefined>();
    expectTypeOf<Conversation['initialAccountId']>().toEqualTypeOf<AccountId | undefined>();
    expectTypeOf<LiveSessionState['mcpServers']>().toEqualTypeOf<McpServerInfo[] | undefined>();
    // when main received the can_use_tool request (epoch ms; Mission Control's "waiting" and oldest-first order)
    expectTypeOf<PermissionRequest['createdAt']>().toEqualTypeOf<number | undefined>();
    // can_use_tool suppress_always_allow_rule / default_to_no (TF 5.5): no lasting answer; never approved by one key or tap
    expectTypeOf<PermissionRequest['suppressAlwaysAllowRule']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<PermissionRequest['defaultToNo']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<CanUseToolRequest['suppress_always_allow_rule']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<CanUseToolRequest['default_to_no']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<CanUseToolRequest['requires_user_interaction']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<CanUseToolRequest['classifier_approvable']>().toEqualTypeOf<boolean | undefined>();
    // reasoning effort (§2 EffortLevel; the SDK's EffortLevel, `--effort` / apply_flag_settings effortLevel)
    expectTypeOf<EffortLevel>().toEqualTypeOf<SdkEffortLevel>();
    expectTypeOf<EffortLevel>().toEqualTypeOf<'low' | 'medium' | 'high' | 'xhigh' | 'max'>();
    expectTypeOf<AccountModel>().toEqualTypeOf<ModelEntry>();
    expectTypeOf<Account['models']>().toEqualTypeOf<AccountModel[] | undefined>();
    expectTypeOf<Conversation['effort']>().toEqualTypeOf<EffortLevel | null | undefined>();
    expectTypeOf<LiveSessionState['effort']>().toEqualTypeOf<{ requested?: EffortLevel | null; applied?: EffortLevel | null } | undefined>();
    // session ultracode (§2; ULTRA_SPEC A1: xhigh effort + workflow orchestration, re-applied on every spawn) + the bypass-pending flag (B1)
    expectTypeOf<Conversation['ultracode']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<LiveSessionState['ultracode']>().toEqualTypeOf<{ requested?: boolean; applied?: boolean } | undefined>();
    expectTypeOf<LiveSessionState['permissionModePending']>().toEqualTypeOf<boolean | undefined>();
    // Claude in Chrome (TF 5.13): a per-session launch flag, the running process's connection, the default for new sessions
    expectTypeOf<Conversation['chrome']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<AppSettings['claudeInChrome']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<LiveSessionState['chrome']>().toEqualTypeOf<ChromeSessionState | undefined>();
    expectTypeOf<ChromeSessionState>().toEqualTypeOf<{ launched: boolean; pending?: boolean; status?: 'checking' | 'connected' | 'not_connected' | 'unavailable';
      browsers?: ChromeBrowser[]; pairedDeviceId?: string; message?: string; checkedAt?: number }>();
    expectTypeOf<ChromeBrowser>().toEqualTypeOf<{ deviceId: string; name: string; osPlatform?: string; connectedAt?: number; isLocal?: boolean }>();
    // the agent browser (§5.19): the session's profile, the default for new sessions, the running process's connection and approved sites
    expectTypeOf<Conversation['browserProfileId']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<AppSettings['defaultBrowserProfileId']>().toEqualTypeOf<string | undefined>();
    // the Agents tab's default view (DESIGN §6.1 "Agents view styles"); undefined reads as 'graph'
    expectTypeOf<AppSettings['agentsView']>().toEqualTypeOf<'graph' | 'office' | 'list' | undefined>();
    // what a plain mouse-wheel notch does on the Agents graph (DESIGN §6.1, Zoom); undefined reads as 'zoom'
    expectTypeOf<AppSettings['graphMouseWheel']>().toEqualTypeOf<'zoom' | 'scroll' | undefined>();
    // whether WebFetch monitors show MuxCode's own picture of the page (§5.8f, DESIGN §6.1); undefined reads as true
    expectTypeOf<AppSettings['agentPageSnapshots']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<LiveSessionState['browser']>().toEqualTypeOf<AgentBrowserSessionState | undefined>();
    expectTypeOf<AgentBrowserSessionState>().toEqualTypeOf<{ profileId: string; connected: boolean; sites: string[] }>();
    // context window + auto-compact (EXTRAS_SPEC Feature 1; captured from get_context_usage): both undefined when unknown
    expectTypeOf<LiveSessionState['contextWindow']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<LiveSessionState['autoCompactPct']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<typeof Effort.supportsUltracode>().toEqualTypeOf<(model: Pick<AccountModel, 'supportsEffort' | 'supportedEffortLevels'> | undefined) => boolean>();
    expectTypeOf<AppSettings['defaultEffort']>().toEqualTypeOf<EffortLevel | null | undefined>();
    expectTypeOf<SwitchEffort>().toEqualTypeOf<{ requested: EffortLevel | null; target: EffortLevel | null; lowered: boolean }>();
    expectTypeOf<SwitchPreview['effort']>().toEqualTypeOf<SwitchEffort | undefined>();
    expectTypeOf<'effort'>().toExtend<SwitchWarningKind>();
    expectTypeOf<typeof Effort.supportedLevels>().toEqualTypeOf<(model: Pick<AccountModel, 'supportsEffort' | 'supportedEffortLevels'> | undefined) => EffortLevel[]>();
    expectTypeOf<typeof Effort.clampEffort>().toEqualTypeOf<(level: EffortLevel | null | undefined, supported: readonly EffortLevel[]) => EffortLevel | null>();
    expectTypeOf<typeof Effort.effortLabel>().toEqualTypeOf<(level: EffortLevel) => string>();
    // effort choices (§5.8 · DESIGN §6.1): what `/effort` and the palette take. 'ultracode' is a UI-side value — never an EffortLevel on the
    // wire — that maps to xhigh with ultracode on; the effort dragger offers only levels, and ultracode is a switch beside it.
    expectTypeOf<Effort.EffortChoice>().toEqualTypeOf<EffortLevel | 'ultracode' | null>();
    expectTypeOf<typeof Effort.ULTRACODE_CHOICE>().toEqualTypeOf<'ultracode'>();
    expectTypeOf<typeof Effort.isUltracodeChoice>().toEqualTypeOf<(v: unknown) => v is 'ultracode'>();
    expectTypeOf<typeof Effort.effortChoiceLabel>().toEqualTypeOf<(choice: Effort.EffortChoice) => string>();
    expectTypeOf<typeof Effort.effortChoiceDescription>().toEqualTypeOf<(choice: Effort.EffortChoice) => string>();
    expectTypeOf<typeof Effort.effortChoiceState>().toEqualTypeOf<(choice: Effort.EffortChoice) => { effort: EffortLevel | null; ultracode?: true }>();
    expectTypeOf<typeof Effort.ULTRACODE_LABEL>().toBeString();
    expectTypeOf<typeof Effort.ULTRACODE_DESCRIPTION>().toBeString();
    expectTypeOf<typeof Effort.effortForModel>().toEqualTypeOf<
      (requested: EffortLevel | null | undefined, models: readonly AccountModel[] | undefined, model: string | undefined) => EffortLevel | null>();
    expectTypeOf<HandoffPackage>().toEqualTypeOf<{
      items: { key: 'objective' | 'conversation' | 'files' | 'working_tree' | 'decisions' | 'tasks'; label: string; detail: string; included: boolean }[];
      sections: { project: string; objective: string; decisions: string; next: string };
      wordCount: number; messageCount: number; generatedBy: 'local' | 'claude'; generatedAt: number }>();
    expectTypeOf<HandoffPreview>().toExtend<SwitchPreview>();
    expectTypeOf<Omit<HandoffPreview, keyof SwitchPreview>>().toEqualTypeOf<{
      mcpBefore: string[]; mcpAfter: string[]; recommendedMode: HandoffMode; package: HandoffPackage }>();
    expectTypeOf<MissionStatus>().toEqualTypeOf<'running' | 'awaiting' | 'review' | 'idle'>();
    expectTypeOf<SessionSummary>().toEqualTypeOf<{
      conversation: Conversation; live?: LiveSessionState; status: MissionStatus; accountId?: AccountId; branch?: string;
      activity?: { kind: 'tool' | 'question' | 'finished' | 'error' | 'limited'; text: string; at: number };
      backgroundTasks?: { running: number; total: number };
      changes?: { files: number; additions: number; deletions: number };
      backgroundLimit?: SessionBackgroundLimit }>();
    // A background command near or at its time limit, as main words it for a client without the task list (§2, §5.8 summaries; TF 5.8)
    expectTypeOf<SessionBackgroundLimit>().toEqualTypeOf<{
      state: 'soon' | 'stopped' | 'several'; taskId: string; name: { title: string; phrase: string; mono: boolean }; command?: string;
      stopAt?: number; startAt?: number; timeoutMs?: number; fromCall?: boolean; moved?: boolean; at: number; taskIds?: string[];
      stoppedCount?: number }>();
    expectTypeOf<ActivityEntry>().toEqualTypeOf<{
      id: string; ts: number;
      kind: 'account_switched' | 'handoff_summarised' | 'committed' | 'account_connected' | 'workspace_created' | 'session_created' | 'limit_hit' | 'account_disconnected' | 'routine_ran'
        | 'device_paired' | 'device_allowed' | 'device_revoked' | 'computer_used';
      text: string; projectId?: string; conversationId?: string; accountId?: string }>();
    expectTypeOf<GitStatus>().toEqualTypeOf<{ isRepo: boolean; root?: string; branch?: string; head?: string; upstream?: string; ahead: number; behind: number;
      files: { path: string; oldPath?: string; status: 'M' | 'A' | 'D' | 'R' | 'C' | 'U' | '?'; staged: boolean; unstaged: boolean; additions: number; deletions: number; binary?: boolean }[];
      additions: number; deletions: number; error?: string }>();
    expectTypeOf<GitDiff>().toEqualTypeOf<{ path: string; patch: string; truncated: boolean; binary: boolean }>();
    expectTypeOf<GitCommitResult>().toEqualTypeOf<{ ok: boolean; commit?: string; summary?: string; error?: string; warnings?: string[] }>();
    expectTypeOf<GitCommitOptions>().toEqualTypeOf<{ staged?: boolean }>();
    expectTypeOf<GitBranches>().toEqualTypeOf<{ current?: string; local: string[] }>();
    expectTypeOf<RecentRepo>().toEqualTypeOf<{ path: string; name: string; branch?: string; lastCommitSubject?: string; lastCommitAt?: number }>();
    expectTypeOf<FileEntry>().toEqualTypeOf<{ path: string; name: string; type: 'file' | 'dir'; size?: number; ignored?: boolean }>();
    expectTypeOf<FilePreview>().toEqualTypeOf<{ path: string; content: string; truncated: boolean; binary: boolean; language?: string; size: number }>();
    expectTypeOf<TaskItem>().toEqualTypeOf<{ id: string; content: string; activeForm?: string; status: 'pending' | 'in_progress' | 'completed' }>();
    expectTypeOf<Pick<AppSettings, 'defaultAccountId' | 'worktreesRoot' | 'reposRoots' | 'rightPanelOpen' | 'offerShellAliases'>>().toEqualTypeOf<{
      defaultAccountId?: AccountId; worktreesRoot: string; reposRoots: string[]; rightPanelOpen: boolean; offerShellAliases: boolean }>();
    expectTypeOf<AppInfo['git']>().toEqualTypeOf<GitInstallInfo | undefined>();
    expectTypeOf<Extract<ChatItem, { kind: 'user' }>['handoffSummary']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<Extract<ChatItem, { kind: 'account_switch' }>['handoffMode']>().toEqualTypeOf<HandoffMode | undefined>();
  });

  it('shared helpers (accounts, tasks, mission)', () => {
    expectTypeOf<typeof SharedAccounts.accountMonogram>().toEqualTypeOf<(alias: string) => string>();
    expectTypeOf<typeof SharedAccounts.accountAvailability>().toEqualTypeOf<
      (a: Account, u: AccountUsageState | undefined, currentAccountId?: string, now?: number) => AccountAvailabilityInfo>();
    expectTypeOf<typeof SharedAccounts.ALIAS_RE>().toEqualTypeOf<RegExp>();
    expectTypeOf<typeof SharedAccounts.ACCOUNT_COLORS>().toEqualTypeOf<readonly string[]>();
    expectTypeOf<typeof SharedAccounts.NEAR_LIMIT_PCT>().toEqualTypeOf<85>();
    expectTypeOf<typeof Tasks.tasksFromItems>().toEqualTypeOf<(items: ChatItem[]) => TaskItem[]>();
    expectTypeOf<typeof Mission.missionStatus>().toEqualTypeOf<
      (live: LiveSessionState | undefined, o: { lastTurnOk: boolean; hasUncommittedChanges: boolean; backgroundTasks?: { running: number } }) => MissionStatus>();
    expectTypeOf<typeof Mission.missionActivity>().toEqualTypeOf<(items: ChatItem[], live: LiveSessionState | undefined) => SessionActivity | undefined>();
  });
});

describe('ARCHITECTURE §2e providers', () => {
  it('matches', () => {
    // Claude is the absence of a tag: only the literals 'grok', 'copilot' and 'codex' are ever stored, so every Claude record stays byte-identical (§2e)
    expectTypeOf<AgentProvider>().toEqualTypeOf<'claude' | 'grok' | 'copilot' | 'codex'>();
    expectTypeOf<ProviderTagged>().toEqualTypeOf<{ provider?: 'grok' | 'copilot' | 'codex' }>();
    expectTypeOf<Account['provider']>().toEqualTypeOf<'grok' | 'copilot' | 'codex' | undefined>();
    expectTypeOf<Segment['provider']>().toEqualTypeOf<'grok' | 'copilot' | 'codex' | undefined>();
    expectTypeOf<Segment['grokCwd']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Segment['copilotCwd']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Segment['codexCwd']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Segment['claudeSessionId']>().toEqualTypeOf<string>();
    expectTypeOf<Segment['transcriptPath']>().toEqualTypeOf<string>();
    expectTypeOf<Conversation['agentSettings']>().toEqualTypeOf<{
      grok?: { model?: string; effort?: EffortLevel | null };
      copilot?: { model?: string; effort?: EffortLevel | null };
      codex?: { model?: string; effort?: EffortLevel | null };
    } | undefined>();
    expectTypeOf<PermissionRequest['denyEndsTurn']>().toEqualTypeOf<true | undefined>();
    expectTypeOf<PermissionRequest['fromSubagent']>().toEqualTypeOf<true | undefined>();
    expectTypeOf<LiveSessionState['provider']>().toEqualTypeOf<'grok' | 'copilot' | 'codex' | undefined>();
    expectTypeOf<LiveSessionState['inheritedPermissionMode']>().toEqualTypeOf<{ mode: PermissionMode; source: 'user' | 'project' } | undefined>();
    expectTypeOf<UsageSnapshot['provider']>().toEqualTypeOf<'grok' | 'copilot' | 'codex' | undefined>();
    expectTypeOf<SwitchPreview['unavailableModes']>().toEqualTypeOf<Partial<Record<HandoffMode, string>> | undefined>();
    expectTypeOf<SwitchPreview['regenerateUnavailable']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<SwitchPreview['crossesProvider']>().toEqualTypeOf<true | undefined>();
    expectTypeOf<AccountModel['isDefault']>().toEqualTypeOf<true | undefined>();
    expectTypeOf<ScanCandidate['provider']>().toEqualTypeOf<'grok' | 'copilot' | 'codex' | undefined>();
    expectTypeOf<ScanResult['grokBinary']>().toEqualTypeOf<BinaryInfo | undefined>();
    expectTypeOf<ScanResult['copilotBinary']>().toEqualTypeOf<BinaryInfo | undefined>();
    expectTypeOf<AppInfo['grokBinary']>().toEqualTypeOf<BinaryInfo | undefined>();
    expectTypeOf<AppInfo['copilotBinary']>().toEqualTypeOf<BinaryInfo | undefined>();
    expectTypeOf<Pick<AppSettings, 'grokBinary' | 'customGrokBinaryPath' | 'newGrokAccountDirPrefix'>>().toEqualTypeOf<{
      grokBinary?: 'system' | 'custom'; customGrokBinaryPath?: string; newGrokAccountDirPrefix?: string }>();
    expectTypeOf<Pick<AppSettings, 'copilotBinary' | 'customCopilotBinaryPath' | 'newCopilotAccountDirPrefix'>>().toEqualTypeOf<{
      copilotBinary?: 'system' | 'custom'; customCopilotBinaryPath?: string; newCopilotAccountDirPrefix?: string }>();
    expectTypeOf<LoginAttemptInfo>().toEqualTypeOf<{
      attemptId: string; configDir: string; state: 'starting' | 'awaiting_browser' | 'awaiting_code' | 'verifying' | 'success' | 'error' | 'cancelled';
      url?: string; error?: string; accountId?: string; provider?: 'grok' | 'copilot' | 'codex'; userCode?: string; outputTail?: string }>();
    expectTypeOf<Parameters<MuxApi['accounts']['beginLogin']>[0]>().toEqualTypeOf<{
      alias?: string; emailHint?: string; sso?: boolean; reloginAccountId?: AccountId; provider?: 'grok' | 'copilot' | 'codex'; codexDeviceCode?: boolean }>();
    expectTypeOf<PermissionModes.ModeAvailability>().toEqualTypeOf<{ allowBypass: boolean; autoAvailable?: boolean; provider?: AgentProvider }>();
    expectTypeOf<Permissions.AcpOptionSuggestion>().toEqualTypeOf<{ type: 'acpOption'; optionId: string; name: string; destination: 'session' }>();
    expectTypeOf<typeof Permissions.ACP_OPTION_SUGGESTION>().toEqualTypeOf<'acpOption'>();

    expectTypeOf<typeof Providers.providerOf>().toEqualTypeOf<(x: ProviderTagged | null | undefined) => AgentProvider>();
    expectTypeOf<Providers.ModeSupport>().toEqualTypeOf<'live' | 'restart' | 'unsupported'>();
    expectTypeOf<ProviderCaps>().toEqualTypeOf<{
      name: 'Claude' | 'Grok' | 'Copilot' | 'Codex'; permissionModes: Readonly<Record<PermissionMode, Providers.ModeSupport>>;
      sendNow: boolean; images: boolean; ultracode: boolean; chrome: boolean; agentBrowser: boolean; computer: boolean; backgroundAgents: boolean;
      planCard: boolean; questionCard: boolean; denyEndsTurn: boolean; claudeTui: boolean; terminalCommand: boolean; regenerateOnTarget: boolean;
      renameInCli: boolean; autoCompactPct: boolean }>();
    expectTypeOf<typeof Providers.PROVIDER_CAPS>().toEqualTypeOf<Readonly<Record<AgentProvider, ProviderCaps>>>();
    expectTypeOf<typeof Providers.permissionModeUnavailableReason>().toEqualTypeOf<(mode: PermissionMode, provider: AgentProvider) => string | undefined>();
    expectTypeOf<typeof Providers.effectiveModeFor>().toEqualTypeOf<(provider: AgentProvider, stored: PermissionMode) => PermissionMode>();
    expectTypeOf<typeof Providers.handoffModes>().toEqualTypeOf<(from: AgentProvider | undefined, to: AgentProvider) => readonly HandoffMode[]>();
    expectTypeOf<typeof Providers.handoffModeUnavailableReason>().toEqualTypeOf<
      (mode: HandoffMode, from: AgentProvider | undefined, to: AgentProvider, toAlias: string) => string | undefined>();
    expectTypeOf<typeof Providers.refusedGrokSlash>().toEqualTypeOf<(text: string) => string | undefined>();
    expectTypeOf<typeof Providers.GROK_REFUSED_SLASH>().toEqualTypeOf<ReadonlySet<string>>();
    expectTypeOf<typeof Providers.GROK_REFUSED_SLASH_RE>().toEqualTypeOf<RegExp>();
    expectTypeOf<typeof GrokPaths.isGrokTranscriptPath>().toEqualTypeOf<(p: unknown) => p is string>();
    // The client gates of a Grok session (§2e, DESIGN §6.22), shared by the Mac and the phone.
    expectTypeOf<typeof Providers.sessionProvider>().toEqualTypeOf<
      (live: ProviderTagged | null | undefined, latestSegment: ProviderTagged | null | undefined, account: ProviderTagged | null | undefined) => AgentProvider>();
    expectTypeOf<Providers.ProviderFeature>().toEqualTypeOf<'images' | 'ultracode' | 'chrome' | 'agentBrowser' | 'computer' | 'backgroundAgents'>();
    expectTypeOf<typeof Providers.featureUnavailableReason>().toEqualTypeOf<(feature: Providers.ProviderFeature, provider: AgentProvider) => string | undefined>();
    expectTypeOf<typeof Providers.grokSlashRefusal>().toEqualTypeOf<(text: string) => string | undefined>();
    expectTypeOf<typeof Providers.grokMessageRefusal>().toEqualTypeOf<(text: string) => string | undefined>();
    expectTypeOf<typeof Providers.newSessionUnavailable>().toEqualTypeOf<
      (account: ProviderTagged | null | undefined, grokSessions: boolean, copilotSessions?: boolean, codexSessions?: boolean) => string | undefined>();
    // The v1 limits' own words (§2e), apart from GROK_SESSIONS_UNAVAILABLE: no Grok default account, no routine on a Grok account.
    expectTypeOf<typeof Providers.defaultAccountUnavailable>().toEqualTypeOf<(account: ProviderTagged | null | undefined) => string | undefined>();
    expectTypeOf<typeof Providers.GROK_NO_DEFAULT>().toEqualTypeOf<"A Grok account can't be the default account yet">();
    expectTypeOf<typeof Providers.GROK_NO_ROUTINES>().toEqualTypeOf<"Routines don't run on Grok accounts yet">();
    expectTypeOf<typeof Providers.GROK_SESSIONS_UNAVAILABLE>().toEqualTypeOf<"Grok sessions need the grok CLI, which wasn't found on this Mac">();
    // Handoffs across providers (§2e, §5.16): the same gate, the mode and regenerate rules, the acknowledgement, and the copy both clients show.
    expectTypeOf<typeof Providers.handoffUnavailable>().toEqualTypeOf<
      (from: ProviderTagged | null | undefined, to: ProviderTagged | null | undefined, grokSessions: boolean, copilotSessions?: boolean, codexSessions?: boolean) => string | undefined>();
    expectTypeOf<typeof Providers.crossesProvider>().toEqualTypeOf<(from: ProviderTagged | null | undefined, to: ProviderTagged | null | undefined) => boolean>();
    expectTypeOf<typeof Providers.PROVIDER_COMPANY>().toEqualTypeOf<Readonly<Record<AgentProvider, 'Anthropic' | 'xAI' | 'GitHub' | 'OpenAI'>>>();
    expectTypeOf<typeof Providers.summaryOnlyHandoff>().toEqualTypeOf<(from: AgentProvider | undefined, to: AgentProvider) => boolean>();
    expectTypeOf<typeof Providers.availableHandoffMode>().toEqualTypeOf<
      (mode: HandoffMode, unavailable: Partial<Record<HandoffMode, string>> | null | undefined) => HandoffMode>();
    expectTypeOf<typeof Providers.regenerateUnavailableReason>().toEqualTypeOf<(to: AgentProvider, toAlias: string) => string | undefined>();
    expectTypeOf<typeof Providers.crossProviderModelLine>().toEqualTypeOf<(to: AgentProvider, toAlias: string, model?: string) => string>();
    expectTypeOf<typeof Providers.crossProviderAckDetail>().toEqualTypeOf<(fromAlias: string, from: AgentProvider, toAlias: string, to: AgentProvider) => string>();
    expectTypeOf<typeof Mentions.imageMentions>().toEqualTypeOf<(text: string) => string[]>();
    expectTypeOf<typeof Mentions.IMAGE_MENTION_EXTENSIONS>().toEqualTypeOf<ReadonlySet<string>>();
    expectTypeOf<ReturnType<typeof Providers.sessionModelSettings>>().toEqualTypeOf<{ model?: string; effort?: EffortLevel | null; ultracode: boolean }>();
    expectTypeOf<typeof PermissionModes.inheritedModeWarning>().toEqualTypeOf<(inherited: { mode: PermissionMode; source: 'user' | 'project' }) => string>();
    expectTypeOf<typeof PermissionModes.inheritedModeRemedy>().toEqualTypeOf<(inherited: { mode: PermissionMode; source: 'user' | 'project' }) => string>();
    expectTypeOf<typeof PermissionModes.inheritedModeSentence>().toEqualTypeOf<(inherited: { mode: PermissionMode; source: 'user' | 'project' }) => string>();
    expectTypeOf<typeof Permissions.suggestionsHint>().toEqualTypeOf<(suggestions: readonly unknown[] | undefined) => string | undefined>();

    // unchanged on purpose (§2e): no new window key, terminal kind or channel
    expectTypeOf<WindowKey>().toEqualTypeOf<'five_hour' | 'seven_day' | 'seven_day_opus' | 'seven_day_sonnet' | 'seven_day_overage_included' | `model:${string}`>();
    expectTypeOf<TerminalKind>().toEqualTypeOf<'shell' | 'claude'>();
  });

  it('the provider tables', () => {
    // TF 10.12 proved yoloMode on new/resume/load both ways, so Grok offers Ask and Bypass (still behind the Settings opt-in)
    expect(GROK_BYPASS_VERIFIED).toBe(true);
    expect(PROVIDER_CAPS).toEqual({
      claude: {
        name: 'Claude',
        permissionModes: { default: 'live', acceptEdits: 'live', plan: 'live', auto: 'live', bypassPermissions: 'restart', dontAsk: 'live' },
        sendNow: true, images: true, ultracode: true, chrome: true, agentBrowser: true, computer: true, backgroundAgents: true, planCard: true,
        questionCard: true, denyEndsTurn: false, claudeTui: true, terminalCommand: true, regenerateOnTarget: true, renameInCli: true, autoCompactPct: true,
      },
      grok: {
        name: 'Grok',
        permissionModes: { default: 'restart', acceptEdits: 'unsupported', plan: 'unsupported', auto: 'unsupported', bypassPermissions: 'restart', dontAsk: 'unsupported' },
        sendNow: false, images: true, ultracode: false, chrome: false, agentBrowser: false, computer: false, backgroundAgents: false, planCard: false,
        questionCard: false, denyEndsTurn: true, claudeTui: false, terminalCommand: false, regenerateOnTarget: false, renameInCli: false, autoCompactPct: false,
      },
      copilot: {
        name: 'Copilot',
        permissionModes: { default: 'restart', acceptEdits: 'unsupported', plan: 'unsupported', auto: 'unsupported', bypassPermissions: 'restart', dontAsk: 'unsupported' },
        sendNow: false, images: true, ultracode: false, chrome: false, agentBrowser: false, computer: false, backgroundAgents: false, planCard: false,
        questionCard: false, denyEndsTurn: false, claudeTui: false, terminalCommand: false, regenerateOnTarget: false, renameInCli: false, autoCompactPct: false,
      },
      codex: {
        name: 'Codex',
        permissionModes: { default: 'restart', acceptEdits: 'unsupported', plan: 'unsupported', auto: 'unsupported', bypassPermissions: 'restart', dontAsk: 'unsupported' },
        sendNow: false, images: true, ultracode: false, chrome: false, agentBrowser: false, computer: false, backgroundAgents: false, planCard: false,
        questionCard: false, denyEndsTurn: false, claudeTui: false, terminalCommand: false, regenerateOnTarget: false, renameInCli: false, autoCompactPct: false,
      },
    });
    expect(handoffModes('claude', 'claude')).toEqual(['full_history', 'summary', 'clean']);
    expect(handoffModes('claude', 'grok')).toEqual(['summary', 'clean']);
    expect(handoffModes('grok', 'claude')).toEqual(['summary', 'clean']);
    expect(handoffModes('grok', 'grok')).toEqual(['summary', 'clean']);
  });
});

describe('ARCHITECTURE §4 IPC', () => {
  it('lists every MuxApi method exactly once', () => {
    expect(new Set(IPC_CHANNELS).size).toBe(IPC_CHANNELS.length);
    const perGroup: Record<string, number> = {};
    for (const c of IPC_CHANNELS) perGroup[splitChannel(c).group] = (perGroup[splitChannel(c).group] ?? 0) + 1;
    expect(perGroup).toEqual({ app: 7, setup: 3, accounts: 14, usage: 3, projects: 8, conversations: 41, git: 8, files: 9, activity: 1, routines: 5, browser: 21, prompts: 2, terminal: 5, storage: 3, remote: 8, computer: 15, windows: 13 });
    expect(IPC_CHANNELS).toHaveLength(166);
    expectTypeOf<MuxLocalKey>().toEqualTypeOf<'onEvent' | 'pathForFile'>();
    expectTypeOf<MuxHandlers>().toEqualTypeOf<Omit<MuxApi, 'onEvent' | 'pathForFile'>>();
    expectTypeOf<MuxApi['onEvent']>().toEqualTypeOf<(cb: (e: MuxEvent) => void) => () => void>();
    expectTypeOf<MuxApi['pathForFile']>().toEqualTypeOf<(file: File) => string>();
  });

  it('v2 methods and events', () => {
    type A = MuxApi['accounts']; type P = MuxApi['projects']; type C = MuxApi['conversations'];
    expectTypeOf<ShellAliasPreview>().toEqualTypeOf<{ aliasName: string; line: string; file: string; alreadyPresent: boolean }>();
    expectTypeOf<A['setDefault']>().toEqualTypeOf<(accountId: AccountId | null) => Promise<AppSettings>>();
    expectTypeOf<A['previewShellAlias']>().toEqualTypeOf<(accountId: AccountId, aliasName?: string) => Promise<ShellAliasPreview | null>>();
    expectTypeOf<A['installShellAlias']>().toEqualTypeOf<(accountId: AccountId) => Promise<ShellAliasInfo>>();
    expectTypeOf<A['mcpServers']>().toEqualTypeOf<(accountId: AccountId, cwd?: string) => Promise<McpServerInfo[]>>();
    expectTypeOf<A['confirmNaming']>().toEqualTypeOf<(id: AccountId) => Promise<Account>>();
    expectTypeOf<ProjectPatch>().toEqualTypeOf<Partial<Pick<Project, 'name' | 'defaultAccountId' | 'allowedAccountIds' | 'lastOpenedAt'>>>();
    expectTypeOf<P['update']>().toEqualTypeOf<(id: string, patch: ProjectPatch) => Promise<Project>>();
    expectTypeOf<P['recentRepos']>().toEqualTypeOf<() => Promise<RecentRepo[]>>();
    expectTypeOf<P['clone']>().toEqualTypeOf<(url: string, parentDir: string) => Promise<Project>>();
    expectTypeOf<P['summaries']>().toEqualTypeOf<() => Promise<SessionSummary[]>>();
    expectTypeOf<CreateConversationOptions>().toEqualTypeOf<{ accountId: AccountId; model?: string; permissionMode?: PermissionMode; title?: string;
      worktree?: { branch: string; baseBranch?: string }; effort?: EffortLevel | null }>();
    expectTypeOf<C['setEffort']>().toEqualTypeOf<(id: string, effort: EffortLevel | null) => Promise<void>>();
    // full model catalog (EXTRAS_SPEC Feature 2; list_models on the live process, else the account's cached models)
    expectTypeOf<C['listModels']>().toEqualTypeOf<(id: string) => Promise<AccountModel[]>>();
    expectTypeOf<C['setUltracode']>().toEqualTypeOf<(id: string, on: boolean) => Promise<void>>();
    expectTypeOf<C['setChrome']>().toEqualTypeOf<(id: string, on: boolean) => Promise<void>>();
    expectTypeOf<C['checkChrome']>().toEqualTypeOf<(id: string) => Promise<ChromeSessionState | undefined>>();
    expectTypeOf<C['selectChromeBrowser']>().toEqualTypeOf<(id: string, deviceId: string) => Promise<ChromeSessionState | undefined>>();
    expectTypeOf<C['setBrowserProfile']>().toEqualTypeOf<(id: string, profileId: string | null) => Promise<void>>();
    // message queue (§5.8): a send while a turn runs is held until it ends; interrupt: true stops the turn and sends first
    expectTypeOf<SendOptions>().toEqualTypeOf<{ interrupt?: boolean }>();
    expectTypeOf<C['send']>().toEqualTypeOf<(id: string, text: string, opts?: SendOptions) => Promise<void>>();
    expectTypeOf<C['dequeue']>().toEqualTypeOf<(id: string, messageId?: string) => Promise<string[]>>();
    // holdQueue: the interrupted turn's end sends nothing queued (a window that does not hold the session stops it, §6 session windows)
    expectTypeOf<InterruptOptions>().toEqualTypeOf<{ holdQueue?: boolean }>();
    expectTypeOf<C['interrupt']>().toEqualTypeOf<(id: string, opts?: InterruptOptions) => Promise<void>>();
    // slash command suggestions: the session's initialize.commands, else the account's probed list
    expectTypeOf<C['slashCommands']>().toEqualTypeOf<(id: string) => Promise<SlashCommandInfo[]>>();
    expectTypeOf<SlashCommandInfo>().toEqualTypeOf<{ name: string; description?: string; argumentHint?: string; aliases?: string[] }>();
    expectTypeOf<Account['slashCommands']>().toEqualTypeOf<SlashCommandInfo[] | undefined>();
    expectTypeOf<Account['modelsCliVersion']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<LiveSessionState['queuedMessages']>().toEqualTypeOf<QueuedMessage[] | undefined>();
    expectTypeOf<QueuedMessage>().toEqualTypeOf<{ id: string; text: string; ts: number; interrupt?: boolean }>();
    expectTypeOf<ContinueOnOptions>().toEqualTypeOf<{ mode: HandoffMode; message?: string; acknowledgeCrossOrg?: boolean; package?: HandoffPackage }>();
    expectTypeOf<C['create']>().toEqualTypeOf<(projectId: string, opts: CreateConversationOptions) => Promise<Conversation>>();
    expectTypeOf<C['handoffPreview']>().toEqualTypeOf<(id: string, toAccountId: AccountId) => Promise<HandoffPreview>>();
    expectTypeOf<C['regenerateHandoffSummary']>().toEqualTypeOf<(id: string, toAccountId: AccountId, opts?: { acknowledgeCrossOrg?: boolean }) => Promise<HandoffPackage>>();
    expectTypeOf<C['continueOn']>().toEqualTypeOf<(id: string, toAccountId: AccountId, opts: ContinueOnOptions) => Promise<void>>();
    expectTypeOf<C['tasks']>().toEqualTypeOf<(id: string) => Promise<TaskItem[]>>();
    // background work (contract A3/§B): three conversations methods + the replace-semantics session.background event
    expectTypeOf<C['backgroundTasks']>().toEqualTypeOf<(id: string) => Promise<BackgroundTask[]>>();
    expectTypeOf<C['stopBackgroundTask']>().toEqualTypeOf<(id: string, taskId: string) => Promise<void>>();
    // a background shell's output tail (get_task_output, CLI 2.1.292+; TF 5.8): an answer, not a throw, for what a poll stops on
    expectTypeOf<C['taskOutput']>().toEqualTypeOf<(id: string, taskId: string) => Promise<TaskOutputResult>>();
    expectTypeOf<TaskOutputResult>().toEqualTypeOf<
      | { ok: true; output: string; totalBytes: number; truncated: boolean; at: number }
      | { ok: false; reason: 'not-live' | 'unsupported' | 'unknown-task' | 'unavailable' }>();
    expectTypeOf<C['agentTranscript']>().toEqualTypeOf<(id: string, opts: { taskId?: string; agentId?: string; runId?: string; limit?: number }) => Promise<ChatItem[]>>();
    expectTypeOf<Extract<MuxEvent, { type: 'session.background' }>>().toEqualTypeOf<
      { type: 'session.background'; conversationId: string; tasks: BackgroundTask[] }>();
    // live per-agent activity (§5.8): a ref-counted watch pair whose answer is the seed, and the throttled replace-semantics event
    expectTypeOf<C['watchAgents']>().toEqualTypeOf<(id: string) => Promise<AgentActivity[]>>();
    expectTypeOf<C['unwatchAgents']>().toEqualTypeOf<(id: string) => Promise<void>>();
    // dropped / pasted media with no path on disk: saved into <home>/.muxcode/attachments/<id>/, the absolute path back (shared/attachments)
    expectTypeOf<C['saveAttachment']>().toEqualTypeOf<(id: string, file: AttachmentUpload) => Promise<string>>();
    expectTypeOf<AttachmentUpload>().toEqualTypeOf<{ name: string; type: string; data: Uint8Array }>();
    expectTypeOf<Extract<MuxEvent, { type: 'session.agentActivity' }>>().toEqualTypeOf<
      { type: 'session.agentActivity'; conversationId: string; agents: AgentActivity[] }>();
    // "Delete session and transcripts…" can now really delete it: the options are what the confirmation offered, previewRemove is what it
    // listed, and the result is what really happened — there is no `worktree: true`, the reviewed lists travel with the request.
    expectTypeOf<RemoveConversationOptions>().toEqualTypeOf<{ transcripts?: boolean; worktree?: { expected: ReviewedWorktreeLists } }>();
    expectTypeOf<ReviewedWorktreeLists>().toEqualTypeOf<{ changedFiles: string[]; ignoredFiles: string[]; ignoredTruncated?: boolean }>();
    expectTypeOf<RemovalObstacle>().toEqualTypeOf<{ what: string; reason: string; kind: 'transcript' | 'file-history' | 'worktree' | 'other' }>();
    expectTypeOf<RemoveConversationPreview>().toEqualTypeOf<{
      transcripts: { path: string; accountAlias: string; sizeBytes: number }[];
      fileHistory: { path: string; fileCount: number }[];
      otherPaths: string[];
      worktree?: WorktreeRemovalPreview;
      blocked: RemovalObstacle[] }>();
    expectTypeOf<RemoveConversationResult>().toEqualTypeOf<{
      removed: boolean; deleted: string[]; worktreeRemoved: boolean; blocked: RemovalObstacle[] }>();
    expectTypeOf<C['unarchive']>().toEqualTypeOf<(id: string) => Promise<void>>();
    expectTypeOf<C['clearContext']>().toEqualTypeOf<(id: string, opts?: { message?: string }) => Promise<void>>();
    type St = MuxApi['storage'];
    expectTypeOf<St['archived']>().toEqualTypeOf<() => Promise<ArchivedSession[]>>();
    expectTypeOf<St['scan']>().toEqualTypeOf<() => Promise<StaleScan>>();
    expectTypeOf<St['remove']>().toEqualTypeOf<(reviewed: ReviewedStaleSessions) => Promise<RemoveStaleResult>>();
    expectTypeOf<ArchivedSession>().toEqualTypeOf<{ conversation: Conversation; projectName: string; accountAlias?: string; transcriptBytes: number; transcriptsGone: boolean }>();
    expectTypeOf<StaleReason>().toEqualTypeOf<'no-record' | 'sidecar-only'>();
    expectTypeOf<StalePath>().toEqualTypeOf<{ path: string; kind: 'transcript' | 'file-history' | 'other'; dir: boolean; sizeBytes: number; fileCount?: number }>();
    expectTypeOf<ReviewedStaleSessions>().toEqualTypeOf<{ scannedAt: number; sessions: { sessionId: string; configDir: string | null; paths: string[]; lastModified: number }[] }>();
    expectTypeOf<RemoveStaleResult>().toEqualTypeOf<{ deleted: string[]; freedBytes: number; removedSessions: number; blocked: RemovalObstacle[] }>();
    expectTypeOf<C['previewRemove']>().toEqualTypeOf<(id: string) => Promise<RemoveConversationPreview>>();
    expectTypeOf<C['remove']>().toEqualTypeOf<(id: string, opts?: RemoveConversationOptions) => Promise<RemoveConversationResult>>();
    expectTypeOf<MuxApi['git']>().toEqualTypeOf<{
      status(cwd: string): Promise<GitStatus>;
      diff(cwd: string, path: string, opts?: { staged?: boolean }): Promise<GitDiff>;
      commit(cwd: string, message: string, paths?: string[], opts?: GitCommitOptions): Promise<GitCommitResult>;
      branches(cwd: string): Promise<GitBranches>;
      removeWorktree(conversationId: string, opts?: RemoveWorktreeOptions): Promise<void>;
      previewRemoveWorktree(conversationId: string): Promise<WorktreeRemovalPreview>;
      watch(cwd: string): Promise<void>;
      unwatch(cwd: string): Promise<void> }>();
    // hardening: history windows, retracted output, worktree removal preview
    expectTypeOf<C['open']>().toEqualTypeOf<(id: string, opts?: { limit?: number }) => Promise<OpenConversationResult>>();
    expectTypeOf<OpenConversationResult>().toEqualTypeOf<{ conversation: Conversation; items: ChatItem[]; live: LiveSessionState; earlier?: EarlierHistory }>();
    expectTypeOf<EarlierHistory>().toEqualTypeOf<{ count: number; messages: number; taskItems: ChatItem[] }>();
    expectTypeOf<C['loadEarlier']>().toEqualTypeOf<(id: string, beforeItemId: string, limit?: number) => Promise<{ items: ChatItem[]; earlier?: EarlierHistory }>>();
    expectTypeOf<Extract<MuxEvent, { type: 'session.items' }>>().toEqualTypeOf<
      { type: 'session.items'; conversationId: string; items: ChatItem[]; reset?: boolean; removedIds?: string[]; earlier?: EarlierHistory }>();
    expectTypeOf<WorktreeRemovalPreview>().toEqualTypeOf<{ path: string; branch: string; changedFiles: string[]; ignoredFiles: string[]; ignoredTruncated: boolean }>();
    expectTypeOf<MuxApi['files']>().toEqualTypeOf<{
      list(cwd: string, dir?: string): Promise<FileEntry[]>;
      read(cwd: string, path: string): Promise<FilePreview>;
      search(cwd: string, query: string, limit?: number): Promise<FileEntry[]>;
      open(cwd: string, path: string): Promise<EditableFile>;
      write(cwd: string, path: string, content: string, opts?: FileWriteOptions): Promise<FileVersion>;
      create(cwd: string, path: string, kind: 'file' | 'dir'): Promise<FileEntry>;
      rename(cwd: string, from: string, to: string): Promise<FileEntry>;
      remove(cwd: string, path: string): Promise<void>;
      versions(cwd: string, paths: string[]): Promise<Record<string, FileStamp | null>> }>();
    expectTypeOf<FileStamp>().toEqualTypeOf<{ mtimeMs: number; size: number }>();
    expectTypeOf<FileVersion>().toExtend<FileStamp>();
    expectTypeOf<keyof FileVersion>().toEqualTypeOf<'mtimeMs' | 'size' | 'hash'>();
    expectTypeOf<FileVersion['hash']>().toEqualTypeOf<string>();
    expectTypeOf<EditableFile>().toEqualTypeOf<{ path: string; content: string; version: FileVersion; binary: boolean; tooLarge: boolean; bom: boolean;
      eol: 'lf' | 'crlf'; readOnly: boolean; language?: string }>();
    expectTypeOf<FileWriteOptions>().toEqualTypeOf<{ expected?: FileVersion; bom?: boolean }>();
    expectTypeOf<MuxApi['activity']>().toEqualTypeOf<{ list(limit?: number): Promise<ActivityEntry[]> }>();
    // prompt history (§5.18)
    expectTypeOf<MuxApi['prompts']>().toEqualTypeOf<{
      history(conversationId: string): Promise<PromptHistoryEntry[]>;
      record(conversationId: string, entry: PromptHistoryInput): Promise<void> }>();
    expectTypeOf<PromptAttachment>().toEqualTypeOf<{ path: string; kind: 'file' | 'image' }>();
    expectTypeOf<PromptHistoryEntry>().toEqualTypeOf<{ text: string; attachments?: PromptAttachment[]; projectId: string; conversationId: string; at: number }>();
    expectTypeOf<PromptHistoryInput>().toEqualTypeOf<Pick<PromptHistoryEntry, 'text' | 'attachments'>>();
    expectTypeOf<typeof SharedPrompts.promptAttachments>().toEqualTypeOf<(v: unknown) => PromptAttachment[] | undefined>();
    expectTypeOf<typeof SharedPrompts.isRepeatOf>().toEqualTypeOf<
      (previous: PromptHistoryEntry | undefined, next: Pick<PromptHistoryEntry, 'conversationId' | 'text' | 'attachments'>) => boolean>();
    expectTypeOf<typeof SharedPrompts.historyOrder>().toEqualTypeOf<
      (entries: readonly PromptHistoryEntry[], projectId: string, conversationId: string) => PromptHistoryEntry[]>();
    // routines (§5.17)
    expectTypeOf<MuxApi['routines']>().toEqualTypeOf<{
      list(): Promise<RoutineView[]>;
      create(input: RoutineInput): Promise<RoutineView>;
      update(id: string, patch: Partial<RoutineInput>): Promise<RoutineView>;
      remove(id: string): Promise<void>;
      runNow(id: string): Promise<RoutineRun> }>();
    expectTypeOf<Extract<MuxEvent, { type: 'routines.changed' }>>().toEqualTypeOf<{ type: 'routines.changed'; routines: RoutineView[] }>();
    // agent browser (§5.19)
    expectTypeOf<MuxApi['browser']>().toEqualTypeOf<{
      chrome(): Promise<ChromeInstall>;
      profiles(): Promise<BrowserProfile[]>;
      statuses(): Promise<BrowserProfileStatus[]>;
      createProfile(input: { name: string; color?: string; showWindow?: boolean }): Promise<BrowserProfile>;
      updateProfile(id: string, patch: BrowserProfilePatch): Promise<BrowserProfile>;
      removeProfile(id: string): Promise<void>;
      openProfile(id: string, url?: string): Promise<void>;
      stopProfile(id: string): Promise<void>;
      setWindowVisible(id: string, visible: boolean): Promise<void>;
      watch(conversationId: string): Promise<BrowserView>;
      unwatch(conversationId: string): Promise<void>;
      // §5.19a the in-app browser
      setViewport(conversationId: string, surfaceId: string, size: BrowserSurfaceSize | null): Promise<void>;
      input(conversationId: string, tabId: string, event: BrowserInputEvent): Promise<void>;
      clipboard(conversationId: string, tabId: string, action: BrowserClipboardAction): Promise<void>;
      navigate(conversationId: string, tabId: string, action: BrowserNavAction): Promise<void>;
      openTab(conversationId: string, input?: string): Promise<BrowserTab>;
      closeTab(conversationId: string, tabId: string): Promise<void>;
      selectTab(conversationId: string, tabId: string): Promise<BrowserView>;
      setFollow(conversationId: string, follow: boolean): Promise<BrowserView>;
      answer(conversationId: string, tabId: string, promptId: string, answer: BrowserPromptAnswer): Promise<void>;
      activities(): Promise<BrowserActivity[]> }>();
    expectTypeOf<Extract<MuxEvent, { type: 'browser.profiles' }>>().toEqualTypeOf<{ type: 'browser.profiles'; profiles: BrowserProfile[] }>();
    expectTypeOf<Extract<MuxEvent, { type: 'browser.status' }>>().toEqualTypeOf<{ type: 'browser.status'; status: BrowserProfileStatus }>();
    expectTypeOf<Extract<MuxEvent, { type: 'browser.view' }>>().toEqualTypeOf<{ type: 'browser.view'; view: BrowserView }>();
    expectTypeOf<Extract<MuxEvent, { type: 'browser.frame' }>>().toEqualTypeOf<{ type: 'browser.frame'; frame: BrowserFrame }>();
    expectTypeOf<Extract<MuxEvent, { type: 'browser.cursor' }>>().toEqualTypeOf<{ type: 'browser.cursor'; conversationId: string; tabId: string; cursor: BrowserCursor }>();
    expectTypeOf<Extract<MuxEvent, { type: 'browser.favicon' }>>().toEqualTypeOf<{ type: 'browser.favicon'; conversationId: string; tabId: string; favicon?: string }>();
    expectTypeOf<Extract<MuxEvent, { type: 'browser.activity' }>>().toEqualTypeOf<{ type: 'browser.activity'; activity: BrowserActivity }>();
    expectTypeOf<RoutineSchedule>().toEqualTypeOf<
      | { kind: 'manual' } | { kind: 'hourly'; minute: number } | { kind: 'daily'; time: string } | { kind: 'weekdays'; time: string }
      | { kind: 'weekly'; time: string; weekday: number } | { kind: 'cron'; expression: string }>();
    expectTypeOf<RoutineRun>().toEqualTypeOf<{
      id: string; at: number; trigger: 'schedule' | 'catchup' | 'manual'; scheduledFor?: number; status: 'started' | 'skipped' | 'failed';
      reason?: string; conversationId?: string }>();
    expectTypeOf<Routine>().toEqualTypeOf<{
      id: string; name: string; prompt: string; projectId: string; accountId: AccountId; model?: string; effort?: EffortLevel | null;
      permissionMode: PermissionMode; schedule: RoutineSchedule; enabled: boolean; createdAt: number; updatedAt: number; lastSlotAt?: number;
      runs: RoutineRun[] }>();
    expectTypeOf<RoutineView>().toExtend<Routine>();
    expectTypeOf<keyof RoutineView>().toEqualTypeOf<keyof Routine | 'nextRunAt'>();
    expectTypeOf<RoutineView['nextRunAt']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<RoutineInput>().toEqualTypeOf<Pick<Routine, 'name' | 'prompt' | 'projectId' | 'accountId' | 'model' | 'effort' | 'permissionMode' | 'schedule' | 'enabled'>>();
    expectTypeOf<typeof SharedRoutines.parseCron>().toEqualTypeOf<(expression: string) => SharedRoutines.CronSpec | { error: string }>();
    expectTypeOf<typeof SharedRoutines.nextRunAfter>().toEqualTypeOf<(schedule: RoutineSchedule, after: number) => number | undefined>();
    expectTypeOf<typeof SharedRoutines.latestSlotAtOrBefore>().toEqualTypeOf<(schedule: RoutineSchedule, at: number) => number | undefined>();
    expectTypeOf<typeof SharedRoutines.scheduleError>().toEqualTypeOf<(schedule: RoutineSchedule) => string | undefined>();
    expectTypeOf<typeof SharedRoutines.describeSchedule>().toEqualTypeOf<(schedule: RoutineSchedule) => string>();
    expectTypeOf<typeof SharedRoutines.dueDecision>().toEqualTypeOf<
      (routine: Pick<Routine, 'schedule' | 'enabled' | 'createdAt' | 'lastSlotAt'>, now: number) => SharedRoutines.DueDecision>();
    expectTypeOf<SharedRoutines.DueDecision>().toEqualTypeOf<
      { kind: 'wait' } | { kind: 'run'; slot: number; trigger: 'schedule' | 'catchup' } | { kind: 'drop'; slot: number }>();
    expectTypeOf<TerminalOpenOptions>().toEqualTypeOf<{ cols: number; rows: number; kind?: 'shell' | 'claude'; initialInput?: string; limitTaskId?: string }>();
    expectTypeOf<MuxApi['terminal']['open']>().toEqualTypeOf<(conversationId: string, opts?: TerminalOpenOptions) => Promise<{ terminalId: string; moved?: true }>>();
    expectTypeOf<Extract<MuxEvent, { type: 'activity.added' }>>().toEqualTypeOf<{ type: 'activity.added'; entry: ActivityEntry }>();
    expectTypeOf<Extract<MuxEvent, { type: 'git.changed' }>>().toEqualTypeOf<{ type: 'git.changed'; cwd: string }>();
    expectTypeOf<Extract<MuxEvent, { type: 'summaries.changed' }>>().toEqualTypeOf<{ type: 'summaries.changed'; summaries: SessionSummary[] }>();
    expectTypeOf<Extract<MuxEvent, { type: 'projects.changed' }>>().toEqualTypeOf<{ type: 'projects.changed'; projects: Project[] }>();
    // integration: native application menu (§5.10)
    expectTypeOf<Extract<MuxEvent, { type: 'menu' }>>().toEqualTypeOf<{ type: 'menu'; action: MenuAction }>();
    expectTypeOf<MenuAction>().toEqualTypeOf<
      'settings' | 'newSession' | 'newProject' | 'addProject' | 'closeTab' | 'toggleSidebar' | 'toggleRightPanel' | 'toggleTerminal' | 'missionControl'
      | 'commandPalette' | 'toggleTheme' | 'zoomIn' | 'zoomOut' | 'zoomReset' | 'switchAccount' | 'interruptSession' | 'renameSession'
      | 'toggleSessionWindow'>();
  });

  it('session windows: the windows group, terminal.adopt, three events, the additive fields (§4, §2)', () => {
    type W = MuxApi['windows'];
    expectTypeOf<W['popOut']>().toEqualTypeOf<(conversationId: string, opts?: SessionWindows.PopOutOptions) => Promise<{ opened: boolean; focused?: boolean }>>();
    expectTypeOf<SessionWindows.PopOutOptions>().toEqualTypeOf<{ hash?: string; at?: 'cursor'; outside?: true; near?: 'self'; carry?: SessionWindows.SessionCarry }>();
    expectTypeOf<W['dock']>().toEqualTypeOf<(conversationId: string, opts?: { show?: boolean }) => Promise<{ refused?: true }>>();
    expectTypeOf<W['focus']>().toEqualTypeOf<(conversationId: string, opts?: { hash?: string }) => Promise<boolean>>();
    expectTypeOf<W['showMain']>().toEqualTypeOf<(opts?: { hash?: string; action?: MenuAction }) => Promise<void>>();
    expectTypeOf<W['list']>().toEqualTypeOf<() => Promise<{ popped: string[]; handover: string[]; projects: string[] }>>();
    expectTypeOf<W['stash']>().toEqualTypeOf<(conversationId: string, carry: SessionWindows.SessionCarry) => Promise<void>>();
    expectTypeOf<W['takeCarry']>().toEqualTypeOf<(conversationId: string) => Promise<SessionWindows.SessionCarry | null>>();
    expectTypeOf<W['setEdited']>().toEqualTypeOf<(edited: boolean) => Promise<void>>();
    expectTypeOf<W['setInterruptible']>().toEqualTypeOf<(on: boolean) => Promise<void>>();
    expectTypeOf<W['keepOpen']>().toEqualTypeOf<() => Promise<void>>();
    // Project windows (§2d): a whole project out, and back.
    expectTypeOf<W['popOutProject']>().toEqualTypeOf<(projectId: string, opts?: SessionWindows.ProjectPopOutOptions) => Promise<{ opened: boolean; focused?: boolean }>>();
    expectTypeOf<SessionWindows.ProjectPopOutOptions>().toEqualTypeOf<{ hash?: string; at?: 'cursor'; outside?: true; carries?: Record<string, SessionWindows.SessionCarry> }>();
    expectTypeOf<W['dockProject']>().toEqualTypeOf<(projectId: string, opts?: { show?: boolean; hash?: string }) => Promise<{ refused?: true }>>();
    expectTypeOf<W['focusProject']>().toEqualTypeOf<(projectId: string, opts?: { hash?: string }) => Promise<boolean>>();
    expectTypeOf<MuxApi['terminal']['adopt']>().toEqualTypeOf<(conversationId: string) => Promise<SessionWindows.AdoptedTerminal[]>>();
    expectTypeOf<SessionWindows.AdoptedTerminal>().toEqualTypeOf<{
      terminalId: string; kind: 'shell' | 'claude'; label?: string; cols: number; rows: number; snapshot: string; offset: number;
      exited?: { exitCode: number | null }; limit?: LimitBlock }>();
    expectTypeOf<SessionWindows.SessionCarry>().toEqualTypeOf<{
      v: 1; hash?: string; draft: string; attachments: { path: string; kind: 'file' | 'image' }[]; commitMessage?: string;
      handoff?: SessionWindows.HandoffDraftCarry;
      terminal?: { tabs: SessionWindows.CarriedTerminalTab[]; active?: number; split?: number; dockOpen?: boolean };
      browserDockOpen?: boolean; editor?: { openPaths: string[]; active?: string } }>();
    expectTypeOf<SessionWindows.CarriedTerminalTab>().toEqualTypeOf<{
      ref: { terminalId: string } | { local: { label: string; error?: string } }; label?: string; limitDismissed?: boolean }>();
    expectTypeOf<Extract<MuxEvent, { type: 'windows.changed' }>>().toEqualTypeOf<{ type: 'windows.changed'; popped: string[]; handover: string[]; projects: string[] }>();
    expectTypeOf<Extract<MuxEvent, { type: 'window.navigate' }>>().toEqualTypeOf<{ type: 'window.navigate'; hash: string }>();
    expectTypeOf<Extract<MuxEvent, { type: 'window.quitRefused' }>>().toEqualTypeOf<{ type: 'window.quitRefused'; conversationId?: string; projectId?: string }>();
    expectTypeOf<Extract<MuxEvent, { type: 'settings.changed' }>>().toEqualTypeOf<{ type: 'settings.changed'; settings: AppSettings }>();
    expectTypeOf<Extract<MuxEvent, { type: 'notice' }>>().toEqualTypeOf<
      { type: 'notice'; level: 'info' | 'warn' | 'error'; message: string; conversationId?: string }>();
    expectTypeOf<Extract<MuxEvent, { type: 'terminal.data' }>>().toEqualTypeOf<{ type: 'terminal.data'; terminalId: string; data: string; offset?: number }>();
  });

  it('session windows in main: parking, the services that drive it, the shared idle time (§5.10)', async () => {
    expectTypeOf<ServicesMod.Services['releaseOwner']>().toEqualTypeOf<(owner: string, o?: { parkTerminals?: boolean }) => Promise<void>>();
    expectTypeOf<ServicesMod.Services['parkTerminals']>().toEqualTypeOf<(conversationId: string) => string[]>();
    expectTypeOf<ServicesMod.Services['handover']>().toEqualTypeOf<() => string[]>();
    expectTypeOf<ServicesMod.Services['windowsList']>().toEqualTypeOf<() => SessionWindows.WindowsList>();
    expectTypeOf<ServicesMod.Services['eventAudience']>().toEqualTypeOf<(e: MuxEvent, windows: ServicesMod.WindowsAudience) => AudienceMod.Audience>();
    expectTypeOf<ServicesMod.WindowsAudience>().toEqualTypeOf<{
      main: string | null; focused: string | null; sessionWindowOf: (conversationId: string) => string | undefined;
      projectWindowOf: (conversationId: string) => string | undefined }>();
    expectTypeOf<ServicesMod.CreateServicesOptions['parkedSweep']>().toEqualTypeOf<{ everyMs?: number; idleMs?: number } | undefined>();
    expectTypeOf<Terminal.TerminalInfo['lastActivityAt']>().toEqualTypeOf<number>();
    expectTypeOf<Parking.TerminalParking>().toEqualTypeOf<{
      readonly scope: Handlers.HandlerScope; isParked(terminalId: string): boolean;
      park(terminalId: string, conversationId: string, from?: Handlers.HandlerScope): boolean;
      parkSession(conversationId: string): string[]; parkScope(scope: Handlers.HandlerScope): string[];
      take(scope: Handlers.HandlerScope, conversationId: string): Promise<SessionWindows.AdoptedTerminal[]>;
      handover(): string[]; sweep(now: number): Promise<string[]> }>();
    expectTypeOf<Handlers.TerminalOwners>().toEqualTypeOf<
      Map<string, { scope: Handlers.HandlerScope; conversationId: string; parkedFrom?: Handlers.HandlerScope; parkedAt?: number; repaint?: boolean }>>();
    const parking = await import('../../src/main/terminal/parking');
    expect([typeof parking.createTerminalParking, typeof parking.isRemoteScope]).toEqual(['function', 'function']);
    expect([parking.PARKED_OWNER, parking.PARKED_SWEEP_MS]).toEqual(['parked', 60_000]);
    expect((await import('@shared/sessionWindows')).IDLE_TERMINAL_CLOSE_MS).toBe(15 * 60_000);
  });
});

describe('ARCHITECTURE §5.1 paths / §5.1b jsonStore', () => {
  it('matches', () => {
    expectTypeOf<typeof Paths.homeDir>().toEqualTypeOf<() => string>();
    expectTypeOf<typeof Paths.userDataDir>().toEqualTypeOf<() => string>();
    expectTypeOf<typeof Paths.probeDir>().toEqualTypeOf<() => string>();
    expectTypeOf<typeof Paths.loginDir>().toEqualTypeOf<() => string>();
    expectTypeOf<typeof Paths.osUser>().toEqualTypeOf<() => string>();

    expectTypeOf<typeof Store.readJsonFile>().toEqualTypeOf<<T = unknown>(file: string) => Promise<T | undefined>>();
    expectTypeOf<typeof Store.writeJsonAtomic>().toEqualTypeOf<
      (file: string, data: unknown, o?: { mode?: number; pretty?: boolean }) => Promise<void>>();
    expectTypeOf<Store.JsonStoreOptions<number>>().toEqualTypeOf<{
      path: string; defaults: () => number; migrate?: (raw: unknown) => number; debounceMs?: number; mode?: number; now?: () => number }>();
    type S = Store.JsonStore<number>;
    expectTypeOf<ConstructorParameters<typeof Store.JsonStore<number>>>().toEqualTypeOf<[o: Store.JsonStoreOptions<number>]>();
    expectTypeOf<S['path']>().toEqualTypeOf<string>();
    expectTypeOf<S['isLoaded']>().toEqualTypeOf<boolean>();
    expectTypeOf<S['isDirty']>().toEqualTypeOf<boolean>();
    expectTypeOf<S['load']>().toEqualTypeOf<() => Promise<number>>();
    expectTypeOf<S['get']>().toEqualTypeOf<() => number>();
    expectTypeOf<S['set']>().toEqualTypeOf<(value: number) => void>();
    expectTypeOf<S['update']>().toEqualTypeOf<(fn: (current: number) => number | void) => number>();
    expectTypeOf<S['scheduleSave']>().toEqualTypeOf<() => void>();
    expectTypeOf<S['flush']>().toEqualTypeOf<() => Promise<void>>();
    expectTypeOf<S['dispose']>().toEqualTypeOf<() => void>();

    expectTypeOf<typeof Settings.defaultSettings>().toEqualTypeOf<(home: string, exists: (p: string) => boolean) => AppSettings>();
    expectTypeOf<typeof Settings.migrateSettings>().toEqualTypeOf<(raw: unknown, defaults: AppSettings) => AppSettings>();
  });
});

describe('ARCHITECTURE §5.2 env / §5.3 binary, keychain, args', () => {
  it('matches', () => {
    expectTypeOf<typeof ShellEnv.captureLoginShellEnv>().toEqualTypeOf<
      (opts?: { shell?: string; timeoutMs?: number }) => Promise<Record<string, string>>>();
    expectTypeOf<typeof ChildEnv.buildChildEnv>().toEqualTypeOf<
      (base: Env, account: { configDir: string | null; provider?: AgentProvider },
        opts?: { forLogin?: boolean; browserHelper?: string; extra?: Record<string, string>; home?: string; user?: string; dropGithubTokens?: boolean }) => Record<string, string>>();
    expectTypeOf<typeof ChildEnv.assertValidConfigDir>().toEqualTypeOf<(configDir: string, home: string) => void>();
    expectTypeOf<typeof ChildEnv.assertValidGrokHome>().toEqualTypeOf<(dir: string, home: string) => void>();
    expectTypeOf<typeof ChildEnv.sanitizePath>().toEqualTypeOf<(path: string | undefined) => string>();

    expectTypeOf<typeof Binary.resolveClaudeBinary>().toEqualTypeOf<(settings: AppSettings) => Promise<BinaryInfo>>();
    expectTypeOf<typeof Keychain.credentialsServiceName>().toEqualTypeOf<(configDir: string | null) => string>();
    expectTypeOf<Keychain.KeychainProbe>().toEqualTypeOf<{
      itemExists(service: string, account: string): Promise<boolean>; listServices(): Promise<{ service: string; account: string }[]> }>();
    expectTypeOf<typeof Keychain.systemKeychain>().toEqualTypeOf<Keychain.KeychainProbe>();

    expectTypeOf<typeof Args.sessionArgs>().toEqualTypeOf<(o: { model?: string; permissionMode: PermissionMode; allowBypass?: boolean; resume?: string; forkSession?: boolean;
      sessionId?: string; includePartialMessages?: boolean; settings?: object; addDirs?: string[]; effort?: EffortLevel | null; chrome?: boolean }) => string[]>();
    expectTypeOf<typeof Args.probeArgs>().toEqualTypeOf<() => string[]>();
    expectTypeOf<typeof Args.commandsProbeArgs>().toEqualTypeOf<(o: { addDirs: string[] }) => string[]>();
    expectTypeOf<typeof Args.terminalArgs>().toEqualTypeOf<
      (o: { resume?: string; forkSession?: boolean; sessionId?: string; model?: string; permissionMode?: PermissionMode; allowBypass?: boolean; effort?: EffortLevel | null;
        chrome?: boolean }) => string[]>();
    expectTypeOf<typeof Args.oneShotArgs>().toEqualTypeOf<(o: { model: string }) => string[]>();
  });
});

describe('ARCHITECTURE §5.4 ClaudeProcess / §5.5 probe', () => {
  it('matches', () => {
    expectTypeOf<Proc.ClaudeProcessOptions>().toEqualTypeOf<{
      binary: string; cwd: string; env: Record<string, string>; args: string[];
      onFrame: (frame: any) => void;
      onStderr?: (text: string) => void;
      onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
      registry?: Proc.CliRegistrar }>();
    expectTypeOf<Proc.CliRegistrar>().toEqualTypeOf<{ record(pid: number, binary: string): Promise<void>; forget(pid: number): Promise<void> }>();
    type P = Proc.ClaudeProcess;
    expectTypeOf<typeof Proc.ClaudeProcess.spawn>().toEqualTypeOf<(o: Proc.ClaudeProcessOptions) => P>();
    expectTypeOf<P['pid']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<P['exited']>().toEqualTypeOf<boolean>();
    expectTypeOf<P['send']>().toEqualTypeOf<(frame: object) => void>();
    expectTypeOf<P['request']>().toEqualTypeOf<<T = any>(subtype: string, payload?: object, timeoutMs?: number) => Promise<T>>();
    expectTypeOf<P['respond']>().toEqualTypeOf<(requestId: string, response: object) => void>();
    expectTypeOf<P['respondError']>().toEqualTypeOf<(requestId: string, error: string) => void>();
    expectTypeOf<P['sendUser']>().toEqualTypeOf<(text: string) => void>();
    expectTypeOf<P['closeInput']>().toEqualTypeOf<() => void>();
    expectTypeOf<P['kill']>().toEqualTypeOf<(signal?: NodeJS.Signals) => void>();
    expectTypeOf<P['waitForExit']>().toEqualTypeOf<(timeoutMs?: number) => Promise<{ code: number | null; signal: NodeJS.Signals | null }>>();

    // §5.4 Crash registry
    expectTypeOf<CliReg.CliRecord>().toEqualTypeOf<{ pid: number; startedAt: number; binary: string; recordedAt: number }>();
    expectTypeOf<CliReg.CliRegistryFile>().toEqualTypeOf<{ version: 1; processes: CliReg.CliRecord[] }>();
    expectTypeOf<CliReg.ProcessInfo>().toEqualTypeOf<{ startedAt: number; comm: string }>();
    expectTypeOf<CliReg.ReapReport>().toEqualTypeOf<{ stopped: number[]; spared: number[] }>();
    expectTypeOf<CliReg.ProcessReader>().toEqualTypeOf<{
      process(pid: number): Promise<CliReg.ProcessInfo | null | undefined>; args(pid: number): Promise<string | null | undefined> }>();
    expectTypeOf<CliReg.CliRegistryOptions>().toEqualTypeOf<{
      file: string; now?: () => number; log?: (line: string) => void; reader?: CliReg.ProcessReader }>();
    expectTypeOf<ConstructorParameters<typeof CliReg.CliRegistry>>().toEqualTypeOf<[o: CliReg.CliRegistryOptions]>();
    expectTypeOf<CliReg.CliRegistry['file']>().toEqualTypeOf<string>();
    expectTypeOf<CliReg.CliRegistry['record']>().toEqualTypeOf<(pid: number, binary: string) => Promise<void>>();
    expectTypeOf<CliReg.CliRegistry['forget']>().toEqualTypeOf<(pid: number | undefined) => Promise<void>>();
    expectTypeOf<CliReg.CliRegistry['reapPrevious']>().toEqualTypeOf<() => Promise<CliReg.ReapReport>>();
    expectTypeOf<CliReg.CliRegistry['reapLeftover']>().toEqualTypeOf<(pid: number, waitMs?: number) => Promise<boolean>>();
    expectTypeOf<CliReg.CliRegistry['flush']>().toEqualTypeOf<() => Promise<void>>();
    expectTypeOf<typeof CliReg.parseLstart>().toEqualTypeOf<(text: string) => number | undefined>();
    expectTypeOf<typeof CliReg.parsePsLine>().toEqualTypeOf<(line: string) => CliReg.ProcessInfo | undefined>();
    expectTypeOf<typeof CliReg.isRecordedProcess>().toEqualTypeOf<
      (record: Pick<CliReg.CliRecord, 'startedAt' | 'binary'>, info: CliReg.ProcessInfo, args?: string | null) => boolean>();
    expectTypeOf<typeof CliReg.readProcess>().toEqualTypeOf<(pid: number) => Promise<CliReg.ProcessInfo | null | undefined>>();
    expectTypeOf<typeof CliReg.readArgs>().toEqualTypeOf<(pid: number) => Promise<string | null | undefined>>();

    expectTypeOf<Probe.ProbeResult>().toEqualTypeOf<{
      ok: boolean; durationMs: number; error?: string;
      account?: { email?: string; organization?: string; subscriptionType?: string; apiProvider?: string };
      models?: ModelEntry[];
      commands?: SlashCommandInfo[];
      usage?: GetUsageResponse;
      snapshot?: UsageSnapshot }>();   // provider-neutral usage (a Grok probe's weekly credits, §2e); preferred over `usage` when set
    expectTypeOf<typeof Probe.commandsFromList>().toEqualTypeOf<(commands: unknown) => SlashCommandInfo[] | undefined>();
    expectTypeOf<typeof Probe.probeAccount>().toEqualTypeOf<(o: { binary: string; binarySource?: BinaryInfo['source']; binaryBundled?: boolean; configDir: string | null;
      baseEnv: Env; cwd: string; usage: boolean; timeoutMs?: number; tracker?: Probe.ProbeTracker }) => Promise<Probe.ProbeResult>>();
    expectTypeOf<Probe.ProbeTracker['closed']>().toEqualTypeOf<boolean>();
    expectTypeOf<Probe.ProbeTracker['size']>().toEqualTypeOf<number>();
    // Any probe's process: ClaudeProcess, or the Grok probe's AcpProcess (§5.5b).
    expectTypeOf<Probe.ProbeProcess>().toEqualTypeOf<{ closeInput(): void; kill(signal?: NodeJS.Signals): void; waitForExit(timeoutMs?: number): Promise<unknown> }>();
    expectTypeOf<P>().toExtend<Probe.ProbeProcess>();
    expectTypeOf<Probe.ProbeTracker['add']>().toEqualTypeOf<(p: Probe.ProbeProcess) => void>();
    expectTypeOf<Probe.ProbeTracker['delete']>().toEqualTypeOf<(p: Probe.ProbeProcess) => void>();
    expectTypeOf<Probe.ProbeTracker['close']>().toEqualTypeOf<(graceMs?: number) => Promise<void>>();
    expectTypeOf<Probe.CommandsProbeResult>().toEqualTypeOf<{ ok: boolean; durationMs: number; error?: string; commands?: SlashCommandInfo[] }>();
    expectTypeOf<typeof Probe.probeCommands>().toEqualTypeOf<(o: { binary: string; binarySource?: BinaryInfo['source']; binaryBundled?: boolean; configDir: string | null;
      baseEnv: Env; cwd: string; addDirs: string[]; timeoutMs?: number; tracker?: Probe.ProbeTracker }) => Promise<Probe.CommandsProbeResult>>();

    expectTypeOf<ProjectCmds.CommandFolders>().toEqualTypeOf<{ dirs: string[]; mainCommands?: string }>();
    expectTypeOf<typeof ProjectCmds.commandFolders>().toEqualTypeOf<(cwd: string, home: string) => Promise<ProjectCmds.CommandFolders>>();
    expectTypeOf<typeof ProjectCmds.contentSignature>().toEqualTypeOf<(paths: string[]) => Promise<string>>();
    expectTypeOf<ProjectCmds.ProjectCommandsOptions>().toEqualTypeOf<{
      binary: () => string; baseEnv: () => Env; home: string; probeCwd: string; linksDir: string;
      probe?: typeof Probe.probeCommands; now?: () => number }>();
    expectTypeOf<ProjectCmds.ProjectCommands['list']>().toEqualTypeOf<
      (account: Pick<Account, 'configDir' | 'provider'>, cwd: string) => Promise<SlashCommandInfo[] | undefined>>();
  });
});

describe('ARCHITECTURE §5.3b Grok binary, paths, ids, home mutex / §5.4b AcpProcess', () => {
  it('matches', () => {
    expectTypeOf<GrokBinary.ResolveGrokBinaryOptions>().toEqualTypeOf<{ baseEnv: Env; home: string; scratchHome: string; searchPath?: boolean }>();
    expectTypeOf<typeof GrokBinary.resolveGrokBinary>().toEqualTypeOf<
      (settings: AppSettings, o: GrokBinary.ResolveGrokBinaryOptions) => Promise<BinaryInfo>>();
    expectTypeOf<typeof GrokBinary.resolveGrokBinaryWith>().toEqualTypeOf<(settings: AppSettings, d: GrokBinary.GrokBinaryDeps) => Promise<BinaryInfo>>();
    expectTypeOf<typeof GrokBinary.parseGrokVersion>().toEqualTypeOf<(stdout: string) => string | null>();
    expectTypeOf<typeof GrokBinary.GROK_TESTED_VERSION>().toEqualTypeOf<'1.0.77'>();
    expectTypeOf<typeof GrokBinary.GROK_AGENT_ARGS>().toEqualTypeOf<readonly string[]>();
    expectTypeOf<typeof GrokBinary.GROK_PATH_NOT_SEARCHED>().toEqualTypeOf<string>();
    expectTypeOf<typeof GrokBinary.grokVersionEnv>().toEqualTypeOf<(base: Env, home: string, scratchHome: string) => Record<string, string>>();

    expectTypeOf<typeof GrokMainPaths.grokHomeDir>().toEqualTypeOf<(configDir: string | null, home: string) => string>();
    expectTypeOf<typeof GrokMainPaths.grokUpdatesPath>().toEqualTypeOf<(grokHome: string, cwd: string, sessionId: string) => string | undefined>();
    expectTypeOf<typeof GrokMainPaths.locateGrokSessionDir>().toEqualTypeOf<(grokHome: string, sessionId: string, cwd?: string) => Promise<string | undefined>>();
    expectTypeOf<typeof GrokMainPaths.grokSessionDirExists>().toEqualTypeOf<(grokHome: string, sessionId: string) => Promise<boolean>>();
    expectTypeOf<typeof GrokMainPaths.grokSessionCwdElsewhere>().toEqualTypeOf<(grokHome: string, sessionId: string, cwd: string) => Promise<string | undefined>>();
    expectTypeOf<typeof GrokMainPaths.grokAuthFileExists>().toEqualTypeOf<(grokHome: string) => Promise<boolean>>();
    expectTypeOf<typeof GrokMainPaths.isGrokTranscriptPath>().toEqualTypeOf<typeof GrokPaths.isGrokTranscriptPath>();
    expectTypeOf<typeof GrokIds.newGrokSessionId>().toEqualTypeOf<(now?: number, random?: (n: number) => Uint8Array) => string>();
    expectTypeOf<typeof GrokMutex.withHome>().toEqualTypeOf<<T>(configDir: string | null, fn: () => T | Promise<T>) => Promise<T>>();
    expectTypeOf<GrokMutex.HomeMutex['held']>().toEqualTypeOf<(configDir: string | null) => boolean>();

    expectTypeOf<AcpTypes.JsonRpcId>().toEqualTypeOf<number | string>();
    expectTypeOf<Acp.AcpProcessOptions>().toEqualTypeOf<{
      binary: string; args: string[]; cwd: string; env: Record<string, string>;
      name?: string;
      onNotification?: (method: string, params: unknown) => void;
      onRequest?: (method: string, id: AcpTypes.JsonRpcId, params: unknown) => 'handled' | 'unhandled';
      onStderr?: (text: string) => void;
      onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
      registry?: Proc.CliRegistrar;
      sessionMeta?: 'grok' | 'plain'; refusal?: (method: string, params: unknown) => string | undefined }>();
    type A = Acp.AcpProcess;
    expectTypeOf<typeof Acp.AcpProcess.spawn>().toEqualTypeOf<(o: Acp.AcpProcessOptions) => A>();
    expectTypeOf<A['request']>().toEqualTypeOf<<T = unknown>(method: string, params?: object, timeoutMs?: number) => Promise<T>>();
    expectTypeOf<A['notify']>().toEqualTypeOf<(method: string, params?: object) => boolean>();
    expectTypeOf<A['respond']>().toEqualTypeOf<(id: AcpTypes.JsonRpcId, result: unknown) => boolean>();
    expectTypeOf<A['respondError']>().toEqualTypeOf<(id: AcpTypes.JsonRpcId, code: number, message: string, data?: unknown) => boolean>();
    expectTypeOf<A['pendingIncoming']>().toEqualTypeOf<() => { id: AcpTypes.JsonRpcId; method: string }[]>();
    expectTypeOf<A['stop']>().toEqualTypeOf<(o?: { graceMs?: number }) => Promise<{ code: number | null; signal: NodeJS.Signals | null }>>();
    expectTypeOf<A['waitForExit']>().toEqualTypeOf<(timeoutMs?: number) => Promise<{ code: number | null; signal: NodeJS.Signals | null }>>();
    expectTypeOf<Acp.AcpRequestError['kind']>().toEqualTypeOf<'error' | 'timeout' | 'exit' | 'not_sent'>();
    expectTypeOf<typeof Acp.acpRefusal>().toEqualTypeOf<(method: string, params: unknown, sessionMeta?: 'grok' | 'plain') => string | undefined>();

    expectTypeOf<typeof GrokWire.decodeCheckSubscription>().toEqualTypeOf<(raw: unknown) => GrokWire.GrokSubscription | undefined>();
    expectTypeOf<typeof GrokWire.decodeAuthInfo>().toEqualTypeOf<(raw: unknown) => GrokWire.GrokAuthInfo | undefined>();
    expectTypeOf<typeof GrokWire.decodeBilling>().toEqualTypeOf<(raw: unknown) => GrokWire.GrokBillingInfo | undefined>();
    expectTypeOf<typeof GrokWire.decodeSessionsChanged>().toEqualTypeOf<(raw: unknown) => GrokWire.GrokSessionsChanged>();
    expectTypeOf<typeof GrokWire.xaiUpdateOf>().toEqualTypeOf<(params: unknown) => GrokWire.XaiUpdate | undefined>();
  });
});

describe('ARCHITECTURE §5.4c GrokDriver', () => {
  it('matches', () => {
    expectTypeOf<GrokDriverMod.GrokDriverOptions>().toEqualTypeOf<{
      binary: string; configDir: string | null; home: string; baseEnv: Record<string, string | undefined>; accountId: string;
      mode: 'new' | 'resume'; sessionId: string; grokCwd: string; transcriptWritten?: boolean;
      permissionMode: PermissionMode; allowBypass: boolean; model?: string; effort?: EffortLevel | null;
      transcript: () => Reducer.TranscriptState; segmentIndex: () => number;
      onEvent: (e: AgentEvent) => void; onExit?: (e: AgentExit) => void;
      registry?: Proc.CliRegistrar; mutex?: GrokMutex.HomeMutex; now?: () => number; billingIntervalMs?: number;
    }>();
    expectTypeOf<AgentExit>().toEqualTypeOf<{ code: number | null; signal: NodeJS.Signals | null; exitedCleanly: boolean; crashText: string }>();
    // The turn's first answer, once per turn (§5.8 Auth): SessionManager's apiAnswered, which another session's lost sign-in resets.
    expectTypeOf<Extract<AgentEvent, { type: 'answered' }>>().toEqualTypeOf<{ type: 'answered' }>();
    expectTypeOf<GrokDriverMod.GrokDriver>().toExtend<AgentDriver>();
    type D = GrokDriverMod.GrokDriver;
    expectTypeOf<D['start']>().toEqualTypeOf<() => Promise<void>>();
    expectTypeOf<D['transcriptPath']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<D['inheritedPermissionMode']>().toEqualTypeOf<{ mode: PermissionMode; source: 'user' | 'project' } | undefined>();
    expectTypeOf<GrokDriverMod.GrokStartError['kind']>().toEqualTypeOf<
      'signed_out' | 'protocol' | 'session_missing' | 'path_moved' | 'inherited_bypass' | 'spawn' | 'stopped' | 'failed'>();
    expectTypeOf<typeof GrokDriverMod.grokYoloFor>().toEqualTypeOf<(mode: PermissionMode, allowBypass: boolean) => boolean>();
    expectTypeOf<typeof GrokDriverMod.grokConfigOverlay>().toEqualTypeOf<(model: string | undefined, effort: EffortLevel | null | undefined) => string | undefined>();
    expectTypeOf<GrokDriverMod.InheritedSettingsMode>().toEqualTypeOf<{ mode: string; file: string; scope: 'user' | 'project'; level?: number }>();
    expectTypeOf<typeof GrokDriverMod.readInheritedPermissionModes>().toEqualTypeOf<
      (home: string, cwd: string, grokHomes?: readonly string[]) => Promise<GrokDriverMod.InheritedSettingsMode[]>>();
    expectTypeOf<typeof GrokDriverMod.inheritedModeVerdict>().toEqualTypeOf<
      (found: readonly GrokDriverMod.InheritedSettingsMode[], yolo: boolean, allowBypass?: boolean) => { refuse?: string; inherited?: { mode: PermissionMode; source: 'user' | 'project' } }>();
  });
});

describe('ARCHITECTURE §5.5b Grok probe / §5.6 GrokLoginRunner / §5.7 weekly credits', () => {
  it('matches', () => {
    expectTypeOf<GrokProbe.GrokProbeResult>().toEqualTypeOf<{
      ok: boolean; durationMs: number; error?: string;
      account?: { email?: string; organization?: string; subscriptionType?: string; apiProvider?: string };
      models?: ModelEntry[]; commands?: SlashCommandInfo[]; usage?: GetUsageResponse; snapshot?: UsageSnapshot;
      provider: 'grok'; status?: 'ready' | 'needs_signin' | 'error'; statusDetail?: string; signedIn: boolean; identity?: AccountIdentity;
      planLabel?: string; kind?: Account['kind']; cliVersion?: string }>();
    expectTypeOf<GrokProbe.GrokProbeOptions>().toEqualTypeOf<{
      binary: string; configDir: string | null; baseEnv: Env; home: string; cwd: string; accountId?: string; timeoutMs?: number;
      tracker?: Probe.ProbeTracker; mutex?: GrokMutex.HomeMutex; now?: () => number }>();
    expectTypeOf<typeof GrokProbe.probeGrokAccount>().toEqualTypeOf<(o: GrokProbe.GrokProbeOptions) => Promise<GrokProbe.GrokProbeResult>>();
    expectTypeOf<typeof GrokProbe.grokModelsFromState>().toEqualTypeOf<(state: unknown) => AccountModel[] | undefined>();
    expectTypeOf<typeof GrokProbe.grokCommandsFromList>().toEqualTypeOf<(commands: unknown) => SlashCommandInfo[] | undefined>();

    type G = GrokLogin.GrokLoginRunner;
    expectTypeOf<G>().toExtend<EventEmitter>();
    expectTypeOf<ConstructorParameters<typeof GrokLogin.GrokLoginRunner>>().toEqualTypeOf<[o: GrokLogin.GrokLoginRunnerOptions]>();
    expectTypeOf<GrokLogin.GrokLoginRunnerOptions>().toEqualTypeOf<{
      binary: () => string; baseEnv: () => Env; home: string; cwd: string; spawn?: Terminal.PtySpawn; mutex?: GrokMutex.HomeMutex; timeoutMs?: number }>();
    expectTypeOf<G['start']>().toEqualTypeOf<(o: { configDir: string | null }) => LoginAttemptInfo>();
    expectTypeOf<G['cancel']>().toEqualTypeOf<(attemptId: string) => void>();
    expectTypeOf<G['get']>().toEqualTypeOf<(attemptId: string) => LoginAttemptInfo | undefined>();
    expectTypeOf<G['urlToOpen']>().toEqualTypeOf<(attemptId: string) => string | undefined>();
    expectTypeOf<G['waitForExit']>().toEqualTypeOf<(attemptId: string) => Promise<void>>();
    expectTypeOf<typeof GrokLogin.parseGrokLoginOutput>().toEqualTypeOf<(text: string) => { url?: string; userCode?: string }>();
    expectTypeOf<typeof GrokLogin.isGrokVerificationUrl>().toEqualTypeOf<(s: string) => boolean>();

    expectTypeOf<GrokUsage.GrokBilling>().toEqualTypeOf<{ creditUsagePercent: number | null; periodType?: string; periodEnd: number | null; subscriptionTier?: string }>();
    expectTypeOf<typeof GrokUsage.windowsFromGrokBilling>().toEqualTypeOf<(raw: unknown) => { billing?: GrokUsage.GrokBilling; windows: UsageWindow[]; error?: string }>();
    expectTypeOf<GrokUsage.GrokTurnSignals>().toEqualTypeOf<
      { rateLimited?: boolean; errorKind?: string; errorText?: string; rpcError?: { code: number; message: string }; endedNormally?: boolean }>();
    expectTypeOf<typeof GrokUsage.GROK_LIMIT_TEXTS>().toEqualTypeOf<readonly string[]>();
    expectTypeOf<typeof GrokUsage.grokLimitCandidate>().toEqualTypeOf<(s: GrokUsage.GrokTurnSignals) => boolean>();
    expectTypeOf<typeof GrokUsage.classifyGrokTurn>().toEqualTypeOf<
      (accountId: string, s: GrokUsage.GrokTurnSignals, b: GrokUsage.GrokBilling | undefined, now: number) => { block?: LimitBlock; transient?: boolean }>();
  });
});

describe('ARCHITECTURE §5.6 accounts', () => {
  it('matches', () => {
    expectTypeOf<Rc.RcHit>().toEqualTypeOf<{ file: string; line: number; aliasName?: string; rawValue: string; configDir: string; literal: string }>();
    expectTypeOf<typeof Rc.parseRcContent>().toEqualTypeOf<(content: string, file: string, home: string) => Rc.RcHit[]>();
    expectTypeOf<typeof Rc.RC_FILES>().toEqualTypeOf<string[]>();

    expectTypeOf<GlobalConfig.GlobalConfigInfo>().toEqualTypeOf<{ path: string; exists: boolean; oauthAccount?: Record<string, unknown>;
      cachedUsageUtilization?: { fetchedAtMs: number; accountUuid?: string; utilization: unknown }; mcpServerNames: string[] }>();
    expectTypeOf<typeof GlobalConfig.readGlobalConfig>().toEqualTypeOf<(configDir: string | null, home: string) => Promise<GlobalConfig.GlobalConfigInfo>>();
    expectTypeOf<typeof GlobalConfig.identityFromOauthAccount>().toEqualTypeOf<(o: Record<string, unknown> | undefined) => AccountIdentity>();
    expectTypeOf<typeof GlobalConfig.readProfileFlags>().toEqualTypeOf<
      (configDir: string | null, home: string) => Promise<Omit<AccountFlags, 'keychainItem'>>>();

    expectTypeOf<typeof AuthStatusMod.runAuthStatus>().toEqualTypeOf<
      (o: { binary: string; configDir: string | null; baseEnv: Env; cwd: string }) => Promise<AuthStatus>>();

    expectTypeOf<typeof Naming.proposeAlias>().toEqualTypeOf<
      (i: { aliasName?: string; configDir: string | null; identity: AccountIdentity }, taken: string[]) => string>();
    expectTypeOf<typeof Naming.planLabel>().toEqualTypeOf<(identity: AccountIdentity) => string | undefined>();
    expectTypeOf<typeof Naming.accountKind>().toEqualTypeOf<(identity: AccountIdentity) => Account['kind']>();
    expectTypeOf<typeof Naming.ACCOUNT_PALETTE>().toEqualTypeOf<string[]>();
    expectTypeOf<typeof Naming.slugForDir>().toEqualTypeOf<(alias: string, existing: string[]) => string>();

    expectTypeOf<Scanner.ScanDeps>().toEqualTypeOf<{ home: string; binary: BinaryInfo; baseEnv: Env; keychain: Keychain.KeychainProbe;
      user: string; probeCwd: string; existingAccounts: Account[]; runAuthStatus?: typeof AuthStatusMod.runAuthStatus;
      readFile?: (p: string) => Promise<string | null>;
      gitInfo?: () => Promise<GitInstallInfo>; discoverRepos?: () => Promise<{ repos: RecentRepo[]; reposRoot?: string }>;
      grok?: boolean;   // the stat-only default Grok home candidate (D15), only with a grok found
      copilot?: boolean;   // the lstat-only default Copilot home candidate, only with a copilot found
      codex?: boolean }>();   // the same for Codex
    expectTypeOf<typeof Scanner.GROK_DEFAULT_CANDIDATE_KEY>().toEqualTypeOf<'grok:<default>'>();
    expectTypeOf<typeof Scanner.scanSystem>().toEqualTypeOf<(d: Scanner.ScanDeps) => Promise<ScanResult>>();

    type L = Login.LoginRunner;
    expectTypeOf<L>().toExtend<EventEmitter>();
    expectTypeOf<ConstructorParameters<typeof Login.LoginRunner>>().toEqualTypeOf<
      [o: { binary: () => string; baseEnv: () => Env; loginDir: string; cwd: string; timeoutMs?: number }]>();
    expectTypeOf<L['start']>().toEqualTypeOf<(o: { configDir: string; emailHint?: string; sso?: boolean }) => LoginAttemptInfo>();
    expectTypeOf<L['submitCode']>().toEqualTypeOf<(attemptId: string, code: string) => void>();
    expectTypeOf<L['cancel']>().toEqualTypeOf<(attemptId: string) => void>();
    expectTypeOf<L['get']>().toEqualTypeOf<(attemptId: string) => LoginAttemptInfo | undefined>();

    expectTypeOf<Accounts.AccountsFile>().toEqualTypeOf<{ version: 1; accounts: Account[] }>();
    expectTypeOf<Accounts.AccountPatch>().toEqualTypeOf<{ alias?: string; color?: string; tierWeight?: number }>();
    expectTypeOf<Accounts.BeginLoginOptions>().toEqualTypeOf<{ alias?: string; emailHint?: string; sso?: boolean; reloginAccountId?: AccountId; provider?: 'grok' | 'copilot' | 'codex'; codexDeviceCode?: boolean }>();
    expectTypeOf<typeof Accounts.GROK_ACCOUNTS_FILE>().toEqualTypeOf<'grok-accounts.json'>();
    expectTypeOf<typeof Accounts.COPILOT_ACCOUNTS_FILE>().toEqualTypeOf<'copilot-accounts.json'>();
    expectTypeOf<typeof Accounts.COPILOT_NOT_ENABLED>().toEqualTypeOf<"There's no copilot CLI to run">();
    expectTypeOf<typeof Accounts.COPILOT_NO_CODE_TO_PASTE>().toEqualTypeOf<'Copilot sign-in has no code to paste'>();
    expectTypeOf<Accounts.AccountServiceOptions>().toEqualTypeOf<{
      store: Store.JsonStore<Accounts.AccountsFile>;
      grokStore?: Store.JsonStore<Accounts.AccountsFile>;   // <userData>/grok-accounts.json (§2e); default: beside `store`
      copilotStore?: Store.JsonStore<Accounts.AccountsFile>;   // <userData>/copilot-accounts.json; default: beside `store`
      codexStore?: Store.JsonStore<Accounts.AccountsFile>;     // <userData>/codex-accounts.json; default: beside `store`
      home: string; user: string; probeCwd: string;
      binary: () => BinaryInfo; baseEnv: () => Env; settings: () => AppSettings;
      keychain: Keychain.KeychainProbe; login: Login.LoginRunner; openExternal: (url: string) => Promise<void>;
      updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
      activity?: Activity.ActivityLog;
      gitInfo?: () => Promise<GitInstallInfo>; discoverRepos?: () => Promise<{ repos: RecentRepo[]; reposRoot?: string }>;
      scan?: typeof Scanner.scanSystem; runAuthStatus?: typeof AuthStatusMod.runAuthStatus; probe?: typeof Probe.probeAccount;
      listMcpServers?: typeof Mcp.listMcpServers;
      shellAliases?: { preview: typeof ShellAlias.previewShellAlias; install: typeof ShellAlias.installShellAlias; rename: typeof ShellAlias.renameShellAlias };
      now?: () => number; newId?: () => string;
      // Grok (§5.6): undefined grokBinary = no grok resolved at all; `path: ''` = none found
      grokBinary?: () => BinaryInfo | undefined; grokLogin?: GrokLogin.GrokLoginRunner; grokProbe?: typeof GrokProbe.probeGrokAccount;
      homeMutex?: GrokMutex.HomeMutex; homeBusy?: (a: Account) => boolean;   // a Grok engine runs or starts in the home: no probe (D14)
      onGrokProbe?: (accountId: AccountId, result: GrokProbe.GrokProbeResult) => void;
      // Copilot: no probe. undefined copilotBinary = none resolved at all; `path: ''` = none found
      copilotBinary?: () => BinaryInfo | undefined; copilotLogin?: CopilotLogin.CopilotLoginRunner;
      codexBinary?: () => BinaryInfo | undefined; codexLogin?: CodexLogin.CodexLoginRunner;
      codexProbe?: (o: { binary: string; configDir: string | null; accountId?: string }) => Promise<CodexProbe.CodexProbeResult>;
      onCodexProbe?: (accountId: AccountId, result: Probe.ProbeResult) => void }>();
    type A = Accounts.AccountService;
    expectTypeOf<A>().toExtend<EventEmitter>();
    expectTypeOf<ConstructorParameters<typeof Accounts.AccountService>>().toEqualTypeOf<[o: Accounts.AccountServiceOptions]>();
    expectTypeOf<A['load']>().toEqualTypeOf<() => Promise<void>>();
    expectTypeOf<A['list']>().toEqualTypeOf<() => Account[]>();
    expectTypeOf<A['get']>().toEqualTypeOf<(id: AccountId) => Account | undefined>();
    expectTypeOf<A['findByConfigDir']>().toEqualTypeOf<(configDir: string | null, provider?: AgentProvider) => Account | undefined>();
    expectTypeOf<A['scan']>().toEqualTypeOf<MuxApi['setup']['scan']>();
    expectTypeOf<A['importCandidates']>().toEqualTypeOf<MuxApi['setup']['importCandidates']>();
    expectTypeOf<A['update']>().toEqualTypeOf<(id: AccountId, patch: Accounts.AccountPatch) => Promise<Account>>();
    expectTypeOf<A['refresh']>().toEqualTypeOf<MuxApi['accounts']['refresh']>();
    expectTypeOf<A['applyProbeResult']>().toEqualTypeOf<(id: AccountId, result: Probe.ProbeResult) => void>();
    expectTypeOf<A['forget']>().toEqualTypeOf<MuxApi['accounts']['forget']>();
    expectTypeOf<A['removeAppOwned']>().toEqualTypeOf<MuxApi['accounts']['removeAppOwned']>();
    expectTypeOf<A['beginLogin']>().toEqualTypeOf<(opts: Accounts.BeginLoginOptions) => Promise<LoginAttemptInfo>>();
    expectTypeOf<A['openLoginUrl']>().toEqualTypeOf<MuxApi['accounts']['openLoginUrl']>();
    expectTypeOf<A['submitLoginCode']>().toEqualTypeOf<MuxApi['accounts']['submitLoginCode']>();
    expectTypeOf<A['cancelLogin']>().toEqualTypeOf<MuxApi['accounts']['cancelLogin']>();
    expectTypeOf<A['setDefault']>().toEqualTypeOf<MuxApi['accounts']['setDefault']>();
    expectTypeOf<A['previewShellAlias']>().toEqualTypeOf<MuxApi['accounts']['previewShellAlias']>();
    expectTypeOf<A['installShellAlias']>().toEqualTypeOf<MuxApi['accounts']['installShellAlias']>();
    expectTypeOf<A['mcpServers']>().toEqualTypeOf<MuxApi['accounts']['mcpServers']>();
    expectTypeOf<A['confirmNaming']>().toEqualTypeOf<MuxApi['accounts']['confirmNaming']>();
    expectTypeOf<A['flush']>().toEqualTypeOf<() => Promise<void>>();
    expectTypeOf<A['dispose']>().toEqualTypeOf<() => Promise<void>>();
  });
});

describe("ARCHITECTURE §2, §2b, §5.6 the sign-in's end and a lost sign-in's note (TF 1.6, CLI 2.1.318+)", () => {
  it('matches', () => {
    // What the SDK says a result carries (0.3.319+): an ISO instant, absent when no date is known.
    expectTypeOf<SDKResultSuccess['credential_expires_at']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<SDKResultError['credential_expires_at']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Account['signInEndsAt']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<AuthStatus['loginExpiresAt']>().toEqualTypeOf<number | null | undefined>();
    expectTypeOf<typeof SharedAccounts.signInEndFromCli>().toEqualTypeOf<(v: unknown) => number | undefined>();
    expectTypeOf<typeof SharedAccounts.signInEndsSoon>().toEqualTypeOf<(a: Pick<Account, 'signInEndsAt'>, now: number) => boolean>();
    expectTypeOf<typeof SharedAccounts.signInEndInfo>().toEqualTypeOf<
      (a: Pick<Account, 'signInEndsAt' | 'status'>, now?: number, o?: Format.UsageFormatOptions) => SharedAccounts.SignInEndInfo | undefined>();
    expectTypeOf<SharedAccounts.SignInEndInfo>().toEqualTypeOf<{ label: string; detail: string; tone: 'neutral' | 'warning' }>();
    expectTypeOf<typeof SharedAccounts.authFailureNoteText>().toEqualTypeOf<(text: string) => string>();
    expectTypeOf<Accounts.AccountService['noteSignInEnd']>().toEqualTypeOf<(id: AccountId, endsAt: number) => void>();
  });
});

/** The initialize keys probe.ts reads (modelsFromList, commandsFromList, the account); checked against the SDK in '§4b protocol (v2 additions)'. */
type INIT_MODEL_KEYS = readonly ['value', 'resolvedModel', 'displayName', 'description', 'supportsEffort', 'supportedEffortLevels', 'supportsAdaptiveThinking'];
type INIT_ACCOUNT_KEYS = readonly ['email', 'organization', 'subscriptionType', 'apiProvider'];
type INIT_COMMAND_KEYS = readonly ['name', 'description', 'argumentHint', 'aliases'];

// Exact strings the SDK ships (TF 4.2; unchanged from 0.3.273 through the pinned 0.3.322). `satisfies` fails the typecheck if they differ
// from sdk.d.ts.
const SDK_PREFIXES = [
  "You've hit your", "You've reached your", "You're out of usage credits", 'Your org is out of usage · add funds to continue',
  'Your org is out of usage · contact your admin', "Your seat type doesn't include usage credits", "Your seat type doesn't include usage",
  'Your usage allocation has been disabled by your admin', "Your group's usage limit is set to $0", 'Fable 5 requires usage credits',
  "You're out of extra usage", "Your seat type doesn't include extra usage",
] as const satisfies typeof SdkUsageLimitPrefixes;

describe('ARCHITECTURE §5.7 usage', () => {
  it('matches', () => {
    expect(USAGE_LIMIT_ERROR_PREFIXES).toEqual([...SDK_PREFIXES]);
    expectTypeOf<typeof Classify.USAGE_LIMIT_ERROR_PREFIXES>().toEqualTypeOf<string[]>();
    expectTypeOf<typeof Classify.windowsFromGetUsage>().toEqualTypeOf<(r: GetUsageResponse) => UsageWindow[]>();
    expectTypeOf<typeof Classify.windowsFromRateLimitInfo>().toEqualTypeOf<(info: any) => UsageWindow[]>();
    expectTypeOf<typeof Classify.classifyRateLimitEvent>().toEqualTypeOf<(accountId: string, info: any, now: number) =>
      { windows: UsageWindow[]; block?: LimitBlock; warning?: LimitWarning; billingViaOverage?: boolean }>();
    expectTypeOf<typeof Classify.classifyResultFrame>().toEqualTypeOf<(accountId: string, frame: any, now: number, lastEventBlock?: LimitBlock) =>
      { block?: LimitBlock; transient?: boolean }>();
    expectTypeOf<typeof Classify.classifyTranscriptRecord>().toEqualTypeOf<(accountId: string, record: any, now: number) => { block?: LimitBlock }>();
    expectTypeOf<typeof Classify.parseIsoToMs>().toEqualTypeOf<(s: string | null | undefined) => number | null>();

    expectTypeOf<typeof Rank.rankAccounts>().toEqualTypeOf<(i: { accounts: Account[]; states: AccountUsageState[]; currentAccountId: string;
      sessionModel?: string; now: number; allowedAccountIds?: string[]; grokSessions?: boolean; copilotSessions?: boolean; codexSessions?: boolean }) => RankedCandidate[]>();
    expectTypeOf<RankedCandidate['summaryOnly']>().toEqualTypeOf<true | undefined>();
    expectTypeOf<typeof Rank.blockAppliesToModel>().toEqualTypeOf<(block: LimitBlock, sessionModel?: string) => boolean>();
    expectTypeOf<typeof Rank.activeBlockFor>().toEqualTypeOf<
      (states: readonly AccountUsageState[], accountId: string, sessionModel: string | undefined, now: number) => LimitBlock | undefined>();
    expectTypeOf<typeof Rank.modelOffered>().toEqualTypeOf<(account: Pick<Account, 'models'>, model: string | undefined) => boolean | null>();

    expectTypeOf<typeof Format.formatResetsIn>().toEqualTypeOf<(resetsAt: number | null, now: number) => string>();
    expectTypeOf<typeof Format.formatAge>().toEqualTypeOf<(ms: number) => string>();
    expectTypeOf<typeof Format.usageBand>().toEqualTypeOf<(pct: number | null) => 'none' | 'ok' | 'warn' | 'high' | 'critical'>();

    type U = Usage.UsageMonitor;
    expectTypeOf<U>().toExtend<EventEmitter>();
    expectTypeOf<ConstructorParameters<typeof Usage.UsageMonitor>>().toEqualTypeOf<[o: {
      accounts: () => Account[]; probe: (a: Account) => Promise<Probe.ProbeResult>; readCached: (a: Account) => Promise<UsageSnapshot | undefined>;
      settings: () => AppSettings; now?: () => number; setTimer?: typeof setTimeout;
      grokProbes?: () => boolean; codexProbes?: () => boolean; homeBusy?: (a: Account) => boolean }]>();   // Grok usage (§5.7, D14)
    expectTypeOf<U['start']>().toEqualTypeOf<() => void>();
    expectTypeOf<U['stop']>().toEqualTypeOf<() => void>();
    expectTypeOf<U['getAll']>().toEqualTypeOf<() => AccountUsageState[]>();
    expectTypeOf<U['refresh']>().toEqualTypeOf<(accountId?: string) => Promise<AccountUsageState[]>>();
    expectTypeOf<U['ingestRateLimitEvent']>().toEqualTypeOf<(accountId: string, info: any) => void>();
    expectTypeOf<U['ingestBlock']>().toEqualTypeOf<(block: LimitBlock) => void>();
    expectTypeOf<U['markActive']>().toEqualTypeOf<(accountId: string, active: boolean) => void>();
    expectTypeOf<U['boostCandidates']>().toEqualTypeOf<(accountIds: string[]) => void>();
    expectTypeOf<U['ingestLiveWindows']>().toEqualTypeOf<(accountId: string, windows: UsageWindow[], o?: { subscriptionType?: string }) => void>();
    expectTypeOf<U['ingestProbeResult']>().toEqualTypeOf<(accountId: string, result: Probe.ProbeResult) => void>();
    expectTypeOf<typeof Usage.GROK_MIN_POLL_MS>().toEqualTypeOf<number>();
  });
});

describe('ARCHITECTURE §5.8 sessions', () => {
  it('matches', () => {
    expectTypeOf<typeof Jsonl.readJsonlRecords>().toEqualTypeOf<(path: string, o?: { limitBytes?: number }) => Promise<any[]>>();
    expectTypeOf<typeof Jsonl.readHeadTail>().toEqualTypeOf<(path: string, headLines: number, tailBytes: number) => Promise<{ head: any[]; tail: any[] }>>();
    expectTypeOf<typeof Jsonl.extractTitle>().toEqualTypeOf<(head: any[], tail: any[]) => string>();
    expectTypeOf<typeof Jsonl.projectSlug>().toEqualTypeOf<(realPath: string) => string>();

    expectTypeOf<ConstructorParameters<typeof Index.TranscriptIndex>>().toEqualTypeOf<[o: { home: string; accounts: () => Account[] }]>();
    expectTypeOf<Index.TranscriptIndex['scanProject']>().toEqualTypeOf<(projectPath: string) => Promise<DiscoveredSession[]>>();
    expectTypeOf<Index.TranscriptIndex['findLiveHolders']>().toEqualTypeOf<(sessionId: string) => Promise<{ configDir: string | null; pid: number }[]>>();
    // §5.8c: the ONE correct profile enumeration, and the whole-disk scan the storage census needs.
    expectTypeOf<Index.TranscriptIndex['profileRoots']>().toEqualTypeOf<() => Index.Profile[]>();
    expectTypeOf<Index.Profile>().toEqualTypeOf<{ configDir: string | null; accountId: string; dir: string }>();
    expectTypeOf<Index.TranscriptIndex['scanAll']>().toEqualTypeOf<
      (o: { keep(sessionId: string, file: string): boolean; limit?: number }) =>
        Promise<{ sessions: DiscoveredSession[]; onDisk: number; truncated: boolean; unreadable: { path: string; reason: string }[] }>>();

    expectTypeOf<Conversations.ProjectsFile>().toEqualTypeOf<{ version: 1; projects: Project[] }>();
    expectTypeOf<Conversations.ConversationsFile>().toEqualTypeOf<{ version: 1; conversations: Conversation[] }>();
    expectTypeOf<Conversations.ProjectPatch>().toEqualTypeOf<ProjectPatch>();
    expectTypeOf<Conversations.ConversationPatch>().toEqualTypeOf<
      Partial<Pick<Conversation, 'title' | 'model' | 'permissionMode' | 'archived' | 'archivedAt' | 'initialAccountId' | 'worktree' | 'effort' | 'ultracode' | 'chrome' | 'browserProfileId' | 'computer' | 'agentSettings'>>>();
    expectTypeOf<Conversations.NewConversationInput>().toEqualTypeOf<{ projectId: string; cwd?: string; title?: string;
      model?: string; permissionMode: PermissionMode; origin: Conversation['origin']; initialAccountId?: AccountId; worktree?: WorktreeInfo;
      effort?: EffortLevel | null; ultracode?: boolean; chrome?: boolean; browserProfileId?: string; computer?: boolean; routineId?: string;
      agentSettings?: { grok?: { model?: string; effort?: EffortLevel | null }; copilot?: { model?: string; effort?: EffortLevel | null }; codex?: { model?: string; effort?: EffortLevel | null } } }>();
    expectTypeOf<Conversations.NewSegmentInput>().toEqualTypeOf<Omit<Segment, 'id' | 'index'>>();
    expectTypeOf<Conversations.ConversationStoreOptions>().toEqualTypeOf<{ dir: string; debounceMs?: number; now?: () => number; newId?: () => string;
      realpath?: (p: string) => Promise<string> }>();
    type C = Conversations.ConversationStore;
    expectTypeOf<C>().toExtend<EventEmitter>();
    expectTypeOf<ConstructorParameters<typeof Conversations.ConversationStore>>().toEqualTypeOf<[o: Conversations.ConversationStoreOptions]>();
    expectTypeOf<C['load']>().toEqualTypeOf<() => Promise<void>>();
    expectTypeOf<C['flush']>().toEqualTypeOf<() => Promise<void>>();
    expectTypeOf<C['listProjects']>().toEqualTypeOf<() => Project[]>();
    expectTypeOf<C['getProject']>().toEqualTypeOf<(id: string) => Project | undefined>();
    expectTypeOf<C['findProjectByPath']>().toEqualTypeOf<(realPath: string) => Project | undefined>();
    expectTypeOf<C['addProject']>().toEqualTypeOf<(path: string) => Promise<Project>>();
    expectTypeOf<C['updateProject']>().toEqualTypeOf<(id: string, patch: Conversations.ProjectPatch) => Project>();
    expectTypeOf<C['removeProject']>().toEqualTypeOf<(id: string) => void>();
    expectTypeOf<C['listConversations']>().toEqualTypeOf<(projectId: string, o?: { includeArchived?: boolean }) => Conversation[]>();
    expectTypeOf<C['listAllConversations']>().toEqualTypeOf<(o?: { includeArchived?: boolean }) => Conversation[]>();
    expectTypeOf<C['getConversation']>().toEqualTypeOf<(id: string) => Conversation | undefined>();
    expectTypeOf<C['createConversation']>().toEqualTypeOf<(input: Conversations.NewConversationInput) => Conversation>();
    // §5.17: the startup backfill tags the sessions routine runs started before Conversation.routineId existed.
    expectTypeOf<C['tagRoutineRuns']>().toEqualTypeOf<(pairs: ReadonlyArray<{ conversationId: string; routineId: string }>) => number>();
    expectTypeOf<C['updateConversation']>().toEqualTypeOf<(id: string, patch: Conversations.ConversationPatch) => Conversation>();
    expectTypeOf<C['renameConversation']>().toEqualTypeOf<(id: string, title: string) => Conversation>();
    expectTypeOf<C['archiveConversation']>().toEqualTypeOf<(id: string) => Conversation>();
    expectTypeOf<C['unarchiveConversation']>().toEqualTypeOf<(id: string) => Conversation>();
    expectTypeOf<C['listArchivedConversations']>().toEqualTypeOf<() => Conversation[]>();
    expectTypeOf<C['removeConversation']>().toEqualTypeOf<(id: string) => void>();
    expectTypeOf<C['findBySessionId']>().toEqualTypeOf<(claudeSessionId: string) => { conversation: Conversation; segment: Segment } | undefined>();
    expectTypeOf<C['appendSegment']>().toEqualTypeOf<(conversationId: string, segment: Conversations.NewSegmentInput) => Segment>();
    expectTypeOf<C['updateSegment']>().toEqualTypeOf<(conversationId: string, segmentId: string, patch: Partial<Conversations.NewSegmentInput>) => Segment>();
    expectTypeOf<C['endSegment']>().toEqualTypeOf<(conversationId: string, segmentId: string, reason: SegmentEndReason, at?: number) => Segment>();
    expectTypeOf<C['latestSegment']>().toEqualTypeOf<(conversationId: string) => Segment | undefined>();
    expectTypeOf<C['currentAccountId']>().toEqualTypeOf<(conversationId: string) => AccountId | undefined>();

    expectTypeOf<typeof ConfigDiff.diffProfiles>().toEqualTypeOf<
      (a: { configDir: string | null }, b: { configDir: string | null }, home: string) => Promise<string[]>>();

    expectTypeOf<Lock.LiveLock['acquire']>().toEqualTypeOf<(sessionId: string, owner: string) => boolean>();
    expectTypeOf<Lock.LiveLock['release']>().toEqualTypeOf<(sessionId: string, owner: string) => void>();
    expectTypeOf<Lock.LiveLock['holder']>().toEqualTypeOf<(sessionId: string) => string | undefined>();

    type M = Sessions.SessionManager;
    type Open = OpenConversationResult;
    expectTypeOf<M>().toExtend<EventEmitter>();
    expectTypeOf<Sessions.PermissionDecision>().toEqualTypeOf<Parameters<MuxApi['conversations']['respondPermission']>[2]>();
    expectTypeOf<Sessions.SessionManagerOptions>().toEqualTypeOf<{
      store: Conversations.ConversationStore; accounts: () => Account[]; binary: () => BinaryInfo; baseEnv: () => Env;
      usage: Usage.UsageMonitor; index: Index.TranscriptIndex; home: string; copilotSessionsRoot: string; codexSessionsRoot: string;
      git: Git.GitService; activity: Activity.ActivityLog; settings: () => AppSettings;
      now?: () => number; newId?: () => string;
      mcpServers?: (account: Account, cwd: string) => Promise<McpServerInfo[]>;
      regenerate?: typeof Handoff.regenerateWithClaude;
      onInitialize?: (accountId: string, init: InitializeResponse) => void;
      projectCommands?: (account: Account, cwd: string) => Promise<SlashCommandInfo[] | undefined>;
      toolImages?: Reducer.ToolImageSink;
      forgetToolImages?: (paths: readonly string[]) => Promise<unknown>;
      browser?: Sessions.SessionBrowserHost;
      computer?: Sessions.SessionComputerHost;
      cliRegistry?: Pick<CliReg.CliRegistry, 'record' | 'forget' | 'reapLeftover'>;
      grokBinary?: () => BinaryInfo | undefined;
      copilotBinary?: () => BinaryInfo | undefined;
      codexBinary?: () => BinaryInfo | undefined }>();
    expectTypeOf<Sessions.SessionBrowserHost>().toEqualTypeOf<{
      hasProfile(profileId: string): boolean;
      tools(): McpServer.McpTool[];
      instructions: string;
      version: string;
      call(conversationId: string, profileId: string, tool: string, args: Record<string, unknown>, ctx: { uploadRoots: string[] }): Promise<McpServer.McpToolResult>;
      siteFor(conversationId: string, profileId: string, tool: string, args: Record<string, unknown>): string | undefined;
      release(conversationId: string): Promise<void> }>();
    expectTypeOf<ConstructorParameters<typeof Sessions.SessionManager>>().toEqualTypeOf<[o: Sessions.SessionManagerOptions]>();
    expectTypeOf<M['create']>().toEqualTypeOf<(projectId: string, opts: CreateConversationOptions, internal?: { routineId?: string }) => Promise<Conversation>>();
    expectTypeOf<M['open']>().toEqualTypeOf<(conversationId: string, opts?: { limit?: number }) => Promise<Open>>();
    expectTypeOf<M['loadEarlier']>().toEqualTypeOf<(conversationId: string, beforeItemId: string, limit?: number) => Promise<{ items: ChatItem[]; earlier?: EarlierHistory }>>();
    expectTypeOf<M['previewRemoveWorktree']>().toEqualTypeOf<(conversationId: string) => Promise<WorktreeRemovalPreview>>();
    expectTypeOf<RemoveWorktreeOptions>().toEqualTypeOf<{ force?: boolean; expected?: { changedFiles: string[]; ignoredFiles: string[]; ignoredTruncated?: boolean } }>();
    expectTypeOf<M['assertWorktreeRemovable']>().toEqualTypeOf<(conversationId: string, opts?: RemoveWorktreeOptions) => Promise<void>>();
    expectTypeOf<M['assertCanContinueOn']>().toEqualTypeOf<(conversationId: string, toAccountId: string, o: ContinueOnOptions,
      check?: { terminalFork?: boolean }) => { mode: HandoffMode; to: Account; fromId: string | undefined }>();
    expectTypeOf<M['assertTargetSignedIn']>().toEqualTypeOf<(toAccountId: string) => Promise<void>>();
    expectTypeOf<M['send']>().toEqualTypeOf<(conversationId: string, text: string, opts?: SendOptions, internal?: { generated?: boolean }) => Promise<void>>();
    expectTypeOf<M['dequeue']>().toEqualTypeOf<(conversationId: string, messageId?: string) => Promise<string[]>>();
    expectTypeOf<M['interrupt']>().toEqualTypeOf<(conversationId: string, o?: InterruptOptions) => Promise<void>>();
    expectTypeOf<M['stop']>().toEqualTypeOf<(conversationId: string) => Promise<void>>();
    expectTypeOf<M['setModel']>().toEqualTypeOf<(conversationId: string, model: string) => Promise<void>>();
    expectTypeOf<M['listModels']>().toEqualTypeOf<(conversationId: string) => Promise<AccountModel[]>>();
    expectTypeOf<M['setEffort']>().toEqualTypeOf<(conversationId: string, effort: EffortLevel | null) => Promise<void>>();
    expectTypeOf<M['setUltracode']>().toEqualTypeOf<(conversationId: string, on: boolean) => Promise<void>>();
    expectTypeOf<M['setChrome']>().toEqualTypeOf<(conversationId: string, on: boolean) => Promise<void>>();
    expectTypeOf<M['checkChrome']>().toEqualTypeOf<(conversationId: string) => Promise<ChromeSessionState | undefined>>();
    expectTypeOf<M['selectChromeBrowser']>().toEqualTypeOf<(conversationId: string, deviceId: string) => Promise<ChromeSessionState | undefined>>();
    expectTypeOf<M['setBrowserProfile']>().toEqualTypeOf<(conversationId: string, profileId: string | null) => Promise<void>>();
    expectTypeOf<M['releaseBrowser']>().toEqualTypeOf<(conversationId: string) => Promise<void>>();
    expectTypeOf<M['setPermissionMode']>().toEqualTypeOf<(conversationId: string, mode: PermissionMode) => Promise<void>>();
    expectTypeOf<M['respondPermission']>().toEqualTypeOf<(conversationId: string, requestId: string, decision: Sessions.PermissionDecision,
      opts?: Sessions.PermissionAnswerOptions) => Promise<void>>();
    expectTypeOf<Sessions.PermissionAnswerOptions>().toEqualTypeOf<{ owner?: string }>();
    expectTypeOf<M['setComputer']>().toEqualTypeOf<(conversationId: string, on: boolean) => Promise<void>>();
    expectTypeOf<M['setComputerState']>().toEqualTypeOf<(conversationId: string, state: SharedComputer.ComputerSessionState | undefined) => void>();
    expectTypeOf<M['previewSwitch']>().toEqualTypeOf<(conversationId: string, toAccountId: string) => Promise<SwitchPreview>>();
    expectTypeOf<M['handoffPreview']>().toEqualTypeOf<(conversationId: string, toAccountId: string) => Promise<HandoffPreview>>();
    expectTypeOf<M['regenerateHandoffSummary']>().toEqualTypeOf<(conversationId: string, toAccountId: string, o?: { acknowledgeCrossOrg?: boolean }) => Promise<HandoffPackage>>();
    expectTypeOf<M['continueOn']>().toEqualTypeOf<(conversationId: string, toAccountId: string, o: ContinueOnOptions) => Promise<void>>();
    expectTypeOf<M['tasks']>().toEqualTypeOf<(conversationId: string) => Promise<TaskItem[]>>();
    expectTypeOf<M['backgroundTasks']>().toEqualTypeOf<(conversationId: string) => Promise<BackgroundTask[]>>();
    expectTypeOf<M['stopBackgroundTask']>().toEqualTypeOf<(conversationId: string, taskId: string) => Promise<void>>();
    expectTypeOf<M['taskOutput']>().toEqualTypeOf<(conversationId: string, taskId: string) => Promise<TaskOutputResult>>();
    expectTypeOf<M['stopBackgroundAgents']>().toEqualTypeOf<(conversationId: string) => Promise<void>>();
    expectTypeOf<M['agentTranscript']>().toEqualTypeOf<(conversationId: string, opts: { taskId?: string; agentId?: string; runId?: string; limit?: number }) => Promise<ChatItem[]>>();
    expectTypeOf<M['summaries']>().toEqualTypeOf<() => Promise<SessionSummary[]>>();
    expectTypeOf<M['removeWorktree']>().toEqualTypeOf<(conversationId: string, opts?: RemoveWorktreeOptions) => Promise<void>>();
    expectTypeOf<M['scheduleResumeAtReset']>().toEqualTypeOf<(conversationId: string) => void>();
    expectTypeOf<M['cancelScheduledResume']>().toEqualTypeOf<(conversationId: string) => void>();
    expectTypeOf<M['terminalCommand']>().toEqualTypeOf<(conversationId: string) => string>();
    expectTypeOf<M['releaseForTerminal']>().toEqualTypeOf<(conversationId: string) => Promise<void>>();
    expectTypeOf<M['dispose']>().toEqualTypeOf<() => Promise<void>>();
    // additive (implementation, §5.8)
    expectTypeOf<M['lock']>().toEqualTypeOf<Lock.LiveLock>();
    expectTypeOf<M['rename']>().toEqualTypeOf<(conversationId: string, title: string) => Promise<Conversation>>();
    expectTypeOf<M['importDiscovered']>().toEqualTypeOf<(projectId: string, session: DiscoveredSession) => Promise<Conversation>>();
    expectTypeOf<M['remove']>().toEqualTypeOf<(conversationId: string, opts?: RemoveConversationOptions) => Promise<RemoveConversationResult>>();
    expectTypeOf<M['previewRemove']>().toEqualTypeOf<(conversationId: string) => Promise<RemoveConversationPreview>>();
    expectTypeOf<M['liveState']>().toEqualTypeOf<(conversationId: string) => LiveSessionState | undefined>();
    expectTypeOf<M['permissionPending']>().toEqualTypeOf<(conversationId: string, toolUseId: string) => boolean | undefined>();
    expectTypeOf<M['refreshHistory']>().toEqualTypeOf<(conversationId: string) => Promise<void>>();
    // Grok sessions (additive, §5.8 Grok sessions)
    expectTypeOf<M['grokHomeBusy']>().toEqualTypeOf<(account: ProviderTagged & Pick<Account, 'configDir'>) => boolean>();
    expectTypeOf<typeof Sessions.GROK_BINARY_MISSING>().toEqualTypeOf<'The grok CLI was not found on this Mac'>();
    expectTypeOf<typeof Sessions.GROK_CRASH_ALERT>().toEqualTypeOf<'Grok stopped unexpectedly'>();
    expectTypeOf<typeof Sessions.GROK_BYPASS_LEAVE_NOTE>().toEqualTypeOf<'Restarting session to turn off bypass permissions'>();
    expectTypeOf<typeof Sessions.agentTurnFailedText>().toEqualTypeOf<(agent: string, why: string) => string>();
  });
});

describe('ARCHITECTURE §5.9 terminal / §5.10 IPC glue', () => {
  it('matches', () => {
    type T = Terminal.TerminalManager;
    expectTypeOf<T>().toExtend<EventEmitter>();
    expectTypeOf<Terminal.PtyLike>().toEqualTypeOf<{
      readonly pid: number;
      onData(cb: (data: string) => void): { dispose(): void };
      onExit(cb: (e: { exitCode: number; signal?: number }) => void): { dispose(): void };
      write(data: string): void; resize(cols: number, rows: number): void; kill(signal?: string): void }>();
    expectTypeOf<Terminal.PtySpawn>().toEqualTypeOf<
      (file: string, args: string[], o: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> }) => Terminal.PtyLike>();
    expectTypeOf<Terminal.TerminalManagerOptions>().toEqualTypeOf<{
      sessions: Sessions.SessionManager; store: Conversations.ConversationStore; accounts: () => Account[]; binary: () => BinaryInfo; baseEnv: () => Env;
      spawn?: Terminal.PtySpawn;
      settings?: () => AppSettings; lock?: Lock.LiveLock; index?: Pick<Index.TranscriptIndex, 'findLiveHolders'>;
      onBlock?: (block: LimitBlock, o: { terminalId: string; conversationId: string }) => void;
      usage?: { getAll(): AccountUsageState[] };
      now?: () => number; newId?: () => string; killGraceMs?: number; pollMs?: number;
      tombstones?: { perSession?: number; max?: number; ttlMs?: number } }>();
    expectTypeOf<ConstructorParameters<typeof Terminal.TerminalManager>>().toEqualTypeOf<[o: Terminal.TerminalManagerOptions]>();
    expectTypeOf<T['open']>().toEqualTypeOf<(conversationId: string, opts?: TerminalOpenOptions) => Promise<{ terminalId: string }>>();
    expectTypeOf<T['write']>().toEqualTypeOf<(id: string, data: string) => void>();
    expectTypeOf<T['resize']>().toEqualTypeOf<(id: string, cols: number, rows: number, o?: { repaint?: boolean }) => void>();
    expectTypeOf<T['snapshot']>().toEqualTypeOf<(id: string) => Promise<Mirror.TerminalSnapshot | undefined>>();
    expectTypeOf<Terminal.TerminalTombstone>().toEqualTypeOf<{
      terminalId: string; conversationId: string; kind: TerminalKind; exitCode: number | null; snapshot: Mirror.TerminalSnapshot;
      limit?: LimitBlock; exitedAt: number }>();
    expectTypeOf<T['tombstone']>().toEqualTypeOf<(id: string) => Terminal.TerminalTombstone | undefined>();
    expectTypeOf<T['tombstones']>().toEqualTypeOf<(conversationId: string) => Terminal.TerminalTombstone[]>();
    expectTypeOf<T['dropTombstones']>().toEqualTypeOf<(conversationId: string) => void>();
    expectTypeOf<T['pruneTombstones']>().toEqualTypeOf<() => void>();
    expectTypeOf<T['isClosing']>().toEqualTypeOf<(terminalId: string) => boolean>();
    expectTypeOf<Terminal.TerminalInfo['limit']>().toEqualTypeOf<LimitBlock | undefined>();
    expectTypeOf<Mirror.TerminalSnapshot>().toEqualTypeOf<{ snapshot: string; offset: number; cols: number; rows: number }>();
    expectTypeOf<Mirror.TerminalMirror>().toEqualTypeOf<{
      write(data: string): number; readonly offset: number; readonly cols: number; readonly rows: number; readonly backlog: number;
      resize(cols: number, rows: number): void; snapshot(): Promise<Mirror.TerminalSnapshot>; dispose(): void }>();
    expectTypeOf<typeof Mirror.createTerminalMirror>().toEqualTypeOf<(cols: number, rows: number, o?: { scrollback?: number }) => Mirror.TerminalMirror>();
    expectTypeOf<T['close']>().toEqualTypeOf<(id: string) => Promise<void>>();
    expectTypeOf<T['switchAccount']>().toEqualTypeOf<(terminalId: string, toAccountId: string, o?: { acknowledgeCrossOrg?: boolean }) => Promise<{ terminalId: string }>>();
    expectTypeOf<T['dispose']>().toEqualTypeOf<() => Promise<void>>();

    expectTypeOf<Register.IpcMainLike>().toEqualTypeOf<{
      handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown): void; removeHandler(channel: string): void }>();
    expectTypeOf<Register.EventTarget>().toEqualTypeOf<{ send(channel: string, ...args: unknown[]): void; isDestroyed(): boolean }>();
    expectTypeOf<Register.RegisterIpcOptions>().toEqualTypeOf<{ isTrustedSender?: (event: IpcMainInvokeEvent) => boolean }>();
    expectTypeOf<typeof Register.registerIpc>().toEqualTypeOf<
      (ipc: Register.IpcMainLike, handlers: MuxHandlers | ((event: IpcMainInvokeEvent) => MuxHandlers), o?: Register.RegisterIpcOptions) => () => void>();
    expectTypeOf<Register.AudienceTarget>().toEqualTypeOf<{ owner: string; contents: Register.EventTarget }>();
    expectTypeOf<typeof Register.createEventSender>().toEqualTypeOf<
      (targets: () => readonly Register.AudienceTarget[], audience?: (e: MuxEvent) => AudienceMod.Audience) => (e: MuxEvent) => void>();
    // ipc/dispatch.ts: the one router, called by registerIpc and by the remote bridge (REMOTE.md §7).
    expectTypeOf<typeof Dispatch.dispatchChannel>().toEqualTypeOf<(handlers: MuxHandlers, ch: IpcChannel, args: readonly unknown[]) => Promise<unknown>>();
  });
});

describe('ARCHITECTURE §5.8 live agent activity', () => {
  it('matches', () => {
    expectTypeOf<AgentActivityState>().toEqualTypeOf<'tool' | 'thinking' | 'idle' | 'done'>();
    expectTypeOf<AgentToolStatus>().toEqualTypeOf<'running' | 'ok' | 'error' | 'denied'>();
    expectTypeOf<AgentToolCall>().toEqualTypeOf<{ toolUseId: string; tool: string; target: string; status: AgentToolStatus; at: number; endedAt?: number }>();
    expectTypeOf<AgentCurrentTool>().toEqualTypeOf<{
      toolUseId: string; tool: string; target: string; status: AgentToolStatus; at: number; endedAt?: number; text: string; preview?: AgentToolPreview }>();
    expectTypeOf<AgentToolPreview>().toEqualTypeOf<
      | { kind: 'edit'; path: string; hunks: Hunk[]; additions: number; deletions: number; truncated?: true }
      | { kind: 'bash'; command: string; description?: string; output?: string; outputLines?: number; stderr?: true; truncated?: true; test?: TestSummary }
      | { kind: 'read'; path: string; startLine?: number; endLine?: number; totalLines?: number; content?: ReadContent }
      | { kind: 'search'; tool: 'Grep' | 'Glob'; pattern: string; glob?: string; path?: string; mode?: GrepMode; meta?: string; lines?: string[]; truncated?: true }
      | {
        kind: 'web'; url: string; domain: string; secure: boolean; prompt?: string; result?: string; status?: number; redirect?: string; truncated?: true;
        snapshot?: PageSnapshotRef }
      | {
        kind: 'websearch'; query: string; allowedDomains?: string[]; blockedDomains?: string[]; results?: WebSearchHit[]; count?: number; truncated?: true }>();
    // §5.8f monitor enrichments: what main adds to a copy of each view
    expectTypeOf<PageSnapshotState>().toEqualTypeOf<'loading' | 'ready' | 'blocked' | 'failed'>();
    expectTypeOf<PageSnapshotReason>().toEqualTypeOf<
      'off' | 'local' | 'scheme' | 'approval' | 'timeout' | 'not-page' | 'blank' | 'crashed' | 'skipped' | 'error'>();
    expectTypeOf<PageSnapshotRef>().toEqualTypeOf<{
      state: PageSnapshotState; reason?: PageSnapshotReason; id?: string; src?: string; width?: number; height?: number }>();
    expectTypeOf<ReadContent>().toEqualTypeOf<
      | { state: 'lines'; firstLine: number; lines: string[]; totalLines: number; truncated?: true }
      | { state: 'hidden'; reason: 'secret' | 'outside' | 'binary' | 'large' | 'unreadable' }>();
    expectTypeOf<WebSearchHit>().toEqualTypeOf<{ title: string; url: string; domain: string }>();
    expectTypeOf<GrepMode>().toEqualTypeOf<'content' | 'files_with_matches' | 'count'>();
    expectTypeOf<typeof AgentActivityShared.readWindowRange>().toEqualTypeOf<(startLine: number | undefined, totalLines: number) => { first: number; last: number }>();
    expectTypeOf<AgentActivity>().toEqualTypeOf<{
      agentId: string; runId?: string; state: AgentActivityState; current?: AgentCurrentTool; recent: AgentToolCall[]; updatedAt: number;
      testSummary?: TestSummary & { at: number } }>();
    expectTypeOf<TestFramework>().toEqualTypeOf<'vitest' | 'jest' | 'mocha' | 'pytest' | 'go' | 'cargo' | 'node'>();
    expectTypeOf<TestSummary>().toEqualTypeOf<{ framework: TestFramework; passed: number; failed: number; skipped?: number; unit?: 'packages' }>();
    expectTypeOf<typeof AgentActivityShared.createAgentActivityFold>().toEqualTypeOf<(agentId: string, runId?: string) => AgentActivityShared.AgentActivityFold>();
    expectTypeOf<typeof AgentActivityShared.applyAgentRecord>().toEqualTypeOf<
      (f: AgentActivityShared.AgentActivityFold, record: unknown, o?: AgentActivityShared.AgentActivityOptions) => boolean>();
    expectTypeOf<typeof AgentActivityShared.agentActivityView>().toEqualTypeOf<(f: AgentActivityShared.AgentActivityFold, now: number) => AgentActivity>();
    expectTypeOf<AgentActivityShared.AgentActivityOptions>().toEqualTypeOf<{ stringDiff?: StringDiff }>();

    type W = AgentWatch.AgentActivityWatcher;
    expectTypeOf<W>().toExtend<EventEmitter>();
    expectTypeOf<ConstructorParameters<typeof AgentWatch.AgentActivityWatcher>>().toEqualTypeOf<[o: AgentWatch.AgentActivityWatcherOptions]>();
    expectTypeOf<AgentWatch.AgentActivityWatcherOptions>().toEqualTypeOf<{
      transcriptFor(conversationId: string): string | undefined;
      cwdFor?(conversationId: string): string | undefined;
      snapshots?: AgentWatch.PageSnapshotSource;
      approvalPending?(conversationId: string, toolUseId: string): boolean | undefined;
      readWindow?: (r: ReadWin.ReadWindowRequest) => Promise<ReadContent>;
      now?: () => number; throttleMs?: number; seedBytes?: number; seedRecentMs?: number; tickMs?: number; pollMs?: number; stringDiff?: StringDiff;
      prefetchGraceMs?: number }>();
    expectTypeOf<AgentWatch.PageSnapshotSource>().toEqualTypeOf<{
      peek(url: string): PageSnapshotRef | undefined;
      request(url: string): PageSnapshotRef;
      on(event: 'changed', listener: () => void): unknown;
      off(event: 'changed', listener: () => void): unknown }>();
    expectTypeOf<W['refresh']>().toEqualTypeOf<(conversationId?: string) => void>();
    expectTypeOf<W['awaitingApproval']>().toEqualTypeOf<(conversationId: string) => boolean>();
    // §5.8f page snapshots and read windows
    expectTypeOf<ReadWin.ReadWindowRequest>().toEqualTypeOf<{ file: string; root: string; startLine?: number; maxBytes?: number }>();
    expectTypeOf<typeof ReadWin.readWindow>().toEqualTypeOf<(r: ReadWin.ReadWindowRequest) => Promise<ReadContent>>();
    expectTypeOf<PageSnaps.CaptureResult>().toEqualTypeOf<
      | { ok: true; jpeg: Buffer; width: number; height: number }
      | { ok: false; reason: 'local' | 'timeout' | 'not-page' | 'blank' | 'crashed' | 'error' }>();
    expectTypeOf<PageSnaps.PageCapturer>().toEqualTypeOf<{
      capture(url: string, o: { timeoutMs: number; allowLocal: boolean; signal: AbortSignal }): Promise<PageSnaps.CaptureResult>;
      owns(contents: { id: number }): boolean;
      dispose(): void }>();
    type P = PageSnaps.PageSnapshots;
    expectTypeOf<P>().toExtend<EventEmitter>();
    expectTypeOf<P['peek']>().toEqualTypeOf<(url: string) => PageSnapshotRef | undefined>();
    expectTypeOf<P['request']>().toEqualTypeOf<(url: string) => PageSnapshotRef>();
    expectTypeOf<P['image']>().toEqualTypeOf<(id: string) => Buffer | undefined>();
    expectTypeOf<P['clear']>().toEqualTypeOf<() => void>();
    expectTypeOf<P['dispose']>().toEqualTypeOf<() => void>();
    expectTypeOf<P>().toExtend<AgentWatch.PageSnapshotSource>();
    expectTypeOf<typeof PageSnaps.snapshotUrlPolicy>().toEqualTypeOf<(url: string, o: { allowLocal: boolean }) =>
      | { ok: true; key: string; load: string } | { ok: false; reason: 'scheme' | 'local' }>();
    expectTypeOf<typeof PageSnaps.snapshotTestOverride>().toEqualTypeOf<(env: Record<string, string | undefined>, packaged: boolean) => boolean>();
    expectTypeOf<W['watch']>().toEqualTypeOf<(conversationId: string) => Promise<AgentActivity[]>>();
    expectTypeOf<W['unwatch']>().toEqualTypeOf<(conversationId: string) => void>();
    expectTypeOf<W['snapshot']>().toEqualTypeOf<(conversationId: string) => AgentActivity[]>();
    expectTypeOf<W['refs']>().toEqualTypeOf<(conversationId: string) => number>();
    expectTypeOf<W['dispose']>().toEqualTypeOf<() => void>();
  });
});

describe('ARCHITECTURE §5.8 background work (TF 5.8)', () => {
  it('matches', () => {
    expectTypeOf<Background.WorkflowAgentView>().toEqualTypeOf<{
      index: number; label: string; phaseIndex?: number; phaseTitle?: string; agentId?: string; agentType?: string;
      state: 'queued' | 'running' | 'done' | 'error'; cached?: boolean; model?: string; isolation?: 'worktree' | 'remote';
      queuedAt?: number; startedAt?: number; lastProgressAt?: number; tokens?: number; toolCalls?: number; durationMs?: number;
      lastToolName?: string; lastToolSummary?: string; error?: string; attempt?: number }>();
    expectTypeOf<typeof Background.createBackgroundState>().toEqualTypeOf<() => Background.BackgroundState>();
    expectTypeOf<typeof Background.applyBackgroundFrame>().toEqualTypeOf<(state: Background.BackgroundState, frame: unknown, now: number) => boolean>();
    expectTypeOf<typeof Background.applyBackgroundRecord>().toEqualTypeOf<(state: Background.BackgroundState, record: unknown) => boolean>();
    expectTypeOf<typeof Background.applyDiskAgentMeta>().toEqualTypeOf<
      (state: Background.BackgroundState, disk: readonly BackgroundTask[]) => boolean>();
    expectTypeOf<typeof Background.backgroundTasks>().toEqualTypeOf<(state: Background.BackgroundState, o: { parentAlive: boolean }) => BackgroundTask[]>();
    expectTypeOf<typeof Background.backgroundCounts>().toEqualTypeOf<(tasks: readonly BackgroundTask[]) => { running: number; total: number }>();
    expectTypeOf<typeof Background.mergeWorkflowProgressEntries>().toEqualTypeOf<(
      phases: Map<number, Background.WorkflowPhaseView>, agents: Map<string, Background.WorkflowAgentView>, entries: readonly unknown[]) => void>();
    expectTypeOf<typeof Background.settleWorkflowAgents>().toEqualTypeOf<(agents: Background.WorkflowAgentView[]) => void>();
    // 2.1.292: runs, the parent task, the asked effort and why a stop happened (all optional: older CLIs and disk rows lack them)
    expectTypeOf<Background.BgStopReason>().toEqualTypeOf<'time_limit' | 'worker_restart'>();
    expectTypeOf<Pick<BackgroundTask, 'taskRunId' | 'runs' | 'runStartedAt' | 'parentTaskId' | 'effort' | 'stopReason'>>().toEqualTypeOf<{
      taskRunId?: string; runs?: number; runStartedAt?: number; parentTaskId?: string; effort?: EffortLevel; stopReason?: Background.BgStopReason }>();
    expectTypeOf<typeof BackgroundDisk.backgroundDisk>().toEqualTypeOf<(o: BackgroundDisk.BackgroundDiskOptions) => Promise<BackgroundTask[]>>();
    expectTypeOf<typeof BackgroundDisk.mergeBackgroundTasks>().toEqualTypeOf<
      (live: readonly BackgroundTask[], disk: readonly BackgroundTask[]) => BackgroundTask[]>();
  });
});

describe('ARCHITECTURE §5.11 git / §5.12 files / §5.13 repos', () => {
  it('matches', () => {
    expectTypeOf<Git.GitExec>().toEqualTypeOf<(args: string[], o: { cwd: string; input?: string; env: Record<string, string>; maxBuffer?: number; timeoutMs?: number })
      => Promise<{ code: number; stdout: string; stderr: string }>>();
    expectTypeOf<Git.GitServiceOptions>().toEqualTypeOf<{ baseEnv: () => Env; gitBinary?: string; exec?: Git.GitExec; watchDebounceMs?: number;
      maxPatchBytes?: number; watch?: (dir: string, onChange: (relPath: string) => void) => () => void }>();
    type G = Git.GitService;
    expectTypeOf<G>().toExtend<EventEmitter>();
    expectTypeOf<ConstructorParameters<typeof Git.GitService>>().toEqualTypeOf<[o: Git.GitServiceOptions]>();
    expectTypeOf<G['info']>().toEqualTypeOf<() => Promise<GitInstallInfo>>();
    expectTypeOf<G['repoRoot']>().toEqualTypeOf<(cwd: string) => Promise<string | null>>();
    expectTypeOf<G['status']>().toEqualTypeOf<MuxApi['git']['status']>();
    expectTypeOf<G['diff']>().toEqualTypeOf<MuxApi['git']['diff']>();
    expectTypeOf<G['commit']>().toEqualTypeOf<MuxApi['git']['commit']>();
    expectTypeOf<G['branches']>().toEqualTypeOf<MuxApi['git']['branches']>();
    expectTypeOf<G['lastCommit']>().toEqualTypeOf<(cwd: string) => Promise<{ subject: string; at: number } | null>>();
    expectTypeOf<G['listFiles']>().toEqualTypeOf<(cwd: string) => Promise<string[]>>();
    expectTypeOf<G['addWorktree']>().toEqualTypeOf<(o: { repo: string; branch: string; baseBranch?: string; root: string }) => Promise<WorktreeInfo>>();
    expectTypeOf<G['listWorktrees']>().toEqualTypeOf<(repo: string) => Promise<{ path: string; branch?: string; head?: string }[]>>();
    expectTypeOf<G['removeWorktree']>().toEqualTypeOf<(repo: string, worktreePath: string, opts?: { force?: boolean }) => Promise<void>>();
    expectTypeOf<G['clone']>().toEqualTypeOf<(url: string, parentDir: string) => Promise<string>>();
    expectTypeOf<G['watch']>().toEqualTypeOf<(cwd: string) => void>();
    expectTypeOf<G['unwatch']>().toEqualTypeOf<(cwd: string) => void>();
    expectTypeOf<G['dispose']>().toEqualTypeOf<() => void>();

    expectTypeOf<Files.FileServiceOptions>().toEqualTypeOf<{ git: Git.GitService; maxReadBytes?: number; maxWalkEntries?: number; maxEditBytes?: number;
      realpath?: (p: string) => Promise<string>; trash?: (absPath: string) => Promise<void> }>();
    expectTypeOf<ConstructorParameters<typeof Files.FileService>>().toEqualTypeOf<[o: Files.FileServiceOptions]>();
    expectTypeOf<Files.FileService['list']>().toEqualTypeOf<MuxApi['files']['list']>();
    expectTypeOf<Files.FileService['read']>().toEqualTypeOf<MuxApi['files']['read']>();
    expectTypeOf<Files.FileService['search']>().toEqualTypeOf<MuxApi['files']['search']>();
    expectTypeOf<Files.FileService['open']>().toEqualTypeOf<MuxApi['files']['open']>();
    expectTypeOf<Files.FileService['write']>().toEqualTypeOf<MuxApi['files']['write']>();
    expectTypeOf<Files.FileService['create']>().toEqualTypeOf<MuxApi['files']['create']>();
    expectTypeOf<Files.FileService['rename']>().toEqualTypeOf<MuxApi['files']['rename']>();
    expectTypeOf<Files.FileService['remove']>().toEqualTypeOf<MuxApi['files']['remove']>();
    expectTypeOf<Files.FileService['versions']>().toEqualTypeOf<MuxApi['files']['versions']>();
    expectTypeOf<typeof Files.WALK_SKIP_DIRS>().toEqualTypeOf<readonly string[]>();
    expectTypeOf<typeof Files.resolveInside>().toEqualTypeOf<(cwd: string, p: string, realpath?: (p: string) => Promise<string>) => Promise<string>>();
    expectTypeOf<typeof Files.fuzzyScore>().toEqualTypeOf<(query: string, path: string) => number | null>();
    expectTypeOf<typeof Files.languageForPath>().toEqualTypeOf<(path: string) => string | undefined>();

    expectTypeOf<Repos.RecentReposOptions>().toEqualTypeOf<{ roots: () => string[]; git: Git.GitService; maxDepth?: number; limit?: number;
      ttlMs?: number; now?: () => number }>();
    expectTypeOf<ConstructorParameters<typeof Repos.RecentRepos>>().toEqualTypeOf<[o: Repos.RecentReposOptions]>();
    expectTypeOf<Repos.RecentRepos['list']>().toEqualTypeOf<(o?: { refresh?: boolean }) => Promise<RecentRepo[]>>();
    expectTypeOf<Repos.RecentRepos['discover']>().toEqualTypeOf<() => Promise<{ repos: RecentRepo[]; reposRoot?: string }>>();
    expectTypeOf<typeof Repos.defaultReposRoots>().toEqualTypeOf<(home: string, exists: (p: string) => boolean) => string[]>();
  });
});

describe('ARCHITECTURE §5.14 shell alias + MCP / §5.15 activity / §5.16 handoff', () => {
  it('matches', () => {
    type Deps = { home: string; shell?: string; readFile?: (p: string) => Promise<string | null>;
      appendFile?: (p: string, text: string) => Promise<void>; writeFile?: (p: string, text: string) => Promise<void> };
    expectTypeOf<ShellAlias.ShellAliasDeps>().toEqualTypeOf<Deps>();
    expectTypeOf<typeof ShellAlias.APP_ALIAS_MARKER>().toEqualTypeOf<'# added by MuxCode'>();
    expectTypeOf<ShellAlias.ShellKind>().toEqualTypeOf<'zsh' | 'bash' | 'fish'>();
    expectTypeOf<typeof ShellAlias.shellKind>().toEqualTypeOf<(shell: string | undefined) => ShellAlias.ShellKind>();
    expectTypeOf<typeof ShellAlias.rcFileFor>().toEqualTypeOf<(kind: ShellAlias.ShellKind, home: string) => string>();
    expectTypeOf<typeof ShellAlias.aliasLine>().toEqualTypeOf<(o: { aliasName: string; configDir: string; home: string; kind: ShellAlias.ShellKind }) => string>();
    expectTypeOf<typeof ShellAlias.findAliasLines>().toEqualTypeOf<
      (content: string, aliasName: string) => { line: number; text: string; installedByApp: boolean }[]>();
    expectTypeOf<typeof ShellAlias.previewShellAlias>().toEqualTypeOf<(o: { aliasName: string; configDir: string } & Deps) => Promise<ShellAliasPreview>>();
    expectTypeOf<typeof ShellAlias.installShellAlias>().toEqualTypeOf<(o: { aliasName: string; configDir: string } & Deps) => Promise<ShellAliasInfo>>();
    expectTypeOf<typeof ShellAlias.renameShellAlias>().toEqualTypeOf<
      (o: { from: ShellAliasInfo; aliasName: string; configDir: string } & Deps) => Promise<ShellAliasInfo | null>>();

    expectTypeOf<Mcp.McpListOptions>().toEqualTypeOf<{ configDir: string | null; home: string; cwd?: string; readFile?: (p: string) => Promise<string | null> }>();
    expectTypeOf<typeof Mcp.listMcpServers>().toEqualTypeOf<(o: Mcp.McpListOptions) => Promise<McpServerInfo[]>>();
    expectTypeOf<typeof Mcp.mergeLiveMcpStatus>().toEqualTypeOf<(servers: McpServerInfo[], initMcpServers: unknown) => McpServerInfo[]>();

    expectTypeOf<Activity.ActivityFile>().toEqualTypeOf<{ version: 1; entries: ActivityEntry[] }>();
    expectTypeOf<Activity.NewActivityEntry>().toEqualTypeOf<Omit<ActivityEntry, 'id' | 'ts'> & { ts?: number }>();
    expectTypeOf<Activity.ActivityLogOptions>().toEqualTypeOf<{ store: Store.JsonStore<Activity.ActivityFile>; max?: number; now?: () => number; newId?: () => string }>();
    type L = Activity.ActivityLog;
    expectTypeOf<L>().toExtend<EventEmitter>();
    expectTypeOf<ConstructorParameters<typeof Activity.ActivityLog>>().toEqualTypeOf<[o: Activity.ActivityLogOptions]>();
    expectTypeOf<L['load']>().toEqualTypeOf<() => Promise<void>>();
    expectTypeOf<L['add']>().toEqualTypeOf<(entry: Activity.NewActivityEntry) => ActivityEntry>();
    expectTypeOf<L['list']>().toEqualTypeOf<(limit?: number) => ActivityEntry[]>();
    expectTypeOf<L['flush']>().toEqualTypeOf<() => Promise<void>>();

    expectTypeOf<typeof Handoff.SUMMARY_MODE_MIN_TOKENS>().toEqualTypeOf<100_000>();
    expectTypeOf<typeof Handoff.recommendMode>().toEqualTypeOf<(contextTokens: number | undefined) => HandoffMode>();
    expectTypeOf<typeof Handoff.buildHandoffPackage>().toEqualTypeOf<
      (conversation: Conversation, items: ChatItem[], git: GitStatus | undefined, tasks: TaskItem[], now: number) => HandoffPackage>();
    expectTypeOf<typeof Handoff.renderHandoffSummary>().toEqualTypeOf<(pkg: HandoffPackage, message?: string) => string>();
    expectTypeOf<typeof Handoff.transcriptExcerpt>().toEqualTypeOf<(items: ChatItem[], maxChars?: number) => string>();
    expectTypeOf<typeof Handoff.parseSectionsJson>().toEqualTypeOf<(text: string) => HandoffSections | null>();
    expectTypeOf<Handoff.RegenerateOptions>().toEqualTypeOf<{ binary: string; binarySource?: BinaryInfo['source']; binaryBundled?: boolean; account: { configDir: string | null }; baseEnv: Env; cwd: string;
      package: HandoffPackage; excerpt: string; model?: string; timeoutMs?: number; spawn?: typeof Proc.ClaudeProcess.spawn; now?: () => number }>();
    expectTypeOf<typeof Handoff.regenerateWithClaude>().toEqualTypeOf<(o: Handoff.RegenerateOptions) => Promise<HandoffPackage>>();
  });
});

describe('ARCHITECTURE §5.17 routines', () => {
  it('matches', () => {
    expectTypeOf<Routines.RoutinesFile>().toEqualTypeOf<{ version: 1; routines: Routine[]; taggedSince?: number }>();
    expectTypeOf<Routines.RoutineSessions>().toEqualTypeOf<{
      create(projectId: string, opts: CreateConversationOptions, internal: { routineId: string }): Promise<Conversation>;
      send(conversationId: string, text: string): Promise<void>;
      liveState(conversationId: string): LiveSessionState | undefined }>();
    expectTypeOf<Routines.RoutineServiceOptions>().toEqualTypeOf<{
      store: Store.JsonStore<Routines.RoutinesFile>; sessions: Routines.RoutineSessions; accounts: () => Account[]; projects: () => Project[];
      usage: () => AccountUsageState[]; activity?: { add(entry: Activity.NewActivityEntry): unknown }; notifier?: Notifier.SessionNotifier;
      now?: () => number; newId?: () => string; checkEveryMs?: number }>();
    type R = Routines.RoutineService;
    expectTypeOf<R>().toExtend<EventEmitter>();
    expectTypeOf<ConstructorParameters<typeof Routines.RoutineService>>().toEqualTypeOf<[o: Routines.RoutineServiceOptions]>();
    expectTypeOf<R['load']>().toEqualTypeOf<() => Promise<void>>();
    expectTypeOf<R['start']>().toEqualTypeOf<() => void>();
    expectTypeOf<R['stop']>().toEqualTypeOf<() => void>();
    expectTypeOf<R['flush']>().toEqualTypeOf<() => Promise<void>>();
    expectTypeOf<R['list']>().toEqualTypeOf<() => RoutineView[]>();
    expectTypeOf<R['create']>().toEqualTypeOf<(input: RoutineInput) => Promise<RoutineView>>();
    expectTypeOf<R['update']>().toEqualTypeOf<(id: string, patch: Partial<RoutineInput>) => Promise<RoutineView>>();
    expectTypeOf<R['remove']>().toEqualTypeOf<(id: string) => Promise<void>>();
    expectTypeOf<R['runNow']>().toEqualTypeOf<(id: string) => Promise<RoutineRun>>();
    expectTypeOf<R['check']>().toEqualTypeOf<() => Promise<void>>();
    expectTypeOf<R['taggedSince']>().toEqualTypeOf<() => number>();
    expectTypeOf<typeof Routines.ROUTINE_CHECK_MS>().toEqualTypeOf<30_000>();
  });
});

describe('ARCHITECTURE §5.18 prompt history', () => {
  it('matches', () => {
    expectTypeOf<Prompts.PromptHistoryFile>().toEqualTypeOf<{ version: 1; entries: PromptHistoryEntry[] }>();
    expectTypeOf<Prompts.PromptHistoryOptions>().toEqualTypeOf<{ store: Store.JsonStore<Prompts.PromptHistoryFile>; now?: () => number }>();
    type H = Prompts.PromptHistory;
    expectTypeOf<ConstructorParameters<typeof Prompts.PromptHistory>>().toEqualTypeOf<[o: Prompts.PromptHistoryOptions]>();
    expectTypeOf<H['load']>().toEqualTypeOf<() => Promise<void>>();
    expectTypeOf<H['flush']>().toEqualTypeOf<() => Promise<void>>();
    expectTypeOf<H['record']>().toEqualTypeOf<(entry: { projectId: string; conversationId: string; text: unknown; attachments?: unknown }) => void>();
    expectTypeOf<H['list']>().toEqualTypeOf<(projectId: string, conversationId: string) => PromptHistoryEntry[]>();
    expectTypeOf<H['forgetProject']>().toEqualTypeOf<(projectId: string) => void>();
    expectTypeOf<H['forgetConversation']>().toEqualTypeOf<(projectId: string, conversationId: string) => void>();
  });
});

describe('ARCHITECTURE §5.19 agent browser', () => {
  it('matches', () => {
    expectTypeOf<BrowserProfile>().toEqualTypeOf<{ id: string; name: string; color: string; createdAt: number; lastUsedAt?: number; showWindow: boolean }>();
    expectTypeOf<BrowserProfilePatch>().toEqualTypeOf<Partial<Pick<BrowserProfile, 'name' | 'color' | 'showWindow'>>>();
    expectTypeOf<ChromeInstall>().toEqualTypeOf<{ found: boolean; appPath?: string; executablePath?: string; version?: string; tooOld?: boolean }>();
    expectTypeOf<BrowserProfileState>().toEqualTypeOf<'stopped' | 'starting' | 'running' | 'signing_in' | 'error'>();
    expectTypeOf<BrowserProfileStatus>().toEqualTypeOf<{ profileId: string; state: BrowserProfileState; tabs: number; error?: string; windowVisible?: boolean; agentActive?: boolean }>();
    // §5.19a the in-app browser
    expectTypeOf<BrowserSurfaceSize>().toEqualTypeOf<{ width: number; height: number; zoom: number; dpr: number }>();
    expectTypeOf<BrowserViewport>().toEqualTypeOf<{ width: number; height: number }>();
    expectTypeOf<BrowserCursor>().toEqualTypeOf<(typeof SharedBrowser.BROWSER_CURSORS)[number]>();
    expectTypeOf<BrowserSelectOption>().toEqualTypeOf<{ label: string; value: string; disabled: boolean; group?: string }>();
    expectTypeOf<BrowserPrompt>().toEqualTypeOf<
      | { kind: 'dialog'; id: string; type: 'alert' | 'confirm' | 'prompt' | 'beforeunload'; message: string; defaultValue?: string; from: 'user' | 'agent' }
      | { kind: 'files'; id: string; multiple: boolean }
      | { kind: 'select'; id: string; x: number; y: number; width: number; height: number; options: BrowserSelectOption[]; selectedIndex: number }>();
    expectTypeOf<BrowserPromptAnswer>().toEqualTypeOf<
      | { kind: 'dialog'; accept: boolean; promptText?: string } | { kind: 'files'; pick: boolean } | { kind: 'select'; index: number | null }>();
    expectTypeOf<BrowserTab>().toEqualTypeOf<{
      id: string; index: number; url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; openedBy: 'agent' | 'user';
      prompt?: BrowserPrompt; security?: 'secure' | 'insecure' | 'broken'; crashed?: boolean; background?: boolean }>();
    expectTypeOf<BrowserView>().toEqualTypeOf<{
      conversationId: string; profileId?: string; chrome: BrowserProfileState; error?: string; tabs: BrowserTab[]; viewedTabId?: string;
      agentTabId?: string; agentActive: boolean; agentTool?: string; follow: boolean; streaming: boolean; viewport?: BrowserViewport; deviceScale?: number }>();
    expectTypeOf<BrowserFrame>().toEqualTypeOf<{
      conversationId: string; tabId: string; seq: number; width: number; height: number; viewportWidth: number; viewportHeight: number; data: Uint8Array }>();
    expectTypeOf<BrowserActivity>().toEqualTypeOf<{
      conversationId: string; tabs: number; agentActive: boolean; agentTool?: string; agentUrl?: string; waiting: boolean }>();
    expectTypeOf<BrowserMouseButton>().toEqualTypeOf<'none' | 'left' | 'middle' | 'right' | 'back' | 'forward'>();
    expectTypeOf<BrowserInputEvent>().toEqualTypeOf<
      | { kind: 'mouse'; type: 'move' | 'down' | 'up'; x: number; y: number; button: BrowserMouseButton; buttons: number; clickCount: number; modifiers: number }
      | { kind: 'wheel'; x: number; y: number; deltaX: number; deltaY: number; modifiers: number }
      | { kind: 'key'; type: 'down' | 'up'; key: string; code: string; keyCode: number; text?: string; location: 0 | 1 | 2 | 3; repeat: boolean; modifiers: number }
      | { kind: 'ime'; type: 'update'; text: string; selectionStart: number; selectionEnd: number }
      | { kind: 'ime'; type: 'commit'; text: string }
      | { kind: 'ime'; type: 'cancel' }>();
    expectTypeOf<BrowserClipboardAction>().toEqualTypeOf<'copy' | 'cut' | 'paste'>();
    expectTypeOf<BrowserNavAction>().toEqualTypeOf<
      | { kind: 'url'; input: string } | { kind: 'back' } | { kind: 'forward' } | { kind: 'reload'; hard?: boolean } | { kind: 'stop' }>();
    expectTypeOf<typeof SharedBrowser.isBrowserSurfaceSize>().toEqualTypeOf<(v: unknown) => v is BrowserSurfaceSize>();
    expectTypeOf<typeof SharedBrowser.clampViewport>().toEqualTypeOf<(s: BrowserSurfaceSize) => BrowserViewport>();
    expectTypeOf<typeof SharedBrowser.frameBox>().toEqualTypeOf<(s: BrowserSurfaceSize) => { width: number; height: number }>();
    expectTypeOf<typeof SharedBrowser.pickSurface>().toEqualTypeOf<(sizes: readonly BrowserSurfaceSize[]) => BrowserSurfaceSize | undefined>();
    expectTypeOf<typeof SharedBrowser.isLoopbackHost>().toEqualTypeOf<(host: string) => boolean>();
    expectTypeOf<typeof SharedBrowser.hostPortPrefix>().toEqualTypeOf<(input: string) => string | undefined>();
    expectTypeOf<typeof SharedBrowser.browserAddressTarget>().toEqualTypeOf<(input: string) => { url: string; search: boolean } | undefined>();
    expectTypeOf<typeof SharedBrowser.isBrowserPromptAnswer>().toEqualTypeOf<(v: unknown) => v is BrowserPromptAnswer>();
    expectTypeOf<typeof SharedBrowser.viewedTab>().toEqualTypeOf<(view: BrowserView | undefined) => BrowserTab | undefined>();
    expectTypeOf<typeof SharedBrowser.idleActivity>().toEqualTypeOf<(conversationId: string) => BrowserActivity>();
    expectTypeOf<typeof SharedBrowser.isBrowserInputEvent>().toEqualTypeOf<(v: unknown) => v is BrowserInputEvent>();
    expectTypeOf<typeof SharedBrowser.isBrowserNavAction>().toEqualTypeOf<(v: unknown) => v is BrowserNavAction>();
    expectTypeOf<typeof SharedBrowser.BROWSER_MODIFIERS>().toEqualTypeOf<{ readonly alt: 1; readonly ctrl: 2; readonly meta: 4; readonly shift: 8 }>();
    expectTypeOf<BrowserSiteSuggestion>().toEqualTypeOf<{ type: 'muxcodeBrowserSite'; site: string; destination: 'session' }>();
    expectTypeOf<typeof SharedBrowser.BROWSER_MCP_SERVER>().toEqualTypeOf<'muxcode-browser'>();
    expectTypeOf<typeof SharedBrowser.BROWSER_SITE_SUGGESTION>().toEqualTypeOf<'muxcodeBrowserSite'>();
    expectTypeOf<typeof SharedBrowser.MIN_CHROME_MAJOR>().toEqualTypeOf<136>();
    expectTypeOf<typeof SharedBrowser.isAgentBrowserTool>().toEqualTypeOf<(name: string) => boolean>();
    expectTypeOf<typeof SharedBrowser.browserActionLabel>().toEqualTypeOf<(tool: string) => string>();
    expectTypeOf<typeof SharedBrowser.cleanProfileName>().toEqualTypeOf<(name: unknown) => string>();
    expectTypeOf<typeof SharedBrowser.siteOf>().toEqualTypeOf<(url: unknown) => string | undefined>();
    expectTypeOf<typeof Chrome.agentChromeArgs>().toEqualTypeOf<(profileDir: string, o: { headless: boolean; mockKeychain?: boolean; deviceScale?: number; version?: string }) => string[]>();
    expectTypeOf<typeof Chrome.chromeUserAgent>().toEqualTypeOf<(version: string | undefined) => string | undefined>();
    expectTypeOf<typeof Keys.cdpKeyParams>().parameters.toEqualTypeOf<[Extract<SharedBrowser.BrowserInputEvent, { kind: 'key' }>, ({ mac?: boolean } | undefined)?]>();
    expectTypeOf<typeof Keys.macCommandsFor>().toEqualTypeOf<(commandCode: string, modifiers: number) => string[]>();
    // the in-process MCP server a session's process talks to over mcp_message (TF 5.14)
    // alwaysLoad / searchHint: which tools reach the model up front, and what ToolSearch matches the rest on (TF 5.14)
    expectTypeOf<McpServer.McpTool>().toEqualTypeOf<{ name: string; description: string; inputSchema: Record<string, unknown>;
      annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
      alwaysLoad?: boolean; searchHint?: string }>();
    expectTypeOf<McpServer.McpListedTool>().toEqualTypeOf<{ name: string; description: string; inputSchema: Record<string, unknown>;
      annotations?: McpServer.McpTool['annotations']; _meta?: { 'anthropic/alwaysLoad'?: true; 'anthropic/searchHint'?: string } }>();
    expectTypeOf<typeof McpServer.MCP_TOOL_META>().toEqualTypeOf<{ readonly alwaysLoad: 'anthropic/alwaysLoad'; readonly searchHint: 'anthropic/searchHint' }>();
    expectTypeOf<typeof McpServer.listedTool>().toEqualTypeOf<(tool: McpServer.McpTool) => McpServer.McpListedTool>();
    expectTypeOf<McpServer.McpToolResult>().toEqualTypeOf<{
      content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[]; isError?: boolean }>();
    expectTypeOf<typeof McpServer.MCP_MANIFEST_PROTOCOL_VERSION>().toEqualTypeOf<'2025-11-25'>();
    expectTypeOf<McpServer.McpServerManifest>().toEqualTypeOf<{ initializeResult: Record<string, unknown>; toolsListResult: { tools: McpServer.McpListedTool[] } }>();
    expectTypeOf<McpServer.McpServerSession['manifest']>().toEqualTypeOf<() => McpServer.McpServerManifest>();
    expectTypeOf<McpServer.McpServerSession['manifestSent']>().toEqualTypeOf<boolean>();
  });
});

describe('ARCHITECTURE §5.21 computer control (Phases A, B and C: the helper, the channel, the guard, the IPC, clicking)', () => {
  it('matches', () => {
    type C = typeof SharedComputer;
    expectTypeOf<C['COMPUTER_MCP_SERVER']>().toEqualTypeOf<'muxcode-computer'>();
    expectTypeOf<SharedComputer.ComputerLevel>().toEqualTypeOf<'see' | 'click' | 'type'>();
    expectTypeOf<SharedComputer.NeverReason>().toEqualTypeOf<
      'muxcode' | 'anthropic' | 'passwords' | 'security' | 'systemSettings' | 'systemUi' | 'installer' | 'scripting' | 'owner'>();
    expectTypeOf<SharedComputer.AppPolicy>().toEqualTypeOf<{ never?: SharedComputer.NeverReason; ceiling?: SharedComputer.AppCeiling;
      warning?: 'files' | 'shell' | 'finance' }>();
    expectTypeOf<C['appPolicy']>().toEqualTypeOf<(bundleId: string, category: string | null, ownerNever: ReadonlySet<string>,
      enclosing?: readonly string[]) => SharedComputer.AppPolicy>();
    expectTypeOf<C['enclosingNeverReason']>().toEqualTypeOf<(enclosing: readonly string[] | undefined, ownerNever?: ReadonlySet<string>)
      => SharedComputer.NeverReason | undefined>();
    expectTypeOf<C['parseKeys']>().toEqualTypeOf<(s: string) => SharedComputer.KeyCombo | { error: string }>();
    expectTypeOf<C['systemCombo']>().toEqualTypeOf<(c: SharedComputer.KeyCombo) => string | undefined>();
    expectTypeOf<SharedComputer.ComputerState>().toEqualTypeOf<{
      included: boolean; enabled: boolean; setupDone: boolean;
      helper: { phase: 'off' | 'starting' | 'ready' | 'error'; version?: string; build?: 'release' | 'dev'; fake?: boolean; error?: string; peerRefusals?: number; bytes?: number;
        location?: string; install?: 'missing' | 'current' | 'stale' | 'foreign' | 'blocked' };
      screenRecording: 'granted' | 'denied' | 'unknown'; accessibility: 'granted' | 'denied' | 'unknown';
      postEvents?: 'granted' | 'denied' | 'unknown'; click?: 'ready' | 'accessibility' | 'helper' | 'fuses';
      muxcodeHolds: { screen: boolean; accessibility: boolean }; fuses: 'open' | 'closed' | 'unknown';
      lock?: { conversationId: string; since: number } }>();
    expectTypeOf<SharedComputer.ComputerClickReadiness>().toEqualTypeOf<'ready' | 'accessibility' | 'helper' | 'fuses'>();
    // The wire (schema v1).
    expectTypeOf<typeof HelperWire.HELPER_PROTOCOL>().toEqualTypeOf<1>();
    expectTypeOf<HelperWire.HelloResult>().toEqualTypeOf<{ protocol: number; helperVersion: string; build: 'release' | 'dev'; pid: number;
      bundlePath: string; responsibleSelf: boolean | null; features: string[]; standalone?: boolean; peerScreen?: string | null }>();
    expectTypeOf<HelperWire.HelperStatus>().toEqualTypeOf<{ screenRecording: SharedComputer.TccState; accessibility: SharedComputer.TccState;
      postEvents?: SharedComputer.TccState; relaunch?: boolean; deniedSinceLaunch?: boolean; secureInput: boolean; fuses: SharedComputer.FuseState;
      peerRefusals: number }>();
    expectTypeOf<HelperWire.HelperRequest>().toEqualTypeOf<{ id: number; m: string; p?: Record<string, unknown> }>();
    expectTypeOf<HelperWire.HelperResponse>().toEqualTypeOf<
      { id: number; ok: true; r?: unknown } | { id: number; ok: false; e: { code: string; message: string; data?: Record<string, unknown> } }>();
    // Phase C: the input methods' target check and what a point holds.
    expectTypeOf<HelperWire.Expect>().toEqualTypeOf<{ pid: number; bundleId: string; windows?: { id: number; frame: HelperWire.Rect }[]; front?: number[] }>();
    expectTypeOf<HelperWire.HelperHit>().toEqualTypeOf<{ kind: 'window' | 'none' | 'stopBar' | 'offDisplay' | 'corner' | 'edge'; displayId: number | null;
      window: { id: number; pid: number; bundleId: string | null; name: string | null; frame: HelperWire.Rect; layer: number } | null;
      muxcode: boolean; never: string | null }>();
    expectTypeOf<HelperWire.HelperOwnerActivity>().toEqualTypeOf<{ mouseIdleMs: number; keyIdleMs: number; active: boolean;
      front: { bundleId: string; name: string } | null; source: 'tap' | 'hid' }>();
    expectTypeOf<HelperWire.ResultOf<'hitTest'>>().toEqualTypeOf<HelperWire.HelperHit>();
    expectTypeOf<HelperWire.ResultOf<'activity'>>().toEqualTypeOf<HelperWire.HelperOwnerActivity>();
    expectTypeOf<HelperWire.ParamsOf<'click'>>().toEqualTypeOf<HelperWire.Pt & { button?: 'left' | 'right' | 'middle'; count?: 1 | 2;
      mods?: HelperWire.Mod[]; expect: HelperWire.Expect }>();
    expectTypeOf<HelperWire.HelperEvent>().toEqualTypeOf<{ ev: string; d: Record<string, unknown> }>();
    // Main's side.
    expectTypeOf<HelperPaths.HelperSelection>().toEqualTypeOf<
      | { kind: 'app'; build: 'release' | 'dev'; bundleId: string; appPath: string; executablePath: string; peercheckPath: string; socketPath: string;
          install?: HelperInstall.HelperInstallPlan }
      | { kind: 'fake'; script: string; socketPath: string; fakeEnv: Record<string, string>; install?: HelperInstall.HelperInstallPlan }
      | { kind: 'missing'; reason: string }>();
    // The release helper is installed in ~/Applications from MuxCode's payload, never run inside MuxCode.app (TF 5.17).
    expectTypeOf<HelperInstall.HelperInstallPlan>().toEqualTypeOf<{ payloadDir: string; installDir: string; signing: 'codesign' | 'fake' }>();
    expectTypeOf<HelperInstall.HelperManifest>().toEqualTypeOf<{ identifier: string; version: string; cdhash: string; bytes?: number }>();
    expectTypeOf<HelperInstall.InstallCheck>().toEqualTypeOf<
      | { state: 'missing' } | { state: 'current'; cdhash: string; version?: string } | { state: 'stale'; version?: string }
      | { state: 'foreign'; message: string } | { state: 'blocked'; message: string }>();
    type HI = HelperInstall.HelperInstaller;
    expectTypeOf<HI['check']>().toEqualTypeOf<() => Promise<HelperInstall.InstallCheck>>();
    expectTypeOf<HI['install']>().toEqualTypeOf<() => Promise<HelperInstall.InstallCheck>>();
    expectTypeOf<HI['verifyForLaunch']>().toEqualTypeOf<() => Promise<{ cdhash: string }>>();
    expectTypeOf<HI['remove']>().toEqualTypeOf<() => Promise<{ removed: boolean; tccReset: boolean }>>();
    expectTypeOf<Peercheck.PeerVerdict>().toEqualTypeOf<{ ok: true; pid: number } | { ok: false; message: string; fatal: boolean; otherCopy?: number }>();
    type HC = HelperClientMod.HelperClient;
    expectTypeOf<HC['start']>().toEqualTypeOf<() => Promise<HelperClientMod.HelperClientState>>();
    expectTypeOf<HC['stop']>().toEqualTypeOf<() => Promise<void>>();
    // The review of §9.47: a stop under way, during which `relaunch` does nothing (relaunchForGrant audits none then).
    expectTypeOf<HC['stopping']>().toEqualTypeOf<() => boolean>();
    expectTypeOf<HC['request']>().toEqualTypeOf<<M extends HelperWire.HelperMethod>(method: M, params: HelperWire.ParamsOf<M>,
      opts?: { timeoutMs?: number; lateMs?: number }) => Promise<HelperWire.ResultOf<M>>>();
    // The sixth review: main's own timeout still takes the helper's answer a while after, as the error's `late`.
    expectTypeOf<HelperClientMod.HelperRequestError['late']>().toEqualTypeOf<Promise<HelperClientMod.LateAnswer | undefined> | undefined>();
    expectTypeOf<HelperClientMod.LateAnswer>().toEqualTypeOf<{ ok: true; result: unknown } | { ok: false; error: HelperClientMod.HelperRequestError }>();
    type CS = ComputerSvc.ComputerService;
    expectTypeOf<CS['getState']>().toEqualTypeOf<() => SharedComputer.ComputerState>();
    expectTypeOf<CS['startHelper']>().toEqualTypeOf<() => Promise<SharedComputer.ComputerState>>();
    expectTypeOf<CS['installHelper']>().toEqualTypeOf<() => Promise<SharedComputer.ComputerState>>();
    expectTypeOf<CS['removeHelper']>().toEqualTypeOf<() => Promise<SharedComputer.ComputerState>>();
    expectTypeOf<CS['stateNow']>().toEqualTypeOf<() => Promise<SharedComputer.ComputerState>>();
    // SessionManager's host (Phase B): ComputerService implements it.
    expectTypeOf<CS>().toExtend<Sessions.SessionComputerHost>();
    expectTypeOf<Sessions.SessionComputerHost>().toEqualTypeOf<{
      declared(conversation: Conversation): boolean;
      tools(): McpServer.McpTool[];
      instructions: string;
      version: string;
      call(ctx: Sessions.ComputerCallContext, tool: string, args: Record<string, unknown>): Promise<McpServer.McpToolResult>;
      release(conversationId: string, why: 'stop' | 'exit' | 'archive' | 'off' | 'turnEnd'): Promise<void>;
      turnEnded(conversationId: string): void;
      permissionModeChanged?(conversationId: string, mode: PermissionMode): void }>();
    expectTypeOf<Sessions.ComputerCallContext>().toEqualTypeOf<{
      conversationId: string; accountId: string; accountAlias: string; sessionTitle: string; permissionMode: PermissionMode;
      toolUseId?: string; signal: AbortSignal;
      ask(req: SharedComputer.ComputerAccessRequest, signal: AbortSignal): Promise<Sessions.ComputerAccessAnswer> }>();
    expectTypeOf<Sessions.ComputerAccessAnswer>().toEqualTypeOf<
      { granted: SharedComputer.ComputerLevel; by: 'owner' | 'phone' } | { denied: true; message?: string } | { cancelled: true }>();
    // Phase B: the IPC group, the event, the domain additions, the overlay's own channel.
    expectTypeOf<MuxApi['computer']>().toEqualTypeOf<{
      getState(): Promise<SharedComputer.ComputerState>;
      startHelper(): Promise<SharedComputer.ComputerState>;
      installHelper(): Promise<SharedComputer.ComputerState>;
      removeHelper(): Promise<SharedComputer.ComputerState>;
      restartHelper(): Promise<SharedComputer.ComputerState>;
      requestPermission(kind: 'screenRecording' | 'accessibility'): Promise<SharedComputer.ComputerState>;
      testCapture(bundleId: string): Promise<SharedComputer.ComputerTestCapture>;
      apps(): Promise<SharedComputer.ComputerApp[]>;
      icons(bundleIds: string[]): Promise<Record<string, string>>;
      rules(): Promise<SharedComputer.ComputerRule[]>;
      setRule(app: SharedComputer.AppRef, rule: SharedComputer.ComputerRuleInput): Promise<SharedComputer.ComputerRule[]>;
      stop(conversationId?: string): Promise<void>;
      revokeApp(conversationId: string, bundleId: string): Promise<void>;
      auditLog(limit?: number): Promise<SharedComputer.ComputerAuditEntry[]>;
      revealAuditLog(): Promise<void> }>();
    expectTypeOf<MuxApi['conversations']['setComputer']>().toEqualTypeOf<(id: string, on: boolean) => Promise<void>>();
    expectTypeOf<Extract<MuxEvent, { type: 'computer.state' }>>().toEqualTypeOf<{ type: 'computer.state'; state: SharedComputer.ComputerState }>();
    expectTypeOf<Conversation['computer']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<LiveSessionState['computer']>().toEqualTypeOf<SharedComputer.ComputerSessionState | undefined>();
    expectTypeOf<PermissionRequest['computer']>().toEqualTypeOf<SharedComputer.ComputerAccessRequest | undefined>();
    expectTypeOf<AppSettings['computerControl']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<AppSettings['computerNewSessions']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<AppSettings['computerSetupDone']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<SharedComputer.OverlayView>().toEqualTypeOf<{ model: SharedComputer.OverlayModel; display: SharedComputer.OverlayDisplay; theme: 'dark' | 'light' }>();
    expectTypeOf<SharedComputer.MuxOverlayApi>().toEqualTypeOf<{
      onModel(cb: (view: SharedComputer.OverlayView) => void): () => void; stop(): Promise<void>; pointer(overBar: boolean): void }>();
    expectTypeOf<typeof SharedComputer.OVERLAY_MODEL_CHANNEL>().toEqualTypeOf<'mux:computer-overlay'>();
    expectTypeOf<typeof SharedComputer.OVERLAY_REQUEST_CHANNEL>().toEqualTypeOf<'mux:overlay'>();
    expectTypeOf<HelperWire.ParamsOf<'keyWatch'>>().toEqualTypeOf<{ escape: boolean }>();
    expectTypeOf<HelperWire.ResultOf<'keyWatch'>>().toEqualTypeOf<{ available: boolean }>();
  });
});

describe('ARCHITECTURE §4b protocol (v2 additions)', () => {
  it('matches', () => {
    expectTypeOf<Extract<HostControlRequest, { subtype: 'rename_session' }>>().toEqualTypeOf<
      { subtype: 'rename_session'; title: string; source?: string; session_id?: string }>();
    expectTypeOf<Extract<HostControlRequest, { subtype: 'mcp_status' }>>().toEqualTypeOf<{ subtype: 'mcp_status' }>();
    // initialize never carries systemPrompt (§0 rule 5)
    expectTypeOf<Extract<HostControlRequest, { subtype: 'initialize' }>>().not.toHaveProperty('systemPrompt');
    expectTypeOf<SystemInitFrame>().toExtend<{ type: 'system'; subtype: 'init'; session_id: string; cwd: string; model?: string;
      permissionMode?: string; mcp_servers?: { name: string; status: string }[]; claude_code_version?: string; apiKeySource?: string }>();
    expectTypeOf<SystemInitFrame['view_mode']>().toEqualTypeOf<string | undefined>();   // 2.1.284 (TF 5.3)
    // initialize's sdk_mcp_manifests_parked (2.1.292, TF 5.14): the SDK's own outcomes, no more and no fewer
    expectTypeOf<InitializeResponse['sdk_mcp_manifests_parked']>().toEqualTypeOf<SDKControlInitializeResponse['sdk_mcp_manifests_parked']>();
    // The initialize keys probe.ts reads (modelsFromList, commandsFromList, the account): each is still a key of the SDK's type, so a rename
    // (resolvedModel, say) fails the typecheck instead of emptying a field (the 2.1.322 pass, TF 8.4; Headcount's sdkContract.test.ts does the same).
    expectTypeOf<INIT_MODEL_KEYS>().toExtend<readonly (keyof SDKControlInitializeResponse['models'][number])[]>();
    expectTypeOf<INIT_ACCOUNT_KEYS>().toExtend<readonly (keyof SDKControlInitializeResponse['account'])[]>();
    expectTypeOf<INIT_COMMAND_KEYS>().toExtend<readonly (keyof SDKControlInitializeResponse['commands'][number])[]>();
    // get_settings `applied` (TF 5.10): 2.1.284 reports whether ultracode is requested and whether it can run, beside whether it does
    type Applied = NonNullable<GetSettingsResponse['applied']>;
    expectTypeOf<Applied['ultracode']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<Applied['ultracodeRequested']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<Applied['ultracodeAvailable']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<Applied['effort']>().toEqualTypeOf<string | null | undefined>();
    // get_settings `errors` (TF 5.6): the settings files the CLI skipped whole (SDK SDKSettingsParseError); no key when every file loaded
    expectTypeOf<NonNullable<GetSettingsResponse['errors']>[number]>().toEqualTypeOf<{ file?: string; path: string; message: string }>();
    expectTypeOf<GetSettingsResponse['errors']>().toEqualTypeOf<{ file?: string; path: string; message: string }[] | undefined>();
  });
});

// Runtime half: every module named in §2b–§5.16 loads in plain node (no electron / node-pty at import time) and exports the
// documented names with the documented kind. Constants that are part of the contract are compared by value.
describe('ARCHITECTURE §2b–§5.16 modules load and export the contract names', () => {
  const fnNames = (mod: Record<string, unknown>, names: string[]) => names.filter((n) => typeof mod[n] !== 'function');

  it('shared helpers', async () => {
    const accounts = await import('@shared/accounts');
    expect(fnNames(accounts, ['accountMonogram', 'accountAvailability'])).toEqual([]);
    expect(accounts.ALIAS_RE.source).toBe('^[a-z0-9][a-z0-9-]{0,31}$');
    expect(accounts.NEAR_LIMIT_PCT).toBe(85);
    expect(fnNames(await import('@shared/transcript/tasks'), ['tasksFromItems'])).toEqual([]);
    expect(fnNames(await import('@shared/transcript/mission'), ['missionStatus', 'missionActivity', 'activityFromItems', 'toolActivityText'])).toEqual([]);
    expect(fnNames(await import('@shared/transcript/reducer'), ['createTranscriptState', 'applyFrame', 'applyRecord', 'itemsFromRecords', 'recordUuid', 'isChainRecord', 'takeRemovedIds', 'capStructured'])).toEqual([]);
    expect(fnNames(await import('@shared/transcript/window'), ['historyWindow', 'earlierHistory', 'countMessages', 'taskSeed'])).toEqual([]);
    expect(fnNames(await import('@shared/transcript/mission'), ['lastTurnMadeEdits'])).toEqual([]);
    const agentActivity = await import('@shared/transcript/agentActivity');
    expect(fnNames(agentActivity, ['createAgentActivityFold', 'applyAgentRecord', 'agentActivityView'])).toEqual([]);
    expect([agentActivity.AGENT_RECENT_MAX, agentActivity.AGENT_IDLE_MS, agentActivity.PREVIEW_MAX_LINES, agentActivity.PREVIEW_LINE_CHARS,
      agentActivity.PREVIEW_OUTPUT_LINES, agentActivity.PREVIEW_RESULT_LINES]).toEqual([12, 180_000, 24, 200, 16, 16]);
    // §5.8f: the web, websearch and read-window caps, and the read window both sides compute
    expect(fnNames(agentActivity, ['readWindowRange'])).toEqual([]);
    expect([agentActivity.WEB_URL_MAX, agentActivity.WEB_PROMPT_CHARS, agentActivity.WEB_RESULT_CHARS, agentActivity.WEB_RESULT_LINES,
      agentActivity.WEBSEARCH_RESULTS_MAX, agentActivity.WEBSEARCH_TITLE_CHARS, agentActivity.WEBSEARCH_URL_CHARS, agentActivity.WEBSEARCH_DOMAINS_MAX,
      agentActivity.READ_WINDOW_LINES, agentActivity.READ_LINE_CHARS, agentActivity.READ_CONTEXT_BEFORE]).toEqual([2048, 400, 1200, 16, 10, 160, 300, 8, 40, 160, 3]);
    expect(fnNames(await import('@shared/transcript/testSummary'), ['testSummary'])).toEqual([]);
    expect(fnNames(accounts, ['crossesOrgBoundary'])).toEqual([]);
    // §2e providers: pure, so they load in plain node like every shared helper
    expect(fnNames(await import('@shared/providers'), [
      'providerOf', 'permissionModeUnavailableReason', 'effectiveModeFor', 'handoffModes', 'handoffModeUnavailableReason', 'refusedGrokSlash',
    ])).toEqual([]);
    expect(fnNames(await import('@shared/grok/paths'), ['isGrokTranscriptPath'])).toEqual([]);
    // §3 ACP to ChatItem
    const acp = await import('@shared/transcript/acp');
    expect(fnNames(acp, ['applyAcpUpdate', 'echoAcpPrompt', 'itemsFromAcpLines', 'acpContentText', 'acpDeniedNote', 'genericAcpTool'])).toEqual([]);
    expect([acp.ACP_TICKS_PER_USD, [...acp.ACP_UPDATE_METHODS].sort()]).toEqual([1e10, ['_x.ai/session/update', '_x.ai/session_notification', 'session/update']]);
    expect(fnNames(await import('@shared/grok/tools'), ['normaliseGrokTool', 'grokResultView', 'grokToolView', 'grokToolName'])).toEqual([]);
    const browser = await import('@shared/browser');
    expect(fnNames(browser, [
      'isAgentBrowserTool', 'browserActionLabel', 'cleanProfileName', 'siteOf',
      // §5.19a the in-app browser
      'browserAddressTarget', 'clampViewport', 'frameBox', 'pickSurface', 'viewedTab', 'isLoopbackHost', 'hostPortPrefix', 'isBrowserSurfaceSize',
      'isBrowserInputEvent', 'isBrowserNavAction', 'isBrowserPromptAnswer', 'idleActivity',
    ])).toEqual([]);
    expect([browser.BROWSER_MCP_SERVER, browser.BROWSER_TOOL_PREFIX, browser.BROWSER_SITE_SUGGESTION, browser.MIN_CHROME_MAJOR])
      .toEqual(['muxcode-browser', 'mcp__muxcode-browser__', 'muxcodeBrowserSite', 136]);
    expect([browser.BROWSER_VIEWPORT_MIN, browser.BROWSER_VIEWPORT_MAX]).toEqual([{ width: 800, height: 400 }, { width: 3840, height: 2400 }]);
    expect([browser.BROWSER_SEARCH_URL, browser.BROWSER_ADDRESS_REFUSED, browser.BROWSER_TAB_CLOSED, browser.BROWSER_NO_PROFILE]).toEqual([
      'https://www.google.com/search?q=', 'Only web pages (http and https) can be opened here.', 'That tab is closed.',
      'This session has no browser profile. Choose one from the browser chip in the toolbar.',
    ]);
    expect(browser.BROWSER_MODIFIERS).toEqual({ alt: 1, ctrl: 2, meta: 4, shift: 8 });
    expect(browser.idleActivity('conv-1')).toEqual({ conversationId: 'conv-1', tabs: 0, agentActive: false, waiting: false });
  });

  it('main modules', async () => {
    const git = await import('../../src/main/git/GitService');
    expect(new git.GitService({ baseEnv: () => ({}) })).toBeInstanceOf(EventEmitter);
    const files = await import('../../src/main/files/FileService');
    expect(fnNames(files, ['FileService', 'resolveInside', 'fuzzyScore', 'languageForPath'])).toEqual([]);
    expect([...files.WALK_SKIP_DIRS].sort()).toEqual(
      ['node_modules', '.git', 'dist', 'build', 'out', '.next', '.turbo', '.cache', 'coverage', 'target', 'DerivedData', '.venv'].sort());
    const repos = await import('../../src/main/repos/RecentRepos');
    expect(fnNames(repos, ['RecentRepos', 'defaultReposRoots'])).toEqual([]);
    const shellAlias = await import('../../src/main/accounts/shellAlias');
    expect(shellAlias.APP_ALIAS_MARKER).toBe('# added by MuxCode');
    expect(fnNames(shellAlias, ['shellKind', 'rcFileFor', 'aliasLine', 'findAliasLines', 'previewShellAlias', 'installShellAlias', 'renameShellAlias'])).toEqual([]);
    expect(fnNames(await import('../../src/main/accounts/mcp'), ['listMcpServers', 'mergeLiveMcpStatus'])).toEqual([]);
    const activity = await import('../../src/main/activity/ActivityLog');
    expect(fnNames(activity, ['ActivityLog'])).toEqual([]);
    const handoff = await import('../../src/main/sessions/handoff');
    expect(handoff.SUMMARY_MODE_MIN_TOKENS).toBe(100_000);
    expect(fnNames(handoff, ['recommendMode', 'buildHandoffPackage', 'renderHandoffSummary', 'transcriptExcerpt', 'parseSectionsJson', 'regenerateWithClaude'])).toEqual([]);
    const args = await import('../../src/main/claude/args');
    expect(fnNames(args, ['sessionArgs', 'probeArgs', 'commandsProbeArgs', 'terminalArgs', 'oneShotArgs'])).toEqual([]);
    expect(args.COMMANDS_PROBE_SETTINGS).toEqual({ disableAllHooks: true });
    const projectCommands = await import('../../src/main/claude/projectCommands');
    expect(fnNames(projectCommands, ['commandFolders', 'contentSignature', 'ProjectCommands'])).toEqual([]);
    expect(projectCommands.COMMANDS_RETRY_MS).toBe(30_000);
    expect(fnNames(await import('../../src/main/settings'), ['defaultSettings', 'migrateSettings'])).toEqual([]);
    expect(fnNames(await import('../../src/main/accounts/scanner'), ['scanSystem'])).toEqual([]);
    expect(fnNames(await import('../../src/main/accounts/AccountService'), ['AccountService'])).toEqual([]);
    expect(fnNames(await import('../../src/main/sessions/ConversationStore'), ['ConversationStore'])).toEqual([]);
    expect(fnNames(await import('../../src/main/sessions/SessionManager'), ['SessionManager', 'stderrForUi'])).toEqual([]);
    expect(fnNames(await import('../../src/main/claude/stderrForUi'), ['stderrForUi', 'redactForUi'])).toEqual([]);
    expect(fnNames(await import('@shared/permissions'), ['matchingPermissionSuggestions', 'canonicalJson', 'offersLastingRule', 'refuseSuppressedUpdates'])).toEqual([]);
    expect(fnNames(await import('@shared/permissionRequest'), ['oneKeyApprove', 'denyEndsTurnNote', 'denyNoteRefusal'])).toEqual([]);
    expect((await import('@shared/permissionRequest')).PLAIN_DENY_MESSAGE).toBe('The user denied this tool use.');
    expect(fnNames(await import('../../src/main/pageLifecycle'), ['trackPageLifecycle'])).toEqual([]);
    expect(fnNames(await import('../../src/main/sessions/history'), ['loadConversationItems', 'crossesOrgBoundary'])).toEqual([]);
    // §5.8c: the sid-keyed footprint (what the CLI's own sweep leaves when the transcript is gone), the one deleter both removal paths
    // share, and the storage census itself.
    const history = await import('../../src/main/sessions/history');
    expect(typeof history.sessionFootprint).toBe('function');
    expect(typeof history.orphanFootprint).toBe('function');
    expect(fnNames(await import('../../src/main/sessions/footprintDelete'), ['deleteFootprintEntries'])).toEqual([]);
    const staleMod = await import('../../src/main/sessions/StaleSessions');
    expect(fnNames(staleMod, ['StaleSessions'])).toEqual([]);
    expect([staleMod.STALE_MAX_SESSIONS, staleMod.STALE_AFTER_MS]).toEqual([300, 30 * 24 * 60 * 60 * 1000]);
    expectTypeOf<Stale.StaleSessions['scan']>().toEqualTypeOf<() => Promise<StaleScan>>();
    expectTypeOf<Stale.StaleSessions['remove']>().toEqualTypeOf<(reviewed: ReviewedStaleSessions) => Promise<RemoveStaleResult>>();
    expect(fnNames(await import('../../src/main/sessions/notifier'), [
      'createNotificationService', 'electronNotificationHost', 'notificationTitle', 'notificationSettings', 'kindEnabled',
      'shouldNotify', 'soundFor', 'approvalBody', 'limitBody',
    ])).toEqual([]);
    expect((await import('../../src/main/sessions/notifier')).TURN_DONE_BODY).toBe('Claude finished this turn');
    const sharedNotifications = await import('@shared/notifications');
    expect(fnNames(sharedNotifications, ['isSystemSound', 'resolveSound'])).toEqual([]);
    expect(sharedNotifications.SYSTEM_SOUNDS).toContain('Glass');
    expect([sharedNotifications.DEFAULT_NEEDS_YOU_SOUND, sharedNotifications.DEFAULT_DONE_SOUND]).toEqual(['Glass', 'Tink']);
    expect(fnNames(await import('../../src/main/prompts/PromptHistory'), ['PromptHistory'])).toEqual([]);
    const sharedPrompts = await import('@shared/promptHistory');
    expect(fnNames(sharedPrompts, ['promptAttachments', 'isRepeatOf', 'historyOrder'])).toEqual([]);
    expect([sharedPrompts.PROMPT_HISTORY_PER_PROJECT, sharedPrompts.PROMPT_HISTORY_MAX_CHARS]).toEqual([100, 20_000]);
    const routines = await import('../../src/main/routines/RoutineService');
    expect(fnNames(routines, ['RoutineService'])).toEqual([]);
    expect(routines.ROUTINE_CHECK_MS).toBe(30_000);
    const sharedRoutines = await import('@shared/routines');
    expect(fnNames(sharedRoutines, ['parseCron', 'nextCronRun', 'previousCronRun', 'parseTime', 'scheduleCron', 'scheduleError', 'nextRunAfter',
      'latestSlotAtOrBefore', 'dueDecision', 'formatTimeOfDay', 'describeSchedule'])).toEqual([]);
    expect([sharedRoutines.ROUTINE_RUNS_KEPT, sharedRoutines.CATCH_UP_WINDOW_MS, sharedRoutines.ON_TIME_GRACE_MS]).toEqual([20, 7 * 24 * 3600_000, 120_000]);
    expect(fnNames(await import('../../src/main/terminal/TerminalManager'), ['TerminalManager'])).toEqual([]);
    const terminalMod = await import('../../src/main/terminal/TerminalManager');
    expect([terminalMod.REPAINT_NUDGE_MS, terminalMod.TERMINAL_TOMBSTONES_PER_SESSION, terminalMod.TERMINAL_TOMBSTONES_MAX, terminalMod.TERMINAL_TOMBSTONE_MS])
      .toEqual([80, 8, 32, 30 * 60_000]);
    // §5.9 the mirror: a window that takes a terminal over gets its serialised screen, parsed at main's pace
    const mirror = await import('../../src/main/terminal/mirror');
    expect(fnNames(mirror, ['createTerminalMirror', 'modesBeyondSerialize'])).toEqual([]);
    expect([mirror.TERMINAL_MIRROR_SCROLLBACK, mirror.MIRROR_SLICE_CHARS, mirror.MIRROR_TURN_MS, mirror.MIRROR_BACKLOG_MAX_CHARS])
      .toEqual([1500, 16 * 1024, 4, 32 * 1024 * 1024]);
    // live agent activity (§5.8): only while a view watches, ≤ 4 events a second, seeded from a bounded tail of recent transcripts
    const agentWatch = await import('../../src/main/sessions/agentActivity');
    expect(fnNames(agentWatch, ['AgentActivityWatcher', 'isAgentLine', 'agentOfFile', 'mainStringDiff'])).toEqual([]);
    expect([agentWatch.AGENT_ACTIVITY_THROTTLE_MS, agentWatch.AGENT_SEED_BYTES, agentWatch.AGENT_SEED_RECENT_MS, agentWatch.AGENT_SEED_MAX_FILES,
      agentWatch.AGENT_ACTIVITY_MAX_AGENTS, agentWatch.AGENT_ACTIVITY_TICK_MS]).toEqual([250, 64 * 1024, 15 * 60_000, 32, 64, 5_000]);
    expect(agentWatch.SNAPSHOT_PREFETCH_GRACE_MS).toBe(1_000);
    // §5.8f page snapshots and read windows: no electron at import time (the capturer takes Electron's objects as arguments)
    const snaps = await import('../../src/main/agents/PageSnapshots');
    expect(fnNames(snaps, ['PageSnapshots', 'snapshotImageUrl', 'snapshotUrlPolicy', 'snapshotTestOverride'])).toEqual([]);
    expect([snaps.SNAPSHOT_CACHE_MAX, snaps.SNAPSHOT_TTL_MS, snaps.SNAPSHOT_TIMEOUT_MS, snaps.SNAPSHOT_CONCURRENCY, snaps.SNAPSHOT_QUEUE_MAX])
      .toEqual([40, 10 * 60_000, 8_000, 2, 6]);
    expect(snaps.SNAPSHOT_ID_RE.source).toBe('^[0-9a-f]{32}$');
    const capturer = await import('../../src/main/agents/offscreenCapturer');
    expect(fnNames(capturer, ['createOffscreenCapturer', 'chromeLikeUserAgent'])).toEqual([]);
    expect(capturer.SNAPSHOT_PARTITION).toBe('mux-page-snapshots');
    const snapProtocol = await import('../../src/main/agents/snapshotProtocol');
    expect(fnNames(snapProtocol, ['snapshotResponse'])).toEqual([]);
    expect(snapProtocol.SNAPSHOT_HOST).toBe('snapshot');
    const readWin = await import('../../src/main/agents/readWindow');
    expect(fnNames(readWin, ['readWindow'])).toEqual([]);
    expect(readWin.READ_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(fnNames(await import('../../src/main/agents/secretFiles'), ['isSecretPath', 'containsSecret'])).toEqual([]);
    // §5.8f the snapshot browser's pinning proxy: the only way out of its session
    const proxy = await import('../../src/main/agents/snapshotProxy');
    expect(fnNames(proxy, ['startSnapshotProxy', 'pinnedLookup'])).toEqual([]);
    expect([proxy.SNAPSHOT_PROXY_HOST, proxy.SNAPSHOT_PROXY_MAX_BYTES, proxy.SNAPSHOT_PROXY_IDLE_MS, proxy.SNAPSHOT_PROXY_CONNECT_MS, proxy.SNAPSHOT_PROXY_MAX_CONNECTIONS, proxy.LOCAL_ADDRESS])
      .toEqual(['127.0.0.1', 24 * 1024 * 1024, 15_000, 5_000, 48, 'ELOCALADDRESS']);
    // agent browser (§5.19)
    expect(fnNames(await import('../../src/main/browser/BrowserProfiles'), ['BrowserProfiles'])).toEqual([]);
    expect(fnNames(await import('../../src/main/browser/AgentBrowser'), ['AgentBrowser', 'BrowserSession'])).toEqual([]);
    expect(fnNames(await import('../../src/main/browser/browserTools'), ['browserToolList', 'browserToolSite', 'runBrowserTool'])).toEqual([]);
    expect(fnNames(await import('../../src/main/browser/chrome'), ['findChrome', 'agentChromeArgs', 'chromeUserAgent', 'signInChromeArgs', 'profileInUse'])).toEqual([]);
    // §5.19a the in-app browser (TF 5.14)
    expect(fnNames(await import('../../src/main/browser/BrowserSession'), ['BrowserSession', 'openBackgroundPage', 'targetIdOf'])).toEqual([]);
    expect(fnNames(await import('../../src/main/browser/TabDriver'), ['TabDriver', 'jpegSize', 'buttonFromButtons'])).toEqual([]);
    expect(fnNames(await import('../../src/main/browser/Viewer'), ['Viewer', 'FrameThrottle', 'newViewerState'])).toEqual([]);
    expect(fnNames(await import('../../src/main/browser/keys'), ['cdpKeyParams', 'macCommandsFor', 'commandCodeOf', 'isClipboardCombo'])).toEqual([]);
    expect(fnNames(await import('../../src/main/browser/clipboard'), ['runClipboard', 'focusedFrame'])).toEqual([]);
    expect(fnNames(await import('../../src/main/browser/favicons'), ['pickIcon', 'fetchIconDataUrl', 'cachedIconFetcher', 'pinnedIconFetch', 'checkedLookup', 'isLocalAddress'])).toEqual([]);
    const agentBrowser = await import('../../src/main/browser/AgentBrowser');
    const session = await import('../../src/main/browser/BrowserSession');
    expect(agentBrowser.BrowserSession).toBe(session.BrowserSession);   // re-exported, one class
    expect(fnNames(await import('../../src/main/browser/mcpServer'), ['McpServerSession', 'listedTool'])).toEqual([]);
    // integration (§5.10): the service graph, the handlers and the menu load without electron
    expect(fnNames(await import('../../src/main/services'), ['createServices', 'backfillRoutineRuns'])).toEqual([]);
    const handlers = await import('../../src/main/ipc/handlers');
    expect(fnNames(handlers, ['createHandlers', 'assertExternalUrl', 'assertAbsolutePath', 'assertAppRoute'])).toEqual([]);
    // §5.10 session windows: the pure core
    expect(fnNames(await import('../../src/main/windows/registry'), ['createWindowRegistry'])).toEqual([]);
    const geometry = await import('../../src/main/windows/geometry');
    expect(fnNames(geometry, ['workAreaAt', 'clampInto', 'placeAtCursor', 'cascadeFrom', 'pointerOutside', 'sessionWindowBounds'])).toEqual([]);
    expect([geometry.TITLE_BAR_HEIGHT, geometry.CASCADE_STEP]).toEqual([40, 28]);
    expect(fnNames(await import('../../src/main/windows/audience'), ['eventAudience', 'startupAudience', 'hostOwnerIn', 'hears'])).toEqual([]);
    const carry = await import('../../src/main/windows/carry');
    expect(fnNames(carry, ['createCarryStore'])).toEqual([]);
    expect(carry.CARRY_STORE_MAX).toBe(64);
    expect(handlers.EXTERNAL_URL_PROTOCOLS).toEqual(['https:', 'http:', 'mailto:']);
    expect(fnNames(await import('../../src/main/menu'), ['buildAppMenuTemplate', 'buildDockMenuTemplate'])).toEqual([]);
    expectTypeOf<MenuMod.AppMenuOptions>().toEqualTypeOf<{
      appName: string; dev: boolean; send(action: MenuAction): void; openExternal(url: string): void; sessionWindows?: boolean;
      window?: MenuMod.MenuWindowKind; sessionGone?: boolean; interruptible?: boolean; moveBackTo?: 'main' | 'project'; showMainWindow(): void;
      moveBack(): void }>();
    expectTypeOf<MenuMod.MenuWindowKind>().toEqualTypeOf<'main' | 'session' | 'project'>();
    expectTypeOf<typeof MenuMod.buildDockMenuTemplate>().toEqualTypeOf<(o: Pick<MenuMod.AppMenuOptions, 'showMainWindow'>) => MenuItemConstructorOptions[]>();
    expect(fnNames(await import('../../src/main/git/gitBinary'), ['resolveGitBinary', 'xcodeSelectOk', 'gitSearchDirs'])).toEqual([]);
    const windowState = await import('../../src/main/windowState');
    expect(fnNames(windowState, ['restoreBounds', 'migrateWindowState', 'withMainFrame', 'withSessionRecord', 'sessionWindowRecord', 'lastSessionWindowSize'])).toEqual([]);
    expect([windowState.MIN_SESSION_WINDOW_SIZE, windowState.DEFAULT_SESSION_WINDOW_SIZE, windowState.SESSION_WINDOW_RECORDS_MAX])
      .toEqual([{ width: 560, height: 480 }, { width: 1100, height: 760 }, 24]);
    expect(fnNames(await import('../../src/main/claude/keychain'), ['createJsonFileKeychain'])).toEqual([]);
    const naming = await import('../../src/main/accounts/naming');
    expect(naming.ACCOUNT_PALETTE).toEqual(['#D97757', '#8C7AE6', '#4E9F72', '#5B8DEF', '#C99A45', '#D66BA0']);
  });
});
