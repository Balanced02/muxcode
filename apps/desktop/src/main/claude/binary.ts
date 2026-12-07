// Resolve the claude binary (docs/ARCHITECTURE.md §5.3, TF 5.1). See docs/BUILD-NOTES.md §4 "Pinned CLI binary".
//
// Order: MUXCODE_CLAUDE_BIN (source 'env') > settings.claudeBinary: 'custom' (customBinaryPath) | 'system' | 'bundled' (default).
// The bundled binary is the SDK's platform package; in a packaged app it lives under app.asar.unpacked. A release build has none
// (BinaryInfo.bundled false): 'bundled' then runs the system install without a warning, and with no install either the path is ''
// and the warning is CLAUDE_NOT_INSTALLED. Versions come only from
// `<bin> --version`, run with buildChildEnv (default profile, no config dir; it creates no files). The system install is always
// reported too (systemPath / systemVersion), with a warning when it is newer than the binary in use.

import { execFile } from 'node:child_process';
import { accessSync, constants as fsConstants, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { AppSettings, BinaryInfo } from '@shared/models';
import { buildChildEnv } from '../env/childEnv';
import { homeDir } from '../paths';

export const BUNDLED_CLAUDE_SPECIFIER = '@anthropic-ai/claude-agent-sdk-darwin-arm64/claude';
const VERSION_TIMEOUT_MS = 10_000;

/** Where a system-wide claude is looked for, in order (native installer, Homebrew arm64, Homebrew x64 / npm -g). */
export function systemClaudeCandidates(home: string): string[] {
  return [path.join(home, '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'];
}

/** `app.asar/…` -> `app.asar.unpacked/…`: spawned binaries must use the real on-disk path (BUILD-NOTES §4). */
export function unpackedAsarPath(p: string): string {
  return p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
}

/** Parses `2.1.273 (Claude Code)` -> `2.1.273`. */
export function parseClaudeVersion(stdout: string): string | null {
  const m = /^\s*(\d+\.\d+\.\d+)/.exec(stdout);
  return m ? m[1] : null;
}

/** Numeric x.y.z comparison: <0, 0, >0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export interface BinaryResolveDeps {
  env: Record<string, string | undefined>;                 // source of MUXCODE_CLAUDE_BIN and the version-check env
  home: string;
  resolveBundled: () => string | null;                     // absolute path or null when the platform package is missing
  isExecutable: (p: string) => boolean;
  version: (bin: string) => Promise<string | null>;
  systemCandidates?: string[];                             // default systemClaudeCandidates(home)
  cwd?: string;                                            // base for a relative MUXCODE_CLAUDE_BIN
}

/**
 * Absolute path of the pinned SDK binary (app.asar.unpacked in a packaged app), or null when the platform package is missing.
 * `resolve` / `exists` are injectable for tests.
 */
export function bundledClaudePath(resolve?: (specifier: string) => string, exists: (p: string) => boolean = existsSync): string | null {
  try {
    const resolveFn = resolve ?? (typeof require === 'function' ? require : createRequire(import.meta.url)).resolve;
    // require.resolve sees the file inside app.asar; the unpacked copy is what gets spawned, so it must exist on disk too.
    const p = unpackedAsarPath(resolveFn(BUNDLED_CLAUDE_SPECIFIER));
    return exists(p) ? p : null;
  } catch {
    return null;
  }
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

/** Runs `<bin> --version` with a scrubbed default-profile env; null when it fails, times out or prints no version. */
export function runVersion(bin: string, baseEnv: Record<string, string | undefined>, home: string): Promise<string | null> {
  return new Promise((resolve) => {
    let env: Record<string, string>;
    try {
      env = buildChildEnv(baseEnv, { configDir: null }, { home });
    } catch {
      resolve(null);
      return;
    }
    try {
      execFile(bin, ['--version'], { env, timeout: VERSION_TIMEOUT_MS, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 1024 * 1024 },
        (error, stdout) => resolve(error ? null : parseClaudeVersion(stdout)));
    } catch {
      resolve(null);
    }
  });
}

function nonEmpty(v: string | undefined): string | undefined {
  return v !== undefined && v !== '' ? v : undefined;
}

/**
 * The warning (and a session's start error) when there is no claude to run: no bundled one in this build, and none of the system
 * candidates. Says where MuxCode looked and both ways out.
 */
export const CLAUDE_NOT_INSTALLED =
  "Claude Code isn't installed: MuxCode looked in ~/.local/bin, /opt/homebrew/bin and /usr/local/bin. Install it " +
  '(https://code.claude.com/docs/en/setup), or choose Custom under Settings › Claude Code › Binary and enter its path.';

/** resolveClaudeBinary with injectable dependencies (tests). */
export async function resolveClaudeBinaryWith(settings: AppSettings, d: BinaryResolveDeps): Promise<BinaryInfo> {
  const warnings: string[] = [];
  const systemPath = (d.systemCandidates ?? systemClaudeCandidates(d.home)).find((p) => d.isExecutable(p));
  // A release build carries no pinned claude (docs/RELEASING.md: it is Anthropic's and isn't redistributed). The system install is
  // then the expected choice, not a fallback worth a warning, and the setting's default 'bundled' simply runs it.
  const bundled = d.resolveBundled();
  const fallback = bundled
    ? { path: bundled, source: 'bundled' as const, name: 'the bundled binary' }
    : systemPath ? { path: systemPath, source: 'system' as const, name: 'the system install' } : undefined;

  let chosen: { path: string; source: BinaryInfo['source'] } | undefined;
  const envBin = nonEmpty(d.env.MUXCODE_CLAUDE_BIN);
  if (envBin) {
    chosen = { path: path.resolve(d.cwd ?? process.cwd(), envBin), source: 'env' };
  } else if (settings.claudeBinary === 'custom') {
    if (settings.customBinaryPath && path.isAbsolute(settings.customBinaryPath)) {
      chosen = { path: settings.customBinaryPath, source: 'custom' };
    } else {
      warnings.push(fallback ? `No custom claude binary path is set; using ${fallback.name}.` : 'No custom claude binary path is set.');
    }
  } else if (settings.claudeBinary === 'system') {
    if (systemPath) chosen = { path: systemPath, source: 'system' };
    // With nothing bundled either, CLAUDE_NOT_INSTALLED below says it all.
    else if (bundled) warnings.push('No system claude install found (~/.local/bin, /opt/homebrew/bin, /usr/local/bin); using the bundled binary.');
  }
  if (!chosen) {
    if (fallback) {
      chosen = { path: fallback.path, source: fallback.source };
    } else {
      warnings.push(CLAUDE_NOT_INSTALLED);
      chosen = { path: '', source: 'system' };
    }
  }

  const sameAsSystem = systemPath !== undefined && systemPath === chosen.path;
  const [version, otherSystemVersion] = await Promise.all([
    chosen.path ? d.version(chosen.path) : Promise.resolve(null),
    systemPath && !sameAsSystem ? d.version(systemPath) : Promise.resolve(null),
  ]);
  const sysVersion = sameAsSystem ? version : otherSystemVersion;

  if (chosen.path && version === null) {
    warnings.push(`Could not read the version of ${chosen.path} (\`--version\` failed).`);
  }
  if (systemPath && !sameAsSystem && sysVersion && version && compareVersions(sysVersion, version) > 0) {
    warnings.push(`The system claude (${sysVersion}) is newer than the ${chosen.source} binary in use (${version}).`);
  }

  const info: BinaryInfo = { path: chosen.path, version, source: chosen.source, bundled: bundled !== null };
  if (systemPath) {
    info.systemPath = systemPath;
    info.systemVersion = sysVersion;
  }
  if (warnings.length) info.warning = warnings.join(' ');
  return info;
}

export async function resolveClaudeBinary(settings: AppSettings): Promise<BinaryInfo> {
  // order: MUXCODE_CLAUDE_BIN (source 'env') > settings (custom|system|bundled). bundled = require.resolve of
  // '@anthropic-ai/claude-agent-sdk-darwin-arm64/claude' (in packaged app: app.asar.unpacked path). Version via `<bin> --version`.
  // Always also report systemPath/systemVersion (~/.local/bin/claude etc.) and warn when system is newer than the one in use.
  const home = homeDir();
  return resolveClaudeBinaryWith(settings, {
    env: process.env,
    home,
    resolveBundled: () => bundledClaudePath(),
    isExecutable: defaultIsExecutable,
    version: (bin) => runVersion(bin, process.env, home),
  });
}
