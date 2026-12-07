// Accounts CRUD, import from scan, login orchestration, removal (docs/ARCHITECTURE.md §5.6).
// Owns <userData>/accounts.json. Serves MuxApi `setup.scan`, `setup.importCandidates` and every `accounts.*` method.
//
// beginLogin creates <settings.newAccountDirPrefix><slug> (0700) for new accounts, runs LoginRunner, and on success runs
// auth status + probe, verifies email/uuid, detects duplicates, emits 'changed'. forget removes from the app only;
// removeAppOwned (appOwned only) runs `claude auth logout` then deletes the dir (TF 1.9). Never modifies imported profiles.
// v2 (§5.6): setDefault, shell aliases (accounts/shellAlias.ts), MCP servers (accounts/mcp.ts); every Account carries
// `monogram` (recomputed on alias change) and `shellAlias` (from rc origins or an app install); update() of an alias also
// renames an app-added shell alias line. Activity: account_connected (login success / import), account_disconnected (forget/remove).
// A new account from beginLogin carries `needsNaming` until accounts.update(alias), confirmNaming or an import answers it (persisted).
// A session turn's `authentication_failed` marks the account `signInLost` (markSignInLost, persisted): every read then says needs_signin
// with its reason, whatever `auth status` derives (TF 1.6: it only checks locally), until a verified re-login or clearSignInLost.
// A Claude account's `signInEndsAt` (persisted) is the end date the CLI gives its claude.ai login (2.1.318+, TF 1.6): from `auth status`
// (refresh, import, sign-in) and from session results (noteSignInEnd). A source with no date keeps the last one; a new login drops it.
// Grok accounts (§2e) live in one in-memory list with the Claude ones but persist apart, in <userData>/grok-accounts.json: an older build
// rebuilds accounts.json from the fields it knows (normalizeAccount), which would turn a Grok home into a Claude profile and probe it with
// `claude`. Lookups by configDir name the provider too, since `null` is ~/.claude for one and ~/.grok for the other.
// A Grok account's home is checked by probeGrokAccount (grok/probe.ts: initialize + the _x.ai auth and billing calls, under the home's
// mutex), never by `claude`. Import runs it once, when the owner picks the stat-only scan candidate (grok design D15). Add Grok account is
// `grok login --device-auth` (GrokLoginRunner) in a new app-owned home `<newGrokAccountDirPrefix><slug>`; success = exit 0, auth.json on
// disk (stat) and a probe that finds the sign-in. removeAppOwned runs `grok logout` (GROK_HOME set) for an app-owned home only, then
// deletes it; an imported home is never logged out, deleted or written by MuxCode (§0 rule 4). The entry points (a new Grok sign-in, the
// scan candidate, import) need a grok resolved with a path to run (§5.3b); Grok accounts that exist always load.
// Copilot accounts persist apart too, in <userData>/copilot-accounts.json, for the same reason: an older build must not turn a Copilot
// home into a Claude profile. `null` is ~/.copilot, never ~/.claude or ~/.grok. A Copilot sign-in is `copilot login --device-code`
// (CopilotLoginRunner); success is the runner's exit 0. Nothing here probes Copilot, reads config.json, or runs `copilot logout`.
// Codex accounts persist apart too, in <userData>/codex-accounts.json, and `null` is ~/.codex. Unlike Copilot a home can be asked who it is
// (`account/read`, TF 13.3), so Codex follows the Grok rules: the injected `codexProbe` runs on import, after a sign-in and on refresh, and a
// sign-in only counts once it finds one. A sign-in is `codex login` (CodexLoginRunner: the browser, or a device code on request). Removal
// is an app-owned home only, with no `codex logout`. auth.json is only ever lstat'ed (codexAuthFileHeld); nothing here opens a home's files.

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type {
  Account, AccountFlags, AccountId, AccountIdentity, AccountOrigin, AccountStatus, AppSettings, AuthStatus, BinaryInfo, GitInstallInfo,
  McpServerInfo, RecentRepo, ScanCandidate, ScanResult, ShellAliasInfo, SignInLoss,
} from '@shared/models';
import type { LoginAttemptInfo, ShellAliasPreview } from '@shared/ipc';
import { ALIAS_RE, accountMonogram, signInLossLine } from '@shared/accounts';
import {
  runsOnDriver, CODEX_NO_CODE_TO_PASTE, CODEX_NO_DEFAULT, CODEX_SIGN_IN_UNAVAILABLE, COPILOT_NO_CODE_TO_PASTE, COPILOT_NO_DEFAULT, COPILOT_SIGN_IN_UNAVAILABLE,
  GROK_NO_CODE_TO_PASTE, GROK_NO_DEFAULT, GROK_SIGN_IN_UNAVAILABLE, PROVIDER_CAPS, providerOf, type AgentProvider,
} from '@shared/providers';
import { JsonStore } from '../store/jsonStore';
import { credentialsServiceName, type KeychainProbe } from '../claude/keychain';
import { commandsFromList, probeAccount, type ProbeResult } from '../claude/probe';
import { MAX_TIMER_MS } from '../claude/ClaudeProcess';
import { assertValidCodexHome, assertValidConfigDir, assertValidCopilotHome, assertValidGrokHome, buildChildEnv, homesOverlap } from '../env/childEnv';
import { isCodexSignInUrl, type CodexLoginRunner } from '../codex/CodexLoginRunner';
import { codexHomeKey, codexHomeMutex } from '../codex/homeMutex';
import { codexAuthFileHeld, codexHomeDir } from '../codex/paths';
import type { CodexProbeResult } from '../codex/probe';
import { isCopilotDeviceUrl, type CopilotLoginRunner } from '../copilot/CopilotLoginRunner';
import { copilotConfigFileHeld } from '../copilot/paths';
import { isGrokVerificationUrl, type GrokLoginRunner } from '../grok/GrokLoginRunner';
import { homeMutex, type HomeMutex } from '../grok/homeMutex';
import { GROK_AUTH_FILE } from '../grok/paths';
import { probeGrokAccount, type GrokProbeResult } from '../grok/probe';
import { runAuthStatus } from './authStatus';
import { parseGlobalConfig, readGlobalConfig, readProfileFlags, readTextOrNull } from './globalConfig';
import { deriveAccountStatus, mergeIdentity, scanSystem } from './scanner';
import { isValidEmailHint, type LoginRunner } from './LoginRunner';
import { listMcpServers } from './mcp';
import {
  accountKind, codexSlugForDir, colorForIndex, copilotSlugForDir, grokSlugForDir, planLabel, proposeAlias, proposeCodexAlias, proposeCopilotAlias,
  proposeGrokAlias, slugForDir,
} from './naming';
import { APP_ALIAS_MARKER, findAliasLines, installShellAlias, previewShellAlias, rcFileFor, renameShellAlias, shellKind } from './shellAlias';
import type { ActivityLog } from '../activity/ActivityLog';

/** On-disk shape of accounts.json (Claude accounts), grok-accounts.json (Grok, each `provider: 'grok'`), copilot-accounts.json and codex-accounts.json. */
export interface AccountsFile {
  version: 1;
  accounts: Account[];
}

export interface AccountPatch { alias?: string; color?: string; tierWeight?: number }

export interface BeginLoginOptions {
  alias?: string; emailHint?: string; sso?: boolean; reloginAccountId?: AccountId; provider?: 'grok' | 'copilot' | 'codex';
  /** Codex only: true is the device code, anything else the browser sign-in (TF 13.3: the device code needs a ChatGPT setting turned on). */
  codexDeviceCode?: boolean;
}

export interface AccountServiceOptions {
  store: JsonStore<AccountsFile>;                       // <userData>/accounts.json: Claude accounts only
  grokStore?: JsonStore<AccountsFile>;                  // <userData>/grok-accounts.json: Grok accounts only; default: beside `store`
  copilotStore?: JsonStore<AccountsFile>;               // <userData>/copilot-accounts.json: Copilot accounts only; default: beside `store`
  codexStore?: JsonStore<AccountsFile>;                 // <userData>/codex-accounts.json: Codex accounts only; default: beside `store`
  home: string;                                         // paths.homeDir()
  user: string;                                         // paths.osUser() (keychain account attribute)
  probeCwd: string;                                     // paths.probeDir()
  binary: () => BinaryInfo;
  baseEnv: () => Record<string, string | undefined>;    // captured login-shell env
  settings: () => AppSettings;                          // newAccountDirPrefix
  keychain: KeychainProbe;
  login: LoginRunner;
  openExternal: (url: string) => Promise<void>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;   // the settings store (accounts.setDefault)
  activity?: ActivityLog;
  gitInfo?: () => Promise<GitInstallInfo>;                                   // passed to scanSystem (ScanDeps.gitInfo)
  discoverRepos?: () => Promise<{ repos: RecentRepo[]; reposRoot?: string }>; // passed to scanSystem (ScanDeps.discoverRepos)
  // injectable for tests
  scan?: typeof scanSystem;
  runAuthStatus?: typeof runAuthStatus;
  probe?: typeof probeAccount;
  listMcpServers?: typeof listMcpServers;
  shellAliases?: { preview: typeof previewShellAlias; install: typeof installShellAlias; rename: typeof renameShellAlias };
  now?: () => number;
  newId?: () => string;
  // ---- Grok (§2e) ----
  /**
   * The grok CLI (§5.3b): `path: ''` when none was found (its `warning` says why), which keeps every Grok entry point that runs grok
   * closed (a new Grok sign-in, the scan candidate, import); undefined when none was resolved at all. Grok accounts that exist load either way.
   */
  grokBinary?: () => BinaryInfo | undefined;
  /** Runs `grok login --device-auth` (D16). Without it no Grok sign-in starts. */
  grokLogin?: GrokLoginRunner;
  grokProbe?: typeof probeGrokAccount;                  // injectable for tests (services adds the ProbeTracker)
  /** The per-home mutex the probe, `grok login` and `grok logout` share (D14); default the app's one. */
  homeMutex?: HomeMutex;
  /**
   * A Grok engine of this app runs or starts in the account's home (services: SessionManager.grokHomeBusy). `refresh` then runs no probe
   * (D14: every grok start rewrites the home's sign-in file, TF 10.3, and the engine reports the credits after each turn itself).
   */
  homeBusy?: (a: Account) => boolean;
  /**
   * Called with every Grok probe AccountService ran for an account (import, sign-in, refresh), after 'changed': services hands it to
   * UsageMonitor, which takes its weekly credits instead of starting another grok in the home seconds later (every start rotates
   * auth.json, TF 10.3).
   */
  onGrokProbe?: (accountId: AccountId, result: GrokProbeResult) => void;
  // ---- Copilot (§2e). No probe: a check only stamps lastCheckedAt, and a sign-in is the runner's exit 0. ----
  /** The copilot CLI: `path: ''` when none was found; undefined when none was resolved at all. Copilot accounts that exist load either way. */
  copilotBinary?: () => BinaryInfo | undefined;
  /** Runs `copilot login --device-code`. Without it no Copilot sign-in starts. Not Grok's runner, and not Grok's home mutex. */
  copilotLogin?: CopilotLoginRunner;
  // ---- Codex (§2e). Probed like Grok, through the injected `codexProbe`. ----
  /** The codex CLI: `path: ''` when none was found; undefined when none was resolved at all. Codex accounts that exist load either way. */
  codexBinary?: () => BinaryInfo | undefined;
  /** Runs `codex login`. Without it no Codex sign-in starts. */
  codexLogin?: CodexLoginRunner;
  /** Asks a home who it is (TF 13.3); AccountService runs it under the home's mutex. Without it every check reads as one that could not tell. */
  codexProbe?: (o: { binary: string; configDir: string | null; accountId?: string }) => Promise<CodexProbeResult>;
  /**
   * Called with the usage of every Codex probe AccountService ran for an account (import, sign-in, refresh), after 'changed': services
   * hands it to UsageMonitor, as onGrokProbe. A probe that read no usage is not reported.
   */
  onCodexProbe?: (accountId: AccountId, result: ProbeResult) => void;
}

/** `claude auth logout` gets this long (it POSTs a token revoke, TF 1.9). */
export const LOGOUT_TIMEOUT_MS = 30_000;

/** The file Grok accounts persist in, beside accounts.json (§5.6). An older build never opens it. */
export const GROK_ACCOUNTS_FILE = 'grok-accounts.json';
/** The file Copilot accounts persist in, beside accounts.json. An older build never opens it. */
export const COPILOT_ACCOUNTS_FILE = 'copilot-accounts.json';
/** The file Codex accounts persist in, beside accounts.json. An older build never opens it. */
export const CODEX_ACCOUNTS_FILE = 'codex-accounts.json';
/** Why a Grok account cannot be checked, signed in again or removed when no grok was resolved at all (`grokBinary` undefined). */
export const GROK_NOT_ENABLED = "There's no grok CLI to run";
/** Why a Copilot account cannot be signed in when no copilot was resolved at all (`copilotBinary` undefined). */
export const COPILOT_NOT_ENABLED = "There's no copilot CLI to run";
/** Why a Codex account cannot be checked or signed in when no codex was resolved at all (`codexBinary` undefined). */
export const CODEX_NOT_ENABLED = "There's no codex CLI to run";
/** The Grok sign-in has nothing to paste: the code is typed at xAI (ipc.ts submitLoginCode); @shared/providers' constant. */
export { GROK_NO_CODE_TO_PASTE };
/** The Copilot sign-in has nothing to paste: the code is typed at GitHub; @shared/providers' constant. */
export { COPILOT_NO_CODE_TO_PASTE };
/** The Codex sign-in has nothing to paste: the code is typed at OpenAI; @shared/providers' constant. */
export { CODEX_NO_CODE_TO_PASTE };

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const STATUSES: ReadonlySet<AccountStatus> = new Set<AccountStatus>(['ready', 'needs_signin', 'plaintext_credentials', 'subscription_overridden', 'duplicate', 'error']);
const FINAL_LOGIN_STATES: ReadonlySet<LoginAttemptInfo['state']> = new Set(['success', 'error', 'cancelled']);
const SIGN_IN_LOSSES: ReadonlySet<string> = new Set<SignInLoss>(['revoked', 'expired', 'failed']);

