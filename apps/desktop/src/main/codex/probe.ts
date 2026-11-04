// One short `codex app-server` in a home: who is signed in, the models and the limit windows (TF 13.3, 13.8, 13.11). Never throws: every
// failure is `ok: false`. It opens no thread and runs no model. app-server writes its own databases into the home (TF 13.2), as a session does,
// so a home is probed only as often as UsageMonitor's Grok floor allows.

import { codexModels, codexPlan, codexWindows } from '@shared/codex/wire';
import type { AccountModel, UsageSnapshot } from '@shared/models';
import type { AcpProcess } from '../acp/AcpProcess';
import { buildChildEnv } from '../env/childEnv';
import { codexHandshake, spawnCodex } from './rpc';

export const CODEX_PROBE_REQUEST_TIMEOUT_MS = 20_000;
export const CODEX_PROBE_GRACE_MS = 2_000;

export interface CodexProbeResult {
  ok: boolean;
  signedIn: boolean;
  identity?: { email?: string; subscriptionType?: string; organizationName?: string };
  models?: AccountModel[];
  snapshot?: UsageSnapshot;
  error?: string;
}

export interface CodexProbeOptions {
  binary: string; configDir: string | null; home: string; cwd: string;
  baseEnv: Record<string, string | undefined>;
  accountId?: string;
  now?: () => number;
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

export async function probeCodexAccount(o: CodexProbeOptions): Promise<CodexProbeResult> {
  let proc: AcpProcess | undefined;
  try {
    const env = buildChildEnv(o.baseEnv, { configDir: o.configDir, provider: 'codex' }, { home: o.home });
    proc = spawnCodex({ binary: o.binary, cwd: o.cwd, env });
    if (proc.spawnError) return { ok: false, signedIn: false, error: `Could not start codex: ${proc.spawnError.message}` };
    await codexHandshake(proc);
    const read = await proc.request<Record<string, unknown>>('account/read', { refreshToken: false }, CODEX_PROBE_REQUEST_TIMEOUT_MS);
    const models = codexModels(await proc.request('model/list', {}, CODEX_PROBE_REQUEST_TIMEOUT_MS).catch(() => undefined));
    const account = isObject(read) && isObject(read.account) ? read.account : undefined;
    if (!account) return { ok: true, signedIn: false, models };
    const identity: NonNullable<CodexProbeResult['identity']> = {};
    if (str(account.email)) identity.email = account.email as string;
    const plan = codexPlan(account);
    if (plan) identity.subscriptionType = plan;
    if (str(account.workspaceName)) identity.organizationName = account.workspaceName as string;
    const out: CodexProbeResult = { ok: true, signedIn: true, identity, models };
    // An API-key account has no limits to read: this answers an error, and the account simply shows no meter.
    const limits = await proc.request<Record<string, unknown>>('account/rateLimits/read', {}, CODEX_PROBE_REQUEST_TIMEOUT_MS).catch(() => undefined);
    if (isObject(limits)) {
      out.snapshot = {
        provider: 'codex', accountId: o.accountId ?? '', windows: codexWindows(limits.rateLimits), observedAt: (o.now ?? Date.now)(), source: 'probe',
        ...(plan ? { subscriptionType: plan } : {}),
      };
    }
    return out;
  } catch (e) {
    return { ok: false, signedIn: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    if (proc && !proc.exited) await proc.stop({ graceMs: CODEX_PROBE_GRACE_MS }).catch(() => undefined);
  }
}
