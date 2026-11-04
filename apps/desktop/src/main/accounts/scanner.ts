// First-run setup scan (docs/ARCHITECTURE.md §5.6, TF 2). Read-only apart from `auth status` on existing profiles.
//
// 1. candidates: the default profile (<home>/.claude/ or <home>/.claude.json), CLAUDE_CONFIG_DIR in the rc files (rcParser), the login env /
//    `launchctl getenv` (only when scanning the real home), and <home>/.claude-*/ + <home>/.config/claude*/ holding a global config;
// 2. keychain inventory (attributes only) and spelling reconciliation by service hash (TF 1.3): a trailing slash, `//` or a literal `~`
//    is a different login; an alias pointing at <home>/.claude is NOT the default profile and becomes a separate `error` candidate;
// 3. per candidate: global config, flags, keychain item, `auth status` (only where a global config exists), session count + newest
//    mtime (no parsing), cached usage (only when its accountUuid matches), status;
// 4. dedupe by accountUuid + organizationUuid, proposed aliases, already-imported accounts, orphaned keychain items;
// 5. first-launch extras (DESIGN §6.5): git install/identity and recent repositories from the injected deps;
// 6. with `grok` (a grok was found to run): the default Grok home `<home>/.grok`, and the GROK_HOME the login shell exports, each
//    when it is a real folder holding an `auth.json`. Stat only, and nothing is spawned (grok design D15: every grok invocation writes
//    into its home, TF 10.1); identity, plan and status are read when the owner picks Import (AccountService.importCandidates, under the
//    home's mutex).
// 7. with `copilot` (a copilot was found to run): the default Copilot home `<home>/.copilot`, and the COPILOT_HOME the login shell
//    exports, each when lstat says it is a real directory. config.json is not looked at and no session files are counted.
// 8. with `codex` (a codex was found to run): the default Codex home `<home>/.codex`, and the CODEX_HOME the login shell exports, each when
//    lstat says it is a real directory. Nothing inside is opened or counted and nothing is spawned; who it is signed in as is asked when
//    the owner picks Import (AccountService.importCandidates), which runs codex there (TF 13.2: every run writes into the home).
//
// A Claude candidate is keyed by its configDir (`<default>` for null); a Grok one by candidateKeyOf (`grok:<default>`, `grok:<dir>`),
// a Copilot or Codex one the same way (`copilot:<default>`, `codex:<dir>`), never a Claude key.

import { execFile } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  Account, AccountFlags, AccountIdentity, AccountOrigin, AccountStatus, AuthStatus, BinaryInfo, GitInstallInfo, RecentRepo, ScanCandidate,
  ScanResult, UsageSnapshot,
} from '@shared/models';
import { windowsFromUsageBody } from '@shared/usage/classify';
import { candidateKeyOf, CODEX_DEFAULT_CANDIDATE_KEY, GROK_DEFAULT_CANDIDATE_KEY, providerOf } from '@shared/providers';
import type { KeychainProbe } from '../claude/keychain';
import { CLAUDE_SERVICE_RE, credentialsServiceName } from '../claude/keychain';
import { assertValidCodexHome, assertValidConfigDir, assertValidCopilotHome, assertValidGrokHome, homesOverlap } from '../env/childEnv';
import { CODEX_DEFAULT_HOME_NAME, codexHomeDir } from '../codex/paths';
import { runAuthStatus } from './authStatus';
import { identityFromOauthAccount, profileDir, readGlobalConfig, readProfileFlags, readTextOrNull, type GlobalConfigInfo } from './globalConfig';
import { accountKind, planLabel, proposeAlias, proposeCodexAlias, proposeCopilotAlias, proposeGrokAlias } from './naming';
import { intendedDir, parseRcContent, RC_FILES } from './rcParser';

export interface ScanDeps { home: string; binary: BinaryInfo; baseEnv: Record<string, string | undefined>; keychain: KeychainProbe;
  user: string; probeCwd: string; existingAccounts: Account[]; runAuthStatus?: typeof runAuthStatus; readFile?: (p: string) => Promise<string | null>;
  gitInfo?: () => Promise<GitInstallInfo>;                                   // GitService.info; absent -> { installed: false }
  discoverRepos?: () => Promise<{ repos: RecentRepo[]; reposRoot?: string }>; // RecentRepos.discover; absent -> no repos
  /**
   * Look for Grok homes too (stat only, grok design D15): the default one and an exported GROK_HOME (`baseEnv`). Only with a grok
   * found (AccountService), which import runs. Default false.
   */
  grok?: boolean;
  /**
   * Look for Copilot homes too: the default one and an exported COPILOT_HOME (`baseEnv`), each a real directory (lstat only).
   * config.json is not touched. Only with a copilot found (AccountService). Default false.
   */
  copilot?: boolean;
  /**
   * Look for Codex homes too: the default one and an exported CODEX_HOME (`baseEnv`), each a real directory (lstat only). Nothing inside is
   * touched. Only with a codex found (AccountService), which import runs. Default false.
   */
  codex?: boolean;
}

