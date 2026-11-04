// The onboarding slice of the mock backend (mock/setupMock.ts): login attempt lifecycle, pasted codes, cancel, the QA knobs and the
// AccountService-like validation it mirrors. Node environment, placeholder data only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LoginAttemptInfo, MuxEvent } from '@shared/ipc';
import { CODEX_NO_CODE_TO_PASTE, CODEX_SIGN_IN_UNAVAILABLE, GROK_NO_CODE_TO_PASTE, GROK_SIGN_IN_UNAVAILABLE } from '@shared/providers';
import { createMockContext } from '../../../../src/renderer/src/mock/context';
import { createMockMux } from '../../../../src/renderer/src/mock/mockMux';
import { MOCK_CODEX_CODE, createSetupMock } from '../../../../src/renderer/src/mock/setupMock';

afterEach(() => {
  vi.useRealTimers();
});

function loginEvents(mux: { onEvent(cb: (e: MuxEvent) => void): () => void }) {
  const seen: LoginAttemptInfo[] = [];
  mux.onEvent((e) => {
    if (e.type === 'login.changed') seen.push(e.attempt);
  });
  return seen;
}

const flush = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
};

describe('setup mock: a Codex sign-in', () => {
  const withCodex = () => {
    const ctx = createMockContext({ loginDelayMs: 1000 });
    ctx.data.codexBinary = { path: '/opt/homebrew/bin/codex', version: '0.166.0', source: 'system' };
    return { ctx, mock: createSetupMock(ctx, {}) };
  };

  const contextLogins = (ctx: ReturnType<typeof createMockContext>) => {
    const seen: LoginAttemptInfo[] = [];
    ctx.addListener((e) => {
      if (e.type === 'login.changed') seen.push(e.attempt);
    });
    return seen;
  };

  it('is refused without a codex resolved', async () => {
    await expect(createSetupMock(createMockContext({}), {}).accounts!.beginLogin!({ provider: 'codex' })).rejects.toThrow(CODEX_SIGN_IN_UNAVAILABLE);
  });

  it('opens the browser page by default, has no code to paste, and connects an account with one usage window tagged codex', async () => {
    vi.useFakeTimers();
    const { ctx, mock } = withCodex();
    const seen = contextLogins(ctx);
    const info = await mock.accounts!.beginLogin!({ provider: 'codex' });
    expect(info).toMatchObject({ provider: 'codex', configDir: '/Users/alex/.codex-personal' });
    await flush(200);
    const waiting = seen.at(-1)!;
    expect(waiting.url).toContain('auth.openai.com/oauth');
    expect(waiting.userCode).toBeUndefined();
    await expect(mock.accounts!.submitLoginCode!(info.attemptId, 'x')).rejects.toThrow(CODEX_NO_CODE_TO_PASTE);
    await flush(1000);
    const id = seen.at(-1)!.accountId!;
    expect(ctx.data.accounts.find((a) => a.id === id)).toMatchObject({ provider: 'codex', needsNaming: true });
    expect(ctx.data.usage.find((u) => u.accountId === id)?.snapshot).toMatchObject({ provider: 'codex', windows: [{ key: 'seven_day' }] });
  });

  it('gives the device page and a code with codexDeviceCode', async () => {
    vi.useFakeTimers();
    const { ctx, mock } = withCodex();
    const seen = contextLogins(ctx);
    await mock.accounts!.beginLogin!({ provider: 'codex', codexDeviceCode: true });
    await flush(200);
    expect(seen.at(-1)).toMatchObject({ url: 'https://auth.openai.com/codex/device', userCode: MOCK_CODEX_CODE });
  });
});

