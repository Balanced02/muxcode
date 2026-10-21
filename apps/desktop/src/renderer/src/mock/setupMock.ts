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

import type { Account, ScanCandidate, ScanResult } from '@shared/models';
import type { LoginAttemptInfo, MuxApi } from '@shared/ipc';
import { ACCOUNT_COLORS, ALIAS_RE, accountMonogram } from '@shared/accounts';
import { GROK_SIGN_IN_UNAVAILABLE } from '@shared/providers';
import { parseHash } from '../lib/router';
import type { MockContext } from './context';
import { DAY, MIN, accountFlags, usageSnapshot } from './data';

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
    const { attemptId, configDir, state, url, error, accountId } = a;
    ctx.emit({ type: 'login.changed', attempt: { attemptId, configDir, state, url, error, accountId } });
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
    if (relogin) {
      relogin.status = 'ready';
      relogin.statusDetail = undefined;
      relogin.lastCheckedAt = ctx.now();
      relogin.flags = { ...relogin.flags, keychainItem: true };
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
        addedAt: ctx.now(), lastCheckedAt: ctx.now(), needsNaming: true,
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
        // AccountService refuses a Grok sign-in until this build has one (§2e), before anything else.
        if (opts.provider !== undefined) return ctx.fail(opts.provider === 'grok' ? GROK_SIGN_IN_UNAVAILABLE : `Unknown provider ${JSON.stringify(opts.provider)}`);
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