/** Test seams beyond the contract's ScanDeps. */
export interface ScanExtras {
  /** `launchctl getenv <name>`; null skips it. Default: runs /bin/launchctl only when `home` is the real home dir. */
  launchctlGetenv?: ((name: string) => Promise<string | null>) | null;
  now?: () => number;
  /** Parallel per-candidate inspections (default 4). */
  concurrency?: number;
}

export const DEFAULT_CANDIDATE_KEY = '<default>';
/** The default Grok home's candidate key (`configDir` null = GROK_HOME unset, `~/.grok`), from @shared/providers. */
export { GROK_DEFAULT_CANDIDATE_KEY };
/** What a Grok candidate says before Import (D15): nothing about it is known until grok runs there. */
export const GROK_CANDIDATE_WARNING = 'Checked when imported: importing runs grok in this folder, and every run refreshes its sign-in file';
/** And that MuxCode would share it with the owner's own `grok` (grok design §6 Discovery): not said of ~/.grok when the shell exports another. */
export const GROK_SHARED_HOME_WARNING = 'Your own grok uses this home too: MuxCode would share its sign-in and its sessions';
/** What a Codex candidate says before Import: nothing about it is known until codex runs there, and that run writes into it (TF 13.2). */
export const CODEX_CANDIDATE_WARNING = 'Checked when imported: importing runs codex in this folder, and every run writes to it';
/** And that MuxCode would share it with the owner's own codex or the ChatGPT app (TF 13.2): not said of ~/.codex when the shell exports another. */
export const CODEX_SHARED_HOME_WARNING = 'Your own codex and the ChatGPT app use this home too: MuxCode would share its sign-in and its sessions';
/** Cached usage older than this gets a "stale" warning (the CLI itself trusts the cache for up to 1 h, TF 4.3). */
export const CACHED_USAGE_STALE_MS = 60 * 60 * 1000;

export async function scanSystem(d: ScanDeps): Promise<ScanResult> {
  return scanSystemWith(d, {});
}

// ---- small fs helpers ----

