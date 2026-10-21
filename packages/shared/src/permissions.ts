// "Always allow" answers to a CLI permission request (TF 5.5): the renderer echoes the request's `permission_suggestions` back as
// `updatedPermissions`. The CLI writes those rules into the account's settings (userSettings, projectSettings, …), so main (and the
// mock, which rejects what main rejects) only accepts entries that are exactly one of the request's own suggestions — and none at all
// on a request the CLI marked `suppress_always_allow_rule`.

import { BROWSER_SITE_SUGGESTION } from './browser';
import type { PermissionRequest } from './models';

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** JSON with object keys sorted: structural equality of a value that went through IPC (structured clone) and back. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (isPlainObject(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
    : v)) ?? 'undefined';
}

export const PERMISSION_UPDATE_MISMATCH = 'Permission update does not match the CLI suggestions';

/**
 * A Grok permission request's lasting option, offered as a suggestion (ARCHITECTURE §2e). Only an `allow_always` option whose `optionId`
 * ends in `-session` becomes one ("Yes, allow all edits during this session", `allow-edits-session`): the other always-options write a
 * grant into the home's permission.toml (TF 10.7, TF 10.12). Echoed back as the answer's updatedPermissions like any suggestion.
 */
export const ACP_OPTION_SUGGESTION = 'acpOption';
export interface AcpOptionSuggestion { type: 'acpOption'; optionId: string; name: string; destination: 'session' }

/** Main's (and the mock's) refusal of any lasting answer to a request the CLI marked `suppress_always_allow_rule` (TF 5.5). */
export const ALWAYS_ALLOW_SUPPRESSED_MESSAGE = 'Claude Code asks about this every time, so it can only be allowed once.';

/**
 * The label of the button that sends a request's suggestions back: "Always allow", or — when every suggestion only lasts for the session
 * (`destination: 'session'`, like Claude in Chrome's site rules, TF 5.13) — "Allow for this session", naming the site of a single
 * `ClaudeInChromeDomain` rule, or of an agent browser site approval (`muxcodeBrowserSite`, TF 5.14) that is the only suggestion. A Grok
 * option (`acpOption`) is always session-scoped, so it reads "Allow for this session" too; what it allows, in Grok's own words, is
 * `suggestionsHint`.
 */
export function suggestionsLabel(suggestions: readonly unknown[] | undefined): string {
  const list = Array.isArray(suggestions) ? suggestions : [];
  const sessionOnly = list.length > 0 && list.every((s) => isPlainObject(s) && s.destination === 'session');
  const hosts = list
    .flatMap((s) => (isPlainObject(s) && Array.isArray(s.rules) ? s.rules : []))
    .filter((r): r is Record<string, unknown> => isPlainObject(r) && r.toolName === 'ClaudeInChromeDomain' && typeof r.ruleContent === 'string' && r.ruleContent !== '')
    .map((r) => r.ruleContent as string);
  const browserSites = list
    .filter((s): s is Record<string, unknown> => isPlainObject(s) && s.type === BROWSER_SITE_SUGGESTION && typeof s.site === 'string' && s.site !== '')
    .map((s) => s.site as string);
  const site = browserSites.length > 0 ? (list.length === 1 ? browserSites[0] : undefined) : hosts.length === 1 ? hosts[0] : undefined;
  if (sessionOnly) return site ? `Allow on ${site} for this session` : 'Allow for this session';
  return site ? `Always allow on ${site}` : 'Always allow';
}

/**
 * `updates` when every entry structurally equals one of `suggestions` (the CLI's permission_suggestions of the same request).
 * Throws PERMISSION_UPDATE_MISMATCH when the request has no suggestions or any entry is not one of them.
 */
export function matchingPermissionSuggestions(updates: readonly unknown[], suggestions: readonly unknown[] | undefined): unknown[] {
  const allowed = new Set((Array.isArray(suggestions) ? suggestions : []).map(canonicalJson));
  if (allowed.size === 0 || updates.some((u) => !allowed.has(canonicalJson(u)))) throw new Error(PERMISSION_UPDATE_MISMATCH);
  return [...updates];
}

/**
 * The two documented ExitPlanMode approval answers (permission-research §6): setMode to acceptEdits or default, scoped to the
 * session. The real CLI's `permission_suggestions` may offer only acceptEdits, so an ExitPlanMode approval accepts either of these
 * session-scoped setMode answers even when the request omits one — a relaxation SCOPED TO ExitPlanMode only (never a profile write).
 */
