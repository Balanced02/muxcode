// "Always allow" answers to a CLI permission request (TF 5.5): the renderer echoes the request's `permission_suggestions` back as
// `updatedPermissions`. The CLI writes those rules into the account's settings (userSettings, projectSettings, …), so main (and the
// mock, which rejects what main rejects) only accepts entries that are exactly one of the request's own suggestions.

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** JSON with object keys sorted: structural equality of a value that went through IPC (structured clone) and back. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (isPlainObject(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
    : v)) ?? 'undefined';
}

export const PERMISSION_UPDATE_MISMATCH = 'Permission update does not match the CLI suggestions';

/**
 * `updates` when every entry structurally equals one of `suggestions` (the CLI's permission_suggestions of the same request).
 * Throws PERMISSION_UPDATE_MISMATCH when the request has no suggestions or any entry is not one of them.
 */
export function matchingPermissionSuggestions(updates: readonly unknown[], suggestions: readonly unknown[] | undefined): unknown[] {
  const allowed = new Set((Array.isArray(suggestions) ? suggestions : []).map(canonicalJson));
  if (allowed.size === 0 || updates.some((u) => !allowed.has(canonicalJson(u)))) throw new Error(PERMISSION_UPDATE_MISMATCH);
  return [...updates];
}
