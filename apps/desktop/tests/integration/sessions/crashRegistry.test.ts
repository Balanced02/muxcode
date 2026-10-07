// The crash registry with SessionManager and the fake CLI (ARCHITECTURE §5.4, §0 rule 6, TF 5.4 Exit): a session's CLI is recorded while it
// runs; a CLI an earlier MuxCode left running (a crash or a force-quit; from 2.1.292 one with a background shell outlives its host) is
// stopped at the next start, and the "open in another Claude Code process" refusal reaps one that is still stopping, then looks once more.
// The leftovers are the fake CLI itself and node stand-ins that hold the session in the temp profile's sessions/ registry as the CLI does.
// Nothing outside the temp HOME and userData is touched, and only processes this test started are ever signalled.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionArgs } from '../../../src/main/claude/args';
import { CLI_REGISTRY_FILE, CliRegistry, readProcess, type CliRecord, type CliRegistryFile } from '../../../src/main/claude/cliRegistry';
import { FAKE_CLAUDE_BIN, fakeClaudeEnv } from '../../fixtures/home.mjs';
import { alive, makeHarness, type Harness } from './harness';

/**
 * A CLI left running: holds `sid` in <dir>/<pid>.json until it exits. On SIGTERM it takes `onTerm` ms to stop (its shells, about 2 s for a
 * real orphan, TF 5.4) or ignores it ('ignore').
 */
