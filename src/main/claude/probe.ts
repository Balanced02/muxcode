// Zero-cost account probe: initialize + get_usage, no model call (docs/ARCHITECTURE.md §5.5, TF 5.6, TF 4.3, TF 4.7).
// initialize is sent WITHOUT systemPrompt; no MCP servers are started (probeArgs); stdin is closed afterwards and the process is
// given 3 s to exit before it is killed. Never throws: every failure, including a bad configDir, is `ok: false`.

import type { AccountModel } from '@shared/models';
import { EFFORT_LEVELS } from '@shared/effort';
import type { GetUsageResponse, InitializeResponse } from '@shared/protocol';
import { buildChildEnv } from '../env/childEnv';
import { probeArgs } from './args';
import { ClaudeProcess, MAX_TIMER_MS } from './ClaudeProcess';
import { redactForUi, stderrForUi } from './stderrForUi';

export const DEFAULT_PROBE_TIMEOUT_MS = 20_000;
export const PROBE_EXIT_GRACE_MS = 3_000;

export interface ProbeResult {
  ok: boolean; durationMs: number; error?: string;
  account?: { email?: string; organization?: string; subscriptionType?: string; apiProvider?: string };
  models?: AccountModel[];
  usage?: GetUsageResponse;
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
 * Maps initialize `models[]` to {value, displayName?, description?, supportsEffort?, supportedEffortLevels?, supportsAdaptiveThinking?};
 * entries without a string value are skipped, unknown effort levels dropped. CLI 2.1.273 omits the effort fields on a model without
 * effort (Haiku), so when any entry describes effort, an entry that does not gets `supportsEffort: false`; a list where none does (an
 * older CLI) leaves them unknown.
 */
export function modelsFromInitialize(init: InitializeResponse | undefined): ProbeModel[] | undefined {
  if (!Array.isArray(init?.models)) return undefined;
  const out: ProbeModel[] = [];
  const entries = (init.models as unknown[]).filter((m): m is Record<string, unknown> => !!m && typeof m === 'object');
  const describesEffort = (r: Record<string, unknown>) => typeof r.supportsEffort === 'boolean' || Array.isArray(r.supportedEffortLevels);
  const listDescribesEffort = entries.some(describesEffort);
  for (const r of entries) {
    const value = str(r.value);
    if (!value) continue;
    const model: ProbeModel = { value };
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

/** The last stderr line for ProbeResult.error: no stdout echoes, secrets redacted (§0 rule 1), at most 300 characters. */
function lastLine(text: string, env: Record<string, string | undefined>): string {
  const line = stderrForUi(text, 1, env);
  return line.length > 300 ? `${line.slice(0, 300)}…` : line;
}

function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function probeAccount(o: { binary: string; configDir: string | null; baseEnv: Record<string, string | undefined>;
  cwd: string; usage: boolean; timeoutMs?: number }): Promise<ProbeResult> {
  // spawn(probeArgs) -> initialize -> (get_usage {skip_behaviors:true}) -> closeInput -> wait exit (kill after 3 s)
  const started = Date.now();
  // NaN -> the default; Infinity (or anything setTimeout cannot hold) -> no overall timeout rather than a 1 ms one.
  const timeoutMs = o.timeoutMs === undefined || Number.isNaN(o.timeoutMs) ? DEFAULT_PROBE_TIMEOUT_MS : o.timeoutMs;
  const result: ProbeResult = { ok: false, durationMs: 0 };
  let proc: ClaudeProcess | undefined;
  let timer: NodeJS.Timeout | undefined;
  let env: Record<string, string> = {};

  try {
    env = buildChildEnv(o.baseEnv, { configDir: o.configDir });
    proc = ClaudeProcess.spawn({ binary: o.binary, cwd: o.cwd, env, args: probeArgs(), onFrame: () => { /* nothing to render */ } });
    const p = proc;

    const timedOut = new Promise<'timeout'>((resolve) => {
      if (timeoutMs <= MAX_TIMER_MS) timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    const work = (async () => {
      const init = await p.request<InitializeResponse>('initialize', {}, Infinity);   // the overall timer below governs
      result.account = accountFromInitialize(init);
      result.models = modelsFromInitialize(init);
      if (o.usage) {
        try {
          result.usage = await p.request<GetUsageResponse>('get_usage', { skip_behaviors: true }, Infinity);
        } catch (e) {
          throw new Error(`get_usage failed: ${describe(e)}`);
        }
      }
      return 'done' as const;
    })();
    work.catch(() => { /* observed below; avoids an unhandled rejection after a timeout */ });

    const outcome = await Promise.race([work, timedOut]);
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
    result.error = tail && !why.includes(tail) ? `${why} — ${tail}` : why;
    if (proc && !proc.exited) {
      proc.closeInput();
      proc.kill('SIGTERM');
      await proc.waitForExit(1_000).catch(() => undefined);
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
  result.durationMs = Date.now() - started;
  return result;
}
