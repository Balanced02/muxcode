// The agent seam (docs/ARCHITECTURE.md §5.8 "The agent seam", grok design D1-D3): what SessionManager needs of an agent that is not
// Claude Code. Main-only types, no code.
//
// Claude stays `Live.proc` (a ClaudeProcess, byte for byte): every Claude-only control request reads it, and it is never set for another
// provider, so those requests fail closed there. Any other provider runs on `Live.agent`, an AgentDriver: a closed union, Grok's,
// Copilot's and Codex's. A new provider adds a member, and tsc lists every place that has to handle it. A driver never hands
// SessionManager a provider's raw frames: it reduces them itself and reports AgentEvents, which SessionManager routes to the same tails
// Claude's frames reach (onAgentEvent).

import type { AgentProvider } from '@shared/providers';
import type { ChatItem } from '@shared/chat';
import type { GrokBillingInfo } from '@shared/grok/wire';
import type {
  AccountModel, EffortLevel, LimitBlock, McpServerInfo, PermissionRequest, Segment, SlashCommandInfo, UsageWindow,
} from '@shared/models';
import type { ToolImageSink, TranscriptState } from '@shared/transcript/reducer';

export type { JsonRpcId } from '@shared/acp/types';

/** One queued message of a prompt batch: its queue id (the echoed user item's id) and whether the owner wrote it (TF 5.4 origin human). */
export interface PromptPart { uuid: string; text: string; human: boolean }

/** What every non-Claude driver offers SessionManager. Claude's ClaudeProcess is deliberately not one (grok design D1). */
export interface AgentDriverCore {
  readonly provider: Exclude<AgentProvider, 'claude'>;
  readonly pid?: number;
  readonly exited: boolean;
  /** The agent CLI's session id, which the segment records as `claudeSessionId` (the name is kept, §2e). */
  readonly sessionId: string;
  /** stop()'s grace between EOF and SIGTERM (grok 4000, TF 10.5, grok design D21). */
  readonly exitGraceMs: number;
  /** What the session was opened with (`_meta.yoloMode`, `_meta.autoMode`, TF 10.7): a mode change compares against it to restart. */
  readonly launched: { yolo: boolean; auto: boolean };
  /** One prompt request for the batch; returns the echoed user items (one per part); undefined = the input is closed. */
  prompt(tx: TranscriptState, parts: PromptPart[], o: { segmentIndex: number; now: number }): ChatItem[] | undefined;
  /** Cancels the running turn: `session/cancel`, pending cards answered `cancelled` and reported as ask_withdrawn events. */
  interrupt(): void;
  stop(o: { cancelWaitMs: number; graceMs: number }): Promise<void>;
  setModel(model: string): Promise<void>;
  /** Sets the level and returns the readback: the level the agent applied, null for its default, undefined when it did not say. */
  setEffort(level: EffortLevel | null): Promise<EffortLevel | null | undefined>;
  /** The session's models (its configOptions), else []. */
  models(): AccountModel[];
  answer(requestId: string, choice: { kind: 'allow_once' | 'reject_once' } | { optionId: string }): void;
  stderrTail(): string;
}

/** Grok's driver (main/grok/GrokDriver.ts, grok design §4): the core plus the weekly credits read (`_x.ai/billing`, TF 10.8). */
export interface GrokDriverApi extends AgentDriverCore {
  readonly provider: 'grok';
  billing(timeoutMs: number): Promise<GrokBillingInfo | undefined>;
}

/**
 * Copilot's driver (main/copilot/CopilotDriver.ts). Model and effort are launch flags, so setModel and setEffort throw.
 * `launchedModel` / `launchedEffort` are null when the flag was omitted. `launched.yolo` is whether `--allow-all` was passed;
 * `launched.auto` is always false.
 */
export interface CopilotDriverApi extends AgentDriverCore {
  readonly provider: 'copilot';
  readonly launchedModel: string | null;
  readonly launchedEffort: EffortLevel | null;
}

/** Codex's driver (main/codex/CodexDriver.ts). Model and effort ride on the next `turn/start` (TF 13.8), so neither restarts it. `launched.yolo` is Bypass. */
export interface CodexDriverApi extends AgentDriverCore {
  readonly provider: 'codex';
}

/** A closed union: a provider adds a member. */
export type AgentDriver = GrokDriverApi | CopilotDriverApi | CodexDriverApi;

