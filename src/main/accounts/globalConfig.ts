// Read a profile's global config: .claude.json / .config.json (docs/ARCHITECTURE.md §5.6, TF 1.1, TF 2 step 4a).
// Reads NON-SECRET fields only (oauthAccount, cachedUsageUtilization, mcpServers names, projects[cwd].mcpServers names). Never writes.
// `.credentials.json` is only checked for presence (fs.access), never opened.

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { AccountFlags, AccountIdentity } from '@shared/models';

export interface GlobalConfigInfo { path: string; exists: boolean; oauthAccount?: Record<string, unknown>;
  cachedUsageUtilization?: { fetchedAtMs: number; accountUuid?: string; utilization: unknown };
  mcpServerNames: string[]; }

type ReadText = (p: string) => Promise<string | null>;

/** fs.readFile as utf8; null when the path is missing or not a readable regular file. */
export async function readTextOrNull(p: string): Promise<string | null> {
  try {
    return await fsp.readFile(p, 'utf8');
  } catch {
    return null;
  }
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await fsp.stat(p)).isFile();
  } catch {
    return false;
  }
}

async function present(p: string): Promise<boolean> {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

/** The profile dir: configDir, or `<home>/.claude` for the default profile (TF 1.1). */
export function profileDir(configDir: string | null, home: string): string {
  return configDir ?? path.join(home, '.claude');
}

/** `<dir>/.config.json` (legacy, wins when present) and the normal global config path (TF 1.1). */
export function globalConfigPaths(configDir: string | null, home: string): { legacy: string; normal: string } {
  return {
    legacy: path.join(profileDir(configDir, home), '.config.json'),
    normal: configDir === null ? path.join(home, '.claude.json') : path.join(configDir, '.claude.json'),
  };
}

/** Resolves which global config file the CLI would use for this profile (whether or not it exists). */
export async function resolveGlobalConfigPath(configDir: string | null, home: string): Promise<string> {
  const { legacy, normal } = globalConfigPaths(configDir, home);
  return (await isFile(legacy)) ? legacy : normal;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Keys of an `mcpServers` object (names only; values can hold secrets and are never returned). */
export function mcpServerKeys(v: unknown): string[] {
  return isObject(v) ? Object.keys(v) : [];
}

/** Parses global config text leniently; undefined when it is not a JSON object. */
export function parseGlobalConfig(text: string | null): Record<string, unknown> | undefined {
  if (text === null) return undefined;
  try {
    const raw: unknown = JSON.parse(text);
    return isObject(raw) ? raw : undefined;
  } catch {
    return undefined;
  }
}

/** Reads the profile's global config with an injectable reader (mcp.ts uses the same path rule). Returns the path used and the parsed object. */
export async function loadGlobalConfig(configDir: string | null, home: string, readFile: ReadText = readTextOrNull):
  Promise<{ path: string; exists: boolean; config?: Record<string, unknown> }> {
  const { legacy, normal } = globalConfigPaths(configDir, home);
  const legacyText = await readFile(legacy);
  if (legacyText !== null) return { path: legacy, exists: true, config: parseGlobalConfig(legacyText) };
  const text = await readFile(normal);
  return { path: normal, exists: text !== null, config: parseGlobalConfig(text) };
}

export async function readGlobalConfig(configDir: string | null, home: string): Promise<GlobalConfigInfo> {
  const { path: file, exists, config } = await loadGlobalConfig(configDir, home);
  const info: GlobalConfigInfo = { path: file, exists, mcpServerNames: mcpServerKeys(config?.mcpServers) };
  if (!config) return info;
  if (isObject(config.oauthAccount)) info.oauthAccount = { ...config.oauthAccount };
  const cached = config.cachedUsageUtilization;
  if (isObject(cached) && typeof cached.fetchedAtMs === 'number' && Number.isFinite(cached.fetchedAtMs)) {
    const c: NonNullable<GlobalConfigInfo['cachedUsageUtilization']> = { fetchedAtMs: cached.fetchedAtMs, utilization: cached.utilization };
    if (typeof cached.accountUuid === 'string') c.accountUuid = cached.accountUuid;
    info.cachedUsageUtilization = c;
  }
  return info;
}

const IDENTITY_KEYS = [
  ['accountUuid', 'accountUuid'], ['organizationUuid', 'organizationUuid'], ['emailAddress', 'email'], ['displayName', 'displayName'],
  ['organizationName', 'organizationName'], ['organizationType', 'organizationType'], ['organizationRole', 'organizationRole'],
  ['organizationRateLimitTier', 'organizationRateLimitTier'], ['userRateLimitTier', 'userRateLimitTier'], ['seatTier', 'seatTier'],
] as const satisfies readonly (readonly [string, keyof AccountIdentity])[];

/** Maps `oauthAccount` (TF 1.1) to AccountIdentity: non-empty strings only; `fullName` stands in for a missing `displayName`. */
export function identityFromOauthAccount(o: Record<string, unknown> | undefined): AccountIdentity {
  const identity: AccountIdentity = {};
  if (!isObject(o)) return identity;
  for (const [from, to] of IDENTITY_KEYS) {
    const v = o[from];
    if (typeof v === 'string' && v !== '') identity[to] = v;
  }
  if (identity.displayName === undefined && typeof o.fullName === 'string' && o.fullName !== '') identity.displayName = o.fullName;
  return identity;
}

/**
 * settings.json keys that take billing away from the subscription (TF 1.5): `apiKeyHelper`, or an `env` block setting an auth-related
 * variable. `ANTHROPIC_*` counts except the model-selection variables (`ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_*_MODEL`, …), plus
 * `CLAUDE_CODE_OAUTH_TOKEN` and the Bedrock / Vertex / Foundry provider switches.
 */
export function settingsOverrideSubscription(settings: unknown): boolean {
  if (!isObject(settings)) return false;
  if (Object.prototype.hasOwnProperty.call(settings, 'apiKeyHelper') && settings.apiKeyHelper !== null && settings.apiKeyHelper !== '') return true;
  const env = settings.env;
  if (!isObject(env)) return false;
  return Object.entries(env).some(([key, value]) => {
    if (value === undefined || value === null || value === '' || value === false) return false;
    if (/^ANTHROPIC_/.test(key)) return !/MODEL/.test(key);
    if (key === 'CLAUDE_CODE_OAUTH_TOKEN') return true;
    if (/^CLAUDE_CODE_USE_(BEDROCK|VERTEX|FOUNDRY)$/.test(key)) return value !== '0' && String(value).toLowerCase() !== 'false';
    return false;
  });
}

export async function readProfileFlags(configDir: string | null, home: string): Promise<Omit<AccountFlags, 'keychainItem'>> {
  const dir = profileDir(configDir, home);
  const [plaintextCredentials, policyLimits, settingsText] = await Promise.all([
    present(path.join(dir, '.credentials.json')),   // presence only: the file holds tokens and is never read (TF 1.4)
    present(path.join(dir, 'policy-limits.json')),
    readTextOrNull(path.join(dir, 'settings.json')),
  ]);
  return { plaintextCredentials, apiKeyOverride: settingsOverrideSubscription(parseGlobalConfig(settingsText)), policyLimits };
}
