// A Codex sign-in, in a `codex app-server` child (TF 13.3). The server owns the credential: it writes `auth.json` itself and MuxCode only shows
// what `account/login/start` answers. Browser sign-in is the default; device code is the fallback, and needs a ChatGPT setting the owner may
// have to turn on, so an unused code gives no frame at all and the attempt ends on its own timeout (CODEX_DEVICE_CODE_HINT says why).
// Neither variant carries a secret, and rpc.ts refuses every one that does.

import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { LoginAttemptInfo } from '@shared/ipc';
import type { AcpProcess } from '../acp/AcpProcess';
import { DEFAULT_LOGIN_TIMEOUT_MS } from '../accounts/LoginRunner';
import { MAX_TIMER_MS } from '../claude/ClaudeProcess';
import { redactForUi } from '../claude/stderrForUi';
import { buildChildEnv } from '../env/childEnv';
import type { HomeMutex } from '../grok/homeMutex';
import { codexHomeKey, codexHomeMutex } from './homeMutex';
import { CODEX_DEFAULT_HOME_NAME, codexHomeDir } from './paths';
import { codexHandshake, spawnCodex } from './rpc';
import path from 'node:path';

const FINAL: ReadonlySet<LoginAttemptInfo['state']> = new Set(['success', 'error', 'cancelled']);
const MAX_ATTEMPTS_KEPT = 20;
const STOP_GRACE_MS = 2_000;
const START_TIMEOUT_MS = 30_000;

/** OpenAI's sign-in pages: https on auth.openai.com. Anything else is not opened. */
export function isCodexSignInUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && u.hostname === 'auth.openai.com';
  } catch {
    return false;
  }
}

interface Attempt {
  info: LoginAttemptInfo;
  configDir: string | null;
  deviceCode: boolean;
  proc?: AcpProcess;
  loginId?: string;
  env: Record<string, string>;
  timer?: NodeJS.Timeout;
  finished: () => void;
  exited: Promise<void>;
  hasExited: boolean;
}

export interface CodexLoginRunnerOptions {
  /** The resolved codex ('' = none: the attempt fails at once). */
  binary: () => string;
  baseEnv: () => Record<string, string | undefined>;
  /** HOME for the child, and where the default home is (`<home>/.codex`). */
  home: string;
  /** A neutral folder to run in. */
  cwd: string;
  /** Spawns the child; a test injects its own. */
  spawn?: typeof spawnCodex;
  mutex?: HomeMutex;
  timeoutMs?: number;
}

export class CodexLoginRunner extends EventEmitter {
  private readonly o: CodexLoginRunnerOptions;
  private readonly attempts = new Map<string, Attempt>();

  constructor(o: CodexLoginRunnerOptions) {
    super();
    this.o = o;
  }

  /** Starts a sign-in in `configDir` (null = the default `~/.codex`). It waits for the home's mutex and never throws. */
  start(o: { configDir: string | null; deviceCode?: boolean }): LoginAttemptInfo {
    const attemptId = randomUUID();
    let resolve!: () => void;
    const exited = new Promise<void>((r) => { resolve = r; });
    const a: Attempt = {
      info: { attemptId, configDir: o.configDir ?? path.join(this.o.home, CODEX_DEFAULT_HOME_NAME), state: 'starting', provider: 'codex' },
      configDir: o.configDir, deviceCode: o.deviceCode === true, env: {}, exited, hasExited: false,
      finished: () => { a.hasExited = true; resolve(); },
    };
    this.attempts.set(attemptId, a);
    this.prune();
    const timeoutMs = this.o.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
    if (Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= MAX_TIMER_MS) {
      a.timer = setTimeout(() => {
        if (!FINAL.has(a.info.state)) this.settle(a, 'error', `Sign-in timed out after ${Math.round(timeoutMs / 1000)} s`);
      }, timeoutMs);
      a.timer.unref?.();
    }
    void (this.o.mutex ?? codexHomeMutex).withHome(codexHomeKey(o.configDir), () => this.run(a)).catch((e: unknown) => {
      if (!FINAL.has(a.info.state)) this.settle(a, 'error', e instanceof Error ? e.message : String(e));
    });
    return { ...a.info };
  }