async function isDir(p: string): Promise<boolean> {
  try {
    return (await fsp.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await fsp.stat(p)).isFile();
  } catch {
    return false;
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

/** `/a//b/./c/` -> `/a/b/c` (the spelling MuxCode stores; the CLI would hash each spelling differently, TF 1.3). */
export function normalizeConfigDirSpelling(dir: string): string {
  const n = path.posix.normalize(dir.normalize('NFC'));
  return n.length > 1 ? n.replace(/\/+$/, '') : n;
}

function tildePath(p: string, home: string): string {
  return p === home ? '~' : p.startsWith(`${home}/`) ? `~/${p.slice(home.length + 1)}` : p;
}

/** Number of `projects/*\/*.jsonl` transcripts and the newest mtime (files are not parsed, TF 2 step 4e). */
export async function countSessions(dir: string): Promise<{ count: number; newest?: number }> {
  const root = path.join(dir, 'projects');
  let slugs: import('node:fs').Dirent[];
  try {
    slugs = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return { count: 0 };
  }
  const files: string[] = [];
  await mapLimit(slugs.filter((s) => s.isDirectory()), 8, async (slug) => {
    try {
      for (const e of await fsp.readdir(path.join(root, slug.name), { withFileTypes: true })) {
        if (e.isFile() && e.name.endsWith('.jsonl')) files.push(path.join(root, slug.name, e.name));
      }
    } catch {
      /* unreadable slug dir */
    }
  });
  let newest: number | undefined;
  await mapLimit(files, 16, async (f) => {
    try {
      const m = (await fsp.stat(f)).mtimeMs;
      if (newest === undefined || m > newest) newest = Math.floor(m);
    } catch {
      /* raced away */
    }
  });
  return newest === undefined ? { count: files.length } : { count: files.length, newest };
}

// ---- status ----

/**
 * Account status from what is known about a profile (TF 2 step 6), first match wins: error (invalid config dir) > needs_signin
 * (missing dir; `auth status` says signed out; or, when it could not run, no oauthAccount / no stored credentials) >
 * subscription_overridden (apiKeyHelper / ANTHROPIC_* in settings.json, or an API key / token auth method) > plaintext_credentials
 * (`.credentials.json` without a keychain item) > ready. `duplicate` is applied by the caller.
 */
export function deriveAccountStatus(i: { invalidReason?: string; exists: boolean; hasOauthAccount: boolean; flags: AccountFlags;
  authStatus?: AuthStatus }): { status: AccountStatus; detail?: string } {
  if (i.invalidReason) return { status: 'error', detail: i.invalidReason };
  if (!i.exists) return { status: 'needs_signin', detail: 'Profile directory does not exist yet' };
  const a = i.authStatus;
  const ran = a !== undefined && a.exitCode !== -1 && a.error === undefined;
  if (ran && !a.loggedIn) return { status: 'needs_signin', detail: 'Not signed in' };
  if (!ran) {
    if (!i.hasOauthAccount) return { status: 'needs_signin', detail: 'Not signed in' };
    if (!i.flags.keychainItem && !i.flags.plaintextCredentials) return { status: 'needs_signin', detail: 'No stored credentials found' };
  }
  const method = a?.authMethod;
  if (i.flags.apiKeyOverride || a?.apiKeySource || method === 'api_key_helper' || method === 'api_key' || method === 'oauth_token'
    || method === 'third_party') {
    return { status: 'subscription_overridden', detail: 'An API key or token overrides the subscription' };
  }
  if (i.flags.plaintextCredentials && !i.flags.keychainItem) {
    return { status: 'plaintext_credentials', detail: 'Credentials are stored in plaintext (.credentials.json)' };
  }
  return { status: 'ready' };
}

/** Identity from the global config, filled in from `auth status` where the config is silent (TF 1.6: the two can disagree). */
export function mergeIdentity(oauthAccount: Record<string, unknown> | undefined, auth: AuthStatus | undefined): AccountIdentity {
  const identity = identityFromOauthAccount(oauthAccount);
  if (auth?.loggedIn) {
    if (auth.subscriptionType) identity.subscriptionType = auth.subscriptionType;
    if (!identity.email && auth.email) identity.email = auth.email;
    if (!identity.organizationName && auth.orgName) identity.organizationName = auth.orgName;
    if (!identity.organizationUuid && auth.orgId) identity.organizationUuid = auth.orgId;
  }
  return identity;
}

/** Warnings for a profile's flags (TF 1.4, 1.5, TF 2 step 6). */
export function flagWarnings(flags: AccountFlags): string[] {
  const out: string[] = [];
  if (flags.plaintextCredentials) {
    out.push(flags.keychainItem
      ? 'A stale plaintext .credentials.json is left next to the Keychain login'
      : 'Credentials are stored in plaintext (.credentials.json); sign in again to move them to the Keychain');
  }
  if (flags.apiKeyOverride) out.push('settings.json sets apiKeyHelper or an API key variable: it overrides the subscription');
  if (flags.policyLimits) out.push('Organization policy limits present (policy-limits.json)');
  return out;
}

/** UsageSnapshot from `cachedUsageUtilization`, only when it belongs to the signed-in account (TF 4.3 app rule). */
export function cachedUsageSnapshot(gc: GlobalConfigInfo, accountId: string): UsageSnapshot | undefined {
  const cached = gc.cachedUsageUtilization;
  const accountUuid = gc.oauthAccount?.accountUuid;
  if (!cached || typeof accountUuid !== 'string' || cached.accountUuid !== accountUuid) return undefined;
  const snapshot: UsageSnapshot = { accountId, windows: windowsFromUsageBody(cached.utilization), observedAt: cached.fetchedAtMs, source: 'cache' };
  const body = cached.utilization as Record<string, unknown> | null;
  const extra = body && typeof body === 'object' ? (body.extra_usage as Record<string, unknown> | undefined) : undefined;
  if (extra && typeof extra === 'object' && typeof extra.is_enabled === 'boolean') snapshot.extraUsageEnabled = extra.is_enabled;
  return snapshot;
}

// ---- candidates ----

interface Draft {
  key: string;
  configDir: string | null;
  origins: AccountOrigin[];
  warnings: string[];
  spellings: Set<string>;          // strings the shell really passes for this dir (keychain reconciliation)
  invalidReason?: string;
}

function defaultLaunchctlGetenv(name: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('/bin/launchctl', ['getenv', name], { timeout: 3_000, encoding: 'utf8' }, (err, stdout) => {
      const v = !err && typeof stdout === 'string' ? stdout.trim() : '';
      resolve(v || null);
    });
  });
}

function sameOrigin(a: AccountOrigin, b: AccountOrigin): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'shellAlias' && b.kind === 'shellAlias') return a.aliasName === b.aliasName && a.file === b.file && a.line === b.line;
  return true;
}

