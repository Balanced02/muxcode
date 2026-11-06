// The Grok engine (docs/ARCHITECTURE.md §5.4c; grok design §4, D10-D14, D19-D21, D25-D27, R1; TF 10.3-10.8, 10.12): one AcpProcess
// running exactly `grok agent --no-leader stdio` (D30) for one Grok session, reduced to the AgentEvents SessionManager routes to the tails
// Claude's frames reach (agent/types.ts). Grok's own frames never leave this module.
//
// start(), under the home's mutex (D14: every grok start rewrites auth.json, TF 10.3):
//   1. preflight, nothing spawned: `<home>/auth.json` is stat'ed (never opened, §0 rule 1) — none is a signed-out home (D13): an
//      auth_failed event and GrokStartError('signed_out'); the session folder exists; a resume opens only a session whose folder this home
//      holds (`grokSessionDirExists`: an id the home does not have is looked up on xAI's server and can start a sign-in, TF 10.3, 10.4),
//      under grokCwd's own spelling (`grokSessionCwdElsewhere`: `/tmp/x` is not `/private/tmp/x` to grok, TF 10.13);
//      and the R1 check of the Claude settings Grok obeys over ACP (readInheritedPermissionModes: only `permissions.defaultMode`);
//   2. spawn with buildChildEnv's Grok recipe plus a `GROK_CONFIG` overlay naming the model and effort the session starts with (TF 10.12:
//      honoured by session/new and written nowhere, so the home's own default is never clobbered, D20);
//   3. `initialize`: protocol 1, and `_meta.defaultAuthMethodId` must be `cached_token` before any session/* (D13, TF 10.3);
//   4. open, always with boolean `_meta.yoloMode` and `_meta.autoMode` (D11; yolo only for Bypass with the Settings opt-in, auto never):
//      `session/new` with MuxCode's UUIDv7 as `_meta.sessionId` (D19), or `session/resume` with the segment's grokCwd byte for byte
//      (TF 10.4), falling back to `session/load` on -32601/-32602 with its replay dropped (history comes from updates.jsonl, §5);
//   5. a model or effort the session did not open on (a resume, or an overlay a later CLI ignores) is set with set_config_option, which
//      persists in the home (TF 10.5): only for a pick of the owner's that differs from the session's value (D20).
// Turns: one `session/prompt` per batch, a text block per queued message and an image block per image @mention (TF 10.12: multi-block
// prompts work; grok advertised promptCapabilities.image:false up to 1.0.62 (true on 1.0.77, TF 10.14) and still accepts image blocks, TF 10.5); every session update goes
// through the ACP reducer (@shared/transcript/acp, grokToolView); the prompt's answer, which comes last (TF 10.5), ends the turn. A limit
// candidate is confirmed with `_x.ai/billing` before it blocks the account (TF 10.8, R3); after each turn the credits are read again,
// at most once a minute, and reported as a `usage` event. Cards: `session/request_permission` (its id may be 0) is a card whose Deny ends
// the turn (D26) and whose only lasting answer is an `allow_always` option ending in `-session` (D27). The yolo watch (D12) stops a
// session whose always-approve differs from what MuxCode asked. Stop (D21): session/cancel, session/close (≤ 1 s), EOF, the 4 s grace,
// SIGTERM, SIGKILL 2 s later.
//
// SessionManager sets `live.agent` to the driver BEFORE it awaits start(), so the events start() emits (the sign-in loss, the model, the
// commands, notices) reach onAgentEvent, which drops a driver the session does not run.

import { constants as fsConstants, promises as fsp } from 'node:fs';
import path from 'node:path';
import type { ChatItem } from '@shared/chat';
import { ACP_AUTH_REQUIRED, JSONRPC_INVALID_PARAMS, JSONRPC_METHOD_NOT_FOUND, permissionOptionsOf, sessionIdOf, type AcpPermissionOption, type JsonRpcId } from '@shared/acp/types';
import { EFFORT_LEVELS } from '@shared/effort';
import { normaliseGrokTool, grokToolView } from '@shared/grok/tools';
import { decodeBilling, decodeSessionsChanged, GROK_SESSION_UPDATE_METHODS, isReplayUpdate, xaiUpdateOf, type GrokBillingInfo } from '@shared/grok/wire';
import type {
  AccountModel, EffortLevel, InheritedPermissionMode, McpServerInfo, McpServerStatus, PermissionMode, PermissionRequest,
} from '@shared/models';
import { ACP_OPTION_SUGGESTION, type AcpOptionSuggestion } from '@shared/permissions';
import { effectiveModeFor, GROK_BYPASS_VERIFIED, grokSlashRefusal } from '@shared/providers';
import { acpContentText, applyAcpUpdate, echoAcpPrompt, type AcpToolCall, type AcpTranscriptState, type AcpTurn } from '@shared/transcript/acp';
import type { TranscriptState } from '@shared/transcript/reducer';
import { classifyGrokTurn, grokLimitCandidate, isGrokLimitReply, windowsFromGrokBilling, type GrokBilling, type GrokTurnSignals } from '@shared/usage/grokUsage';
import { AcpProcess, AcpRequestError, ACP_EXIT_GRACE_MS } from '../acp/AcpProcess';
import type { AgentEvent, AgentExit, GrokDriverApi, PromptPart, TurnEnd } from '../agent/types';
import { isSecretPath } from '../agents/secretFiles';
import type { CliRegistrar } from '../claude/ClaudeProcess';
import { redactForUi, stderrForUi } from '../claude/stderrForUi';
import { buildChildEnv } from '../env/childEnv';
import { GROK_AGENT_ARGS, GROK_TESTED_VERSION } from './binary';
import { grokPromptBlocks } from './promptImages';
import { homeMutex, type HomeMutex } from './homeMutex';
import {
  grokAuthFileExists, grokHomeDir, grokSessionCwdElsewhere, grokSessionDirExists, grokSessionsDir, grokUpdatesPath, GROK_DEFAULT_HOME_NAME,
  GROK_UPDATES_FILE, locateGrokUpdatesPath,
} from './paths';
import {
  GROK_ACP_PROTOCOL_VERSION, GROK_CACHED_TOKEN, GROK_INITIALIZE_PARAMS, GROK_INITIALIZE_TIMEOUT_MS, grokCommandsFromList, grokModelsFromState,
} from './probe';

/** session/new, resume and load: up to 13 setup phases come first (TF 10.5). */
export const GROK_OPEN_TIMEOUT_MS = 60_000;
/** session/set_config_option. */
export const GROK_CONFIG_TIMEOUT_MS = 10_000;
/** session/close before EOF; its errors are ignored (D21; TF 10.12: it answers in about 650 ms). */
export const GROK_CLOSE_TIMEOUT_MS = 1_000;
/** `_x.ai/billing` (D29). */
export const GROK_BILLING_TIMEOUT_MS = 15_000;
/** The credits are read after a turn at most this often (D14). A limit candidate's confirmation is not throttled. */
export const GROK_BILLING_INTERVAL_MS = 60_000;
/** A signed-out start: stdin closed, then this long before SIGTERM (D13). Also any other failed start. */
export const GROK_FAILED_START_KILL_MS = 1_000;
/** The levels Grok's models offer (TF 10.5: `xhigh | high | medium | low`); `max` is Claude's only. */
export const GROK_EFFORT_LEVELS: readonly EffortLevel[] = ['low', 'medium', 'high', 'xhigh'];
/** The overlay env var grok reads its config from (TF 10.12). */
export const GROK_CONFIG_ENV = 'GROK_CONFIG';
/** A Claude settings file larger than this is not read (it is not one). */
export const INHERITED_SETTINGS_MAX_BYTES = 1024 * 1024;
/** The opening of a turn's reply kept to recognise a limit text shown as the reply (isGrokLimitReply). */
const REPLY_OPENING_CHARS = 2_000;

/** The way on a Grok session that can't be resumed gets (its folder gone from the home, or held under another spelling of its path). */
export const GROK_FRESH_SESSION_WAY_ON = 'Use /clear to start a fresh Grok session here, or continue it on another account.';
/** The way on when the folder a Grok session ran in is gone. */
export const GROK_FOLDER_MOVED_WAY_ON = 'Move the folder back to resume it, or continue it on another account.';

/** What `auth_failed` says for a home without a sign-in (D13); SessionManager shows its own "<alias> needs to sign in again". */
export const GROK_SIGNED_OUT_TEXT = 'Grok says this account is signed out';

export type GrokStartFailure = 'signed_out' | 'protocol' | 'session_missing' | 'path_moved' | 'inherited_bypass' | 'spawn' | 'stopped' | 'failed';