interface LoginContext {
  attemptId: string;
  /** 'grok': `grok login --device-auth`; 'copilot': `copilot login --device-code`; 'codex': `codex login`; absent: Claude's `auth login`. */
  provider?: 'grok' | 'copilot' | 'codex';
  configDir: string | null;
  alias?: string;
  emailHint?: string;
  reloginAccountId?: AccountId;
  createdDir: boolean;
  info: LoginAttemptInfo;
  completing?: Promise<void>;
  cleanup?: Promise<void>;
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Who an account is signed in as, for duplicate detection. Claude: `accountUuid|organizationUuid` (no prefix). Grok: `grok:principalId|teamId`
 * (the same two fields, TF 10.3). Copilot: `copilot:accountUuid|organizationUuid`. Codex: `codex:email|workspace`, as `account/read` names
 * no account id (TF 13.3). A prefix keeps one provider's identity from colliding with another's. No accountUuid (Codex: no email): undefined.
 */
function identityKey(a: Pick<Account, 'identity' | 'provider'>): string | undefined {
  const { identity } = a;
  if (providerOf(a) === 'codex') {
    const who = identity.accountUuid ?? identity.email?.toLowerCase();
    return who ? `codex:${who}|${identity.organizationUuid ?? identity.organizationName ?? ''}` : undefined;
  }
  if (!identity.accountUuid) return undefined;
  const key = `${identity.accountUuid}|${identity.organizationUuid ?? ''}`;
  const provider = providerOf(a);
  if (provider === 'grok') return `grok:${key}`;
  if (provider === 'copilot') return `copilot:${key}`;
  return key;
}

/** Claude 0, Grok 1, Copilot 2, Codex 3. A list with no Copilot or Codex account stays Claude then Grok, the same order as before them. */
function providerRank(a: Pick<Account, 'provider'>): number {
  const p = providerOf(a);
  return p === 'claude' ? 0 : p === 'grok' ? 1 : p === 'copilot' ? 2 : 3;
}

/** The same home of the same provider: an exact configDir AND the provider, since `null` is ~/.claude, ~/.grok, ~/.copilot or ~/.codex. */
function sameHome(a: Pick<Account, 'configDir' | 'provider'>, configDir: string | null, provider: AgentProvider): boolean {
  return a.configDir === configDir && providerOf(a) === provider;
}

/** Why a Grok re-login waits: a session's engine runs in the account's home (D14). */
export function grokHomeBusyText(alias: string, doing: string): string {
  return `A Grok session is running on ${alias}. Stop its Grok sessions first: ${alias} ${doing} only while none runs.`;
}

/** Why a Codex re-login waits: a session's engine runs in the account's home, and would stay on the old sign-in. */
export function codexHomeBusyText(alias: string, doing: string): string {
  return `A Codex session is running on ${alias}. Stop its Codex sessions first: ${alias} ${doing} only while none runs.`;
}

const HOME_NAME: Record<AgentProvider, string> = { claude: 'Claude Code', grok: 'Grok', copilot: 'Copilot', codex: 'Codex' };

/**
 * Two accounts of different providers named one folder. A Grok home against a Claude account, and the reverse, keep their original
 * sentences. Any pair that includes Copilot or Codex names both providers instead.
 */
function homeOverlapMessage(dir: string, provider: AgentProvider, otherAlias: string, other: AgentProvider): string {
  if (provider === 'grok' && other === 'claude') {
    return `${dir} is also ${otherAlias}'s Claude Code folder: a Grok home can't share a Claude account's folder`;
  }
  if (provider === 'claude' && other === 'grok') {
    return `${dir} is also ${otherAlias}'s Grok home: a Claude account can't share a Grok home's folder`;
  }
  const thisName = HOME_NAME[provider];
  const otherName = HOME_NAME[other];
  return `${dir} is also ${otherAlias}'s ${otherName} home: a ${thisName} account can't share a ${otherName} home's folder`;
}

/** A Grok account's flags: all false (no keychain item, no plaintext Claude credentials, no API key override, TF 10.3). */
const GROK_FLAGS: AccountFlags = Object.freeze({ plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false });
/** A Copilot account's flags: all false. Copilot has no Claude keychain item and MuxCode does not read config.json. */
const COPILOT_FLAGS: AccountFlags = Object.freeze({ plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false });
/** A Codex account's flags: all false. Codex has no Claude keychain item and MuxCode never opens auth.json. */
const CODEX_FLAGS: AccountFlags = Object.freeze({ plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false });

/** A probe run before its account existed (an import, a new sign-in), its snapshot given the new account's id. */
function stampedFor(r: GrokProbeResult, accountId: AccountId): GrokProbeResult {
  return r.snapshot ? { ...r, snapshot: { ...r.snapshot, accountId } } : r;
}

/** A probe result that came from probeGrokAccount (UsageMonitor hands applyProbeResult whatever its probe returned). */
const isGrokProbe = (r: ProbeResult): r is GrokProbeResult => (r as Partial<GrokProbeResult>).provider === 'grok';

/** A Codex plan's badge: Claude's words where they are the same plan, else `planType` with a capital (`plus` -> `Plus`, TF 13.3). */
function codexPlanLabel(identity: AccountIdentity): string | undefined {
  const type = identity.subscriptionType?.trim();
  return planLabel(identity) ?? (type ? `${type[0]!.toUpperCase()}${type.slice(1)}` : undefined);
}

/** `Claude Max` / `claude_max` / `max` -> `max` (auth status and initialize spell the subscription differently). */
function normalizeSubscription(s: string | undefined): string | undefined {
  return s?.toLowerCase().replace(/^claude[ _]/, '').trim() || undefined;
}

function sameOrigin(a: AccountOrigin, b: AccountOrigin): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'shellAlias' && b.kind === 'shellAlias') return a.aliasName === b.aliasName && a.file === b.file && a.line === b.line;
  return true;
}

/** Repairs an accounts.json entry (older or hand-edited files); undefined when it cannot be an account. */
function normalizeAccount(raw: unknown, index: number, now: number): Account | undefined {
  if (!isObject(raw) || typeof raw.id !== 'string' || raw.id === '' || typeof raw.alias !== 'string') return undefined;
  if (raw.configDir !== null && typeof raw.configDir !== 'string') return undefined;
  const flags = isObject(raw.flags) ? raw.flags : {};
  const identity: AccountIdentity = {};
  if (isObject(raw.identity)) {
    for (const [k, v] of Object.entries(raw.identity)) if (typeof v === 'string') (identity as Record<string, string>)[k] = v;
  }
  const a: Account = {
    id: raw.id,
    alias: raw.alias,
    color: typeof raw.color === 'string' && HEX_COLOR_RE.test(raw.color) ? raw.color : colorForIndex(index),
    configDir: raw.configDir as string | null,
    origins: Array.isArray(raw.origins) ? (raw.origins.filter((o) => isObject(o) && typeof o.kind === 'string') as AccountOrigin[]) : [],
    appOwned: raw.appOwned === true,
    identity,
    kind: raw.kind === 'personal' || raw.kind === 'organization' || raw.kind === 'unknown' ? raw.kind : accountKind(identity),
    status: typeof raw.status === 'string' && STATUSES.has(raw.status as AccountStatus) ? (raw.status as AccountStatus) : 'error',
    flags: {
      plaintextCredentials: flags.plaintextCredentials === true, apiKeyOverride: flags.apiKeyOverride === true,
      policyLimits: flags.policyLimits === true, keychainItem: flags.keychainItem === true,
    },
    tierWeight: typeof raw.tierWeight === 'number' && Number.isFinite(raw.tierWeight) && raw.tierWeight >= 0 ? raw.tierWeight : 1,
    addedAt: typeof raw.addedAt === 'number' && Number.isFinite(raw.addedAt) ? raw.addedAt : now,
    monogram: accountMonogram(raw.alias),
  };
  if (typeof raw.planLabel === 'string') a.planLabel = raw.planLabel;
  if (typeof raw.statusDetail === 'string') a.statusDetail = raw.statusDetail;
  if (Array.isArray(raw.models)) a.models = raw.models.filter((m) => isObject(m) && typeof m.value === 'string') as Account['models'];
  if (typeof raw.modelsCliVersion === 'string' && raw.modelsCliVersion) a.modelsCliVersion = raw.modelsCliVersion;
  const commands = commandsFromList(raw.slashCommands);
  if (commands) a.slashCommands = commands;
  if (typeof raw.lastCheckedAt === 'number' && Number.isFinite(raw.lastCheckedAt)) a.lastCheckedAt = raw.lastCheckedAt;
  if (Array.isArray(raw.mcpServers)) {
    a.mcpServers = raw.mcpServers.filter((m) => isObject(m) && typeof m.name === 'string').map((m) => ({ name: m.name, source: m.source })) as McpServerInfo[];
  }
  const sa = raw.shellAlias;
  if (isObject(sa) && typeof sa.name === 'string' && typeof sa.file === 'string' && typeof sa.line === 'number') {
    a.shellAlias = { name: sa.name, file: sa.file, line: sa.line, installedByApp: sa.installedByApp === true };
  }
  if (raw.needsNaming === true) a.needsNaming = true;
  // A lost sign-in survives a restart (§5.6). A reason this build does not know is still a lost sign-in: a plain failure.
  const lost = raw.signInLost;
  if (isObject(lost)) {
    a.signInLost = {
      reason: typeof lost.reason === 'string' && SIGN_IN_LOSSES.has(lost.reason) ? (lost.reason as SignInLoss) : 'failed',
      at: typeof lost.at === 'number' && Number.isFinite(lost.at) ? lost.at : now,
    };
  }
  if (typeof raw.signInEndsAt === 'number' && Number.isFinite(raw.signInEndsAt)) a.signInEndsAt = raw.signInEndsAt;
  return a;
}

/**
 * The end date an `auth status` that found the profile signed in gave its claude.ai login (2.1.318+, TF 1.6), onto the account. A null
 * or missing date (an older CLI, an API key, a login it cannot date) is unknown and keeps the last one (§5.6).
 */
function applySignInEnd(a: Account, s: AuthStatus | undefined): void {
  if (s?.loggedIn && typeof s.loginExpiresAt === 'number' && Number.isFinite(s.loginExpiresAt)) a.signInEndsAt = s.loginExpiresAt;
}

/** A grok-accounts.json entry: normalizeAccount, then `provider: 'grok'` whatever the entry said (the file is the provider). */
function normalizeGrokAccount(raw: unknown, index: number, now: number): Account | undefined {
  const a = normalizeAccount(raw, index, now);
  if (a) a.provider = 'grok';
  return a;
}

/** A copilot-accounts.json entry: normalizeAccount, then `provider: 'copilot'` whatever the entry said (the file is the provider). */
function normalizeCopilotAccount(raw: unknown, index: number, now: number): Account | undefined {
  const a = normalizeAccount(raw, index, now);
  if (a) a.provider = 'copilot';
  return a;
}

/** A codex-accounts.json entry: normalizeAccount, then `provider: 'codex'` whatever the entry said (the file is the provider). */
function normalizeCodexAccount(raw: unknown, index: number, now: number): Account | undefined {
  const a = normalizeAccount(raw, index, now);
  if (a) a.provider = 'codex';
  return a;
}

/**
 * What every read of an account returns: a copy, with a lost sign-in shown over the status a refresh derived (§5.6). `error` (an invalid
 * dir, a re-login as someone else) keeps its own wording; accounts.json keeps the derived status, so clearing the mark restores it.
 */
function view(a: Account): Account {
  const out = structuredClone(a);
  if (out.signInLost && out.status !== 'error') {
    out.status = 'needs_signin';
    out.statusDetail = signInLossLine(out);
  }
  return out;
}

export class AccountService extends EventEmitter {
  // emits 'changed' (Account[])            -> MuxEvent accounts.changed
  // emits 'login'   (LoginAttemptInfo)     -> MuxEvent login.changed
  private readonly o: AccountServiceOptions;
  private readonly grokStore: JsonStore<AccountsFile>;
  private readonly copilotStore: JsonStore<AccountsFile>;
  private readonly codexStore: JsonStore<AccountsFile>;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly logins = new Map<string, LoginContext>();
  private lastScan?: ScanResult;
  /** Every account, Claude then Grok then Copilot then Codex (`add` keeps that order). Persisted partitioned by provider (`persist`). */
  private all: Account[] = [];
  /** grok-accounts.json as last loaded or handed to its store: the file is written only when the Grok accounts really changed. */
  private grokJson = JSON.stringify({ version: 1, accounts: [] });
  /** copilot-accounts.json as last loaded or handed to its store: written only when the Copilot accounts really changed. */
  private copilotJson = JSON.stringify({ version: 1, accounts: [] });
  /** codex-accounts.json as last loaded or handed to its store: written only when the Codex accounts really changed. */
  private codexJson = JSON.stringify({ version: 1, accounts: [] });
  /**
   * Hand-edited accounts.json entries `load` moved to grok-accounts.json while that file could not be written: accounts.json keeps them,
   * raw, until a write of grok-accounts.json succeeds (`confirmMoves`), so an account is always in at least one file on disk.
   */
  private pendingMoves: unknown[] = [];
  /** The same for `provider: 'copilot'` entries moved to copilot-accounts.json (`confirmCopilotMoves`). Not mixed into `pendingMoves`. */
  private pendingCopilotMoves: unknown[] = [];
  /** The same for `provider: 'codex'` entries moved to codex-accounts.json (`confirmCodexMoves`). */
  private pendingCodexMoves: unknown[] = [];

  constructor(o: AccountServiceOptions) {
    super();
    this.o = o;
    this.grokStore = o.grokStore ?? new JsonStore<AccountsFile>({
      path: path.join(path.dirname(o.store.path), GROK_ACCOUNTS_FILE), defaults: () => ({ version: 1, accounts: [] }),
    });
    this.copilotStore = o.copilotStore ?? new JsonStore<AccountsFile>({
      path: path.join(path.dirname(o.store.path), COPILOT_ACCOUNTS_FILE), defaults: () => ({ version: 1, accounts: [] }),
    });
    this.codexStore = o.codexStore ?? new JsonStore<AccountsFile>({
      path: path.join(path.dirname(o.store.path), CODEX_ACCOUNTS_FILE), defaults: () => ({ version: 1, accounts: [] }),
    });
    this.now = o.now ?? Date.now;
    this.newId = o.newId ?? randomUUID;
    o.login.on('changed', (info: LoginAttemptInfo) => this.onLoginChanged(info));
    o.grokLogin?.on('changed', (info: LoginAttemptInfo) => this.onLoginChanged(info));
    o.copilotLogin?.on('changed', (info: LoginAttemptInfo) => this.onLoginChanged(info));
    o.codexLogin?.on('changed', (info: LoginAttemptInfo) => this.onLoginChanged(info));
  }

  private get accounts(): Account[] {
    return this.all;
  }

  /** Adds a new account at the end of its provider's part: Claude, then Grok, then Copilot, then Codex. */
  private add(a: Account): void {
    const rank = providerRank(a);
    const at = this.all.findIndex((x) => providerRank(x) > rank);
    if (at === -1) this.all.push(a);
    else this.all.splice(at, 0, a);
  }

