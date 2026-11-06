// The Grok probe (docs/ARCHITECTURE.md §5.5b; grok design D13, D14, D29; TF 10.3, 10.5, 10.8, 10.12): sign-in status, identity, plan,
// models, commands and weekly credits of one Grok home, with no model call and no sign-in. Never throws: every failure is `ok: false`.
//
// Under the home's mutex (homeMutex: every grok start rewrites `auth.json`, TF 10.3) it
//   1. stats `<home>/auth.json` (never opens it, §0 rule 1): no file is a signed-out home, and nothing is spawned;
//   2. spawns exactly `grok agent --no-leader stdio` (D30) with buildChildEnv's Grok recipe, in the neutral probe folder;
//   3. `initialize` — a `_meta.defaultAuthMethodId` other than `cached_token` is signed out, and NO further request goes (D13);
//   4. `_x.ai/auth/check_subscription {}`, `_x.ai/auth/info {}`, `_x.ai/billing {}` — none of them starts a sign-in (TF 10.3); billing's
//      -32603 "Billing service error" is the meter being down for a while (TF 10.12): the identity stands, the snapshot is left out and
//      the last good window is kept by UsageMonitor; its -32000 is a signed-out home;
//   5. EOF, then ACP_EXIT_GRACE_MS, then SIGTERM, then SIGKILL (Grok exits by itself 2.2–2.9 s after an idle EOF, TF 10.12).
// It never sends `session/*`, `authenticate` or `_x.ai/auth/get_url|submit_code` (AcpProcess refuses those anyway, D11).

import type { Account, AccountIdentity, AccountModel, AccountStatus, SlashCommandInfo, UsageSnapshot } from '@shared/models';
import { EFFORT_LEVELS } from '@shared/effort';
import { refusedGrokSlash } from '@shared/providers';
import { billingErrorKind, decodeAuthInfo, decodeCheckSubscription, type GrokAuthInfo, type GrokSubscription } from '@shared/grok/wire';
import { windowsFromGrokBilling } from '@shared/usage/grokUsage';
import { AcpProcess, AcpRequestError, ACP_EXIT_GRACE_MS } from '../acp/AcpProcess';
import { MAX_TIMER_MS } from '../claude/ClaudeProcess';
import type { ProbeResult, ProbeTracker } from '../claude/probe';
import { redactForUi, stderrForUi } from '../claude/stderrForUi';
import { buildChildEnv } from '../env/childEnv';
import { GROK_AGENT_ARGS } from './binary';
import { homeMutex, type HomeMutex } from './homeMutex';
import { grokAuthFileExists, grokHomeDir } from './paths';

/** The whole probe, from the mutex being taken to the last answer (the exit grace comes on top). */
export const GROK_PROBE_TIMEOUT_MS = 45_000;
/** initialize (D29). */
export const GROK_INITIALIZE_TIMEOUT_MS = 30_000;
/** check_subscription, auth/info, billing (D29). */
export const GROK_PROBE_REQUEST_TIMEOUT_MS = 15_000;
/** The ACP protocol version MuxCode speaks (TF 10.5). */
export const GROK_ACP_PROTOCOL_VERSION = 1;
/** The method whose `_meta.defaultAuthMethodId` says the home holds a usable sign-in (TF 10.3). */
export const GROK_CACHED_TOKEN = 'cached_token';
/** What initialize is sent: MuxCode reads no files and runs no terminals for the agent (TF 10.5). */
export const GROK_INITIALIZE_PARAMS = Object.freeze({
  protocolVersion: GROK_ACP_PROTOCOL_VERSION,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
});

/** A Grok probe's result: ProbeResult (with `snapshot` for the weekly credits) plus what an account record needs. */
export interface GrokProbeResult extends ProbeResult {
  provider: 'grok';
  /**
   * What the home is: `needs_signin` (no `auth.json`, initialize offered no cached token, check_subscription or billing said signed out),
   * `error` (blocked, gated, no access), else `ready`. Absent when the probe could not tell (a spawn failure, a timeout, a dead process).
   */
  status?: Extract<AccountStatus, 'ready' | 'needs_signin' | 'error'>;
  statusDetail?: string;
  /** True only for `cached_token` AND `authenticated: true` (grok design §6: what a sign-in has to show before it counts). */
  signedIn: boolean;
  /** Grok's fields in MuxCode's names (ARCHITECTURE §2): accountUuid = principalId, organizationUuid = teamId, … */
  identity?: AccountIdentity;
  /** `subscription_tier` verbatim ("SuperGrok"): not one of Claude's plan codes (TF 10.3). */
  planLabel?: string;
  kind?: Account['kind'];
  /** initialize `_meta.agentVersion` (stamps Account.modelsCliVersion). */
  cliVersion?: string;
}

