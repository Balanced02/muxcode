// node-pty terminals for a session: the user's login shell, or interactive claude on the session (docs/ARCHITECTURE.md §5.9).
//
// kind 'shell': `$SHELL -l` in the session cwd with the session account's env, so a `claude` typed there runs on that account.
// No lock and no transcript tail: it does not touch the session itself.
// kind 'claude': the interactive TUI on the session under the single-writer rule (§0 rule 6): the chat process is released
// first, the session id is locked, the TUI resumes the latest segment (or starts one with --session-id), and the segment
// transcript is tailed for limit records (TF 4.2) -> terminal.limit. switchAccount continues it on another account by forking
// the transcript into the target profile (TF 3.5).
// Both kinds: every chunk of output also goes through the terminal's mirror (mirror.ts), a headless xterm of the pty's size, and carries
// its offset; snapshot() is the screen up to that offset, which a window that takes the terminal over starts from (§5.9, §5.10).

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Account, AccountUsageState, AppSettings, BinaryInfo, LimitBlock, PermissionMode, Segment, SegmentEndReason, TerminalKind } from '@shared/models';
import type { MuxEvent, TerminalOpenOptions } from '@shared/ipc';
import { classifyTranscriptRecord } from '@shared/usage/classify';
import { formatResetsIn } from '@shared/usage/format';
import { activeBlockFor, modelOffered } from '@shared/usage/rank';
import { effortForModel } from '@shared/effort';
import type { SessionManager } from '../sessions/SessionManager';
import type { ConversationStore } from '../sessions/ConversationStore';
import type { LiveLock } from '../sessions/liveLock';
import type { TranscriptIndex } from '../sessions/TranscriptIndex';
import { projectSlug } from '../sessions/jsonl';
import { readerFor } from '../sessions/segmentReaders';
import { assertValidCodexHome, assertValidCopilotHome, assertValidGrokHome, buildChildEnv, CLI_ONLY_KEYS } from '../env/childEnv';
import { CODEX_NO_TERMINAL, COPILOT_NO_TERMINAL, GROK_NO_TERMINAL, PROVIDER_CAPS, providerOf, type ProviderTagged } from '@shared/providers';
import { terminalArgs } from '../claude/args';
import { TranscriptTail } from './transcriptTail';
import { nodePtySpawn } from './ptyFactory';
import { createTerminalMirror, type TerminalMirror, type TerminalSnapshot } from './mirror';
import { crossesOrgBoundary, signInLossLine } from '@shared/accounts';
import { typeInRefusal, typeInRefusalText } from '@shared/agents/backgroundLimit';

/** The subset of a node-pty IPty the manager uses. */
export interface PtyLike {
  readonly pid: number;
  onData(cb: (data: string) => void): { dispose(): void };
  onExit(cb: (e: { exitCode: number; signal?: number }) => void): { dispose(): void };
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

/** node-pty `spawn` shape (injectable so unit tests never load the native addon). */
export type PtySpawn = (file: string, args: string[], o: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> }) => PtyLike;

export interface TerminalManagerOptions {
  sessions: SessionManager;
  store: ConversationStore;
  accounts: () => Account[];
  binary: () => BinaryInfo;
  baseEnv: () => Record<string, string | undefined>;
  spawn?: PtySpawn;                                  // default: node-pty, loaded lazily (ptyFactory.ts)
  // ---- additive, all optional ----
  settings?: () => AppSettings;                      // confirmCrossOrgSwitch for switchAccount (default: confirm)
  lock?: LiveLock;                                   // the app's single-writer lock, shared with SessionManager
  index?: Pick<TranscriptIndex, 'findLiveHolders'>;  // refuse a claude terminal while another process writes the session (§0 rule 6)
  onBlock?: (block: LimitBlock, o: { terminalId: string; conversationId: string }) => void;   // e.g. usage.ingestBlock + activity limit_hit
  usage?: { getAll(): AccountUsageState[] };         // switchAccount refuses a limited target like SessionManager.continueOn (UsageMonitor)
  now?: () => number;
  newId?: () => string;                              // uuid v4 for --session-id
  killGraceMs?: number;                              // SIGHUP -> SIGKILL delay (2000)
  pollMs?: number;                                   // transcript poll interval (1000)
  /** The tombstones' bounds (default TERMINAL_TOMBSTONES_PER_SESSION, TERMINAL_TOMBSTONES_MAX, TERMINAL_TOMBSTONE_MS). */
  tombstones?: { perSession?: number; max?: number; ttlMs?: number };
}

export interface TerminalInfo {
  terminalId: string; conversationId: string; kind: TerminalKind; accountId: string; pid: number;
  sessionId?: string; segmentId?: string; transcriptPath?: string;
  /** The last usage limit the TUI reported (terminal.limit), until a switch to another account succeeds. */
  limit?: LimitBlock;
  /** When it last printed anything or was typed into (epoch ms; its start before either): the parked-shell sweep reads it (§5.10). */
  lastActivityAt: number;
}

/**
 * A terminal whose process ended by itself (not closed by its window), kept so its tab can still say why after its session moves to
 * another window (§5.9 Tombstones): its last screen, its exit code and a limit it reported.
 */
export interface TerminalTombstone {
  terminalId: string;
  conversationId: string;
  kind: TerminalKind;
  exitCode: number | null;
  snapshot: TerminalSnapshot;
  limit?: LimitBlock;
  exitedAt: number;
}

export const DEFAULT_COLS = 80;
export const DEFAULT_ROWS = 24;
const MAX_DIMENSION = 2000;
export const KILL_GRACE_MS = 2000;
export const TERMINAL_NAME = 'xterm-256color';
export const DEFAULT_SHELL = '/bin/zsh';
/** A repaint nudge (resize `{ repaint }` at an unchanged size): one row fewer, then the real size this much later. */
export const REPAINT_NUDGE_MS = 80;
/**
 * A shell opened with `initialInput` types it in once its line editor asks for a line: zsh (and bash 5.1+, fish) turn bracketed paste on
 * (`ESC[?2004h`) every time they start reading one. Until then something else may be reading the tty — an rc file's `read -k 1` prompt
 * (oh-my-zsh's "Would you like to update? [Y/n]") acts on a single key — so nothing is typed on a timer into zsh or fish, which always
 * say so. A shell that may never say so (bash 3.2, sh) gets it once its output has been quiet for INITIAL_INPUT_QUIET_MS. Either way,
 * main gives up after INITIAL_INPUT_WAIT_MS and types nothing; `terminal.typedIn` tells the window which happened.
 */
export const INITIAL_INPUT_WAIT_MS = 30_000;
export const INITIAL_INPUT_QUIET_MS = 1_000;
const LINE_EDITOR_READY = '\x1b[?2004h';
/** Shells whose line editor always turns bracketed paste on as it reads a line (by the executable's name). */
const SIGNALLING_SHELLS: ReadonlySet<string> = new Set(['zsh', 'fish']);
/** Tombstones kept per session (the oldest goes first), in all, and for how long after the exit. */
export const TERMINAL_TOMBSTONES_PER_SESSION = 8;
export const TERMINAL_TOMBSTONES_MAX = 32;
export const TERMINAL_TOMBSTONE_MS = 30 * 60_000;
/** How often tombstones past TERMINAL_TOMBSTONE_MS are let go while there are any. */
const TOMBSTONE_PRUNE_MS = 60_000;

