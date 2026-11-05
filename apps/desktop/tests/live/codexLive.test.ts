// The real codex through the real driver, login runner and probe (TF §13): re-run on every Codex CLI bump, with the owner at the Mac.
// Skipped unless MUXCODE_LIVE=1 and MUXCODE_LIVE_CODEX=1. Scratch homes only, never ~/.codex.
//
//   the signed-out half needs no account.
//   the signed-in half needs MUXCODE_LIVE_CODEX_HOME: a scratch CODEX_HOME someone signed in to, as an absolute path. Tiny prompts, low effort.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTranscriptState } from '@shared/transcript/reducer';
import { genericAcpTool, itemsFromAcpLines } from '@shared/transcript/acp';
import type { AgentEvent } from '../../src/main/agent/types';
import { CodexDriver, type CodexDriverOptions } from '../../src/main/codex/CodexDriver';
import { CodexLoginRunner, isCodexSignInUrl } from '../../src/main/codex/CodexLoginRunner';
import { probeCodexAccount } from '../../src/main/codex/probe';
import { HomeMutex } from '../../src/main/grok/homeMutex';
import type { LoginAttemptInfo } from '@shared/ipc';

const LIVE = process.env.MUXCODE_LIVE === '1' && process.env.MUXCODE_LIVE_CODEX === '1';
const HOME_IN = process.env.MUXCODE_LIVE_CODEX_HOME;
const liveDescribe = LIVE ? describe : describe.skip;
const signedInDescribe = LIVE && HOME_IN ? describe : describe.skip;

const BIN = LIVE ? execFileSync('/bin/sh', ['-c', 'command -v codex'], { encoding: 'utf8' }).trim() : '';
const baseEnv = { HOME: os.homedir(), USER: process.env.USER, PATH: `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin` };

let scratch: string;
let cwd: string;
beforeAll(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), 'mcx-live-'));
  cwd = path.join(scratch, 'project');
  mkdirSync(cwd);
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function make(configDir: string, o: Partial<CodexDriverOptions> = {}) {
  const events: AgentEvent[] = [];
  const tx = createTranscriptState();
  const d = new CodexDriver({
    binary: BIN, configDir, home: os.homedir(), baseEnv, accountId: 'live', mode: 'new', codexCwd: cwd, sessionsRoot: path.join(scratch, 'codex-sessions'),
    permissionMode: 'default', allowBypass: false, effort: 'low', transcript: () => tx, segmentIndex: () => 0, onEvent: (e) => events.push(e), mutex: new HomeMutex(), ...o,
  });
  return { d, events, tx };
}
const send = (r: ReturnType<typeof make>, text: string) => r.d.prompt(r.tx, [{ uuid: `p${Math.random()}`, text, human: true }], { segmentIndex: 0, now: Date.now() });
type Ended = Extract<AgentEvent, { type: 'turn_ended' }>;
async function turnEnd(r: ReturnType<typeof make>, n = 1): Promise<Ended> {
  return vi.waitFor(() => {
    const all = r.events.filter((e): e is Ended => e.type === 'turn_ended');
    if (all.length < n) throw new Error('not yet');
    return all[n - 1]!;
  }, { timeout: 120_000, interval: 100 });
}

liveDescribe('a signed-out home', () => {
  it('the probe says so and still lists models; the driver opens no thread', async () => {
    const home = path.join(scratch, 'out');
    mkdirSync(home);
    const p = await probeCodexAccount({ binary: BIN, configDir: home, home: os.homedir(), cwd, baseEnv });
    expect(p).toMatchObject({ ok: true, signedIn: false });
    expect(p.models!.length).toBeGreaterThan(0);
    expect(p.models![0]!.supportedEffortLevels!.length).toBeGreaterThan(0);
    await expect(make(home).d.start()).rejects.toMatchObject({ kind: 'signed_out' });
  }, 60_000);

  it.each([[false, 'browser'], [true, 'device code']])('sign-in offers an OpenAI page (%s: %s)', async (deviceCode) => {
    const home = path.join(scratch, `login-${deviceCode}`);
    mkdirSync(home);
    const seen: LoginAttemptInfo[] = [];
    const r = new CodexLoginRunner({ binary: () => BIN, baseEnv: () => baseEnv, home: os.homedir(), cwd, mutex: new HomeMutex() });
    r.on('changed', (i: LoginAttemptInfo) => seen.push(i));
    const a = r.start({ configDir: home, deviceCode });
    const waiting = await vi.waitFor(() => {
      const w = seen.find((i) => i.state === 'awaiting_browser' || i.state === 'error');
      if (!w) throw new Error('not yet');
      return w;
    }, { timeout: 30_000, interval: 50 });
    expect(waiting.error).toBeUndefined();
    expect(isCodexSignInUrl(waiting.url!)).toBe(true);
    if (deviceCode) expect(waiting.userCode).toBeTruthy();
    r.cancel(a.attemptId);
    await r.waitForExit(a.attemptId);
  }, 60_000);
});

