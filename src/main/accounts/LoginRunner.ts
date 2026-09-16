// `claude auth login` driver (docs/ARCHITECTURE.md §5.6, TF 1.8). The CLI owns every credential; MuxCode only
// relays the sign-in URL and the optional pasted code.
//
// Per attempt: a 0700 BROWSER helper `<loginDir>/<attemptId>.sh` that writes its argv[1] (the automatic URL, redirect to the CLI's
// localhost callback) to `<attemptId>.url`; spawn `<bin> auth login --claudeai [--email e] [--sso]` with
// buildChildEnv(…, { forLogin: true, browserHelper }) (OSC-8 triggers dropped) and CLAUDE_CONFIG_DIR; parse stdout (OSC-8 stripped) for
// the manual URL. The app never connects to the callback port (any GET without a code fails the login, TF 1.8 step 7).
//
// States: starting -> awaiting_browser (a URL is known) -> verifying (a code was pasted) -> success | error | cancelled.
// `awaiting_code` follows a pasted line the CLI rejected ("Invalid code…"): the CLI keeps waiting for another paste.
// Success = stdout `Login successful.` + exit 0. Errors come from stderr `Login failed: …`. No built-in CLI timeout: SIGTERM after
// `timeoutMs` (10 min). `info.url` is the manual URL (works from any browser, with the paste fallback); `urlToOpen()` prefers the
// automatic URL, which completes on its own when opened in a browser on this Mac.

import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { LoginAttemptInfo } from '@shared/ipc';
import { buildChildEnv } from '../env/childEnv';
import { MAX_TIMER_MS } from '../claude/ClaudeProcess';
import { redactForUi, stderrForUi } from '../claude/stderrForUi';
import { killProcessGroup } from '../processGroup';

export const DEFAULT_LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
export const LOGIN_KILL_GRACE_MS = 5_000;
const URL_POLL_MS = 100;
const EXIT_CLOSE_GRACE_MS = 2_000;
const MAX_STDOUT_CHARS = 256 * 1024;
const MAX_ATTEMPTS_KEPT = 20;

/** How long an end-of-output URL must stay unchanged before it counts as complete (the CLI may still be writing it). */
const URL_SETTLE_MS = 250;

const MANUAL_URL_RE = /If the browser didn't open, visit: (\S+)(\s|$)/;
const INVALID_CODE_RE = /Invalid code\.[^\n]*(?=\n)/;
const LOGIN_FAILED_RE = /Login failed: ([^\n]*)/;
/** `--email <hint>`: one address, no whitespace/control characters, not starting with '-' (it must never read as another option). */
const EMAIL_HINT_RE = /^[^\s\x00-\x1f\x7f@-][^\s\x00-\x1f\x7f@]*@[^\s\x00-\x1f\x7f@]+$/;

/** True when `hint` can be passed as `--email <hint>`. */
export function isValidEmailHint(hint: string): boolean {
  return typeof hint === 'string' && hint.length <= 320 && EMAIL_HINT_RE.test(hint);
}

/** Removes OSC-8 hyperlink wrappers (TF 1.8 step 5) and other OSC / CSI escape sequences. */
export function stripTerminalEscapes(s: string): string {
  return s
    .replace(/\x1b\]8;;[^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

/**
 * What the login's stdout says so far: the manual sign-in URL and whether it reported success. A URL counts once whitespace follows it;
 * one that ends the output only counts with `atEnd` (no more output for a while, or the process exited), since it may still be arriving.
 */
export function parseLoginStdout(stdout: string, atEnd = false): { manualUrl?: string; success: boolean } {
  const text = stripTerminalEscapes(stdout);
  const m = MANUAL_URL_RE.exec(text);
  // The paste prompt has no trailing newline (TF 1.8 step 4), so the success line can follow it on the same line.
  const out: { manualUrl?: string; success: boolean } = { success: /(^|\n|> )Login successful\.\r?(\n|$)/.test(text) };
  if (m && (m[2] !== '' || atEnd) && isHttpsUrl(m[1])) out.manualUrl = m[1];
  return out;
}

function isHttpsUrl(s: string): boolean {
  try {
    return new URL(s).protocol === 'https:';
  } catch {
    return false;
  }
}

function oauthStateOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).searchParams.get('state') ?? undefined;
  } catch {
    return undefined;
  }
}

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

