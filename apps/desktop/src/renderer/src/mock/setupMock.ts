// Mock: first launch + sign-in (setup.*, accounts.beginLogin/openLoginUrl/submitLoginCode/cancelLogin/confirmNaming, shell aliases).
// Like AccountService, a new account from a sign-in carries `needsNaming` until accounts.update(alias) or confirmNaming.
// Owner: renderer-onboarding. Placeholder data only (see data.ts).
//
// Visual-QA knobs, read once from the URL hash query when the mock is created (browser only; tests get the defaults):
//   scan=many    six candidates: ready, ready + org policy, plaintext credentials, needs sign-in, API key override, duplicate;
//                plus an orphaned keychain item
//   scan=none    no Claude profiles and no repositories on this machine
//   scan=error   setup.scan rejects
//   scan=slow    setup.scan takes 4 s (skeleton rows)
//   login=error  every sign-in fails after the login delay
//   login=manual sign-in never completes by itself; pasting a code completes it ("bad…" is rejected like the CLI does)
// A Grok sign-in (`provider: 'grok'`, or a re-login of a Grok account) works only where a grok was resolved (the `grok` scenario;
// otherwise GROK_SIGN_IN_UNAVAILABLE): the device code and grok's text arrive, then it completes
// after the login delay like AccountService (a new app-owned home, needsNaming); there is no code to paste.
// A Copilot sign-in (`provider: 'copilot'`, or a re-login of a Copilot account) is the same shape on GitHub's device page,
// and only where data.copilotBinary is set (otherwise COPILOT_SIGN_IN_UNAVAILABLE). It writes no config.json and no usage snapshot.
// A Codex sign-in (`provider: 'codex'`, or a re-login of a Codex account) needs data.codexBinary (otherwise CODEX_SIGN_IN_UNAVAILABLE):
// the browser page by default, a device code with `codexDeviceCode`. A new account gets one weekly window, as the Pro plan showed (TF 13.11).

import type { Account, ScanCandidate, ScanResult } from '@shared/models';
import type { LoginAttemptInfo, MuxApi } from '@shared/ipc';
import { ACCOUNT_COLORS, ALIAS_RE, accountMonogram } from '@shared/accounts';
import { runsOnDriver, CODEX_NO_CODE_TO_PASTE, CODEX_SIGN_IN_UNAVAILABLE, COPILOT_NO_CODE_TO_PASTE, COPILOT_SIGN_IN_UNAVAILABLE, GROK_NO_CODE_TO_PASTE, GROK_SIGN_IN_UNAVAILABLE, providerOf } from '@shared/providers';
import { parseHash } from '../lib/router';
import type { MockContext } from './context';
import { DAY, MIN, MOCK_CODEX_MODELS, MOCK_GROK_MODELS, accountFlags, usageSnapshot } from './data';

/** The mock's device code, and grok login's text around it (TF 10.12, placeholders). */
export const MOCK_GROK_CODE = 'MOCK-2468';
const MOCK_GROK_URL = `https://accounts.x.ai/oauth2/device?user_code=${MOCK_GROK_CODE}`;
const MOCK_GROK_OUTPUT = [
  'To sign in, open this URL in your browser:', '', `  ${MOCK_GROK_URL}`, '', 'Confirm this code in your browser:', '', `  ${MOCK_GROK_CODE}`, '',
  "Only continue with a code you requested. Don't share it with anyone.", '', 'Waiting for authorization...',
].join('\n');

/** The mock's Copilot device code (GitHub's device page, not xAI's). */
export const MOCK_COPILOT_CODE = 'ABCD-1234';
const MOCK_COPILOT_URL = 'https://github.com/login/device';
const MOCK_COPILOT_OUTPUT = `Open ${MOCK_COPILOT_URL} and enter code ${MOCK_COPILOT_CODE}`;

/** The mock's Codex device code and its two pages (TF 13.3, placeholders). */
export const MOCK_CODEX_CODE = 'WXYZ-5678';
const MOCK_CODEX_DEVICE_URL = 'https://auth.openai.com/codex/device';
const MOCK_CODEX_BROWSER_URL = 'https://auth.openai.com/oauth/authorize?client_id=mock';

