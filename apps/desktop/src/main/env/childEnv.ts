// buildChildEnv(): the env for every process MuxCode spawns — `claude`, `grok`, git, the helper, a terminal's shell (docs/ARCHITECTURE.md
// §0 rules 2-3, §5.2, TF 1.5, TF 10.2).
//
// Recipe (TF 1.5): start from the captured login-shell env, drop every ^CLAUDE / ^ANTHROPIC_ key, every ^GROK_ / ^XAI_ / ^GROVE_ /
// ^COPILOT_ key (TF 10.2: Grok's credential fallback, auth and home overrides, Grove's token; Copilot's COPILOT_HOME and
// COPILOT_GITHUB_TOKEN) plus AI_AGENT, NODE_OPTIONS, DEBUG and CODEX_HOME (and the OSC-8 hyperlink triggers for `auth login`, TF 1.8),
// keep the normal user vars, guarantee HOME and USER, put /usr/bin first on PATH (the CLI runs `security` through PATH), then per provider:
//   - claude: CLAUDE_CONFIG_DIR only for non-default accounts (exact string, validated), then CLAUDE_CODE_ENTRYPOINT /
//     CLAUDE_AGENT_SDK_CLIENT_APP / CLAUDE_CODE_STARTUP_FAILURE_RESULTS;
//   - grok (TF 10.2): OTEL_* dropped too (the owner's DISABLE_TELEMETRY / DISABLE_ERROR_REPORTING opt-outs stay); GROK_HOME only for
//     non-default accounts (exact string, validated), GROK_DISABLE_AUTOUPDATER=1, the ten Claude/Cursor compat cells `false`, and `false`
//     for each GROK_TELEMETRY_* switch the owner's env turned off; never a CLAUDE_* key;
//   - codex (TF 13.2): every CODEX_* key and OPENAI_API_KEY dropped too; CODEX_HOME only for non-default accounts (exact string, validated);
// then BROWSER, and caller extras last.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentProvider } from '@shared/providers';
import { version as APP_VERSION } from '../../../package.json';

/**
 * Keys matching this are never inherited, by any child (TF 1.5: auth overrides, parent-session leakage, behaviour breakers; TF 10.2:
 * `XAI_API_KEY` is Grok's credential fallback, `GROK_AUTH*` / `GROK_HOME` / `GROK_CONFIG*` / `GROK_LEADER_SOCKET` re-point its sign-in,
 * home and leader, `GROVE_AUTH_TOKEN` is Grove's token, `COPILOT_*` is Copilot's home and token override). A Claude child, a shell and
 * git lose them too: one rule for every child.
 */
export const DROPPED_KEY_RE = /^(CLAUDE|ANTHROPIC_|GROK_|XAI_|GROVE_|COPILOT_)/;
/** Dropped for every child (ARCHITECTURE §0 rule 3). CODEX_HOME: grok's foreign-session scanners read it (TF 10.2). */
export const DROPPED_KEYS: readonly string[] = ['AI_AGENT', 'NODE_OPTIONS', 'DEBUG', 'CODEX_HOME'];
/**
 * Also dropped for a Grok child (TF 10.2): telemetry sinks (`OTEL_EXPORTER_OTLP_HEADERS` can carry a token). Only a Grok child: a Claude
 * child and a shell keep the owner's own telemetry settings. `DISABLE_TELEMETRY` and `DISABLE_ERROR_REPORTING` are NOT dropped: their only
 * effect is to turn grok's usage metrics and crash reports off (TF 10.2), so an owner's opt-out holds for every grok MuxCode starts.
 */
export const GROK_ONLY_DROPPED_RE = /^OTEL_/;
/**
 * grok's own telemetry switches (TF 10.2). Every `GROK_*` key is dropped (DROPPED_KEY_RE), so one the owner's env turns off (`false`, `0`,
 * `off`, `no`) is set back as `false` for a Grok child: an opt-out only reduces what leaves the Mac. Any other value is not passed.
 */
export const GROK_TELEMETRY_OPT_OUTS: readonly string[] = ['GROK_TELEMETRY_ENABLED', 'GROK_TELEMETRY_TRACE_UPLOAD'];
const OPT_OUT_VALUE_RE = /^(false|0|off|no)$/i;
/**
 * Grok's Claude and Cursor compatibility cells (TF 10.2), every one set `false` for a Grok child. Each defaults to on and reads the
 * DEFAULT Claude account's (`~/.claude`) agents, hooks, MCP servers, rules and skills, or Cursor's: a Grok session would cross the
 * one-profile boundary MuxCode exists to keep. Env beats config.toml, so nothing is written into the home (grok design D22).
 */