/**
 * How a driver's process ended once its session was open (the driver's `onExit`, beside its events: SessionManager.processGone's input,
 * as ClaudeProcess's exit is onExit's). A start that fails rejects instead and reports no exit.
 */
export interface AgentExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** MuxCode asked for it (stop), or the process exited 0 with no turn running; otherwise it is an error. */
  exitedCleanly: boolean;
  /** "Grok exited unexpectedly (code 1)" and the last stderr lines, redacted: the session's lastError when not clean. */
  crashText: string;
}

/** How a turn ended, as the driver saw it (grok design §4.5). */
export interface TurnEnd {
  /** The PromptPart uuids this turn ran; [] = a turn the agent started by itself. */
  promptIds: string[];
  stopReason: 'end_turn' | 'cancelled' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'error';
  isError: boolean;
  cancelledBy?: 'user' | 'permission_rejected';
  errorText?: string;
  /** The account's limit this turn hit, confirmed (grok design D9). */
  limit?: LimitBlock;
  /** A limit-shaped failure that is not the account's (an overload, a 503/529 class error, TF 10.8). */
  transient?: boolean;
  /** The API answered this turn (a message, thought or new call arrived): the sign-in works (§5.6 auth-ok). */
  answered: boolean;
}

/** What a driver reports; SessionManager.onAgentEvent routes each to the tail Claude's frames reach. */
export type AgentEvent =
  | { type: 'items'; changed: ChatItem[]; removed?: string[]; urgent: boolean }
  | { type: 'turn_started' }
  /**
   * The turn's first answer (a message, thought or new call): the API accepted its request, once per turn, as Claude's `message_start`
   * says (§5.6). A lost sign-in on the account after it resets what it proved; the rest of the turn's reply does not prove it again.
   */
  | { type: 'answered' }
  | { type: 'turn_ended'; end: TurnEnd }
  | { type: 'ask'; request: PermissionRequest; fromAgent: boolean }
  | { type: 'ask_withdrawn'; requestId: string }
  | { type: 'session_id'; sessionId: string; transcriptPath: string }
  | { type: 'model'; model: string }
  | { type: 'effort_applied'; effort: EffortLevel | null }
  | { type: 'title'; title: string }
  | { type: 'commands'; commands: SlashCommandInfo[] }
  | { type: 'context'; tokens?: number; window?: number }
  | { type: 'cost'; totalUsd: number }
  | { type: 'usage'; windows: UsageWindow[]; subscriptionType?: string }
  | { type: 'background'; running: number }
  | { type: 'mcp_servers'; servers: McpServerInfo[] }
  | { type: 'auth_failed'; text: string }
  /** The session cannot go on safely (a yolo mismatch, grok design D12): SessionManager stops the engine, phase `error`. */
  | { type: 'fatal'; text: string }
  | { type: 'notice'; level: 'info' | 'warn' | 'error'; text: string };

/**
 * One provider's reader of a segment's transcript on disk (sessions/segmentReaders.ts `readerFor`). Every SessionManager and
 * TerminalManager read of a segment's transcript goes through one, so a Grok segment never reaches a Claude reader (grok design §5).
 */
export interface SegmentReader {
  /** The segment's items, less the records whose uuid is in `skip` (fork duplicates), and the uuids of its records (the next fork's skip). */
  items(seg: Segment, skip: ReadonlySet<string>, o: { images?: ToolImageSink }): Promise<{ items: ChatItem[]; uuids: string[] }>;
  /**
   * The transcript's tail: the agent's own title (`titleIsUser` when the owner named it), the newest real model, the context size of the
   * newest request, and with `o.items` the tail's items (for an activity line). Read from `seg.transcriptPath`.
   */
  tail(seg: Segment, o?: { items?: boolean }): Promise<{ title?: string; titleIsUser?: boolean; model?: string; contextTokens?: number; items?: ChatItem[] }>;
  /** A change signature of everything `items` reads ('-' parts for what is missing): equal keys, equal items. */
  statKey(seg: Segment): Promise<string>;
  /** statKey, synchronously: SessionManager takes the history key as a process exits, before another writer can start (§5.8). */
  statKeySync(seg: Segment): string;
  /** Where the transcript is on disk: its recorded path, else found by the session id in the account's home; undefined when never written. */
  /** `copilotSessionsRoot` / `codexSessionsRoot`: `<userData>/…-sessions`, where such a segment's file is looked for; the other readers ignore them. */
  locate(seg: Segment, home: string, o?: { copilotSessionsRoot?: string; codexSessionsRoot?: string }): Promise<string | undefined>;
}