  /**
   * Hands each file its own accounts: accounts.json gets the Claude ones exactly as before (so its bytes are what an older build wrote
   * and reads back), plus raw entries still waiting on grok-accounts.json, copilot-accounts.json or codex-accounts.json. Each of those
   * files is written only when its accounts changed — a Claude-only install never gets any of them. Until a file is on disk, accounts.json
   * keeps the raw entries `load` moved toward it.
   */
  private persist(): void {
    const grok: AccountsFile = { version: 1, accounts: this.all.filter((a) => providerOf(a) === 'grok') };
    const copilot: AccountsFile = { version: 1, accounts: this.all.filter((a) => providerOf(a) === 'copilot') };
    const codex: AccountsFile = { version: 1, accounts: this.all.filter((a) => providerOf(a) === 'codex') };
    if (this.pendingMoves.length > 0) {
      // A moved account forgotten since is not kept: the next load would bring it back.
      const ids = new Set(grok.accounts.map((a) => a.id));
      this.pendingMoves = this.pendingMoves.filter((e) => isObject(e) && ids.has(e.id as string));
    }
    if (this.pendingCopilotMoves.length > 0) {
      const ids = new Set(copilot.accounts.map((a) => a.id));
      this.pendingCopilotMoves = this.pendingCopilotMoves.filter((e) => isObject(e) && ids.has(e.id as string));
    }
    if (this.pendingCodexMoves.length > 0) {
      const ids = new Set(codex.accounts.map((a) => a.id));
      this.pendingCodexMoves = this.pendingCodexMoves.filter((e) => isObject(e) && ids.has(e.id as string));
    }
    this.o.store.set({
      version: 1,
      accounts: [
        ...this.all.filter((a) => providerOf(a) === 'claude'), ...this.pendingMoves as Account[], ...this.pendingCopilotMoves as Account[],
        ...this.pendingCodexMoves as Account[],
      ],
    });
    const json = JSON.stringify(grok);
    if (json !== this.grokJson) {
      this.grokJson = json;
      this.grokStore.set(grok);
    } else if (this.grokStore.isDirty) {
      // A failed write leaves the store dirty with no save scheduled (JsonStore.flush): retry it with this change, as accounts.json is.
      this.grokStore.scheduleSave();
    }
    const copilotJson = JSON.stringify(copilot);
    if (copilotJson !== this.copilotJson) {
      this.copilotJson = copilotJson;
      this.copilotStore.set(copilot);
    } else if (this.copilotStore.isDirty) {
      this.copilotStore.scheduleSave();
    }
    const codexJson = JSON.stringify(codex);
    if (codexJson !== this.codexJson) {
      this.codexJson = codexJson;
      this.codexStore.set(codex);
    } else if (this.codexStore.isDirty) {
      this.codexStore.scheduleSave();
    }
    if (this.pendingMoves.length > 0) void this.confirmMoves();
    if (this.pendingCopilotMoves.length > 0) void this.confirmCopilotMoves();
    if (this.pendingCodexMoves.length > 0) void this.confirmCodexMoves();
  }

  /** Writes grok-accounts.json now; once it is on disk, accounts.json is rewritten without the entries `load` moved there. */
  private async confirmMoves(): Promise<void> {
    if (!(await this.grokStore.flush().then(() => true, () => false)) || this.pendingMoves.length === 0) return;
    this.pendingMoves = [];
    this.persist();
  }

  /** Writes copilot-accounts.json now; once it is on disk, accounts.json is rewritten without the entries `load` moved there. */
  private async confirmCopilotMoves(): Promise<void> {
    if (!(await this.copilotStore.flush().then(() => true, () => false)) || this.pendingCopilotMoves.length === 0) return;
    this.pendingCopilotMoves = [];
    this.persist();
  }

  /** Writes codex-accounts.json now; once it is on disk, accounts.json is rewritten without the entries `load` moved there. */
  private async confirmCodexMoves(): Promise<void> {
    if (!(await this.codexStore.flush().then(() => true, () => false)) || this.pendingCodexMoves.length === 0) return;
    this.pendingCodexMoves = [];
    this.persist();
  }

  /** Refuses a Grok, Copilot or Codex account on a path that runs `claude` or reads a Claude profile and has no branch for it (shell aliases). */
  private claudeOnly(a: Account, what: string): void {
    if (providerOf(a) === 'grok') throw new Error(`${a.alias} is a Grok account, and this build can't ${what} a Grok account yet`);
    if (providerOf(a) === 'copilot') throw new Error(`${a.alias} is a Copilot account, and this build can't ${what} a Copilot account yet`);
    if (providerOf(a) === 'codex') throw new Error(`${a.alias} is a Codex account, and this build can't ${what} a Codex account yet`);
  }

  private get home(): string {
    return this.o.home.length > 1 ? this.o.home.replace(/\/+$/, '') : this.o.home;
  }

  private changed(): void {
    this.persist();
    this.emit('changed', this.list());
  }

  private find(id: AccountId): Account {
    const a = this.accounts.find((x) => x.id === id);
    if (!a) throw new Error(`Unknown account ${id}`);
    return a;
  }

  /**
   * Loads accounts.json, grok-accounts.json, copilot-accounts.json and codex-accounts.json into one list. Call once before anything else.
   * Claude entries go through normalizeAccount exactly as before; the others get their provider from the file they are in. An accounts.json
   * entry that says `provider: 'grok'`, `'copilot'` or `'codex'` (hand-edited) is moved to that provider's file. A repeated id keeps its
   * first entry: Claude, then Grok, then Copilot, then Codex.
   */
  async load(): Promise<void> {
    const [raw, grokRaw, copilotRaw, codexRaw] = (await Promise.all([
      this.o.store.load(), this.grokStore.load(), this.copilotStore.load(), this.codexStore.load(),
    ])) as unknown[];
    const entries = (file: unknown): unknown[] => (isObject(file) && Array.isArray(file.accounts) ? file.accounts : []);
    const now = this.now();
    const seen = new Set<string>();
    const accounts: Account[] = [];
    const moved: unknown[] = [];
    const movedCopilot: unknown[] = [];
    const movedCodex: unknown[] = [];
    for (const entry of entries(raw)) {
      if (isObject(entry) && entry.provider === 'grok') {
        moved.push(entry);
        continue;
      }
      if (isObject(entry) && entry.provider === 'copilot') {
        movedCopilot.push(entry);
        continue;
      }
      if (isObject(entry) && entry.provider === 'codex') {
        movedCodex.push(entry);
        continue;
      }
      const a = normalizeAccount(entry, accounts.length, now);
      if (!a || seen.has(a.id)) continue;
      seen.add(a.id);
      accounts.push(a);
    }
    const grok: Account[] = [];
    for (const entry of [...entries(grokRaw), ...moved]) {
      const a = normalizeGrokAccount(entry, accounts.length + grok.length, now);
      if (!a || seen.has(a.id)) continue;
      seen.add(a.id);
      grok.push(a);
    }
    const copilot: Account[] = [];
    for (const entry of [...entries(copilotRaw), ...movedCopilot]) {
      const a = normalizeCopilotAccount(entry, accounts.length + grok.length + copilot.length, now);
      if (!a || seen.has(a.id)) continue;
      seen.add(a.id);
      copilot.push(a);
    }
    const codex: Account[] = [];
    for (const entry of [...entries(codexRaw), ...movedCodex]) {
      const a = normalizeCodexAccount(entry, accounts.length + grok.length + copilot.length + codex.length, now);
      if (!a || seen.has(a.id)) continue;
      seen.add(a.id);
      codex.push(a);
    }
    this.all = [...accounts, ...grok, ...copilot, ...codex];
    const nextGrok: AccountsFile = { version: 1, accounts: grok };
    this.grokJson = JSON.stringify(nextGrok);
    // A missing grok-accounts.json loads as its default, which equals an empty list: nothing is written for a Claude-only install.
    if (this.grokJson !== JSON.stringify(grokRaw)) this.grokStore.set(nextGrok);
    const nextCopilot: AccountsFile = { version: 1, accounts: copilot };
    this.copilotJson = JSON.stringify(nextCopilot);
    // The same rule: a missing copilot-accounts.json is not created until a Copilot account exists.
    if (this.copilotJson !== JSON.stringify(copilotRaw)) this.copilotStore.set(nextCopilot);
    const nextCodex: AccountsFile = { version: 1, accounts: codex };
    this.codexJson = JSON.stringify(nextCodex);
    // And for codex-accounts.json.
    if (this.codexJson !== JSON.stringify(codexRaw)) this.codexStore.set(nextCodex);
    // A moved entry must be on disk in its new file before accounts.json is rewritten without it. If the write fails, accounts.json keeps
    // it (pendingMoves / pendingCopilotMoves / pendingCodexMoves) through every later persist, until a retry of that file succeeds.
    const grokHeld = moved.length > 0 && !(await this.grokStore.flush().then(() => true, () => false));
    if (grokHeld) this.pendingMoves = moved;
    const copilotHeld = movedCopilot.length > 0 && !(await this.copilotStore.flush().then(() => true, () => false));
    if (copilotHeld) this.pendingCopilotMoves = movedCopilot;
    const codexHeld = movedCodex.length > 0 && !(await this.codexStore.flush().then(() => true, () => false));
    if (codexHeld) this.pendingCodexMoves = movedCodex;
    if (grokHeld || copilotHeld || codexHeld) return;
    const next: AccountsFile = { version: 1, accounts };
    if (JSON.stringify(next) !== JSON.stringify(raw)) this.o.store.set(next);
  }

  /** Every account: the Claude ones first, then the Grok ones, then the Copilot ones, then the Codex ones. */
  list(): Account[] {
    return this.accounts.map(view);
  }

  get(id: AccountId): Account | undefined {
    const a = this.accounts.find((x) => x.id === id);
    return a ? view(a) : undefined;
  }

  /** Exact byte-for-byte configDir match of that provider's accounts; null = the provider's default home (~/.claude, ~/.grok, ~/.copilot, ~/.codex). */
  findByConfigDir(configDir: string | null, provider: AgentProvider = 'claude'): Account | undefined {
    const a = this.accounts.find((x) => sameHome(x, configDir, provider));
    return a ? view(a) : undefined;
  }

  // ---- setup ----

  /** setup.scan: runs scanSystem with the current accounts; remembers the result for importCandidates. */
  async scan(): Promise<ScanResult> {
    const scan = this.o.scan ?? scanSystem;
    const grokBinary = this.o.grokBinary?.();
    const copilotBinary = this.o.copilotBinary?.();
    const codexBinary = this.o.codexBinary?.();
    const result = await scan({
      home: this.home, binary: this.o.binary(), baseEnv: this.o.baseEnv(), keychain: this.o.keychain, user: this.o.user,
      probeCwd: this.o.probeCwd, existingAccounts: this.list(), runAuthStatus: this.o.runAuthStatus, gitInfo: this.o.gitInfo,
      discoverRepos: this.o.discoverRepos,
      // D15: the stat-only Grok candidates only with a grok found, as importing one runs it (a candidate with no grok to run would fail
      // the whole selection); nothing runs grok during a scan. The CLI row says what is missing.
      ...(grokBinary?.path ? { grok: true } : {}),
      // Copilot candidates only with a copilot found. The scan itself only lstats the home directory; nothing runs copilot.
      ...(copilotBinary?.path ? { copilot: true } : {}),
      // Codex candidates only with a codex found, as importing one runs it. The scan itself only lstats the home; nothing runs codex.
      ...(codexBinary?.path ? { codex: true } : {}),
    });
    if (grokBinary) result.grokBinary = grokBinary;
    if (copilotBinary) result.copilotBinary = copilotBinary;
    if (codexBinary) result.codexBinary = codexBinary;
    this.lastScan = result;
    return result;
  }

  /**
   * setup.importCandidates: creates accounts from the last scan's candidates (by key). Already-imported keys are updated, not duplicated.
   * The whole selection is validated first (known keys, ALIAS_RE, unique aliases, runnable config dirs); resolves with every account.
   */
  async importCandidates(selection: { key: string; alias: string; color?: string }[]): Promise<Account[]> {
    const scan = this.lastScan;
    if (!scan) throw new Error('Run the setup scan before importing accounts');
    if (!Array.isArray(selection)) throw new Error('Selection must be a list');
    const seenKeys = new Set<string>();
    const finalAliases = new Map<string, string>(this.accounts.map((a) => [a.id, a.alias]));
    const newAliases: string[] = [];
    const plan = selection.map((s) => {
      const c = scan.candidates.find((k) => k.key === s?.key);
      if (!c) throw new Error(`Unknown scan candidate ${JSON.stringify(s?.key)}`);
      if (seenKeys.has(c.key)) throw new Error(`Candidate ${c.key} is selected twice`);
      seenKeys.add(c.key);
      if (typeof s.alias !== 'string' || !ALIAS_RE.test(s.alias)) throw new Error(`Alias ${JSON.stringify(s.alias)} must be 1–32 lowercase letters, digits or '-'`);
      if (s.color !== undefined && !HEX_COLOR_RE.test(s.color)) throw new Error(`Colour ${JSON.stringify(s.color)} must be #RRGGBB`);
      if (providerOf(c) === 'grok') {
        // Only a scan that found a grok offers the candidate; import runs grok there (D15), so it needs one to run.
        this.grokBinaryPath('import a Grok account');
        if (c.configDir !== null) assertValidGrokHome(c.configDir, this.home);
      } else if (providerOf(c) === 'codex') {
        // The same: import asks the home who it is, which runs codex there.
        this.codexBinaryPath('import a Codex account');
        if (c.configDir !== null) assertValidCodexHome(c.configDir, this.home);
      } else if (c.configDir !== null) {
        if (providerOf(c) === 'copilot') assertValidCopilotHome(c.configDir, this.home);
        else assertValidConfigDir(c.configDir, this.home);
      }
      const existing = this.accounts.find((a) => sameHome(a, c.configDir, providerOf(c)));
      if (existing) finalAliases.set(existing.id, s.alias);
      else newAliases.push(s.alias);
      return { s, c, existing };
    });
    const all = [...finalAliases.values(), ...newAliases];
    const dup = all.find((alias, i) => all.indexOf(alias) !== i);
    if (dup !== undefined) throw new Error(`Alias ${dup} is already used by another account`);
    // Two providers never share a folder (§5.2): grok would write its home tree into a Claude profile the app did not create (§0 rule 4,
    // TF 10.2), and two accounts would name one directory. Checked against the accounts and the rest of this import, before anything runs.
    for (const { c } of plan) {
      const provider = providerOf(c);
      const dir = this.homeDirOf(provider, c.configDir);
      const clash = this.accounts.find((a) => providerOf(a) !== provider && homesOverlap(dir, this.homeDirOf(providerOf(a), a.configDir)))
        ?? plan.find((x) => providerOf(x.c) !== provider && homesOverlap(dir, this.homeDirOf(providerOf(x.c), x.c.configDir)));
      if (clash) {
        const other = 'c' in clash ? { alias: clash.s.alias, provider: providerOf(clash.c) } : { alias: clash.alias, provider: providerOf(clash) };
        throw new Error(homeOverlapMessage(dir, provider, other.alias, other.provider));
      }
    }

    const shell = this.o.baseEnv().SHELL;
    const probed: { account: Account; result?: GrokProbeResult }[] = [];
    const codexProbed: { account: Account; result?: CodexProbeResult }[] = [];
    for (const { s, c, existing } of plan) {
      if (providerOf(c) === 'grok') {
        probed.push(await this.importGrok(c, s, existing));
        continue;
      }
      if (providerOf(c) === 'copilot') {
        await this.importCopilot(c, s, existing, scan.scannedAt);
        continue;
      }
      if (providerOf(c) === 'codex') {
        codexProbed.push(await this.importCodex(c, s, existing));
        continue;
      }
      if (existing) {
        await this.applyAlias(existing, s.alias);
        delete existing.needsNaming;   // the import card showed and submitted this alias
        if (s.color !== undefined) existing.color = s.color;
        this.applyCandidate(existing, c, scan.scannedAt);
        existing.shellAlias ??= await this.shellAliasFromOrigins(c.origins, shell);
        if (existing.shellAlias === undefined) delete existing.shellAlias;
        continue;
      }
      const account: Account = {
        id: this.newId(), alias: s.alias, color: s.color ?? colorForIndex(this.accounts.length), configDir: c.configDir,
        origins: c.origins.map((o) => ({ ...o })), appOwned: false, identity: {}, kind: 'unknown', status: 'error',
        flags: { ...c.flags }, tierWeight: 1, addedAt: this.now(), monogram: accountMonogram(s.alias),
      };
      this.applyCandidate(account, c, scan.scannedAt);
      const shellAlias = await this.shellAliasFromOrigins(c.origins, shell);
      if (shellAlias) account.shellAlias = shellAlias;
      this.add(account);
      this.o.activity?.add({ kind: 'account_connected', text: `Connected ${account.alias}`, accountId: account.id });
    }
    this.recomputeDuplicates();
    this.changed();
    for (const { account, result } of probed) if (result) this.reportGrokProbe(account.id, result);
    for (const { account, result } of codexProbed) if (result) this.reportCodexProbe(account.id, result);
    return this.list();
  }