describe('setup mock: sign-in attempts', () => {
  it('publishes starting → awaiting_browser (https URL) → success, and rejects actions on the ended attempt', async () => {
    vi.useFakeTimers();
    const mux = createMockMux({ loginDelayMs: 1000 });
    const seen = loginEvents(mux);
    const a = await mux.accounts.beginLogin({ emailHint: 'side@example.com' });
    await flush(200);
    expect(seen.map((e) => e.state)).toEqual(['starting', 'awaiting_browser']);
    expect(seen[1]!.url).toMatch(/^https:\/\//);
    await flush(1000);
    const done = seen.at(-1)!;
    expect(done.state).toBe('success');
    expect(done.accountId).toBeTruthy();
    const added = (await mux.accounts.list()).find((x) => x.id === done.accountId);
    expect(added?.identity.email).toBe('side@example.com');
    await expect(mux.accounts.openLoginUrl(a.attemptId)).rejects.toThrow(/already ended/);
    await expect(mux.accounts.submitLoginCode(a.attemptId, 'abc')).rejects.toThrow(/already ended/);
  });

  it('login=manual waits for a pasted code; a bad code keeps waiting with the CLI message; cancel ends it', async () => {
    vi.useFakeTimers();
    const ctx = createMockContext({ loginDelayMs: 50 });
    const mock = createSetupMock(ctx, { login: 'manual' });
    const seen: LoginAttemptInfo[] = [];
    ctx.addListener((e) => {
      if (e.type === 'login.changed') seen.push(e.attempt);
    });
    const a = await mock.accounts.beginLogin({});
    await flush(5000);
    expect(seen.at(-1)!.state).toBe('awaiting_browser');
    await expect(mock.accounts.submitLoginCode(a.attemptId, '   ')).rejects.toThrow(/Paste the code/);
    await mock.accounts.submitLoginCode(a.attemptId, 'bad-code#state');
    expect(seen.at(-1)!.state).toBe('verifying');
    await flush(500);
    expect(seen.at(-1)).toMatchObject({ state: 'awaiting_code', error: 'Invalid code. Please make sure the full code was copied.' });
    await mock.accounts.cancelLogin(a.attemptId);
    expect(seen.at(-1)!.state).toBe('cancelled');
    await mock.accounts.cancelLogin(a.attemptId);   // idempotent: no second event
    expect(seen.filter((e) => e.state === 'cancelled')).toHaveLength(1);
    await flush(5000);
    expect(seen.at(-1)!.state).toBe('cancelled');
  });

  it('a cancel during verifying wins over the pending code check', async () => {
    vi.useFakeTimers();
    const ctx = createMockContext({ loginDelayMs: 50 });
    const mock = createSetupMock(ctx, { login: 'manual' });
    const seen: LoginAttemptInfo[] = [];
    ctx.addListener((e) => {
      if (e.type === 'login.changed') seen.push(e.attempt);
    });
    const a = await mock.accounts.beginLogin({});
    await flush(200);
    await mock.accounts.submitLoginCode(a.attemptId, 'good-code#state');
    await mock.accounts.cancelLogin(a.attemptId);
    await flush(1000);
    expect(seen.at(-1)!.state).toBe('cancelled');
    expect(ctx.data.accounts.some((x) => x.configDir === a.configDir)).toBe(false);
  });

  it('login=error fails every attempt with the CLI message', async () => {
    vi.useFakeTimers();
    const ctx = createMockContext({ loginDelayMs: 50 });
    const mock = createSetupMock(ctx, { login: 'error' });
    const seen: LoginAttemptInfo[] = [];
    ctx.addListener((e) => {
      if (e.type === 'login.changed') seen.push(e.attempt);
    });
    await mock.accounts.beginLogin({});
    await flush(500);
    expect(seen.at(-1)).toMatchObject({ state: 'error', error: 'Login failed: Request failed with status code 400' });
  });

  it('reconnects in the same profile (the default one reports ~/.claude for display) and refuses a second relogin for it', async () => {
    vi.useFakeTimers();
    const mux = createMockMux({ loginDelayMs: 1000 });
    const accounts = await mux.accounts.list();
    const def = accounts.find((x) => x.configDir === null)!;
    const ops = accounts.find((x) => x.status === 'needs_signin')!;
    const a = await mux.accounts.beginLogin({ reloginAccountId: def.id });
    expect(a.configDir).toBe('/Users/alex/.claude');
    const b = await mux.accounts.beginLogin({ reloginAccountId: ops.id });
    expect(b.configDir).toBe(ops.configDir);
    await expect(mux.accounts.beginLogin({ reloginAccountId: ops.id })).rejects.toThrow(/already running/);
    await mux.accounts.cancelLogin(b.attemptId);
    const c = await mux.accounts.beginLogin({ reloginAccountId: ops.id });
    await flush(1500);
    expect((await mux.accounts.list()).find((x) => x.id === ops.id)?.status).toBe('ready');
    expect(c.attemptId).not.toBe(b.attemptId);
  });

  it('grok scenario: a device-code sign-in shows the code and grok\'s text, then adds an app-owned Grok account to name', async () => {
    vi.useFakeTimers();
    const mux = createMockMux({ scenario: 'grok', loginDelayMs: 1000 });
    const seen = loginEvents(mux);
    const a = await mux.accounts.beginLogin({ provider: 'grok' });
    expect(a).toMatchObject({ provider: 'grok', state: 'starting', configDir: '/Users/alex/.grok-2' });
    await flush(200);
    expect(seen[1]).toMatchObject({
      state: 'awaiting_browser', provider: 'grok', userCode: 'MOCK-2468', url: 'https://accounts.x.ai/oauth2/device?user_code=MOCK-2468',
    });
    expect(seen[1]!.outputTail).toContain('Waiting for authorization...');
    await expect(mux.accounts.submitLoginCode(a.attemptId, 'MOCK-2468')).rejects.toThrow(GROK_NO_CODE_TO_PASTE);
    await flush(1000);
    const done = seen.at(-1)!;
    expect(done.state).toBe('success');
    const added = (await mux.accounts.list()).find((x) => x.id === done.accountId)!;
    expect(added).toMatchObject({ provider: 'grok', alias: 'grok-2', appOwned: true, needsNaming: true, planLabel: 'SuperGrok' });
    expect((await mux.usage.getAll()).find((u) => u.accountId === added.id)?.snapshot?.windows[0]).toMatchObject({ key: 'seven_day', label: 'Weekly credits' });
    await expect(mux.accounts.previewShellAlias(added.id)).rejects.toThrow(/Grok account/);
  });

  it("refuses a Grok sign-in in main's words, before any attempt starts (ARCHITECTURE §2e)", async () => {
    const mux = createMockMux({ loginDelayMs: 1000 });
    const seen = loginEvents(mux);
    await expect(mux.accounts.beginLogin({ provider: 'grok' })).rejects.toThrow(GROK_SIGN_IN_UNAVAILABLE);
    await expect(mux.accounts.beginLogin({ provider: 'junk' as never })).rejects.toThrow('Unknown provider "junk"');
    expect(seen).toEqual([]);
  });
});

describe('setup mock: scan and import', () => {
  it('scan=many covers every status, TF 1.3 keychain names and an orphan item', async () => {
    const ctx = createMockContext({});
    const mock = createSetupMock(ctx, { scan: 'many' });
    const scan = await mock.setup.scan();
    expect(scan.candidates.map((c) => c.status).sort()).toEqual(
      ['duplicate', 'needs_signin', 'plaintext_credentials', 'ready', 'ready', 'subscription_overridden'].sort(),
    );
    expect(scan.candidates.find((c) => c.configDir === '/Users/alex/.claude-work')?.keychainService).toBe('Claude Code-credentials-c381b4cb');
    expect(scan.candidates.find((c) => c.configDir === null)?.keychainService).toBe('Claude Code-credentials');
    expect(scan.orphanKeychainServices).toEqual(['Claude Code-credentials-6dad957d']);
    for (const c of scan.candidates) expect(c.identity.email ?? 'x@example.com').toMatch(/@example\.com$/);
    expect(JSON.stringify(scan)).not.toMatch(/\/Users\/(?!alex\b)[A-Za-z]/);
  });

  it('scan=none finds nothing and scan=error rejects', async () => {
    const none = await createSetupMock(createMockContext({}), { scan: 'none' }).setup.scan();
    expect(none).toMatchObject({ candidates: [], recentRepos: [] });
    await expect(createSetupMock(createMockContext({}), { scan: 'error' }).setup.scan()).rejects.toThrow(/auth status/);
  });

  it('validates the whole import selection first, like AccountService', async () => {
    const ctx = createMockContext({ scenario: 'onboarding' });
    const mock = createSetupMock(ctx, {});
    const scan = await mock.setup.scan();
    const [def, work] = scan.candidates;
    const before = ctx.data.accounts.length;
    await expect(mock.setup.importCandidates([{ key: def!.key, alias: 'claude' }, { key: work!.key, alias: 'claude' }])).rejects.toThrow(/already used/);
    await expect(mock.setup.importCandidates([{ key: def!.key, alias: 'Claude' }])).rejects.toThrow(/Invalid alias/);
    expect(ctx.data.accounts).toHaveLength(before);
    const all = await mock.setup.importCandidates([{ key: def!.key, alias: 'claude' }, { key: work!.key, alias: 'claude-work' }]);
    expect(all.map((a) => a.alias)).toEqual(expect.arrayContaining(['claude', 'claude-work']));
    // re-importing an imported key under a new alias is a rename, not a clash with itself
    const renamed = await mock.setup.importCandidates([{ key: work!.key, alias: 'claude-acme' }]);
    expect(renamed.find((a) => a.configDir === work!.configDir)?.alias).toBe('claude-acme');
  });
});

describe('setup mock: Account.needsNaming (like AccountService)', () => {
  it('marks a signed-in new account unnamed until update(alias) or confirmNaming; a relogin never does', async () => {
    vi.useFakeTimers();
    const mux = createMockMux({ loginDelayMs: 100 });
    const seen = loginEvents(mux);
    const connect = async () => {
      await mux.accounts.beginLogin({});
      await flush(500);
      return seen.at(-1)!.accountId!;
    };
    const first = await connect();
    const byId = async (id: string) => (await mux.accounts.list()).find((a) => a.id === id)!;
    expect((await byId(first)).needsNaming).toBe(true);
    const confirmed = await mux.accounts.confirmNaming(first);
    expect(confirmed.needsNaming).toBeUndefined();
    expect((await byId(first)).needsNaming).toBeUndefined();

    const second = await connect();
    expect((await byId(second)).needsNaming).toBe(true);
    await mux.accounts.update(second, { color: '#5B8DEF' });
    expect((await byId(second)).needsNaming).toBe(true);
    await mux.accounts.update(second, { alias: 'claude-client' });
    expect((await byId(second)).needsNaming).toBeUndefined();

    await mux.accounts.beginLogin({ reloginAccountId: second });
    await flush(500);
    expect((await byId(second)).needsNaming).toBeUndefined();
    await expect(mux.accounts.confirmNaming('acc-missing')).rejects.toThrow();
  });
});