export const GROK_COMPAT_OFF: readonly string[] = [
  'GROK_CLAUDE_AGENTS_ENABLED', 'GROK_CLAUDE_HOOKS_ENABLED', 'GROK_CLAUDE_MCPS_ENABLED', 'GROK_CLAUDE_RULES_ENABLED', 'GROK_CLAUDE_SKILLS_ENABLED',
  'GROK_CURSOR_AGENTS_ENABLED', 'GROK_CURSOR_HOOKS_ENABLED', 'GROK_CURSOR_MCPS_ENABLED', 'GROK_CURSOR_RULES_ENABLED', 'GROK_CURSOR_SKILLS_ENABLED',
];
/** TF 10.1: a Grok child never updates itself; MuxCode pins the binary it runs (§5.3). */
export const GROK_AUTOUPDATER_ENV = 'GROK_DISABLE_AUTOUPDATER';
/** TF 10.2: macOS's `sun_path` is 104 bytes with its NUL, so `<GROK_HOME>/leader.sock` must be at most 103. */
export const GROK_SOCKET_PATH_MAX_BYTES = 104;
/**
 * Also dropped for a Codex child: every `CODEX_*` key, `OPENAI_API_KEY`, which would bill a key instead of the account's sign-in, and
 * `OPENAI_BASE_URL`, which could send the session somewhere else. Only a
 * Codex child: a Claude child, a shell and git keep them, apart from `CODEX_HOME`, which no child inherits (DROPPED_KEYS).
 */
export const CODEX_ONLY_DROPPED_RE = /^(CODEX_|OPENAI_API_KEY$|OPENAI_BASE_URL$)/;
/** Also dropped for `claude auth login`: they make the CLI wrap the sign-in URL in OSC-8 even on a pipe (TF 1.8 step 5). */
export const LOGIN_DROPPED_KEYS: readonly string[] = ['TERM_PROGRAM', 'LC_TERMINAL', 'WT_SESSION', 'TERMINAL_EMULATOR', 'FORCE_HYPERLINK'];

/** `muxcode/<version>`: shows up in the CLI's User-Agent as client-app/… (TF 1.5). */
export const CLIENT_APP = `muxcode/${APP_VERSION}`;

/**
 * TF 5.15: with it, a stream-json CLI that cannot start writes one `result` naming why (`startup_failure_reason`) before it exits, instead
 * of stderr alone; claude/startupFailure.ts turns that into plain words. It changes nothing for a CLI that starts, nor outside stream-json.
 */
export const STARTUP_FAILURE_RESULTS_ENV = 'CLAUDE_CODE_STARTUP_FAILURE_RESULTS';

/**
 * The keys buildChildEnv adds for a `claude` stream-json child. A child that is not one — git, the computer helper, a terminal's shell and
 * the interactive `claude` typed in it — drops them (TF 1.5, TF 8.3 q13): they would make an interactive CLI identify as the SDK.
 */
export const CLI_ONLY_KEYS: readonly string[] = ['CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_AGENT_SDK_CLIENT_APP', STARTUP_FAILURE_RESULTS_ENV];

/** launchd's default PATH, used when the base env has none. */
const LAUNCHD_PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];

function nonEmpty(v: string | undefined): string | undefined {
  return v !== undefined && v !== '' ? v : undefined;
}

function defaultHome(base: Record<string, string | undefined>): string {
  // MUXCODE_HOME is the app's home (paths.homeDir()); tests point it at a temp dir (ARCHITECTURE §0 rule 8).
  return nonEmpty(process.env.MUXCODE_HOME) ?? nonEmpty(base.HOME) ?? os.homedir();
}

function defaultUser(base: Record<string, string | undefined>): string {
  const fromEnv = nonEmpty(base.USER) ?? nonEmpty(process.env.USER);
  if (fromEnv) return fromEnv;
  try {
    return os.userInfo().username;
  } catch {
    return 'unknown';
  }
}

/**
 * Throws a descriptive error unless `configDir` is a usable exact CLAUDE_CONFIG_DIR string (TF 1.3): non-empty, absolute,
 * no trailing slash, no `~` path segment (the CLI never expands it and creates a literal `./~/` dir), and not `<home>/.claude`
 * (that hashes to a different keychain item than the default profile, so the default account would look logged out).
 */
