// Adversarial probe checks (ARCHITECTURE §5.5, TF 4.7, TF 5.6) against a scripted stand-in CLI that records every stdin frame:
// the exact wire frames (no systemPrompt), stdin closed after success, a CLI that ignores EOF and SIGTERM, error responses,
// and spawn failures. No claude binary is run; HOME is a temp dir.
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { probeArgs } from '../../../../src/main/claude/args';
import { probeAccount } from '../../../../src/main/claude/probe';
import { makeTempDir } from '../../../fixtures/home.mjs';

const tmp = makeTempDir('muxcode-probe-adv-');
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const CLI = path.join(tmp, 'scripted-claude.mjs');
writeFileSync(CLI, `#!${process.execPath}
import { appendFileSync } from 'node:fs';
import readline from 'node:readline';
const log = (x) => appendFileSync(process.env.PROBE_LOG, JSON.stringify(x) + '\\n');
log({ argv: process.argv.slice(2), configDir: process.env.CLAUDE_CONFIG_DIR ?? null, entry: process.env.CLAUDE_CODE_ENTRYPOINT, pid: process.pid,
  leaked: Object.keys(process.env).filter((k) => /^(CLAUDE|ANTHROPIC_)/.test(k) && !['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_AGENT_SDK_CLIENT_APP', 'CLAUDE_CODE_STARTUP_FAILURE_RESULTS'].includes(k)) });
const mode = process.env.PROBE_MODE ?? 'ok';
if (mode === 'stubborn') process.on('SIGTERM', () => log({ sigterm: true }));
const out = (f) => process.stdout.write(JSON.stringify(f) + '\\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  log({ frame: msg });
  const id = msg.request_id;
  if (msg.request?.subtype === 'initialize') {
    if (mode === 'init_error') return out({ type: 'control_response', response: { subtype: 'error', request_id: id, error: 'fake init failure' } });
    out({ type: 'keep_alive' });
    return out({ type: 'control_response', response: { subtype: 'success', request_id: id, response: {
      account: { email: 'alex@example.com', organization: 'Acme Ltd', subscriptionType: 'Claude Max', apiProvider: 'firstParty' },
      models: [{ value: 'default', displayName: 'Default' }] } } });
  }
  if (msg.request?.subtype === 'list_models') {
    // SPEC FEATURE 2: the probe sends list_models after initialize. This stand-in answers with the same single model, so the merge is a
    // no-op (the wire protocol, not the merge, is what this suite checks) and the probe never has to time out and cancel it.
    return out({ type: 'control_response', response: { subtype: 'success', request_id: id, response: { models: [{ value: 'default', displayName: 'Default' }] } } });
  }
  if (msg.request?.subtype === 'get_usage') {
    if (mode === 'usage_error') return out({ type: 'control_response', response: { subtype: 'error', request_id: id, error: 'usage unavailable' } });
    return out({ type: 'control_response', response: { subtype: 'success', request_id: id, response: { rate_limits: { five_hour: { utilization: 7, resets_at: null } } } } });
  }
});
rl.on('close', () => {
  log({ eof: true });
  if (mode === 'stubborn') setInterval(() => {}, 1000);
  else process.exit(0);
});
`, { mode: 0o755 });

function run(mode: string, o: { configDir?: string | null; usage?: boolean; timeoutMs?: number; binary?: string; cwd?: string } = {}) {
  const logFile = path.join(tmp, `${mode}-${Math.random().toString(36).slice(2)}.log`);
  writeFileSync(logFile, '');
  const baseEnv = {
    HOME: tmp, USER: 'alex', PATH: '/usr/bin:/bin', PROBE_LOG: logFile, PROBE_MODE: mode,
    CLAUDECODE: '1', CLAUDE_CONFIG_DIR: '/Users/alex/.claude-other', ANTHROPIC_API_KEY: 'fake-not-a-key', CLAUDE_CODE_RETRY_WATCHDOG: '1',
  };
  const promise = probeAccount({ binary: o.binary ?? CLI, configDir: o.configDir ?? null, baseEnv, cwd: o.cwd ?? tmp, usage: o.usage ?? true, timeoutMs: o.timeoutMs });
  const lines = () => readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { promise, lines };
}