/**
 * Why start() failed; the process is gone (or never ran) when it rejects. `signed_out` was reported as an `auth_failed` event first:
 * SessionManager has marked the lost sign-in already. `stopped`: stop() came first.
 */
export class GrokStartError extends Error {
  constructor(readonly kind: GrokStartFailure, message: string) {
    super(message);
    this.name = 'GrokStartError';
  }
}

export interface GrokDriverOptions {
  binary: string;
  /** The account's GROK_HOME, byte for byte; null = unset (`<home>/.grok`, §0 rule 2). */
  configDir: string | null;
  /** HOME for the child: where `~/.grok` and the `~/.claude` Grok obeys are (R1). */
  home: string;
  baseEnv: Record<string, string | undefined>;
  accountId: string;
  /** 'new': session/new with `sessionId`. 'resume': the segment's session after a restart. */
  mode: 'new' | 'resume';
  /** MuxCode's UUIDv7 (D19) for a new session, the segment's `claudeSessionId` for a resume. */
  sessionId: string;
  /** The exact cwd string session/new got; resume and load repeat it byte for byte, never a realpath (TF 10.4). */
  grokCwd: string;
  /**
   * resume only: whether anything was ever sent on the segment. A segment whose session folder is missing opens a new session with the
   * same id when false (nothing was lost); when true (the default) the start fails `session_missing` (D13).
   */
  transcriptWritten?: boolean;
  /** The conversation's stored mode: run as effectiveModeFor('grok', …) (D10). */
  permissionMode: PermissionMode;
  /** Settings › allowBypassPermissions: Bypass needs it (§0 rule 4). */
  allowBypass: boolean;
  /** `agentSettings.grok` (D20): what the session starts with, through the GROK_CONFIG overlay. Absent = the home's own default. */
  model?: string;
  effort?: EffortLevel | null;
  /** The session's transcript state (`live.tx`): the reducer runs on it. */
  transcript: () => TranscriptState;
  segmentIndex: () => number;
  onEvent: (e: AgentEvent) => void;
  /** The process ended after the session opened (SessionManager.processGone). Not called for a start that rejects. */
  onExit?: (e: AgentExit) => void;
  /** The crash registry (§5.4): the chat agent is recorded while it runs. */
  registry?: CliRegistrar;
  mutex?: HomeMutex;
  /** Item and limit timestamps (epoch ms). */
  now?: () => number;
  billingIntervalMs?: number;
}

/** Always-approve for a launch (D10): Bypass, with the Settings opt-in, once the TF 10.12 round trip proved it. autoMode is never sent true. */
export function grokYoloFor(mode: PermissionMode, allowBypass: boolean): boolean {
  return GROK_BYPASS_VERIFIED && allowBypass && effectiveModeFor('grok', mode) === 'bypassPermissions';
}

/**
 * The GROK_CONFIG overlay a start carries (TF 10.12): `{"models":{"default":<id>,"default_reasoning_effort":<level>}}` with only what is
 * chosen, so session/new opens on it and nothing is written into the home (D20). undefined when nothing is chosen: the home's default.
 */
export function grokConfigOverlay(model: string | undefined, effort: EffortLevel | null | undefined): string | undefined {
  const models: Record<string, string> = {};
  if (typeof model === 'string' && model.trim()) models.default = model;
  if (effort && GROK_EFFORT_LEVELS.includes(effort)) models.default_reasoning_effort = effort;
  return Object.keys(models).length > 0 ? JSON.stringify({ models }) : undefined;
}

/** What MuxCode says of prompt_complete's non-limit error kinds (TF 10.5), after "Grok's turn failed: ". */
const GROK_ERROR_KIND_TEXTS: Readonly<Record<string, string>> = {
  api: "Grok's API returned an error",
  idle_timeout: 'the model stopped responding',
  empty_response: 'the model sent an empty reply',
  serialization: "Grok couldn't read the model's reply",
  max_tokens_truncation: 'the reply was cut off at the output limit',
};

/** "the model sent an empty reply (empty_response)"; a kind MuxCode has no words for is named as Grok sent it. */
export function grokErrorKindText(kind: string): string {
  const said = GROK_ERROR_KIND_TEXTS[kind];
  return said ? `${said} (${kind})` : `Grok reported ${kind}`;
}

// ---- R1: the Claude permission settings Grok obeys over ACP (TF 10.7, 10.12) ----

/**
 * One `permissions.defaultMode` a Claude settings file sets where Grok reads it, as written. `level`, a project file's: 0 in the session's
 * folder, 1 in its parent, and so on up to the repository root.
 */
export interface InheritedSettingsMode { mode: string; file: string; scope: 'user' | 'project'; level?: number }

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const describe = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isInside = (p: string, dir: string): boolean => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
const realOr = (p: string): Promise<string> => fsp.realpath(p).catch(() => path.resolve(p));
const exists = (p: string): Promise<boolean> => fsp.stat(p).then(() => true, () => false);

/**
 * That file's `permissions.defaultMode`, else undefined. The file is parsed and every other key dropped unread: nothing else is kept.
 * A path the project controls may be a link: one whose name or real path is a credential's (secretFiles: `auth.json`, `*credential*`),
 * or that resolves into a Grok home, is never opened (§0 rule 1; a credential never holds a defaultMode, so nothing is lost). The real
 * path is opened with O_NOFOLLOW and checked on the handle, as readWindow does, so a link swapped in meanwhile is not followed.
 */
async function defaultModeIn(file: string, grokHomes: readonly string[]): Promise<string | undefined> {
  try {
    if (isSecretPath(file)) return undefined;
    const real = await fsp.realpath(file);
    if (isSecretPath(real) || grokHomes.some((dir) => isInside(real, dir))) return undefined;
    const fh = await fsp.open(real, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
    let parsed: unknown;
    try {
      const st = await fh.stat();
      if (!st.isFile() || st.size > INHERITED_SETTINGS_MAX_BYTES) return undefined;
      parsed = JSON.parse(await fh.readFile('utf8'));
    } finally {
      await fh.close();
    }
    const mode = isObject(parsed) && isObject(parsed.permissions) ? parsed.permissions.defaultMode : undefined;
    return typeof mode === 'string' && mode.trim() ? mode.trim() : undefined;
  } catch {
    return undefined;   // missing, unreadable or not JSON: it sets no mode (Grok, like Claude, ignores a broken file)
  }
}

/**
 * The folders whose `.claude/` Grok reads as the project's, from `cwd` (index = level): Grok walks up to the repository root
 * [D: 22-permissions-and-safety.md, TF 10.7]. Outside a repository, `cwd` alone. Never HOME or a folder above it: HOME's `.claude` is the
 * user's, read as such. Where exactly Grok stops (its hooks skip a repository rooted at HOME or above, TF 10.7) is not captured, so this
 * reads the most it could (fail closed): every folder from `cwd` to the root below HOME.
 */
async function projectFolders(home: string, cwd: string): Promise<string[]> {
  const chain: string[] = [];
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    chain.push(dir);
    if (path.dirname(dir) === dir) break;
  }
  let root = -1;
  for (let i = 0; i < chain.length && root === -1; i++) if (await exists(path.join(chain[i]!, '.git'))) root = i;
  if (root <= 0) return [chain[0]!];
  const homeAt = chain.indexOf(path.resolve(home));
  return chain.slice(0, homeAt >= 0 && homeAt <= root ? Math.max(1, homeAt) : root + 1);
}

/**
 * The `permissions.defaultMode` of `<home>/.claude/settings.json`, `settings.local.json`, and the same two in the `.claude/` of the
 * session's folder and of each folder above it up to the repository root (projectFolders; both the cwd as given and its real path).
 * Grok obeys them over ACP with every compat cell off, and no wire field reports them (TF 10.7, 10.12): user-level settings applied in a
 * trusted folder; project settings in a trusted folder presumably do, and trust is not visible, so both are read. Only that one key, and
 * never from a file in `grokHomes` or a credential (defaultModeIn).
 */