export async function scanSystemWith(d: ScanDeps, x: ScanExtras): Promise<ScanResult> {
  const home = d.home.length > 1 ? d.home.replace(/\/+$/, '') : d.home;
  const now = x.now ?? Date.now;
  const readFile = d.readFile ?? readTextOrNull;
  const authStatusRunner = d.runAuthStatus ?? runAuthStatus;
  const defaultDir = path.join(home, '.claude');

  const gitPromise: Promise<GitInstallInfo> = d.gitInfo ? d.gitInfo().catch(() => ({ installed: false })) : Promise.resolve({ installed: false });
  const reposPromise: Promise<{ repos: RecentRepo[]; reposRoot?: string }> = d.discoverRepos
    ? d.discoverRepos().catch(() => ({ repos: [] }))
    : Promise.resolve({ repos: [] });
  const servicesPromise = d.keychain.listServices().catch(() => [] as { service: string; account: string }[]);

  const drafts = new Map<string, Draft>();
  const pendingWarnings = new Map<string, string[]>();   // for dirs only known through a literal `~` spelling
  const extraSpellings = new Set<string>();              // every spelling seen anywhere (orphan detection)

  const draftFor = (configDir: string | null): Draft => {
    const key = configDir ?? DEFAULT_CANDIDATE_KEY;
    let draft = drafts.get(key);
    if (!draft) {
      draft = { key, configDir, origins: [], warnings: [], spellings: new Set(configDir === null ? [] : [configDir]) };
      drafts.set(key, draft);
    }
    return draft;
  };
  const addOrigin = (draft: Draft, origin: AccountOrigin) => {
    if (!draft.origins.some((o) => sameOrigin(o, origin))) draft.origins.push(origin);
  };
  const addWarning = (draft: Draft, w: string) => {
    if (!draft.warnings.includes(w)) draft.warnings.push(w);
  };
  const isDefaultDirSpelling = (dir: string) => normalizeConfigDirSpelling(dir) === normalizeConfigDirSpelling(defaultDir);

  // 1a. default profile
  if ((await isDir(defaultDir)) || (await isFile(path.join(home, '.claude.json')))) addOrigin(draftFor(null), { kind: 'default' });

  // 1b. rc files
  for (const rel of RC_FILES) {
    const file = path.join(home, rel);
    let content: string | null;
    try {
      content = await readFile(file);
    } catch {
      content = null;
    }
    if (content === null) continue;
    for (const hit of parseRcContent(content, file, home)) {
      const passed = hit.configDir;
      extraSpellings.add(passed);
      const where = `${hit.aliasName ? `alias ${hit.aliasName} in ` : ''}~/${rel}:${hit.line}`;
      if (!passed.startsWith('/')) {
        const intended = intendedDir(hit, home);
        if (intended) {
          const key = normalizeConfigDirSpelling(intended);
          const list = pendingWarnings.get(key) ?? [];
          list.push(`${where} passes the literal path "${passed}" (a quoted "~" is not expanded): Claude Code treats that as a separate profile under the working directory`);
          pendingWarnings.set(key, list);
        }
        continue;
      }
      const normalized = normalizeConfigDirSpelling(passed);
      const origin: AccountOrigin = hit.aliasName ? { kind: 'shellAlias', aliasName: hit.aliasName, file: hit.file, line: hit.line } : { kind: 'discoveredDir' };
      if (isDefaultDirSpelling(normalized)) {
        // TF 2 step 3: CLAUDE_CONFIG_DIR=<home>/.claude is a different identity from the default profile (unset variable).
        const draft = draftFor(normalized);
        draft.spellings.add(passed);
        addOrigin(draft, origin);
        draft.invalidReason = `${where} sets CLAUDE_CONFIG_DIR to ~/.claude: that is not the default profile (it has its own Keychain item and `
          + 'reads ~/.claude/.claude.json), and MuxCode cannot run it. Remove CLAUDE_CONFIG_DIR from that line to use the default profile.';
        continue;
      }
      const draft = draftFor(normalized);
      draft.spellings.add(passed);
      addOrigin(draft, origin);
      if (passed.normalize('NFC') !== normalized) {   // the CLI NFC-normalises the dir itself (TF 1.3), so NFD alone is not another login
        addWarning(draft, `${where} passes "${passed}", a different spelling of ${tildePath(normalized, home)} that Claude Code treats as a separate login`);
      }
      if (!hit.aliasName) addWarning(draft, `~/${rel}:${hit.line} sets CLAUDE_CONFIG_DIR for every claude started from that shell`);
    }
  }

  // 1c. login environment
  const envValues: string[] = [];
  if (d.baseEnv.CLAUDE_CONFIG_DIR) envValues.push(d.baseEnv.CLAUDE_CONFIG_DIR);
  const launchctl = x.launchctlGetenv === undefined ? (home === os.homedir() ? defaultLaunchctlGetenv : null) : x.launchctlGetenv;
  if (launchctl) {
    const v = await launchctl('CLAUDE_CONFIG_DIR').catch(() => null);
    if (v) envValues.push(v);
  }
  for (const v of envValues) {
    extraSpellings.add(v);
    if (!v.startsWith('/')) continue;
    const normalized = normalizeConfigDirSpelling(v);
    const draft = draftFor(normalized);
    draft.spellings.add(v);
    if (isDefaultDirSpelling(normalized)) {
      draft.invalidReason ??= 'CLAUDE_CONFIG_DIR is set to ~/.claude in the login environment: that is not the default profile, and MuxCode cannot run it.';
    }
    if (draft.origins.length === 0) addOrigin(draft, { kind: 'discoveredDir' });
  }

  // 1d. globs: <home>/.claude-*/ and <home>/.config/claude*/ holding a global config
  const globRoots: { dir: string; match: (name: string) => boolean }[] = [
    { dir: home, match: (n) => n.startsWith('.claude-') },
    { dir: path.join(home, '.config'), match: (n) => n.startsWith('claude') },
  ];
  for (const g of globRoots) {
    let names: string[];
    try {
      names = (await fsp.readdir(g.dir)).filter(g.match).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      if (name.endsWith('.lock')) continue;
      const dir = path.join(g.dir, name);
      if (!(await isDir(dir))) continue;
      if (!(await isFile(path.join(dir, '.claude.json'))) && !(await isFile(path.join(dir, '.config.json')))) continue;
      const draft = draftFor(dir);
      if (draft.origins.length === 0) addOrigin(draft, { kind: 'discoveredDir' });
    }
  }

  for (const [key, warnings] of pendingWarnings) {
    // A literal `'~/.claude'` was meant for the default profile: warn there instead of creating an unusable ~/.claude row.
    const draft = isDefaultDirSpelling(key) ? drafts.get(DEFAULT_CANDIDATE_KEY) : drafts.get(key) ?? ((await isDir(key)) ? draftFor(key) : undefined);
    if (!draft) continue;
    for (const w of warnings) addWarning(draft, w);
  }

  // 2. keychain inventory (attributes only)
  const services = (await servicesPromise).filter((s) => s.account === d.user && CLAUDE_SERVICE_RE.test(s.service));
  const itemExists = async (service: string) => d.keychain.itemExists(service, d.user).catch(() => false);

  // 3. per candidate
  const list = [...drafts.values()];
  const candidates = await mapLimit(list, x.concurrency ?? 4, async (draft): Promise<ScanCandidate> => {
    const { configDir } = draft;
    let invalidReason = draft.invalidReason;
    if (!invalidReason && configDir !== null) {
      try {
        assertValidConfigDir(configDir, home);
      } catch (e) {
        invalidReason = e instanceof Error ? e.message : String(e);
      }
    }
    const dir = profileDir(configDir, home);
    const exists = configDir === null ? (await isDir(dir)) || (await isFile(path.join(home, '.claude.json'))) : await isDir(configDir);
    const keychainService = credentialsServiceName(configDir);
    const [gc, baseFlags, keychainItem] = await Promise.all([
      exists ? readGlobalConfig(configDir, home) : Promise.resolve<GlobalConfigInfo>({ path: '', exists: false, mcpServerNames: [] }),
      exists ? readProfileFlags(configDir, home) : Promise.resolve({ plaintextCredentials: false, apiKeyOverride: false, policyLimits: false }),
      itemExists(keychainService),
    ]);
    const flags: AccountFlags = { ...baseFlags, keychainItem };
    const warnings = [...draft.warnings];

    // Spelling reconciliation (TF 2 step 3): a login under another spelling is a different identity.
    for (const s of draft.spellings) {
      if (s === configDir || s.normalize('NFC') === configDir) continue;
      if (await itemExists(credentialsServiceName(s))) {
        warnings.push(keychainItem
          ? `A separate Keychain login also exists for the spelling "${s}"`
          : `The Keychain login belongs to the spelling "${s}", not ${tildePath(configDir ?? dir, home)}: sign in again in MuxCode`);
      }
    }
    if (configDir !== null && exists && !invalidReason) {
      try {
        const real = await fsp.realpath(configDir);
        if (real !== configDir) warnings.push(`${tildePath(configDir, home)} resolves to ${tildePath(real, home)}: Claude Code uses the path as written`);
      } catch {
        /* vanished */
      }
    }
    if (!exists && !invalidReason) warnings.push(`${tildePath(dir, home)} does not exist yet`);

    let authStatus: AuthStatus | undefined;
    if (!invalidReason && exists && gc.exists) {
      authStatus = await authStatusRunner({ binary: d.binary.path, configDir, baseEnv: d.baseEnv, cwd: d.probeCwd }).catch((e: unknown) => ({
        loggedIn: false, exitCode: -1, error: e instanceof Error ? e.message : String(e),
      }));
      if (authStatus.error !== undefined && authStatus.exitCode === -1) warnings.push(`claude auth status failed: ${authStatus.error}`);
    }
    const identity = mergeIdentity(gc.oauthAccount, authStatus);
    const { status } = deriveAccountStatus({ invalidReason, exists, hasOauthAccount: !!gc.oauthAccount, flags, authStatus });
    if (invalidReason && !warnings.includes(invalidReason)) warnings.unshift(invalidReason);
    warnings.push(...flagWarnings(flags));

    const sessions = exists && !invalidReason ? await countSessions(dir) : { count: 0 };
    // A Claude profile is matched only by a Claude account: a Grok account's `null` is ~/.grok, not this default profile (§2e).
    const existing = d.existingAccounts.find((a) => a.configDir === configDir && providerOf(a) === 'claude');
    const candidate: ScanCandidate = {
      key: draft.key, configDir, origins: draft.origins.length > 0 ? draft.origins : [{ kind: 'discoveredDir' }], exists, keychainService,
      identity, proposedAlias: '', kind: accountKind(identity), status, flags, sessionCount: sessions.count, warnings,
    };
    const plan = planLabel(identity);
    if (plan !== undefined) candidate.planLabel = plan;
    if (authStatus) candidate.authStatus = authStatus;
    if (sessions.newest !== undefined) candidate.newestSessionAt = sessions.newest;
    if (existing) candidate.alreadyImportedAccountId = existing.id;
    const cached = exists ? cachedUsageSnapshot(gc, existing?.id ?? draft.key) : undefined;
    if (cached) {
      candidate.cachedUsage = cached;
      const age = now() - cached.observedAt;
      if (age > CACHED_USAGE_STALE_MS) warnings.push(`Cached usage meters are ${Math.floor(age / 3_600_000)} h old`);
    }
    return candidate;
  });

  // 4. dedupe by accountUuid + organizationUuid (the first candidate in scan order is kept as the original)
  const firstByIdentity = new Map<string, ScanCandidate>();
  for (const c of candidates) {
    if (c.status === 'error' || !c.identity.accountUuid) continue;
    const id = `${c.identity.accountUuid}|${c.identity.organizationUuid ?? ''}`;
    const first = firstByIdentity.get(id);
    if (!first) {
      firstByIdentity.set(id, c);
      continue;
    }
    c.duplicateOfKey = first.key;
    if (c.status === 'ready') c.status = 'duplicate';   // plaintext / overridden / signed-out rows keep the more useful status (§5.6)
  }

  // proposed aliases: an imported candidate keeps its alias; others get proposeAlias against every alias already in use
  const taken = d.existingAccounts.map((a) => a.alias);
  for (const c of candidates) {
    const existing = c.alreadyImportedAccountId ? d.existingAccounts.find((a) => a.id === c.alreadyImportedAccountId) : undefined;
    if (existing) {
      c.proposedAlias = existing.alias;
      continue;
    }
    const aliasOrigin = c.origins.find((o): o is Extract<AccountOrigin, { kind: 'shellAlias' }> => o.kind === 'shellAlias');
    c.proposedAlias = proposeAlias({ aliasName: aliasOrigin?.aliasName, configDir: c.configDir, identity: c.identity }, taken);
    taken.push(c.proposedAlias);
  }
  for (const c of candidates) {
    if (c.duplicateOfKey === undefined) continue;
    const first = candidates.find((o) => o.key === c.duplicateOfKey);
    c.warnings.unshift(`Same Claude account as ${first?.proposedAlias ?? c.duplicateOfKey}`);
  }

  // orphaned keychain items: hashes that match no spelling of any candidate or account
  const knownSuffixes = new Set<string>();
  const addKnown = (s: string | null) => {
    if (s === null || s === '') return;
    knownSuffixes.add(credentialsServiceName(s).slice('Claude Code-credentials-'.length));
  };
  for (const draft of list) {
    addKnown(draft.configDir);
    for (const s of draft.spellings) addKnown(s);
  }
  for (const s of extraSpellings) addKnown(s);
  const claudeAccounts = d.existingAccounts.filter((a) => providerOf(a) === 'claude');   // a Grok home has no keychain item (TF 10.3)
  for (const a of claudeAccounts) addKnown(a.configDir);
  const hasDefault = drafts.has(DEFAULT_CANDIDATE_KEY) || claudeAccounts.some((a) => a.configDir === null);
  const orphans = new Set<string>();
  for (const { service } of services) {
    const m = /-([0-9a-f]{8})$/.exec(service);
    if (m ? !knownSuffixes.has(m[1]) : !hasDefault) orphans.add(service);
  }

  if (d.grok) {
    // grok design §6 (D15): an exported GROK_HOME is where the owner's own grok runs, so it is offered beside ~/.grok, which that grok
    // then no longer shares. One assertValidGrokHome refuses (~/.grok in any spelling, a relative or symlinked path…) adds nothing.
    const exported = exportedGrokHome(d.baseEnv.GROK_HOME, home);
    // Never a Grok home in (or around) a Claude account's or candidate's folder (§5.2): import would run grok in that Claude profile.
    const claudeDirs = [
      ...claudeAccounts.map((a) => a.configDir ?? path.join(home, '.claude')),
      ...candidates.filter((c) => providerOf(c) === 'claude').map((c) => c.configDir ?? path.join(home, '.claude')),
    ];
    const clear = exported !== undefined && !claudeDirs.some((dir) => homesOverlap(exported, dir)) ? exported : undefined;
    for (const configDir of clear === undefined ? [null] : [null, clear]) {
      const grok = await grokHomeCandidate(home, configDir, d.existingAccounts, taken, configDir !== null || exported === undefined);
      if (grok) candidates.push(grok);
    }
  }

  if (d.copilot) {
    // An exported COPILOT_HOME is offered beside ~/.copilot when it is a home of its own. One assertValidCopilotHome refuses
    // (~/.copilot, ~/.claude, ~/.grok, a relative path…) adds nothing. Never a Copilot home in a Claude or Grok folder.
    const exported = exportedCopilotHome(d.baseEnv.COPILOT_HOME, home);
    const otherDirs = [
      ...d.existingAccounts.filter((a) => providerOf(a) !== 'copilot').map((a) => homeFolderOf(a, home)),
      ...candidates.filter((c) => providerOf(c) !== 'copilot').map((c) => homeFolderOf(c, home)),
    ];
    const clear = exported !== undefined && !otherDirs.some((dir) => homesOverlap(exported, dir)) ? exported : undefined;
    for (const configDir of clear === undefined ? [null] : [null, clear]) {
      const copilot = await copilotHomeCandidate(home, configDir, d.existingAccounts, taken);
      if (copilot) candidates.push(copilot);
    }
  }

  if (d.codex) {
    // An exported CODEX_HOME is offered beside ~/.codex when it is a home of its own. One assertValidCodexHome refuses (~/.codex, ~/.claude,
    // ~/.grok, ~/.copilot, a relative path…) adds nothing. Never a Codex home in another provider's folder: import would run codex there.
    const exported = exportedCodexHome(d.baseEnv.CODEX_HOME, home);
    const otherDirs = [
      ...d.existingAccounts.filter((a) => providerOf(a) !== 'codex').map((a) => homeFolderOf(a, home)),
      ...candidates.filter((c) => providerOf(c) !== 'codex').map((c) => homeFolderOf(c, home)),
    ];
    const clear = exported !== undefined && !otherDirs.some((dir) => homesOverlap(exported, dir)) ? exported : undefined;
    for (const configDir of clear === undefined ? [null] : [null, clear]) {
      const codex = await codexHomeCandidate(home, configDir, d.existingAccounts, taken, configDir !== null || exported === undefined);
      if (codex) candidates.push(codex);
    }
  }

  const [git, repos] = await Promise.all([gitPromise, reposPromise]);
  const result: ScanResult = {
    candidates, orphanKeychainServices: [...orphans].sort(), binary: d.binary, scannedAt: now(), git, recentRepos: repos.repos ?? [],
  };
  if (repos.reposRoot !== undefined) result.reposRoot = repos.reposRoot;
  return result;
}

