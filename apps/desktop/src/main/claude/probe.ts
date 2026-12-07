// Zero-cost probes, no model call (docs/ARCHITECTURE.md §5.5, TF 5.6, TF 4.3, TF 4.7): the account probe (initialize + get_usage) and the
// commands probe (initialize with the project folders added, hooks off). initialize is sent WITHOUT systemPrompt; no MCP servers are started
// (probeArgs); stdin is closed afterwards and the process is given 3 s to exit before it is killed. Never throws: every failure, including a
// bad configDir, is `ok: false`. A ProbeTracker lets the quit end the probes still running (ARCHITECTURE §5.10).

import type { AccountModel, BinaryInfo, SlashCommandInfo, UsageSnapshot } from '@shared/models';
import { EFFORT_LEVELS } from '@shared/effort';
import type { GetUsageResponse, InitializeResponse } from '@shared/protocol';
import { buildChildEnv } from '../env/childEnv';
import { commandsProbeArgs, probeArgs } from './args';
import { ClaudeProcess, MAX_TIMER_MS } from './ClaudeProcess';
import { redactForUi, stderrForUi } from './stderrForUi';
import { startupFailureMessage, startupFailureOf, type StartupFailure } from './startupFailure';

export const DEFAULT_PROBE_TIMEOUT_MS = 20_000;
export const PROBE_EXIT_GRACE_MS = 3_000;
/** Best-effort `list_models` after initialize (SPEC FEATURE 2): bounded so a CLI that ignores or is slow to answer it never stalls the
 *  probe — on timeout the initialize model list is kept. The real 2.1.273 CLI answers from its local catalog near-instantly. */
export const LIST_MODELS_TIMEOUT_MS = 2_000;
/** ProbeTracker.close(): how long a probe gets after its stdin is closed and it is sent SIGTERM, before the escalation of waitForExit. */
export const PROBE_STOP_GRACE_MS = 1_000;

/** What a ProbeTracker ends at the quit: a probe's process, `claude` (ClaudeProcess) or `grok` (AcpProcess, grok/probe.ts). */
export interface ProbeProcess {
  closeInput(): void;
  kill(signal?: NodeJS.Signals): void;
  waitForExit(timeoutMs?: number): Promise<unknown>;
}

/**
 * The probes one service graph has running (services.ts hands it to every probe it starts: the usage monitor's, AccountService's,
 * ProjectCommands' and the Grok probe's, grok/probe.ts). The quit closes it once nothing can call the quit off any more: every probe
 * still running has its stdin closed and gets SIGTERM, then SIGTERM and SIGKILL (to its process group) through waitForExit's escalation,
 * and a probe asked for after that starts nothing (ok: false). A probe in flight when MuxCode quits must not outlive it (§5.10): a usage
 * wake-up can come due while the windows are still being asked.
 */
export class ProbeTracker {
  private readonly live = new Set<ProbeProcess>();
  private isClosed = false;

  get closed(): boolean {
    return this.isClosed;
  }

  /** The probe processes still running. */
  get size(): number {
    return this.live.size;
  }

  add(p: ProbeProcess): void {
    this.live.add(p);
  }

  delete(p: ProbeProcess): void {
    this.live.delete(p);
  }

  /** Ends every probe still running (resolves once each has exited) and refuses new ones. Idempotent. */
  async close(graceMs = PROBE_STOP_GRACE_MS): Promise<void> {
    this.isClosed = true;
    const running = [...this.live];
    for (const p of running) {
      p.closeInput();
      p.kill('SIGTERM');
    }
    await Promise.all(running.map((p) => p.waitForExit(graceMs)));
  }
}

export interface ProbeResult {
  ok: boolean; durationMs: number; error?: string;
  account?: { email?: string; organization?: string; subscriptionType?: string; apiProvider?: string };
  models?: AccountModel[];
  commands?: SlashCommandInfo[];   // initialize.commands (the probe's neutral cwd: no project commands, no MCP prompts)
  usage?: GetUsageResponse;
  /**
   * The usage a probe read, already as a snapshot (provider-neutral, §2e): a Grok probe's weekly credits come from `_x.ai/billing`, not
   * from Claude's get_usage. UsageMonitor prefers it over `usage` when present. A Claude probe never sets it.
   */
  snapshot?: UsageSnapshot;
}

/** probeCommands: the CLI's command list for a project (initialize.commands), or why it couldn't be read. */
export interface CommandsProbeResult {
  ok: boolean; durationMs: number; error?: string;
  commands?: SlashCommandInfo[];
}

