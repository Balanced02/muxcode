// Capture the login-shell environment once (docs/ARCHITECTURE.md §5.2, TF 1.5).
// A GUI app launched by launchd has a minimal PATH, so child processes start from the user's login-shell env.
//
// `$SHELL -lic` prints a start marker, then `env -0`, then an end marker. Only the bytes between the markers are parsed, so
// anything the rc files print (banners, prompts, instant-prompt noise) is ignored. The markers are assembled by the shell at
// run time (two printf arguments), so an rc file that echoes the command line (xtrace/verbose) can't fake one.
// Never throws: a missing shell, a non-zero exit, unparsable output or a timeout all fall back to process.env.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import os from 'node:os';

export const DEFAULT_SHELL = '/bin/zsh';
export const DEFAULT_SHELL_ENV_TIMEOUT_MS = 5_000;
/** rc noise beyond this without both markers means something is spewing output: give up early. */
const MAX_CAPTURE_BYTES = 16 * 1024 * 1024;

/** Variables that describe the capture shell itself rather than the user's environment. */
const SHELL_LOCAL_KEYS = new Set(['_', 'PWD', 'OLDPWD', 'SHLVL']);

export interface ShellEnvCaptureResult {
  env: Record<string, string>;
  source: 'shell' | 'fallback';
  error?: string;
  durationMs: number;
}

function processEnvCopy(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') out[k] = v;
  return out;
}

/** Parses the NUL-separated `env -0` block between the markers. Returns undefined when the markers are missing. */
export function parseMarkedEnv(output: Buffer, startMarker: string, endMarker: string): Record<string, string> | undefined {
  const start = output.indexOf(startMarker, 0, 'utf8');
  if (start < 0) return undefined;
  const bodyStart = start + Buffer.byteLength(startMarker);
  const end = output.indexOf(endMarker, bodyStart, 'utf8');
  if (end < 0) return undefined;
  const body = output.subarray(bodyStart, end).toString('utf8');
  const env: Record<string, string> = {};
  for (const entry of body.split('\0')) {
    const eq = entry.indexOf('=');
    if (eq <= 0) continue;               // empty entry or no key
    const key = entry.slice(0, eq);
    if (SHELL_LOCAL_KEYS.has(key)) continue;
    env[key] = entry.slice(eq + 1);
  }
  return env;
}

/**
 * One uncached capture. `env` is the environment the shell starts with (default process.env).
 * Exported for tests; the app calls captureLoginShellEnv().
 */
export function runShellEnvCapture(o: { shell?: string; timeoutMs?: number; env?: Record<string, string | undefined> } = {}): Promise<ShellEnvCaptureResult> {
  const shell = o.shell || DEFAULT_SHELL;
  const requested = o.timeoutMs ?? DEFAULT_SHELL_ENV_TIMEOUT_MS;
  // setTimeout turns NaN, Infinity and anything above 2^31-1 ms into 1 ms, which would skip the capture entirely.
  const timeoutMs = Number.isNaN(requested) ? DEFAULT_SHELL_ENV_TIMEOUT_MS : Math.min(Math.max(0, requested), 2_147_483_647);
  const started = Date.now();
  const tag = randomBytes(8).toString('hex');
  const startMarker = `__MUXCODE_ENV_START_${tag}__`;
  const endMarker = `__MUXCODE_ENV_END_${tag}__`;
  const split = (m: string) => `'${m.slice(0, 12)}' '${m.slice(12)}'`;   // printf joins the halves; the full marker never appears in argv
  // `/usr/bin/env`, not `env`: an rc alias or function such as `alias env='env | sort'` would otherwise break the capture.
  const script = `printf '%s%s' ${split(startMarker)}; /usr/bin/env -0; printf '%s%s' ${split(endMarker)}`;

  return new Promise<ShellEnvCaptureResult>((resolve) => {
    let settled = false;
    let output = Buffer.alloc(0);
    let timer: NodeJS.Timeout | undefined;
    const finish = (env: Record<string, string> | undefined, error?: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const durationMs = Date.now() - started;
      if (env && Object.keys(env).length > 0) resolve({ env, source: 'shell', durationMs });
      else resolve({ env: processEnvCopy(), source: 'fallback', error: error ?? 'no environment captured', durationMs });
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(shell, ['-lic', script], {
        env: (o.env ?? process.env) as NodeJS.ProcessEnv,
        stdio: ['ignore', 'pipe', 'ignore'],
        detached: true,              // own session/process group: no controlling tty, and a timeout kills what the rc files started
      });
    } catch (e) {
      finish(undefined, `spawn ${shell} failed: ${(e as Error).message}`);
      return;
    }
    timer = setTimeout(() => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
      }
      finish(undefined, `${shell} did not print its environment within ${timeoutMs} ms`);
    }, timeoutMs);
    // Finish as soon as the end marker arrives: a background job started by an rc file may keep stdout open long after.
    // After that the pipe is only drained (not closed, which would SIGPIPE the job, and not buffered, which would grow forever).
    child.stdout!.on('data', (c: Buffer) => {
      if (settled) return;
      output = Buffer.concat([output, c]);
      const env = parseMarkedEnv(output, startMarker, endMarker);
      if (env) finish(env);
      else if (output.length > MAX_CAPTURE_BYTES) {
        try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
        finish(undefined, `${shell} printed more than ${MAX_CAPTURE_BYTES} bytes without the environment markers`);
      }
      if (settled) output = Buffer.alloc(0);
    });
    child.stdout!.on('error', () => { /* reported through close/error */ });
    child.on('error', (e) => finish(undefined, `spawn ${shell} failed: ${e.message}`));
    child.on('close', (code, signal) => {
      const env = parseMarkedEnv(output, startMarker, endMarker);
      if (env) finish(env);
      else finish(undefined, `${shell} exited (${signal ?? code}) without printing its environment`);
    });
  }).catch((e: unknown) => ({ env: processEnvCopy(), source: 'fallback' as const, error: String(e), durationMs: Date.now() - started }));
}

const cache = new Map<string, Promise<Record<string, string>>>();

/** The login shell from the user database (launchd may not pass $SHELL). */
function userShell(): string | undefined {
  try {
    return os.userInfo().shell ?? undefined;
  } catch {
    return undefined;
  }
}

export function captureLoginShellEnv(opts?: { shell?: string; timeoutMs?: number }): Promise<Record<string, string>> {
  // runs `$SHELL -lic` printing a delimiter + `env -0`; parses NUL-separated; caches; falls back to process.env on failure/timeout
  // Not `async`: repeated calls return the same cached promise object.
  const shell = opts?.shell || process.env.SHELL || userShell() || DEFAULT_SHELL;
  let p = cache.get(shell);
  if (!p) {
    p = runShellEnvCapture({ shell, timeoutMs: opts?.timeoutMs }).then((r) => r.env);
    cache.set(shell, p);
  }
  return p;
}

/** Forget cached captures (tests; or after the user edits their rc files). */
export function resetLoginShellEnvCache(): void {
  cache.clear();
}