/** The folder an account or candidate names: its configDir, else its provider's default home under `home`. */
function homeFolderOf(x: { configDir: string | null; provider?: ScanCandidate['provider'] }, home: string): string {
  const provider = providerOf(x);
  if (provider === 'codex') return codexHomeDir(x.configDir, home);
  return x.configDir ?? path.join(home, provider === 'grok' ? '.grok' : provider === 'copilot' ? '.copilot' : '.claude');
}

// ---- Grok homes (D15) ----

/** `sessions/<cwd>/<id>/` folders of a Grok home, by name only (readdir; nothing in them is opened). */
export async function countGrokSessions(grokHome: string): Promise<number> {
  const root = path.join(grokHome, 'sessions');
  let cwds: import('node:fs').Dirent[];
  try {
    cwds = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return 0;
  }
  const counts = await mapLimit(cwds.filter((c) => c.isDirectory()), 8, async (c) => {
    try {
      return (await fsp.readdir(path.join(root, c.name), { withFileTypes: true })).filter((e) => e.isDirectory()).length;
    } catch {
      return 0;
    }
  });
  return counts.reduce((a, b) => a + b, 0);
}

/** The GROK_HOME the login shell exports, byte for byte, when grok could run there as a home of its own; else undefined. */
function exportedGrokHome(value: string | undefined, home: string): string | undefined {
  if (!value) return undefined;
  try {
    assertValidGrokHome(value, home);
    return value;
  } catch {
    return undefined;
  }
}