export function assertValidConfigDir(configDir: string, home: string): void {
  const show = JSON.stringify(configDir);
  if (typeof configDir !== 'string' || configDir === '') {
    throw new Error('CLAUDE_CONFIG_DIR must not be empty: use configDir null for the default profile (TF 1.3)');
  }
  if (configDir.includes('\0')) throw new Error(`CLAUDE_CONFIG_DIR ${show} contains a NUL byte`);
  if (configDir.split('/').some((seg) => seg.startsWith('~'))) {
    throw new Error(`CLAUDE_CONFIG_DIR ${show} contains '~': pass the expanded absolute path, byte for byte (TF 1.3)`);
  }
  if (!configDir.startsWith('/')) {
    throw new Error(`CLAUDE_CONFIG_DIR ${show} must be an absolute path (TF 1.3)`);
  }
  if (configDir.length > 1 && configDir.endsWith('/')) {
    throw new Error(`CLAUDE_CONFIG_DIR ${show} must not end with '/': a trailing slash is a different account identity (TF 1.3)`);
  }
  // Also catch spellings of the same dir (`//`, `/./`, `/../`): they reach the default profile's files under another keychain hash.
  const canonical = (p: string) => path.posix.normalize(p.normalize('NFC')).replace(/(.)\/+$/, '$1');
  const defaultDir = `${home.replace(/\/+$/, '')}/.claude`;
  if (configDir === defaultDir || canonical(configDir) === canonical(defaultDir)) {
    throw new Error(`CLAUDE_CONFIG_DIR ${show} is <home>/.claude: use configDir null for the default profile (TF 1.3)`);
  }
}

/**
 * Throws a descriptive error unless `dir` is a usable exact GROK_HOME string (TF 10.2), the Grok counterpart of assertValidConfigDir:
 * non-empty, no NUL, no `~` path segment, absolute, no trailing slash; not `<home>/.grok` in any spelling (that is the default home,
 * configDir null, and a second account on it would race the first's sign-in file, TF 10.3) — compared case-insensitively as well, as an
 * APFS volume is by default; neither HOME itself nor `<home>/.claude` or a folder inside it, in any spelling (TF 10.2: config.toml,
 * auth.json, sessions/, skills/ and rules/ all move with GROK_HOME, so grok would write its home tree into the default Claude profile,
 * §0 rule 4, and load that profile's skills and rules as its own past the compat cells, grok design D22); short enough that
 * `<dir>/leader.sock` fits macOS's socket path (TF 10.2: a longer one times out); and its own real path — grok refuses a symlinked
 * GROK_HOME (TF 10.2), and another spelling of a dir (`//`, `/./`) would be another account on the same home. A dir that does not exist
 * yet is checked through its nearest existing parent: grok creates it.
 */
export function assertValidGrokHome(dir: string, home: string): void {
  const show = JSON.stringify(dir);
  if (typeof dir !== 'string' || dir === '') {
    throw new Error('GROK_HOME must not be empty: use configDir null for the default Grok home (TF 10.2)');
  }
  if (dir.includes('\0')) throw new Error(`GROK_HOME ${show} contains a NUL byte`);
  if (dir.split('/').some((seg) => seg.startsWith('~'))) {
    throw new Error(`GROK_HOME ${show} contains '~': pass the expanded absolute path, byte for byte (TF 10.2)`);
  }
  if (!dir.startsWith('/')) throw new Error(`GROK_HOME ${show} must be an absolute path (TF 10.2)`);
  if (dir.length > 1 && dir.endsWith('/')) throw new Error(`GROK_HOME ${show} must not end with '/' (TF 10.2)`);
  const canonical = (p: string) => path.posix.normalize(p.normalize('NFC')).replace(/(.)\/+$/, '$1').toLowerCase();
  const homeDir = home.replace(/(.)\/+$/, '$1');
  if (canonical(dir) === canonical(`${homeDir}/.grok`)) {
    throw new Error(`GROK_HOME ${show} is <home>/.grok: use configDir null for the default Grok home (TF 10.2)`);
  }
  if (canonical(dir) === canonical(homeDir)) throw new Error(`GROK_HOME ${show} is HOME itself: grok would write its home tree there (TF 10.2)`);
  // The default Claude profile, by name and by its real path (a ~/.claude that is a link elsewhere).
  const claudeDir = `${homeDir}/.claude`;
  for (const c of new Set([canonical(claudeDir), canonical(realPathOf(claudeDir) ?? claudeDir)])) {
    if (canonical(dir) === c || canonical(dir).startsWith(`${c}/`)) {
      throw new Error(`GROK_HOME ${show} is <home>/.claude or inside it: never a Grok home in the default Claude profile (TF 10.2)`);
    }
  }
  if (Buffer.byteLength(`${dir}/leader.sock`) >= GROK_SOCKET_PATH_MAX_BYTES) {
    throw new Error(`GROK_HOME ${show} is too long: <GROK_HOME>/leader.sock must stay under ${GROK_SOCKET_PATH_MAX_BYTES} bytes (TF 10.2)`);
  }
  const real = realPathOf(dir);
  if (real !== undefined && real !== dir) {
    throw new Error(`GROK_HOME ${show} is not its own real path (${JSON.stringify(real)}): grok refuses a symlinked home (TF 10.2)`);
  }
}