  cancel(attemptId: string): void {
    const a = this.attempts.get(attemptId);
    if (!a || FINAL.has(a.info.state)) return;
    if (a.proc && a.loginId) void a.proc.request('account/login/cancel', { loginId: a.loginId }, 2_000).catch(() => undefined);
    this.settle(a, 'cancelled');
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

  private async run(a: Attempt): Promise<void> {
    if (FINAL.has(a.info.state)) {
      await this.close(a);
      return;
    }
    try {
      const binary = this.o.binary();
      if (!binary) throw new Error('No codex binary was found, so the sign-in cannot start');
      a.env = buildChildEnv(this.o.baseEnv(), { configDir: a.configDir, provider: 'codex' }, { forLogin: true, home: this.o.home });
      const proc = (this.o.spawn ?? spawnCodex)({
        binary, cwd: this.o.cwd, env: a.env,
        onNotification: (method, params) => this.onNotification(a, method, params),
        onExit: () => {
          if (!FINAL.has(a.info.state)) this.settle(a, 'error', 'Codex exited before the sign-in finished');
        },
      });
      a.proc = proc;
      if (proc.spawnError) throw proc.spawnError;
      await codexHandshake(proc);
      const r = await proc.request<Record<string, unknown>>('account/login/start', { type: a.deviceCode ? 'chatgptDeviceCode' : 'chatgpt' }, START_TIMEOUT_MS);
      if (FINAL.has(a.info.state)) {
        await this.close(a);
        return;
      }
      a.loginId = typeof r?.loginId === 'string' ? r.loginId : undefined;
      const url = a.deviceCode ? r?.verificationUrl : r?.authUrl;
      if (typeof url !== 'string' || !isCodexSignInUrl(url)) throw new Error('Codex answered the sign-in with a page MuxCode will not open');
      a.info.url = url;
      if (a.deviceCode && typeof r?.userCode === 'string') a.info.userCode = r.userCode;
      a.info.state = 'awaiting_browser';
      this.emitChanged(a);
    } catch (e) {
      this.settle(a, 'error', redactForUi(e instanceof Error ? e.message : String(e), a.env));
      await this.close(a);
      return;
    }
    await a.exited;   // the home stays held until the sign-in ends: the browser flow's callback runs in this child
  }

  private onNotification(a: Attempt, method: string, params: unknown): void {
    if (method !== 'account/login/completed' || FINAL.has(a.info.state)) return;
    const p = (typeof params === 'object' && params !== null ? params : {}) as { success?: unknown; error?: unknown; loginId?: unknown };
    if (a.loginId !== undefined && typeof p.loginId === 'string' && p.loginId !== a.loginId) return;
    if (p.success === true) this.settle(a, 'success');
    else this.settle(a, 'error', typeof p.error === 'string' && p.error ? redactForUi(p.error, a.env) : 'The sign-in did not finish');
  }

  private settle(a: Attempt, state: 'success' | 'error' | 'cancelled', error?: string): void {
    if (FINAL.has(a.info.state)) return;
    a.info.state = state;
    if (error !== undefined) a.info.error = error;
    if (a.timer) clearTimeout(a.timer);
    this.emitChanged(a);
    void this.close(a);
  }

  private async close(a: Attempt): Promise<void> {
    if (a.proc && !a.proc.exited) await a.proc.stop({ graceMs: STOP_GRACE_MS }).catch(() => undefined);
    a.finished();
  }

  private emitChanged(a: Attempt): void {
    this.emit('changed', { ...a.info });
  }

  private prune(): void {
    if (this.attempts.size <= MAX_ATTEMPTS_KEPT) return;
    for (const [id, a] of this.attempts) {
      if (this.attempts.size <= MAX_ATTEMPTS_KEPT) break;
      if (a.hasExited) this.attempts.delete(id);
    }
  }
}

/** The folder a sign-in in `configDir` writes into. */
export function codexLoginHome(configDir: string | null, home: string): string {
  return codexHomeDir(configDir, home);
}
