// home.mjs: helpers that build temp HOME trees for MuxCode tests (docs/ARCHITECTURE.md §0 rule 8, §7).
// Dependency-free ESM. Types: home.d.mts. Everything is created under os.tmpdir(); nothing touches real profiles.
//
// Terminology
//   home        a temp dir used as HOME / MUXCODE_HOME
//   configDir   the account key: null for the default profile, else the exact CLAUDE_CONFIG_DIR string
//   profileDir  the directory on disk: <home>/.claude for the default profile, configDir otherwise

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const FIXTURES_DIR = path.dirname(fileURLToPath(import.meta.url));
export const FAKE_CLAUDE_BIN = path.join(FIXTURES_DIR, 'fake-claude.mjs');
export const FAKE_CLAUDE_VERSION = '2.1.321';   // what fake-claude.mjs reports: the pinned CLI (TF header)

// ---------------------------------------------------------------------------------------------------------------
// basics

/** mkdtemp under os.tmpdir(), realpath'd (so /var vs /private/var never differs between test and CLI). */
export function makeTempDir(prefix = 'muxcode-test-') {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

/** Creates an empty temp HOME. `cleanup()` removes it. */
export function makeTempHome(opts = {}) {
  const home = makeTempDir(opts.prefix ?? 'muxcode-home-');
  return {
    home,
    path: (...parts) => path.join(home, ...parts),
    cleanup: () => fs.rmSync(home, { recursive: true, force: true }),
  };
}

export function profileDirOf(home, configDir) {
  return configDir == null ? path.join(home, '.claude') : configDir;
}

export function globalConfigPathOf(home, configDir) {
  return configDir == null ? path.join(home, '.claude.json') : path.join(configDir, '.claude.json');
}

/** TF 3.2 slug rule (input must already be a realpath). */
export function projectSlug(realPath) {
  const s = realPath.replace(/[^a-zA-Z0-9]/g, '-');
  if (s.length <= 200) return s;
  let h = 0;
  for (let i = 0; i < realPath.length; i++) h = ((h << 5) - h + realPath.charCodeAt(i)) | 0;
  return `${s.slice(0, 200)}-${Math.abs(h).toString(36)}`;
}

/** Deterministic uuid-shaped value from a seed (same derivation the fake CLI uses on login). */
export function uuidFrom(seed) {
  const h = crypto.createHash('sha256').update(seed).digest('hex');
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function writeJson(p, obj, mode = 0o600) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, `${JSON.stringify(obj, null, 2)}\n`, { mode });
}