/**
 * A Grok home as a candidate, or undefined: `<home>/.grok` (configDir null, origin default) or an exported GROK_HOME (origin
 * discoveredDir). It must be a real directory (lstat: a symlinked home is refused by grok itself, TF 10.2) holding an `auth.json` (access
 * only, never opened, §0 rule 1). Status `ready` with the D15 warning, and the shared-home one when the owner's grok runs there too;
 * identity, plan and status are read at import.
 */
async function grokHomeCandidate(home: string, configDir: string | null, existingAccounts: Account[], taken: string[], shared: boolean):
  Promise<ScanCandidate | undefined> {
  const dir = configDir ?? path.join(home, '.grok');
  try {
    if (!(await fsp.lstat(dir)).isDirectory()) return undefined;
    await fsp.access(path.join(dir, 'auth.json'));
  } catch {
    return undefined;
  }
  const existing = existingAccounts.find((a) => a.configDir === configDir && providerOf(a) === 'grok');
  const proposedAlias = existing?.alias ?? proposeGrokAlias({ configDir, identity: {} }, taken);
  if (!existing) taken.push(proposedAlias);
  const candidate: ScanCandidate = {
    provider: 'grok', key: candidateKeyOf({ provider: 'grok', configDir }), configDir,
    origins: [configDir === null ? { kind: 'default' } : { kind: 'discoveredDir' }], exists: true, keychainService: '',
    identity: {}, proposedAlias, kind: 'unknown', status: 'ready',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false },
    sessionCount: await countGrokSessions(dir), warnings: shared ? [GROK_CANDIDATE_WARNING, GROK_SHARED_HOME_WARNING] : [GROK_CANDIDATE_WARNING],
  };
  if (existing) candidate.alreadyImportedAccountId = existing.id;
  return candidate;
}