  /** The folder an account's home is: its configDir, else the provider's default (`<home>/.claude`, `.grok`, `.copilot`, `.codex`). */
  private homeDirOf(provider: AgentProvider, configDir: string | null): string {
    if (provider === 'codex') return codexHomeDir(configDir, this.home);
    const name = provider === 'grok' ? '.grok' : provider === 'copilot' ? '.copilot' : '.claude';
    return configDir ?? path.join(this.home, name);
  }

  /**
   * One Grok candidate of an import (D15): grok runs in the home for the first time now, once, under its mutex (probeGrokAccount), and the
   * account takes what it found — a home that turns out signed out or unreadable is imported with that status. Never logged out or
   * deleted later (`appOwned: false`, §0 rule 4). An account already imported whose home a live engine of this app holds is not probed
   * (D14, as `refresh`): only its alias, colour and origins change, and its check waits for its next refresh (no `result`).
   */
  private async importGrok(c: ScanCandidate, s: { alias: string; color?: string }, existing: Account | undefined): Promise<{ account: Account; result?: GrokProbeResult }> {
    if (existing) {
      // No await between this check and the probe, which queues on the home's mutex at once (refreshGrok).
      const result = this.homeBusy(existing) ? undefined : await this.runGrokProbe(c.configDir, existing.id);
      await this.applyAlias(existing, s.alias);
      delete existing.needsNaming;
      if (s.color !== undefined) existing.color = s.color;
      for (const o of c.origins) if (!existing.origins.some((x) => sameOrigin(x, o))) existing.origins.push({ ...o });
      if (result) this.applyGrokProbe(existing, result, true);
      return { account: existing, ...(result ? { result } : {}) };
    }
    const result = await this.runGrokProbe(c.configDir);
    const account: Account = {
      id: this.newId(), alias: s.alias, color: s.color ?? colorForIndex(this.accounts.length), configDir: c.configDir,
      origins: c.origins.map((o) => ({ ...o })), appOwned: false, identity: {}, kind: 'unknown', status: 'error', flags: { ...GROK_FLAGS },
      tierWeight: 1, addedAt: this.now(), monogram: accountMonogram(s.alias), provider: 'grok',
    };
    this.applyGrokProbe(account, result, true);
    this.add(account);
    this.o.activity?.add({ kind: 'account_connected', text: `Connected ${account.alias}`, accountId: account.id });
    return { account, result: stampedFor(result, account.id) };
  }

  /**
   * One Copilot candidate of an import: the directory is the account. No probe, no config.json read, no shell alias copied from the
   * candidate. `appOwned` stays false (an imported home is never deleted). Status is the candidate's (ready when the directory exists).
   */
  private async importCopilot(c: ScanCandidate, s: { alias: string; color?: string }, existing: Account | undefined, checkedAt: number): Promise<void> {
    const status = c.status === 'duplicate' ? 'ready' : c.status;
    if (existing) {
      await this.applyAlias(existing, s.alias);
      delete existing.needsNaming;
      if (s.color !== undefined) existing.color = s.color;
      for (const o of c.origins) if (!existing.origins.some((x) => sameOrigin(x, o))) existing.origins.push({ ...o });
      existing.flags = { ...COPILOT_FLAGS };
      existing.status = status;
      if (status !== 'ready' && c.warnings[0]) existing.statusDetail = c.warnings[0];
      else delete existing.statusDetail;
      existing.lastCheckedAt = checkedAt;
      return;
    }
    const account: Account = {
      id: this.newId(), alias: s.alias, color: s.color ?? colorForIndex(this.accounts.length), configDir: c.configDir,
      origins: c.origins.map((o) => ({ ...o })), appOwned: false, identity: {}, kind: 'unknown', status, flags: { ...COPILOT_FLAGS },
      tierWeight: 1, addedAt: this.now(), monogram: accountMonogram(s.alias), provider: 'copilot', lastCheckedAt: checkedAt,
    };
    if (status !== 'ready' && c.warnings[0]) account.statusDetail = c.warnings[0];
    this.add(account);
    this.o.activity?.add({ kind: 'account_connected', text: `Connected ${account.alias}`, accountId: account.id });
  }

  /**
   * One Codex candidate of an import, as importGrok: codex runs in the home now, once (codexProbe), and the account takes what it found. Never
   * deleted later (`appOwned: false`, §0 rule 4). An account already imported whose home a live engine of this app holds is not probed.
   */
  private async importCodex(c: ScanCandidate, s: { alias: string; color?: string }, existing: Account | undefined): Promise<{ account: Account; result?: CodexProbeResult }> {
    if (existing) {
      const result = this.homeBusy(existing) ? undefined : await this.runCodexProbe(c.configDir, existing.id);
      await this.applyAlias(existing, s.alias);
      delete existing.needsNaming;
      if (s.color !== undefined) existing.color = s.color;
      for (const o of c.origins) if (!existing.origins.some((x) => sameOrigin(x, o))) existing.origins.push({ ...o });
      if (result) this.applyCodexProbe(existing, result, true);
      return { account: existing, ...(result ? { result } : {}) };
    }
    const result = await this.runCodexProbe(c.configDir);
    const account: Account = {
      id: this.newId(), alias: s.alias, color: s.color ?? colorForIndex(this.accounts.length), configDir: c.configDir,
      origins: c.origins.map((o) => ({ ...o })), appOwned: false, identity: {}, kind: 'unknown', status: 'error', flags: { ...CODEX_FLAGS },
      tierWeight: 1, addedAt: this.now(), monogram: accountMonogram(s.alias), provider: 'codex',
    };
    this.applyCodexProbe(account, result, true);
    this.add(account);
    this.o.activity?.add({ kind: 'account_connected', text: `Connected ${account.alias}`, accountId: account.id });
    return { account, result };
  }

  private applyCandidate(a: Account, c: ScanCandidate, checkedAt: number): void {
    const before = a.identity.accountUuid;
    if (c.identity.accountUuid || c.identity.email || !a.identity.accountUuid) a.identity = { ...c.identity };
    if (before && a.identity.accountUuid && before !== a.identity.accountUuid) delete a.signInEndsAt;   // another login: not its date
    applySignInEnd(a, c.authStatus);
    for (const o of c.origins) if (!a.origins.some((x) => sameOrigin(x, o))) a.origins.push({ ...o });
    a.flags = { ...c.flags };
    a.kind = c.kind;
    const plan = c.planLabel ?? planLabel(a.identity);
    if (plan !== undefined) a.planLabel = plan;
    else delete a.planLabel;
    a.status = c.status === 'duplicate' ? 'ready' : c.status;   // duplicates are recomputed against the imported accounts
    const detail = c.status !== 'ready' && c.status !== 'duplicate' ? c.warnings[0] : undefined;
    if (detail) a.statusDetail = detail;
    else delete a.statusDetail;
    a.lastCheckedAt = checkedAt;
  }

  /** ShellAliasInfo for the first alias origin (the $SHELL's rc file preferred); installedByApp when that line carries the marker. */
  private async shellAliasFromOrigins(origins: AccountOrigin[], shell: string | undefined): Promise<ShellAliasInfo | undefined> {
    const aliases = origins.filter((o): o is Extract<AccountOrigin, { kind: 'shellAlias' }> => o.kind === 'shellAlias');
    if (aliases.length === 0) return undefined;
    const preferred = rcFileFor(shellKind(shell), this.home);
    const origin = aliases.find((o) => o.file === preferred) ?? aliases[0];
    const content = await readTextOrNull(origin.file);
    const line = content?.split('\n')[origin.line - 1] ?? '';
    const installedByApp = findAliasLines(line, origin.aliasName).length > 0 && line.trimEnd().endsWith(APP_ALIAS_MARKER);
    return { name: origin.aliasName, file: origin.file, line: origin.line, installedByApp };
  }

  // ---- accounts ----

  private assertAliasFree(alias: string, exceptId?: AccountId): void {
    if (typeof alias !== 'string' || !ALIAS_RE.test(alias)) throw new Error(`Alias ${JSON.stringify(alias)} must be 1–32 lowercase letters, digits or '-'`);
    const other = this.accounts.find((a) => a.alias === alias && a.id !== exceptId);
    if (other) throw new Error(`Alias ${alias} is already used by another account`);
  }

  /** Sets the alias + monogram and renames an app-added shell alias line (a failed rename keeps the old line and info). */
  private async applyAlias(a: Account, alias: string): Promise<void> {
    if (a.alias === alias) return;
    a.alias = alias;
    a.monogram = accountMonogram(alias);
    if (a.shellAlias?.installedByApp && a.configDir !== null) {
      const rename = this.o.shellAliases?.rename ?? renameShellAlias;
      try {
        const next = await rename({ from: a.shellAlias, aliasName: alias, configDir: a.configDir, home: this.home, shell: this.o.baseEnv().SHELL });
        if (next) a.shellAlias = next;
      } catch {
        /* the rc file could not be rewritten: keep the old line */
      }
    }
  }

  /** accounts.update */
  async update(id: AccountId, patch: AccountPatch): Promise<Account> {
    const a = this.find(id);
    const p = patch ?? {};
    if (p.alias !== undefined) this.assertAliasFree(p.alias, id);
    if (p.color !== undefined && (typeof p.color !== 'string' || !HEX_COLOR_RE.test(p.color))) throw new Error(`Colour ${JSON.stringify(p.color)} must be #RRGGBB`);
    if (p.tierWeight !== undefined && (typeof p.tierWeight !== 'number' || !Number.isFinite(p.tierWeight) || p.tierWeight < 0)) {
      throw new Error('tierWeight must be a finite number ≥ 0');
    }
    if (p.alias !== undefined) {
      await this.applyAlias(a, p.alias);
      delete a.needsNaming;   // Name this account answered (also when the alias stayed the same)
    }
    if (p.color !== undefined) a.color = p.color;
    if (p.tierWeight !== undefined) a.tierWeight = p.tierWeight;
    this.changed();
    return view(a);
  }

  /**
   * accounts.confirmNaming: the user kept the proposed alias (Name this account › Skip, or closed the step). Clears `needsNaming`;
   * emits 'changed' only when it was set.
   */
  async confirmNaming(id: AccountId): Promise<Account> {
    const a = this.find(id);
    if (a.needsNaming) {
      delete a.needsNaming;
      this.changed();
    }
    return view(a);
  }

  /** Global config + flags + keychain item + auth status for one profile, with the derived status. */
  private async inspect(configDir: string | null): Promise<{ identity: AccountIdentity; flags: AccountFlags; authStatus: AuthStatus;
    hasOauthAccount: boolean; status: AccountStatus; detail?: string }> {
    let invalidReason: string | undefined;
    if (configDir !== null) {
      try {
        assertValidConfigDir(configDir, this.home);
      } catch (e) {
        invalidReason = errorMessage(e);
      }
    }
    const dir = configDir ?? path.join(this.home, '.claude');
    const exists = await fsp.stat(dir).then((s) => s.isDirectory(), () => false)
      || (configDir === null && await fsp.stat(path.join(this.home, '.claude.json')).then((s) => s.isFile(), () => false));
    const [gc, base, keychainItem] = await Promise.all([
      readGlobalConfig(configDir, this.home),
      readProfileFlags(configDir, this.home),
      this.o.keychain.itemExists(credentialsServiceName(configDir), this.o.user).catch(() => false),
    ]);
    const flags: AccountFlags = { ...base, keychainItem };
    const run = this.o.runAuthStatus ?? runAuthStatus;
    const authStatus = invalidReason
      ? { loggedIn: false, exitCode: -1, error: invalidReason }
      : await run({ binary: this.o.binary().path, configDir, baseEnv: this.o.baseEnv(), cwd: this.o.probeCwd })
        .catch((e: unknown): AuthStatus => ({ loggedIn: false, exitCode: -1, error: errorMessage(e) }));
    const identity = mergeIdentity(gc.oauthAccount, authStatus);
    const { status, detail } = deriveAccountStatus({ invalidReason, exists, hasOauthAccount: !!gc.oauthAccount, flags, authStatus });
    return { identity, flags, authStatus, hasOauthAccount: !!gc.oauthAccount, status, detail };
  }

  private async runProbe(configDir: string | null): Promise<ProbeResult> {
    const probe = this.o.probe ?? probeAccount;
    const binary = this.o.binary();
    return probe({ binary: binary.path, binarySource: binary.source, binaryBundled: binary.bundled, configDir, baseEnv: this.o.baseEnv(), cwd: this.o.probeCwd, usage: false })
      .catch((e: unknown) => ({ ok: false, durationMs: 0, error: errorMessage(e) }));
  }

  private applyInspection(a: Account, i: Awaited<ReturnType<AccountService['inspect']>>, probe?: ProbeResult): void {
    const before = a.identity.accountUuid;
    if (i.hasOauthAccount || i.identity.email) a.identity = { ...i.identity };
    if (before && a.identity.accountUuid && before !== a.identity.accountUuid) delete a.signInEndsAt;   // another login: not its date
    applySignInEnd(a, i.authStatus);
    if (probe?.account?.subscriptionType && !a.identity.subscriptionType) {
      const sub = normalizeSubscription(probe.account.subscriptionType);
      if (sub) a.identity.subscriptionType = sub;
    }
    if (probe?.ok && probe.models && probe.models.length > 0) this.setModels(a, probe.models);
    a.flags = i.flags;
    a.kind = accountKind(a.identity);
    const plan = planLabel(a.identity);
    if (plan !== undefined) a.planLabel = plan;
    else delete a.planLabel;
    a.status = i.status;
    if (i.detail) a.statusDetail = i.detail;
    else delete a.statusDetail;
    if (before && a.identity.accountUuid && before !== a.identity.accountUuid && a.status === 'ready') {
      a.statusDetail = `The profile is now signed in to a different Claude account${a.identity.email ? ` (${a.identity.email})` : ''}`;
    }
    a.lastCheckedAt = this.now();
  }

  /**
   * Marks later accounts sharing accountUuid + organizationUuid with an earlier one of the same provider as `duplicate`; clears stale
   * duplicates. A Claude and a Grok account never match (identityKey).
   */
  private recomputeDuplicates(): void {
    const first = new Map<string, Account>();
    for (const a of this.accounts) {
      const key = identityKey(a);
      const original = key ? first.get(key) : undefined;
      if (key && !original) first.set(key, a);
      if (original && (a.status === 'ready' || a.status === 'duplicate')) {
        a.status = 'duplicate';
        a.statusDetail = `Same ${PROVIDER_CAPS[providerOf(a)].name} account as ${original.alias}`;
      } else if (!original && a.status === 'duplicate') {
        a.status = 'ready';
        delete a.statusDetail;
      }
    }
  }