type ProbeAccount = NonNullable<ProbeResult['account']>;
type ProbeModel = NonNullable<ProbeResult['models']>[number];

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

/** Picks the documented account fields (strings only) from an initialize response. */
export function accountFromInitialize(init: InitializeResponse | undefined): ProbeAccount | undefined {
  const a = init?.account;
  if (!a || typeof a !== 'object') return undefined;
  const out: ProbeAccount = {};
  const email = str(a.email); if (email !== undefined) out.email = email;
  const organization = str(a.organization); if (organization !== undefined) out.organization = organization;
  const subscriptionType = str(a.subscriptionType); if (subscriptionType !== undefined) out.subscriptionType = subscriptionType;
  const apiProvider = str(a.apiProvider); if (apiProvider !== undefined) out.apiProvider = apiProvider;
  return out;
}

/**
 * Maps a CLI model list — `initialize.models[]` or a `list_models` response's `models[]` (the same shape, per the SDK) — to
 * {value, resolvedModel?, displayName?, description?, supportsEffort?, supportedEffortLevels?, supportsAdaptiveThinking?} (resolvedModel:
 * the id an alias row runs today, e.g. `sonnet` → `claude-sonnet-5-5` on 2.1.284, TF 5.6); a non-array is `undefined`,
 * entries without a string value are skipped, unknown effort levels dropped. CLI 2.1.273 omits the effort fields on a model without
 * effort (Haiku), so when any entry describes effort, an entry that does not gets `supportsEffort: false`; a list where none does (an
 * older CLI) leaves them unknown. Shared by the probe and SessionManager.listModels so both map identically.
 */
export function modelsFromList(models: unknown): ProbeModel[] | undefined {
  if (!Array.isArray(models)) return undefined;
  const out: ProbeModel[] = [];
  const entries = (models as unknown[]).filter((m): m is Record<string, unknown> => !!m && typeof m === 'object');
  const describesEffort = (r: Record<string, unknown>) => typeof r.supportsEffort === 'boolean' || Array.isArray(r.supportedEffortLevels);
  const listDescribesEffort = entries.some(describesEffort);
  for (const r of entries) {
    const value = str(r.value);
    if (!value) continue;
    const model: ProbeModel = { value };
    const resolvedModel = str(r.resolvedModel)?.trim(); if (resolvedModel) model.resolvedModel = resolvedModel;
    const displayName = str(r.displayName); if (displayName !== undefined) model.displayName = displayName;
    const description = str(r.description); if (description !== undefined) model.description = description;
    if (typeof r.supportsEffort === 'boolean') model.supportsEffort = r.supportsEffort;
    else if (listDescribesEffort && !describesEffort(r)) model.supportsEffort = false;
    if (Array.isArray(r.supportedEffortLevels)) model.supportedEffortLevels = EFFORT_LEVELS.filter((l) => (r.supportedEffortLevels as unknown[]).includes(l));
    if (typeof r.supportsAdaptiveThinking === 'boolean') model.supportsAdaptiveThinking = r.supportsAdaptiveThinking;
    out.push(model);
  }
  return out;
}

/**
 * Maps `initialize.commands` or a `system/commands_changed` `commands` list (SDK SlashCommand: name, description, argumentHint, aliases?;
 * TF 5.6) to SlashCommandInfo, leniently: a non-array is `undefined`; entries without a string name are skipped; a leading "/" is dropped;
 * an empty description / argumentHint and non-string aliases are left out. Shared by the probe and SessionManager.
 */
export function commandsFromList(commands: unknown): SlashCommandInfo[] | undefined {
  if (!Array.isArray(commands)) return undefined;
  const out: SlashCommandInfo[] = [];
  for (const raw of commands as unknown[]) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const name = str(r.name)?.trim().replace(/^\/+/, '');
    if (!name) continue;
    const command: SlashCommandInfo = { name };
    const description = str(r.description)?.trim(); if (description) command.description = description;
    const argumentHint = str(r.argumentHint)?.trim(); if (argumentHint) command.argumentHint = argumentHint;
    if (Array.isArray(r.aliases)) {
      const aliases = (r.aliases as unknown[]).filter((a): a is string => typeof a === 'string' && a.trim() !== '').map((a) => a.trim().replace(/^\/+/, ''));
      if (aliases.length) command.aliases = aliases;
    }
    out.push(command);
  }
  return out;
}