/** The COPILOT_HOME the login shell exports, byte for byte, when it is a home of its own; else undefined. */
function exportedCopilotHome(value: string | undefined, home: string): string | undefined {
  if (!value) return undefined;
  try {
    assertValidCopilotHome(value, home);
    return value;
  } catch {
    return undefined;
  }
}

/**
 * A Copilot home as a candidate, or undefined: `<home>/.copilot` (configDir null, origin default) or an exported COPILOT_HOME (origin
 * discoveredDir). It must be a real directory (lstat: a symlink is not). config.json is not looked at and session files are not counted.
 */
async function copilotHomeCandidate(home: string, configDir: string | null, existingAccounts: Account[], taken: string[]):
  Promise<ScanCandidate | undefined> {
  const dir = configDir ?? path.join(home, '.copilot');
  try {
    if (!(await fsp.lstat(dir)).isDirectory()) return undefined;
  } catch {
    return undefined;
  }
  const existing = existingAccounts.find((a) => a.configDir === configDir && providerOf(a) === 'copilot');
  const proposedAlias = existing?.alias ?? proposeCopilotAlias({ configDir, identity: {} }, taken);
  if (!existing) taken.push(proposedAlias);
  const candidate: ScanCandidate = {
    provider: 'copilot', key: candidateKeyOf({ provider: 'copilot', configDir }), configDir,
    origins: [configDir === null ? { kind: 'default' } : { kind: 'discoveredDir' }], exists: true, keychainService: '',
    identity: {}, proposedAlias, kind: 'unknown', status: 'ready',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false },
    sessionCount: 0, warnings: [],
  };
  if (existing) candidate.alreadyImportedAccountId = existing.id;
  return candidate;
}