/** main's LoginRunner.isValidEmailHint: no whitespace/control characters, one `@`, no leading `-` (≤ 320 characters). */
const EMAIL_HINT_RE = /^[^\s\x00-\x1f\x7f@-][^\s\x00-\x1f\x7f@]*@[^\s\x00-\x1f\x7f@]+$/;

const ALIAS_MARKER = '# added by MuxCode';
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'account';

export interface SetupMockKnobs {
  scan?: 'many' | 'none' | 'error' | 'slow';
  login?: 'error' | 'manual';
}

function readKnobs(): SetupMockKnobs {
  if (typeof window === 'undefined' || !window.location) return {};
  const q = parseHash(window.location.hash).query;
  const scan = q.scan;
  const login = q.login;
  return {
    scan: scan === 'many' || scan === 'none' || scan === 'error' || scan === 'slow' ? scan : undefined,
    login: login === 'error' || login === 'manual' ? login : undefined,
  };
}

export interface SetupMock {
  setup: MuxApi['setup'];
  accounts: Pick<MuxApi['accounts'], 'beginLogin' | 'openLoginUrl' | 'submitLoginCode' | 'cancelLogin' | 'previewShellAlias' | 'installShellAlias' | 'confirmNaming'>;
}

export function createSetupMock(ctx: MockContext, knobs: SetupMockKnobs = readKnobs()): SetupMock {
  const { data, home: HOME } = ctx;

  /** Extra machine profiles for `scan=many` (never importable into the default data unless selected). */
  const extraProfiles = (): { profile: Account; extra: Partial<ScanCandidate> }[] => {
    const base = (id: string, alias: string, configDir: string, email: string | undefined, over: Partial<Account>): Account => ({
      id, alias, monogram: accountMonogram(alias), color: ACCOUNT_COLORS[0]!, configDir, origins: [{ kind: 'discoveredDir' }], appOwned: false,
      identity: email ? { email, organizationType: 'claude_pro', subscriptionType: 'pro' } : {}, planLabel: email ? 'Pro' : undefined,
      kind: email ? 'personal' : 'unknown', status: 'ready', flags: accountFlags(), tierWeight: 1, mcpServers: [], addedAt: ctx.t0, ...over,
    });
    const [, work, client, ops] = data.machineProfiles;
    return [
      {
        profile: base('acc-scan-client', 'claude-client', `${HOME}/.claude-client`, client?.identity.email, {
          status: 'plaintext_credentials', flags: accountFlags({ plaintextCredentials: true, keychainItem: false }),
        }),
        // TF 1.3 hash of the placeholder path '/Users/alex/.claude-client'
        extra: { keychainService: 'Claude Code-credentials-1309f6b5', sessionCount: 18, newestSessionAt: ctx.now() - 2 * DAY, warnings: ['Credentials are stored in plaintext (.credentials.json), not in the macOS Keychain'] },
      },
      {
        profile: base('acc-scan-ops', 'claude-ops', `${HOME}/.claude-ops`, ops?.identity.email, {
          status: 'needs_signin', flags: accountFlags({ keychainItem: false }), kind: 'organization', planLabel: 'Team',
          identity: { ...ops?.identity },
        }),
        // TF 1.3 hash of the placeholder path '/Users/alex/.claude-ops'
        extra: {
          keychainService: 'Claude Code-credentials-fde733cf', sessionCount: 4, newestSessionAt: ctx.now() - 12 * DAY,
          authStatus: { loggedIn: false, exitCode: 1 }, warnings: [],
        },
      },
      {
        profile: base('acc-scan-api', 'claude-api', `${HOME}/.config/claude-api`, undefined, {
          status: 'subscription_overridden', flags: accountFlags({ apiKeyOverride: true, keychainItem: false }),
        }),
        extra: {
          keychainService: 'Claude Code-credentials-75b70600', // placeholder path '/Users/alex/.config/claude-api'
          sessionCount: 0, authStatus: { loggedIn: true, authMethod: 'api_key_helper', apiKeySource: 'apiKeyHelper', exitCode: 0 },
          warnings: ['settings.json apiKeyHelper overrides the Claude subscription'],
        },
      },
      {
        profile: base('acc-scan-dup', 'claude-work-2', `${HOME}/.config/claude-work`, work?.identity.email, {
          status: 'duplicate', identity: { ...work?.identity }, kind: 'organization', planLabel: work?.planLabel,
        }),
        // TF 1.3 hash of the placeholder path '/Users/alex/.config/claude-work'
        extra: { keychainService: 'Claude Code-credentials-cc12d3e0', sessionCount: 2, duplicateOfKey: `${HOME}/.claude-work`, warnings: ['Same Claude account as claude-work'] },
      },
    ];
  };

  const scanResult = (): ScanResult => {
    const candidate = (a: Account, extra: Partial<ScanCandidate>): ScanCandidate => {
      const imported = data.accounts.find((x) => x.configDir === a.configDir);
      return {
        key: a.configDir ?? '<default>', configDir: a.configDir, origins: a.origins, exists: true, keychainService: 'Claude Code-credentials',
        identity: a.identity, proposedAlias: imported?.alias ?? a.alias, planLabel: a.planLabel, kind: a.kind, status: a.status, flags: a.flags,
        sessionCount: 0, warnings: [], alreadyImportedAccountId: imported?.id, ...extra,
      };
    };
    const [personal, work] = data.machineProfiles;
    const result: ScanResult = {
      scannedAt: ctx.now(), binary: data.binary, orphanKeychainServices: [], git: data.git, recentRepos: data.recentRepos, reposRoot: `${HOME}/Projects`,
      ...(data.grokBinary ? { grokBinary: data.grokBinary } : {}),
      ...(data.copilotBinary ? { copilotBinary: data.copilotBinary } : {}),
      ...(data.codexBinary ? { codexBinary: data.codexBinary } : {}),
      candidates: [
        candidate(personal!, {
          authStatus: { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: personal!.identity.email, subscriptionType: 'max', configDirectory: `${HOME}/.claude`, exitCode: 0 },
          sessionCount: 212, newestSessionAt: ctx.now() - 18 * MIN,
        }),
        candidate(work!, {
          // TF 1.3 test vector: '/Users/alex/.claude-work' -> suffix c381b4cb
          keychainService: 'Claude Code-credentials-c381b4cb',
          authStatus: { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: work!.identity.email, orgName: 'Acme Ltd', subscriptionType: 'team', configDirectory: `${HOME}/.claude-work`, exitCode: 0 },
          sessionCount: 33, newestSessionAt: ctx.now() - 20 * MIN, warnings: ['Organization policy limits present (policy-limits.json)'],
        }),
      ],
    };
    if (knobs.scan === 'many') {
      for (const { profile, extra } of extraProfiles()) result.candidates.push(candidate(profile, extra));
      // TF 1.3 test vector: the trailing-slash spelling '/Users/alex/.claude-work/' -> 6dad957d, an item no candidate matches
      result.orphanKeychainServices = ['Claude Code-credentials-6dad957d'];
    }
    if (knobs.scan === 'none') {
      result.candidates = [];
      result.recentRepos = [];
      result.reposRoot = undefined;
    }
    return result;
  };

  type MockAttempt = LoginAttemptInfo & { timer?: ReturnType<typeof setTimeout>; alias?: string; reloginAccountId?: string; emailHint?: string };
  const logins = new Map<string, MockAttempt>();
  const publishLogin = (a: MockAttempt) => {
    const { attemptId, configDir, state, url, error, accountId, provider, userCode, outputTail } = a;
    ctx.emit({
      type: 'login.changed',
      attempt: { attemptId, configDir, state, url, error, accountId, ...(provider ? { provider, userCode, outputTail } : {}) },
    });
  };
  const ended = (a: MockAttempt) => a.state === 'success' || a.state === 'error' || a.state === 'cancelled';

  const completeLogin = (attempt: MockAttempt) => {
    if (ended(attempt)) return;
    if (attempt.timer) clearTimeout(attempt.timer);
    if (knobs.login === 'error') {
      attempt.state = 'error';
      attempt.error = 'Login failed: Request failed with status code 400';
      publishLogin(attempt);
      return;
    }
    attempt.state = 'success';
    attempt.error = undefined;
    const relogin = attempt.reloginAccountId ? ctx.accountById(attempt.reloginAccountId) : undefined;
    if (attempt.provider === 'grok' && !relogin) {
      // AccountService.completeGrokLogin: a new app-owned Grok home, alias grok-<slug>, the tier verbatim, weekly credits.
      const alias = attempt.alias!;
      const id = `acc-${ctx.uuid().slice(0, 8)}`;
      data.accounts.push({
        id, alias, monogram: accountMonogram(alias), color: ACCOUNT_COLORS[data.accounts.length % ACCOUNT_COLORS.length]!, configDir: attempt.configDir,
        origins: [{ kind: 'createdByApp' }], appOwned: true, provider: 'grok',
        identity: { accountUuid: '00000000-0000-7000-8000-00000000c002', email: `${slugify(alias)}@example.com`, subscriptionType: 'SuperGrok' },
        planLabel: 'SuperGrok', kind: 'personal', status: 'ready',
        flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false }, tierWeight: 1,
        models: MOCK_GROK_MODELS, mcpServers: [], addedAt: ctx.now(), lastCheckedAt: ctx.now(), needsNaming: true,
      });
      data.usage.push({
        accountId: id, probing: false,
        snapshot: { provider: 'grok', accountId: id, source: 'probe', observedAt: ctx.now(), subscriptionType: 'SuperGrok',
          windows: [{ key: 'seven_day', label: 'Weekly credits', usedPct: 0, resetsAt: ctx.now() + 6 * DAY }] },
      });
      attempt.accountId = id;
      ctx.logActivity({ kind: 'account_connected', text: `Connected ${alias}`, accountId: id });
      ctx.emitUsage();
    } else if (attempt.provider === 'copilot' && !relogin) {
      // A new app-owned Copilot home: empty identity, needsNaming, no usage windows and no config.json write.
      const alias = attempt.alias!;
      const id = `acc-${ctx.uuid().slice(0, 8)}`;
      data.accounts.push({
        id, alias, monogram: accountMonogram(alias), color: ACCOUNT_COLORS[data.accounts.length % ACCOUNT_COLORS.length]!, configDir: attempt.configDir,
        origins: [{ kind: 'createdByApp' }], appOwned: true, provider: 'copilot',
        identity: {}, kind: 'unknown', status: 'ready',
        flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false }, tierWeight: 1,
        mcpServers: [], addedAt: ctx.now(), lastCheckedAt: ctx.now(), needsNaming: true,
      });
      attempt.accountId = id;
      ctx.logActivity({ kind: 'account_connected', text: `Connected ${alias}`, accountId: id });
    } else if (attempt.provider === 'codex' && !relogin) {
      // A new app-owned Codex home: `account/read`'s email and plan, needsNaming, and a usage snapshot tagged 'codex' (TF 13.3, 13.11).
      const alias = attempt.alias!;
      const id = `acc-${ctx.uuid().slice(0, 8)}`;
      data.accounts.push({
        id, alias, monogram: accountMonogram(alias), color: ACCOUNT_COLORS[data.accounts.length % ACCOUNT_COLORS.length]!, configDir: attempt.configDir,
        origins: [{ kind: 'createdByApp' }], appOwned: true, provider: 'codex',
        identity: { email: `${slugify(alias)}@example.com` }, planLabel: 'Pro', kind: 'personal', status: 'ready',
        flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false }, tierWeight: 1,
        models: MOCK_CODEX_MODELS, mcpServers: [], addedAt: ctx.now(), lastCheckedAt: ctx.now(), needsNaming: true,
      });
      data.usage.push({
        accountId: id, probing: false,
        snapshot: { provider: 'codex', accountId: id, source: 'probe', observedAt: ctx.now(),
          windows: [{ key: 'seven_day', label: 'Weekly limit', usedPct: 0, resetsAt: ctx.now() + 6 * DAY }] },
      });
      attempt.accountId = id;
      ctx.logActivity({ kind: 'account_connected', text: `Connected ${alias}`, accountId: id });
      ctx.emitUsage();
    } else if (relogin) {
      relogin.status = 'ready';
      relogin.statusDetail = undefined;
      relogin.lastCheckedAt = ctx.now();
      relogin.flags = { ...relogin.flags, keychainItem: !runsOnDriver(providerOf(relogin)) };   // a Grok home has no keychain item (TF 10.3)
      if (providerOf(relogin) === 'claude') relogin.signInEndsAt = ctx.now() + 30 * DAY;   // a new claude.ai login's chain (TF 1.6)
      attempt.accountId = relogin.id;
    } else {
      const alias = attempt.alias!;
      const id = `acc-${ctx.uuid().slice(0, 8)}`;
      const email = attempt.emailHint ?? `${slugify(alias)}@example.com`;
      data.accounts.push({
        id, alias, monogram: accountMonogram(alias), color: ACCOUNT_COLORS[data.accounts.length % ACCOUNT_COLORS.length]!, configDir: attempt.configDir,
        origins: [{ kind: 'createdByApp' }], appOwned: true,
        identity: { accountUuid: ctx.uuid(), organizationUuid: ctx.uuid(), email, organizationType: 'claude_pro', subscriptionType: 'pro' },
        planLabel: 'Pro', kind: 'personal', status: 'ready', flags: accountFlags(), tierWeight: 1, models: data.models, mcpServers: [],
        signInEndsAt: ctx.now() + 30 * DAY, addedAt: ctx.now(), lastCheckedAt: ctx.now(), needsNaming: true,
      });
      data.usage.push({ accountId: id, probing: false, snapshot: usageSnapshot(id, 0, 12, null, ctx.now() + 5 * DAY, ctx.now()) });
      attempt.accountId = id;
      ctx.logActivity({ kind: 'account_connected', text: `Connected ${alias}`, accountId: id });
      ctx.emitUsage();
    }
    ctx.emitAccounts();
    publishLogin(attempt);
  };

  /** Next free `claude-<n>` (the mock's stand-in for naming.proposeAlias). */
  const proposeAlias = () => {
    const taken = new Set(data.accounts.map((a) => a.alias));
    for (let n = data.accounts.length + 1; ; n++) if (!taken.has(`claude-${n}`)) return `claude-${n}`;
  };

  const aliasLine = (alias: string, configDir: string) =>
    `alias ${alias}='CLAUDE_CONFIG_DIR="${configDir.startsWith(`${HOME}/`) ? `$HOME/${configDir.slice(HOME.length + 1)}` : configDir}" command claude'  ${ALIAS_MARKER}`;

  return {
    setup: {
      scan: async () => {
        await ctx.sleep(knobs.scan === 'slow' ? 4000 : 400);
        if (knobs.scan === 'error') return ctx.fail('Claude Code did not answer `auth status` within 10 s');
        return ctx.reply(scanResult());
      },
      importCandidates: (selection) => {
        const pool = knobs.scan === 'many' ? [...data.machineProfiles, ...extraProfiles().map((x) => x.profile)] : data.machineProfiles;
        // Like AccountService.importCandidates: validate the whole selection first (ALIAS_RE, unique final aliases), change nothing on error.
        const keys = new Set(selection.map((s) => s.key));
        const finalAliases = [
          ...data.accounts.filter((a) => !keys.has(a.configDir ?? '<default>')).map((a) => a.alias),
          ...selection.map((s) => s.alias),
        ];
        for (const s of selection) {
          if (!ALIAS_RE.test(s.alias)) return ctx.fail(`Invalid alias: ${s.alias}`);
          if (finalAliases.filter((a) => a === s.alias).length > 1) return ctx.fail(`Alias ${s.alias} is already used by another account`);
        }
        for (const s of selection) {
          let a = data.accounts.find((x) => (x.configDir ?? '<default>') === s.key);
          if (!a) {
            const profile = pool.find((x) => (x.configDir ?? '<default>') === s.key);
            if (!profile) continue;
            a = { ...structuredClone(profile), color: ACCOUNT_COLORS[data.accounts.length % ACCOUNT_COLORS.length]!, addedAt: ctx.now() };
            data.accounts.push(a);
            if (a.status === 'ready' && !data.usage.some((u) => u.accountId === a!.id)) {
              data.usage.push({ accountId: a.id, probing: false, snapshot: usageSnapshot(a.id, 8, 30, ctx.now() + 3 * 60 * MIN, ctx.now() + 4 * DAY, ctx.now()) });
            }
            data.settings.defaultAccountId ??= a.id;
          }
          a.alias = s.alias;
          a.monogram = accountMonogram(s.alias);
          delete a.needsNaming;
          if (s.color) a.color = s.color;
        }
        ctx.emitAccounts();
        ctx.emitUsage();
        return ctx.reply(data.accounts);
      },
      completeOnboarding: () => {
        data.settings = { ...data.settings, onboardingComplete: true };
        return ctx.reply(undefined);
      },
    },

    accounts: {
      beginLogin: (opts) => {
        if (opts.provider !== undefined && !runsOnDriver(opts.provider)) return ctx.fail(`Unknown provider ${JSON.stringify(opts.provider)}`);
        // Copilot before Grok: an omitted provider plus a Copilot account must not fall into Claude or Grok. Explicit 'grok' stays Grok.
        if (opts.provider === 'copilot' || (opts.provider !== 'grok' && opts.reloginAccountId !== undefined && providerOf(ctx.findAccount(opts.reloginAccountId)) === 'copilot')) {
          if (!data.copilotBinary) return ctx.fail(COPILOT_SIGN_IN_UNAVAILABLE);
          const named = opts.reloginAccountId ? ctx.findAccount(opts.reloginAccountId) : undefined;
          const relogin = providerOf(named) === 'copilot' ? named : undefined;
          if (relogin && [...logins.values()].some((a) => a.reloginAccountId === relogin.id && !ended(a))) {
            return ctx.fail(`A sign-in is already running for ${relogin.alias}`);
          }
          const taken = new Set(data.accounts.map((a) => a.alias));
          let alias = 'copilot-personal';
          for (let n = 2; taken.has(alias); n++) alias = `copilot-${n}`;
          const attemptId = ctx.uuid();
          const configDir = relogin ? (relogin.configDir ?? `${HOME}/.copilot`) : `${HOME}/.copilot-${alias.replace(/^copilot-/, '')}`;
          const attempt: MockAttempt = { attemptId, configDir, state: 'starting', alias, reloginAccountId: relogin?.id, provider: 'copilot' };
          logins.set(attemptId, attempt);
          setTimeout(() => {
            if (attempt.state !== 'starting') return;
            attempt.state = 'awaiting_browser';
            attempt.url = MOCK_COPILOT_URL;
            attempt.userCode = MOCK_COPILOT_CODE;
            attempt.outputTail = MOCK_COPILOT_OUTPUT;
            publishLogin(attempt);
          }, 150);
          if (knobs.login !== 'manual') attempt.timer = setTimeout(() => completeLogin(attempt), ctx.options.loginDelayMs);
          publishLogin(attempt);
          return ctx.reply({ attemptId, configDir, state: attempt.state, provider: 'copilot' });
        }
        // Codex the same way: an omitted provider plus a Codex account is Codex's flow. A browser page unless `codexDeviceCode` asks for a code.
        if (opts.provider === 'codex' || (opts.provider !== 'grok' && opts.reloginAccountId !== undefined && providerOf(ctx.findAccount(opts.reloginAccountId)) === 'codex')) {
          if (!data.codexBinary) return ctx.fail(CODEX_SIGN_IN_UNAVAILABLE);
          const named = opts.reloginAccountId ? ctx.findAccount(opts.reloginAccountId) : undefined;
          const relogin = providerOf(named) === 'codex' ? named : undefined;
          if (relogin && [...logins.values()].some((a) => a.reloginAccountId === relogin.id && !ended(a))) {
            return ctx.fail(`A sign-in is already running for ${relogin.alias}`);
          }
          const taken = new Set(data.accounts.map((a) => a.alias));
          let alias = 'codex-personal';
          for (let n = 2; taken.has(alias); n++) alias = `codex-${n}`;
          const attemptId = ctx.uuid();
          const configDir = relogin ? (relogin.configDir ?? `${HOME}/.codex`) : `${HOME}/.codex-${alias.replace(/^codex-/, '')}`;
          const attempt: MockAttempt = { attemptId, configDir, state: 'starting', alias, reloginAccountId: relogin?.id, provider: 'codex' };
          logins.set(attemptId, attempt);
          setTimeout(() => {
            if (attempt.state !== 'starting') return;
            attempt.state = 'awaiting_browser';
            attempt.url = opts.codexDeviceCode ? MOCK_CODEX_DEVICE_URL : MOCK_CODEX_BROWSER_URL;
            if (opts.codexDeviceCode) attempt.userCode = MOCK_CODEX_CODE;
            publishLogin(attempt);
          }, 150);
          if (knobs.login !== 'manual') attempt.timer = setTimeout(() => completeLogin(attempt), ctx.options.loginDelayMs);
          publishLogin(attempt);
          return ctx.reply({ attemptId, configDir, state: attempt.state, provider: 'codex' });
        }
        const grokRelogin = opts.reloginAccountId ? ctx.findAccount(opts.reloginAccountId) : undefined;
        if (opts.provider === 'grok' || providerOf(grokRelogin) === 'grok') {
          // AccountService refuses a Grok sign-in without a grok resolved (§2e, §5.3b), before anything else.
          if (!data.grokBinary) return ctx.fail(GROK_SIGN_IN_UNAVAILABLE);
          const relogin = providerOf(grokRelogin) === 'grok' ? grokRelogin : undefined;
          if (relogin && [...logins.values()].some((a) => a.reloginAccountId === relogin.id && !ended(a))) {
            return ctx.fail(`A sign-in is already running for ${relogin.alias}`);
          }
          const taken = new Set(data.accounts.map((a) => a.alias));
          let alias = 'grok-personal';
          for (let n = 2; taken.has(alias); n++) alias = `grok-${n}`;
          const attemptId = ctx.uuid();
          const configDir = relogin ? (relogin.configDir ?? `${HOME}/.grok`) : `${HOME}/.grok-${alias.replace(/^grok-/, '')}`;
          const attempt: MockAttempt = { attemptId, configDir, state: 'starting', alias, reloginAccountId: relogin?.id, provider: 'grok' };
          logins.set(attemptId, attempt);
          setTimeout(() => {
            if (attempt.state !== 'starting') return;
            attempt.state = 'awaiting_browser';
            attempt.url = MOCK_GROK_URL;
            attempt.userCode = MOCK_GROK_CODE;
            attempt.outputTail = MOCK_GROK_OUTPUT;
            publishLogin(attempt);
          }, 150);
          if (knobs.login !== 'manual') attempt.timer = setTimeout(() => completeLogin(attempt), ctx.options.loginDelayMs);
          publishLogin(attempt);
          return ctx.reply({ attemptId, configDir, state: attempt.state, provider: 'grok' });
        }
        // AccountService rejects an unusable email hint before creating anything (LoginRunner.isValidEmailHint).
        if (opts.emailHint !== undefined && !(opts.emailHint.length <= 320 && EMAIL_HINT_RE.test(opts.emailHint))) {
          return ctx.fail(`Not a usable email address for sign-in: ${JSON.stringify(opts.emailHint)}`);
        }
        const attemptId = ctx.uuid();
        const relogin = opts.reloginAccountId ? ctx.findAccount(opts.reloginAccountId) : undefined;
        // AccountService rejects a relogin while another sign-in runs for the same dir.
        if (relogin && [...logins.values()].some((a) => a.reloginAccountId === relogin.id && !ended(a))) {
          return ctx.fail(`A sign-in for ${relogin.alias} is already running`);
        }
        const alias = opts.alias ?? proposeAlias();
        // A default-profile relogin reports `<HOME>/.claude` for display only (ARCHITECTURE §5.6 LoginRunner.startWith(null)).
        const configDir = relogin
          ? (relogin.configDir ?? `${HOME}/.claude`)
          : `${data.settings.newAccountDirPrefix}${slugify(alias.replace(/^claude-/, ''))}`;
        const attempt: MockAttempt = { attemptId, configDir, state: 'starting', alias, reloginAccountId: relogin?.id, emailHint: opts.emailHint };
        logins.set(attemptId, attempt);
        setTimeout(() => {
          if (attempt.state !== 'starting') return;
          attempt.state = 'awaiting_browser';
          attempt.url = `https://claude.com/cai/oauth/authorize?code=true&client_id=mock&response_type=code&state=${attemptId}`;
          publishLogin(attempt);
        }, 150);
        if (knobs.login !== 'manual') attempt.timer = setTimeout(() => completeLogin(attempt), ctx.options.loginDelayMs);
        publishLogin(attempt);
        return ctx.reply({ attemptId, configDir, state: attempt.state, url: attempt.url, error: attempt.error, accountId: attempt.accountId });
      },
      openLoginUrl: (attemptId) => {
        const a = logins.get(attemptId);
        if (!a || ended(a)) return ctx.fail('This sign-in has already ended');
        if (a.url && typeof window !== 'undefined') window.open(a.url, '_blank', 'noopener');
        return ctx.reply(undefined);
      },
      submitLoginCode: (attemptId, code) => {
        const a = logins.get(attemptId);
        if (a?.provider === 'grok') return ctx.fail(GROK_NO_CODE_TO_PASTE);
        if (a?.provider === 'copilot') return ctx.fail(COPILOT_NO_CODE_TO_PASTE);
        if (a?.provider === 'codex') return ctx.fail(CODEX_NO_CODE_TO_PASTE);
        if (!a || ended(a)) return ctx.fail('This sign-in has already ended');
        if (!code.trim()) return ctx.fail('Paste the code from the browser');
        a.state = 'verifying';
        a.error = undefined;
        publishLogin(a);
        setTimeout(() => {
          if (ended(a)) return;
          if (/^bad/i.test(code.trim())) {
            // TF 1.8 step 6: the CLI rejects the line and keeps waiting (LoginRunner reports awaiting_code + error).
            a.state = 'awaiting_code';
            a.error = 'Invalid code. Please make sure the full code was copied.';
            publishLogin(a);
            return;
          }
          completeLogin(a);
        }, 400);
        return ctx.reply(undefined);
      },
      cancelLogin: (attemptId) => {
        const a = logins.get(attemptId);
        if (a && !ended(a)) {
          if (a.timer) clearTimeout(a.timer);
          a.state = 'cancelled';
          publishLogin(a);
        }
        return ctx.reply(undefined);
      },
      previewShellAlias: (accountId, aliasName) => {
        const a = ctx.findAccount(accountId);
        if (providerOf(a) === 'grok') return ctx.fail(`${a.alias} is a Grok account, and this build can't add a shell alias for a Grok account yet`);
        if (providerOf(a) === 'copilot') return ctx.fail(`${a.alias} is a Copilot account, and this build can't add a shell alias for a Copilot account yet`);
        if (providerOf(a) === 'codex') return ctx.fail(`${a.alias} is a Codex account, and this build can't add a shell alias for a Codex account yet`);
        if (a.configDir === null) return ctx.reply(null);
        const name = aliasName ?? a.alias;
        return ctx.reply({ aliasName: name, line: aliasLine(name, a.configDir), file: `${HOME}/.zshrc`, alreadyPresent: a.shellAlias?.name === name });
      },
      installShellAlias: (accountId) => {
        const a = ctx.findAccount(accountId);
        if (a.configDir === null) return ctx.fail('The default profile needs no alias');
        // shellAlias.installShellAlias rejects a same-named alias that launches another profile (writing nothing).
        const clash = data.accounts.find((o) => o.id !== a.id && o.shellAlias?.name === a.alias);
        if (clash) return ctx.fail(`The alias ${a.alias} in ~/.zshrc already launches ${clash.configDir ?? '~/.claude'}; pick another alias`);
        if (a.shellAlias?.name !== a.alias) a.shellAlias = { name: a.alias, file: `${HOME}/.zshrc`, line: 40, installedByApp: true };
        ctx.emitAccounts();
        return ctx.reply(a.shellAlias);
      },
      confirmNaming: (id) => {
        // AccountService.confirmNaming: keeps the alias, clears needsNaming (emits only when it was set).
        const a = ctx.findAccount(id);
        if (a.needsNaming) {
          delete a.needsNaming;
          ctx.emitAccounts();
        }
        return ctx.reply(a);
      },
    },
  };
}