export async function readInheritedPermissionModes(home: string, cwd: string, grokHomes: readonly string[] = []): Promise<InheritedSettingsMode[]> {
  const files: { file: string; scope: InheritedSettingsMode['scope']; level?: number }[] = [
    { file: path.join(home, '.claude', 'settings.json'), scope: 'user' },
    { file: path.join(home, '.claude', 'settings.local.json'), scope: 'user' },
  ];
  const realCwd = await realOr(cwd);
  const chains = [await projectFolders(home, cwd)];
  if (realCwd !== path.resolve(cwd)) chains.push(await projectFolders(await realOr(home), realCwd));
  for (const chain of chains) {
    chain.forEach((dir, level) => {
      for (const name of ['settings.json', 'settings.local.json']) files.push({ file: path.join(dir, '.claude', name), scope: 'project', level });
    });
  }
  const homes = [...new Set([...grokHomes, path.join(home, GROK_DEFAULT_HOME_NAME)].map((d) => path.resolve(d)))];
  const avoid = [...new Set([...homes, ...(await Promise.all(homes.map(realOr)))])];
  const seen = new Set<string>();
  const out: InheritedSettingsMode[] = [];
  for (const f of files) {
    if (seen.has(f.file)) continue;   // a session run in HOME itself, or a folder both spellings reach
    seen.add(f.file);
    const mode = await defaultModeIn(f.file, avoid);
    if (mode !== undefined) out.push({ mode, file: f.file, scope: f.scope, ...(f.level !== undefined ? { level: f.level } : {}) });
  }
  return out;
}

const foldMode = (m: string) => m.toLowerCase().replace(/[^a-z]/g, '');
/** Claude's bypassPermissions and Grok's own spellings of always-approve (TF 10.7). */
const BYPASS_MODES: ReadonlySet<string> = new Set(['bypasspermissions', 'alwaysapprove', 'yolo', 'bypass']);
/** The other modes a Claude settings file can name (TF 10.7), folded, as MuxCode's PermissionMode. */
const OTHER_MODES: Readonly<Record<string, PermissionMode>> = { acceptedits: 'acceptEdits', plan: 'plan', auto: 'auto', dontask: 'dontAsk' };
/**
 * Claude's settings precedence, most specific first: the project's local file, the project's (a deeper folder before its parents), the
 * user's local file, the user's.
 */
const precedence = (m: InheritedSettingsMode) =>
  (m.scope === 'project' ? (m.level ?? 0) * 2 : Number.MAX_SAFE_INTEGER - 2) + (path.basename(m.file) === 'settings.local.json' ? 0 : 1);

function settingsLabel(m: InheritedSettingsMode): string {
  const name = path.basename(m.file);
  if (m.scope === 'user') return `~/.claude/${name}`;
  return (m.level ?? 0) > 0 ? `.claude/${name} in ${path.dirname(path.dirname(m.file))}` : `.claude/${name} in this folder`;
}

/**
 * What an inherited mode means for a launch (R1). An always-approve-like mode while MuxCode does not run Bypass refuses the start: Grok
 * would run every tool unasked while the session shows Ask, and the yolo watch cannot see it (TF 10.12). Any other mode but Ask is
 * `inherited`, the session's warning (LiveSessionState.inheritedPermissionMode: "Grok also follows ~/.claude's default mode: Accept
 * edits"): the most specific such file's, by Claude's precedence. A mode MuxCode has no name for is left out of it, and so is Ask: a more
 * specific Ask (`default`) does not clear the warning, because folder trust, which decides whether a project's files apply at all
 * (TF 10.12), is not visible — the user's mode may be the one Grok runs. Both branches over-warn rather than miss one.
 */
export function inheritedModeVerdict(found: readonly InheritedSettingsMode[], yolo: boolean, allowBypass?: boolean): { refuse?: string; inherited?: InheritedPermissionMode } {
  const bypass = found.find((f) => BYPASS_MODES.has(foldMode(f.mode)));
  if (bypass && !yolo) {
    // The way on besides editing the file (which changes the owner's own `claude` too): this session in Bypass, where it changes nothing.
    const bypassWay = allowBypass === true ? 'or run this session in Bypass' : 'or run this session in Bypass (turn on Allow bypass permissions in Settings › Permissions first)';
    return {
      refuse: `MuxCode didn't start Grok: ${settingsLabel(bypass)} sets permissions.defaultMode to "${bypass.mode}", which Grok follows, `
        + `so it would run tools without asking while this session shows Ask. Remove that setting to run Grok here, ${bypassWay}.`,
    };
  }
  const named = found
    .filter((f) => OTHER_MODES[foldMode(f.mode)] !== undefined)
    .sort((a, b) => precedence(a) - precedence(b));
  const top = named[0];
  return top ? { inherited: { mode: OTHER_MODES[foldMode(top.mode)]!, source: top.scope } } : {};
}

// ---------------------------------------------------------------------------------------------------------------

/** A prompt in flight, or a turn Grok started by itself (promptIds []). */
interface TurnState {
  promptIds: string[];
  prompted: boolean;
  /** The model answered (a message, thought or new call; not an update to a call): the sign-in works (§5.6 auth-ok). */
  answered: boolean;
  signals: GrokTurnSignals;
  /** The opening of the reply, up to its first tool call. */
  reply: string;
  replyOpen: boolean;
  completed?: AcpTurn;
  cancelSent: boolean;
  cancelledByUser: boolean;
}

interface Ask { rawId: JsonRpcId; options: AcpPermissionOption[]; toolCallId: string; foreign: boolean }

const STOP_REASONS: ReadonlySet<string> = new Set(['end_turn', 'cancelled', 'max_tokens', 'max_turn_requests', 'refusal']);
const MCP_STATUSES: ReadonlySet<string> = new Set(['connected', 'failed', 'needs-auth', 'pending', 'disabled']);
let driverSeq = 0;

/** An `allow_always` option that lasts only for the session (D27, TF 10.12: `allow-edits-session`): the one lasting answer offered. */
function isSessionOption(o: AcpPermissionOption): boolean {
  return o.kind === 'allow_always' && o.optionId.endsWith('-session');
}

/**
 * `_x.ai/mcp/servers_updated`'s servers: names and status only, never a URL, a command or an env (§5.4c). 1.0.77 sends
 * `{mcpServers:[…]}` (TF 10.5; every capture's list was empty, so an entry's `name` / `status` are unverified); `servers` is read only when
 * `mcpServers` is absent.
 */
export function mcpServersOf(params: unknown): McpServerInfo[] {
  const list = isObject(params) ? (Array.isArray(params.mcpServers) ? params.mcpServers : params.servers) : undefined;
  const servers = Array.isArray(list) ? list : [];
  const out: McpServerInfo[] = [];
  for (const s of servers) {
    const name = isObject(s) ? str(s.name) : undefined;
    if (!name) continue;
    const status = str((s as Record<string, unknown>).status)?.toLowerCase();
    out.push({ name, source: 'unknown', ...(status && MCP_STATUSES.has(status) ? { status: status as McpServerStatus } : {}) });
  }
  return out;
}

export class GrokDriver implements GrokDriverApi {
  readonly provider = 'grok' as const;
  readonly exitGraceMs = ACP_EXIT_GRACE_MS;
  readonly launched: { yolo: boolean; auto: boolean };
  /** initialize `_meta.agentVersion` once known. */
  agentVersion?: string;

  private readonly o: GrokDriverOptions;
  private readonly seq = ++driverSeq;
  private readonly grokHome: string;
  private proc?: AcpProcess;
  private env: Record<string, string> = {};
  private sid: string;
  private updatesPath?: string;
  private startPromise?: Promise<void>;
  private stopPromise?: Promise<void>;
  private opened = false;
  private dead = false;
  private stopRequested = false;
  private fatalText?: string;
  private authReported = false;
  private turn?: TurnState;
  private readonly turnWaiters: (() => void)[] = [];
  private readonly asks = new Map<string, Ask>();
  private askSeq = 0;
  private configOptions: unknown[] = [];
  private catalog: AccountModel[] = [];
  private readonly contextWindows = new Map<string, number>();
  private shown: { model?: string; effort?: EffortLevel | null; window?: number } = {};
  private costUsd = 0;
  private lastBillingAt = Number.NEGATIVE_INFINITY;
  private billingInFlight = false;
  private inherited?: InheritedPermissionMode;

  constructor(o: GrokDriverOptions) {
    this.o = o;
    this.sid = o.sessionId;
    this.launched = { yolo: grokYoloFor(o.permissionMode, o.allowBypass), auto: false };
    this.grokHome = grokHomeDir(o.configDir, o.home);
  }

  get pid(): number | undefined {
    return this.proc?.pid;
  }

  /** True once the process is gone, or the start failed (nothing will run). False while it starts. */
  get exited(): boolean {
    return this.dead || (this.proc?.exited ?? false);
  }

  get sessionId(): string {
    return this.sid;
  }

  /** The session's `updates.jsonl` once it is open: where it is, else where it will be (a Grok transcript path either way, §2e). */
  get transcriptPath(): string | undefined {
    return this.updatesPath;
  }

  /** The Claude settings' default mode Grok follows besides MuxCode's (R1), for LiveSessionState.inheritedPermissionMode; set by start(). */
  get inheritedPermissionMode(): InheritedPermissionMode | undefined {
    return this.inherited ? { ...this.inherited } : undefined;
  }