export interface GrokProbeOptions {
  binary: string;
  configDir: string | null;
  baseEnv: Record<string, string | undefined>;
  /** HOME for the child, and where the default home (`configDir: null`) is: `<home>/.grok`. */
  home: string;
  /** The neutral probe folder (paths.probeDir()). */
  cwd: string;
  /** Stamped on the snapshot; '' when the probe is not for an account yet (an import's first look). */
  accountId?: string;
  timeoutMs?: number;
  tracker?: ProbeTracker;
  /** Default: the app's one (homeMutex). */
  mutex?: HomeMutex;
  now?: () => number;
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const describe = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * `initialize._meta.modelState` (TF 10.5) as AccountModel rows: `{ value: modelId, displayName: name, description, supportsEffort:
 * _meta.supportsReasoningEffort, supportedEffortLevels: reasoningEfforts ∩ EffortLevel, isDefault }`. Rows without a string modelId are
 * skipped; a non-object is undefined. Only read from a signed-in home (a signed-out one lists a shorter catalog, TF 10.5). A
 * `reasoningEfforts` entry is an object `{id, value, label, description, default}` on 1.0.77 (TF 10.13); a bare string is read too.
 */
export function grokModelsFromState(state: unknown): AccountModel[] | undefined {
  if (!isObject(state) || !Array.isArray(state.availableModels)) return undefined;
  const current = str(state.currentModelId);
  const out: AccountModel[] = [];
  for (const raw of state.availableModels) {
    if (!isObject(raw)) continue;
    const value = str(raw.modelId);
    if (!value) continue;
    const meta = isObject(raw._meta) ? raw._meta : {};
    const m: AccountModel = { value };
    const name = str(raw.name);
    if (name) m.displayName = name;
    const description = str(raw.description);
    if (description) m.description = description;
    if (typeof meta.supportsReasoningEffort === 'boolean') m.supportsEffort = meta.supportsReasoningEffort;
    if (Array.isArray(meta.reasoningEfforts)) {
      const offered = meta.reasoningEfforts.map((e) => (isObject(e) ? str(e.value) ?? str(e.id) : str(e)));
      m.supportedEffortLevels = EFFORT_LEVELS.filter((l) => offered.includes(l));
    }
    if (current !== undefined && value === current) m.isDefault = true;
    out.push(m);
  }
  return out;
}

/**
 * `availableCommands` (initialize `_meta`, `available_commands_update`; TF 10.5) as SlashCommandInfo, without the commands MuxCode never
 * sends to Grok (`/always-approve`, `/login`, …: refusedGrokSlash, §2e). `input.hint` is the argument hint. Lenient as commandsFromList.
 */
export function grokCommandsFromList(commands: unknown): SlashCommandInfo[] | undefined {
  if (!Array.isArray(commands)) return undefined;
  const out: SlashCommandInfo[] = [];
  for (const raw of commands) {
    if (!isObject(raw)) continue;
    const name = str(raw.name)?.trim().replace(/^\/+/, '');
    if (!name || refusedGrokSlash(`/${name}`)) continue;
    const c: SlashCommandInfo = { name };
    const description = str(raw.description)?.trim();
    if (description) c.description = description;
    const hint = isObject(raw.input) ? str(raw.input.hint)?.trim() : undefined;
    if (hint) c.argumentHint = hint;
    out.push(c);
  }
  return out;
}

/** AccountIdentity from the two auth answers (ARCHITECTURE §2: Grok's identity mapping). Only non-empty strings are kept. */
export function grokIdentity(sub: GrokSubscription | undefined, info: GrokAuthInfo | undefined, tier?: string): AccountIdentity {
  const identity: AccountIdentity = {};
  const set = (k: keyof AccountIdentity, v: string | undefined) => {
    if (v) identity[k] = v;
  };
  set('accountUuid', info?.principalId);
  set('organizationUuid', info?.teamId ?? sub?.teamId);
  set('email', sub?.email ?? info?.email);
  set('displayName', [info?.firstName, info?.lastName].filter(Boolean).join(' ') || undefined);
  set('organizationName', sub?.teamName ?? info?.teamName);
  set('organizationRole', info?.teamRole ?? sub?.teamRole);
  set('subscriptionType', sub?.subscriptionTier ?? tier);
  return identity;
}

/** Why a signed-in home is not usable (grok design §6 status table), else undefined. */
function blockedReason(sub: GrokSubscription | undefined, info: GrokAuthInfo | undefined, noAccess: boolean): string | undefined {
  if (info?.userBlockedReason) return `xAI has blocked this account (${info.userBlockedReason})`;
  if (info && info.teamBlockedReasons.length > 0) return `xAI has blocked this account's team (${info.teamBlockedReasons.join(', ')})`;
  if (noAccess) return 'Grok says this account has no access';
  if (sub?.gate !== undefined) return 'Grok shows an access gate for this account; open grok in a terminal to see it';
  return undefined;
}

/** probeGrokAccount (header). */
export async function probeGrokAccount(o: GrokProbeOptions): Promise<GrokProbeResult> {
  const result: GrokProbeResult = { provider: 'grok', ok: false, durationMs: 0, signedIn: false };
  const started = Date.now();
  const finish = () => {
    result.durationMs = Date.now() - started;
    return result;
  };
  if (o.tracker?.closed) {
    result.error = 'MuxCode is quitting';
    return finish();
  }
  if (!o.binary) {
    result.error = 'No grok binary to run';
    return finish();
  }
  let env: Record<string, string>;
  try {
    // Validates a non-null home (assertValidGrokHome): an unusable GROK_HOME is an error, not a run.
    env = buildChildEnv(o.baseEnv, { configDir: o.configDir, provider: 'grok' }, { home: o.home });
  } catch (e) {
    result.error = describe(e);
    result.status = 'error';
    result.statusDetail = result.error;
    return finish();
  }
  const mutex = o.mutex ?? homeMutex;
  await mutex.withHome(o.configDir, () => runProbe(o, env, result)).catch((e: unknown) => {
    result.ok = false;
    result.error ??= redactForUi(describe(e), env);
  });
  return finish();
}

async function runProbe(o: GrokProbeOptions, env: Record<string, string>, result: GrokProbeResult): Promise<void> {
  // D13: a home without a credential file is signed out; grok is not even started in it (every start writes into the home, TF 10.1).
  if (!(await grokAuthFileExists(grokHomeDir(o.configDir, o.home)))) {
    signedOut(result, 'Not signed in to Grok');
    return;
  }
  if (o.tracker?.closed) {
    result.error = 'MuxCode is quitting';
    return;
  }
  let noAccess = false;
  const proc = AcpProcess.spawn({
    binary: o.binary, args: [...GROK_AGENT_ARGS], cwd: o.cwd, env, name: 'grok',
    onNotification: (method, params) => {
      // TF 10.8: the subscription watch; `allow_access: false` is an account Grok will not serve.
      if (method === '_x.ai/settings/update' && isObject(params) && params.allow_access === false) noAccess = true;
    },
  });
  o.tracker?.add(proc);
  let timer: NodeJS.Timeout | undefined;
  const timeoutMs = o.timeoutMs === undefined || Number.isNaN(o.timeoutMs) ? GROK_PROBE_TIMEOUT_MS : o.timeoutMs;
  try {
    const timedOut = new Promise<'timeout'>((resolve) => {
      if (timeoutMs <= MAX_TIMER_MS) timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    const running = ask(proc, o, result, () => noAccess).then(() => 'done' as const);
    running.catch(() => { /* observed below */ });
    const outcome = await Promise.race([running, timedOut]);
    if (outcome === 'timeout') {
      result.ok = false;
      result.error = `grok probe timed out after ${timeoutMs} ms`;
      proc.kill('SIGKILL');
      await proc.waitForExit(1_000);
      return;
    }
    // EOF: an idle grok exits by itself (TF 10.12); waitForExit escalates past the grace.
    proc.closeInput();
    await proc.waitForExit(ACP_EXIT_GRACE_MS);
  } catch (e) {
    result.ok = false;
    const why = redactForUi(describe(e), env);
    const tail = stderrForUi(proc.stderrTail(), 1, env);
    result.error = tail && !why.includes(tail) ? `${why} — ${tail}` : why;
    if (!proc.exited) {
      proc.closeInput();
      proc.kill('SIGTERM');
      await proc.waitForExit(1_000).catch(() => undefined);
    }
  } finally {
    if (timer) clearTimeout(timer);
    o.tracker?.delete(proc);
  }
}

function signedOut(result: GrokProbeResult, detail: string): void {
  result.ok = false;
  result.signedIn = false;
  result.status = 'needs_signin';
  result.statusDetail = detail;
  result.error = detail;
}

/** The four requests (D29). Throws on a failed initialize or auth request; billing's failure is kept apart (TF 10.12). */
async function ask(proc: AcpProcess, o: GrokProbeOptions, result: GrokProbeResult, noAccess: () => boolean): Promise<void> {
  const init = await proc.request<Record<string, unknown>>('initialize', GROK_INITIALIZE_PARAMS, GROK_INITIALIZE_TIMEOUT_MS);
  if (!isObject(init)) throw new Error('grok answered initialize with nothing');
  if (init.protocolVersion !== GROK_ACP_PROTOCOL_VERSION) {
    throw new Error(`grok speaks ACP protocol ${JSON.stringify(init.protocolVersion)}; MuxCode speaks ${GROK_ACP_PROTOCOL_VERSION}`);
  }
  const meta = isObject(init._meta) ? init._meta : {};
  const version = str(meta.agentVersion);
  if (version) result.cliVersion = version;
  // D13: before anything else, the home must hold a usable sign-in; a signed-out home gets no further request.
  if (meta.defaultAuthMethodId !== GROK_CACHED_TOKEN) {
    signedOut(result, 'Not signed in to Grok');
    return;
  }
  const sub = decodeCheckSubscription(await proc.request('_x.ai/auth/check_subscription', {}, GROK_PROBE_REQUEST_TIMEOUT_MS));
  if (!sub?.authenticated) {
    signedOut(result, 'Grok says this home is signed out');
    return;
  }
  const info = decodeAuthInfo(await proc.request('_x.ai/auth/info', {}, GROK_PROBE_REQUEST_TIMEOUT_MS));
  result.signedIn = true;
  const models = grokModelsFromState(meta.modelState);
  if (models) result.models = models;
  const commands = grokCommandsFromList(meta.availableCommands);
  if (commands) result.commands = commands;

  let billingNote: string | undefined;
  let tier: string | undefined;
  try {
    const credits = windowsFromGrokBilling(await proc.request('_x.ai/billing', {}, GROK_PROBE_REQUEST_TIMEOUT_MS));
    tier = credits.billing?.subscriptionTier;
    const snapshot: UsageSnapshot = {
      provider: 'grok', accountId: o.accountId ?? '', windows: credits.windows, observedAt: (o.now ?? Date.now)(), source: 'probe',
    };
    const subscriptionType = sub.subscriptionTier ?? tier;
    if (subscriptionType) snapshot.subscriptionType = subscriptionType;
    if (credits.error) snapshot.error = credits.error;
    result.snapshot = snapshot;
  } catch (e) {
    const err = e instanceof AcpRequestError ? e : undefined;
    if (err?.kind === 'error' && billingErrorKind(err.code) === 'signed_out') {
      signedOut(result, 'Grok says this home is signed out');
      return;
    }
    if (err?.kind === 'exit') throw e;
    // TF 10.12: "Billing service error: …" (-32603) or a slow meter is not a signed-out home: the identity stands, the window waits.
    billingNote = `Grok's credits meter is unavailable for now (${err?.kind === 'error' ? `${err.code} ${str(err.data) ?? err.message}` : describe(e)})`;
  }

  result.identity = grokIdentity(sub, info, tier);
  const plan = sub.subscriptionTier ?? tier;
  if (plan) result.planLabel = plan;
  result.kind = sub.isTeamPrincipal ? 'organization' : 'personal';
  result.account = {};
  if (result.identity.email) result.account.email = result.identity.email;
  if (result.identity.organizationName) result.account.organization = result.identity.organizationName;
  if (plan) result.account.subscriptionType = plan;
  const blocked = blockedReason(sub, info, noAccess());
  result.status = blocked ? 'error' : 'ready';
  if (blocked) result.statusDetail = blocked;
  result.ok = true;
  // ok with no snapshot: UsageMonitor keeps the last good window and backs off with this as the probe's error.
  if (billingNote) result.error = billingNote;
}
