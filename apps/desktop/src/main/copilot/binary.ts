// Resolve the copilot binary. Order: MUXCODE_COPILOT_BIN (source 'env'; tests point it at tests/fixtures/fake-copilot.mjs) >
// settings.copilotBinary 'custom' (customCopilotBinaryPath) > the login-shell PATH's `copilot` (source 'system'). No copilot ships
// inside MuxCode. Unlike grok, a binary that lives under a Copilot home is not refused: Copilot has no managed self-updating copy
// MuxCode knows about. An env binary that cannot be run falls back to nothing, never to the PATH, so a test can never reach a real
// copilot. A MuxCode whose home is not the OS user's own (MUXCODE_HOME) does not search the PATH. The version comes only from
// `<bin> --version`, run with COPILOT_HOME pointing at an app-owned scratch folder. No tested-version warning: the wire this build
// speaks was read from GitHub's docs, not captured against one CLI version.

import { execFile } from 'node:child_process';
import { accessSync, constants as fsConstants, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppSettings, BinaryInfo } from '@shared/models';
import { buildChildEnv } from '../env/childEnv';

/** The session argv before any model, effort or allow-all flag: ACP over stdio, never the TUI. */
export const COPILOT_AGENT_ARGS: readonly string[] = Object.freeze(['--acp', '--stdio']);
/** What a MuxCode that does not search the PATH says when no copilot was named. */
export const COPILOT_PATH_NOT_SEARCHED = "MuxCode runs with a home that isn't yours (MUXCODE_HOME), so it doesn't look for copilot on the PATH. "
  + 'Set MUXCODE_COPILOT_BIN, or a custom path in Settings.';
const VERSION_TIMEOUT_MS = 10_000;
const VERSION_RE = /(\d+\.\d+\.\d+)/;

/**
 * The first `x.y.z` in `copilot --version`. Accepts `copilot 1.0.0`, `GitHub Copilot CLI 1.0.0`, and a line that only contains
 * the triple. Not a capture of one CLI's banner.
 */
export function parseCopilotVersion(stdout: string): string | null {
  const m = VERSION_RE.exec(stdout);
  return m ? m[1]! : null;
}

export interface CopilotBinaryDeps {
  env: Record<string, string | undefined>;
  pathEnv: string | undefined;
  home: string;
  isExecutable: (p: string) => boolean;
  realpath: (p: string) => string | null;
  version: (bin: string) => Promise<string | null>;
  cwd?: string;
  /** Whether the login-shell PATH is searched at all (default true). resolveCopilotBinary: only when the app's home is the OS user's. */
  searchPath?: boolean;
}

function nonEmpty(v: string | undefined): string | undefined {
  return v !== undefined && v !== '' ? v : undefined;
}

/** The first executable `copilot` on PATH, realpath'd. */
export function findSystemCopilot(d: Pick<CopilotBinaryDeps, 'pathEnv' | 'isExecutable' | 'realpath'>): { path?: string } {
  const seen = new Set<string>();
  for (const raw of (d.pathEnv ?? '').split(':')) {
    if (!raw.startsWith('/')) continue;
    const candidate = path.join(raw, 'copilot');
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (!d.isExecutable(candidate)) continue;
    const real = d.realpath(candidate);
    if (real) return { path: real };
  }
  return {};
}

/** resolveCopilotBinary with injectable dependencies. Never throws; `path: ''` means no copilot to run. */
export async function resolveCopilotBinaryWith(settings: AppSettings, d: CopilotBinaryDeps): Promise<BinaryInfo> {
  const warnings: string[] = [];
  let chosen: { path: string; source: BinaryInfo['source'] } | undefined;
  let system: { path?: string } | undefined;
  const envBin = nonEmpty(d.env.MUXCODE_COPILOT_BIN);
  if (envBin) {
    const p = path.resolve(d.cwd ?? process.cwd(), envBin);
    if (!d.isExecutable(p)) {
      warnings.push(`${p} is not an executable copilot. MuxCode will not look on the PATH instead.`);
      chosen = { path: '', source: 'env' };
    } else {
      chosen = { path: d.realpath(p) ?? p, source: 'env' };
    }
  } else {
    if (settings.copilotBinary === 'custom') {
      const custom = settings.customCopilotBinaryPath;
      if (!custom || !path.isAbsolute(custom)) warnings.push('No custom copilot binary path is set; using the copilot on the PATH.');
      else if (!d.isExecutable(custom)) warnings.push(`${custom} is not an executable copilot. Using the copilot on the PATH.`);
      else chosen = { path: d.realpath(custom) ?? custom, source: 'custom' };
    }
    if (d.searchPath !== false) system = findSystemCopilot(d);
    if (!chosen) {
      if (system?.path) chosen = { path: system.path, source: 'system' };
      else {
        warnings.push(system ? 'No copilot was found on the login-shell PATH.' : COPILOT_PATH_NOT_SEARCHED);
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
 * The env of `copilot --version`: buildChildEnv's Copilot recipe for the default home (no CLAUDE_CONFIG_DIR, COPILOT_* dropped),
 * then COPILOT_HOME pointed at `scratchHome`, an app-owned folder that belongs to no account.
 */
export function copilotVersionEnv(base: Record<string, string | undefined>, home: string, scratchHome: string): Record<string, string> {
  const env = buildChildEnv(base, { configDir: null, provider: 'copilot' }, { home });
  env.COPILOT_HOME = scratchHome;
  return env;
}

/** Runs `<bin> --version` (10 s); null when it fails, times out or prints no version triple. */
export function runCopilotVersion(bin: string, baseEnv: Record<string, string | undefined>, home: string, scratchHome: string): Promise<string | null> {
  return new Promise((resolve) => {
    let env: Record<string, string>;
    try {
      env = copilotVersionEnv(baseEnv, home, scratchHome);
    } catch {
      resolve(null);
      return;
    }
    try {
      execFile(bin, ['--version'], { env, timeout: VERSION_TIMEOUT_MS, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 1024 * 1024 },
        (error, stdout) => resolve(error ? null : parseCopilotVersion(stdout)));
    } catch {
      resolve(null);
    }
  });
}

export interface ResolveCopilotBinaryOptions {
  /** The login-shell env: its PATH is searched. */
  baseEnv: Record<string, string | undefined>;
  home: string;
  /** COPILOT_HOME for `copilot --version`: an app-owned folder (it need not exist). */
  scratchHome: string;
  /** Search the login-shell PATH. Default: only when `home` is the OS user's own. */
  searchPath?: boolean;
}

export async function resolveCopilotBinary(settings: AppSettings, o: ResolveCopilotBinaryOptions): Promise<BinaryInfo> {
  return resolveCopilotBinaryWith(settings, {
    env: process.env,
    pathEnv: o.baseEnv.PATH,
    home: o.home,
    isExecutable: defaultIsExecutable,
    realpath: defaultRealpath,
    version: (bin) => runCopilotVersion(bin, o.baseEnv, o.home, o.scratchHome),
    searchPath: o.searchPath ?? o.home === os.userInfo().homedir,
  });
}