  stderrTail(): string {
    return this.proc?.stderrTail() ?? '';
  }

  /** The session's models: the account's catalog as this process's initialize lists it (isDefault: what the session opens on), else []. */
  models(): AccountModel[] {
    return this.catalog.map((m) => ({ ...m, ...(m.supportedEffortLevels ? { supportedEffortLevels: [...m.supportedEffortLevels] } : {}) }));
  }

  // ---- start ------------------------------------------------------------------------------------------------

  /** Preflight, spawn, initialize and open (header). Resolves once the session is open; rejects with GrokStartError. Once only. */
  start(): Promise<void> {
    this.startPromise ??= (this.o.mutex ?? homeMutex).withHome(this.o.configDir, () => this.open());
    return this.startPromise;
  }

  private async open(): Promise<void> {
    try {
      await this.openSession();
      // Gone between the open's answer and here (the updates path lookup awaits the disk; no set_config_option may have been sent):
      // onProcessExit left it to start() while the session was not open, so it is a failed start, never a resolved one with no onExit.
      if (this.dead || this.proc?.exited) {
        const tail = this.proc ? stderrForUi(this.proc.stderrTail(), 3, this.env) : '';
        throw new GrokStartError('failed', `Grok exited while the session opened${tail ? `\n${tail}` : ''}`);
      }
      this.opened = true;
      this.ready();
    } catch (e) {
      this.dead = true;
      const proc = this.proc;
      if (proc && !proc.exited) {
        // D13: stdin closed, 1 s, then SIGTERM and SIGKILL — the next start for this home waits for it (the mutex is still held).
        proc.closeInput();
        await proc.waitForExit(GROK_FAILED_START_KILL_MS);
      }
      if (e instanceof GrokStartError) throw e;
      if (this.stopRequested) throw new GrokStartError('stopped', 'The Grok session was stopped while it started');
      // Node reports a missing or non-executable binary (ENOENT, EACCES) on a later tick, as the child's `error`: initialize was sent and
      // failed `exit` by then. Only a failure Node throws at once is seen right after the spawn (step 2).
      if (proc?.spawnError) throw new GrokStartError('spawn', `Could not start grok: ${proc.spawnError.message}`);
      const why = redactForUi(describe(e), this.env);
      const tail = proc ? stderrForUi(proc.stderrTail(), 3, this.env) : '';
      throw new GrokStartError('failed', `Grok could not start: ${why}${tail && !why.includes(tail) ? `\n${tail}` : ''}`);
    }
  }

  private checkStop(): void {
    if (this.stopRequested) throw new GrokStartError('stopped', 'The Grok session was stopped while it started');
  }

  private signedOut(): GrokStartError {
    this.authFailedOnce(GROK_SIGNED_OUT_TEXT);
    return new GrokStartError('signed_out', GROK_SIGNED_OUT_TEXT);
  }

  private async openSession(): Promise<void> {
    const o = this.o;
    this.checkStop();
    // 1. Preflight: nothing runs in a home without a sign-in (D13), outside the session's folder, or on an id the home does not hold.
    if (!(await grokAuthFileExists(this.grokHome))) throw this.signedOut();
    const resumeVerb = o.mode === 'resume' ? 'ran' : 'runs';
    try {
      if (!(await fsp.stat(o.grokCwd)).isDirectory()) throw new Error('not a folder');
    } catch {
      throw new GrokStartError('path_moved', `The folder this Grok session ${resumeVerb} in moved or was renamed (${o.grokCwd}). ${GROK_FOLDER_MOVED_WAY_ON}`);
    }
    let opening: 'new' | 'resume' = 'new';
    if (o.mode === 'resume') {
      if (await grokSessionDirExists(this.grokHome, this.sid)) {
        // Held under another spelling of the folder (`/tmp/x` for `/private/tmp/x`): never sent to grok, whatever it would make of it
        // (TF 10.4: load answers -32603; TF 10.13).
        const elsewhere = await grokSessionCwdElsewhere(this.grokHome, this.sid, o.grokCwd);
        if (elsewhere !== undefined) {
          throw new GrokStartError('path_moved',
            `This Grok session was started in ${elsewhere}, and Grok resumes a session only from the exact path it started in (not ${o.grokCwd}). ${GROK_FRESH_SESSION_WAY_ON}`);
        }
        opening = 'resume';
      } else if (o.transcriptWritten !== false) {
        throw new GrokStartError('session_missing', `This Grok session is no longer in its account's Grok home. ${GROK_FRESH_SESSION_WAY_ON}`);
      }
      // else: nothing was ever sent (a crash before the first prompt): a new session with the same id, as Claude's (§5.8).
    }
    const verdict = inheritedModeVerdict(await readInheritedPermissionModes(o.home, o.grokCwd, [this.grokHome]), this.launched.yolo, o.allowBypass);
    if (verdict.refuse) throw new GrokStartError('inherited_bypass', verdict.refuse);
    this.inherited = verdict.inherited;
    const overlay = grokConfigOverlay(o.model, o.effort);
    this.env = buildChildEnv(o.baseEnv, { configDir: o.configDir, provider: 'grok' }, {
      home: o.home, ...(overlay ? { extra: { [GROK_CONFIG_ENV]: overlay } } : {}),
    });
    this.checkStop();

    // 2. Spawn.
    const proc = AcpProcess.spawn({
      binary: o.binary, args: [...GROK_AGENT_ARGS], cwd: o.grokCwd, env: this.env, name: 'grok', registry: o.registry,
      onNotification: (method, params) => this.onNotification(method, params),
      onRequest: (method, id, params) => this.onAgentRequest(method, id, params),
      onExit: (code, signal) => this.onProcessExit(code, signal),
    });
    this.proc = proc;
    if (proc.spawnError) throw new GrokStartError('spawn', `Could not start grok: ${proc.spawnError.message}`);

    // 3. initialize: the sign-in is checked before any session/* (D13).
    const init = await proc.request<Record<string, unknown>>('initialize', GROK_INITIALIZE_PARAMS, GROK_INITIALIZE_TIMEOUT_MS);
    if (!isObject(init)) throw new Error('grok answered initialize with nothing');
    if (init.protocolVersion !== GROK_ACP_PROTOCOL_VERSION) {
      throw new GrokStartError('protocol', `grok speaks ACP protocol ${JSON.stringify(init.protocolVersion)}; MuxCode speaks ${GROK_ACP_PROTOCOL_VERSION}`);
    }
    const meta = isObject(init._meta) ? init._meta : {};
    if (meta.defaultAuthMethodId !== GROK_CACHED_TOKEN) throw this.signedOut();
    this.agentVersion = str(meta.agentVersion);
    this.readCatalog(meta.modelState);
    const commands = grokCommandsFromList(meta.availableCommands);
    if (commands) this.emit({ type: 'commands', commands });
    this.checkStop();

    // 4. Open.
    const flags = { yoloMode: this.launched.yolo, autoMode: false };
    let result: unknown;
    try {
      if (opening === 'new') {
        result = await proc.request('session/new', { cwd: o.grokCwd, mcpServers: [], _meta: { sessionId: this.sid, ...flags } }, GROK_OPEN_TIMEOUT_MS);
      } else {
        const params = { sessionId: this.sid, cwd: o.grokCwd, mcpServers: [], _meta: flags };
        try {
          result = await proc.request('session/resume', params, GROK_OPEN_TIMEOUT_MS);
        } catch (e) {
          if (!(e instanceof AcpRequestError && e.kind === 'error' && (e.code === JSONRPC_METHOD_NOT_FOUND || e.code === JSONRPC_INVALID_PARAMS))) throw e;
          // A CLI without session/resume: load replays the history first (isReplay frames, dropped in onUpdate).
          result = await proc.request('session/load', params, GROK_OPEN_TIMEOUT_MS);
        }
      }
    } catch (e) {
      if (e instanceof AcpRequestError && e.kind === 'error') {
        if (e.code === ACP_AUTH_REQUIRED) throw this.signedOut();
        if (/path not found/i.test(e.message)) {
          throw new GrokStartError('path_moved', `The folder this Grok session ${resumeVerb} in moved or was renamed (${o.grokCwd}). ${GROK_FOLDER_MOVED_WAY_ON}`);
        }
      }
      throw e;
    }
    const opened = isObject(result) ? result : {};
    const answeredId = str(opened.sessionId);
    const followed = opening === 'new' && answeredId !== undefined && answeredId !== this.sid;
    if (followed) this.sid = answeredId!;
    this.updatesPath = await locateGrokUpdatesPath(this.grokHome, this.sid, o.grokCwd)
      ?? grokUpdatesPath(this.grokHome, o.grokCwd, this.sid)
      ?? path.join(grokSessionsDir(this.grokHome), '-', this.sid, GROK_UPDATES_FILE);
    if (followed) this.emit({ type: 'session_id', sessionId: this.sid, transcriptPath: this.updatesPath });
    if (isObject(opened.models)) this.readCatalog(opened.models, true);
    if (Array.isArray(opened.configOptions)) this.configOptions = opened.configOptions;
    this.checkStop();

    // 5. The owner's model and effort, when the session did not open on them (D20; set_config_option persists in the home, TF 10.5).
    await this.applyChoice(proc);
  }

