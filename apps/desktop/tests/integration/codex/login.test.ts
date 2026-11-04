// CodexLoginRunner and probeCodexAccount against fake-codex (TF 13.3, 13.11). The credential stays the server's: nothing here sees one.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoginAttemptInfo } from '@shared/ipc';
import { CodexLoginRunner, isCodexSignInUrl } from '../../../src/main/codex/CodexLoginRunner';
import { probeCodexAccount } from '../../../src/main/codex/probe';
import { HomeMutex } from '../../../src/main/grok/homeMutex';
import { FAKE_GROK_BIN, makeTempHome, type TempHome } from '../../fixtures/home.mjs';

const BIN = path.join(path.dirname(FAKE_GROK_BIN), 'fake-codex.mjs');
let h: TempHome;
let cwd: string;
const runners: CodexLoginRunner[] = [];

beforeEach(() => {
  h = makeTempHome({ prefix: 'mcl-' });
  cwd = h.path('neutral');
  mkdirSync(cwd, { recursive: true });
});
afterEach(async () => {
  for (const r of runners.splice(0)) await r.dispose();
  h.cleanup();
});

const env = (extra: Record<string, string> = {}) => ({ HOME: h.home, USER: 'alex', PATH: `/usr/bin:/bin:${path.dirname(process.execPath)}`, ...extra });

function run(extra: Record<string, string> = {}, timeoutMs?: number) {
  const seen: LoginAttemptInfo[] = [];
  const r = new CodexLoginRunner({ binary: () => BIN, baseEnv: () => env(extra), home: h.home, cwd, mutex: new HomeMutex(), ...(timeoutMs ? { timeoutMs } : {}) });
  r.on('changed', (i: LoginAttemptInfo) => seen.push(i));
  runners.push(r);
  const stateIs = (s: LoginAttemptInfo['state']) => vi.waitFor(() => expect(seen.some((i) => i.state === s)).toBe(true), { timeout: 8_000, interval: 10 });
  return { r, seen, stateIs };
}

describe('isCodexSignInUrl', () => {
  it('is https on auth.openai.com only', () => {
    expect(isCodexSignInUrl('https://auth.openai.com/codex/device')).toBe(true);
    for (const u of ['http://auth.openai.com/x', 'https://auth.openai.com.evil.example/x', 'https://example.com/', 'nonsense']) expect(isCodexSignInUrl(u)).toBe(false);
  });
});

describe('CodexLoginRunner', () => {
  it('browser sign-in is the default: a page to open, no code, then success', async () => {
    const { r, seen, stateIs } = run();
    const a = r.start({ configDir: h.path('.codex-work') });
    await stateIs('success');
    const waiting = seen.find((i) => i.state === 'awaiting_browser')!;
    expect(waiting.url).toMatch(/^https:\/\/auth\.openai\.com\/oauth/);
    expect(waiting.userCode).toBeUndefined();
    expect(r.urlToOpen(a.attemptId)).toBe(waiting.url);
    await r.waitForExit(a.attemptId);
  });

  it('device code shows the page and the code', async () => {
    const { r, seen, stateIs } = run();
    r.start({ configDir: h.path('.codex-work'), deviceCode: true });
    await stateIs('success');
    expect(seen.find((i) => i.state === 'awaiting_browser')).toMatchObject({ url: 'https://auth.openai.com/codex/device', userCode: 'ABCD-12345', provider: 'codex' });
  });

  it('a refused sign-in is an error', async () => {
    const { r, seen, stateIs } = run({ FAKE_CODEX_LOGIN: 'fail' });
    r.start({ configDir: null });
    await stateIs('error');
    expect(seen.at(-1)!.error).toBe('denied');
  });

  it('an unused code gives no frame, so its own timeout ends it (TF 13.3)', async () => {
    const { r, seen, stateIs } = run({ FAKE_CODEX_LOGIN: 'silent' }, 300);
    r.start({ configDir: null, deviceCode: true });
    await stateIs('error');
    expect(seen.at(-1)!.error).toMatch(/timed out/);
  });

  it('cancel ends the attempt and the child', async () => {
    const { r, stateIs } = run({ FAKE_CODEX_LOGIN: 'silent' });
    const a = r.start({ configDir: null });
    await stateIs('awaiting_browser');
    r.cancel(a.attemptId);
    await r.waitForExit(a.attemptId);
    expect(r.get(a.attemptId)?.state).toBe('cancelled');
  });

  it('no codex: fails at once', async () => {
    const seen: LoginAttemptInfo[] = [];
    const r = new CodexLoginRunner({ binary: () => '', baseEnv: () => env(), home: h.home, cwd, mutex: new HomeMutex() });
    r.on('changed', (i: LoginAttemptInfo) => seen.push(i));
    const a = r.start({ configDir: null });
    await r.waitForExit(a.attemptId);
    expect(seen.at(-1)?.state).toBe('error');
  });
});

describe('probeCodexAccount', () => {
  const probe = (extra: Record<string, string> = {}) => probeCodexAccount({ binary: BIN, configDir: null, home: h.home, cwd, baseEnv: env(extra), accountId: 'x1', now: () => 5 });

  it('reads who, the models and the windows', async () => {
    const r = await probe();
    expect(r).toMatchObject({ ok: true, signedIn: true, identity: { email: 'alex@example.com', subscriptionType: 'pro' } });
    expect(r.models?.map((m) => m.value)).toEqual(['gpt-test-sol', 'gpt-test-luna']);
    expect(r.snapshot).toMatchObject({ provider: 'codex', accountId: 'x1', observedAt: 5, windows: [{ key: 'seven_day', label: 'Weekly limit', usedPct: 11, resetsAt: 1794392230000 }] });
  });

  it('a signed-out home is ok, signed out, with no snapshot', async () => {
    const r = await probe({ FAKE_CODEX_SIGNED_OUT: '1' });
    expect(r).toMatchObject({ ok: true, signedIn: false });
    expect(r.snapshot).toBeUndefined();
  });

  it('a binary that will not start is a failure, not a throw', async () => {
    const r = await probeCodexAccount({ binary: h.path('nothing'), configDir: null, home: h.home, cwd, baseEnv: env() });
    expect(r).toMatchObject({ ok: false, signedIn: false });
  });
});
