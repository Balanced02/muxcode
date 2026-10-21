// Decoders for the Grok Build CLI's `_x.ai` extension shapes over ACP (docs/ARCHITECTURE.md §5.3b; TF 10.3, 10.5, 10.8, 10.12). Pure TS.
//
// Everything prefixed `_x.ai/` is undocumented or wrongly documented (TF 10 header), so every decoder is lenient: a missing or
// mistyped field reads as absent, unknown fields are ignored, and a decoder returns undefined only when the whole value is not an
// object. Timestamps leave here as epoch ms (billing sends ISO strings with `+00:00`, `sessions/changed` epoch ms, TF 10.10).

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const nonEmptyStr = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);
const finite = (v: unknown): number | undefined => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
};
const isoMs = (v: unknown): number | null => {
  if (typeof v !== 'string' || v === '') return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
};
/** Copies the keys whose value is not undefined (so an absent field stays absent). */
function defined<T extends object>(o: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return out as T;
}

// ---- _x.ai/auth/check_subscription {} (TF 10.3) ----

export interface GrokSubscription {
  /** false for a signed-out home (`{authenticated:false, meta:null}`). */
  authenticated: boolean;
  email?: string;
  authMode?: string;                 // "Oidc" seen
  teamId?: string;
  teamName?: string;
  teamRole?: string;
  isTeamPrincipal?: boolean;
  /** A display name ("SuperGrok", …), not an enum code (TF 10.3). */
  subscriptionTier?: string;
  /** The access gate when one is set (`meta.gate`, any non-null value; its shape is unknown). */
  gate?: unknown;
  isZdr?: boolean;
  backendBilled?: boolean;
}

export function decodeCheckSubscription(raw: unknown): GrokSubscription | undefined {
  if (!isObject(raw)) return undefined;
  const meta = isObject(raw.meta) ? raw.meta : {};
  return defined<GrokSubscription>({
    authenticated: raw.authenticated === true,
    email: nonEmptyStr(meta.email),
    authMode: nonEmptyStr(meta.auth_mode),
    teamId: nonEmptyStr(meta.team_id),
    teamName: nonEmptyStr(meta.team_name),
    teamRole: nonEmptyStr(meta.team_role),
    isTeamPrincipal: bool(meta.is_team_principal),
    subscriptionTier: nonEmptyStr(meta.subscription_tier),
    gate: meta.gate === null ? undefined : meta.gate,
    isZdr: bool(meta.is_zdr),
    backendBilled: bool(meta.backend_billed),
  });
}

// ---- _x.ai/auth/info {} (TF 10.3) ----

export interface GrokAuthInfo {
  methodId?: string;                 // "cached_token" when signed in
  email?: string;
  firstName?: string;
  lastName?: string;
  teamId?: string;
  teamName?: string;
  teamRole?: string;
  organizationId?: string;
  organizationName?: string;
  organizationRole?: string;
  principalType?: string;            // "User" seen
  /** The account's id (the Grok analogue of accountUuid; whether it is stable across homes is TF 10.11 q3). */
  principalId?: string;
  userBlockedReason?: string;
  teamBlockedReasons: string[];
}

/** Signed out, every key is null (TF 10.3): the result is then `{ teamBlockedReasons: [] }`. */
export function decodeAuthInfo(raw: unknown): GrokAuthInfo | undefined {
  if (!isObject(raw)) return undefined;
  const reasons = Array.isArray(raw.teamBlockedReasons)
    ? raw.teamBlockedReasons.map((r) => (typeof r === 'string' ? r : isObject(r) ? JSON.stringify(r) : undefined)).filter((r): r is string => !!r)
    : [];
  return defined<GrokAuthInfo>({
    methodId: nonEmptyStr(raw.methodId),
    email: nonEmptyStr(raw.email),
    firstName: nonEmptyStr(raw.firstName),
    lastName: nonEmptyStr(raw.lastName),
    teamId: nonEmptyStr(raw.teamId),
    teamName: nonEmptyStr(raw.teamName),
    teamRole: nonEmptyStr(raw.teamRole),
    organizationId: nonEmptyStr(raw.organizationId),
    organizationName: nonEmptyStr(raw.organizationName),
    organizationRole: nonEmptyStr(raw.organizationRole),
    principalType: nonEmptyStr(raw.principalType),
    principalId: nonEmptyStr(raw.principalId),
    userBlockedReason: nonEmptyStr(raw.userBlockedReason),
    teamBlockedReasons: reasons,
  });
}

// ---- _x.ai/billing {} (TF 10.8, TF 10.12) ----

/** The one period type seen (TF 10.8): weekly credits, shown as the `seven_day` window (grok design D9). */
export const GROK_WEEKLY_PERIOD = 'USAGE_PERIOD_TYPE_WEEKLY';
/** A signed-out home's billing error (TF 10.3). Any other error (-32603 "Billing service error: …") is transient (TF 10.12). */
export const GROK_BILLING_SIGNED_OUT_CODE = -32000;