  /** The catalog with its context sizes (TF 10.5 `_meta.totalContextTokens`). `fallback`: only when initialize listed none. */
  private readCatalog(state: unknown, fallback = false): void {
    if (fallback && this.catalog.length > 0) return;
    const models = grokModelsFromState(state);
    if (!models) return;
    this.catalog = models;
    const raw = isObject(state) && Array.isArray(state.availableModels) ? state.availableModels : [];
    for (const m of raw) {
      if (!isObject(m) || !str(m.modelId)) continue;
      const tokens = isObject(m._meta) ? m._meta.totalContextTokens : undefined;
      if (typeof tokens === 'number' && Number.isFinite(tokens) && tokens > 0) this.contextWindows.set(m.modelId as string, tokens);
    }
  }

  /** A refused choice is a notice, never a failed start: the session runs on what Grok opened it with. */
  private async applyChoice(proc: AcpProcess): Promise<void> {
    const want = this.o.model;
    const current = this.configValue('model');
    if (want && current !== undefined && want !== current) {
      if (!this.offersModel(want)) {
        this.emit({ type: 'notice', level: 'warn', text: `Grok doesn't offer ${want} on this account, so this session runs ${current}.` });
      } else {
        await this.setConfigOption(proc, 'model', want).catch((e: unknown) => {
          if (e instanceof AcpRequestError && e.kind === 'exit') throw e;
          this.emit({ type: 'notice', level: 'warn', text: `Grok kept ${current}: switching to ${want} failed (${describe(e)}).` });
        });
      }
    }
    const effort = this.o.effort;
    if (effort && this.effortLevels().includes(effort) && this.effortReadback() !== effort && this.configOptionOf('reasoning_effort')) {
      await this.setConfigOption(proc, 'reasoning_effort', effort).catch((e: unknown) => {
        if (e instanceof AcpRequestError && e.kind === 'exit') throw e;
        this.emit({ type: 'notice', level: 'warn', text: `Grok kept its effort: setting ${effort} failed (${describe(e)}).` });
      });
    }
  }

  /** The ready state: the model, its effort and context size; a CLI version MuxCode was not tested with. */
  private ready(): void {
    this.shown = {};
    this.showConfig();
    if (this.agentVersion && this.agentVersion !== GROK_TESTED_VERSION) {
      // Owner decision: another version warns and runs (D24, TF 10.1).
      this.emit({ type: 'notice', level: 'warn', text: `Grok ${this.agentVersion} is not the version MuxCode was tested with (${GROK_TESTED_VERSION}); some things may not show as expected.` });
    }
  }

  // ---- model and effort ---------------------------------------------------------------------------------------

  private configOptionOf(id: 'model' | 'reasoning_effort'): Record<string, unknown> | undefined {
    const category = id === 'model' ? 'model' : 'thought_level';
    const opts = this.configOptions.filter(isObject);
    return opts.find((c) => c.id === id) ?? opts.find((c) => c.category === category);
  }

  /** A config option's `currentValue` (TF 10.5): the selection. Never `model_changed.model_id`, which may be the usage id (grok-4.7-build). */
  private configValue(id: 'model' | 'reasoning_effort'): string | undefined {
    return str(this.configOptionOf(id)?.currentValue);
  }

  private offersModel(model: string): boolean {
    const values = new Set(this.catalog.map((m) => m.value));
    const options = this.configOptionOf('model')?.options;
    if (Array.isArray(options)) for (const opt of options) if (isObject(opt) && str(opt.value)) values.add(opt.value as string);
    return values.has(model);
  }

  private currentModel(): AccountModel | undefined {
    const id = this.configValue('model');
    return id === undefined ? undefined : this.catalog.find((m) => m.value === id);
  }

  /** The levels the session's model takes: its reasoningEfforts within Grok's (TF 10.5), [] when it takes none. */
  private effortLevels(): EffortLevel[] {
    const model = this.currentModel();
    if (model?.supportsEffort === false) return [];
    const offered = this.configOptionOf('reasoning_effort')?.options;
    const values = Array.isArray(offered) ? offered.filter(isObject).map((x) => x.value) : [];
    const listed = model?.supportedEffortLevels ?? (values.length ? EFFORT_LEVELS.filter((l) => values.includes(l)) : undefined);
    return (listed ?? GROK_EFFORT_LEVELS).filter((l) => GROK_EFFORT_LEVELS.includes(l));
  }

  /** The level the session applies: a level MuxCode knows, null when its model takes none, undefined when Grok said something else. */
  private effortReadback(): EffortLevel | null | undefined {
    if (this.currentModel()?.supportsEffort === false) return null;
    const v = this.configValue('reasoning_effort');
    return v !== undefined && (EFFORT_LEVELS as readonly string[]).includes(v) ? (v as EffortLevel) : undefined;
  }

  /** Emits what changed of the model, its effort and its context size. */
  private showConfig(): void {
    const model = this.configValue('model');
    if (model !== undefined && model !== this.shown.model) {
      this.shown.model = model;
      this.emit({ type: 'model', model });
    }
    const effort = this.effortReadback();
    if (effort !== undefined && effort !== this.shown.effort) {
      this.shown.effort = effort;
      this.emit({ type: 'effort_applied', effort });
    }
    const window = model !== undefined ? this.contextWindows.get(model) : undefined;
    if (window !== undefined && window !== this.shown.window) {
      this.shown.window = window;
      this.emit({ type: 'context', window });
    }
  }

  private async setConfigOption(proc: AcpProcess, configId: 'model' | 'reasoning_effort', value: string): Promise<void> {
    // A bare string: the object form the docs show is -32602 on 1.0.77 (TF 10.5).
    const r = await proc.request('session/set_config_option', { sessionId: this.sid, configId, value }, GROK_CONFIG_TIMEOUT_MS);
    if (isObject(r) && Array.isArray(r.configOptions)) this.configOptions = r.configOptions;
    if (this.opened) this.showConfig();
  }

  private liveProc(): AcpProcess {
    const proc = this.proc;
    if (!proc || !this.opened || this.exited) throw new Error('The Grok session is not running');
    return proc;
  }

  /** The owner picked a model mid-session: set_config_option, which persists in the home (TF 10.5), only when it differs (D20). */
  async setModel(model: string): Promise<void> {
    const proc = this.liveProc();
    if (this.configValue('model') === model) return;
    if (!this.offersModel(model)) throw new Error(`Grok doesn't offer ${model} on this account`);
    await this.setConfigOption(proc, 'model', model);
  }

  /** The owner picked an effort mid-session. null sends nothing (Grok has no "unset"); the readback is returned either way. */
  async setEffort(level: EffortLevel | null): Promise<EffortLevel | null | undefined> {
    const proc = this.liveProc();
    if (level === null || this.effortReadback() === level) return this.effortReadback();
    const levels = this.effortLevels();
    if (levels.length === 0) return null;
    if (!levels.includes(level)) throw new Error(`Grok's ${this.configValue('model') ?? 'model'} offers ${levels.join(', ')} effort, not ${level}`);
    await this.setConfigOption(proc, 'reasoning_effort', level);
    return this.effortReadback();
  }

  // ---- turns ----------------------------------------------------------------------------------------------------