const gone = (pid: number) => {
  try {
    return execFileSync('/bin/ps', ['-o', 'pid=', '-p', String(pid)], { encoding: 'utf8' }).trim() === '';
  } catch {
    return true;
  }
};

describe('probeAccount on the wire', () => {
  it('sends initialize (no systemPrompt), then list_models, then get_usage {skip_behaviors:true}, then closes stdin', async () => {
    const { promise, lines } = run('ok');
    const r = await promise;
    expect(r).toMatchObject({ ok: true, account: { email: 'alex@example.com', organization: 'Acme Ltd' }, models: [{ value: 'default', displayName: 'Default' }] });
    expect(r.usage?.rate_limits?.five_hour?.utilization).toBe(7);
    const log = lines();
    expect(log[0].argv).toEqual(probeArgs());
    expect(log[0].configDir).toBeNull();
    expect(log[0].entry).toBe('sdk-ts');
    expect(log[0].leaked).toEqual([]);
    const frames = log.filter((l) => l.frame).map((l) => l.frame);
    // SPEC FEATURE 2: list_models rides between initialize and get_usage (best-effort catalog merge). This stand-in answers it, so no
    // control_cancel_request is emitted and get_usage takes the next request id.
    expect(frames).toEqual([
      { type: 'control_request', request_id: 'mux-1', request: { subtype: 'initialize' } },
      { type: 'control_request', request_id: 'mux-2', request: { subtype: 'list_models' } },
      { type: 'control_request', request_id: 'mux-3', request: { subtype: 'get_usage', skip_behaviors: true } },
    ]);
    expect(log.at(-1)).toEqual({ eof: true });
    expect(gone(log[0].pid)).toBe(true);
  });

  it('usage:false sends initialize then list_models (no get_usage); a custom dir is passed byte for byte', async () => {
    const { promise, lines } = run('ok', { usage: false, configDir: '/Users/alex/.claude-work' });
    expect((await promise).ok).toBe(true);
    const log = lines();
    expect(log[0].configDir).toBe('/Users/alex/.claude-work');
    // list_models is sent regardless of `usage` (SPEC FEATURE 2, best-effort); only get_usage is gated on it.
    expect(log.filter((l) => l.frame).map((l) => l.frame.request.subtype)).toEqual(['initialize', 'list_models']);
  });

  it('a CLI that ignores EOF and SIGTERM after success is SIGKILLed; the probe still returns ok', async () => {
    const { promise, lines } = run('stubborn', { usage: false });
    const t0 = Date.now();
    const r = await promise;
    const elapsed = Date.now() - t0;
    expect(r.ok).toBe(true);
    expect(elapsed).toBeGreaterThanOrEqual(4500);       // 3 s grace, SIGTERM, 2 s, SIGKILL
    expect(elapsed).toBeLessThan(9000);
    const log = lines();
    expect(log.some((l) => l.sigterm)).toBe(true);
    expect(gone(log[0].pid)).toBe(true);
  }, 15_000);

  it('error responses: initialize -> ok:false with the CLI message; get_usage -> ok:false keeping account/models', async () => {
    const init = await run('init_error').promise;
    expect(init.ok).toBe(false);
    expect(init.error).toMatch(/fake init failure/);
    expect(init.account).toBeUndefined();

    const usage = await run('usage_error').promise;
    expect(usage.ok).toBe(false);
    expect(usage.error).toMatch(/get_usage failed: usage unavailable/);
    expect(usage.account?.email).toBe('alex@example.com');
    expect(usage.usage).toBeUndefined();
  });

  it('never throws: empty binary path, cwd that is a file, missing cwd', async () => {
    for (const o of [{ binary: '' }, { cwd: CLI }, { cwd: path.join(tmp, 'missing-probe-dir') }]) {
      const r = await run('ok', o).promise;
      expect(r.ok, JSON.stringify(o)).toBe(false);
      expect(r.error).toMatch(/could not be started|working directory/);
    }
  });
});

describe('timeouts beyond setTimeout range', () => {
  it('timeoutMs Infinity / NaN / 2^40 mean "no timeout" or the default, never a 1 ms timeout', async () => {
    for (const timeoutMs of [Infinity, Number.NaN, 2 ** 40]) {
      const r = await run('ok', { usage: true, timeoutMs }).promise;
      expect(r.ok, String(timeoutMs)).toBe(true);
      expect(r.error).toBeUndefined();
    }
  });
});