export interface GrokBillingInfo {
  /** 0–100 as far as seen (TF 10.8; integer-valued after light use); null when absent. Not clamped here. */
  creditUsagePercent: number | null;
  periodType?: string;
  periodStart: number | null;        // epoch ms
  /** The reset time, and the only one anywhere (TF 10.8). Epoch ms. */
  periodEnd: number | null;
  prepaidBalance?: number;
  isUnifiedBillingUser?: boolean;
  subscriptionTier?: string;
}

export function decodeBilling(raw: unknown): GrokBillingInfo | undefined {
  if (!isObject(raw)) return undefined;
  const config = isObject(raw.config) ? raw.config : {};
  const period = isObject(config.currentPeriod) ? config.currentPeriod : {};
  const balance = isObject(config.prepaidBalance) ? finite(config.prepaidBalance.val) : undefined;
  return defined<GrokBillingInfo>({
    creditUsagePercent: finite(config.creditUsagePercent) ?? null,
    periodType: nonEmptyStr(period.type),
    periodStart: isoMs(period.start),
    periodEnd: isoMs(period.end),
    prepaidBalance: balance,
    isUnifiedBillingUser: bool(config.isUnifiedBillingUser),
    subscriptionTier: nonEmptyStr(raw.subscription_tier),
  });
}

/** What a failed `_x.ai/billing` means: -32000 is a signed-out home; anything else is the meter being unavailable for a while (TF 10.12). */
export function billingErrorKind(code: number | undefined): 'signed_out' | 'unavailable' {
  return code === GROK_BILLING_SIGNED_OUT_CODE ? 'signed_out' : 'unavailable';
}

// ---- _x.ai/sessions/changed (TF 10.5, TF 10.12) ----

export interface GrokSessionEntry {
  sessionId: string;
  title?: string;
  cwd?: string;
  modelId?: string;
  reasoningEffort?: string;
  /** Always-approve, as the agent runs it: the yolo watch compares it with what MuxCode launched (D12). */
  yolo?: boolean;
  activity?: string;                 // "working" | "idle" seen
  lastChangeUnixMs?: number;
  isWorktree?: boolean;
  resident?: boolean;
  origin?: string;
}

export interface GrokSessionsChanged {
  upserted: GrokSessionEntry[];
  /** Session ids; `session/close` sends `{upserted:[], removed:["<sessionId>"]}` (TF 10.5). */
  removed: string[];
}

/** Never undefined: anything unreadable is empty lists. Entries without a string `sessionId` are skipped. */
export function decodeSessionsChanged(raw: unknown): GrokSessionsChanged {
  const p = isObject(raw) ? raw : {};
  const upserted: GrokSessionEntry[] = [];
  for (const e of Array.isArray(p.upserted) ? p.upserted : []) {
    if (!isObject(e) || typeof e.sessionId !== 'string' || e.sessionId === '') continue;
    upserted.push(defined<GrokSessionEntry>({
      sessionId: e.sessionId,
      title: str(e.title),
      cwd: str(e.cwd),
      modelId: nonEmptyStr(e.modelId),
      reasoningEffort: nonEmptyStr(e.reasoningEffort),
      yolo: bool(e.yolo),
      activity: nonEmptyStr(e.activity),
      lastChangeUnixMs: finite(e.lastChangeUnixMs),
      isWorktree: bool(e.isWorktree),
      resident: bool(e.resident),
      origin: nonEmptyStr(e.origin),
    }));
  }
  const removed = (Array.isArray(p.removed) ? p.removed : []).filter((r): r is string => typeof r === 'string' && r !== '');
  return { upserted, removed };
}

// ---- session/update, _x.ai/session_notification, _x.ai/session/update (TF 10.5, TF 10.12 q8) ----

/** The three methods that carry a session update; live `turn_completed` comes as `_x.ai/session_notification`, replay as `_x.ai/session/update`. */
export const GROK_SESSION_UPDATE_METHODS: ReadonlySet<string> = new Set(['session/update', '_x.ai/session_notification', '_x.ai/session/update']);

export type XaiUpdate = { sessionUpdate: string } & Record<string, unknown>;

/**
 * The update a session-update params object carries: `params.update` (every frame TF 10.12 captured, 236 of them), else `params` itself
 * when it is flat (never seen; read the same way should a later CLI send it). undefined when neither has a string `sessionUpdate`.
 */
export function xaiUpdateOf(params: unknown): XaiUpdate | undefined {
  if (!isObject(params)) return undefined;
  if (isObject(params.update) && typeof params.update.sessionUpdate === 'string') return params.update as XaiUpdate;
  if (typeof params.sessionUpdate === 'string') return params as XaiUpdate;
  return undefined;
}

/** The envelope's `_meta` (eventId, promptId, agentTimestampMs, isReplay, …; beside `update`, TF 10.12), else an empty object. */
export function xaiUpdateMeta(params: unknown): Record<string, unknown> {
  return isObject(params) && isObject(params._meta) ? params._meta : {};
}

/** True for a frame `session/load` replays (`_meta.isReplay: true`, TF 10.5); the live path drops them. */
export function isReplayUpdate(params: unknown): boolean {
  return xaiUpdateMeta(params).isReplay === true;
}