  /**
   * One session/prompt for the batch: a text block per part, then an image block per image @mention (TF 10.12). Returns the echoed user
   * items; undefined = the input is closed.
   */
  prompt(tx: TranscriptState, parts: PromptPart[], o: { segmentIndex: number; now: number }): ChatItem[] | undefined {
    const proc = this.proc;
    if (!proc || !this.opened || this.exited || this.stopRequested || this.fatalText !== undefined) return undefined;
    if (this.turn) throw new Error('A Grok turn is already running');
    if (parts.length === 0) throw new Error('Nothing to send');
    for (const p of parts) {
      // D12, again here: a refused command never reaches grok, whichever path sent it.
      const refused = grokSlashRefusal(p.text);
      if (refused) throw new Error(refused);
    }
    // Before the turn: a missing or unreadable image fails the send and grok is not given one. The text stays whole so the transcript
    // chips survive; the pixels ride beside it. grok advertised promptCapabilities.image:false up to 1.0.62 (true on 1.0.77, TF 10.14) and accepts the blocks (TF 10.5).
    const blocks = parts.flatMap((p) => grokPromptBlocks(p.text, this.o.grokCwd));
    const t: TurnState = {
      promptIds: parts.map((p) => p.uuid), prompted: true, answered: false, signals: {}, reply: '', replyOpen: true, cancelSent: false,
      cancelledByUser: false,
    };
    this.turn = t;
    const echoed = echoAcpPrompt(tx as AcpTranscriptState, parts, { segmentIndex: o.segmentIndex, now: o.now });
    proc.request('session/prompt', { sessionId: this.sid, prompt: blocks }, Number.POSITIVE_INFINITY)
      .then((result) => this.finishTurn(t, result, undefined), (e: unknown) => this.finishTurn(t, undefined, e))
      .catch((e: unknown) => console.error('[GrokDriver] a turn end failed', e));
    return echoed;
  }

  /** Stop: session/cancel, every card answered `cancelled` and withdrawn (TF 10.12: Grok then ends the turn PermissionCancelled). */
  interrupt(): void {
    const proc = this.proc;
    if (!proc || proc.exited) return;
    const t = this.turn;
    if (t) t.cancelledByUser = true;
    if (!t?.cancelSent) {
      if (t) t.cancelSent = true;
      proc.notify('session/cancel', { sessionId: this.sid });
    }
    this.cancelAsks(() => true);
  }

  private cancelAsks(which: (a: Ask) => boolean): void {
    for (const [requestId, ask] of [...this.asks]) {
      if (!which(ask)) continue;
      this.asks.delete(requestId);
      this.proc?.respond(ask.rawId, { outcome: { outcome: 'cancelled' } });
      this.emit({ type: 'ask_withdrawn', requestId });
    }
  }

  /** Resolves when the running turn ends (or the process exits); at once when none runs. */
  private turnEnded(): Promise<void> {
    if (!this.turn) return Promise.resolve();
    return new Promise((resolve) => this.turnWaiters.push(resolve));
  }

  private resolveTurnWaiters(): void {
    for (const w of this.turnWaiters.splice(0)) w();
  }

  /** The end of a turn: the prompt's answer (or, for a turn Grok started, its turn_completed). */
  private async finishTurn(t: TurnState, result: unknown, err: unknown): Promise<void> {
    if (this.turn !== t) return;   // the process is gone: processGone ends the turn
    // The process is going (its exit is seen, its pipes not closed yet: a prompt sent then is rejected at once): the turn stays for
    // onProcessExit, which ends it and reports the exit as one mid-turn — never a clean exit with the prompt lost.
    if (err instanceof AcpRequestError && err.kind === 'exit') return;
    this.turn = undefined;
    const meta = isObject(result) && isObject(result._meta) ? result._meta : {};
    let stopReason: TurnEnd['stopReason'] = 'end_turn';
    let errorText: string | undefined;
    let authLost = false;
    if (err !== undefined) {
      stopReason = 'error';
      const e = err instanceof AcpRequestError ? err : undefined;
      const data = typeof e?.data === 'string' ? e.data : undefined;
      errorText = e ? (data && !e.message.includes(data) ? `${e.message}: ${data}` : e.message) : describe(err);
      if (e?.kind === 'error') {
        // TF 10.3: -32000 is "Authentication required": the sign-in is lost, not a limit.
        authLost = e.code === ACP_AUTH_REQUIRED;
        if (authLost) this.authFailedOnce(`${GROK_SIGNED_OUT_TEXT} (${errorText})`);
        else t.signals.rpcError = { code: e.code ?? 0, message: errorText };
      }
    } else {
      const raw = (isObject(result) ? str(result.stopReason) : undefined) ?? t.completed?.stopReason ?? 'end_turn';
      stopReason = (STOP_REASONS.has(raw) ? raw : 'end_turn') as TurnEnd['stopReason'];
    }
    if (isGrokLimitReply(t.reply)) t.signals.errorText ??= t.reply.trim().split('\n', 1)[0];
    // A retry grok recovered from (TF 10.8: retry_state on every attempt) is no limit on a turn that ended normally (grokLimitCandidate).
    t.signals.endedNormally = err === undefined && (stopReason === 'end_turn' || stopReason === 'cancelled') && t.signals.errorKind === undefined;
    const category = str(meta.cancellationCategory) ?? t.completed?.cancellationCategory;
    // A card of this session Grok still holds at the turn's end is moot: answered cancelled and withdrawn. A subagent's stays (it may
    // still wait, as a Claude background agent's card does).
    this.cancelAsks((a) => !a.foreign);

    // TF 10.8: a candidate is the account's limit only when the credits say so (R3); that read is the turn's billing read too.
    let billing: { raw: unknown; info?: GrokBillingInfo } | undefined;
    let verdict: ReturnType<typeof classifyGrokTurn> = {};
    if (!authLost && grokLimitCandidate(t.signals)) {
      billing = await this.fetchBilling(GROK_BILLING_TIMEOUT_MS);
      if (this.dead) {
        this.resolveTurnWaiters();
        return;
      }
      verdict = classifyGrokTurn(this.o.accountId, t.signals, billing && windowsFromGrokBilling(billing.raw).billing, this.now());
    }
    const end: TurnEnd = {
      promptIds: t.promptIds, stopReason, isError: stopReason !== 'end_turn' && stopReason !== 'cancelled', answered: t.answered,
    };
    if (category === 'PermissionRejected') end.cancelledBy = 'permission_rejected';
    else if (stopReason === 'cancelled' || t.cancelledByUser) end.cancelledBy = 'user';
    if (verdict.block) {
      end.limit = verdict.block;
      end.isError = true;
      end.errorText = t.signals.errorText ?? t.signals.rpcError?.message ?? verdict.block.message;
    } else if (verdict.transient) {
      end.transient = true;
      end.isError = true;
      end.errorText = this.transientText(t.signals, billing && windowsFromGrokBilling(billing.raw).billing);
    } else if (errorText !== undefined) {
      end.errorText = errorText;
    } else if (t.signals.errorKind !== undefined && stopReason !== 'cancelled' && !t.cancelledByUser) {
      // prompt_complete named a failure on a turn whose answer looked normal (TF 10.5 errorKind; TF 10.11 q1 leaves open which form a
      // failure takes): the turn failed, never a success. A limit-shaped kind went through the verdict above.
      end.isError = true;
      end.errorText = grokErrorKindText(t.signals.errorKind);
    }
    // The credits read that confirmed (or not) goes first, so the usage monitor holds the window the limit is judged on.
    if (billing) this.emitUsage(billing.raw);
    this.emit({ type: 'turn_ended', end });
    this.resolveTurnWaiters();
    if (!billing) void this.refreshUsage();
  }

  /** The note a transient candidate leaves: what Grok said, and the credits that show it is not the account's limit. */
  private transientText(s: GrokTurnSignals, b: GrokBilling | undefined): string {
    const said = s.errorText ?? s.rpcError?.message ?? 'Grok is rate-limited or overloaded for now. Try again in a moment.';
    const pct = b?.creditUsagePercent;
    return typeof pct === 'number' && Number.isFinite(pct) ? `${said} (this account's weekly credits: ${Math.round(pct)}% used)` : said;
  }

  // ---- credits ----------------------------------------------------------------------------------------------------

  /** `_x.ai/billing` now (TF 10.8). undefined when it fails: -32603 "Billing service error" passes in minutes (TF 10.12). */
  async billing(timeoutMs: number): Promise<GrokBillingInfo | undefined> {
    return (await this.fetchBilling(timeoutMs))?.info;
  }

  private async fetchBilling(timeoutMs: number): Promise<{ raw: unknown; info?: GrokBillingInfo } | undefined> {
    const proc = this.proc;
    if (!proc || !this.opened || this.exited || this.stopRequested) return undefined;
    this.lastBillingAt = Date.now();
    try {
      const raw = await proc.request('_x.ai/billing', {}, timeoutMs);
      return { raw, info: decodeBilling(raw) };
    } catch {
      return undefined;   // the meter is down for a while, or the process is gone; the last good window stands
    }
  }

  /** After a turn: the credits, at most once a minute (D14), as a `usage` event (UsageMonitor.ingestLiveWindows). */
  private async refreshUsage(): Promise<void> {
    if (this.billingInFlight || Date.now() - this.lastBillingAt < (this.o.billingIntervalMs ?? GROK_BILLING_INTERVAL_MS)) return;
    this.billingInFlight = true;
    try {
      const r = await this.fetchBilling(GROK_BILLING_TIMEOUT_MS);
      if (r && !this.dead) this.emitUsage(r.raw);
    } finally {
      this.billingInFlight = false;
    }
  }