/**
 * Throws unless `dir` is a usable exact COPILOT_HOME: non-empty, no NUL, no `~` segment, absolute, no trailing slash; not `<home>/.copilot`
 * (that is the default home, configDir null); not HOME; not `<home>/.claude` or inside it; not `<home>/.grok` or inside it, and not a
 * directory whose name is a Grok home (`.grok` or `.grok-*`). No socket-length rule: Copilot has no leader socket MuxCode knows about.
 */
export function assertValidCopilotHome(dir: string, home: string): void {
  const show = JSON.stringify(dir);
  if (typeof dir !== 'string' || dir === '') {
    throw new Error('COPILOT_HOME must not be empty: use configDir null for the default Copilot home');
  }
  if (dir.includes('\0')) throw new Error(`COPILOT_HOME ${show} contains a NUL byte`);
  if (dir.split('/').some((seg) => seg.startsWith('~'))) {
    throw new Error(`COPILOT_HOME ${show} contains '~': pass the expanded absolute path, byte for byte`);
  }
  if (!dir.startsWith('/')) throw new Error(`COPILOT_HOME ${show} must be an absolute path`);
  if (dir.length > 1 && dir.endsWith('/')) throw new Error(`COPILOT_HOME ${show} must not end with '/'`);
  const canonical = (p: string) => path.posix.normalize(p.normalize('NFC')).replace(/(.)\/+$/, '$1').toLowerCase();
  const homeDir = home.replace(/(.)\/+$/, '$1');
  if (canonical(dir) === canonical(`${homeDir}/.copilot`)) {
    throw new Error(`COPILOT_HOME ${show} is <home>/.copilot: use configDir null for the default Copilot home`);
  }
  if (canonical(dir) === canonical(homeDir)) throw new Error(`COPILOT_HOME ${show} is HOME itself`);
  const banned = [`${homeDir}/.claude`, `${homeDir}/.grok`];
  for (const root of banned) {
    for (const c of new Set([canonical(root), canonical(realPathOf(root) ?? root)])) {
      if (canonical(dir) === c || canonical(dir).startsWith(`${c}/`)) {
        throw new Error(`COPILOT_HOME ${show} is ${root === banned[0] ? '<home>/.claude' : 'a Grok home'} or inside it`);
      }
    }
  }
  if (path.posix.basename(canonical(dir)).startsWith('.grok')) {
    throw new Error(`COPILOT_HOME ${show} is a Grok home`);
  }
}

/**
 * Throws unless `dir` is a usable exact CODEX_HOME, the Codex counterpart of assertValidCopilotHome: non-empty, no NUL, no `~` segment,
 * absolute, no trailing slash; not `<home>/.codex` (that is the default home, configDir null); not HOME; not `<home>/.claude`, `<home>/.grok`
 * or `<home>/.copilot` or inside one, and not a directory named as a Grok or Copilot home (`.grok*`, `.copilot*`): any codex started there
 * writes its home tree into the folder (TF 13.2).
 */