/** Maps an initialize response's `models[]` (delegates to modelsFromList). */
export function modelsFromInitialize(init: InitializeResponse | undefined): ProbeModel[] | undefined {
  return modelsFromList(init?.models);
}

/**
 * Adds models from `extra` not already present in `base` (dedupe by value; `base` — the initialize list — wins for display metadata).
 * The probe merges list_models into initialize with it; services.ts merges the account's known catalog into a live session's initialize,
 * so a session start never drops the list_models-only models the last probe found.
 */
export function mergeModels(base: ProbeModel[] | undefined, extra: ProbeModel[] | undefined): ProbeModel[] | undefined {
  if (!extra || extra.length === 0) return base;
  const out = base ? [...base] : [];
  const seen = new Set(out.map((m) => m.value));
  for (const m of extra) {
    if (seen.has(m.value)) continue;
    out.push(m);
    seen.add(m.value);
  }
  return out;
}

/**
 * The models a live session's `initialize` gives its account (services.ts `onInitialize`; an account active before its first probe is
 * never polled, TF 4.7): the initialize list with the known catalog merged in (mergeModels, so the last probe's list_models-only rows
 * stay), but only a catalog the same CLI version listed (`Account.modelsCliVersion`). A catalog another version listed — persisted before
 * an update, or before Settings › Claude Code › Binary changed — is replaced whole: merging it would keep every row that version had and
 * this one renamed or dropped, 2.1.280's `opus[1m]` "Opus (1M context)" beside 2.1.284's `opus` (TF 5.6), for as long as the account stays
 * active. An unknown version on either side counts as another version.
 */
export function modelsForInitialize(init: InitializeResponse | undefined, known: { models?: ProbeModel[]; modelsCliVersion?: string } | undefined,
  cliVersion: string | null | undefined): ProbeModel[] | undefined {
  const same = !!cliVersion && known?.modelsCliVersion === cliVersion;
  return mergeModels(modelsFromInitialize(init), same ? known?.models : undefined);
}

/** The last stderr line for ProbeResult.error: no stdout echoes, secrets redacted (§0 rule 1), at most 300 characters. */
function lastLine(text: string, env: Record<string, string | undefined>): string {
  const line = stderrForUi(text, 1, env);
  return line.length > 300 ? `${line.slice(0, 300)}…` : line;
}

function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * `binarySource`: where `binary` came from (BinaryInfo.source), for a start-up failure's advice; default the built-in one.
 * `binaryBundled`: BinaryInfo.bundled, so that advice offers the built-in one only when this build has it.
 */
type ProbeTarget = { binary: string; binarySource?: BinaryInfo['source']; binaryBundled?: boolean; configDir: string | null; baseEnv: Record<string, string | undefined>;
  cwd: string; timeoutMs?: number; tracker?: ProbeTracker };

export async function probeAccount(o: { binary: string; binarySource?: BinaryInfo['source']; binaryBundled?: boolean; configDir: string | null;
  baseEnv: Record<string, string | undefined>; cwd: string; usage: boolean; timeoutMs?: number; tracker?: ProbeTracker }): Promise<ProbeResult> {
  // spawn(probeArgs) -> initialize -> list_models (best effort) -> (get_usage {skip_behaviors:true}) -> closeInput -> wait exit (kill after 3 s)
  const result: ProbeResult = { ok: false, durationMs: 0 };
  return runProbe(o, probeArgs(), result, async (p) => {
    const init = await p.request<InitializeResponse>('initialize', {}, Infinity);   // the overall timer governs
    result.account = accountFromInitialize(init);
    result.models = modelsFromInitialize(init);
    const commands = commandsFromList(init?.commands);
    if (commands) result.commands = commands;
    // Best-effort: list_models is the session's full selectable catalog (SPEC FEATURE 2). Merge any models it advertises that
    // initialize omitted (dedupe by value; initialize wins for display metadata). A CLI that lacks or refuses list_models keeps the
    // initialize list — never throw (the overall timer still governs).
    try {
      const listed = await p.request<{ models?: unknown }>('list_models', {}, LIST_MODELS_TIMEOUT_MS);
      result.models = mergeModels(result.models, modelsFromList(listed?.models));
    } catch { /* keep the initialize list */ }
    if (o.usage) {
      try {
        result.usage = await p.request<GetUsageResponse>('get_usage', { skip_behaviors: true }, Infinity);
      } catch (e) {
        throw new Error(`get_usage failed: ${describe(e)}`);
      }
    }
  });
}

