// `claude auth status` runner (docs/ARCHITECTURE.md §5.6, TF 1.6). Only run on dirs that already exist as profiles.
// It is a local presence check (never contacts the server), so `loggedIn` means "credentials present", not "valid". In a dir without a
// global config the CLI would create `.claude.json`, a lock dir and a backup (TF 1.6), so it is never run there.

import { spawn } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import type { AuthStatus } from '@shared/models';
import { signInEndFromCli } from '@shared/accounts';
import { buildChildEnv } from '../env/childEnv';
import { MAX_TIMER_MS } from '../claude/ClaudeProcess';
import { stderrForUi } from '../claude/stderrForUi';
import { loadGlobalConfig } from './globalConfig';

export const AUTH_STATUS_TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 1024 * 1024;

export interface AuthStatusRunOptions { binary: string; configDir: string | null; baseEnv: Record<string, string | undefined>; cwd: string }

export async function runAuthStatus(o: { binary: string; configDir: string | null; baseEnv: Record<string, string | undefined>; cwd: string }): Promise<AuthStatus> {
  return runAuthStatusWith(o);
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

/**
 * Maps the `auth status` JSON (TF 1.6) to AuthStatus. Unknown keys are ignored; `subscriptionType: null` is left out. `loginExpiresAt`
 * (2.1.318+: the stored claude.ai login's end, an ISO instant the CLI computes, so no token is read) becomes epoch ms; its `null` stays
 * null, and a value that is no instant is left out.
 */
export function parseAuthStatusOutput(stdout: string, exitCode: number): AuthStatus {
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  let raw: unknown;
  if (start >= 0 && end > start) {
    try {
      raw = JSON.parse(stdout.slice(start, end + 1));
    } catch {
      raw = undefined;
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { loggedIn: false, exitCode, error: 'unparsable auth status output' };
  }
  const r = raw as Record<string, unknown>;
  const s: AuthStatus = { loggedIn: r.loggedIn === true, exitCode };
  const copy = (key: 'authMethod' | 'apiProvider' | 'apiKeySource' | 'email' | 'orgId' | 'orgName' | 'subscriptionType' | 'configDirectory') => {
    const v = str(r[key]);
    if (v !== undefined) s[key] = v;
  };
  copy('authMethod'); copy('apiProvider'); copy('apiKeySource'); copy('email'); copy('orgId'); copy('orgName');
  copy('subscriptionType'); copy('configDirectory');
  if (typeof r.projectsDirectory === 'string' || r.projectsDirectory === null) s.projectsDirectory = r.projectsDirectory;
  const endsAt = r.loginExpiresAt === null ? null : signInEndFromCli(r.loginExpiresAt);
  if (endsAt !== undefined) s.loginExpiresAt = endsAt;
  return s;
}

/** The last stderr line for AuthStatus.error (scan warnings, statusDetail): secrets redacted (§0 rule 1), at most 300 characters. */
function lastLine(text: string, env: Record<string, string | undefined>): string {
  const line = stderrForUi(text, 1, env);
  return line.length > 300 ? `${line.slice(0, 300)}…` : line;
}

/** runAuthStatus with a configurable timeout (tests). Never throws. */
export async function runAuthStatusWith(o: AuthStatusRunOptions, opts: { timeoutMs?: number } = {}): Promise<AuthStatus> {
  let env: Record<string, string>;
  try {
    env = buildChildEnv(o.baseEnv, { configDir: o.configDir });
  } catch (e) {
    return { loggedIn: false, exitCode: -1, error: e instanceof Error ? e.message : String(e) };
  }
  // The child's HOME decides where the default profile's global config lives, so check the same file the CLI would use.
  const gc = await loadGlobalConfig(o.configDir, env.HOME, async (p) => {
    try {
      return (await fsp.stat(p)).isFile() ? '' : null;
    } catch {
      return null;
    }
  });
  if (!gc.exists) return { loggedIn: false, exitCode: -1, error: 'profile not initialised' };
  if (!o.binary) return { loggedIn: false, exitCode: -1, error: 'claude binary not found' };

  const timeoutMs = opts.timeoutMs ?? AUTH_STATUS_TIMEOUT_MS;
  return new Promise<AuthStatus>((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (s: AuthStatus) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(s);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(o.binary, ['auth', 'status'], { cwd: o.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      finish({ loggedIn: false, exitCode: -1, error: e instanceof Error ? e.message : String(e) });
      return;
    }
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => { if (stdout.length < MAX_OUTPUT_BYTES) stdout += d; });
    child.stderr?.on('data', (d: string) => { if (stderr.length < MAX_OUTPUT_BYTES) stderr += d; });
    child.on('error', (e) => finish({ loggedIn: false, exitCode: -1, error: e.message }));
    child.on('close', (code, signal) => {
      if (timedOut) {
        finish({ loggedIn: false, exitCode: -1, error: `auth status timed out after ${timeoutMs} ms` });
        return;
      }
      const exitCode = code ?? -1;
      const s = parseAuthStatusOutput(stdout, exitCode);
      if (s.error !== undefined || code === null) {
        const why = lastLine(stderr, env) || (signal ? `killed by ${signal}` : `exit code ${exitCode}`);
        s.error = s.error !== undefined ? `${s.error}: ${why}` : why;
      }
      finish(s);
    });
    if (Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= MAX_TIMER_MS) {
      timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
        finish({ loggedIn: false, exitCode: -1, error: `auth status timed out after ${timeoutMs} ms` });
      }, timeoutMs);
    }
  });
}