type State = LoginAttemptInfo['state'];
const FINAL: ReadonlySet<State> = new Set<State>(['success', 'error', 'cancelled']);

interface Attempt {
  info: LoginAttemptInfo;
  child?: ChildProcess;
  helper: string;
  urlFile: string;
  autoUrl?: string;
  manualUrl?: string;
  manualUrlProvisional?: boolean;  // taken from the end of the output (no whitespace after it yet)
  stdout: string;
  stderr: string;
  pasteStderr: string;             // stderr since the last submitCode (the "Invalid code" check)
  settle?: NodeJS.Timeout;         // URL_SETTLE_MS wait for a URL that ends the output
  timer?: NodeJS.Timeout;
  poll?: NodeJS.Timeout;
  killTimer?: NodeJS.Timeout;
  exited: Promise<void>;
  markExited: () => void;
  hasExited: boolean;
}

export class LoginRunner extends EventEmitter {   // emits 'changed' (LoginAttemptInfo)
  private readonly o: { binary: () => string; baseEnv: () => Record<string, string | undefined>; loginDir: string; cwd: string; timeoutMs?: number };
  private readonly attempts = new Map<string, Attempt>();

  constructor(o: { binary: () => string; baseEnv: () => Record<string, string | undefined>; loginDir: string; cwd: string; timeoutMs?: number }) {
    super();
    this.o = o;
  }

  start(o: { configDir: string; emailHint?: string; sso?: boolean }): LoginAttemptInfo {
    return this.startWith(o);
  }

  /**
   * start() that also accepts the default profile (`configDir: null`, re-login only: CLAUDE_CONFIG_DIR stays unset). Its
   * LoginAttemptInfo.configDir is then `<HOME>/.claude` for display; never use that string as a config dir (TF 1.3).
   */
  startWith(o: { configDir: string | null; emailHint?: string; sso?: boolean }): LoginAttemptInfo {
    const attemptId = randomUUID();
    const helper = path.join(this.o.loginDir, `${attemptId}.sh`);
    const urlFile = path.join(this.o.loginDir, `${attemptId}.url`);
    let markExited!: () => void;
    const exited = new Promise<void>((resolve) => { markExited = resolve; });
    const a: Attempt = {
      info: { attemptId, configDir: o.configDir ?? '', state: 'starting' }, helper, urlFile, stdout: '', stderr: '', pasteStderr: '', exited,
      markExited: () => { a.hasExited = true; markExited(); }, hasExited: false,
    };
    this.attempts.set(attemptId, a);
    this.prune();

    let env: Record<string, string> = {};
    const args = ['auth', 'login', '--claudeai'];
    if (o.emailHint) args.push('--email', o.emailHint);
    if (o.sso) args.push('--sso');
    try {
      if (o.emailHint && !isValidEmailHint(o.emailHint)) throw new Error(`${JSON.stringify(o.emailHint)} is not a usable email address`);
      env = buildChildEnv(this.o.baseEnv(), { configDir: o.configDir }, { forLogin: true, browserHelper: helper });
      if (o.configDir === null) a.info.configDir = path.join(env.HOME, '.claude');
      mkdirSync(this.o.loginDir, { recursive: true, mode: 0o700 });
      // BROWSER runs as one executable with the URL as argv[1] (TF 1.8 step 2); the url file path is baked in.
      writeFileSync(helper, `#!/bin/sh\nprintf '%s\\n' "$1" > ${shQuote(urlFile)}\n`, { mode: 0o700, flag: 'wx' });
      chmodSync(helper, 0o700);
      const binary = this.o.binary();
      if (!binary) throw new Error('claude binary not found');
      // Own process group (setsid): the kill escalation below also stops what `auth login` started (processGroup.ts).
      a.child = spawn(binary, args, { cwd: this.o.cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    } catch (e) {
      this.fail(a, e instanceof Error ? e.message : String(e));
      this.cleanupFiles(a);
      a.markExited();
      return { ...a.info };
    }

    const child = a.child;
    child.stdin?.on('error', () => { /* EPIPE after exit */ });
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (a.stdout.length < MAX_STDOUT_CHARS) a.stdout += chunk;
      this.checkStdout(a, false);
    });
    child.stderr?.on('data', (chunk: string) => {
      a.stderr = (a.stderr + chunk).slice(-16_384);
      if (a.info.state !== 'verifying') return;
      a.pasteStderr = (a.pasteStderr + chunk).slice(-4096);   // the message may arrive in pieces
      const invalid = INVALID_CODE_RE.exec(stripTerminalEscapes(a.pasteStderr));
      if (invalid) {
        a.pasteStderr = '';
        a.info.state = 'awaiting_code';
        a.info.error = redactForUi(invalid[0], env);
        this.emitChanged(a);
      }
    });
    child.on('error', (e) => {
      if (!FINAL.has(a.info.state)) this.fail(a, e.message);
      this.finish(a);
    });
    const onExited = (code: number | null) => {
      if (a.hasExited) return;
      if (!FINAL.has(a.info.state)) {
        const stdout = parseLoginStdout(`${a.stdout}\n`);
        if (code === 0 && stdout.success) {
          a.info.state = 'success';
          delete a.info.error;
          this.emitChanged(a);
        } else {
          // stderr text reaches the sign-in dialog: redacted like every stderr-derived UI string (§0 rule 1).
          const stderr = stripTerminalEscapes(a.stderr);
          const failed = LOGIN_FAILED_RE.exec(stderr);
          const last = stderrForUi(stderr, 1, env);
          this.fail(a, failed ? `Login failed: ${redactForUi(failed[1].trim(), env)}` : last ? `Sign-in exited with code ${code}: ${last}` : `Sign-in exited with code ${code}`);
        }
      }
      this.finish(a);
    };
    child.on('close', onExited);
    // A grandchild holding the pipes would delay 'close' indefinitely: settle 2 s after 'exit' at the latest.
    child.on('exit', (code) => setTimeout(() => onExited(code), EXIT_CLOSE_GRACE_MS).unref());

    a.poll = setInterval(() => this.pollUrlFile(a), URL_POLL_MS);
    a.poll.unref?.();
    const timeoutMs = this.o.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
    if (Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= MAX_TIMER_MS) {
      a.timer = setTimeout(() => {
        if (FINAL.has(a.info.state)) return;
        this.fail(a, `Sign-in timed out after ${Math.round(timeoutMs / 1000)} s`);
        this.terminate(a);
      }, timeoutMs);
      a.timer.unref?.();
    }
    this.emitChanged(a);
    return { ...a.info };
  }