export function assertValidCodexHome(dir: string, home: string): void {
  const show = JSON.stringify(dir);
  if (typeof dir !== 'string' || dir === '') {
    throw new Error('CODEX_HOME must not be empty: use configDir null for the default Codex home');
  }
  if (dir.includes('\0')) throw new Error(`CODEX_HOME ${show} contains a NUL byte`);
  if (dir.split('/').some((seg) => seg.startsWith('~'))) {
    throw new Error(`CODEX_HOME ${show} contains '~': pass the expanded absolute path, byte for byte`);
  }
  if (!dir.startsWith('/')) throw new Error(`CODEX_HOME ${show} must be an absolute path`);
  if (dir.length > 1 && dir.endsWith('/')) throw new Error(`CODEX_HOME ${show} must not end with '/'`);
  const canonical = (p: string) => path.posix.normalize(p.normalize('NFC')).replace(/(.)\/+$/, '$1').toLowerCase();
  const homeDir = home.replace(/(.)\/+$/, '$1');
  if (canonical(dir) === canonical(`${homeDir}/.codex`)) {
    throw new Error(`CODEX_HOME ${show} is <home>/.codex: use configDir null for the default Codex home`);
  }
  if (canonical(dir) === canonical(homeDir)) throw new Error(`CODEX_HOME ${show} is HOME itself`);
  const banned: readonly [string, string][] = [[`${homeDir}/.claude`, '<home>/.claude'], [`${homeDir}/.grok`, 'a Grok home'], [`${homeDir}/.copilot`, 'a Copilot home']];
  for (const [root, name] of banned) {
    for (const c of new Set([canonical(root), canonical(realPathOf(root) ?? root)])) {
      if (canonical(dir) === c || canonical(dir).startsWith(`${c}/`)) throw new Error(`CODEX_HOME ${show} is ${name} or inside it`);
    }
  }
  const base = path.posix.basename(canonical(dir));
  if (base.startsWith('.grok')) throw new Error(`CODEX_HOME ${show} is a Grok home`);
  if (base.startsWith('.copilot')) throw new Error(`CODEX_HOME ${show} is a Copilot home`);
}

/**
 * Whether two absolute home folders are one, or one is inside the other, in any spelling: NFC, `//`, `/./`, a trailing slash and case (an
 * APFS volume is case-insensitive by default), by name and by real path. A Grok home and a Claude account's config dir must never overlap
 * (§5.2): grok writes its home tree into its GROK_HOME (TF 10.2), which would be a Claude profile the app did not create (§0 rule 4).
 */
export function homesOverlap(a: string, b: string): boolean {
  const canonical = (p: string) => path.posix.normalize(p.normalize('NFC')).replace(/(.)\/+$/, '$1').toLowerCase();
  const spellings = (p: string) => [...new Set([canonical(p), canonical(realPathOf(p) ?? p)])];
  const inside = (x: string, y: string) => x === y || (y === '/' ? x.startsWith('/') : x.startsWith(`${y}/`));
  return spellings(a).some((x) => spellings(b).some((y) => inside(x, y) || inside(y, x)));
}

/** `p`'s real path: realpath of `p`, else of its nearest existing parent joined with the rest as given; undefined when nothing resolves. */
function realPathOf(p: string): string | undefined {
  const rest: string[] = [];
  for (let at = p; ; at = path.posix.dirname(at)) {
    try {
      return path.posix.join(fs.realpathSync.native(at), ...rest.reverse());
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || at === '/') return undefined;
      rest.push(path.posix.basename(at));
    }
  }
}

function normalizeDir(dir: string, home: string): string | undefined {
  let d = dir;
  if (d === '~') d = home;
  else if (d.startsWith('~/')) d = path.posix.join(home, d.slice(2));
  // Empty and relative entries resolve against the child's cwd: a `security` there would be picked up (TF 1.3). Drop them.
  if (!d.startsWith('/')) return undefined;
  return d.length > 1 ? d.replace(/\/+$/, '') : d;
}

/** sanitizePath with an explicit home for `~/.local/bin` (buildChildEnv passes the child's HOME). */
export function sanitizePathFor(pathValue: string | undefined, home: string): string {
  const input = nonEmpty(pathValue) !== undefined ? pathValue!.split(':') : LAUNCHD_PATH;
  const dirs: string[] = [];
  const seen = new Set<string>();
  const add = (d: string | undefined) => {
    if (d === undefined || seen.has(d)) return;
    seen.add(d);
    dirs.push(d);
  };
  add('/usr/bin'); // before everything else: the CLI resolves `security` through PATH (TF 1.3, 1.5)
  const usable = input.map((raw) => normalizeDir(raw, home)).filter((d): d is string => d !== undefined);
  for (const d of usable.length > 0 ? usable : LAUNCHD_PATH) add(d);   // e.g. PATH=':' or '.': nothing usable left
  add(normalizeDir('~/.local/bin', home)); // native installer
  add('/opt/homebrew/bin');
  add('/usr/local/bin');
  return dirs.join(':');
}

