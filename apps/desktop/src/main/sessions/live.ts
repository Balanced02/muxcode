// One conversation's live entry in SessionManager (docs/ARCHITECTURE.md §5.8): its LiveSessionState, the transcript items, the turn and
// queue bookkeeping, and the engine that runs it — Claude's process (`proc`) or another provider's driver (`agent`, grok design D1), never
// both (§0 rule 6). Only SessionManager reads or writes one.

import type { ChatItem } from '@shared/chat';
import type { ComputerSessionState } from '@shared/computer';
import type { LimitBlock, LiveSessionState, McpServerInfo, PermissionMode, PermissionRequest, QueuedMessage, Segment, SlashCommandInfo } from '@shared/models';
import type { BackgroundState } from '@shared/transcript/background';
import type { TranscriptState } from '@shared/transcript/reducer';
import type { AgentDriver } from '../agent/types';
import type { McpServerSession } from '../browser/mcpServer';
import type { ClaudeProcess } from '../claude/ClaudeProcess';
import type { StartupFailure } from '../claude/startupFailure';
import type { ComputerAccessAnswer } from './SessionManager';

export interface Live {
  id: string;
  state: LiveSessionState;
  /** §5.8f: tool calls the CLI reported denying without a prompt (system/permission_denied), newest last, at most DENIED_KEPT. */
  deniedCalls?: string[];
  tx: TranscriptState;
  loaded: boolean;
  loading?: Promise<void>;
  /** historyKey() of the transcripts the items were loaded from: an idle session re-reads them only when it changed (checkFresh). */
  historyKey?: string;
  /** The loaded items went stale (a terminal or another app continued the session): the reload replaces them with a `reset`. */
  stale?: boolean;
  /** refreshHistory in progress, and whether another store change asked for one meanwhile. */
  refreshing?: Promise<void>;
  refreshAgain?: boolean;
  /** Claude's process (grok design D1): every Claude-only control request reads it. Set only by spawnProcess, cleared only by onExit. */
  proc?: ClaudeProcess;
  /**
   * Another provider's driver (grok design D1; agent/types.ts), never set beside `proc`: one engine per session (§0 rule 6). Nothing
   * sets it yet (the Grok spawn comes with Grok sessions); the generic guards already read it through agentAlive.
   */
  agent?: AgentDriver;
  starting?: Promise<void>;
  /** The segment the current (or last) process writes. */
  segment?: Segment;
  /**
   * Grok segments this conversation is known to have sent a prompt on: a prompt of this run, or a user item its history held when read
   * (loadHistory). A reload that finds the session folder gone forgets none of them, so a resume of one fails closed (grok design D13)
   * instead of opening a new session with its id (spawnGrok `transcriptWritten`).
   */
  sentOn?: Set<string>;
  /** The segment was created by the current process (its transcript path is confirmed after a turn). */
  newSegment: boolean;
  /** `<profile>/projects/<slug>` from system/init memory_paths.auto: a hint only (auto memory uses the git-root slug, TF 3.1). */
  memoryProjectDir?: string;
  lockSid?: string;
  stopping: boolean;
  switching: boolean;
  /** `stop` ran while a switch was in flight: continueOn must not start (or keep) its target (archive / project removal). */
  switchAborted?: boolean;
  /** A turn is in progress (independent of the phase, which reads `switching`/`limited`/`error` while a turn may still run). */
  turnRunning: boolean;
  /**
   * The uuids of the prompts MuxCode wrote that no `result` has named yet (`user_message_uuids`, TF 5.4). MuxCode's turn ends when this
   * empties: a send-now's preempted turn ends first and names only the earlier prompt (§5.8 turn binding).
   */
  outstanding: Set<string>;
  /**
   * Cards no turn's end takes away (§5.8 phases): a subagent's ask (can_use_tool `agent_id`; a background agent's outlives the turn and can
   * come after its result, TF 5.4) and any card that came with no CLI turn running — then shown and answerable, but no turn: the phase
   * stays where it was. The CLI withdraws one it no longer wants (control_cancel_request); the process exiting clears them.
   */
  keptAsks?: Set<string>;
  /** system/init `capabilities` of the current process (TF 5.3): SEND_NOW_CAPABILITY picks the send-now path (§5.8 message queue). */
  capabilities?: string[];
  /** A respawn deferred behind background work: the check that runs it once the work has ended (WAKE_GRACE_MS). */
  respawnTimer?: NodeJS.Timeout;
  /** A prompt of this turn went out and the owner has not been told how it ended: armed by writeUser, spent once (§5.8b). */
  turnNotify?: boolean;
  /**
   * A prompt went out (writeUser) and the CLI has not acknowledged it yet: no `running` / `requires_action` and no `result` since. An
   * `idle` now is the PREVIOUS turn's trailing one, which crossed the prompt in the pipes — the CLI says idle once its queue is empty
   * (TF 5.4), and MuxCode writes the next prompt the moment a `result` arrives (a queued message, or an owner quick on the keys). Taken
   * as this turn's end it would mark the running turn idle, flush the queue into it and ring "Claude finished" too early (§5.8b).
   */
  awaitingStart?: boolean;
  authFailed: boolean;
  /**
   * The API accepted a request of this turn (a `stream_event` `message_start`; a driver's `answered` event) since its last result and
   * since the account's last authentication_failed: the turn's result clears the account's lost sign-in ('auth-ok', §5.6).
   */
  apiAnswered?: boolean;
  /** A rejected rate_limit_event of the current turn (TF 4.5: the turn's result decides). */
  lastEventBlock?: LimitBlock;
  /** uuid of the current turn's API error assistant frame (the limit item id, same as its JSONL record). */
  lastErrorUuid?: string;
  /** The start-up failure this process reported before it exited (TF 5.15; buildChildEnv asks for it): the start's error says it. */
  startupFailure?: StartupFailure;
  /** `${file}\n${path}` of every skipped settings file already noted in this conversation's transcript (noteSkippedSettings). */
  settingsWarned?: Set<string>;
  /** First result of a continuation: record its cache creation tokens (TF 3.4 prompt cache). */
  pendingCost?: { segmentId: string };
  denied: Set<string>;
  pendingItems: Map<string, ChatItem>;
  /** Item ids the reducer retracted since the last flush (session.items removedIds). */
  pendingRemoved: Set<string>;
  flushTimer?: NodeJS.Timeout;
  resumeTimer?: NodeJS.Timeout;
  /** Background-work reducer state for the current process epoch (sub-agents/workflows/background tasks from live frames; §B). */
  bg: BackgroundState;
  /** session.background throttle: the scheduled emit and the last emit time. */
  bgTimer?: NodeJS.Timeout;
  bgLastEmit?: number;
  /**
   * Background commands of this process the owner handed to a MuxCode terminal, by task id, with that terminal (noteLimitHandoff): the
   * summary's time limit leaves them out while the terminal lives (§5.8 summaries). Reset with `bg`, whose task ids it names.
   */
  limitHandoffs?: Map<string, string>;
  mcpBase?: McpServerInfo[];
  mcpInit?: unknown;
  turnWaiters: (() => void)[];
  accountActive?: string;
  /** The current process was spawned WITH `--allow-dangerously-skip-permissions` (research §Bypass): only such a process can enter
   *  bypassPermissions live; one without it must be respawned with the flag. */
  spawnedWithBypassFlag?: boolean;
  /** The process whose Claude in Chrome connection was checked after its init (the automatic check runs once per process). */
  chromeCheckedProc?: ClaudeProcess;
  /** The agent browser's MCP server for the running process (declared in its initialize), and the sites approved in this session. */
  browserMcp?: McpServerSession;
  browserSites?: Set<string>;
  /** The site each agent browser call MuxCode allowed was checked against, by tool_use id, until the call runs (checked again then). */
  browserCallSites?: Map<string, string | undefined>;
  /** The site of each agent browser card still waiting, by request id (recorded for its call when allowed). */
  browserAsks?: Map<string, string | undefined>;
  /** Computer control's MCP server for the running process (declared in its initialize), and its cards waiting for the owner. */
  computerMcp?: McpServerSession;
  computerAsks?: Map<string, { request: PermissionRequest; resolve: (a: ComputerAccessAnswer) => void }>;
  /** The latest computer state ComputerService published for the session (no pixels); `connected` is added from computerMcp. */
  computerState?: ComputerSessionState;
  /** The `--permission-mode` the current process was LAUNCHED with: onInit reconciles only a CLI decline of THIS (not a mode the user
   *  has since queued for the next respawn). */
  launchedPermissionMode?: PermissionMode;
  /**
   * A respawn deferred to the next idle boundary (bypass gate on/off, Chrome, the agent browser, computer control): run by
   * maybeRunPendingRespawn, never mid-turn and never while background work runs (a restart would end it, TF 5.8).
   */
  pendingRespawn?: { note: string };
  /** Counts the stops the owner asked for (stop, releaseForTerminal): a respawn already stopping the old process starts no new one after one. */
  stops?: number;
  /**
   * The tool calls sub-agents made, by tool_use id, to the agent's id (`agent_id` on a forwarded sub-agent's assistant frame, TF 5.8): a
   * computer card one of them raises is that agent's, not the turn's (askComputer). Per process, bounded.
   */
  agentToolUses?: Map<string, string>;
  /**
   * The current process runs the owner's settings-file ultracode paired with xhigh by MuxCode, or found at xhigh already
   * (alignSettingsUltracode), which stored nothing: a model change re-clamps that xhigh, not Conversation.effort (syncEffort). Cleared by
   * an explicit effort or ultracode pick and by the next start (which pairs again if the file still asks for it).
   */
  settingsUltracode?: boolean;
  /** The in-flight respawn (stop + resume with new launch flags); guards against overlapping respawns. */
  respawning?: Promise<void>;
  /** Messages sent while a turn ran, held until it ends (§5.8 message queue); mirrored to state.queuedMessages. */
  queue: QueuedEntry[];
  /**
   * An interrupt with `holdQueue` (a window that does not hold the session stopped it, §6 session windows): no turn end, idle or respawn
   * sends the queue. The owner's next send (queued or not) ends it, and so does an empty queue.
   */
  queueHeld?: boolean;
  /** The slash commands of the latest process (initialize.commands, replaced by system/commands_changed); kept after it exits. */
  commands?: SlashCommandInfo[];
}

/** A queued message, and whether MuxCode wrote it (a scheduled resume's prompt): only the owner's own words carry origin human (TF 5.4). */
export interface QueuedEntry extends QueuedMessage { generated?: boolean }