  submitCode(attemptId: string, code: string): void {
    const a = this.attempts.get(attemptId);
    if (!a) throw new Error('Unknown sign-in attempt');
    if (FINAL.has(a.info.state) || !a.child || a.hasExited) throw new Error('This sign-in attempt is no longer running');
    const line = String(code ?? '').split(/[\r\n]/).map((l) => l.trim()).find(Boolean) ?? '';
    if (!line) throw new Error('Paste the code shown after signing in');
    // The part after '#' is not checked by the CLI (TF 1.8 step 6); a bare code gets the attempt's state appended.
    const payload = line.includes('#') ? line : `${line}#${oauthStateOf(a.manualUrl ?? a.autoUrl) ?? ''}`;
    a.pasteStderr = '';
    a.child.stdin?.write(`${payload}\n`);
    a.info.state = 'verifying';
    delete a.info.error;
    this.emitChanged(a);
  }

  cancel(attemptId: string): void {
    const a = this.attempts.get(attemptId);
    if (!a || FINAL.has(a.info.state)) return;
    a.info.state = 'cancelled';
    delete a.info.error;
    this.emitChanged(a);
    this.terminate(a);
  }

  get(attemptId: string): LoginAttemptInfo | undefined {
    const a = this.attempts.get(attemptId);
    return a ? { ...a.info } : undefined;
  }

  /** The URL to open in a browser: the automatic URL when captured (completes through the CLI's callback), else the manual URL. */
  urlToOpen(attemptId: string): string | undefined {
    const a = this.attempts.get(attemptId);
    return a ? a.autoUrl ?? a.manualUrl : undefined;
  }

  /** Resolves once the attempt's process has exited and its files are cleaned up (immediately for unknown attempts). */
  waitForExit(attemptId: string): Promise<void> {
    return this.attempts.get(attemptId)?.exited ?? Promise.resolve();
  }

