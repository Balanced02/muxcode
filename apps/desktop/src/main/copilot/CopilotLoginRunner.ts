// `copilot login --device-code` driver. The CLI owns the credential: MuxCode runs the device-code sign-in in a pty, shows what it
// prints, and never reads `config.json`. Success is exit 0 only. A zero exit that did not actually sign in is still success here,
// because MuxCode does not open the credential file to check. The URL allowlist is https on github.com at `/login/device`.
//
// The stdout shape of `copilot login --device-code` was not captured live. The parser scans for that URL and a short device code.
// It does not look for Grok's "Confirm this code" line.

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
import { COPILOT_DEFAULT_HOME_NAME, copilotHomeDir } from './paths';
import { copilotHomeKey, copilotHomeMutex } from './homeMutex';
import type { HomeMutex } from '../grok/homeMutex';

/** The only argv a Copilot sign-in runs. */
export const COPILOT_LOGIN_ARGS: readonly string[] = Object.freeze(['login', '--device-code']);
export const COPILOT_LOGIN_TAIL_CHARS = 4096;
const MAX_OUTPUT_CHARS = 64 * 1024;
const MAX_ATTEMPTS_KEPT = 20;
const PTY_COLS = 100;
const PTY_ROWS = 30;

/** The device page: https on github.com, path `/login/device`. Anything else is not opened. */
export function isCopilotDeviceUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && u.hostname === 'github.com' && (u.pathname === '/login/device' || u.pathname.startsWith('/login/device/'));
  } catch {
    return false;
  }
}

/** A short device code: letters, digits, and at most a few hyphenated groups. Not a verified capture of GitHub's format. */
const CODE_RE = /^[A-Za-z0-9]{4,10}(?:-[A-Za-z0-9]{4,10}){0,3}$/;
const URL_RE = /https:\/\/[^\s"'<>]+/g;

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
 * What the login printed so far: the first complete https URL on github.com/login/device, and a device code named after the word
 * "code", else the URL's `user_code`, else a hyphenated token on its own line.
 */
export function parseCopilotLoginOutput(text: string): { url?: string; userCode?: string } {
  const out: { url?: string; userCode?: string } = {};
  for (const m of text.matchAll(URL_RE)) {
    const end = (m.index ?? 0) + m[0].length;
    if (end >= text.length) break;
    const url = m[0].replace(/[.,;:)\]]+$/, '');
    if (isCopilotDeviceUrl(url)) {
      out.url = url;
      break;
    }
  }
  const named = /\bcode\b[:\s]+([A-Za-z0-9-]{4,40})/i.exec(text);
  if (named && CODE_RE.test(named[1]!)) out.userCode = named[1];
  else if (out.url) {
    try {
      const fromUrl = new URL(out.url).searchParams.get('user_code') ?? undefined;
      if (fromUrl && CODE_RE.test(fromUrl)) out.userCode = fromUrl;
    } catch {
      /* the URL was already checked */
    }
  }
  if (!out.userCode) {
    for (const line of text.split('\n')) {
      const token = line.trim();
      if (token.includes('-') && CODE_RE.test(token)) {
        out.userCode = token;
        break;
      }
    }
  }
  return out;
}

type State = LoginAttemptInfo['state'];
const FINAL: ReadonlySet<State> = new Set<State>(['success', 'error', 'cancelled']);

interface Attempt {
  info: LoginAttemptInfo;
  configDir: string | null;
  output: string;
  env: Record<string, string>;
  pty?: PtyLike;
  timer?: NodeJS.Timeout;
  killTimer?: NodeJS.Timeout;
  exited: Promise<void>;
  markExited: () => void;
  hasExited: boolean;
}

export interface CopilotLoginRunnerOptions {
  /** The resolved copilot ('' = none: the attempt fails at once). */
  binary: () => string;
  baseEnv: () => Record<string, string | undefined>;
  /** HOME for the child, and where the default home is (`<home>/.copilot`). */
  home: string;
  /** A neutral folder to run in. */
  cwd: string;
  spawn?: PtySpawn;
  /** Default: the app's Copilot mutex, not Grok's. */
  mutex?: HomeMutex;
  timeoutMs?: number;
}

