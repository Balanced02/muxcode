// `grok login --device-auth` driver (docs/ARCHITECTURE.md §5.6; grok design D16; TF 10.3, TF 10.12). The CLI owns the credential: MuxCode
// runs its unmodified device-code sign-in in a pty, shows what it prints in the sign-in dialog (the visible sign-in TF 10.3 asks for),
// picks the verification URL and the code out of it for the Copy and Open buttons, and never reads, copies or logs `auth.json`.
//
// Per attempt, under the home's mutex (homeMutex, D14: every grok start rewrites the home's sign-in file, TF 10.3): spawn the resolved
// grok with exactly `login --device-auth` (never browser OAuth: it can bind whichever account the default browser holds, TF 10.3 hazard 2)
// in a pty, with buildChildEnv's Grok recipe (GROK_HOME for a non-default home only). TF 10.12: the text arrives within half a second —
//   To sign in, open this URL in your browser:
//     https://accounts.x.ai/oauth2/device?user_code=<code>
//   …
//   Confirm this code in your browser:
//     <code>
//   …
//   Waiting for authorization...
// — and 1.0.77 also opens that URL in the default browser by itself, through LaunchServices; BROWSER is not consulted (TF 10.12), so no
// helper can catch it. The code is uppercase letters and digits in hyphenated groups.
//
// States: starting (waiting for the home or the text) -> awaiting_browser (URL and code known) -> success | error | cancelled. Success =
// exit 0 AND `<home>/auth.json` exists (stat only). No CLI timeout is relied on: SIGTERM after `timeoutMs` (10 min), SIGKILL to the pty's
// group 5 s later; cancel does the same. `outputTail` is the last 4 KB of the output, escapes stripped, carriage returns applied.

import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import type { LoginAttemptInfo } from '@shared/ipc';
import { buildChildEnv } from '../env/childEnv';
import { MAX_TIMER_MS } from '../claude/ClaudeProcess';
import { redactForUi } from '../claude/stderrForUi';
import { DEFAULT_LOGIN_TIMEOUT_MS, LOGIN_KILL_GRACE_MS, stripTerminalEscapes } from '../accounts/LoginRunner';
import { nodePtySpawn } from '../terminal/ptyFactory';
import type { PtyLike, PtySpawn } from '../terminal/TerminalManager';
import { homeMutex, type HomeMutex } from './homeMutex';
import { GROK_DEFAULT_HOME_NAME, grokAuthFileExists, grokHomeDir } from './paths';

/** The only argv a sign-in runs (D16): the device-code flow, never browser OAuth. */
export const GROK_LOGIN_ARGS: readonly string[] = Object.freeze(['login', '--device-auth']);
/** LoginAttemptInfo.outputTail's size (ipc.ts). */
export const GROK_LOGIN_TAIL_CHARS = 4096;
const MAX_OUTPUT_CHARS = 64 * 1024;
const MAX_ATTEMPTS_KEPT = 20;
const PTY_COLS = 100;
const PTY_ROWS = 30;

/** The verification page: https on x.ai or one of its subdomains (TF 10.12: `accounts.x.ai/oauth2/device`). Anything else is not opened. */
export function isGrokVerificationUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && (u.hostname === 'x.ai' || u.hostname.endsWith('.x.ai'));
  } catch {
    return false;
  }
}

/** A device code: uppercase letters and digits in hyphenated groups (TF 10.12). */
const CODE_RE = /^[A-Z0-9]{2,12}(?:-[A-Z0-9]{2,12}){1,4}$/;
const URL_RE = /https:\/\/[^\s"'<>]+/g;

/** Applies `\r` as a terminal would (a spinner rewriting one line) and turns CRLF into LF, so the text reads as it looked. */
export function applyCarriageReturns(text: string): string {
  return text
    .replace(/\r+\n/g, '\n')
    .split('\n')
    .map((line) => {
      if (!line.includes('\r')) return line;
      const parts = line.split('\r');
      for (let i = parts.length - 1; i >= 0; i--) if (parts[i] !== '') return parts[i]!;
      return '';
    })
    .join('\n');
}

/**
 * What `grok login --device-auth` printed so far (TF 10.12): the verification URL (the first https URL on x.ai, once whitespace follows
 * it) and the code (the line after "Confirm this code in your browser:", else the URL's `user_code`). `text` has its escapes stripped.
 */
export function parseGrokLoginOutput(text: string): { url?: string; userCode?: string } {
  const out: { url?: string; userCode?: string } = {};
  for (const m of text.matchAll(URL_RE)) {
    const end = (m.index ?? 0) + m[0].length;
    if (end >= text.length) break;                         // may still be arriving
    const url = m[0].replace(/[.,;:)\]]+$/, '');
    if (isGrokVerificationUrl(url)) {
      out.url = url;
      break;
    }
  }
  const confirm = /Confirm this code in your browser:[ \t]*\n(?:[ \t]*\n)*[ \t]*(\S+)[ \t]*\n/.exec(text);
  if (confirm && CODE_RE.test(confirm[1]!)) out.userCode = confirm[1];
  else if (out.url) {
    const fromUrl = new URL(out.url).searchParams.get('user_code') ?? undefined;
    if (fromUrl && CODE_RE.test(fromUrl)) out.userCode = fromUrl;
  }
  return out;
}