  /** accounts.refresh: auth status + initialize probe; a Grok account: probeGrokAccount; a Codex account: codexProbe. A Copilot account only stamps lastCheckedAt. */
  async refresh(id: AccountId): Promise<Account> {
    const a = this.find(id);
    if (providerOf(a) === 'copilot') {
      a.lastCheckedAt = this.now();
      this.changed();
      return view(a);
    }
    if (providerOf(a) === 'grok') return this.refreshGrok(a);
    if (providerOf(a) === 'codex') return this.refreshCodex(a);
    const inspection = await this.inspect(a.configDir);
    const probe = inspection.status === 'needs_signin' || inspection.status === 'error' ? undefined : await this.runProbe(a.configDir);
    const current = this.accounts.find((x) => x.id === id);
    if (!current) throw new Error(`Account ${id} was removed during refresh`);
    this.applyInspection(current, inspection, probe);
    this.recomputeDuplicates();
    this.changed();
    return view(current);
  }

  private async refreshGrok(a: Account): Promise<Account> {
    this.grokBinaryPath(`check ${a.alias}`);
    // Never a second grok beside a live engine in the home (D14, as UsageMonitor's refresh): the account stays as it is. No await between
    // this check and the probe, which queues on the home's mutex at once, so an engine start cannot slip in before it.
    if (this.homeBusy(a)) return view(a);
    const result = await this.runGrokProbe(a.configDir, a.id);
    const current = this.accounts.find((x) => x.id === a.id);
    if (!current) throw new Error(`Account ${a.id} was removed during refresh`);
    this.applyGrokProbe(current, result, true);
    this.recomputeDuplicates();
    this.changed();
    this.reportGrokProbe(current.id, result);
    return view(current);
  }

  /** The grok to run, or a refusal: none resolved at all, or none found (BinaryInfo.warning says why). `what` names the action. */
  private grokBinaryPath(what?: string): string {
    const info = this.o.grokBinary?.();
    if (!info) throw new Error(what ? `${GROK_NOT_ENABLED}, so MuxCode can't ${what}` : GROK_NOT_ENABLED);
    if (!info.path) throw new Error(info.warning ?? 'No grok binary was found. Install it with `npm i -g @xai-official/grok`.');
    return info.path;
  }

  private homeBusy(a: Account): boolean {
    try {
      return this.o.homeBusy?.(a) === true;
    } catch (e) {
      console.error('AccountService: homeBusy failed', e);
      return false;
    }
  }

  /** probeGrokAccount for a home (never rejects). */
  private async runGrokProbe(configDir: string | null, accountId?: AccountId): Promise<GrokProbeResult> {
    const probe = this.o.grokProbe ?? probeGrokAccount;
    try {
      return await probe({
        binary: this.grokBinaryPath(), configDir, baseEnv: this.o.baseEnv(), home: this.home, cwd: this.o.probeCwd, accountId,
        mutex: this.o.homeMutex,
      });
    } catch (e) {
      return { provider: 'grok', ok: false, durationMs: 0, signedIn: false, error: errorMessage(e) };
    }
  }

  private reportGrokProbe(accountId: AccountId, result: GrokProbeResult): void {
    try {
      this.o.onGrokProbe?.(accountId, result);
    } catch (e) {
      console.error('AccountService: onGrokProbe failed', e);
    }
  }

  /**
   * What a Grok probe found, onto the account (grok design §6 status table): identity (accountUuid = principalId, …), the tier verbatim
   * as the plan, kind, models (stamped with grok's version), commands, status. A probe that could not tell (no `status`: a spawn failure,
   * a timeout) changes nothing unless `explicit` (an import or a refresh the owner asked for), which then reads `error` with why. Flags
   * stay all false. A home now signed in to another principal is called out, as for Claude.
   */
  private applyGrokProbe(a: Account, r: GrokProbeResult, explicit: boolean): void {
    a.flags = { ...GROK_FLAGS };
    if (r.status === undefined) {
      if (!explicit) return;
      a.status = 'error';
      a.statusDetail = r.error ?? 'grok could not check this home';
      a.lastCheckedAt = this.now();
      return;
    }
    const before = a.identity.accountUuid;
    if (r.signedIn && r.identity && (r.identity.accountUuid || r.identity.email)) a.identity = { ...r.identity };
    if (r.signedIn) {
      if (r.planLabel) a.planLabel = r.planLabel;
      else delete a.planLabel;
      if (r.kind) a.kind = r.kind;
    }
    if (r.models && r.models.length > 0) {
      a.models = r.models.map((m) => ({ ...m, ...(m.supportedEffortLevels ? { supportedEffortLevels: [...m.supportedEffortLevels] } : {}) }));
      const version = r.cliVersion ?? this.o.grokBinary?.()?.version ?? undefined;
      if (version) a.modelsCliVersion = version;
      else delete a.modelsCliVersion;
    }
    if (Array.isArray(r.commands)) a.slashCommands = r.commands.map((c) => ({ ...c }));
    a.status = r.status;
    if (r.statusDetail) a.statusDetail = r.statusDetail;
    else delete a.statusDetail;
    if (before && a.identity.accountUuid && before !== a.identity.accountUuid && a.status === 'ready') {
      a.statusDetail = `The home is now signed in to a different xAI account${a.identity.email ? ` (${a.identity.email})` : ''}`;
    }
    a.lastCheckedAt = this.now();
  }

  private async refreshCodex(a: Account): Promise<Account> {
    this.codexBinaryPath(`check ${a.alias}`);
    if (this.homeBusy(a)) return view(a);
    const result = await this.runCodexProbe(a.configDir, a.id);
    const current = this.accounts.find((x) => x.id === a.id);
    if (!current) throw new Error(`Account ${a.id} was removed during refresh`);
    this.applyCodexProbe(current, result, true);
    this.recomputeDuplicates();
    this.changed();
    this.reportCodexProbe(current.id, result);
    return view(current);
  }

  /** The codex to run, or a refusal: none resolved at all, or none found (BinaryInfo.warning says why). `what` names the action. */
  private codexBinaryPath(what?: string): string {
    const info = this.o.codexBinary?.();
    if (!info) throw new Error(what ? `${CODEX_NOT_ENABLED}, so MuxCode can't ${what}` : CODEX_NOT_ENABLED);
    if (!info.path) throw new Error(info.warning ?? 'No codex binary was found.');
    return info.path;
  }

  /**
   * codexProbe for a home (never rejects), under its mutex: after a sign-in it waits for the login's app-server to exit, and a removal waits
   * for it. `ok: false` with no sign-in found is a check that could not tell, not a signed-out home.
   */
  private async runCodexProbe(configDir: string | null, accountId?: AccountId): Promise<CodexProbeResult> {
    try {
      if (!this.o.codexProbe) throw new Error(CODEX_NOT_ENABLED);
      const { codexProbe } = this.o;
      const binary = this.codexBinaryPath();
      return await codexHomeMutex.withHome(codexHomeKey(configDir), () => codexProbe({ binary, configDir, ...(accountId !== undefined ? { accountId } : {}) }));
    } catch (e) {
      return { ok: false, signedIn: false, error: errorMessage(e) };
    }
  }

  /** Hands a probe's usage on, the snapshot given the account's id (an import or a new sign-in probes before the account exists). */
  private reportCodexProbe(accountId: AccountId, result: CodexProbeResult): void {
    if (!result.snapshot) return;
    try {
      this.o.onCodexProbe?.(accountId, { ok: result.ok, durationMs: 0, snapshot: { ...result.snapshot, accountId } });
    } catch (e) {
      console.error('AccountService: onCodexProbe failed', e);
    }
  }

  /**
   * What a Codex probe found, onto the account (the Grok rules, applyGrokProbe). `signedIn` false from a probe that ran reads `needs_signin`.
   * A probe that could not tell (`ok` false and no sign-in found: a spawn failure, a timeout) changes nothing unless `explicit` (an import
   * or a refresh the owner asked for), which then reads `error` with why: it must not sign a working account out. Otherwise the identity
   * (TF 13.3), plan, kind and models. Flags stay all false. A home now signed in to another email is called out, as for Claude and Grok.
   */
  private applyCodexProbe(a: Account, r: CodexProbeResult, explicit: boolean): void {
    a.flags = { ...CODEX_FLAGS };
    if (!r.ok && !r.signedIn) {
      if (!explicit) return;
      a.status = 'error';
      a.statusDetail = r.error ?? 'codex could not check this home';
      a.lastCheckedAt = this.now();
      return;
    }
    if (r.models && r.models.length > 0) {
      a.models = r.models.map((m) => ({ ...m, ...(m.supportedEffortLevels ? { supportedEffortLevels: [...m.supportedEffortLevels] } : {}) }));
      const version = this.o.codexBinary?.()?.version ?? undefined;
      if (version) a.modelsCliVersion = version;
      else delete a.modelsCliVersion;
    }
    a.lastCheckedAt = this.now();
    if (!r.signedIn) {
      a.status = 'needs_signin';
      a.statusDetail = 'Not signed in to Codex';
      return;
    }
    const before = a.identity.email;
    if (r.identity && Object.keys(r.identity).length > 0) a.identity = { ...r.identity };
    const plan = codexPlanLabel(a.identity);
    if (plan !== undefined) a.planLabel = plan;
    else delete a.planLabel;
    a.kind = accountKind(a.identity);
    a.status = 'ready';
    delete a.statusDetail;
    const now = a.identity.email;
    if (before && now && before.toLowerCase() !== now.toLowerCase()) a.statusDetail = `The home is now signed in to a different OpenAI account (${now})`;
  }

  /** A Codex probe run elsewhere (UsageMonitor) onto its account, as applyProbeResult does for a Grok one: one that could not tell changes nothing. */
  applyCodexProbeResult(id: AccountId, result: CodexProbeResult): void {
    const a = this.accounts.find((x) => x.id === id);
    if (!a || !result || providerOf(a) !== 'codex') return;
    const was = JSON.stringify(a);
    this.applyCodexProbe(a, result, false);
    this.recomputeDuplicates();
    if (JSON.stringify(a) !== was) this.changed();
  }

  /**
   * A session turn on this account failed with `authentication_failed` (services.ts, SessionManager 'auth-failed'): persists
   * `signInLost` with the reason the CLI's text gave, so the account reads needs_signin through refreshes and restarts (TF 1.6). Emits
   * 'changed' only when the mark or its reason changes; an unknown id is ignored. Never touches the profile, its tokens or the keychain.
   */
  markSignInLost(id: AccountId, reason: SignInLoss): void {
    const a = this.accounts.find((x) => x.id === id);
    if (!a || a.signInLost?.reason === reason) return;
    a.signInLost = { reason, at: this.now() };
    this.changed();
  }

  /** A later turn on this account was answered by the API (SessionManager 'auth-ok'): the sign-in works after all. No-op when unmarked. */
  clearSignInLost(id: AccountId): void {
    const a = this.accounts.find((x) => x.id === id);
    if (!a?.signInLost) return;
    delete a.signInLost;
    this.changed();
  }

  /**
   * A session result dated this account's sign-in end (services.ts, SessionManager 'sign-in-ends': `credential_expires_at`, 2.1.318+,
   * TF 1.6): persists `signInEndsAt`. Emits 'changed' only when the date moved; an unknown id, a Grok, Copilot or Codex account, or a
   * non-finite value is ignored. Nothing is read from the profile, its tokens or the keychain: the CLI computed the date.
   */
  noteSignInEnd(id: AccountId, endsAt: number): void {
    const a = this.accounts.find((x) => x.id === id);
    if (!a || providerOf(a) !== 'claude' || typeof endsAt !== 'number' || !Number.isFinite(endsAt) || a.signInEndsAt === endsAt) return;
    a.signInEndsAt = endsAt;
    this.changed();
  }

  /**
   * Account.models, stamped with the version of the claude binary that listed them (`modelsCliVersion`, §2): services.ts merges the known
   * catalog into a live session's initialize only when that session runs the same version, so a row an update renamed or dropped (2.1.280's
   * `opus[1m]`, `opus` since 2.1.283) does not outlive the update. An unknown version (`--version` failed) stamps nothing.
   */
  private setModels(a: Account, models: NonNullable<ProbeResult['models']>): void {
    a.models = models.map((m) => ({ ...m }));
    const version = this.o.binary().version;
    if (version) a.modelsCliVersion = version;
    else delete a.modelsCliVersion;
  }

  /** Merges identity/models from a probe run elsewhere (e.g. by UsageMonitor) without spawning another process. */
  applyProbeResult(id: AccountId, result: ProbeResult): void {
    const a = this.accounts.find((x) => x.id === id);
    if (!a || !result) return;
    // A Copilot account has no probe, and a Codex one's comes through applyCodexProbeResult. Ignore whatever was handed in so Claude models
    // are never stamped onto either.
    if (providerOf(a) === 'copilot' || providerOf(a) === 'codex') return;
    if (providerOf(a) === 'grok') {
      // Only a Grok probe speaks for a Grok home; one that could not tell (a timeout) leaves the account as it was.
      if (!isGrokProbe(result)) return;
      const was = JSON.stringify(a);
      this.applyGrokProbe(a, result, false);
      this.recomputeDuplicates();
      if (JSON.stringify(a) !== was) this.changed();
      return;
    }
    const before = JSON.stringify(a);
    if (Array.isArray(result.models) && result.models.length > 0) this.setModels(a, result.models);
    // Only a probe carries commands: a live session's initialize (onInitialize) lists its project's commands too, which must not become
    // every session's fallback.
    if (Array.isArray(result.commands)) a.slashCommands = result.commands.map((c) => ({ ...c, ...(c.aliases ? { aliases: [...c.aliases] } : {}) }));
    const sub = normalizeSubscription(result.account?.subscriptionType);
    if (sub) a.identity.subscriptionType = sub;
    if (result.account?.email && !a.identity.email) a.identity.email = result.account.email;
    if (!a.identity.organizationName && result.account?.organization) a.identity.organizationName = result.account.organization;
    const plan = planLabel(a.identity);
    if (plan !== undefined) a.planLabel = plan;
    if (a.kind === 'unknown') a.kind = accountKind(a.identity);
    if (result.ok) a.lastCheckedAt = this.now();
    if (JSON.stringify(a) !== before) this.changed();
  }

  private removeAccount(a: Account, text: string): void {
    const list = this.accounts;
    const idx = list.findIndex((x) => x.id === a.id);
    if (idx >= 0) list.splice(idx, 1);
    this.o.activity?.add({ kind: 'account_disconnected', text, accountId: a.id });
    this.recomputeDuplicates();
    this.changed();
  }

  private async clearDefaultIf(id: AccountId): Promise<void> {
    if (this.o.settings().defaultAccountId === id) await this.o.updateSettings({ defaultAccountId: undefined });
  }

  /** accounts.forget: removes the account from the app only. Never touches the profile dir or keychain. */
  async forget(id: AccountId): Promise<void> {
    const a = this.find(id);
    this.removeAccount(a, `Disconnected ${a.alias}`);
    await this.clearDefaultIf(id);
  }