export class CopilotLoginRunner extends EventEmitter {
  private readonly o: CopilotLoginRunnerOptions;
  private readonly attempts = new Map<string, Attempt>();

  constructor(o: CopilotLoginRunnerOptions) {
    super();
    this.o = o;
  }

  /**
   * Starts `copilot login --device-code`. `configDir` null is the default `~/.copilot` (COPILOT_HOME unset). The displayed
   * configDir is then `<home>/.copilot`. The run waits for the Copilot home's mutex. It never throws. GH_TOKEN and GITHUB_TOKEN are
   * dropped, as the ACP child drops them: the device flow is GitHub's in the browser, and a login that passed on the shell's token alone
   * would leave this home signed out for every session.
   */
  start(o: { configDir: string | null }): LoginAttemptInfo {
    const attemptId = randomUUID();
    let markExited!: () => void;
    const exited = new Promise<void>((resolve) => { markExited = resolve; });
    const a: Attempt = {
      info: {
        attemptId, configDir: o.configDir ?? path.join(this.o.home, COPILOT_DEFAULT_HOME_NAME), state: 'starting', provider: 'copilot',
      },
      configDir: o.configDir, output: '', env: {}, exited, hasExited: false,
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
    const mutex = this.o.mutex ?? copilotHomeMutex;
    void mutex.withHome(copilotHomeKey(o.configDir), () => this.run(a)).catch((e: unknown) => {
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

  urlToOpen(attemptId: string): string | undefined {
    return this.attempts.get(attemptId)?.info.url;
  }

  waitForExit(attemptId: string): Promise<void> {
    return this.attempts.get(attemptId)?.exited ?? Promise.resolve();
  }

  async dispose(): Promise<void> {
    const running = [...this.attempts.values()].filter((a) => !a.hasExited);
    for (const a of running) this.cancel(a.info.attemptId);
    await Promise.all(running.map((a) => a.exited));
  }

  private run(a: Attempt): Promise<void> {
    if (FINAL.has(a.info.state)) {
      this.finish(a);
      return Promise.resolve();
    }
    try {
      const binary = this.o.binary();
      if (!binary) throw new Error('No copilot binary was found, so the sign-in cannot start');
      // Without GH_TOKEN / GITHUB_TOKEN, as the ACP child runs: a login that only succeeded through the shell's token would store nothing in
      // this home, and every session on it would then start signed out.
      a.env = buildChildEnv(this.o.baseEnv(), { configDir: a.configDir, provider: 'copilot' }, { forLogin: true, home: this.o.home, dropGithubTokens: true });
      const spawn = this.o.spawn ?? nodePtySpawn;
      a.pty = spawn(binary, [...COPILOT_LOGIN_ARGS], { name: 'xterm-256color', cols: PTY_COLS, rows: PTY_ROWS, cwd: this.o.cwd, env: a.env });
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
    const tail = text.length > COPILOT_LOGIN_TAIL_CHARS ? text.slice(-COPILOT_LOGIN_TAIL_CHARS) : text;
    if (FINAL.has(a.info.state)) return;
    const parsed = parseCopilotLoginOutput(text);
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

  /** Exit 0 is success. The credential file is not stat'ed. */
  private onExit(a: Attempt, exitCode: number, signal: number | undefined): void {
    if (a.hasExited) return;
    if (!FINAL.has(a.info.state)) {
      if (exitCode === 0 && !signal) {
        a.info.state = 'success';
        delete a.info.error;
        this.emitChanged(a);
      } else {
        const text = applyCarriageReturns(stripTerminalEscapes(a.output));
        const last = text.split('\n').map((l) => l.trim()).filter(Boolean).pop();
        const how = signal ? `was stopped (signal ${signal})` : `exited with code ${exitCode}`;
        this.fail(a, `copilot login ${how}${last ? `: ${redactForUi(last, a.env)}` : ''}`);
      }
    }
    this.finish(a);
  }

  private emitChanged(a: Attempt): void {
    try {
      this.emit('changed', { ...a.info });
    } catch (e) {
      console.error('CopilotLoginRunner listener failed', e);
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
        pty.kill('SIGKILL');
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

/** The home a login attempt runs in. Exported for the account service's cleanup. */
export function copilotLoginHome(configDir: string | null, home: string): string {
  return copilotHomeDir(configDir, home);
}