  /** Cancels every running attempt and waits (bounded by the kill grace) for their processes to exit. */
  async dispose(): Promise<void> {
    const running = [...this.attempts.values()].filter((a) => !a.hasExited);
    for (const a of running) this.cancel(a.info.attemptId);
    await Promise.all(running.map((a) => a.exited));
  }

  // ---- internals ----

  private emitChanged(a: Attempt): void {
    try {
      this.emit('changed', { ...a.info });
    } catch (e) {
      console.error('LoginRunner listener failed', e);
    }
  }

  private fail(a: Attempt, message: string): void {
    a.info.state = 'error';
    a.info.error = message;
    this.emitChanged(a);
  }

  private urlKnown(a: Attempt): void {
    const url = a.manualUrl ?? a.autoUrl;
    if (url && a.info.url !== url) a.info.url = url;
    if (a.info.state === 'starting') a.info.state = 'awaiting_browser';
    if (!FINAL.has(a.info.state)) this.emitChanged(a);
  }

  /** Picks the manual URL out of stdout; a URL at the very end of the output is taken once it has not grown for URL_SETTLE_MS. */
  private checkStdout(a: Attempt, atEnd: boolean): void {
    if ((a.manualUrl && !a.manualUrlProvisional) || FINAL.has(a.info.state)) return;
    if (a.settle) clearTimeout(a.settle);
    a.settle = undefined;
    const parsed = parseLoginStdout(a.stdout, atEnd || a.manualUrlProvisional === true);
    if (parsed.manualUrl) {
      // A URL taken from the end of the output stays provisional until whitespace follows it: a late rest of the line replaces it.
      a.manualUrlProvisional = !parseLoginStdout(a.stdout).manualUrl;
      if (parsed.manualUrl !== a.manualUrl) {
        a.manualUrl = parsed.manualUrl;
        this.urlKnown(a);
      }
      return;
    }
    if (!atEnd && MANUAL_URL_RE.test(stripTerminalEscapes(a.stdout))) {
      a.settle = setTimeout(() => this.checkStdout(a, true), URL_SETTLE_MS);
      a.settle.unref?.();
    }
  }

  private pollUrlFile(a: Attempt): void {
    if (a.autoUrl || FINAL.has(a.info.state)) return this.stopPolling(a);
    let text: string;
    try {
      text = readFileSync(a.urlFile, 'utf8');
    } catch {
      return;
    }
    if (!text.endsWith('\n')) return;   // still being written
    const url = text.trim();
    if (!isHttpsUrl(url)) return;
    a.autoUrl = url;
    this.stopPolling(a);
    this.urlKnown(a);
  }

  private stopPolling(a: Attempt): void {
    if (a.poll) clearInterval(a.poll);
    a.poll = undefined;
  }

  private terminate(a: Attempt): void {
    const child = a.child;
    if (!child || a.hasExited) return;
    try {
      child.kill('SIGTERM');
    } catch {
      /* already gone */
    }
    a.killTimer ??= setTimeout(() => {
      if (!a.hasExited && !killProcessGroup(child.pid, 'SIGKILL')) {
        try {
          child.kill('SIGKILL');
        } catch {
          /* gone */
        }
      }
    }, LOGIN_KILL_GRACE_MS);
    a.killTimer.unref?.();
  }

  private finish(a: Attempt): void {
    if (a.hasExited) return;
    if (a.timer) clearTimeout(a.timer);
    if (a.killTimer) clearTimeout(a.killTimer);
    if (a.settle) clearTimeout(a.settle);
    this.stopPolling(a);
    this.cleanupFiles(a);
    a.markExited();
  }

  private cleanupFiles(a: Attempt): void {
    const rm = () => {
      for (const f of [a.helper, a.urlFile]) {
        try {
          rmSync(f, { force: true });
        } catch {
          /* ignore */
        }
      }
    };
    rm();
    // A BROWSER helper the CLI started just before it ended can still write the url file: remove it once more a little later.
    setTimeout(rm, URL_SETTLE_MS * 4).unref?.();
  }

  private prune(): void {
    if (this.attempts.size <= MAX_ATTEMPTS_KEPT) return;
    for (const [id, a] of this.attempts) {
      if (this.attempts.size <= MAX_ATTEMPTS_KEPT) break;
      if (a.hasExited) this.attempts.delete(id);
    }
  }
}
