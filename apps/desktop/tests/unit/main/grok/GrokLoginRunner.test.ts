// GrokLoginRunner (ARCHITECTURE §5.6; grok design D14, D16; TF 10.3, TF 10.12): the device-code text parsed as it arrives, success only
// with exit 0 AND an auth.json (stat), the home's mutex held for the whole run, cancel and timeout ending the pty, and the env recipe.
// A scripted pty: nothing is spawned. Temp HOME only.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoginAttemptInfo } from '@shared/ipc';
import {
  GROK_LOGIN_ARGS, GrokLoginRunner, applyCarriageReturns, isGrokVerificationUrl, parseGrokLoginOutput,
} from '../../../../src/main/grok/GrokLoginRunner';
import { HomeMutex } from '../../../../src/main/grok/homeMutex';
import type { PtyLike, PtySpawn } from '../../../../src/main/terminal/TerminalManager';
import { makeTempHome, type TempHome } from '../../../fixtures/home.mjs';

/** TF 10.12's device-auth text, with placeholders. */
const DEVICE_TEXT = [
  'To sign in, open this URL in your browser:', '', '  https://accounts.x.ai/oauth2/device?user_code=ABCD-EF12', '',
  '2026-10-21T12:00:00.000Z ERROR failed to get default browser, falling back to Safari',
  '  (Could not open browser automatically — open the URL above manually.)', '', 'Confirm this code in your browser:', '', '  ABCD-EF12', '',
  "Only continue with a code you requested. Don't share it with anyone.", '', 'Waiting for authorization...', '',
].join('\r\n');