  private emitUsage(raw: unknown): void {
    const credits = windowsFromGrokBilling(raw);
    if (credits.windows.length === 0) return;
    const tier = credits.billing?.subscriptionTier;
    this.emit({ type: 'usage', windows: credits.windows, ...(tier ? { subscriptionType: tier } : {}) });
  }

  // ---- permissions ------------------------------------------------------------------------------------------------

  private onAgentRequest(method: string, id: JsonRpcId, params: unknown): 'handled' | 'unhandled' {
    // fs/*, terminal/* and x.ai/ask_user_question get -32601 from AcpProcess (MuxCode declares fs and terminal off, TF 10.5).
    if (method !== 'session/request_permission') return 'unhandled';
    this.raiseAsk(id, params);
    return 'handled';
  }

  private raiseAsk(rawId: JsonRpcId, params: unknown): void {
    const proc = this.proc;
    if (!proc) return;
    if (this.fatalText !== undefined || this.stopRequested) {
      proc.respond(rawId, { outcome: { outcome: 'cancelled' } });
      return;
    }
    const toolCall = isObject(params) && isObject(params.toolCall) ? params.toolCall : {};
    const toolCallId = str(toolCall.toolCallId) ?? '';
    const options = permissionOptionsOf(params);
    const meta = isObject(toolCall._meta) ? toolCall._meta : {};
    const requesting = str(meta['x.ai/requestingSessionId']);
    const foreign = requesting !== undefined && requesting !== this.sid;
    const { name, input } = normaliseGrokTool(this.callFor(toolCall));
    const requestId = `acp-${this.seq}-${++this.askSeq}`;
    // D27: only a session-scoped always-option is offered; the others write permission.toml in the home (TF 10.7) and stay hidden.
    const suggestions: AcpOptionSuggestion[] = options.filter(isSessionOption)
      .map((opt) => ({ type: ACP_OPTION_SUGGESTION, optionId: opt.optionId, name: opt.name, destination: 'session' }));
    const request: PermissionRequest = { requestId, toolName: name, input, toolUseId: toolCallId, denyEndsTurn: true };
    const title = str(toolCall.title);
    if (title) request.title = title;
    if (suggestions.length > 0) request.suggestions = suggestions;
    if (foreign) request.fromSubagent = true;
    this.asks.set(requestId, { rawId, options, toolCallId, foreign });
    this.emit({ type: 'ask', request, fromAgent: foreign });
  }

  /** The call a request names, merged over what its frames said (the reducer's open call), so the card gets the diff and the command. */
  private callFor(toolCall: Record<string, unknown>): AcpToolCall {
    const toolCallId = str(toolCall.toolCallId) ?? '';
    const known = (this.o.transcript() as AcpTranscriptState).acp?.calls.get(toolCallId);
    const call: AcpToolCall = { ...(known ?? { toolCallId }) };
    if (str(toolCall.title)) call.title = toolCall.title as string;
    if (str(toolCall.kind)) call.kind = toolCall.kind as string;
    if (Array.isArray(toolCall.content)) call.content = toolCall.content;
    if (Array.isArray(toolCall.locations)) call.locations = toolCall.locations;
    if (isObject(toolCall.rawInput)) call.rawInput = { ...(call.rawInput ?? {}), ...toolCall.rawInput };
    if (isObject(toolCall._meta)) {
      const xai = { ...(isObject(call._meta?.['x.ai/tool']) ? call._meta['x.ai/tool'] : {}), ...(isObject(toolCall._meta['x.ai/tool']) ? toolCall._meta['x.ai/tool'] : {}) };
      call._meta = { ...(call._meta ?? {}), ...toolCall._meta, 'x.ai/tool': xai };
    }
    return call;
  }

  /**
   * Answers a card: `allow_once` / `reject_once` pick the option of that kind (Deny ends Grok's turn, D26); `{optionId}` only a
   * session-scoped always-option or a once option (D27). Throws, the card still pending, when the request offers no such option.
   */
  answer(requestId: string, choice: { kind: 'allow_once' | 'reject_once' } | { optionId: string }): void {
    const ask = this.asks.get(requestId);
    if (!ask) throw new Error('Grok is not waiting on this permission request');
    const option = 'kind' in choice
      ? ask.options.find((o) => o.kind === choice.kind)
      : ask.options.find((o) => o.optionId === choice.optionId && (o.kind === 'allow_once' || o.kind === 'reject_once' || isSessionOption(o)));
    if (!option) throw new Error(`This Grok request offers no ${'kind' in choice ? choice.kind.replace('_', ' ') : `"${choice.optionId}"`} answer`);
    this.asks.delete(requestId);
    if (!this.proc?.respond(ask.rawId, { outcome: { outcome: 'selected', optionId: option.optionId } })) {
      this.emit({ type: 'ask_withdrawn', requestId });
      throw new Error('Grok is no longer waiting on this permission request');
    }
  }

  // ---- notifications ----------------------------------------------------------------------------------------------

  private onNotification(method: string, params: unknown): void {
    if (GROK_SESSION_UPDATE_METHODS.has(method)) {
      this.onUpdate(method, params);
      return;
    }
    switch (method) {
      case '_x.ai/sessions/changed':
        // D12: the yolo watch. Grok reports a session's always-approve when a prompt starts and ends (TF 10.12).
        for (const e of decodeSessionsChanged(params).upserted) {
          if (e.sessionId === this.sid && typeof e.yolo === 'boolean' && e.yolo !== this.launched.yolo) this.yoloMismatch(e.yolo);
        }
        return;
      case '_x.ai/session/prompt_complete': {
        // TF 10.5: errorKind (`rate_limited`, …) is a limit candidate (TF 10.8).
        const kind = isObject(params) && sessionIdOf(params) === this.sid ? str(params.errorKind) : undefined;
        if (kind && this.turn) this.turn.signals.errorKind = kind;
        return;
      }
      case '_x.ai/settings/update':
        // TF 10.8: the subscription watch; `allow_access: false` is an account Grok will not serve.
        if (isObject(params) && params.allow_access === false) this.authFailedOnce('Grok says this account has no access');
        return;
      case '_x.ai/mcp/servers_updated':
        this.emit({ type: 'mcp_servers', servers: mcpServersOf(params) });
        return;
      default:
        // `x.ai/yolo_mode_changed` exists in the binary (TF 10.7), its shape unseen: any yolo or auto-mode notification with a boolean is
        // watched too.
        if (/yolo|auto_?mode|auto-?review/i.test(method)) this.watchYoloFlag(params);
    }
  }

  private watchYoloFlag(params: unknown): void {
    if (!isObject(params)) return;
    const sid = str(params.sessionId);
    if (sid !== undefined && sid !== this.sid) return;
    // Auto-review (`autoMode`, never launched true, D11): any report of it on fails closed.
    for (const key of ['autoMode', 'auto_mode', 'auto']) {
      if (params[key] === true) {
        this.yoloMismatch(true, 'auto');
        return;
      }
    }
    for (const key of ['yolo', 'yoloMode', 'yolo_mode', 'enabled', 'value', 'on']) {
      const v = params[key];
      if (typeof v !== 'boolean') continue;
      if (v !== this.launched.yolo) this.yoloMismatch(v);
      return;
    }
  }

  /**
   * A current_mode_update's id (TF 10.5): `plan` is a notice (MuxCode shows Ask); an always-approve spelling MuxCode did not launch, or any
   * auto mode (Auto-review, never launched), stops the session (D12). Any other id is left alone: only `plan` was ever seen (TF 10.7).
   */
  private watchModeId(id: string | undefined): void {
    if (id === undefined) return;
    if (id === 'plan') {
      this.emit({ type: 'notice', level: 'warn', text: 'Grok entered plan mode; MuxCode shows it as Ask' });
      return;
    }
    if (/approve|yolo|bypass/i.test(id)) {
      if (!this.launched.yolo) this.yoloMismatch(true);
      return;
    }
    if (/auto/i.test(id)) this.yoloMismatch(true, 'auto');
  }