export const EXIT_PLAN_MODE_ANSWERS: ReadonlySet<string> = new Set([
  canonicalJson({ type: 'setMode', mode: 'acceptEdits', destination: 'session' }),
  canonicalJson({ type: 'setMode', mode: 'default', destination: 'session' }),
]);

/** Like matchingPermissionSuggestions, but for an ExitPlanMode request also accepts the two EXIT_PLAN_MODE_ANSWERS. */
export function matchingExitPlanModeSuggestions(updates: readonly unknown[], suggestions: readonly unknown[] | undefined): unknown[] {
  const allowed = new Set((Array.isArray(suggestions) ? suggestions : []).map(canonicalJson));
  if (updates.some((u) => {
    const c = canonicalJson(u);
    return !allowed.has(c) && !EXIT_PLAN_MODE_ANSWERS.has(c);
  })) throw new Error(PERMISSION_UPDATE_MISMATCH);
  return [...updates];
}

/**
 * Whether a request offers a lasting answer ("Always allow", "Allow for this session"): it has suggestions and the CLI did not mark it
 * `suppress_always_allow_rule` (TF 5.5: the CLI's own dialog then hides its always-allow row). A computer card's suggestions are its
 * levels, never a rule. Main drops a suppressed request's suggestions as well; this is the clients' own check, for data that kept them.
 */
export function offersLastingRule(r: Pick<PermissionRequest, 'computer' | 'suppressAlwaysAllowRule' | 'suggestions'>): boolean {
  if (r.computer || r.suppressAlwaysAllowRule === true || !Array.isArray(r.suggestions) || r.suggestions.length === 0) return false;
  // A Grok option is offered only while it lasts for the session alone (grok design D27): main keeps only those, and a client never
  // offers one that would write a grant into the home's permission.toml, should a stale or hand-made request carry it.
  return r.suggestions.every((s) => !isPlainObject(s) || s.type !== ACP_OPTION_SUGGESTION || isSessionAcpOption(s));
}

/** A Grok option MuxCode may offer: an `acpOption` whose `optionId` ends in `-session` (TF 10.12: `allow-edits-session`). */
export function isSessionAcpOption(s: unknown): s is AcpOptionSuggestion {
  return isPlainObject(s) && s.type === ACP_OPTION_SUGGESTION && typeof s.optionId === 'string' && s.optionId.endsWith('-session')
    && typeof s.name === 'string' && s.destination === 'session';
}

/**
 * What a lasting answer allows, in the agent's own words, for the button's tooltip: a lone Grok option's `name` ("Yes, allow all edits
 * during this session", TF 10.12), else undefined.
 */
export function suggestionsHint(suggestions: readonly unknown[] | undefined): string | undefined {
  const list = Array.isArray(suggestions) ? suggestions : [];
  const only = list.length === 1 ? list[0] : undefined;
  return isPlainObject(only) && only.type === ACP_OPTION_SUGGESTION && typeof only.name === 'string' && only.name.trim() !== '' ? only.name.trim() : undefined;
}

/**
 * Throws ALWAYS_ALLOW_SUPPRESSED_MESSAGE when `updates` would answer a suppressed request with anything lasting. The CLI emits
 * permission_suggestions unfiltered whatever the flag says, and its own strip of an answer drops only whole-tool allow rules for the
 * asked tool (TF 5.5): a content rule, another tool's rule, addDirectories or setMode would still be written. So the refusal covers the
 * CLI's own suggestions too. The one exception is an ExitPlanMode approval whose every entry is one of the two documented session-scoped
 * setMode answers (EXIT_PLAN_MODE_ANSWERS): they answer the plan rather than write a rule.
 */
export function refuseSuppressedUpdates(request: Pick<PermissionRequest, 'toolName' | 'suppressAlwaysAllowRule'>, updates: readonly unknown[]): void {
  if (request.suppressAlwaysAllowRule !== true || updates.length === 0) return;
  if (request.toolName === 'ExitPlanMode' && updates.every((u) => EXIT_PLAN_MODE_ANSWERS.has(canonicalJson(u)))) return;
  throw new Error(ALWAYS_ALLOW_SUPPRESSED_MESSAGE);
}