  /**
   * accounts.removeAppOwned: appOwned only. `claude auth logout` with childEnv, then rm -rf the dir and its `.lock` sibling; a Grok home:
   * `grok logout` with GROK_HOME set, then rm -rf the home (removeGrokHome). A Copilot home is removed with no logout and no config.json read,
   * a Codex home with no logout and nothing in it opened.
   */
  async removeAppOwned(id: AccountId): Promise<void> {
    const a = this.find(id);
    if (providerOf(a) === 'grok') return this.removeGrokHome(a);
    if (providerOf(a) === 'copilot') return this.removeCopilotHome(a);
    if (providerOf(a) === 'codex') return this.removeCodexHome(a);
    if (!a.appOwned || a.configDir === null) {
      throw new Error(`${a.alias} was not created by MuxCode, so MuxCode will not log it out or delete it. Use Forget to remove it from the app.`);
    }
    const dir = a.configDir;
    assertValidConfigDir(dir, this.home);
    const home = this.home;
    if (dir === '/' || dir === home || home.startsWith(`${dir}/`)) throw new Error(`Refusing to delete ${dir}: it contains the home directory`);
    if (this.signInRunning(dir, 'claude')) throw new Error(`A sign-in is running for ${a.alias}; cancel it first`);
    // The app created a real directory. A symlink in its place would make logout clear (and rm the lock of) whatever it points at.
    if ((await fsp.lstat(dir).catch(() => undefined))?.isSymbolicLink()) {
      throw new Error(`Refusing to remove ${dir}: it is now a symbolic link, not the directory MuxCode created`);
    }
    // TF 1.9: log out first (revokes the grant, deletes the keychain items), then delete the dir and the legacy lock sibling.
    const logout = await this.runClaude(dir, ['auth', 'logout'], LOGOUT_TIMEOUT_MS);
    if (logout.code !== 0) {
      throw new Error(`claude auth logout failed for ${a.alias}${logout.error ? `: ${logout.error}` : ''}; the profile was kept`);
    }
    const real = await fsp.realpath(dir).catch(() => dir);
    await fsp.rm(dir, { recursive: true, force: true });
    await fsp.rm(`${real}.lock`, { recursive: true, force: true });
    const current = this.accounts.find((x) => x.id === id);
    if (current) this.removeAccount(current, `Disconnected ${current.alias}`);
    await this.clearDefaultIf(id);
  }

  /**
   * A Grok account's removal (grok design §6): an app-owned home only, under the same guards as a Claude profile (inside HOME, not HOME,
   * not now a symlink — logout would sign out whatever it points at — no sign-in running), then `grok logout` with GROK_HOME set (30 s,
   * under the home's mutex) and, only when it exits 0, rm -rf the home. An imported home (`~/.grok` or one found) is never logged out or
   * deleted (§0 rule 4): Forget is the only way out for it.
   */
  private async removeGrokHome(a: Account): Promise<void> {
    if (!a.appOwned || a.configDir === null) {
      throw new Error(`${a.alias} was not created by MuxCode, so MuxCode will not log it out or delete it. Use Forget to remove it from the app.`);
    }
    const dir = a.configDir;
    assertValidGrokHome(dir, this.home);
    const home = this.home;
    if (dir === '/' || dir === home || home.startsWith(`${dir}/`)) throw new Error(`Refusing to delete ${dir}: it contains the home directory`);
    if (this.signInRunning(dir, 'grok')) throw new Error(`A sign-in is running for ${a.alias}; cancel it first`);
    if ((await fsp.lstat(dir).catch(() => undefined))?.isSymbolicLink()) {
      throw new Error(`Refusing to remove ${dir}: it is now a symbolic link, not the directory MuxCode created`);
    }
    const binary = this.grokBinaryPath(`log ${a.alias} out; the home was kept`);
    const mutex = this.o.homeMutex ?? homeMutex;
    const logout = await mutex.withHome(dir, () => this.runCli(binary, () => buildChildEnv(this.o.baseEnv(), { configDir: dir, provider: 'grok' }, { home }),
      ['logout'], LOGOUT_TIMEOUT_MS));
    if (logout.code !== 0) throw new Error(`grok logout failed for ${a.alias}${logout.error ? `: ${logout.error}` : ''}; the home was kept`);
    await fsp.rm(dir, { recursive: true, force: true });
    const current = this.accounts.find((x) => x.id === a.id);
    if (current) this.removeAccount(current, `Disconnected ${current.alias}`);
    await this.clearDefaultIf(a.id);
  }

  /**
   * A Copilot account's removal: an app-owned home only, under the same guards as a Claude profile (inside HOME, not HOME, not now a
   * symlink, no sign-in running), then rm -rf the home. No `copilot logout` and no config.json read. An imported home is never deleted.
   */
  private async removeCopilotHome(a: Account): Promise<void> {
    if (!a.appOwned || a.configDir === null) {
      throw new Error(`${a.alias} was not created by MuxCode, so MuxCode will not log it out or delete it. Use Forget to remove it from the app.`);
    }
    const dir = a.configDir;
    assertValidCopilotHome(dir, this.home);
    const home = this.home;
    if (dir === '/' || dir === home || home.startsWith(`${dir}/`)) throw new Error(`Refusing to delete ${dir}: it contains the home directory`);
    if (this.signInRunning(dir, 'copilot')) throw new Error(`A sign-in is running for ${a.alias}; cancel it first`);
    if ((await fsp.lstat(dir).catch(() => undefined))?.isSymbolicLink()) {
      throw new Error(`Refusing to remove ${dir}: it is now a symbolic link, not the directory MuxCode created`);
    }
    await fsp.rm(dir, { recursive: true, force: true });
    const current = this.accounts.find((x) => x.id === a.id);
    if (current) this.removeAccount(current, `Disconnected ${current.alias}`);
    await this.clearDefaultIf(a.id);
  }

  /**
   * A Codex account's removal: an app-owned home only, under the same guards as a Claude profile (inside HOME, not HOME, not now a symlink,
   * no sign-in running), then rm -rf the home, under its mutex so no probe is writing there. No `codex logout`, and nothing in it is opened.
   * An imported home is never deleted (§0 rule 4).
   */
  private async removeCodexHome(a: Account): Promise<void> {
    if (!a.appOwned || a.configDir === null) {
      throw new Error(`${a.alias} was not created by MuxCode, so MuxCode will not log it out or delete it. Use Forget to remove it from the app.`);
    }
    const dir = a.configDir;
    assertValidCodexHome(dir, this.home);
    const home = this.home;
    if (dir === '/' || dir === home || home.startsWith(`${dir}/`)) throw new Error(`Refusing to delete ${dir}: it contains the home directory`);
    if (this.signInRunning(dir, 'codex')) throw new Error(`A sign-in is running for ${a.alias}; cancel it first`);
    if ((await fsp.lstat(dir).catch(() => undefined))?.isSymbolicLink()) {
      throw new Error(`Refusing to remove ${dir}: it is now a symbolic link, not the directory MuxCode created`);
    }
    await codexHomeMutex.withHome(codexHomeKey(dir), () => fsp.rm(dir, { recursive: true, force: true }));
    const current = this.accounts.find((x) => x.id === a.id);
    if (current) this.removeAccount(current, `Disconnected ${current.alias}`);
    await this.clearDefaultIf(a.id);
  }

  /** A sign-in still running for this home of this provider (a Grok `null` and a Claude `null` are two homes). */
  private signInRunning(configDir: string | null, provider: AgentProvider): boolean {
    return [...this.logins.values()].some((c) => (c.provider ?? 'claude') === provider && c.configDir === configDir && !FINAL_LOGIN_STATES.has(c.info.state));
  }

  /** Runs `<bin> <args>` for a profile with buildChildEnv; resolves with the exit code (-1 when it could not run or timed out). */
  private runClaude(configDir: string | null, args: string[], timeoutMs: number): Promise<{ code: number; error?: string }> {
    return this.runCli(this.o.binary().path, () => buildChildEnv(this.o.baseEnv(), { configDir }), args, timeoutMs, 'claude binary not found');
  }