const HOLDER = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const [dir, sid, onTerm] = process.argv.slice(1);
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, process.pid + '.json');
fs.writeFileSync(file, JSON.stringify({ pid: process.pid, sessionId: sid, cwd: '/tmp', startedAt: Date.now(), kind: 'sdk', entrypoint: 'sdk-ts' }) + '\n');
const stop = () => { try { fs.unlinkSync(file); } catch {} process.exit(143); };
process.on('SIGTERM', () => { if (onTerm !== 'ignore') setTimeout(stop, Number(onTerm) || 0); });
setInterval(() => {}, 1000);
process.stdout.write('ready\n');
`;

let H: Harness;
let file: string;
const children: ChildProcess[] = [];

beforeEach(async () => {
  H = await makeHarness();
  file = path.join(H.userData, CLI_REGISTRY_FILE);
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
  await H.cleanup();
});

const registered = (): CliRecord[] => (fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as CliRegistryFile).processes : []);

async function holder(sid: string, onTerm: number | 'ignore'): Promise<number> {
  const child = spawn(process.execPath, ['-e', HOLDER, path.join(H.defaultProfile.dir, 'sessions'), sid, String(onTerm)], { stdio: ['ignore', 'pipe', 'ignore'] });
  children.push(child);
  return new Promise((resolve, reject) => {
    child.stdout!.once('data', () => resolve(child.pid!));
    child.once('error', reject);
  });
}

/** A session that ran one turn and was stopped: its id, ready to be held by a leftover. */
async function stoppedSession(): Promise<{ conversationId: string; sid: string }> {
  const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
  await H.sendAndWait(conv.id, 'Hello');
  await H.sm.stop(conv.id);
  return { conversationId: conv.id, sid: H.store.latestSegment(conv.id)!.claudeSessionId };
}

/** What the previous MuxCode wrote for its CLIs; then this run's registry, swept as createServices sweeps it. */
async function previousRun(entries: { pid: number; binary: string; startedAt?: number }[]): Promise<{ next: CliRegistry; stopped: number[]; spared: number[] }> {
  const previous = new CliRegistry({ file, log: () => {} });
  for (const e of entries) await previous.record(e.pid, e.binary);
  await previous.flush();
  const shifted = entries.filter((e) => e.startedAt !== undefined);
  if (shifted.length) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8')) as CliRegistryFile;
    for (const p of data.processes) p.startedAt = shifted.find((e) => e.pid === p.pid)?.startedAt ?? p.startedAt;
    fs.writeFileSync(file, JSON.stringify(data));
  }
  const next = new CliRegistry({ file, log: () => {} });
  const report = await next.reapPrevious();
  return { next, ...report };
}

describe('crash registry', () => {
  it("a session's CLI is in the registry while it runs, as the process it is, and leaves it when it stops", async () => {
    const reg = new CliRegistry({ file, log: () => {} });
    H.cliRegistry = reg;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    const pid = H.state(conv.id)!.pid!;
    const entry = await H.waitFor(() => registered().find((p) => p.pid === pid), 'the registry entry');
    expect(entry.binary).toBe(FAKE_CLAUDE_BIN);
    expect(entry.startedAt).toBe((await readProcess(pid))!.startedAt);
    await H.sm.stop(conv.id);
    await reg.flush();
    expect(registered()).toEqual([]);
  });

  it('the fake CLI an earlier run left holding a session (its host gone, its stdin open) is stopped at the next start', async () => {
    const { conversationId, sid } = await stoppedSession();
    // The CLI as a crash leaves it on 2.1.292: still running, holding the session (TF 5.4 Exit). The pipe to it stays open here.
    const left = spawn(FAKE_CLAUDE_BIN, sessionArgs({ permissionMode: 'default', resume: sid }), {
      cwd: H.repo, env: fakeClaudeEnv(H.home), stdio: ['pipe', 'ignore', 'ignore'],
    });
    children.push(left);
    const sessionFile = path.join(H.defaultProfile.dir, 'sessions', `${left.pid}.json`);
    await H.waitFor(() => fs.existsSync(sessionFile), "the leftover's sessions/<pid>.json");
    await expect(H.sm.send(conversationId, 'Again')).rejects.toThrow(`This session is open in another Claude Code process (pid ${left.pid})`);

    const { next, stopped, spared } = await previousRun([{ pid: left.pid!, binary: FAKE_CLAUDE_BIN }]);
    expect({ stopped, spared }).toEqual({ stopped: [left.pid], spared: [] });
    H.cliRegistry = next;
    await H.waitFor(() => left.exitCode !== null || left.signalCode !== null, 'the leftover to exit');
    expect(left.exitCode).toBe(143);   // its SIGTERM handling, never a SIGKILL
    expect(fs.existsSync(sessionFile)).toBe(false);
    await H.sendAndWait(conversationId, 'Again');
    expect(H.log()).toHaveLength(2);
  });

  it("an earlier run's CLI still stopping when its session is opened is waited for, and the send goes through", async () => {
    const { conversationId, sid } = await stoppedSession();
    const pid = await holder(sid, 600);   // still stopping its shells 600 ms after SIGTERM
    const { next, stopped } = await previousRun([{ pid, binary: process.execPath }]);
    expect(stopped).toEqual([pid]);
    expect(alive(pid)).toBe(true);
    const reap = vi.spyOn(next, 'reapLeftover');
    H.cliRegistry = next;
    await H.sendAndWait(conversationId, 'Again');
    expect(reap.mock.calls.map(([p]) => p)).toEqual([pid]);
    expect(alive(pid)).toBe(false);
    expect(H.log()).toHaveLength(2);
    expect(H.sm.lock.holder(sid)).toBe(`chat:${conversationId}`);
  });

  it('a holder MuxCode did not start, or whose pid now names another process, is refused as before and never signalled', async () => {
    const { conversationId, sid } = await stoppedSession();
    const stranger = await holder(sid, 0);   // would exit at once on SIGTERM
    const { next } = await previousRun([]);
    H.cliRegistry = next;
    await expect(H.sm.send(conversationId, 'Again')).rejects.toThrow(`This session is open in another Claude Code process (pid ${stranger})`);
    expect(alive(stranger)).toBe(true);
    children.pop()!.kill('SIGKILL');
    await H.waitFor(() => !alive(stranger), 'the stranger to go');

    const reused = await holder(sid, 0);
    const started = (await readProcess(reused))!.startedAt;
    const report = await previousRun([{ pid: reused, binary: process.execPath, startedAt: started - 60_000 }]);
    expect({ stopped: report.stopped, spared: report.spared }).toEqual({ stopped: [], spared: [reused] });
    H.cliRegistry = report.next;
    await expect(H.sm.send(conversationId, 'Again')).rejects.toThrow(`This session is open in another Claude Code process (pid ${reused})`);
    expect(alive(reused)).toBe(true);
    expect(H.log()).toHaveLength(1);
  });

  it('one that does not act on SIGTERM is waited for, then the holders are read once more and the session is refused', async () => {
    const { conversationId, sid } = await stoppedSession();
    const pid = await holder(sid, 'ignore');
    const { next, stopped } = await previousRun([{ pid, binary: process.execPath }]);
    expect(stopped).toEqual([pid]);
    const reaps: number[] = [];
    H.cliRegistry = {
      record: (p, b) => next.record(p, b),
      forget: (p) => next.forget(p),
      reapLeftover: (p) => {
        reaps.push(p);
        return next.reapLeftover(p, 300);
      },
    };
    const holders = vi.spyOn(H.index, 'findLiveHolders');
    await expect(H.sm.send(conversationId, 'Again')).rejects.toThrow(`This session is open in another Claude Code process (pid ${pid})`);
    expect(reaps).toEqual([pid]);
    expect(holders.mock.calls.filter(([s]) => s === sid)).toHaveLength(2);
    expect(alive(pid)).toBe(true);   // never SIGKILLed
    expect(H.log()).toHaveLength(1);
  });
});