/** Removed from every terminal env on top of buildChildEnv's own drops. */
export const TERMINAL_DROPPED_KEYS: readonly string[] = [
  // An interactive `claude` (typed in the shell, or the claude kind's TUI) must not identify as the SDK (TF 1.5, TF 8.3 q13).
  ...CLI_ONLY_KEYS,
  // Per-process values of whatever launched MuxCode; stale in a new terminal (COLUMNS/LINES would beat the pty size).
  'PWD', 'OLDPWD', 'SHLVL', '_', 'COLUMNS', 'LINES',
  // Identity of the terminal MuxCode was started from: the pty is xterm.js, whatever TUIs would detect otherwise.
  'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'TERM_SESSION_ID', 'LC_TERMINAL', 'LC_TERMINAL_VERSION', 'COLORFGBG',
  'TMUX', 'TMUX_PANE', 'STY', 'WINDOWID', 'WT_SESSION', 'TERMINAL_EMULATOR', 'INSIDE_EMACS', 'VTE_VERSION',
];
/** Host-terminal and Electron families (ELECTRON_RUN_AS_NODE would break every Electron app started from the shell). */
export const TERMINAL_DROPPED_KEY_RE = /^(ELECTRON_|ITERM_|KITTY_|WEZTERM_|ALACRITTY_|GHOSTTY_|VSCODE_)/;

/**
 * Env of a terminal pty (both kinds): buildChildEnv(base, account) minus TERMINAL_DROPPED_KEYS / TERMINAL_DROPPED_KEY_RE, plus
 * TERM=xterm-256color, COLORTERM=truecolor, LANG=en_US.UTF-8 when no locale is set (a Finder-launched app has none), and
 * MUXCODE_SESSION_ID. CLAUDE_CONFIG_DIR is set exactly for non-default accounts only (buildChildEnv, TF 1.3).
 * A Grok account's shell (it never gets a claude terminal) is the same shell with GROK_HOME as its account instead: exactly for a
 * non-default home (validated, TF 10.2), never CLAUDE_CONFIG_DIR, so a `grok` typed there runs on that account. A Copilot account's
 * shell sets COPILOT_HOME the same way, and a Codex account's CODEX_HOME. The rest of a driver's child env is MuxCode's own child's, not
 * the owner's shell's. GitHub tokens and OPENAI_API_KEY stay: the shell is not the Copilot ACP child or the Codex app server.
 */
export function buildTerminalEnv(base: Record<string, string | undefined>, account: { configDir: string | null } & ProviderTagged,
  conversationId: string): Record<string, string> {
  const provider = providerOf(account);
  const env = buildChildEnv(base, provider === 'claude' ? { configDir: account.configDir } : { configDir: null });
  for (const key of Object.keys(env)) {
    if (TERMINAL_DROPPED_KEYS.includes(key) || TERMINAL_DROPPED_KEY_RE.test(key)) delete env[key];
  }
  if (provider === 'grok' && account.configDir !== null) {
    assertValidGrokHome(account.configDir, env.HOME!);
    env.GROK_HOME = account.configDir;
  }
  if (provider === 'copilot' && account.configDir !== null) {
    assertValidCopilotHome(account.configDir, env.HOME!);
    env.COPILOT_HOME = account.configDir;
  }
  if (provider === 'codex' && account.configDir !== null) {
    assertValidCodexHome(account.configDir, env.HOME!);
    env.CODEX_HOME = account.configDir;
  }
  env.TERM = TERMINAL_NAME;
  env.COLORTERM = 'truecolor';
  if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = 'en_US.UTF-8';
  env.MUXCODE_SESSION_ID = conversationId;
  return env;
}

/** `<profile>/projects/<slug(realpath cwd)>/<sid>.jsonl`, where the CLI writes a session started in `cwd` (TF 3.1, 3.2). */
export function transcriptPathFor(configDir: string | null, home: string, cwd: string, sessionId: string): string {
  let real = cwd;
  try {
    real = fs.realpathSync.native(cwd);
  } catch {
    /* checked by the caller */
  }
  return path.join(configDir ?? path.join(home, '.claude'), 'projects', projectSlug(real), `${sessionId}.jsonl`);
}

/** §0 rule 7 org-boundary rule, shared with the renderer (src/shared/accounts.ts); re-exported for existing importers. */
export { crossesOrgBoundary };

/** "claude-work needs sign-in", plus what happened to it when a turn found its sign-in lost (§5.6): ": its sign-in was revoked". */
function needsSignInText(a: Account): string {
  const lost = signInLossLine(a);
  return `${a.alias} needs sign-in${lost ? `: its ${lost.toLowerCase()}` : ''}`;
}

/** Segment end reason for a limit block: five_hour -> limit_5h, seven_day -> limit_week, model windows -> limit_model, unknown -> limit_5h. */
export function endReasonForBlock(block: LimitBlock): SegmentEndReason {
  if (block.kind === 'five_hour') return 'limit_5h';
  if (block.kind === 'seven_day') return 'limit_week';
  if (block.kind === 'unknown') return block.scope === 'model' ? 'limit_model' : 'limit_5h';
  return 'limit_model';
}

/** Only these transcript lines can hold a limit record, so no other line is JSON-parsed (tool results can be megabytes). */
function mayBeApiError(line: Buffer): boolean {
  return line.includes('"isApiErrorMessage"') || line.includes('"error":');
}

/** A main-chain assistant record from a real model reply: the session got past any limit reported before it. */
function isSuccessfulReply(record: Record<string, any>): boolean {
  if (record.type !== 'assistant' || record.isSidechain === true || record.isApiErrorMessage === true) return false;
  if (typeof record.error === 'string' && record.error !== '') return false;
  const model = record.message?.model;
  return typeof model === 'string' && model !== '' && model !== '<synthetic>';
}

/** C0/C1 control characters (an alias written into the terminal stream must not carry escape sequences). */
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * A terminal.open's `initialInput`: undefined for none (absent or ''), the text for a shell, and an error for a claude terminal, a value
 * that is not text, or text MuxCode must not type: a line break or any other control character could run something by itself.
 */
function initialInputOf(v: unknown, kind: TerminalKind): string | undefined {
  if (v === undefined || v === '') return undefined;
  if (kind !== 'shell') throw new Error('Only a shell can be opened with a command typed in');
  if (typeof v !== 'string') throw new Error('The command to type in must be text');
  const refusal = typeInRefusal(v);
  if (refusal) throw new Error(typeInRefusalText(refusal));
  return v;
}