describe('parsing what grok login prints (TF 10.12)', () => {
  it('finds the URL and the code in the captured text, through escapes and CRLF', () => {
    const text = applyCarriageReturns(`\x1b[1m${DEVICE_TEXT}\x1b[0m`.replace(/\x1b\[[0-9;]*m/g, ''));
    expect(parseGrokLoginOutput(text)).toEqual({ url: 'https://accounts.x.ai/oauth2/device?user_code=ABCD-EF12', userCode: 'ABCD-EF12' });
  });

  it('waits for the end of a URL or a code still arriving', () => {
    expect(parseGrokLoginOutput('open this URL in your browser:\n\n  https://accounts.x.ai/oauth2/dev')).toEqual({});
    expect(parseGrokLoginOutput('Confirm this code in your browser:\n\n  ABCD-EF')).toEqual({});
  });

  it('takes the code from the URL when the code line is missing, and never a URL that is not https on x.ai', () => {
    expect(parseGrokLoginOutput('  https://accounts.x.ai/oauth2/device?user_code=WXYZ-9876\n')).toEqual({
      url: 'https://accounts.x.ai/oauth2/device?user_code=WXYZ-9876', userCode: 'WXYZ-9876',
    });
    expect(parseGrokLoginOutput('see https://example.com/x and http://accounts.x.ai/y\n')).toEqual({});
    expect(isGrokVerificationUrl('https://accounts.x.ai/oauth2/device')).toBe(true);
    expect(isGrokVerificationUrl('https://x.ai/')).toBe(true);
    expect(isGrokVerificationUrl('https://x.ai.example.com/')).toBe(false);
    expect(isGrokVerificationUrl('https://evilx.ai/')).toBe(false);
    expect(isGrokVerificationUrl('http://accounts.x.ai/')).toBe(false);
    expect(isGrokVerificationUrl('not a url')).toBe(false);
  });

  it('a code that is not uppercase groups is not a code', () => {
    expect(parseGrokLoginOutput('Confirm this code in your browser:\n\n  hello\n').userCode).toBeUndefined();
  });

  it('applies carriage returns as a terminal would (a spinner rewriting its line)', () => {
    expect(applyCarriageReturns('Waiting |\rWaiting /\rWaiting -\nnext\r\n')).toBe('Waiting -\nnext\n');
    expect(applyCarriageReturns('done\r')).toBe('done');
  });
});

interface Scripted extends PtyLike {
  emit(data: string): void;
  exit(exitCode: number, signal?: number): void;
  readonly signals: string[];
}

function scriptedSpawn(): { spawn: PtySpawn; ptys: Scripted[]; calls: { file: string; args: string[]; env: Record<string, string>; cwd: string }[] } {
  const ptys: Scripted[] = [];
  const calls: { file: string; args: string[]; env: Record<string, string>; cwd: string }[] = [];
  const spawn: PtySpawn = (file, args, o) => {
    calls.push({ file, args, env: o.env, cwd: o.cwd });
    const data = new Set<(d: string) => void>();
    const exits = new Set<(e: { exitCode: number; signal?: number }) => void>();
    const signals: string[] = [];
    const pty: Scripted = {
      pid: 4242, signals,
      onData: (cb) => { data.add(cb); return { dispose: () => void data.delete(cb) }; },
      onExit: (cb) => { exits.add(cb); return { dispose: () => void exits.delete(cb) }; },
      write: () => undefined, resize: () => undefined,
      kill: (signal) => { signals.push(signal ?? 'SIGHUP'); },
      emit: (d) => { for (const cb of [...data]) cb(d); },
      exit: (exitCode, signal) => { for (const cb of [...exits]) cb({ exitCode, ...(signal ? { signal } : {}) }); },
    };
    ptys.push(pty);
    return pty;
  };
  return { spawn, ptys, calls };
}

let h: TempHome;
let dir: string;
let events: LoginAttemptInfo[];

beforeEach(() => {
  h = makeTempHome({ prefix: 'mg-' });
  dir = path.join(h.home, '.grok-work');
  mkdirSync(dir, { mode: 0o700 });
  events = [];
});
afterEach(() => {
  vi.useRealTimers();
  h.cleanup();
});

function runner(o: { spawn: PtySpawn; mutex?: HomeMutex; timeoutMs?: number; binary?: string }) {
  const r = new GrokLoginRunner({
    binary: () => o.binary ?? '/opt/grok/bin/grok-native', baseEnv: () => ({ HOME: h.home, PATH: '/usr/bin:/bin', XAI_API_KEY: 'placeholder', GROK_AUTH: 'x', OTEL_EXPORTER_OTLP_HEADERS: 'x' }),
    home: h.home, cwd: h.home, spawn: o.spawn, mutex: o.mutex ?? new HomeMutex(), timeoutMs: o.timeoutMs,
  });
  r.on('changed', (i: LoginAttemptInfo) => events.push(i));
  return r;
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const last = (id: string) => events.filter((e) => e.attemptId === id).at(-1);

describe('GrokLoginRunner', () => {
  it('runs exactly `login --device-auth` with the Grok env recipe, and streams the URL, code and output', async () => {
    const s = scriptedSpawn();
    const r = runner({ spawn: s.spawn });
    const info = r.start({ configDir: dir });
    expect(info).toMatchObject({ provider: 'grok', configDir: dir, state: 'starting' });
    await tick();
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]!.args).toEqual([...GROK_LOGIN_ARGS]);
    expect(GROK_LOGIN_ARGS).toEqual(['login', '--device-auth']);
    const env = s.calls[0]!.env;
    expect(env.GROK_HOME).toBe(dir);
    expect(env.GROK_DISABLE_AUTOUPDATER).toBe('1');
    expect(env.GROK_CLAUDE_HOOKS_ENABLED).toBe('false');
    for (const k of ['XAI_API_KEY', 'GROK_AUTH', 'OTEL_EXPORTER_OTLP_HEADERS', 'CLAUDE_CONFIG_DIR']) expect(env).not.toHaveProperty(k);

    s.ptys[0]!.emit(DEVICE_TEXT.slice(0, 80));
    expect(last(info.attemptId)?.state).toBe('starting');
    s.ptys[0]!.emit(DEVICE_TEXT.slice(80));
    const now = last(info.attemptId)!;
    expect(now).toMatchObject({ state: 'awaiting_browser', url: 'https://accounts.x.ai/oauth2/device?user_code=ABCD-EF12', userCode: 'ABCD-EF12' });
    expect(now.outputTail).toContain('Waiting for authorization...');
    expect(now.outputTail).not.toContain('\r');
    expect(r.urlToOpen(info.attemptId)).toBe('https://accounts.x.ai/oauth2/device?user_code=ABCD-EF12');
  });

  it('succeeds only with exit 0 and an auth.json in the home', async () => {
    const s = scriptedSpawn();
    const r = runner({ spawn: s.spawn });
    const noFile = r.start({ configDir: dir });
    await tick();
    s.ptys[0]!.emit(`${DEVICE_TEXT}\n✓ Signed in as alex@example.com\n`);
    s.ptys[0]!.exit(0);
    await r.waitForExit(noFile.attemptId);
    expect(last(noFile.attemptId)).toMatchObject({ state: 'error', error: 'grok login finished without signing in: ✓ Signed in as alex@example.com' });

    writeFileSync(path.join(dir, 'auth.json'), '{}\n', { mode: 0o600 });
    const ok = r.start({ configDir: dir });
    await tick();
    s.ptys[1]!.exit(0);
    await r.waitForExit(ok.attemptId);
    expect(last(ok.attemptId)?.state).toBe('success');

    const failed = r.start({ configDir: dir });
    await tick();
    s.ptys[2]!.emit('Authorization denied.\n');
    s.ptys[2]!.exit(1);
    await r.waitForExit(failed.attemptId);
    expect(last(failed.attemptId)).toMatchObject({ state: 'error', error: 'grok login exited with code 1: Authorization denied.' });
  });

  it('holds the home until the process exits; a cancel while waiting for the home starts nothing', async () => {
    const s = scriptedSpawn();
    const mutex = new HomeMutex();
    const r = runner({ spawn: s.spawn, mutex });
    const a = r.start({ configDir: dir });
    await tick();
    expect(mutex.held(dir)).toBe(true);
    const b = r.start({ configDir: dir });   // queued behind a
    await tick();
    expect(s.calls).toHaveLength(1);
    r.cancel(b.attemptId);
    expect(last(b.attemptId)?.state).toBe('cancelled');
    r.cancel(a.attemptId);
    expect(s.ptys[0]!.signals).toEqual(['SIGTERM']);
    s.ptys[0]!.exit(0, 15);
    await Promise.all([r.waitForExit(a.attemptId), r.waitForExit(b.attemptId)]);
    await tick();
    expect(s.calls).toHaveLength(1);
    expect(mutex.held(dir)).toBe(false);
    expect(last(a.attemptId)?.state).toBe('cancelled');
  });

  it('times out after timeoutMs: SIGTERM, then SIGKILL to the group', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const s = scriptedSpawn();
    const r = runner({ spawn: s.spawn, timeoutMs: 1000 });
    const a = r.start({ configDir: dir });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(last(a.attemptId)).toMatchObject({ state: 'error', error: 'Sign-in timed out after 1 s' });
    expect(s.ptys[0]!.signals).toEqual(['SIGTERM']);
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.ptys[0]!.signals).toEqual(['SIGTERM', 'SIGKILL']);
    s.ptys[0]!.exit(0, 9);
    await r.waitForExit(a.attemptId);
  });

  it('fails at once without a binary, and for the default home shows <home>/.grok with GROK_HOME unset', async () => {
    const s = scriptedSpawn();
    const none = runner({ spawn: s.spawn, binary: '' });
    const a = none.start({ configDir: null });
    await none.waitForExit(a.attemptId);
    expect(last(a.attemptId)).toMatchObject({ state: 'error', configDir: path.join(h.home, '.grok') });
    expect(s.calls).toEqual([]);

    const r = runner({ spawn: s.spawn });
    const b = r.start({ configDir: null });
    await tick();
    expect(s.calls[0]!.env).not.toHaveProperty('GROK_HOME');
    s.ptys[0]!.exit(1);
    await r.waitForExit(b.attemptId);
  });
});