signedInDescribe('a signed-in home', () => {
  const home = HOME_IN ?? '';

  it('the probe reads who and the limit windows, in ms', async () => {
    const p = await probeCodexAccount({ binary: BIN, configDir: home, home: os.homedir(), cwd, baseEnv, accountId: 'live' });
    expect(p).toMatchObject({ ok: true, signedIn: true });
    expect(p.identity?.subscriptionType).toBeTruthy();
    expect(p.snapshot!.windows.length).toBeGreaterThan(0);
    for (const w of p.snapshot!.windows) expect(w.resetsAt!).toBeGreaterThan(1e12);
  }, 60_000);

  it('a turn, a reload of its log, a model change with no restart, and a resume in a new process', async () => {
    const r = make(home);
    await r.d.start();
    send(r, 'Reply with the single word: pong');
    expect((await turnEnd(r)).end).toMatchObject({ stopReason: 'end_turn', isError: false, answered: true });
    expect(JSON.stringify(r.tx.items)).toMatch(/pong/i);
    const pid = r.d.pid;
    const other = r.d.models().find((m) => m.value !== r.d.models().find((x) => x.isDefault)?.value)!;
    await r.d.setModel(other.value);
    send(r, 'Reply with the single word: ok');
    await turnEnd(r, 2);
    expect(r.d.pid).toBe(pid);
    const file = r.d.transcriptPath!;
    await r.d.stop({ cancelWaitMs: 0, graceMs: 0 });
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const items = itemsFromAcpLines(lines, { segmentIndex: 0, sessionId: r.d.sessionId, normaliseTool: genericAcpTool, agentName: 'Codex' });
    expect(items.filter((i) => i.kind === 'user')).toHaveLength(2);

    const back = make(home, { mode: 'resume', sessionId: r.d.sessionId });
    await back.d.start();
    send(back, 'What single word did you reply with first? One word.');
    await turnEnd(back);
    expect(JSON.stringify(back.tx.items)).toMatch(/pong/i);
    await back.d.stop({ cancelWaitMs: 0, graceMs: 0 });
  }, 240_000);

  it('a card: declined goes on; an image is read', async () => {
    const r = make(home);
    await r.d.start();
    send(r, 'Run exactly this shell command and nothing else: mkdir decline-me. Then say done.');
    const ask = await vi.waitFor(() => {
      const a = r.events.find((e): e is Extract<AgentEvent, { type: 'ask' }> => e.type === 'ask');
      if (!a) throw new Error('not yet');
      return a;
    }, { timeout: 120_000, interval: 100 });
    expect(ask.request.toolName).toContain('mkdir');
    r.d.answer(ask.request.requestId, { kind: 'reject_once' });
    expect((await turnEnd(r)).end.stopReason).toBe('end_turn');
    writeFileSync(path.join(cwd, 'dot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
    send(r, 'What is the dominant colour of this image? One word.\n\n@dot.png');
    expect((await turnEnd(r, 2)).end.stopReason).toBe('end_turn');
    await r.d.stop({ cancelWaitMs: 0, graceMs: 0 });
  }, 240_000);

  it('a second process on a running thread is refused, and said plainly (TF 13.7)', async () => {
    const a = make(home);
    await a.d.start();
    send(a, 'Count from 1 to 60 on one line.');
    await vi.waitFor(() => { if (!a.events.some((e) => e.type === 'turn_started' || e.type === 'answered')) throw new Error('not yet'); }, { timeout: 60_000 });
    const b = make(home, { mode: 'resume', sessionId: a.d.sessionId });
    await expect(b.d.start()).rejects.toMatchObject({ kind: 'busy' });
    await turnEnd(a);
    await a.d.stop({ cancelWaitMs: 0, graceMs: 0 });
  }, 180_000);
});