/** Ensure /usr/bin comes before every other dir; append ~/.local/bin, /opt/homebrew/bin, /usr/local/bin when missing (no duplicates). */
export function sanitizePath(path: string | undefined): string {   // ensure /usr/bin before others; add ~/.local/bin, /opt/homebrew/bin
  return sanitizePathFor(path, nonEmpty(process.env.MUXCODE_HOME) ?? os.homedir());
}

/**
 * The env of one child. `account.provider` 'grok' builds a Grok child's (TF 10.2); 'copilot' a Copilot child's; 'codex' a Codex child's; anything else a Claude
 * child's, which is also the base of every child that is neither (git, the helper, a terminal's shell drop CLI_ONLY_KEYS after it).
 * `dropGithubTokens` unsets `GH_TOKEN` and `GITHUB_TOKEN` and is only for the Copilot children (ACP and `copilot login`): git, `gh` and
 * the owner's shell keep them.
 */
export function buildChildEnv(base: Record<string, string | undefined>, account: { configDir: string | null; provider?: AgentProvider },
  opts?: { forLogin?: boolean; browserHelper?: string; extra?: Record<string, string>; home?: string; user?: string; dropGithubTokens?: boolean }): Record<string, string> {
  const o = opts ?? {};
  const grok = account.provider === 'grok';
  const copilot = account.provider === 'copilot';
  const codex = account.provider === 'codex';
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (typeof value !== 'string') continue;
    if (DROPPED_KEY_RE.test(key) || DROPPED_KEYS.includes(key)) continue;
    if (grok && GROK_ONLY_DROPPED_RE.test(key)) continue;
    if (codex && CODEX_ONLY_DROPPED_RE.test(key)) continue;
    if (o.dropGithubTokens && (key === 'GH_TOKEN' || key === 'GITHUB_TOKEN')) continue;
    if (o.forLogin && LOGIN_DROPPED_KEYS.includes(key)) continue;
    env[key] = value;
  }

  const home = nonEmpty(o.home) ?? defaultHome(base);
  env.HOME = home;
  env.USER = nonEmpty(o.user) ?? defaultUser(base);
  env.PATH = sanitizePathFor(base.PATH, home);

  if (grok) {
    // TF 10.2: GROK_HOME only for a non-default home (unset = ~/.grok), byte for byte; never CLAUDE_CONFIG_DIR or a CLI_ONLY_KEYS key.
    if (account.configDir !== null) {
      assertValidGrokHome(account.configDir, home);
      env.GROK_HOME = account.configDir;
    }
    env[GROK_AUTOUPDATER_ENV] = '1';
    for (const key of GROK_COMPAT_OFF) env[key] = 'false';
    for (const key of GROK_TELEMETRY_OPT_OUTS) {
      const v = base[key];
      if (typeof v === 'string' && OPT_OUT_VALUE_RE.test(v.trim())) env[key] = 'false';
    }
  } else if (copilot) {
    // COPILOT_HOME only for a non-default home (unset = ~/.copilot). Never CLAUDE_CONFIG_DIR, and none of Grok's compat cells.
    if (account.configDir !== null) {
      assertValidCopilotHome(account.configDir, home);
      env.COPILOT_HOME = account.configDir;
    }
  } else if (codex) {
    // CODEX_HOME only for a non-default home (unset = ~/.codex, TF 13.2). Never CLAUDE_CONFIG_DIR, and none of Grok's compat cells.
    if (account.configDir !== null) {
      assertValidCodexHome(account.configDir, home);
      env.CODEX_HOME = account.configDir;
    }
  } else {
    if (account.configDir !== null) {
      assertValidConfigDir(account.configDir, home);
      env.CLAUDE_CONFIG_DIR = account.configDir;
    }
    env.CLAUDE_CODE_ENTRYPOINT = 'sdk-ts';
    env.CLAUDE_AGENT_SDK_CLIENT_APP = CLIENT_APP;
    env[STARTUP_FAILURE_RESULTS_ENV] = '1';
  }
  if (o.browserHelper !== undefined) env.BROWSER = o.browserHelper;

  if (o.extra) {
    for (const key of ['CLAUDE_CONFIG_DIR', 'GROK_HOME', 'COPILOT_HOME', 'CODEX_HOME']) {
      if (Object.prototype.hasOwnProperty.call(o.extra, key)) {
        throw new Error(`buildChildEnv: set ${key} through account.configDir, not extra (ARCHITECTURE §0 rule 2)`);
      }
    }
    for (const [key, value] of Object.entries(o.extra)) {
      if (typeof value === 'string') env[key] = value;
    }
  }
  return env;
}
