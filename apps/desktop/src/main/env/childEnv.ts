// buildChildEnv(): the env for every `claude` process MuxCode spawns (docs/ARCHITECTURE.md §0 rules 2-3, §5.2, TF 1.5).
//
// Recipe (TF 1.5): start from the captured login-shell env, drop every ^CLAUDE / ^ANTHROPIC_ key plus AI_AGENT, NODE_OPTIONS
// and DEBUG (and the OSC-8 hyperlink triggers for `auth login`, TF 1.8), keep the normal user vars, guarantee HOME and USER,
// put /usr/bin first on PATH (the CLI runs `security` through PATH), set CLAUDE_CONFIG_DIR only for non-default accounts
// (exact string, validated), then CLAUDE_CODE_ENTRYPOINT / CLAUDE_AGENT_SDK_CLIENT_APP / CLAUDE_CODE_STARTUP_FAILURE_RESULTS, BROWSER,
// and caller extras last.

import os from 'node:os';
import path from 'node:path';
import { version as APP_VERSION } from '../../../package.json';

/** Keys matching this are never inherited (TF 1.5: auth overrides, parent-session leakage, behaviour breakers). */
export const DROPPED_KEY_RE = /^(CLAUDE|ANTHROPIC_)/;
/** Dropped for every child (ARCHITECTURE §0 rule 3). */
export const DROPPED_KEYS: readonly string[] = ['AI_AGENT', 'NODE_OPTIONS', 'DEBUG'];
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

export function buildChildEnv(base: Record<string, string | undefined>, account: { configDir: string | null },
  opts?: { forLogin?: boolean; browserHelper?: string; extra?: Record<string, string>; home?: string; user?: string }): Record<string, string> {
  const o = opts ?? {};
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (typeof value !== 'string') continue;
    if (DROPPED_KEY_RE.test(key) || DROPPED_KEYS.includes(key)) continue;
    if (o.forLogin && LOGIN_DROPPED_KEYS.includes(key)) continue;
    env[key] = value;
  }

  const home = nonEmpty(o.home) ?? defaultHome(base);
  env.HOME = home;
  env.USER = nonEmpty(o.user) ?? defaultUser(base);
  env.PATH = sanitizePathFor(base.PATH, home);

  if (account.configDir !== null) {
    assertValidConfigDir(account.configDir, home);
    env.CLAUDE_CONFIG_DIR = account.configDir;
  }
  env.CLAUDE_CODE_ENTRYPOINT = 'sdk-ts';
  env.CLAUDE_AGENT_SDK_CLIENT_APP = CLIENT_APP;
  env[STARTUP_FAILURE_RESULTS_ENV] = '1';
  if (o.browserHelper !== undefined) env.BROWSER = o.browserHelper;

  if (o.extra) {
    if (Object.prototype.hasOwnProperty.call(o.extra, 'CLAUDE_CONFIG_DIR')) {
      throw new Error('buildChildEnv: set CLAUDE_CONFIG_DIR through account.configDir, not extra (ARCHITECTURE §0 rule 2)');
    }
    for (const [key, value] of Object.entries(o.extra)) {
      if (typeof value === 'string') env[key] = value;
    }
  }
  return env;
}