/** The CODEX_HOME the login shell exports, byte for byte, when it is a home of its own; else undefined. */
function exportedCodexHome(value: string | undefined, home: string): string | undefined {
  if (!value) return undefined;
  try {
    assertValidCodexHome(value, home);
    return value;
  } catch {
    return undefined;
  }
}

/**
 * A Codex home as a candidate, or undefined: `<home>/.codex` (configDir null, origin default) or an exported CODEX_HOME (origin
 * discoveredDir). It must be a real directory (lstat: a symlink is not). That one lstat is all: auth.json, config.toml, sessions/ and the
 * sqlite files are not looked at, and sessions are not counted. Status `ready` with the warnings; import finds out the rest.
 */
async function codexHomeCandidate(home: string, configDir: string | null, existingAccounts: Account[], taken: string[], shared: boolean):
  Promise<ScanCandidate | undefined> {
  const dir = configDir ?? path.join(home, CODEX_DEFAULT_HOME_NAME);
  try {
    if (!(await fsp.lstat(dir)).isDirectory()) return undefined;
  } catch {
    return undefined;
  }
  const existing = existingAccounts.find((a) => a.configDir === configDir && providerOf(a) === 'codex');
  const proposedAlias = existing?.alias ?? proposeCodexAlias({ configDir, identity: {} }, taken);
  if (!existing) taken.push(proposedAlias);
  const candidate: ScanCandidate = {
    provider: 'codex', key: configDir === null ? CODEX_DEFAULT_CANDIDATE_KEY : candidateKeyOf({ provider: 'codex', configDir }), configDir,
    origins: [configDir === null ? { kind: 'default' } : { kind: 'discoveredDir' }], exists: true, keychainService: '',
    identity: {}, proposedAlias, kind: 'unknown', status: 'ready',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false },
    sessionCount: 0, warnings: shared ? [CODEX_CANDIDATE_WARNING, CODEX_SHARED_HOME_WARNING] : [CODEX_CANDIDATE_WARNING],
  };
  if (existing) candidate.alreadyImportedAccountId = existing.id;
  return candidate;
}