type State = LoginAttemptInfo['state'];
const FINAL: ReadonlySet<State> = new Set<State>(['success', 'error', 'cancelled']);

interface Attempt {
  info: LoginAttemptInfo;
  configDir: string | null;
  grokHome: string;
  pty?: PtyLike;
  output: string;
  env: Record<string, string>;
  timer?: NodeJS.Timeout;
  killTimer?: NodeJS.Timeout;
  exited: Promise<void>;
  markExited: () => void;
  hasExited: boolean;
}

export interface GrokLoginRunnerOptions {
  /** The resolved grok ('' = none: the attempt fails at once). */
  binary: () => string;
  baseEnv: () => Record<string, string | undefined>;
  /** HOME for the child, and where the default home is (`<home>/.grok`). */
  home: string;
  /** A neutral folder to run in (paths.probeDir()). */
  cwd: string;
  /** Default: node-pty (terminal/ptyFactory.ts), loaded on first use. Tests inject their own. */
  spawn?: PtySpawn;
  /** Default: the app's one. */
  mutex?: HomeMutex;
  timeoutMs?: number;
}

export class GrokLoginRunner extends EventEmitter {   // emits 'changed' (LoginAttemptInfo)
  private readonly o: GrokLoginRunnerOptions;
  private readonly attempts = new Map<string, Attempt>();

  constructor(o: GrokLoginRunnerOptions) {
    super();
    this.o = o;
  }

