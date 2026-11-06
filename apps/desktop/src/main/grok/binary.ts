// Resolve the grok binary (docs/ARCHITECTURE.md §5.3b, grok design D24 and D30, TF 10.1).
//
// Order: MUXCODE_GROK_BIN (source 'env'; tests point it at tests/fixtures/fake-grok.mjs) > settings.grokBinary 'custom'
// (customGrokBinaryPath) > the login-shell PATH's `grok`, realpath'd to the npm package's `grok-native` (source 'system'). No grok ships
// inside MuxCode. `<GROK_HOME>/bin/grok` (the managed copy postinstall puts in a home) is never run, whichever source names it: it is the
// one install the stdio agent updates itself from (TF 10.1). An env binary that is refused falls back to nothing, never to the PATH, so a
// test can never reach a real grok. Nor does a MuxCode whose home is not the OS user's own (MUXCODE_HOME, a test's temp HOME) search the
// PATH: the grok there is the owner's, and a test world gets one only from MUXCODE_GROK_BIN or a custom path it sets (§0 rule 8). The
// version comes only from `<bin> --version`, the one invocation that writes nothing into its home (TF 10.12), run with GROK_HOME pointing
// at an app-owned scratch folder anyway (D15). A version other than the one TF §10 was verified on warns and runs (owner decision).

import { execFile } from 'node:child_process';
import { accessSync, constants as fsConstants, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppSettings, BinaryInfo } from '@shared/models';
import { buildChildEnv } from '../env/childEnv';

/** The version TF §10 was verified on (TF 10.1). */
export const GROK_TESTED_VERSION = '1.0.77';
/** The npm package's Mach-O binary that `grok` on PATH links to (TF 10.1). */
export const GROK_NATIVE_NAME = 'grok-native';
/** The only argv app code ever gives grok for a session or a probe: no TUI, `-p`, `-r` or leader (D30, TF 10.2, TF 10.3). */
export const GROK_AGENT_ARGS: readonly string[] = Object.freeze(['agent', '--no-leader', 'stdio']);
/** What a MuxCode that does not search the PATH says when no grok was named (`searchPath` false: its home is not the OS user's). */
export const GROK_PATH_NOT_SEARCHED = "MuxCode runs with a home that isn't yours (MUXCODE_HOME), so it doesn't look for grok on the PATH. "
  + 'Set MUXCODE_GROK_BIN, or a custom path in Settings › Grok Build.';
const VERSION_TIMEOUT_MS = 10_000;

/** Parses `grok 1.0.77 (1474f9cbdd91)` -> `1.0.77` (TF 10.1). */
export function parseGrokVersion(stdout: string): string | null {
  const m = /^grok (\d+\.\d+\.\d+)/.exec(stdout.trimStart());
  return m ? m[1]! : null;
}

