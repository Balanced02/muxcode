// §0 rule 1: every stderr-derived UI string is redacted (src/main/claude/stderrForUi.ts): session errors (SessionManager), the probe
// error (usage meter), `claude auth status` warnings (scan, statusDetail), sign-in errors (LoginRunner) and handoff notices
// (regenerateWithClaude, tests/unit/main/sessions/handoff.test.ts). Scripted fake binaries print token-shaped placeholders only.
import { mkdirSync, writeFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { LoginAttemptInfo } from '@shared/ipc';
import { runAuthStatusWith } from '../../../src/main/accounts/authStatus';
import { LoginRunner } from '../../../src/main/accounts/LoginRunner';
import { probeAccount } from '../../../src/main/claude/probe';
import { redactForUi, stderrForUi } from '../../../src/main/claude/stderrForUi';
import { fakeClaudeEnv, makeTempHome, type TempHome } from '../../fixtures/home.mjs';

let h: TempHome;
const runners: LoginRunner[] = [];
const ENV_SECRET = 'fake-helper-secret-0123456789';

/** One stderr line with every kind of secret, then (later, so it would be the last tail line) a non-JSON stdout line. */
const LEAK = 'Error: key sk-ant-api03-FakeKeyValue_0123456789 · Authorization: Bearer fakeBearerValue123 · proxy http://alex:fakeProxyPass1@proxy.example.com:8080 · helper $MUXCODE_TEST_TOKEN';
const SECRETS = ['FakeKeyValue_0123456789', 'fakeBearerValue123', 'fakeProxyPass1', ENV_SECRET, 'StdoutEchoValue'];

beforeAll(() => {
  h = makeTempHome({ prefix: 'muxcode-redact-' });
});
afterEach(async () => {
  await Promise.all(runners.splice(0).map((r) => r.dispose()));
});
afterAll(() => h.cleanup());

function script(name: string, body: string): string {
  const p = h.path(`${name}.sh`);
  writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return p;
}

const leakThenExit = (stderrLine = LEAK) => [
  `echo "${stderrLine}" >&2`,
  '/bin/sleep 0.2',
  'echo "stray stdout sk-ant-api03-StdoutEchoValue_0123456789"',
  '/bin/sleep 0.2',
  'exit 1',
].join('\n');

const baseEnv = () => fakeClaudeEnv(h.home, { extra: { MUXCODE_TEST_TOKEN: ENV_SECRET } });

function expectRedacted(text: string | undefined): void {
  expect(text).toBeTruthy();
  for (const secret of SECRETS) expect(text).not.toContain(secret);
  expect(text).not.toContain('[stdout, not JSON]');
  expect(text).toContain('sk-ant-[redacted]');
  expect(text).toContain('Bearer [redacted]');
  expect(text).toContain('http://[redacted]@proxy.example.com:8080');
  expect(text).toContain('helper [redacted]');
}

describe('stderrForUi / redactForUi', () => {
  it('redacts before cutting, keeps the last n lines, drops stdout echoes', () => {
    const long = `${'x'.repeat(3000)} sk-ant-api03-FakeKeyValue_0123456789`;
    expect(stderrForUi(long, 1)).toMatch(/sk-ant-\[redacted\]$/);
    expect(stderrForUi(long, 1).length).toBeLessThanOrEqual(2000);
    expect(stderrForUi('one\ntwo\n[stdout, not JSON] three\n', 1)).toBe('two');
    expect(stderrForUi('one\ntwo', 0)).toBe('');
    expect(redactForUi('see https://docs.example.com/a@b and ssh://code.example.com:22/acme/harbor.git')).toBe('see https://docs.example.com/a@b and ssh://code.example.com:22/acme/harbor.git');
    expect(redactForUi('ftp://alex:fakePass99@files.example.com/x')).toBe('ftp://[redacted]@files.example.com/x');
    expect(redactForUi(`value ${ENV_SECRET}`, { HELPER_TOKEN: ENV_SECRET, PATH: '/usr/bin' })).toBe('value [redacted]');
  });
});

describe('probeAccount error (usage meter)', () => {
  it('shows the last stderr line redacted, never the stdout echo', async () => {
    const bin = script('probe-leak', leakThenExit());
    const r = await probeAccount({ binary: bin, configDir: null, baseEnv: baseEnv(), cwd: h.home, usage: true, timeoutMs: 10_000 });
    expect(r.ok).toBe(false);
    expectRedacted(r.error);
  });
});

describe('runAuthStatus error (scan warnings, statusDetail)', () => {
  it('shows the last stderr line redacted', async () => {
    const profile = h.path('.claude-work');
    mkdirSync(profile, { recursive: true });
    writeFileSync(`${profile}/.claude.json`, '{}\n');
    const bin = script('auth-leak', leakThenExit());
    const s = await runAuthStatusWith({ binary: bin, configDir: profile, baseEnv: baseEnv(), cwd: h.home });
    expect(s.loggedIn).toBe(false);
    expectRedacted(s.error);
  });
});

describe('LoginRunner error (sign-in dialog)', () => {
  function run(bin: string) {
    const runner = new LoginRunner({ binary: () => bin, baseEnv: baseEnv, loginDir: h.path(`login-${runners.length}`), cwd: h.home });
    runners.push(runner);
    const info = runner.start({ configDir: h.path('.claude-login') });
    return new Promise<LoginAttemptInfo>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout; state ${runner.get(info.attemptId)?.state}`)), 8000);
      const check = () => {
        const now = runner.get(info.attemptId);
        if (now?.state === 'error') {
          clearTimeout(timer);
          resolve(now);
        }
      };
      runner.on('changed', check);
      check();
    });
  }

  it('an unexpected exit shows the last stderr line redacted', async () => {
    const failed = await run(script('login-leak', leakThenExit()));
    expect(failed.error).toMatch(/^Sign-in exited with code 1: /);
    expectRedacted(failed.error);
  });

  it('"Login failed: …" is redacted too', async () => {
    const failed = await run(script('login-failed-leak', leakThenExit(`Login failed: ${LEAK}`)));
    expect(failed.error).toMatch(/^Login failed: Error: key /);
    expectRedacted(failed.error);
  });
});
