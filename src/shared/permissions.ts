// "Always allow" answers to a CLI permission request (TF 5.5): the renderer echoes the request's `permission_suggestions` back as
// `updatedPermissions`. The CLI writes those rules into the account's settings (userSettings, projectSettings, …), so main (and the
// mock, which rejects what main rejects) only accepts entries that are exactly one of the request's own suggestions.

import { BROWSER_SITE_SUGGESTION } from './browser';

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** JSON with object keys sorted: structural equality of a value that went through IPC (structured clone) and back. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (isPlainObject(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
    : v)) ?? 'undefined';
}

export const PERMISSION_UPDATE_MISMATCH = 'Permission update does not match the CLI suggestions';

/**
 * The label of the button that sends a request's suggestions back: "Always allow", or — when every suggestion only lasts for the session
 * (`destination: 'session'`, like Claude in Chrome's site rules, TF 5.13) — "Allow for this session", naming the site of a single
 * `ClaudeInChromeDomain` rule, or of an agent browser site approval (`muxcodeBrowserSite`, TF 5.14) that is the only suggestion.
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