  /** Runs `<binary> <args>` in the probe folder with `env()`; resolves with the exit code (-1 when it could not run or timed out). */
  private runCli(binary: string, makeEnv: () => Record<string, string>, args: string[], timeoutMs: number, missing = 'binary not found'):
    Promise<{ code: number; error?: string }> {
    return new Promise((resolve) => {
      let env: Record<string, string>;
      try {
        env = makeEnv();
      } catch (e) {
        resolve({ code: -1, error: errorMessage(e) });
        return;
      }
      if (!binary) {
        resolve({ code: -1, error: missing });
        return;
      }
      let stderr = '';
      let settled = false;
      const done = (r: { code: number; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(r);
      };
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(binary, args, { cwd: this.o.probeCwd, env, stdio: ['ignore', 'ignore', 'pipe'] });
      } catch (e) {
        resolve({ code: -1, error: errorMessage(e) });
        return;
      }
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (d: string) => { stderr = (stderr + d).slice(-8192); });
      child.on('error', (e) => done({ code: -1, error: e.message }));
      child.on('close', (code) => {
        const last = stderr.split('\n').map((l) => l.trim()).filter(Boolean).pop();
        done(code === 0 ? { code: 0 } : { code: code ?? -1, error: last });
      });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        done({ code: -1, error: `timed out after ${Math.round(timeoutMs / 1000)} s` });
      }, Math.min(timeoutMs, MAX_TIMER_MS));
    });
  }

  // ---- login (TF 1.8) ----

  private emitLogin(ctx: LoginContext): void {
    this.emit('login', { ...ctx.info });
  }

  /** Creates `<prefix><slug>` with mode 0700; never reuses an existing dir (or one with a leftover `.lock` sibling). */
  private async createAccountDir(alias: string | undefined): Promise<string> {
    return this.createHomeDir(alias, {
      prefix: this.o.settings().newAccountDirPrefix, setting: 'newAccountDirPrefix', slug: (a, used) => slugForDir(a ?? 'account', used),
      validate: (dir) => assertValidConfigDir(dir, this.home),
    });
  }

  /**
   * A new Grok home `<newGrokAccountDirPrefix><slug>` (default `<home>/.grok-`), mode 0700, checked by assertValidGrokHome (absolute, not
   * ~/.grok in any spelling, its own real path, short enough for leader.sock; TF 10.2). Never an existing dir.
   */
  private async createGrokHomeDir(alias: string | undefined): Promise<string> {
    return this.createHomeDir(alias, {
      prefix: this.o.settings().newGrokAccountDirPrefix ?? `${this.home}/.grok-`, setting: 'newGrokAccountDirPrefix',
      slug: (a, used) => grokSlugForDir(a ?? 'grok', used), validate: (dir) => assertValidGrokHome(dir, this.home),
    });
  }

  /**
   * A new Copilot home `<newCopilotAccountDirPrefix><slug>` (default `<home>/.copilot-`), mode 0700, checked by assertValidCopilotHome
   * (absolute, not ~/.copilot, not ~/.claude, not ~/.grok). Never an existing dir.
   */
  private async createCopilotHomeDir(alias: string | undefined): Promise<string> {
    return this.createHomeDir(alias, {
      prefix: this.o.settings().newCopilotAccountDirPrefix ?? `${this.home}/.copilot-`, setting: 'newCopilotAccountDirPrefix',
      slug: (a, used) => copilotSlugForDir(a ?? 'copilot', used), validate: (dir) => assertValidCopilotHome(dir, this.home),
    });
  }

  /**
   * A new Codex home `<newCodexAccountDirPrefix><slug>` (default `<home>/.codex-`), mode 0700, checked by assertValidCodexHome (absolute, not
   * ~/.codex, not in another provider's home). Never an existing dir.
   */
  private async createCodexHomeDir(alias: string | undefined): Promise<string> {
    return this.createHomeDir(alias, {
      prefix: this.o.settings().newCodexAccountDirPrefix ?? `${this.home}/.codex-`, setting: 'newCodexAccountDirPrefix',
      slug: (a, used) => codexSlugForDir(a ?? 'codex', used), validate: (dir) => assertValidCodexHome(dir, this.home),
    });
  }

  private async createHomeDir(alias: string | undefined, o: { prefix: string; setting: string; slug: (alias: string | undefined, used: string[]) => string;
    validate: (dir: string) => void }): Promise<string> {
    const prefix = o.prefix;
    if (!prefix.startsWith('/')) throw new Error(`settings.${o.setting} must be an absolute path`);
    const parent = path.dirname(`${prefix}x`);
    const namePrefix = path.basename(`${prefix}x`).slice(0, -1);
    await fsp.mkdir(parent, { recursive: true });
    const used: string[] = [];
    for (const name of await fsp.readdir(parent).catch(() => [] as string[])) {
      if (namePrefix && !name.startsWith(namePrefix)) continue;
      used.push(name.slice(namePrefix.length).replace(/\.lock$/, ''));
    }
    for (const a of this.accounts) if (a.configDir?.startsWith(prefix)) used.push(a.configDir.slice(prefix.length));
    for (let attempt = 0; attempt < 50; attempt++) {
      const slug = o.slug(alias, used);
      const dir = `${prefix}${slug}`;
      o.validate(dir);
      try {
        await fsp.mkdir(dir, { mode: 0o700 });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
          used.push(slug);
          continue;
        }
        throw e;
      }
      await fsp.chmod(dir, 0o700);   // mkdir's mode is masked by umask
      return dir;
    }
    throw new Error('Could not find a free directory name for the new account');
  }

  /**
   * accounts.beginLogin: new account (creates dir 0700) or re-login of `reloginAccountId` in its existing dir. `provider: 'grok'`, or a
   * re-login of a Grok account: beginGrokLogin. `provider: 'copilot'`, or a re-login of a Copilot account: beginCopilotLogin, before any
   * Claude path; `provider: 'codex'`, or a re-login of a Codex account named by no provider: beginCodexLogin. A Copilot or Codex account is
   * never handed to beginGrokLogin.
   */
  async beginLogin(opts: BeginLoginOptions): Promise<LoginAttemptInfo> {
    const o = opts ?? {};
    if (o.provider !== undefined && !runsOnDriver(o.provider)) {
      throw new Error(`Unknown provider ${JSON.stringify(o.provider)}`);
    }
    const relogin = o.reloginAccountId !== undefined ? this.find(o.reloginAccountId) : undefined;
    if (o.provider === 'codex' || (o.provider === undefined && relogin !== undefined && providerOf(relogin) === 'codex')) {
      return this.beginCodexLogin(o, relogin);
    }
    if (o.provider === 'copilot' || (o.provider !== 'grok' && relogin !== undefined && providerOf(relogin) === 'copilot')) {
      return this.beginCopilotLogin(o, relogin);
    }
    if (o.provider === 'grok' || (relogin !== undefined && providerOf(relogin) === 'grok')) {
      // Explicit `provider: 'grok'` on a Copilot account must not reach beginGrokLogin (that refusal says "Claude").
      if (relogin && providerOf(relogin) === 'copilot') throw new Error(`${relogin.alias} is a Copilot account, not a Grok one`);
      if (relogin && providerOf(relogin) === 'codex') throw new Error(`${relogin.alias} is a Codex account, not a Grok one`);
      return this.beginGrokLogin(o, relogin);
    }
    if (o.emailHint !== undefined && o.emailHint !== '' && !isValidEmailHint(o.emailHint)) {
      throw new Error(`${JSON.stringify(o.emailHint)} is not a usable email address`);
    }
    let ctx: Omit<LoginContext, 'attemptId' | 'info'>;
    let info: LoginAttemptInfo;
    if (o.reloginAccountId !== undefined) {
      const a = this.find(o.reloginAccountId);
      this.claudeOnly(a, 'sign in to');
      if (this.signInRunning(a.configDir, 'claude')) throw new Error(`A sign-in is already running for ${a.alias}`);
      if (a.configDir !== null) assertValidConfigDir(a.configDir, this.home);
      const emailHint = o.emailHint || (a.identity.email !== undefined && isValidEmailHint(a.identity.email) ? a.identity.email : undefined);
      ctx = { configDir: a.configDir, reloginAccountId: a.id, emailHint, createdDir: false };
      info = this.o.login.startWith({ configDir: a.configDir, emailHint, sso: o.sso });
    } else {
      if (o.alias !== undefined) this.assertAliasFree(o.alias);
      const configDir = await this.createAccountDir(o.alias);
      ctx = { configDir, alias: o.alias, emailHint: o.emailHint, createdDir: true };
      info = this.o.login.start({ configDir, emailHint: o.emailHint, sso: o.sso });
    }
    return this.track(ctx, info);
  }

  /** Starts following an attempt a runner just started; resolves with what the renderer gets back from beginLogin. */
  private track(ctx: Omit<LoginContext, 'attemptId' | 'info'>, info: LoginAttemptInfo): LoginAttemptInfo {
    const full: LoginContext = { ...ctx, attemptId: info.attemptId, info: { ...info } };
    this.logins.set(info.attemptId, full);
    // start() may already have finished (spawn failure): pick up the runner's latest state.
    const latest = this.runnerOf(full).get(info.attemptId) ?? info;
    if (latest.state !== info.state) this.onLoginChanged(latest);
    else if (FINAL_LOGIN_STATES.has(info.state)) void this.cleanupLogin(full);
    this.emitLogin(full);
    return { ...full.info };
  }

  /** The runner an attempt belongs to. */
  private runnerOf(ctx: Pick<LoginContext, 'provider'> | undefined): Pick<LoginRunner, 'get' | 'cancel' | 'waitForExit' | 'urlToOpen'> {
    if (ctx?.provider === 'grok') {
      if (!this.o.grokLogin) throw new Error(GROK_NOT_ENABLED);
      return this.o.grokLogin;
    }
    if (ctx?.provider === 'copilot') {
      if (!this.o.copilotLogin) throw new Error(COPILOT_NOT_ENABLED);
      return this.o.copilotLogin;
    }
    if (ctx?.provider === 'codex') {
      if (!this.o.codexLogin) throw new Error(CODEX_NOT_ENABLED);
      return this.o.codexLogin;
    }
    return this.o.login;
  }

  /** The copilot to run, or a refusal: none resolved at all, or none found (BinaryInfo.warning says why). `what` names the action. */
  private copilotBinaryPath(what?: string): string {
    const info = this.o.copilotBinary?.();
    if (!info) throw new Error(what ? `${COPILOT_NOT_ENABLED}, so MuxCode can't ${what}` : COPILOT_NOT_ENABLED);
    if (!info.path) throw new Error(info.warning ?? 'No copilot binary was found.');
    return info.path;
  }

  /**
   * A Copilot sign-in: `copilot login --device-code` in a new app-owned home `<newCopilotAccountDirPrefix><slug>` (0700), or in a Copilot
   * account's own home for a re-login. Either needs a copilot to run. The device code is confirmed at GitHub; nothing here probes.
   */
  private async beginCopilotLogin(o: BeginLoginOptions, relogin: Account | undefined): Promise<LoginAttemptInfo> {
    const runner = this.o.copilotLogin;
    if (relogin && providerOf(relogin) !== 'copilot') {
      throw new Error(`${relogin.alias} is a ${PROVIDER_CAPS[providerOf(relogin)].name} account, not a Copilot one`);
    }
    if (!runner || !this.o.copilotBinary?.()) {
      if (relogin) throw new Error(`${COPILOT_NOT_ENABLED}, so MuxCode can't sign ${relogin.alias} in again`);
      throw new Error(COPILOT_SIGN_IN_UNAVAILABLE);
    }
    this.copilotBinaryPath();
    if (relogin) {
      if (this.signInRunning(relogin.configDir, 'copilot')) throw new Error(`A sign-in is already running for ${relogin.alias}`);
      if (relogin.configDir !== null) assertValidCopilotHome(relogin.configDir, this.home);
      return this.track({ provider: 'copilot', configDir: relogin.configDir, reloginAccountId: relogin.id, createdDir: false },
        runner.start({ configDir: relogin.configDir }));
    }
    if (o.alias !== undefined) this.assertAliasFree(o.alias);
    const configDir = await this.createCopilotHomeDir(o.alias);
    return this.track({ provider: 'copilot', configDir, alias: o.alias, createdDir: true }, runner.start({ configDir }));
  }

  /**
   * A Codex sign-in: `codex login` in a new app-owned home `<newCodexAccountDirPrefix><slug>` (0700), or in a Codex account's own home for a
   * re-login. The browser by default; `codexDeviceCode` asks for the device code, which needs a ChatGPT setting on (TF 13.3). Either needs a
   * codex to run. A re-login waits for the home's sessions, which would stay on the sign-in it replaces.
   */
  private async beginCodexLogin(o: BeginLoginOptions, relogin: Account | undefined): Promise<LoginAttemptInfo> {
    const runner = this.o.codexLogin;
    if (relogin && providerOf(relogin) !== 'codex') {
      throw new Error(`${relogin.alias} is a ${PROVIDER_CAPS[providerOf(relogin)].name} account, not a Codex one`);
    }
    if (!runner || !this.o.codexBinary?.()) {
      if (relogin) throw new Error(`${CODEX_NOT_ENABLED}, so MuxCode can't sign ${relogin.alias} in again`);
      throw new Error(CODEX_SIGN_IN_UNAVAILABLE);
    }
    this.codexBinaryPath();
    const deviceCode = o.codexDeviceCode === true;
    if (relogin) {
      if (this.signInRunning(relogin.configDir, 'codex')) throw new Error(`A sign-in is already running for ${relogin.alias}`);
      if (this.homeBusy(relogin)) throw new Error(codexHomeBusyText(relogin.alias, 'signs in again'));
      if (relogin.configDir !== null) assertValidCodexHome(relogin.configDir, this.home);
      return this.track({ provider: 'codex', configDir: relogin.configDir, reloginAccountId: relogin.id, createdDir: false },
        runner.start({ configDir: relogin.configDir, deviceCode }));
    }
    if (o.alias !== undefined) this.assertAliasFree(o.alias);
    const configDir = await this.createCodexHomeDir(o.alias);
    return this.track({ provider: 'codex', configDir, alias: o.alias, createdDir: true }, runner.start({ configDir, deviceCode }));
  }

  /**
   * A Grok sign-in (D16): `grok login --device-auth` in a new app-owned home `<newGrokAccountDirPrefix><slug>` (0700), or in a Grok
   * account's own home for a re-login. Either needs a grok to run (grokBinaryPath). There is no email hint and no SSO: the device code is
   * confirmed at xAI in a browser of the owner's choosing.
   */
  private async beginGrokLogin(o: BeginLoginOptions, relogin: Account | undefined): Promise<LoginAttemptInfo> {
    const runner = this.o.grokLogin;
    if (relogin && providerOf(relogin) !== 'grok') throw new Error(`${relogin.alias} is a Claude account, not a Grok one`);
    if (!runner || !this.o.grokBinary?.()) {
      if (relogin) throw new Error(`${GROK_NOT_ENABLED}, so MuxCode can't sign ${relogin.alias} in again`);
      throw new Error(GROK_SIGN_IN_UNAVAILABLE);
    }
    this.grokBinaryPath();
    if (relogin) {
      if (this.signInRunning(relogin.configDir, 'grok')) throw new Error(`A sign-in is already running for ${relogin.alias}`);
      // `grok login` rewrites the home's sign-in file (TF 10.3). Beside a live engine — which holds the home's mutex only while it starts —
      // that is two processes on one sign-in (TF 10.11), and a different xAI account would leave the running session on it (D14).
      if (this.homeBusy(relogin)) throw new Error(grokHomeBusyText(relogin.alias, 'signs in again'));
      if (relogin.configDir !== null) assertValidGrokHome(relogin.configDir, this.home);
      return this.track({ provider: 'grok', configDir: relogin.configDir, reloginAccountId: relogin.id, createdDir: false },
        runner.start({ configDir: relogin.configDir }));
    }
    if (o.alias !== undefined) this.assertAliasFree(o.alias);
    const configDir = await this.createGrokHomeDir(o.alias);
    return this.track({ provider: 'grok', configDir, alias: o.alias, createdDir: true }, runner.start({ configDir }));
  }

  private onLoginChanged(info: LoginAttemptInfo): void {
    const ctx = this.logins.get(info?.attemptId);
    if (!ctx) return;
    if (ctx.completing || FINAL_LOGIN_STATES.has(ctx.info.state)) return;
    if (info.state === 'success') {
      ctx.info = { ...info, state: 'verifying' };
      delete ctx.info.error;
      this.emitLogin(ctx);
      ctx.completing = (ctx.provider === 'grok' ? this.completeGrokLogin(ctx)
        : ctx.provider === 'copilot' ? this.completeCopilotLogin(ctx)
        : ctx.provider === 'codex' ? this.completeCodexLogin(ctx)
        : this.completeLogin(ctx)).catch((e: unknown) => {
        ctx.info = { ...ctx.info, state: 'error', error: errorMessage(e) };
        this.emitLogin(ctx);
        return this.cleanupLogin(ctx);
      });
      return;
    }
    ctx.info = { ...info };
    this.emitLogin(ctx);
    if (info.state === 'error' || info.state === 'cancelled') void this.cleanupLogin(ctx);
  }

  /** After `Login successful.`: auth status + probe, identity checks, then the account is created or updated (TF 1.8 step 9). */
  private async completeLogin(ctx: LoginContext): Promise<void> {
    const inspection = await this.inspect(ctx.configDir);
    if (!inspection.authStatus.loggedIn) {
      throw new Error(`Sign-in finished, but claude auth status reports no login${inspection.authStatus.error ? `: ${inspection.authStatus.error}` : ''}`);
    }
    const probe = await this.runProbe(ctx.configDir);
    const { identity } = inspection;
    let account: Account;
    if (ctx.reloginAccountId !== undefined) {
      const a = this.accounts.find((x) => x.id === ctx.reloginAccountId);
      if (!a) throw new Error('The account was removed while signing in');
      const expected = a.identity.accountUuid;
      if (expected && identity.accountUuid && identity.accountUuid !== expected) {
        // TF 1.9: a re-login must keep accountUuid. The CLI has already replaced the login in this dir, so say so plainly.
        a.status = 'error';
        a.statusDetail = `Signed in as ${identity.email ?? 'a different Claude account'} instead of ${a.identity.email ?? a.alias}. Sign in again with the original account.`;
        a.lastCheckedAt = this.now();
        this.changed();
        throw new Error(a.statusDetail);
      }
      delete a.signInEndsAt;   // the old login's date: the new login's comes with this auth status, when the CLI knows one (§5.6)
      this.applyInspection(a, inspection, probe);
      delete a.signInLost;   // signed in again through MuxCode, as the same Claude account (§5.6)
      account = a;
    } else {
      const taken = this.accounts.map((a) => a.alias);
      const alias = ctx.alias !== undefined && !taken.includes(ctx.alias)
        ? ctx.alias
        : proposeAlias({ aliasName: ctx.alias, configDir: ctx.configDir, identity }, taken);
      account = {
        id: this.newId(), alias, color: colorForIndex(this.accounts.length), configDir: ctx.configDir, origins: [{ kind: 'createdByApp' }],
        appOwned: ctx.createdDir, identity: {}, kind: 'unknown', status: 'ready', flags: inspection.flags, tierWeight: 1, addedAt: this.now(),
        monogram: accountMonogram(alias),
        // Persisted until the renderer's Name this account step is answered, so a reload or restart can resume it (§6.1 setupStore).
        needsNaming: true,
      };
      this.applyInspection(account, inspection, probe);
      this.add(account);
    }
    this.recomputeDuplicates();
    const hint = ctx.emailHint?.toLowerCase();
    if (hint && account.identity.email && account.identity.email.toLowerCase() !== hint && account.status === 'ready') {
      account.statusDetail = `Signed in as ${account.identity.email} (expected ${ctx.emailHint})`;
    }
    this.o.activity?.add({ kind: 'account_connected', text: `Connected ${account.alias}`, accountId: account.id });
    this.changed();
    ctx.info = { ...ctx.info, state: 'success', accountId: account.id };
    delete ctx.info.error;
    this.emitLogin(ctx);
  }

  /**
   * After `grok login` exited 0 with an auth.json in the home: probeGrokAccount there (under the home's mutex, once the login let go of
   * it) must find `cached_token` and `authenticated: true` (grok design §6). Then the account is created (`appOwned`, `needsNaming`, alias
   * `grok-<slug>`) or, for a re-login, updated — a re-login whose principal (else email) changed fails and says so, as a Claude one does,
   * and so does one whose probe could not finish (no status), as it cannot tell whose sign-in the home now holds.
   */
  private async completeGrokLogin(ctx: LoginContext): Promise<void> {
    const reloginOf = ctx.reloginAccountId !== undefined ? this.accounts.find((x) => x.id === ctx.reloginAccountId) : undefined;
    const result = await this.runGrokProbe(ctx.configDir, reloginOf?.id);
    if (!result.signedIn) {
      throw new Error(`Sign-in finished, but grok reports no sign-in in this home${result.error ? `: ${result.error}` : ''}`);
    }
    const identity = result.identity ?? {};
    let account: Account;
    if (ctx.reloginAccountId !== undefined) {
      const a = this.accounts.find((x) => x.id === ctx.reloginAccountId);
      if (!a) throw new Error('The account was removed while signing in');
      // signedIn comes before billing, and the identity after it: a grok that died or timed out in between (no status) cannot tell
      // whose sign-in this is, so the account stays as it was (signInLost too) rather than pass the principal check below unchecked.
      if (result.status === undefined || !result.identity) {
        throw new Error(`Sign-in finished, but grok could not be checked${result.error ? `: ${result.error}` : ''}. Try Reconnect again.`);
      }
      const was = a.identity;
      const otherPrincipal = was.accountUuid && identity.accountUuid ? was.accountUuid !== identity.accountUuid
        : !!(was.email && identity.email && was.email.toLowerCase() !== identity.email.toLowerCase());
      if (otherPrincipal) {
        // grok has already replaced the sign-in in this home: say so plainly (the Claude rule, TF 1.9).
        a.status = 'error';
        a.statusDetail = `The home is now signed in to a different xAI account (${identity.email ?? 'another account'}) instead of ${was.email ?? a.alias}. Sign in again with the original account.`;
        a.lastCheckedAt = this.now();
        this.changed();
        throw new Error(a.statusDetail);
      }
      this.applyGrokProbe(a, result, true);
      delete a.signInLost;   // signed in again through MuxCode, as the same xAI account (§5.6)
      account = a;
    } else {
      const taken = this.accounts.map((a) => a.alias);
      const alias = ctx.alias !== undefined && !taken.includes(ctx.alias) ? ctx.alias : proposeGrokAlias({ configDir: ctx.configDir, identity }, taken);
      account = {
        id: this.newId(), alias, color: colorForIndex(this.accounts.length), configDir: ctx.configDir, origins: [{ kind: 'createdByApp' }],
        appOwned: ctx.createdDir, identity: {}, kind: 'unknown', status: 'ready', flags: { ...GROK_FLAGS }, tierWeight: 1, addedAt: this.now(),
        monogram: accountMonogram(alias), provider: 'grok',
        needsNaming: true,
      };
      this.applyGrokProbe(account, result, true);
      this.add(account);
    }
    this.recomputeDuplicates();
    this.o.activity?.add({ kind: 'account_connected', text: `Connected ${account.alias}`, accountId: account.id });
    this.changed();
    this.reportGrokProbe(account.id, stampedFor(result, account.id));
    ctx.info = { ...ctx.info, state: 'success', accountId: account.id };
    delete ctx.info.error;
    this.emitLogin(ctx);
  }

  /**
   * After `copilot login` exited 0: the account is created (`appOwned`, `needsNaming`, identity empty, flags all false) or, for a
   * re-login, marked ready. No probe, no config.json stat, no principal comparison — success is the runner's exit 0.
   */
  private async completeCopilotLogin(ctx: LoginContext): Promise<void> {
    let account: Account;
    if (ctx.reloginAccountId !== undefined) {
      const a = this.accounts.find((x) => x.id === ctx.reloginAccountId);
      if (!a) throw new Error('The account was removed while signing in');
      delete a.signInLost;
      a.status = 'ready';
      delete a.statusDetail;
      a.lastCheckedAt = this.now();
      account = a;
    } else {
      const taken = this.accounts.map((a) => a.alias);
      const alias = ctx.alias !== undefined && !taken.includes(ctx.alias)
        ? ctx.alias
        : proposeCopilotAlias({ configDir: ctx.configDir, identity: {} }, taken);
      account = {
        id: this.newId(), alias, color: colorForIndex(this.accounts.length), configDir: ctx.configDir, origins: [{ kind: 'createdByApp' }],
        appOwned: ctx.createdDir, identity: {}, kind: 'unknown', status: 'ready', flags: { ...COPILOT_FLAGS }, tierWeight: 1, addedAt: this.now(),
        monogram: accountMonogram(alias), provider: 'copilot',
        needsNaming: true,
      };
      this.add(account);
    }
    this.recomputeDuplicates();
    this.o.activity?.add({ kind: 'account_connected', text: `Connected ${account.alias}`, accountId: account.id });
    this.changed();
    ctx.info = { ...ctx.info, state: 'success', accountId: account.id };
    delete ctx.info.error;
    this.emitLogin(ctx);
  }

  /**
   * After `codex login` exited 0: the probe must find the sign-in (TF 13.5: a signed-out home only fails later, in a turn). Then the account
   * is created (`appOwned`, `needsNaming`, alias `codex-<slug>`) or, for a re-login, updated. A re-login that came back as another email
   * fails and says so, as a Claude and a Grok one do, and so does one whose probe named no one: it cannot tell whose sign-in the home holds.
   */
  private async completeCodexLogin(ctx: LoginContext): Promise<void> {
    const reloginOf = ctx.reloginAccountId !== undefined ? this.accounts.find((x) => x.id === ctx.reloginAccountId) : undefined;
    const result = await this.runCodexProbe(ctx.configDir, reloginOf?.id);
    if (!result.signedIn) {
      throw new Error(`Sign-in finished, but codex reports no sign-in in this home${result.error ? `: ${result.error}` : ''}`);
    }
    const identity = result.identity ?? {};
    let account: Account;
    if (ctx.reloginAccountId !== undefined) {
      const a = this.accounts.find((x) => x.id === ctx.reloginAccountId);
      if (!a) throw new Error('The account was removed while signing in');
      if (!result.identity) {
        throw new Error(`Sign-in finished, but codex could not be checked${result.error ? `: ${result.error}` : ''}. Try Reconnect again.`);
      }
      const was = a.identity;
      if (was.email && identity.email && was.email.toLowerCase() !== identity.email.toLowerCase()) {
        // codex has already replaced the sign-in in this home: say so plainly (the Claude rule, TF 1.9).
        a.status = 'error';
        a.statusDetail = `The home is now signed in to a different OpenAI account (${identity.email}) instead of ${was.email}. Sign in again with the original account.`;
        a.lastCheckedAt = this.now();
        this.changed();
        throw new Error(a.statusDetail);
      }
      this.applyCodexProbe(a, result, true);
      delete a.signInLost;   // signed in again through MuxCode, as the same OpenAI account (§5.6)
      account = a;
    } else {
      const taken = this.accounts.map((a) => a.alias);
      const alias = ctx.alias !== undefined && !taken.includes(ctx.alias) ? ctx.alias : proposeCodexAlias({ configDir: ctx.configDir, identity }, taken);
      account = {
        id: this.newId(), alias, color: colorForIndex(this.accounts.length), configDir: ctx.configDir, origins: [{ kind: 'createdByApp' }],
        appOwned: ctx.createdDir, identity: {}, kind: 'unknown', status: 'ready', flags: { ...CODEX_FLAGS }, tierWeight: 1, addedAt: this.now(),
        monogram: accountMonogram(alias), provider: 'codex',
        needsNaming: true,
      };
      this.applyCodexProbe(account, result, true);
      this.add(account);
    }
    this.recomputeDuplicates();
    this.o.activity?.add({ kind: 'account_connected', text: `Connected ${account.alias}`, accountId: account.id });
    this.changed();
    this.reportCodexProbe(account.id, result);
    ctx.info = { ...ctx.info, state: 'success', accountId: account.id };
    delete ctx.info.error;
    this.emitLogin(ctx);
  }

  /** Removes a dir created for a failed/cancelled attempt once the CLI has exited, if it still holds no credentials. */
  private cleanupLogin(ctx: LoginContext): Promise<void> {
    ctx.cleanup ??= (async () => {
      await this.runnerOf(ctx).waitForExit(ctx.attemptId);
      const dir = ctx.configDir;
      if (!ctx.createdDir || dir === null) return;
      if (this.accounts.some((a) => a.configDir === dir)) return;
      if (await this.holdsCredentials(dir, ctx.provider)) return;
      const st = await fsp.lstat(dir).catch(() => undefined);
      if (!st?.isDirectory()) return;
      const real = await fsp.realpath(dir).catch(() => dir);
      await fsp.rm(dir, { recursive: true, force: true });
      // A Claude profile may have left a legacy `<dir>.lock` beside it; a Grok, Copilot or Codex home keeps its locks inside.
      if (!runsOnDriver(ctx.provider)) await fsp.rm(`${real}.lock`, { recursive: true, force: true });
    })().catch(() => undefined);
    return ctx.cleanup;
  }

  /**
   * Whether a dir holds a sign-in. Grok: `<dir>/auth.json` is there in any form (lstat only, never opened, §0 rule 1). Copilot:
   * `<dir>/config.json` the same way (copilotConfigFileHeld; the file is never opened). Codex: `<dir>/auth.json` the same way
   * (codexAuthFileHeld). An error other than "not there" counts as held, so a failed attempt's home is only removed when it surely holds none.
   */
  private async holdsCredentials(dir: string, provider?: 'grok' | 'copilot' | 'codex'): Promise<boolean> {
    if (provider === 'grok') {
      return fsp.lstat(path.join(dir, GROK_AUTH_FILE)).then(() => true, (e: NodeJS.ErrnoException) => e?.code !== 'ENOENT');
    }
    if (provider === 'copilot') return copilotConfigFileHeld(dir);
    if (provider === 'codex') return codexAuthFileHeld(dir);
    const gc = parseGlobalConfig(await readTextOrNull(path.join(dir, '.claude.json')));
    if (gc && isObject(gc.oauthAccount)) return true;
    if (await fsp.access(path.join(dir, '.credentials.json')).then(() => true, () => false)) return true;
    return this.o.keychain.itemExists(credentialsServiceName(dir), this.o.user).catch(() => true);
  }

  /** accounts.openLoginUrl: opens the captured sign-in URL with openExternal (Grok: x.ai only; Copilot: the GitHub device page only; Codex: isCodexSignInUrl only). */
  async openLoginUrl(attemptId: string): Promise<void> {
    const ctx = this.logins.get(attemptId);
    if (ctx?.provider === 'copilot') {
      const runner = this.runnerOf(ctx);
      const attempt = runner.get(attemptId);
      if (attempt && FINAL_LOGIN_STATES.has(attempt.state)) throw new Error('This sign-in attempt has already ended');
      const url = runner.urlToOpen(attemptId);
      if (!url) throw new Error('The verification page is not known yet');
      if (!isCopilotDeviceUrl(url)) throw new Error('Refusing to open a verification page that is not the GitHub device page');
      await this.o.openExternal(url);
      return;
    }
    if (ctx?.provider === 'codex') {
      const runner = this.runnerOf(ctx);
      const attempt = runner.get(attemptId);
      if (attempt && FINAL_LOGIN_STATES.has(attempt.state)) throw new Error('This sign-in attempt has already ended');
      const url = runner.urlToOpen(attemptId);
      if (!url) throw new Error('The sign-in page is not known yet');
      if (!isCodexSignInUrl(url)) throw new Error("Refusing to open a sign-in page that is not OpenAI's");
      await this.o.openExternal(url);
      return;
    }
    if (ctx?.provider === 'grok') {
      const runner = this.runnerOf(ctx);
      const attempt = runner.get(attemptId);
      if (attempt && FINAL_LOGIN_STATES.has(attempt.state)) throw new Error('This sign-in attempt has already ended');
      const url = runner.urlToOpen(attemptId);
      if (!url) throw new Error('The verification page is not known yet');
      if (!isGrokVerificationUrl(url)) throw new Error('Refusing to open a verification page that is not https on x.ai');
      await this.o.openExternal(url);
      return;
    }
    const attempt = this.o.login.get(attemptId);
    if (attempt && FINAL_LOGIN_STATES.has(attempt.state)) throw new Error('This sign-in attempt has already ended');
    const url = this.o.login.urlToOpen(attemptId);
    if (!url) throw new Error('The sign-in link is not ready yet');
    if (!/^https:\/\//i.test(url)) throw new Error('Refusing to open a non-https sign-in link');
    await this.o.openExternal(url);
  }

  /** accounts.submitLoginCode: manual paste fallback (`code#state`). A Grok attempt has none (typed at xAI); a Copilot attempt neither (typed at GitHub), nor a Codex one (typed at OpenAI). */
  async submitLoginCode(attemptId: string, code: string): Promise<void> {
    const provider = this.logins.get(attemptId)?.provider;
    if (provider === 'grok') throw new Error(GROK_NO_CODE_TO_PASTE);
    if (provider === 'copilot') throw new Error(COPILOT_NO_CODE_TO_PASTE);
    if (provider === 'codex') throw new Error(CODEX_NO_CODE_TO_PASTE);
    this.o.login.submitCode(attemptId, code);
  }

  /** accounts.cancelLogin: kills the login process; removes the dir if it was created for this attempt and is still empty of credentials. */
  async cancelLogin(attemptId: string): Promise<void> {
    const ctx = this.logins.get(attemptId);
    const runner = this.runnerOf(ctx);
    runner.cancel(attemptId);
    await runner.waitForExit(attemptId);
    if (ctx && (ctx.info.state === 'cancelled' || ctx.info.state === 'error')) await this.cleanupLogin(ctx);
  }

  // ---- v2 ----

  /**
   * accounts.setDefault: settings.defaultAccountId = accountId (null clears). Rejects for an unknown id, and for a Grok account in v1:
   * the default is where a new session, a routine and a shell alias start, all of them Claude's (§2e, §5.8 Grok fences).
   */
  async setDefault(accountId: AccountId | null): Promise<AppSettings> {
    if (accountId === null) return this.o.updateSettings({ defaultAccountId: undefined });
    const a = this.find(accountId);
    if (providerOf(a) === 'grok') throw new Error(GROK_NO_DEFAULT);   // the words its greyed choice shows (defaultAccountUnavailable)
    if (providerOf(a) === 'copilot') throw new Error(COPILOT_NO_DEFAULT);
    if (providerOf(a) === 'codex') throw new Error(CODEX_NO_DEFAULT);
    return this.o.updateSettings({ defaultAccountId: accountId });
  }

  /** accounts.previewShellAlias: null for the default profile (configDir null). aliasName defaults to the account alias. */
  async previewShellAlias(accountId: AccountId, aliasName?: string): Promise<ShellAliasPreview | null> {
    const a = this.find(accountId);
    this.claudeOnly(a, 'add a shell alias for');
    if (a.configDir === null) return null;
    const name = aliasName ?? a.alias;
    if (!ALIAS_RE.test(name)) throw new Error(`Alias ${JSON.stringify(name)} must be 1–32 lowercase letters, digits or '-'`);
    const preview = this.o.shellAliases?.preview ?? previewShellAlias;
    return preview({ aliasName: name, configDir: a.configDir, home: this.home, shell: this.o.baseEnv().SHELL });
  }

  /** accounts.installShellAlias: installs `<alias>` for the account (rejects for the default profile), stores Account.shellAlias, emits 'changed'. */
  async installShellAlias(accountId: AccountId): Promise<ShellAliasInfo> {
    const a = this.find(accountId);
    this.claudeOnly(a, 'add a shell alias for');
    if (a.configDir === null) throw new Error('The default profile needs no shell alias: plain `claude` already uses it');
    const install = this.o.shellAliases?.install ?? installShellAlias;
    const info = await install({ aliasName: a.alias, configDir: a.configDir, home: this.home, shell: this.o.baseEnv().SHELL });
    const current = this.accounts.find((x) => x.id === accountId);
    if (current) {
      current.shellAlias = { ...info };
      this.changed();
    }
    return info;
  }

  /** accounts.mcpServers: listMcpServers for the account's profile (+ cwd); caches the cwd-less list in Account.mcpServers. */
  async mcpServers(accountId: AccountId, cwd?: string): Promise<McpServerInfo[]> {
    const a = this.find(accountId);
    // listMcpServers reads a Claude profile. A Grok, Copilot or Codex `null` would read ~/.claude's. Those homes' own servers are not listed yet.
    if (runsOnDriver(providerOf(a))) return [];
    const list = this.o.listMcpServers ?? listMcpServers;
    const servers = await list({ configDir: a.configDir, home: this.home, cwd });
    if (cwd === undefined) {
      const current = this.accounts.find((x) => x.id === accountId);
      if (current && JSON.stringify(current.mcpServers ?? null) !== JSON.stringify(servers)) {
        current.mcpServers = servers.map((s) => ({ ...s }));
        this.changed();
      }
    }
    return servers;
  }

  /** Writes pending changes of each file; a provider file first while accounts.json still holds entries moved to it. */
  async flush(): Promise<void> {
    if (this.pendingMoves.length > 0) await this.confirmMoves();
    if (this.pendingCopilotMoves.length > 0) await this.confirmCopilotMoves();
    if (this.pendingCodexMoves.length > 0) await this.confirmCodexMoves();
    await Promise.all([this.o.store.flush(), this.grokStore.flush(), this.copilotStore.flush(), this.codexStore.flush()]);
  }

  /** Cancels running logins and flushes. */
  async dispose(): Promise<void> {
    const running = [...this.logins.values()].filter((c) => !FINAL_LOGIN_STATES.has(c.info.state) || c.completing || c.cleanup);
    for (const c of running) this.runnerOf(c).cancel(c.attemptId);
    await Promise.all(running.map(async (c) => {
      await this.runnerOf(c).waitForExit(c.attemptId);
      await c.completing?.catch(() => undefined);
      await c.cleanup;
    }));
    await this.flush();
  }
}