function trimSlashes(p: string): string {
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

/**
 * True for `<grok home>/bin/<anything>`: a `bin` folder whose parent is a `.grok*` folder (the default home and the app's `~/.grok-<x>`
 * homes) or one of `grokHomes` (an exported GROK_HOME). Lexical; callers test the realpath too.
 */
export function isGrokHomeBin(p: string, grokHomes: readonly string[] = []): boolean {
  const resolved = path.resolve(p);
  const dir = path.dirname(resolved);
  if (path.basename(dir) !== 'bin') return false;
  const root = path.dirname(dir);
  if (path.basename(root).startsWith('.grok')) return true;
  return grokHomes.some((h) => path.isAbsolute(h) && trimSlashes(path.resolve(h)) === root);
}

export interface GrokBinaryDeps {
  env: Record<string, string | undefined>;      // source of MUXCODE_GROK_BIN (the app's own env)
  pathEnv: string | undefined;                  // the login-shell PATH (§5.2) the system grok is looked for on
  home: string;
  /** Grok homes besides `<home>/.grok*` whose `bin/` is refused: an exported GROK_HOME (login shell or the app's env). */
  grokHomes?: readonly string[];
  isExecutable: (p: string) => boolean;
  realpath: (p: string) => string | null;
  version: (bin: string) => Promise<string | null>;
  cwd?: string;                                 // base for a relative MUXCODE_GROK_BIN
  /** Whether the login-shell PATH is searched at all (default true). resolveGrokBinary: only when the app's home is the OS user's own. */
  searchPath?: boolean;
}

/** The first `grok` on PATH that is an executable whose realpath is `grok-native` outside any Grok home, with why the others were skipped. */
export function findSystemGrok(d: Pick<GrokBinaryDeps, 'pathEnv' | 'home' | 'grokHomes' | 'isExecutable' | 'realpath'>):
  { path?: string; skipped: string[] } {
  const homes = [path.join(d.home, '.grok'), ...(d.grokHomes ?? [])];
  const skipped: string[] = [];
  const seen = new Set<string>();
  for (const raw of (d.pathEnv ?? '').split(':')) {
    if (!raw.startsWith('/')) continue;               // empty and relative entries resolve against a cwd
    const candidate = path.join(raw, 'grok');
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (!d.isExecutable(candidate)) continue;
    const real = d.realpath(candidate);
    if (!real) continue;
    if (isGrokHomeBin(candidate, homes) || isGrokHomeBin(real, homes)) {
      skipped.push(`${candidate} is a Grok home's managed copy`);
      continue;
    }
    if (path.basename(real) !== GROK_NATIVE_NAME) {
      skipped.push(`${candidate} resolves to ${real}, not the npm package's ${GROK_NATIVE_NAME}`);
      continue;
    }
    return { path: real, skipped };
  }
  return { skipped };
}

function nonEmpty(v: string | undefined): string | undefined {
  return v !== undefined && v !== '' ? v : undefined;
}

/** resolveGrokBinary with injectable dependencies (tests). Never throws; `path: ''` means no grok to run. */
export async function resolveGrokBinaryWith(settings: AppSettings, d: GrokBinaryDeps): Promise<BinaryInfo> {
  const warnings: string[] = [];
  const homes = [path.join(d.home, '.grok'), ...(d.grokHomes ?? [])];
  const managed = (p: string) => isGrokHomeBin(p, homes) || isGrokHomeBin(d.realpath(p) ?? p, homes);
  const refusedText = (p: string) => `${p} is inside a Grok home (its bin/ holds the managed copy, which updates itself); MuxCode never runs it.`;

  let chosen: { path: string; source: BinaryInfo['source'] } | undefined;
  let system: { path?: string; skipped: string[] } | undefined;
  const envBin = nonEmpty(d.env.MUXCODE_GROK_BIN);
  if (envBin) {
    const p = path.resolve(d.cwd ?? process.cwd(), envBin);
    if (managed(p)) {
      warnings.push(refusedText(p));
      chosen = { path: '', source: 'env' };          // no fallback: a test must never reach a real grok
    } else {
      chosen = { path: p, source: 'env' };
    }
  } else {
    if (settings.grokBinary === 'custom') {
      const custom = settings.customGrokBinaryPath;
      if (!custom || !path.isAbsolute(custom)) warnings.push('No custom grok binary path is set; using the grok on the PATH.');
      else if (managed(custom)) warnings.push(`${refusedText(custom)} Using the grok on the PATH.`);
      else chosen = { path: custom, source: 'custom' };
    }
    if (d.searchPath !== false) system = findSystemGrok(d);
    if (!chosen) {
      if (system?.path) chosen = { path: system.path, source: 'system' };
      else {
        const why = system?.skipped.length ? ` (${system.skipped.join('; ')})` : '';
        warnings.push(system
          ? `No grok-native was found on the login-shell PATH${why}. Install it with \`npm i -g @xai-official/grok\`.`
          : GROK_PATH_NOT_SEARCHED);
        chosen = { path: '', source: 'system' };
      }
    }
  }

  const systemPath = system?.path;
  const sameAsSystem = systemPath !== undefined && systemPath === chosen.path;
  const [version, otherSystemVersion] = await Promise.all([
    chosen.path ? d.version(chosen.path) : Promise.resolve(null),
    systemPath && !sameAsSystem ? d.version(systemPath) : Promise.resolve(null),
  ]);
  if (chosen.path && version === null) warnings.push(`Could not read the version of ${chosen.path} (\`--version\` failed).`);
  if (version && version !== GROK_TESTED_VERSION) {
    warnings.push(`MuxCode was tested with Grok ${GROK_TESTED_VERSION}; this grok is ${version}. Sessions still run, but what it sends may differ.`);
  }

  const info: BinaryInfo = { path: chosen.path, version, source: chosen.source };
  if (systemPath) {
    info.systemPath = systemPath;
    info.systemVersion = sameAsSystem ? version : otherSystemVersion;
  }
  if (warnings.length) info.warning = warnings.join(' ');
  return info;
}

function defaultIsExecutable(p: string): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    accessSync(p, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function defaultRealpath(p: string): string | null {
  try {
    return realpathSync.native(p);
  } catch {
    return null;
  }
}

/**
 * The env of `grok --version`: buildChildEnv's Grok recipe for the default home (TF 10.2: the Claude, Grok, xAI, Grove and telemetry
 * keys dropped, GROK_DISABLE_AUTOUPDATER=1, every compat cell off), then GROK_HOME pointed at `scratchHome`, an app-owned folder that
 * belongs to no account (D15): the version is read before the owner chose any home, and `--version` writes nothing anyway (TF 10.12).
 */
export function grokVersionEnv(base: Record<string, string | undefined>, home: string, scratchHome: string): Record<string, string> {
  const env = buildChildEnv(base, { configDir: null, provider: 'grok' }, { home });
  env.GROK_HOME = scratchHome;
  return env;
}

/** Runs `<bin> --version` (10 s); null when it fails, times out or prints no grok version. */
export function runGrokVersion(bin: string, baseEnv: Record<string, string | undefined>, home: string, scratchHome: string): Promise<string | null> {
  return new Promise((resolve) => {
    let env: Record<string, string>;
    try {
      env = grokVersionEnv(baseEnv, home, scratchHome);
    } catch {
      resolve(null);
      return;
    }
    try {
      execFile(bin, ['--version'], { env, timeout: VERSION_TIMEOUT_MS, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 1024 * 1024 },
        (error, stdout) => resolve(error ? null : parseGrokVersion(stdout)));
    } catch {
      resolve(null);
    }
  });
}

export interface ResolveGrokBinaryOptions {
  /** The login-shell env (§5.2): its PATH is searched, its GROK_HOME refused. */
  baseEnv: Record<string, string | undefined>;
  home: string;
  /** GROK_HOME for `grok --version`: an app-owned folder (it need not exist). */
  scratchHome: string;
  /**
   * Search the login-shell PATH for grok. Default: only when `home` is the OS user's own (`os.userInfo().homedir`), so a MuxCode on
   * another home — an E2E world, a test's temp HOME, a scratch MUXCODE_HOME — never runs the owner's grok by itself (§0 rule 8).
   */
  searchPath?: boolean;
}

export async function resolveGrokBinary(settings: AppSettings, o: ResolveGrokBinaryOptions): Promise<BinaryInfo> {
  const grokHomes = [o.baseEnv.GROK_HOME, process.env.GROK_HOME].filter((h): h is string => !!h && path.isAbsolute(h));
  return resolveGrokBinaryWith(settings, {
    env: process.env,
    pathEnv: o.baseEnv.PATH,
    home: o.home,
    grokHomes,
    isExecutable: defaultIsExecutable,
    realpath: defaultRealpath,
    version: (bin) => runGrokVersion(bin, o.baseEnv, o.home, o.scratchHome),
    searchPath: o.searchPath ?? o.home === os.userInfo().homedir,
  });
}