  /**
   * D12: Grok runs another always-approve than MuxCode asked for, or turned on Auto-review (`what` 'auto', which MuxCode never launches).
   * Fail closed: cancel now, stop, and say why.
   */
  private yoloMismatch(reported: boolean, what: 'yolo' | 'auto' = 'yolo'): void {
    if (this.fatalText !== undefined) return;
    const shown = this.launched.yolo ? 'Bypass' : 'Ask';
    this.fatalText = what === 'auto'
      ? `Grok turned on Auto-review, which approves tools without asking, while MuxCode runs this session in ${shown}, so MuxCode stopped it.`
      : reported
        ? 'Grok turned on always-approve while MuxCode runs this session in Ask, so MuxCode stopped it.'
        : 'Grok turned off always-approve while MuxCode runs this session in Bypass, so MuxCode stopped it.';
    this.interrupt();
    this.emit({ type: 'fatal', text: this.fatalText });
    void this.stop({ cancelWaitMs: 0, graceMs: this.exitGraceMs });
  }

  private authFailedOnce(text: string): void {
    if (this.authReported) return;
    this.authReported = true;
    this.emit({ type: 'auth_failed', text });
  }

  private onUpdate(method: string, params: unknown): void {
    const sid = sessionIdOf(params);
    if (sid !== undefined && sid !== this.sid) return;      // a subagent's or another session's frames (TF 10.9)
    if (isReplayUpdate(params)) return;                      // session/load's replay: the history comes from updates.jsonl (§5)
    const update = xaiUpdateOf(params);
    if (!update) return;
    const kind = update.sessionUpdate;
    // A prompt is replay- and file-only (TF 10.5): live, the driver echoes its own (echoAcpPrompt), so one would be drawn twice.
    if (kind === 'user_message_chunk') return;
    switch (kind) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk':
      case 'tool_call':
      case 'tool_call_update':
        this.agentSpoke(kind, update);
        break;
      case 'available_commands_update': {
        const commands = grokCommandsFromList(update.availableCommands);
        if (commands) this.emit({ type: 'commands', commands });
        break;
      }
      case 'config_option_update':
        if (Array.isArray(update.configOptions)) {
          this.configOptions = update.configOptions;
          if (this.opened) this.showConfig();
        }
        break;
      case 'current_mode_update':
        // Only `plan` was ever seen (TF 10.5, 10.7). A mode that approves tools unasked fails closed like the yolo watch (D12).
        this.watchModeId(str(update.currentModeId));
        break;
      case 'retry_state':
        if (update.is_rate_limited === true && this.turn) this.turn.signals.rateLimited = true;
        break;
      case 'rate_limit':
        if (this.turn) this.turn.signals.rateLimited = true;
        break;
      case 'login_refused':
        this.authFailedOnce(`${GROK_SIGNED_OUT_TEXT}${str(update.remedy) ? ` (${update.remedy as string})` : ''}`);
        break;
      case 'background_tasks':
        // Only the count: a task's shape was never seen (TF 10.9, 10.12).
        if (Array.isArray(update.tasks)) this.emit({ type: 'background', running: update.tasks.length });
        break;
      case 'interaction_resolved': {
        // Resolved without MuxCode's answer (an answered card is no longer held): its card goes.
        const toolCallId = str(update.tool_call_id);
        if (toolCallId) this.cancelAsks((a) => a.toolCallId === toolCallId);
        break;
      }
      default:
        break;
    }
    const tx = this.o.transcript() as AcpTranscriptState;
    const r = applyAcpUpdate(tx, { method, params }, {
      segmentIndex: this.o.segmentIndex(), sessionId: this.sid, now: this.now(), normaliseTool: grokToolView, agentName: 'Grok',
    });
    if (r.changed.length > 0 || r.removed.length > 0) {
      const urgent = r.changed.some((i) => !('streaming' in i && i.streaming)) || r.changed.length === 0;
      this.emit({ type: 'items', changed: r.changed, ...(r.removed.length ? { removed: r.removed } : {}), urgent });
    }
    if (r.title) this.emit({ type: 'title', title: r.title });
    if (r.contextTokens !== undefined) this.emit({ type: 'context', tokens: r.contextTokens });
    if (r.turn) this.onTurnCompleted(r.turn);
  }

  /**
   * The model answered: the turn's sign-in proof, the reply's opening, and a turn Grok started by itself (text, a thought or a new call
   * with no turn running; a late update to an earlier call starts none). The proof is the turn's first text, thought or new call, said
   * once (`answered`, §5.6): an update to a call is the tool's, not the API's.
   */
  private agentSpoke(kind: string, update: Record<string, unknown>): void {
    if (!this.turn) {
      if (!this.opened || kind === 'tool_call_update') return;
      this.turn = { promptIds: [], prompted: false, answered: false, signals: {}, reply: '', replyOpen: true, cancelSent: false, cancelledByUser: false };
      this.emit({ type: 'turn_started' });
    }
    const t = this.turn;
    if (!t.answered && kind !== 'tool_call_update') {
      t.answered = true;
      this.emit({ type: 'answered' });
    }
    if (kind === 'tool_call' || kind === 'tool_call_update') t.replyOpen = false;
    else if (kind === 'agent_message_chunk' && t.replyOpen && t.reply.length < REPLY_OPENING_CHARS) {
      t.reply = (t.reply + acpContentText(update.content)).slice(0, REPLY_OPENING_CHARS);
    }
  }

  private onTurnCompleted(turn: AcpTurn): void {
    if (turn.costUsd !== undefined && Number.isFinite(turn.costUsd)) {
      this.costUsd += turn.costUsd;
      this.emit({ type: 'cost', totalUsd: this.costUsd });
    }
    const t = this.turn;
    if (!t) return;
    t.completed = turn;
    // A turn Grok started has no prompt answer to wait for: its turn_completed ends it.
    if (!t.prompted) void this.finishTurn(t, { stopReason: turn.stopReason }, undefined).catch((e: unknown) => console.error('[GrokDriver] a turn end failed', e));
  }

  // ---- stop and exit ----------------------------------------------------------------------------------------------

  /**
   * D21: session/cancel (a turn running) and up to `cancelWaitMs` for its end, session/close (≤ 1 s, errors ignored; skipped when the
   * cancel went unanswered), EOF, max(graceMs, exitGraceMs), SIGTERM, SIGKILL 2 s later. The cancel and the close share
   * max(1 s, cancelWaitMs + 0.5 s), so a dispose (cancelWaitMs 2 s, grace 4 s) ends within 8.5 s, under the 10 s quit timeout. Once only.
   */
  stop(o: { cancelWaitMs: number; graceMs: number }): Promise<void> {
    this.stopPromise ??= this.stopNow(o);
    return this.stopPromise;
  }

  private async stopNow(o: { cancelWaitMs: number; graceMs: number }): Promise<void> {
    this.stopRequested = true;
    const proc = this.proc;
    if (!proc) {
      // Nothing spawned, and nothing will be: start() checks for a stop right before it spawns (no await between), and rejects `stopped`.
      this.dead = true;
      return;
    }
    if (proc.exited) return;
    const started = Date.now();
    const budget = Math.max(GROK_CLOSE_TIMEOUT_MS, o.cancelWaitMs + GROK_CLOSE_TIMEOUT_MS / 2);
    let unanswered = false;
    if (this.turn || this.asks.size > 0) {
      const ended = this.turnEnded();
      this.interrupt();
      if (o.cancelWaitMs > 0 && this.turn) {
        let timer: NodeJS.Timeout | undefined;
        const timedOut = await Promise.race([
          ended.then(() => false),
          new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(true), o.cancelWaitMs); }),
        ]);
        if (timer) clearTimeout(timer);
        unanswered = timedOut;
      }
    }
    const left = budget - (Date.now() - started);
    if (this.opened && !unanswered && left > 0 && !proc.exited) {
      await proc.request('session/close', { sessionId: this.sid }, Math.min(GROK_CLOSE_TIMEOUT_MS, left)).catch(() => undefined);
    }
    await proc.stop({ graceMs: Math.max(o.graceMs, this.exitGraceMs) });
  }

  private onProcessExit(code: number | null, signal: NodeJS.Signals | null): void {
    this.dead = true;
    const midTurn = this.turn !== undefined;
    this.turn = undefined;
    this.asks.clear();
    this.resolveTurnWaiters();
    if (!this.opened) return;   // start() reports a failed start
    const exitedCleanly = this.stopRequested || (code === 0 && signal === null && !midTurn);
    const tail = stderrForUi(this.proc?.stderrTail() ?? '', 5, this.env);
    const crashText = `Grok exited unexpectedly (${signal ?? `code ${code}`})${tail ? `\n${tail}` : ''}`;
    try {
      this.o.onExit?.({ code, signal, exitedCleanly, crashText });
    } catch (e) {
      console.error('[GrokDriver] onExit threw', e);
    }
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private emit(e: AgentEvent): void {
    try {
      this.o.onEvent(e);
    } catch (err) {
      console.error(`[GrokDriver] a ${e.type} listener threw`, err);
    }
  }
}