  /**
   * Starts `grok login --device-auth` for a home: `configDir` null is the default `~/.grok` (GROK_HOME unset; a re-login only), whose
   * LoginAttemptInfo.configDir is then `<home>/.grok` for display. The run waits for the home's mutex; it never throws.
   */
  start(o: { configDir: string | null }): LoginAttemptInfo {
    const attemptId = randomUUID();
    let markExited!: () => void;
    const exited = new Promise<void>((resolve) => { markExited = resolve; });
    const grokHome = grokHomeDir(o.configDir, this.o.home);
    const a: Attempt = {
      info: { attemptId, configDir: o.configDir ?? path.join(this.o.home, GROK_DEFAULT_HOME_NAME), state: 'starting', provider: 'grok' },
      configDir: o.configDir, grokHome, output: '', env: {}, exited, hasExited: false,
      markExited: () => { a.hasExited = true; markExited(); },
    };
    this.attempts.set(attemptId, a);
    this.prune();
    const timeoutMs = this.o.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
    if (Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= MAX_TIMER_MS) {
      a.timer = setTimeout(() => {
        if (FINAL.has(a.info.state)) return;
        this.fail(a, `Sign-in timed out after ${Math.round(timeoutMs / 1000)} s`);
        this.terminate(a);
      }, timeoutMs);
      a.timer.unref?.();
    }
    const mutex = this.o.mutex ?? homeMutex;
    // The mutex is held until the process has exited: no probe or session start rotates the sign-in file under a running login (D14).
    void mutex.withHome(o.configDir, () => this.run(a)).catch((e: unknown) => {
      if (!FINAL.has(a.info.state)) this.fail(a, e instanceof Error ? e.message : String(e));
      this.finish(a);
    });
    return { ...a.info };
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

  /** The verification URL to open in a browser, once the CLI printed it. */
  urlToOpen(attemptId: string): string | undefined {
    return this.attempts.get(attemptId)?.info.url;
  }

  /** Resolves once the attempt's process has exited (or never started); immediately for unknown attempts. */
  waitForExit(attemptId: string): Promise<void> {
    return this.attempts.get(attemptId)?.exited ?? Promise.resolve();
  }

  /** Cancels every running attempt and waits for their processes to exit (bounded by the kill grace). */
  async dispose(): Promise<void> {
    const running = [...this.attempts.values()].filter((a) => !a.hasExited);
    for (const a of running) this.cancel(a.info.attemptId);
    await Promise.all(running.map((a) => a.exited));
  }

  // ---- internals ----

  /** Runs one attempt while holding its home; resolves when the process has exited. */
  private run(a: Attempt): Promise<void> {
    if (FINAL.has(a.info.state)) {
      // Cancelled (or timed out) while waiting for the home: nothing was started.
      this.finish(a);
      return Promise.resolve();
    }
    try {
      const binary = this.o.binary();
      if (!binary) throw new Error('No grok binary was found, so the sign-in cannot start');
      a.env = buildChildEnv(this.o.baseEnv(), { configDir: a.configDir, provider: 'grok' }, { forLogin: true, home: this.o.home });
      const spawn = this.o.spawn ?? nodePtySpawn;   // node-pty loads on first use (ptyFactory.ts)
      a.pty = spawn(binary, [...GROK_LOGIN_ARGS], { name: 'xterm-256color', cols: PTY_COLS, rows: PTY_ROWS, cwd: this.o.cwd, env: a.env });
    } catch (e) {
      this.fail(a, e instanceof Error ? redactForUi(e.message, a.env) : String(e));
      this.finish(a);
      return Promise.resolve();
    }
    this.emitChanged(a);
    a.pty.onData((chunk) => this.onOutput(a, chunk));
    a.pty.onExit(({ exitCode, signal }) => void this.onExit(a, exitCode, signal));
    return a.exited;
  }

  private onOutput(a: Attempt, chunk: string): void {
    if (a.output.length < MAX_OUTPUT_CHARS) a.output += chunk;
    const text = applyCarriageReturns(stripTerminalEscapes(a.output));
    const tail = text.length > GROK_LOGIN_TAIL_CHARS ? text.slice(-GROK_LOGIN_TAIL_CHARS) : text;
    if (FINAL.has(a.info.state)) return;
    const parsed = parseGrokLoginOutput(text);
    let changed = tail !== a.info.outputTail;
    a.info.outputTail = tail;
    if (parsed.url && a.info.url !== parsed.url) {
      a.info.url = parsed.url;
      changed = true;
    }
    if (parsed.userCode && a.info.userCode !== parsed.userCode) {
      a.info.userCode = parsed.userCode;
      changed = true;
    }
    if (a.info.state === 'starting' && (a.info.url || a.info.userCode)) {
      a.info.state = 'awaiting_browser';
      changed = true;
    }
    if (changed) this.emitChanged(a);
  }

  private async onExit(a: Attempt, exitCode: number, signal: number | undefined): Promise<void> {
    if (a.hasExited) return;
    if (!FINAL.has(a.info.state)) {
      // Success needs both: a 0 exit and the credential file in the home (stat only, §0 rule 1).
      if (exitCode === 0 && (await grokAuthFileExists(a.grokHome))) {
        a.info.state = 'success';
        delete a.info.error;
        this.emitChanged(a);
      } else if (!FINAL.has(a.info.state)) {
        const text = applyCarriageReturns(stripTerminalEscapes(a.output));
        const last = text.split('\n').map((l) => l.trim()).filter(Boolean).pop();
        const how = signal ? `was stopped (signal ${signal})` : exitCode === 0 ? 'finished without signing in' : `exited with code ${exitCode}`;
        this.fail(a, `grok login ${how}${last ? `: ${redactForUi(last, a.env)}` : ''}`);
      }
    }
    this.finish(a);
  }

  private emitChanged(a: Attempt): void {
    try {
      this.emit('changed', { ...a.info });
    } catch (e) {
      console.error('GrokLoginRunner listener failed', e);
    }
  }

  private fail(a: Attempt, message: string): void {
    a.info.state = 'error';
    a.info.error = message;
    this.emitChanged(a);
  }

  private terminate(a: Attempt): void {
    const pty = a.pty;
    if (!pty || a.hasExited) return;
    try {
      pty.kill('SIGTERM');
    } catch {
      /* already gone */
    }
    a.killTimer ??= setTimeout(() => {
      if (a.hasExited) return;
      try {
        pty.kill('SIGKILL');   // the whole group (ptyFactory.withGroupKill)
      } catch {
        /* gone */
      }
    }, LOGIN_KILL_GRACE_MS);
    a.killTimer.unref?.();
  }

  private finish(a: Attempt): void {
    if (a.hasExited) return;
    if (a.timer) clearTimeout(a.timer);
    if (a.killTimer) clearTimeout(a.killTimer);
    a.markExited();
  }

  private prune(): void {
    if (this.attempts.size <= MAX_ATTEMPTS_KEPT) return;
    for (const [id, a] of this.attempts) {
      if (this.attempts.size <= MAX_ATTEMPTS_KEPT) break;
      if (a.hasExited) this.attempts.delete(id);
    }
  }
}