function setOrRemove(p, content) {
  if (content == null) fs.rmSync(p, { force: true });
  else {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// identities and profiles

const TIERS = {
  claude_max: { organizationRateLimitTier: 'default_claude_max_20x' },
  claude_team: { organizationRateLimitTier: 'default_raven', userRateLimitTier: 'default_claude_max_5x', seatTier: 'team_tier_1' },
  claude_pro: {},
  claude_enterprise: {},
};

/**
 * Builds an oauthAccount object like the one `claude auth login` writes (TF 1.1).
 * spec: { email, orgName, orgType ('claude_max'|'claude_pro'|'claude_team'|'claude_enterprise'), accountUuid,
 *         organizationUuid, displayName, organizationRole, extra }
 */
export function makeOauthAccount(spec = {}) {
  const email = spec.email ?? 'personal@example.com';
  const orgType = spec.orgType ?? 'claude_max';
  const personal = orgType === 'claude_max' || orgType === 'claude_pro';
  const orgName = spec.orgName ?? `${email}'s Organization`;
  return {
    accountUuid: spec.accountUuid ?? uuidFrom(`account:${email}`),
    emailAddress: email,
    organizationUuid: spec.organizationUuid ?? uuidFrom(personal ? `org:${email}` : `org:${orgName}`),
    hasExtraUsageEnabled: false,
    billingType: 'stripe_subscription',
    displayName: spec.displayName ?? email.split('@')[0],
    organizationRole: spec.organizationRole ?? (personal ? 'admin' : 'user'),
    workspaceRole: null,
    organizationName: orgName,
    organizationType: orgType,
    ...(TIERS[orgType] ?? {}),
    ...(spec.extra ?? {}),
  };
}

/**
 * Populates a profile. spec (all optional):
 *   account: oauthAccount spec (see makeOauthAccount) | false (no oauthAccount = signed out)
 *   loggedOut: true -> writes the .fake-logged-out marker (oauthAccount kept)
 *   globalConfig: extra top-level keys for the global config (mcpServers, cachedUsageUtilization, projects, …)
 *   settings: settings.json object;  claudeMd: CLAUDE.md text;  policyLimits: policy-limits.json object
 *   plaintextCredentials: true -> writes a dummy .credentials.json (contains no real secret)
 *   scenario, usage, subscription, models: fake-claude control files (see fake-claude.mjs header)
 */
function populateProfile(home, configDir, spec) {
  const dir = profileDirOf(home, configDir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const gcPath = globalConfigPathOf(home, configDir);
  const gc = { numStartups: 3, installMethod: 'native', ...(spec.globalConfig ?? {}) };
  let oauthAccount;
  if (spec.account !== false) {
    oauthAccount = makeOauthAccount(spec.account ?? {});
    gc.oauthAccount = oauthAccount;
  }
  writeJson(gcPath, gc);
  if (spec.loggedOut) setLoggedOut(dir, true);
  if (spec.settings) writeJson(path.join(dir, 'settings.json'), spec.settings, 0o644);
  if (spec.claudeMd != null) fs.writeFileSync(path.join(dir, 'CLAUDE.md'), spec.claudeMd);
  if (spec.policyLimits) writeJson(path.join(dir, 'policy-limits.json'), spec.policyLimits, 0o644);
  if (spec.plaintextCredentials) writeJson(path.join(dir, '.credentials.json'), { claudeAiOauth: { accessToken: 'fake-not-a-token', refreshToken: 'fake-not-a-token', expiresAt: 0, scopes: [], subscriptionType: 'max' } });
  if (spec.scenario) setScenario(dir, spec.scenario);
  if (spec.usage) setUsage(dir, spec.usage);
  if (spec.subscription) setSubscription(dir, spec.subscription);
  if (spec.models) setModels(dir, spec.models);
  return { configDir, dir, globalConfigPath: gcPath, oauthAccount };
}

/** Default profile: <home>/.claude/ + <home>/.claude.json. Returns { configDir: null, dir, globalConfigPath, oauthAccount }. */
export function writeDefaultProfile(home, spec = {}) {
  return populateProfile(home, null, spec);
}

/** Custom profile at an exact dir string: <dir>/.claude.json. */
export function writeProfileDir(dir, spec = {}) {
  return populateProfile(path.dirname(dir), dir, spec);
}

/** Custom profile at <home>/.claude-<name>. */
export function addProfile(home, name, spec = {}) {
  return writeProfileDir(path.join(home, `.claude-${name}`), spec);
}

/**
 * A typical two-account machine like the one in TF 1.1: default = personal Max, ~/.claude-work = Team,
 * alias claude-work in ~/.zshrc and ~/.bashrc.
 */
export function writeTypicalHome(home, opts = {}) {
  const personal = writeDefaultProfile(home, { account: { email: 'me@personal.example', orgType: 'claude_max' }, ...(opts.personal ?? {}) });
  const work = addProfile(home, 'work', {
    account: { email: 'me@work.example', orgType: 'claude_team', orgName: 'Work Example Limited' },
    ...(opts.work ?? {}),
  });
  writeRcFile(home, '.zshrc', ['# test rc', aliasLine('claude-work', '~/.claude-work')]);
  writeRcFile(home, '.bashrc', [aliasLine('claude-work', '~/.claude-work')]);
  return { personal, work };
}

// ---------------------------------------------------------------------------------------------------------------
// fake-claude control files

export function setScenario(profileDir, scenario) {
  setOrRemove(path.join(profileDir, '.fake-scenario'), scenario == null ? null : `${scenario}\n`);
}
export function setUsage(profileDir, usage) {
  setOrRemove(path.join(profileDir, '.fake-usage.json'), usage == null ? null : `${JSON.stringify(usage, null, 2)}\n`);
}
export function setSubscription(profileDir, subscriptionType) {
  setOrRemove(path.join(profileDir, '.fake-subscription'), subscriptionType == null ? null : `${subscriptionType}\n`);
}
export function setModels(profileDir, models) {
  setOrRemove(path.join(profileDir, '.fake-models.json'), models == null ? null : `${JSON.stringify(models, null, 2)}\n`);
}
/** The hooks the fake reports (`.fake-hooks.json`; see fake-claude.mjs's header): null removes them. */
export function setHooks(profileDir, hooks) {
  setOrRemove(path.join(profileDir, '.fake-hooks.json'), hooks == null ? null : `${JSON.stringify(hooks, null, 2)}\n`);
}
export function setLoggedOut(profileDir, loggedOut) {
  setOrRemove(path.join(profileDir, '.fake-logged-out'), loggedOut ? '' : null);
}
/** Which 2.1.292 text (or 2.1.318's `time_limit`) a signed-in profile's `auth_failed` turn carries (`.fake-auth-failure`): null goes back to revoked. */
export function setAuthFailure(profileDir, kind) {
  setOrRemove(path.join(profileDir, '.fake-auth-failure'), kind == null ? null : `${kind}\n`);
}
/** When the profile's claude.ai login ends (`.fake-login-expires-at`, TF 1.6): an ISO instant, 'none' (no date known), null the placeholder. */
export function setLoginExpiresAt(profileDir, iso) {
  setOrRemove(path.join(profileDir, '.fake-login-expires-at'), iso == null ? null : `${iso}\n`);
}

/** get_usage style ISO timestamp with microseconds and +00:00 (TF 4.3). */
export function isoPy(ms) {
  const d = new Date(ms);
  return `${d.toISOString().slice(0, 19)}.${String(d.getUTCMilliseconds()).padStart(3, '0')}000+00:00`;
}

/**
 * Builds a get_usage response (TF 4.3). Percentages are 0–100; reset times are epoch ms (null = window not started).
 * o: { fiveHour=12, sevenDay=40, fiveHourResetsAt, sevenDayResetsAt, sevenDayOpus, sevenDaySonnet,
 *      modelScoped: [{ display_name, utilization, resetsAt }], subscriptionType='max', extraUsageEnabled=false, now }
 */
export function makeUsage(o = {}) {
  const now = o.now ?? Date.now();
  const fiveReset = o.fiveHourResetsAt === undefined ? now + 2 * 3600e3 + 13 * 60e3 : o.fiveHourResetsAt;
  const weekReset = o.sevenDayResetsAt === undefined ? now + 3 * 86400e3 : o.sevenDayResetsAt;
  const iso = (ms) => (ms == null ? null : isoPy(ms));
  const win = (u, r) => ({ utilization: u, resets_at: iso(r), limit_dollars: null, used_dollars: null, remaining_dollars: null, locked_reason: null });
  const five = o.fiveHour ?? 12;
  const week = o.sevenDay ?? 40;
  const severity = (p) => (p >= 100 ? 'critical' : p >= 80 ? 'warning' : 'normal');
  const limits = [
    { kind: 'session', group: 'session', percent: five, severity: severity(five), resets_at: iso(fiveReset), scope: null, is_active: false },
    { kind: 'weekly_all', group: 'weekly', percent: week, severity: severity(week), resets_at: iso(weekReset), scope: null, is_active: true },
  ];
  const modelScoped = (o.modelScoped ?? []).map((m) => ({ display_name: m.display_name, utilization: m.utilization, resets_at: iso(m.resetsAt ?? weekReset) }));
  for (const m of modelScoped) {
    limits.push({ kind: 'weekly_scoped', group: 'weekly', percent: m.utilization, severity: severity(m.utilization), resets_at: m.resets_at, scope: { model: { id: null, display_name: m.display_name }, surface: null }, is_active: false });
  }
  return {
    subscription_type: o.subscriptionType ?? 'max',
    rate_limits_available: true,
    rate_limits: {
      five_hour: win(five, fiveReset),
      seven_day: win(week, weekReset),
      seven_day_oauth_apps: null,
      seven_day_opus: o.sevenDayOpus == null ? null : win(o.sevenDayOpus, weekReset),
      seven_day_sonnet: o.sevenDaySonnet == null ? null : win(o.sevenDaySonnet, weekReset),
      model_scoped: modelScoped,
      limits,
      extra_usage: { is_enabled: !!o.extraUsageEnabled, monthly_limit: null, used_credits: null, utilization: null, currency: null },
      member_dashboard_available: false,
    },
    session: { total_cost_usd: 0, model_usage: {} },
    behaviors: null,
  };
}

/** A cachedUsageUtilization value for the global config (TF 4.3). */
export function makeCachedUsage(accountUuid, usage = makeUsage(), fetchedAtMs = Date.now()) {
  return { fetchedAtMs, accountUuid, utilization: usage.rate_limits };
}

// ---------------------------------------------------------------------------------------------------------------
// shell rc files (TF 2 step 1b)

/** Writes <home>/<relFile> (e.g. '.zshrc', '.config/fish/config.fish'). `content` is a string or an array of lines. */
export function writeRcFile(home, relFile, content) {
  const p = path.join(home, relFile);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, Array.isArray(content) ? `${content.join('\n')}\n` : content);
  return p;
}

/**
 * One rc line that selects a profile. style:
 *   'alias' (default)  alias NAME='CLAUDE_CONFIG_DIR=DIR command claude'
 *   'export'           export CLAUDE_CONFIG_DIR=DIR
 *   'inline'           CLAUDE_CONFIG_DIR=DIR claude
 *   'fish-set'         set -gx CLAUDE_CONFIG_DIR DIR
 *   'fish-alias'       alias NAME 'env CLAUDE_CONFIG_DIR=DIR claude'
 *   'function'         NAME() { CLAUDE_CONFIG_DIR=DIR claude "$@"; }
 */
export function aliasLine(name, dir, style = 'alias') {
  switch (style) {
    case 'export':
      return `export CLAUDE_CONFIG_DIR=${dir}`;
    case 'inline':
      return `CLAUDE_CONFIG_DIR=${dir} claude`;
    case 'fish-set':
      return `set -gx CLAUDE_CONFIG_DIR ${dir}`;
    case 'fish-alias':
      return `alias ${name} 'env CLAUDE_CONFIG_DIR=${dir} claude'`;
    case 'function':
      return `${name}() { CLAUDE_CONFIG_DIR=${dir} claude "$@"; }`;
    default:
      return `alias ${name}='CLAUDE_CONFIG_DIR=${dir} command claude'`;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// transcripts and live sessions (TF 3.1)

/**
 * Writes a compact JSONL transcript at <profileDir>/projects/<slug(cwd)>/<sessionId>.jsonl.
 * o: { cwd (realpath), sessionId?, turns: [{ user: string, assistant?: string }], model?, entrypoint?, version?,
 *      gitBranch?, limit?: { rateLimitType='five_hour', resetsAt (epoch s), text? }, customTitle?, aiTitle?,
 *      startTime? (ms), mtimeMs?, extraRecords?: object[] (appended as-is) }
 * Returns { sessionId, path, records }.
 */
export function writeTranscript(profileDir, o) {
  const sessionId = o.sessionId ?? crypto.randomUUID();
  const cwd = o.cwd;
  const dir = path.join(profileDir, 'projects', projectSlug(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sessionId}.jsonl`);
  let t = o.startTime ?? Date.now() - 60e3;
  let parentUuid = null;
  const records = [];
  const base = (type) => ({
    parentUuid,
    isSidechain: false,
    userType: 'external',
    cwd,
    sessionId,
    version: o.version ?? FAKE_CLAUDE_VERSION,
    gitBranch: o.gitBranch ?? '',
    entrypoint: o.entrypoint ?? 'cli',
    type,
  });
  const push = (type, fields) => {
    const rec = { ...base(type), ...fields, uuid: crypto.randomUUID(), timestamp: new Date((t += 1000)).toISOString() };
    parentUuid = rec.uuid;
    records.push(rec);
    return rec;
  };
  for (const turn of o.turns ?? []) {
    push('user', { message: { role: 'user', content: turn.user } });
    if (turn.assistant != null) {
      push('assistant', {
        message: {
          id: `msg_${crypto.randomBytes(8).toString('hex')}`,
          type: 'message',
          role: 'assistant',
          model: o.model ?? 'claude-sonnet-4-6',
          content: [{ type: 'text', text: turn.assistant }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 4, cache_creation_input_tokens: 100, cache_read_input_tokens: 13000, output_tokens: 20 },
        },
        requestId: `req_${crypto.randomBytes(8).toString('hex')}`,
      });
    }
  }
  if (o.limit) {
    const type = o.limit.rateLimitType ?? 'five_hour';
    push('assistant', {
      message: {
        id: crypto.randomUUID(),
        type: 'message',
        role: 'assistant',
        model: '<synthetic>',
        content: [{ type: 'text', text: o.limit.text ?? "You've hit your 5-hour limit · resets 3pm (UTC)" }],
        stop_reason: 'stop_sequence',
        stop_sequence: '',
        usage: { input_tokens: 0, output_tokens: 0 },
      },
      error: 'rate_limit',
      isApiErrorMessage: true,
      apiErrorStatus: 429,
      requestId: `req_${crypto.randomBytes(8).toString('hex')}`,
      quotaLimits: {
        status: 'rejected',
        resetsAt: o.limit.resetsAt ?? Math.floor(Date.now() / 1000) + 7200,
        unifiedRateLimitFallbackAvailable: false,
        rateLimitType: type,
        overageStatus: 'rejected',
        overageDisabledReason: 'org_level_disabled',
        isUsingOverage: false,
      },
    });
  }
  const lines = records.map((r) => JSON.stringify(r));
  const lastUser = [...records].reverse().find((r) => r.type === 'user');
  if (lastUser) lines.push(JSON.stringify({ type: 'last-prompt', lastPrompt: String(lastUser.message.content).slice(0, 200), leafUuid: parentUuid, sessionId }));
  if (o.aiTitle) lines.push(JSON.stringify({ type: 'ai-title', aiTitle: o.aiTitle, sessionId }));
  if (o.customTitle) lines.push(JSON.stringify({ type: 'custom-title', customTitle: o.customTitle, sessionId }));
  for (const r of o.extraRecords ?? []) lines.push(JSON.stringify(r));
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  if (o.mtimeMs) fs.utimesSync(file, new Date(o.mtimeMs), new Date(o.mtimeMs));
  return { sessionId, path: file, records };
}

/** Parses a JSONL file (tolerates a partial last line). */
export function readJsonl(file) {
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* partial */
    }
  }
  return out;
}

/** Every <profileDir>/projects/<slug>/<id>.jsonl (top level only). */
export function listTranscripts(profileDir) {
  const root = path.join(profileDir, 'projects');
  const found = [];
  let slugs = [];
  try {
    slugs = fs.readdirSync(root);
  } catch {
    return found;
  }
  for (const slug of slugs) {
    let files = [];
    try {
      files = fs.readdirSync(path.join(root, slug));
    } catch {
      continue;
    }
    for (const f of files) if (f.endsWith('.jsonl')) found.push({ slug, sessionId: f.slice(0, -6), path: path.join(root, slug, f) });
  }
  return found;
}

/** Writes <profileDir>/sessions/<pid>.json like a live CLI (TF 3.1). Defaults pid to this test process (alive). */
export function writeLiveSession(profileDir, o) {
  const pid = o.pid ?? process.pid;
  const file = path.join(profileDir, 'sessions', `${pid}.json`);
  writeJson(file, { pid, sessionId: o.sessionId, cwd: o.cwd, startedAt: o.startedAt ?? Date.now(), kind: o.kind ?? 'interactive', entrypoint: o.entrypoint ?? 'cli', version: FAKE_CLAUDE_VERSION }, 0o644);
  return file;
}

// ---------------------------------------------------------------------------------------------------------------
// running the fake CLI

/**
 * A minimal, explicit env for spawning fake-claude directly (the app itself must use buildChildEnv()).
 * o: { configDir?: string|null, extra?: Record<string,string>, delayMs?: number (default 0) }
 */
export function fakeClaudeEnv(home, o = {}) {
  const e = {
    HOME: home,
    USER: process.env.USER ?? 'tester',
    LOGNAME: process.env.LOGNAME ?? process.env.USER ?? 'tester',
    PATH: `/usr/bin:/bin:/usr/sbin:/sbin:${path.dirname(process.execPath)}`,
    TMPDIR: os.tmpdir(),
    LANG: 'en_US.UTF-8',
    FAKE_CLAUDE_DELAY_MS: String(o.delayMs ?? 0),
  };
  if (o.configDir != null) e.CLAUDE_CONFIG_DIR = o.configDir;
  return { ...e, ...(o.extra ?? {}) };
}

/** A BROWSER helper script (single executable, URL in $1, TF 1.8) that records the URL into `urlFile`. */
export function writeBrowserCapture(dir, name = 'browser.sh') {
  fs.mkdirSync(dir, { recursive: true });
  const script = path.join(dir, name);
  const urlFile = path.join(dir, `${name}.url`);
  fs.writeFileSync(script, `#!/bin/sh\nprintf '%s\\n' "$1" > '${urlFile.replace(/'/g, `'\\''`)}'\n`, { mode: 0o700 });
  return { script, urlFile };
}

/** Parses FAKE_CLAUDE_LOG: one { argv, cwd, CLAUDE_CONFIG_DIR, CLAUDE_CODE_ENTRYPOINT, hasUser, hasHome, leakedKeys, pid } per invocation. */
export function readInvocationLog(file) {
  try {
    return readJsonl(file);
  } catch {
    return [];
  }
}

/** Removes ESC]8;;…BEL OSC-8 wrappers (TF 1.8 step 5). */
export function stripOsc8(s) {
  return s.replace(/\x1b\]8;;[^\x07]*\x07/g, '');
}

// ---------------------------------------------------------------------------------------------------------------
// Grok (fake-grok.mjs, docs/ARCHITECTURE.md §7b)
//
//   grokHome    a Grok home on disk: <home>/.grok for configDir null (GROK_HOME unset), else the exact GROK_HOME string

export const FAKE_GROK_BIN = path.join(FIXTURES_DIR, 'fake-grok.mjs');
export const FAKE_GROK_VERSION = '1.0.77';   // what fake-grok.mjs reports: the version TF §10 was verified on
/** Every Claude and Cursor compat cell (TF 10.2); a Grok child gets each one `false` (D22). */
export const GROK_COMPAT_CELLS = ['CLAUDE', 'CURSOR'].flatMap((v) => ['AGENTS', 'HOOKS', 'MCPS', 'RULES', 'SKILLS'].map((c) => `GROK_${v}_${c}_ENABLED`));

export function grokHomeOf(home, configDir) {
  return configDir == null ? path.join(home, '.grok') : configDir;
}

export function setGrokScenario(grokHome, scenario) {
  setOrRemove(path.join(grokHome, '.fake-scenario'), scenario == null ? null : `${scenario}\n`);
}
/** `.fake-billing.json`: { pct, periodType, startMs, endMs, prepaidBalance, error: 'meter_unavailable' }; null removes it. */
export function setGrokBilling(grokHome, billing) {
  setOrRemove(path.join(grokHome, '.fake-billing.json'), billing == null ? null : `${JSON.stringify(billing, null, 2)}\n`);
}
export function setGrokLoggedOut(grokHome, loggedOut) {
  setOrRemove(path.join(grokHome, '.fake-logged-out'), loggedOut ? '' : null);
}
/** `.fake-identity.json` (see fake-grok.mjs's header); null goes back to the default (alex@example.com, SuperGrok). */
export function setGrokIdentity(grokHome, identity) {
  setOrRemove(path.join(grokHome, '.fake-identity.json'), identity == null ? null : `${JSON.stringify(identity, null, 2)}\n`);
}
/** What the next successful `grok login` signs in as. */
export function setGrokLoginIdentity(grokHome, identity) {
  setOrRemove(path.join(grokHome, '.fake-login-identity.json'), identity == null ? null : `${JSON.stringify(identity, null, 2)}\n`);
}
/** Approves a waiting `grok login --device-auth` (the person confirming the code). */
export function approveGrokLogin(grokHome) {
  fs.mkdirSync(grokHome, { recursive: true });
  fs.writeFileSync(path.join(grokHome, '.fake-approve'), '');
}

/**
 * Creates a Grok home: `name` null -> <home>/.grok (configDir null), else <home>/.grok-<name>. spec (all optional):
 *   signedIn (default true: a placeholder auth.json, "{}", 0600 — never a real credential), loggedOut, identity, scenario, billing,
 *   models ([{ modelId, name, description }]), model / effort (as if a set_config_option had persisted them)
 * Returns { configDir, dir }.
 */
export function addGrokHome(home, name = null, spec = {}) {
  const configDir = name == null ? null : path.join(home, `.grok-${name}`);
  const dir = grokHomeOf(home, configDir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (spec.signedIn !== false) writeJson(path.join(dir, 'auth.json'), {});
  if (spec.loggedOut) setGrokLoggedOut(dir, true);
  if (spec.identity) setGrokIdentity(dir, spec.identity);
  if (spec.scenario) setGrokScenario(dir, spec.scenario);
  if (spec.billing) setGrokBilling(dir, spec.billing);
  if (spec.models) fs.writeFileSync(path.join(dir, '.fake-models.json'), `${JSON.stringify(spec.models, null, 2)}\n`);
  if (spec.model) fs.writeFileSync(path.join(dir, '.fake-model'), `${spec.model}\n`);
  if (spec.effort) fs.writeFileSync(path.join(dir, '.fake-effort'), `${spec.effort}\n`);
  return { configDir, dir };
}

/**
 * A minimal, explicit env for spawning fake-grok directly (the app itself must use buildChildEnv()): the auto-updater and every compat
 * cell off, GROK_HOME only for a non-null `grokHome`.
 * o: { grokHome?: string|null, extra?: Record<string,string>, delayMs?: number (default 0) }
 */
export function fakeGrokEnv(home, o = {}) {
  const e = {
    HOME: home,
    USER: process.env.USER ?? 'tester',
    LOGNAME: process.env.LOGNAME ?? process.env.USER ?? 'tester',
    PATH: `/usr/bin:/bin:/usr/sbin:/sbin:${path.dirname(process.execPath)}`,
    TMPDIR: os.tmpdir(),
    LANG: 'en_US.UTF-8',
    GROK_DISABLE_AUTOUPDATER: '1',
    FAKE_GROK_DELAY_MS: String(o.delayMs ?? 0),
  };
  for (const cell of GROK_COMPAT_CELLS) e[cell] = 'false';
  if (o.grokHome != null) e.GROK_HOME = o.grokHome;
  return { ...e, ...(o.extra ?? {}) };
}

/** The folder fake-grok keeps a cwd's sessions in: encodeURIComponent(cwd), or past 255 bytes its slug plus a hash. */
export function grokCwdDirName(cwd) {
  const enc = encodeURIComponent(cwd);
  if (enc.length <= 255) return enc;
  const slug = enc.replace(/%[0-9A-F]{2}/g, '-').replace(/[^A-Za-z0-9._-]/g, '-').replace(/-+/g, '-').slice(-160);
  return `${slug}-${crypto.createHash('sha256').update(cwd).digest('hex').slice(0, 16)}`;
}

/** <grokHome>/sessions/<any>/<sessionId> when it exists, else undefined. */
export function grokSessionDirOf(grokHome, sessionId) {
  const root = path.join(grokHome, 'sessions');
  let names = [];
  try {
    names = fs.readdirSync(root).sort();
  } catch {
    return undefined;
  }
  for (const n of names) {
    const dir = path.join(root, n, sessionId);
    try {
      if (fs.statSync(dir).isDirectory()) return dir;
    } catch {
      /* not here */
    }
  }
  return undefined;
}

/** The session's updates.jsonl lines, parsed ([] when it has none). */
export function readGrokUpdates(grokHome, sessionId) {
  const dir = grokSessionDirOf(grokHome, sessionId);
  if (!dir) return [];
  try {
    return readJsonl(path.join(dir, 'updates.jsonl'));
  } catch {
    return [];
  }
}

/** FAKE_GROK_LOG: {event:'start', argv, cwd, grokHome, leakedKeys, autoUpdaterOff, compatOff, pid, envKeys} and {event, exit, rule, pid}. */
export function readGrokLog(file) {
  try {
    return readJsonl(file);
  } catch {
    return [];
  }
}

/** FAKE_GROK_WIRE_LOG, the JSON lines parsed (anything else skipped). */
export function readGrokWire(file) {
  try {
    return readJsonl(file);
  } catch {
    return [];
  }
}

/** `.fake-starts`: every agent/login/logout start in this home, and the overlaps (one started while another still ran). */
export function readGrokStarts(grokHome) {
  let text = '';
  try {
    text = fs.readFileSync(path.join(grokHome, '.fake-starts'), 'utf8');
  } catch {
    return { starts: [], ends: [], overlaps: [] };
  }
  const starts = [];
  const ends = [];
  const overlaps = [];
  for (const line of text.split('\n')) {
    let m;
    if ((m = /^\+(\d+) (\S+) (\d+)$/.exec(line))) starts.push({ pid: Number(m[1]), cmd: m[2], at: Number(m[3]) });
    else if ((m = /^-(\d+) (\d+)$/.exec(line))) ends.push({ pid: Number(m[1]), at: Number(m[2]) });
    else if ((m = /^!overlap (\d+) (\S+)$/.exec(line))) overlaps.push({ pid: Number(m[1]), with: m[2].split(',').map(Number) });
  }
  return { starts, ends, overlaps };
}

/** `.fake-outcomes.jsonl`: every permission answer fake-grok received ({ requestId, toolCallId, response }). */
export function readGrokOutcomes(grokHome) {
  try {
    return readJsonl(path.join(grokHome, '.fake-outcomes.jsonl'));
  } catch {
    return [];
  }
}