function dimension(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? Math.min(v, MAX_DIMENSION) : fallback;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function sendSignal(pty: PtyLike, signal: string): void {
  try {
    pty.kill(signal);
  } catch {
    /* already gone */
  }
}

/** Resolves true when `p` settles within `ms`, false on timeout. */
function settlesWithin(p: Promise<void>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    void p.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

interface PtyRun {
  pty: PtyLike;
  subscriptions: { dispose(): void }[];
  exited: boolean;
  replaced: boolean;                   // killed by switchAccount: its exit is not the terminal's exit and its output is dropped
  exit: Promise<void>;
  forceExit(): void;
}

type TerminalState = 'running' | 'switching' | 'closing' | 'closed';

interface Terminal {
  id: string;
  conversationId: string;
  kind: TerminalKind;
  cols: number;
  rows: number;
  accountId: string;
  run: PtyRun;
  state: TerminalState;
  finalizing: boolean;
  closeRequested: boolean;
  queue: MuxEvent[] | null;            // events held until open() has returned, so the renderer knows the id first
  mirror: TerminalMirror;              // the screen in main (§5.9): every chunk of terminal.data goes through it, and sets its offset
  nudge?: ReturnType<typeof setTimeout>;   // a repaint nudge's restore, pending
  closed: Promise<void>;
  resolveClosed(): void;
  // kind 'claude'
  sessionId?: string;
  segmentId?: string;
  transcriptPath?: string;
  lockedSessionId?: string;
  tail?: TranscriptTail;
  tailSince: number;                   // records timestamped before this are history (fork copies, rewrites)
  seenUuids: Set<string>;
  seenLimits: Map<string, number>;     // reported block key -> record time; cleared by a later successful reply or a new segment
  lastLimit?: LimitBlock;              // the last terminal.limit, until a switch succeeds (a tombstone and an adopted tab keep it)
  lastActivityAt: number;              // the last output or input (TerminalInfo.lastActivityAt)
  typeIn?: PendingTypeIn;              // kind 'shell' opened with initialInput, until it is typed in or given up
}

/** A command waiting to be typed into a new shell (TerminalOpenOptions.initialInput): never with a newline. */
interface PendingTypeIn {
  text: string;
  /** The end of the output so far, so a readiness sequence split across two chunks is still seen. */
  tail: string;
  /** zsh or fish: typed only once the line editor says it is ready (no quiet-output fallback). */
  signals: boolean;
  /** INITIAL_INPUT_WAIT_MS after the open: nothing is typed. */
  giveUp: ReturnType<typeof setTimeout>;
  /** Another shell: INITIAL_INPUT_QUIET_MS after its latest output. */
  quiet?: ReturnType<typeof setTimeout>;
}

const PENDING = Symbol('pending');

/**
 * Emits 'event' (MuxEvent: terminal.data / terminal.exit / terminal.limit), and 'dropped' (terminalId) when a tombstone is let go: its
 * tab was closed, it aged out, or it was past a bound.
 */
export class TerminalManager extends EventEmitter {
  private readonly o: TerminalManagerOptions;
  private readonly spawnPty: PtySpawn;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly killGraceMs: number;
  private readonly terms = new Map<string, Terminal>();
  /** conversationId -> its claude terminal id (or PENDING while one starts): at most one TUI per session. */
  private readonly claudeSlots = new Map<string, string | typeof PENDING>();
  /** Terminals that ended by themselves, oldest first (§5.9 Tombstones). */
  private readonly graves = new Map<string, TerminalTombstone>();
  private readonly tombstoneBounds: { perSession: number; max: number; ttlMs: number };
  private pruneTimer: ReturnType<typeof setInterval> | undefined;
  private disposed = false;

  constructor(o: TerminalManagerOptions) {
    super();
    this.o = o;
    this.spawnPty = o.spawn ?? nodePtySpawn;
    this.now = o.now ?? Date.now;
    this.newId = o.newId ?? randomUUID;
    this.killGraceMs = o.killGraceMs !== undefined && Number.isFinite(o.killGraceMs) && o.killGraceMs >= 0 ? o.killGraceMs : KILL_GRACE_MS;
    this.tombstoneBounds = {
      perSession: o.tombstones?.perSession ?? TERMINAL_TOMBSTONES_PER_SESSION,
      max: o.tombstones?.max ?? TERMINAL_TOMBSTONES_MAX,
      ttlMs: o.tombstones?.ttlMs ?? TERMINAL_TOMBSTONE_MS,
    };
  }

  /**
   * kind 'shell' (default): `$SHELL -l` (baseEnv.SHELL when absolute, else /bin/zsh) in the conversation cwd, env = buildTerminalEnv.
   * No single-writer lock; it does not resume the session. Rejects an account the project's `allowedAccountIds` excludes (§0 rule 7).
   * kind 'claude': checks that can fail (cwd, account, project policy, account needing sign-in, config dir, binary) -> sessions.releaseForTerminal -> spawn the binary with
   * terminalArgs in the cwd: `--resume <sid>` of the latest
   * segment (`--session-id <sid>` when its transcript does not exist yet), or a new `--session-id <uuid>` plus a new Segment for a
   * session without segments; model and permission mode of the conversation. Tails the segment transcript -> terminal.limit.
   * Default size 80×24. Output produced before this promise resolves is delivered right after it.
   */
  async open(conversationId: string, opts?: TerminalOpenOptions): Promise<{ terminalId: string }> {
    if (this.disposed) throw new Error('Terminals are shut down');
    const kind = opts?.kind ?? 'shell';
    if (kind !== 'shell' && kind !== 'claude') throw new Error(`Unknown terminal kind: ${String(kind)}`);
    const cols = dimension(opts?.cols, DEFAULT_COLS);
    const rows = dimension(opts?.rows, DEFAULT_ROWS);
    const input = initialInputOf(opts?.initialInput, kind);
    const t = kind === 'shell' ? this.openShell(conversationId, cols, rows, input) : await this.openClaude(conversationId, cols, rows);
    setImmediate(() => this.flushQueue(t));
    return { terminalId: t.id };
  }

  write(id: string, data: string): void {
    const t = this.terms.get(id);
    if (!t || t.state !== 'running' || t.run.exited || typeof data !== 'string') return;   // typing after exit or during a switch
    t.lastActivityAt = this.now();
    try {
      t.run.pty.write(data);
    } catch {
      /* the pty is closing */
    }
  }

  /**
   * The pty's size, and the mirror's. `repaint` (a window that has just taken the terminal over, §5.10): when the size is unchanged,
   * the pty is made one row shorter and put back REPAINT_NUDGE_MS later, so the program gets two real SIGWINCHes and redraws (TIOCSWINSZ
   * raises SIGWINCH only for a size that differs, and two changes too close together can reach a program as none). The mirror keeps the
   * real size throughout, like the window's xterm. A resize while a nudge is pending replaces its restore.
   */
  resize(id: string, cols: number, rows: number, o?: { repaint?: boolean }): void {
    const t = this.terms.get(id);
    if (!t || t.state === 'closed') return;
    const c = dimension(cols, 0);
    const r = dimension(rows, 0);
    if (!c || !r) return;
    const same = c === t.cols && r === t.rows;
    const nudging = t.nudge !== undefined;
    this.stopNudge(t);
    t.cols = c;
    t.rows = r;                        // a pty started by switchAccount uses the latest size
    t.mirror.resize(c, r);
    if (t.run.exited) return;
    if (o?.repaint === true && same && !nudging) {
      this.resizePty(t, c, r > 1 ? r - 1 : r + 1);
      t.nudge = setTimeout(() => {
        t.nudge = undefined;
        if (t.state !== 'closed' && !t.run.exited) this.resizePty(t, t.cols, t.rows);
      }, REPAINT_NUDGE_MS);
      return;
    }
    this.resizePty(t, c, r);
  }

  /**
   * The terminal's screen exactly up to its latest `terminal.data.offset` (TerminalMirror.snapshot): what a window that takes it over
   * writes into a fresh xterm before the output that follows. undefined for an id this manager does not hold.
   */
  snapshot(id: string): Promise<TerminalSnapshot | undefined> {
    const t = this.terms.get(id);
    if (!t || t.state === 'closed') return Promise.resolve(this.tombstone(id)?.snapshot);
    return t.mirror.snapshot();
  }

  /** The tombstone of a terminal that ended by itself less than TERMINAL_TOMBSTONE_MS ago; undefined otherwise. */
  tombstone(id: string): TerminalTombstone | undefined {
    this.pruneTombstones();
    return this.graves.get(id);
  }

  /** A session's tombstones, oldest first. */
  tombstones(conversationId: string): TerminalTombstone[] {
    this.pruneTombstones();
    return [...this.graves.values()].filter((g) => g.conversationId === conversationId);
  }

  /** Lets a session's tombstones go (it was archived, removed, or its folder is going away). */
  dropTombstones(conversationId: string): void {
    for (const g of [...this.graves.values()]) if (g.conversationId === conversationId) this.dropTombstone(g.terminalId);
  }

  /** Lets the tombstones older than TERMINAL_TOMBSTONE_MS go. Runs by itself every minute while there are any. */
  pruneTombstones(): void {
    const now = this.now();
    for (const g of [...this.graves.values()]) if (now - g.exitedAt >= this.tombstoneBounds.ttlMs) this.dropTombstone(g.terminalId);
  }

  /**
   * SIGHUP, then SIGKILL after 2 s; stops the transcript watchers and releases the lock. Resolves after terminal.exit. Idempotent.
   * For a terminal that already ended by itself, lets its tombstone go (its tab was closed).
   */
  async close(id: string): Promise<void> {
    const t = this.terms.get(id);
    if (!t) {
      this.dropTombstone(id);
      return;
    }
    t.closeRequested = true;
    if (t.state === 'running') {
      t.state = 'closing';
      void this.killRun(t.run);
    }
    await t.closed;
  }

  /**
   * kind 'claude' only. Rejects like SessionManager.continueOn: target unknown, the same account, not allowed by the project,
   * needing sign-in, crossing an org boundary without `acknowledgeCrossOrg` (when settings.confirmCrossOrgSwitch), or limited for the
   * session's model (`usage`: an unexpired block that applies, activeBlockFor).
   * Then (TF 3.5): kill the pty and wait -> end the source segment ('manual'; a limit end stays) -> new pty on the target with
   * `--resume <absolute source transcript> --fork-session --session-id <uuid>` + model + permission mode -> new Segment
   * (handoffMode 'full_history', forkedFromSegmentId). The model is the conversation's, else the source transcript tail's; a model the
   * target's model list lacks is not passed (the target's default runs) and is cleared from the conversation. The terminal id stays the
   * same and no terminal.exit is emitted for the replaced pty. When the source transcript does not exist yet (nothing was sent), the
   * target starts a new session ('clean').
   */
  async switchAccount(terminalId: string, toAccountId: string, o?: { acknowledgeCrossOrg?: boolean }): Promise<{ terminalId: string }> {
    const t = this.terms.get(terminalId);
    if (!t || t.state === 'closing' || t.state === 'closed' || t.finalizing || t.run.exited) throw new Error('This terminal is not running');
    if (t.kind !== 'claude') throw new Error('Only a Claude terminal can continue on another account');
    if (t.state === 'switching') throw new Error('This terminal is already switching accounts');

    const conversation = this.conversation(t.conversationId);
    const accounts = this.o.accounts();
    const target = accounts.find((a) => a.id === toAccountId);
    if (!target) throw new Error(`Unknown account: ${toAccountId}`);
    // A fork of a Claude transcript runs `claude` in the target's profile: never a Grok home (§5.9, grok design D17). The IPC glue refuses
    // first (assertCanContinueOn), and this holds for every other caller.
    if (providerOf(target) !== 'claude') {
      throw new Error(`Only a Claude account can continue a Claude terminal session, and ${target.alias} is a ${PROVIDER_CAPS[providerOf(target)].name} account`);
    }
    if (target.id === t.accountId) throw new Error(`This session already runs on ${target.alias}`);
    const project = this.o.store.getProject(conversation.projectId);
    if (project?.allowedAccountIds && !project.allowedAccountIds.includes(target.id)) {
      throw new Error(`${target.alias} is not allowed for this workspace`);
    }
    if (target.status === 'needs_signin' || target.status === 'error') throw new Error(needsSignInText(target));
    const source = accounts.find((a) => a.id === t.accountId);
    const confirm = this.o.settings?.().confirmCrossOrgSwitch ?? true;
    if (confirm && !o?.acknowledgeCrossOrg && crossesOrgBoundary(source, target)) {
      throw new Error(`Continuing on ${target.alias} crosses an organisation boundary; acknowledgeCrossOrg is required`);
    }
    const sourceSegment = conversation.segments.find((s) => s.id === t.segmentId) ?? this.o.store.latestSegment(t.conversationId);
    if (!sourceSegment) throw new Error('This session has no segment to continue');
    if (providerOf(sourceSegment) === 'copilot' || providerOf(source) === 'copilot') throw new Error(COPILOT_NO_TERMINAL);
    if (providerOf(sourceSegment) === 'codex' || providerOf(source) === 'codex') throw new Error(CODEX_NO_TERMINAL);
    if (providerOf(sourceSegment) !== 'claude' || providerOf(source) !== 'claude') throw new Error(GROK_NO_TERMINAL);   // defence in depth: never forked
    const cwd = this.checkCwd(conversation.cwd);
    const binary = this.binaryPath();
    const env = buildTerminalEnv(this.o.baseEnv(), target, t.conversationId);   // throws for an invalid config dir, before anything stops
    const permissionMode = this.permissionModeOf(conversation);
    // Bypass gate flag (TF 5.9): a bypass terminal only carries --allow-dangerously-skip-permissions when the Settings opt-in is on.
    const allowBypass = this.o.settings?.().allowBypassPermissions === true;
    // Like SessionManager.continueOn: the conversation's model, else the newest real model in the source transcript (TF 3.5 step 4).
    let sourceModel = conversation.model ?? await this.tailModel(sourceSegment);
    this.assertNotLimited(target, sourceModel);
    // TF 3.5 step 3: no other live process on the source session (its transcript may not exist yet and still be claimed).
    await this.assertNoOtherWriter(sourceSegment.claudeSessionId, t.run.pty.pid);
    const stateNow = t.state as TerminalState;   // re-read after the awaits (TS keeps the earlier narrowing)
    if (stateNow === 'switching') throw new Error('This terminal is already switching accounts');   // a concurrent call got here first
    if (stateNow !== 'running' || t.closeRequested || t.run.exited || t.finalizing) throw new Error('This terminal is not running');
    this.assertNotLimited(target, sourceModel);   // a limit may have been reported during the awaits

    t.state = 'switching';
    const old = t.run;
    old.replaced = true;
    let newLockedSessionId: string | undefined;
    try {
      await this.killRun(old);
      await this.stopTail(t);          // after the last bytes were read: a limit record written on the way out still counts
      this.releaseLock(t);
      // Decided after the kill: the TUI creates the transcript with the first prompt, possibly right before it stopped.
      const forkable = path.isAbsolute(sourceSegment.transcriptPath) && fs.existsSync(sourceSegment.transcriptPath);
      if (sourceModel === undefined && forkable) sourceModel = await this.tailModel(sourceSegment);
      if (t.closeRequested) throw new Error('The terminal was closed');   // before endSegment: no switch happened, the session goes on
      try {
        this.o.store.endSegment(t.conversationId, sourceSegment.id, 'manual');   // idempotent: an earlier limit end is kept
      } catch (err) {
        console.error('[terminal] could not end the source segment:', err);
      }

      // A model the target's CLI model list lacks (e.g. Fable on an account that does not list it) is not forced on it: the target's default
      // model runs.
      const dropModel = modelOffered(target, sourceModel) === false;
      const model = dropModel ? undefined : sourceModel;
      // Like SessionManager.continueOn: the conversation's effort clamped to what that model accepts on the target (shared/effort.ts).
      const effort = effortForModel(conversation.effort, target.models, model);
      const sessionId = this.newId();
      const transcriptPath = transcriptPathFor(target.configDir, env.HOME, cwd, sessionId);
      const chrome = conversation.chrome === true;   // the session's Claude in Chrome choice rides along (TF 5.13)
      const args = forkable
        ? terminalArgs({ resume: sourceSegment.transcriptPath, forkSession: true, sessionId, model, effort, permissionMode, allowBypass, chrome })
        : terminalArgs({ sessionId, model, effort, permissionMode, allowBypass, chrome });
      this.acquireLock(sessionId, t.id);
      newLockedSessionId = sessionId;
      t.accountId = target.id;
      t.segmentId = undefined;         // until the new segment exists nothing may end a segment
      t.tailSince = this.now();
      t.seenLimits.clear();            // a new segment: a block reported for the old one (e.g. back on a still-limited account) counts again
      const alias = target.alias.replace(CONTROL_CHARS_RE, '');
      this.send(t, { type: 'terminal.data', terminalId: t.id, data: `\r\n\x1b[2m── Continuing on ${alias} ──\x1b[0m\r\n` });
      t.tail = this.createTail(t, transcriptPath);
      t.tail.start();                  // before the new process can write
      t.run = this.startRun(t, binary, args, cwd, env);
      const segment = this.o.store.appendSegment(t.conversationId, {
        accountId: target.id, configDir: target.configDir, claudeSessionId: sessionId, transcriptPath, startedAt: t.tailSince,
        forkedFromSegmentId: sourceSegment.id, handoffMode: forkable ? 'full_history' : 'clean',
      });
      if (dropModel && this.o.store.getConversation(t.conversationId)?.model !== undefined) {
        try {
          this.o.store.updateConversation(t.conversationId, { model: undefined });
        } catch (err) {
          console.error('[terminal] could not clear the unavailable model:', err);
        }
      }
      t.lockedSessionId = sessionId;
      t.sessionId = sessionId;
      t.segmentId = segment.id;
      t.transcriptPath = transcriptPath;
      t.lastLimit = undefined;         // the account that hit it is no longer the one this TUI runs on
      t.state = 'running';
      return { terminalId: t.id };
    } catch (err) {
      if (newLockedSessionId && t.lockedSessionId !== newLockedSessionId) this.o.lock?.release(newLockedSessionId, this.lockOwner(t.id));
      if (!t.run.exited && t.run !== old) sendSignal(t.run.pty, 'SIGKILL');
      t.tail?.stop();                  // no last pass: the failed start has nothing to report
      t.tail = undefined;
      await this.finalize(t, null);
      throw err;
    }
  }

  /** Kills every pty (SIGHUP, SIGKILL after 2 s), lets every tombstone go and refuses new terminals. */
  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.all([...this.terms.keys()].map((id) => this.close(id)));
    for (const id of [...this.graves.keys()]) this.dropTombstone(id);
  }

  /**
   * Whether the terminal's close has started (set synchronously by close(), before its SIGHUP): such a terminal is never handed to
   * another window (§5.10), so a tab the owner has just closed never comes back.
   */
  isClosing(terminalId: string): boolean {
    const t = this.terms.get(terminalId);
    return t !== undefined && (t.closeRequested || t.state === 'closing');
  }

  /** Snapshot of one terminal (undefined once it has exited). */
  info(terminalId: string): TerminalInfo | undefined {
    const t = this.terms.get(terminalId);
    if (!t || t.state === 'closed') return undefined;
    return {
      terminalId: t.id, conversationId: t.conversationId, kind: t.kind, accountId: t.accountId, pid: t.run.pty.pid, lastActivityAt: t.lastActivityAt,
      ...(t.sessionId !== undefined ? { sessionId: t.sessionId } : {}),
      ...(t.segmentId !== undefined ? { segmentId: t.segmentId } : {}),
      ...(t.transcriptPath !== undefined ? { transcriptPath: t.transcriptPath } : {}),
      ...(t.lastLimit !== undefined ? { limit: t.lastLimit } : {}),
    };
  }

  /** The running claude terminal of a conversation, if any (e.g. to route continueOn to switchAccount). */
  claudeTerminalFor(conversationId: string): string | undefined {
    const slot = this.claudeSlots.get(conversationId);
    return typeof slot === 'string' ? slot : undefined;
  }

  // ---- open ----

  private openShell(conversationId: string, cols: number, rows: number, initialInput?: string): Terminal {
    const conversation = this.conversation(conversationId);
    const cwd = this.checkCwd(conversation.cwd);
    const account = this.accountFor(conversationId);
    // The shell exports the account's CLAUDE_CONFIG_DIR (a Grok account's GROK_HOME): the project policy applies like for chat (§0 rule 7).
    // A signed-out account is fine here (a shell is where `claude auth login` can run).
    this.assertAllowed(conversation, account);
    const base = this.o.baseEnv();
    const env = buildTerminalEnv(base, account, conversationId);
    const shell = typeof base.SHELL === 'string' && path.isAbsolute(base.SHELL) ? base.SHELL : DEFAULT_SHELL;
    const t = this.newTerminal(conversationId, 'shell', cols, rows, account.id);
    try {
      t.run = this.startRun(t, shell, ['-l'], cwd, env);
    } catch (err) {
      t.mirror.dispose();
      throw err;
    }
    this.terms.set(t.id, t);
    if (initialInput !== undefined) {
      const giveUp = setTimeout(() => this.typeIn(t, false), INITIAL_INPUT_WAIT_MS);
      giveUp.unref?.();
      t.typeIn = { text: initialInput, tail: '', signals: SIGNALLING_SHELLS.has(path.basename(shell)), giveUp };
    }
    return t;
  }

  /** A shell with initial input to type saw output: its line editor is ready on `ESC[?2004h`, else (not zsh or fish) once it goes quiet. */
  private typeInOnOutput(t: Terminal, data: string): void {
    const pending = t.typeIn;
    if (!pending) return;
    const seen = pending.tail + data;
    if (seen.includes(LINE_EDITOR_READY)) {
      this.typeIn(t, true);
      return;
    }
    pending.tail = seen.slice(-(LINE_EDITOR_READY.length - 1));
    if (pending.signals) return;
    clearTimeout(pending.quiet);
    pending.quiet = setTimeout(() => this.typeIn(t, true), INITIAL_INPUT_QUIET_MS);
    pending.quiet.unref?.();
  }

  /**
   * Types a shell's initial input once its line editor is ready (`typeIt`), or gives it up: the text alone, never a newline, so nothing
   * runs until the owner presses ↵ in that terminal (DESIGN §6.1; open() refused any control character in it). Then `terminal.typedIn`
   * says which, after the output that made it so, and after the text has gone to the pty.
   */
  private typeIn(t: Terminal, typeIt: boolean): void {
    const pending = t.typeIn;
    if (!pending) return;
    clearTimeout(pending.giveUp);
    clearTimeout(pending.quiet);
    t.typeIn = undefined;
    if (typeIt) this.write(t.id, pending.text);
    this.send(t, { type: 'terminal.typedIn', terminalId: t.id, typed: typeIt });
  }

  private async openClaude(conversationId: string, cols: number, rows: number): Promise<Terminal> {
    for (let slot = this.claudeSlots.get(conversationId); slot !== undefined; slot = this.claudeSlots.get(conversationId)) {
      const other = typeof slot === 'string' ? this.terms.get(slot) : undefined;
      if (slot === PENDING) throw new Error('A Claude terminal is already starting for this session');
      if (other && other.state !== 'closing' && !other.finalizing) throw new Error('A Claude terminal is already open for this session');
      if (other) await other.closed;
      else this.claudeSlots.delete(conversationId);
    }
    if (this.disposed) throw new Error('Terminals are shut down');
    // Unknown session, missing folder, disconnected account, invalid config dir, no binary: fail before the chat is stopped
    // (a failed open must not interrupt a running chat turn). Checked again after the release.
    this.prepareClaude(conversationId);
    this.claudeSlots.set(conversationId, PENDING);
    let t: Terminal | undefined;
    try {
      await this.o.sessions.releaseForTerminal(conversationId);   // the chat process stops first: one writer per session (§0 rule 6)
      if (this.disposed) throw new Error('Terminals are shut down');
      const { conversation, cwd, account, env, binary } = this.prepareClaude(conversationId);
      const latest = this.o.store.latestSegment(conversationId);
      const model = conversation.model;
      const permissionMode = this.permissionModeOf(conversation);
      // Bypass gate flag (TF 5.9): only with the Settings opt-in, same rule as chat spawns.
      const allowBypass = this.o.settings?.().allowBypassPermissions === true;
      const effort = effortForModel(conversation.effort, account.models, model);   // the chat's rule: clamped to the model on this account
      const chrome = conversation.chrome === true;   // Claude in Chrome, like the chat's spawns (TF 5.13)

      let sessionId: string;
      let transcriptPath: string;
      let args: string[];
      if (latest) {
        sessionId = latest.claudeSessionId;
        transcriptPath = latest.transcriptPath;
        await this.assertNoOtherWriter(sessionId);
        if (this.disposed) throw new Error('Terminals are shut down');   // dispose() ran during the await and cannot see this terminal
        // A segment whose process never wrote anything has no transcript: resuming it would fail, so claim the same id instead.
        args = fs.existsSync(transcriptPath)
          ? terminalArgs({ resume: sessionId, model, effort, permissionMode, allowBypass, chrome })
          : terminalArgs({ sessionId, model, effort, permissionMode, allowBypass, chrome });
      } else {
        sessionId = this.newId();
        transcriptPath = transcriptPathFor(account.configDir, env.HOME, cwd, sessionId);
        args = terminalArgs({ sessionId, model, effort, permissionMode, allowBypass, chrome });
      }

      t = this.newTerminal(conversationId, 'claude', cols, rows, account.id);
      this.acquireLock(sessionId, t.id);
      t.lockedSessionId = sessionId;
      t.tailSince = this.now();
      t.tail = this.createTail(t, transcriptPath);
      t.tail.start();                  // offsets of existing files are taken before the TUI can append to them
      t.run = this.startRun(t, binary, args, cwd, env);
      this.terms.set(t.id, t);
      let segment: Segment | undefined = latest;
      if (!segment) {
        try {
          segment = this.o.store.appendSegment(conversationId, {
            accountId: account.id, configDir: account.configDir, claudeSessionId: sessionId, transcriptPath, startedAt: t.tailSince,
          });
        } catch (err) {
          sendSignal(t.run.pty, 'SIGKILL');
          throw err;
        }
      }
      t.sessionId = sessionId;
      t.segmentId = segment.id;
      t.transcriptPath = transcriptPath;
      this.claudeSlots.set(conversationId, t.id);
      return t;
    } catch (err) {
      if (t) {
        t.tail?.stop();
        t.tail = undefined;
        t.state = 'closed';
        this.releaseLock(t);
        this.terms.delete(t.id);
        if (t.run) t.run.replaced = true;   // its exit (if it started) must not emit for a terminal the caller never got
        t.mirror.dispose();
      }
      if (this.claudeSlots.get(conversationId) === PENDING) this.claudeSlots.delete(conversationId);
      throw err;
    }
  }

  /**
   * Everything a claude pty needs that can fail without side effects. A Grok session (its latest segment, or its account) has no Claude
   * TUI (GROK_NO_TERMINAL): refused here, before openClaude's releaseForTerminal stops anything — it would run `claude --resume <grok id>`
   * with the Grok home as CLAUDE_CONFIG_DIR.
   */
  private prepareClaude(conversationId: string) {
    const conversation = this.conversation(conversationId);
    const segmentProvider = providerOf(this.o.store.latestSegment(conversationId));
    if (segmentProvider === 'copilot') throw new Error(COPILOT_NO_TERMINAL);
    if (segmentProvider === 'codex') throw new Error(CODEX_NO_TERMINAL);
    if (segmentProvider !== 'claude') throw new Error(GROK_NO_TERMINAL);
    const cwd = this.checkCwd(conversation.cwd);
    const account = this.accountFor(conversationId);
    const accountProvider = providerOf(account);
    if (accountProvider === 'copilot') throw new Error(COPILOT_NO_TERMINAL);
    if (accountProvider === 'codex') throw new Error(CODEX_NO_TERMINAL);
    if (accountProvider !== 'claude') throw new Error(GROK_NO_TERMINAL);
    // Same rules as a chat send (SessionManager.startForSend): the project policy (§0 rule 7) and a connected account.
    this.assertAllowed(conversation, account);
    if (account.status === 'needs_signin' || account.status === 'error') throw new Error(needsSignInText(account));
    const env = buildTerminalEnv(this.o.baseEnv(), account, conversationId);
    const binary = this.binaryPath();
    return { conversation, cwd, account, env, binary };
  }

  /** §0 rule 5: --permission-mode is always explicit, even for a conversation record without one. Bypass drops to 'default' when the
   *  Settings opt-in is off, mirroring SessionManager.spawnPermissionMode, so a terminal never requests a mode the opt-in forbids. */
  private permissionModeOf(conversation: { permissionMode?: PermissionMode }): PermissionMode {
    const mode = conversation.permissionMode ?? this.o.settings?.().defaultPermissionMode ?? 'default';
    if (mode === 'bypassPermissions' && this.o.settings?.().allowBypassPermissions !== true) return 'default';
    return mode;
  }

  // ---- pty runs ----

  private newTerminal(conversationId: string, kind: TerminalKind, cols: number, rows: number, accountId: string): Terminal {
    let resolveClosed!: () => void;
    const closed = new Promise<void>((resolve) => (resolveClosed = resolve));
    return {
      id: `term-${randomUUID()}`, conversationId, kind, cols, rows, accountId,
      run: undefined as unknown as PtyRun,   // set by startRun right after
      state: 'running', finalizing: false, closeRequested: false, queue: [], mirror: createTerminalMirror(cols, rows), closed, resolveClosed,
      tailSince: 0, seenUuids: new Set(), seenLimits: new Map(), lastActivityAt: this.now(),
    };
  }

  private startRun(t: Terminal, file: string, args: string[], cwd: string, env: Record<string, string>): PtyRun {
    let pty: PtyLike;
    try {
      pty = this.spawnPty(file, args, { name: TERMINAL_NAME, cols: t.cols, rows: t.rows, cwd, env });
    } catch (err) {
      throw new Error(`Could not start ${path.basename(file)} in a terminal: ${errorMessage(err)}`);
    }
    let markExited!: () => void;
    const run: PtyRun = {
      pty, subscriptions: [], exited: false, replaced: false,
      exit: new Promise<void>((resolve) => (markExited = resolve)),
      forceExit: () => onExit(null),
    };
    const onExit = (exitCode: number | null) => {
      if (run.exited) return;
      run.exited = true;
      markExited();
      if (run.replaced) this.disposeRun(run);
      else void this.finalize(t, exitCode);
    };
    try {
      run.subscriptions.push(pty.onData((data) => {
        if (run.replaced) return;
        this.send(t, { type: 'terminal.data', terminalId: t.id, data });
        this.typeInOnOutput(t, data);
      }));
      run.subscriptions.push(pty.onExit((e) => onExit(e.signal ? null : e.exitCode)));
    } catch (err) {
      sendSignal(pty, 'SIGKILL');
      throw err;
    }
    return run;
  }

  private disposeRun(run: PtyRun): void {
    for (const s of run.subscriptions.splice(0)) {
      try {
        s.dispose();
      } catch {
        /* ignore */
      }
    }
  }

  private async killRun(run: PtyRun): Promise<void> {
    if (run.exited) return;
    sendSignal(run.pty, 'SIGHUP');
    if (await settlesWithin(run.exit, this.killGraceMs)) return;
    sendSignal(run.pty, 'SIGKILL');
    if (await settlesWithin(run.exit, this.killGraceMs)) return;
    run.forceExit();                   // no exit notification even after SIGKILL: stop waiting for it
  }

  /**
   * The terminal's process is gone: last transcript pass, stop watchers, release the lock, emit terminal.exit once. A terminal that
   * ended by itself (nobody asked it to close, and the app is not shutting down) leaves a tombstone first, so that terminal.exit finds it.
   */
  private async finalize(t: Terminal, exitCode: number | null): Promise<void> {
    if (t.finalizing || t.state === 'closed') return;
    t.finalizing = true;
    if (t.typeIn) {
      clearTimeout(t.typeIn.giveUp);
      clearTimeout(t.typeIn.quiet);
      t.typeIn = undefined;
    }
    await this.stopTail(t);
    this.releaseLock(t);
    this.disposeRun(t.run);
    this.stopNudge(t);
    const last = !t.closeRequested && !this.disposed ? await t.mirror.snapshot() : undefined;
    t.mirror.dispose();
    t.state = 'closed';
    if (this.terms.get(t.id) === t) this.terms.delete(t.id);
    if (this.claudeSlots.get(t.conversationId) === t.id) this.claudeSlots.delete(t.conversationId);
    if (last && !t.closeRequested && !this.disposed) {
      this.addTombstone({
        terminalId: t.id, conversationId: t.conversationId, kind: t.kind, exitCode, snapshot: last, exitedAt: this.now(),
        ...(t.lastLimit !== undefined ? { limit: t.lastLimit } : {}),
      });
    }
    this.send(t, { type: 'terminal.exit', terminalId: t.id, exitCode });
    t.resolveClosed();
    if (t.kind === 'claude') {
      // The TUI wrote the session: an open chat view re-reads its history now (SessionManager.refreshHistory never rejects).
      try {
        void this.o.sessions.refreshHistory(t.conversationId);
      } catch (err) {
        console.error('[terminal] refreshing the chat history failed:', err);
      }
    }
  }

  // ---- transcript tail (kind 'claude') ----

  private createTail(t: Terminal, transcriptPath: string): TranscriptTail {
    return new TranscriptTail({
      transcriptPath,
      pollMs: this.o.pollMs,
      // Assistant replies are parsed only while a reported block is remembered (to notice the session got past it).
      lineFilter: (line) => mayBeApiError(line) || (t.seenLimits.size > 0 && line.includes('"type":"assistant"')),
      onRecord: (record) => this.onTranscriptRecord(t, record),
    });
  }

  private async stopTail(t: Terminal): Promise<void> {
    const tail = t.tail;
    if (!tail) return;
    t.tail = undefined;
    await tail.poll();
    tail.stop();
  }

  private onTranscriptRecord(t: Terminal, record: Record<string, any>): void {
    if (t.state === 'closed') return;
    const ts = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : Number.NaN;
    if (Number.isFinite(ts) && ts < t.tailSince) return;   // history: a --fork-session copy (TF 3.4) or a rewritten transcript
    const uuid = typeof record.uuid === 'string' ? record.uuid : undefined;
    if (uuid && t.seenUuids.has(uuid)) return;
    const { block } = classifyTranscriptRecord(t.accountId, record, this.now());
    if (!block) {
      // A real reply after a block: the same (kind, resetsAt) seen later is a new hit, e.g. after a reset (resetsAt null for the
      // Fable variant and text-only records) or once extra usage stopped serving. Only blocks recorded before the reply are forgotten.
      if (t.seenLimits.size > 0 && isSuccessfulReply(record)) {
        const at = Number.isFinite(ts) ? ts : Number.POSITIVE_INFINITY;
        for (const [key, limitAt] of t.seenLimits) if (limitAt <= at) t.seenLimits.delete(key);
      }
      return;
    }
    if (uuid) t.seenUuids.add(uuid);
    const key = JSON.stringify([block.accountId, block.kind, block.resetsAt]);   // TF 4.2: dedupe by uuid and by (account, type, resetsAt)
    if (t.seenLimits.has(key)) return;
    t.seenLimits.set(key, Number.isFinite(ts) ? ts : this.now());
    t.lastLimit = block;
    this.send(t, { type: 'terminal.limit', terminalId: t.id, conversationId: t.conversationId, block });
    if (t.segmentId) {
      try {
        this.o.store.endSegment(t.conversationId, t.segmentId, endReasonForBlock(block), block.observedAt);
      } catch (err) {
        console.error('[terminal] could not end the segment after a limit:', err);
      }
    }
    try {
      this.o.onBlock?.(block, { terminalId: t.id, conversationId: t.conversationId });
    } catch (err) {
      console.error('[terminal] onBlock failed:', err);
    }
  }

  // ---- tombstones ----

  private addTombstone(g: TerminalTombstone): void {
    this.pruneTombstones();
    this.graves.set(g.terminalId, g);
    const ofSession = [...this.graves.values()].filter((x) => x.conversationId === g.conversationId);
    for (const old of ofSession.slice(0, Math.max(0, ofSession.length - this.tombstoneBounds.perSession))) this.dropTombstone(old.terminalId);
    for (const old of [...this.graves.values()].slice(0, Math.max(0, this.graves.size - this.tombstoneBounds.max))) this.dropTombstone(old.terminalId);
    if (!this.pruneTimer && this.graves.size > 0) {
      this.pruneTimer = setInterval(() => this.pruneTombstones(), TOMBSTONE_PRUNE_MS);
      this.pruneTimer.unref?.();
    }
  }

  private dropTombstone(id: string): void {
    if (!this.graves.delete(id)) return;
    if (this.graves.size === 0 && this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = undefined;
    }
    try {
      this.emit('dropped', id);
    } catch (err) {
      console.error('[terminal] dropped listener failed:', err);
    }
  }

  // ---- events ----

  /**
   * Every event of a terminal goes out here. Output goes through the mirror first and carries the mirror's offset after it, so an event
   * merged in the queue keeps the later chunk's offset (the end of all the text it holds).
   */
  private send(t: Terminal, e: MuxEvent): void {
    if (e.type === 'terminal.data') t.lastActivityAt = this.now();
    const event = e.type === 'terminal.data' ? { ...e, offset: t.mirror.write(e.data) } : e;
    if (t.queue) {
      const last = t.queue[t.queue.length - 1];
      if (event.type === 'terminal.data' && last?.type === 'terminal.data') {
        last.data += event.data;
        last.offset = event.offset;
      } else {
        t.queue.push(event);
      }
      return;
    }
    this.emitEvent(event);
  }

  private flushQueue(t: Terminal): void {
    const queued = t.queue;
    t.queue = null;
    for (const e of queued ?? []) this.emitEvent(e);
  }

  private emitEvent(e: MuxEvent): void {
    try {
      this.emit('event', e);
    } catch (err) {
      console.error('[terminal] event listener failed:', err);
    }
  }

  // ---- helpers ----

  private resizePty(t: Terminal, cols: number, rows: number): void {
    try {
      t.run.pty.resize(cols, rows);
    } catch {
      /* the pty is closing */
    }
  }

  private stopNudge(t: Terminal): void {
    if (t.nudge === undefined) return;
    clearTimeout(t.nudge);
    t.nudge = undefined;
  }

  private conversation(conversationId: string) {
    const c = this.o.store.getConversation(conversationId);
    if (!c) throw new Error(`Unknown session: ${conversationId}`);
    return c;
  }

  private accountFor(conversationId: string): Account {
    const id = this.o.store.currentAccountId(conversationId);
    if (!id) throw new Error('This session has no account');
    const account = this.o.accounts().find((a) => a.id === id);
    if (!account) throw new Error(`The account of this session is not connected (${id})`);
    return account;
  }

  /** §0 rule 7: a project restricted to some accounts never runs (or exports the config dir of) another one. Same message as chat. */
  private assertAllowed(conversation: { projectId: string }, account: Account): void {
    const project = this.o.store.getProject(conversation.projectId);
    if (project?.allowedAccountIds && !project.allowedAccountIds.includes(account.id)) {
      throw new Error(`${account.alias} is not allowed in ${project.name}`);
    }
  }

  private checkCwd(cwd: string): string {
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || !isDirectory(cwd)) throw new Error(`The session folder does not exist: ${cwd}`);
    return cwd;
  }

  private binaryPath(): string {
    const binary = this.o.binary();
    // With no claude at all the resolver's warning is the whole story (binary.ts CLAUDE_NOT_INSTALLED): what to install, or where to set it.
    if (!binary?.path) throw new Error(binary?.warning ?? 'No Claude Code binary found; check Settings');
    return binary.path;
  }

  private lockOwner(terminalId: string): string {
    return `terminal:${terminalId}`;
  }

  private acquireLock(sessionId: string, terminalId: string): void {
    if (this.o.lock && !this.o.lock.acquire(sessionId, this.lockOwner(terminalId))) {
      throw new Error('This session is already running in MuxCode (chat or another terminal); stop it first');
    }
  }

  private releaseLock(t: Terminal): void {
    if (t.lockedSessionId === undefined) return;
    this.o.lock?.release(t.lockedSessionId, this.lockOwner(t.id));
    t.lockedSessionId = undefined;
  }

  /**
   * The newest real assistant model in a segment's transcript tail, read by the segment's own reader (segmentReaders.ts); undefined when
   * there is none or the file is missing.
   */
  private async tailModel(segment: Segment): Promise<string | undefined> {
    if (!path.isAbsolute(segment.transcriptPath) || !fs.existsSync(segment.transcriptPath)) return undefined;
    return (await readerFor(segment).tail(segment)).model;
  }

  /** Same rule and message as SessionManager.continueOn: an unexpired block on the target that applies to the session's model. */
  private assertNotLimited(target: Account, model: string | undefined): void {
    if (!this.o.usage) return;
    const now = this.now();
    const block = activeBlockFor(this.o.usage.getAll(), target.id, model, now);
    if (block) throw new Error(`${target.alias} is limited${block.resetsAt !== null ? ` · ${formatResetsIn(block.resetsAt, now)}` : ''}`);
  }

  private async assertNoOtherWriter(sessionId: string, exceptPid?: number): Promise<void> {
    if (!this.o.index) return;
    const holders = (await this.o.index.findLiveHolders(sessionId)).filter((h) => h.pid !== exceptPid);
    if (holders.length > 0) throw new Error(`This session is running in another process (pid ${holders[0].pid}); close it first`);
  }
}