/**
 * The command list a session in a project would get, without starting in the project (TF 5.6): the process starts in the neutral probe
 * folder (`cwd`) with an `--add-dir` per project folder — their .claude/commands and .claude/skills load, labelled "(project)" — and all
 * hooks off (commandsProbeArgs), so neither the project's settings, hooks, plugins and MCP servers nor the profile's hooks run.
 * initialize only. `commands` is set when initialize lists them; ok: false as for probeAccount.
 */
export async function probeCommands(o: { binary: string; binarySource?: BinaryInfo['source']; binaryBundled?: boolean; configDir: string | null;
  baseEnv: Record<string, string | undefined>; cwd: string; addDirs: string[]; timeoutMs?: number; tracker?: ProbeTracker }): Promise<CommandsProbeResult> {
  // spawn(commandsProbeArgs) -> initialize -> closeInput -> wait exit (kill after 3 s)
  const result: CommandsProbeResult = { ok: false, durationMs: 0 };
  return runProbe(o, commandsProbeArgs({ addDirs: o.addDirs }), result, async (p) => {
    const commands = commandsFromList((await p.request<InitializeResponse>('initialize', {}, Infinity))?.commands);
    if (commands) result.commands = commands;
  });
}

/**
 * One probe process: spawn `args` in `o.cwd` with buildChildEnv(baseEnv, { configDir }), run `work`, then close stdin and give the process
 * 3 s to exit — or SIGKILL it when the overall timeout (default 20 s; NaN = default, Infinity or > 2^31-1 ms = none) passes first. Never
 * throws: a spawn failure, an early exit or a failed request leaves `ok: false` with the error (plus the last stderr line, redacted), and
 * whatever `work` already put in `result`. With a closed `tracker` (MuxCode is quitting) nothing is spawned.
 */
async function runProbe<R extends { ok: boolean; durationMs: number; error?: string }>(o: ProbeTarget, args: string[], result: R,
  work: (p: ClaudeProcess) => Promise<void>): Promise<R> {
  const started = Date.now();
  const timeoutMs = o.timeoutMs === undefined || Number.isNaN(o.timeoutMs) ? DEFAULT_PROBE_TIMEOUT_MS : o.timeoutMs;
  let proc: ClaudeProcess | undefined;
  let timer: NodeJS.Timeout | undefined;
  let env: Record<string, string> = {};
  if (o.tracker?.closed) {
    result.error = 'MuxCode is quitting';
    result.durationMs = Date.now() - started;
    return result;
  }

  // A start-up failure the CLI names before it exits (TF 5.15; buildChildEnv asks for it) is the probe's error, in plain words.
  let failure: StartupFailure | undefined;
  try {
    env = buildChildEnv(o.baseEnv, { configDir: o.configDir });
    proc = ClaudeProcess.spawn({ binary: o.binary, cwd: o.cwd, env, args, onFrame: (frame) => { failure = startupFailureOf(frame) ?? failure; } });
    const p = proc;
    o.tracker?.add(p);

    const timedOut = new Promise<'timeout'>((resolve) => {
      if (timeoutMs <= MAX_TIMER_MS) timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    const running = work(p).then(() => 'done' as const);
    running.catch(() => { /* observed below; avoids an unhandled rejection after a timeout */ });

    const outcome = await Promise.race([running, timedOut]);
    if (outcome === 'timeout') {
      result.error = `probe timed out after ${timeoutMs} ms`;
      p.kill('SIGKILL');
      await p.waitForExit(1_000);
    } else {
      result.ok = true;
      p.closeInput();
      await p.waitForExit(PROBE_EXIT_GRACE_MS);   // SIGTERM after 3 s, SIGKILL 2 s later
    }
  } catch (e) {
    result.ok = false;
    const tail = proc ? lastLine(proc.stderrTail(), env) : '';
    const why = redactForUi(describe(e), env);   // a control error can carry CLI text too
    result.error = failure ? startupFailureMessage(failure, env, { source: o.binarySource ?? 'bundled', path: o.binary, bundled: o.binaryBundled })
      : tail && !why.includes(tail) ? `${why} — ${tail}` : why;
    if (proc && !proc.exited) {
      proc.closeInput();
      proc.kill('SIGTERM');
      await proc.waitForExit(1_000).catch(() => undefined);
    }
  } finally {
    if (timer) clearTimeout(timer);
    if (proc) o.tracker?.delete(proc);
  }
  result.durationMs = Date.now() - started;
  return result;
}
