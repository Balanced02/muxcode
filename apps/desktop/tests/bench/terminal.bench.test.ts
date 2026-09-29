// The terminal mirror's budget (docs/ARCHITECTURE.md §5.9 "The mirror"): main parses every byte of terminal output a second time, so
// this measures what that costs the main process. Not part of `npm test` (it takes a while and wants a quiet machine), and its own
// vitest config, so it runs alone in a forked process with the GC exposed:
//
//   npm run bench:terminal                    # vitest run --config vitest.bench.config.ts
//   BENCH_TERMINAL_MB=20 npm run bench:terminal   # a smaller run
//
// 1. Throughput and event-loop lag: 50 MB of terminal-like output (plain lines, SGR colour, a `\r` progress line, cursor moves) through
//    a real TerminalManager, from a fake pty that hands over 64 KiB each turn of the event loop — the worst case, a `cat` of a big file.
//    The lag is how late a 1 ms timer fires (monitorEventLoopDelay) while that runs: every IPC message and every other session waits that
//    long. Budget: p99 under 20 ms.
// 2. Memory: terminals at 120 columns filled past their scrollback, measured after a GC. Budget: under 4 MB each.
// It prints the numbers as JSON and fails when a budget is missed (the fallback is ARCHITECTURE §5.9's: move the mirrors to a utility
// process, or a byte ring with a mode tracker). No real profile, pty, shell or CLI is touched: the pty is a stand-in, HOME a temp dir.

import { expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { ConversationStore } from '../../src/main/sessions/ConversationStore';
import type { SessionManager } from '../../src/main/sessions/SessionManager';
import { TerminalManager, type PtyLike, type PtySpawn } from '../../src/main/terminal/TerminalManager';
import { createTerminalMirror, TERMINAL_MIRROR_SCROLLBACK } from '../../src/main/terminal/mirror';

const LAG_P99_BUDGET_MS = 20;
const MEMORY_BUDGET_BYTES = 4 * 1024 * 1024;
const CHUNK = 64 * 1024;
const COLUMNS = 120;

const totalBytes = Math.round(Number(process.env.BENCH_TERMINAL_MB ?? 50) * 1024 * 1024);

/** About `bytes` of output that looks like a build log, a test run and a progress bar, at `cols` columns. */
function output(bytes: number, cols: number): string[] {
  const words = 'compile module bundle test pass render parse emit link cache resolve transform chunk asset source map'.split(' ');
  const chunks: string[] = [];
  let pending = '';
  let size = 0;
  let n = 0;
  while (size < bytes) {
    n++;
    let line = '';
    while (line.length < cols - 12) line += `${words[(n * 7 + line.length) % words.length]} `;
    switch (n % 6) {
      case 0: pending += `\x1b[32m✓\x1b[0m ${line.slice(0, cols - 4)}\r\n`; break;
      case 1: pending += `\x1b[1;31m✗ ${n}\x1b[0m ${line.slice(0, cols - 12)}\r\n`; break;
      case 2: pending += `\r[${'#'.repeat(n % 40).padEnd(40, '.')}] ${n % 100}%`; break;
      case 3: pending += `\x1b[2K\r\x1b[36m${line.slice(0, cols - 2)}\x1b[0m\r\n`; break;
      case 4: pending += `\x1b[A\x1b[2C${line.slice(0, 30)}\x1b[B\r\n`; break;
      default: pending += `${line}\r\n`;
    }
    if (pending.length >= CHUNK) {
      chunks.push(pending);
      size += pending.length;
      pending = '';
    }
  }
  if (pending) chunks.push(pending);
  return chunks;
}

/** A pty that plays `chunks` one per turn of the event loop once it is spawned, then exits 0. */
function playingPty(chunks: string[], done: () => void): PtySpawn {
  return () => {
    const data = new Set<(d: string) => void>();
    const exits = new Set<(e: { exitCode: number }) => void>();
    let i = 0;
    const next = () => {
      if (i < chunks.length) {
        const chunk = chunks[i++]!;
        for (const cb of data) cb(chunk);
        setImmediate(next);
        return;
      }
      done();
      for (const cb of exits) cb({ exitCode: 0 });
    };
    setImmediate(next);
    const pty: PtyLike = {
      pid: 0,
      onData: (cb) => (data.add(cb), { dispose: () => void data.delete(cb) }),
      onExit: (cb) => (exits.add(cb), { dispose: () => void exits.delete(cb) }),
      write: () => {},
      resize: () => {},
      kill: () => {},
    };
    return pty;
  };
}

async function throughput(): Promise<{ mb: number; seconds: number; mbPerSecond: number; lagP50Ms: number; lagP99Ms: number; lagMaxMs: number; drainMs: number }> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'muxcode-terminal-bench-'));
  try {
    const cwd = path.join(tmp, 'Harbor');
    fs.mkdirSync(cwd);
    const account = {
      id: 'acc-bench', alias: 'claude', configDir: null, color: '#8B5CF6', origins: [{ kind: 'default' as const }], appOwned: false,
      identity: {}, kind: 'personal' as const, status: 'ready' as const, tierWeight: 1, addedAt: 1, monogram: 'C',
      flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true },
    };
    // The three reads a shell terminal makes of the store (its session, its project's policy, its account): nothing is written.
    const conv = { id: 'conv-bench', projectId: 'proj-bench', cwd: fs.realpathSync(cwd), segments: [] };
    const store = {
      getConversation: (id: string) => (id === conv.id ? conv : undefined),
      getProject: () => undefined,
      currentAccountId: () => account.id,
    } as unknown as ConversationStore;
    const chunks = output(totalBytes, COLUMNS);
    const bytes = chunks.reduce((n, c) => n + c.length, 0);
    let finished!: () => void;
    const played = new Promise<void>((resolve) => (finished = resolve));
    const tm = new TerminalManager({
      sessions: { releaseForTerminal: async () => {}, refreshHistory: async () => {} } as unknown as SessionManager,
      store, accounts: () => [account], binary: () => ({ path: '/bin/sh', version: null, source: 'custom' }),
      baseEnv: () => ({ HOME: tmp, SHELL: '/bin/sh', PATH: '/usr/bin:/bin' }),
      spawn: playingPty(chunks, () => finished()),
    });
    let events = 0;
    tm.on('event', () => void events++);
    const lag = monitorEventLoopDelay({ resolution: 1 });
    lag.enable();
    const started = performance.now();
    const { terminalId } = await tm.open(conv.id, { cols: COLUMNS, rows: 40 });
    await played;
    const playedAt = performance.now();
    await tm.snapshot(terminalId);   // everything the pty said, parsed
    const drained = performance.now();
    lag.disable();
    await tm.dispose();
    const seconds = (drained - started) / 1000;
    void events;
    return {
      mb: +(bytes / 1024 / 1024).toFixed(1), seconds: +seconds.toFixed(2), mbPerSecond: +(bytes / 1024 / 1024 / seconds).toFixed(1),
      lagP50Ms: +(lag.percentile(50) / 1e6).toFixed(2), lagP99Ms: +(lag.percentile(99) / 1e6).toFixed(2), lagMaxMs: +(lag.max / 1e6).toFixed(2),
      drainMs: +(drained - playedAt).toFixed(0),
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function memory(): Promise<{ terminals: number; cols: number; rows: number; lines: number; bytesPerTerminal: number; snapshotMs: number; snapshotChars: number }> {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (!gc) throw new Error('Run with --expose-gc (vitest.bench.config.ts passes it)');
  const count = 8;
  const rows = 40;
  const used = () => {
    gc();
    gc();
    const m = process.memoryUsage();
    return m.heapUsed + m.external;   // external includes the ArrayBuffers (xterm's cells are Uint32Arrays)
  };
  const before = used();
  const mirrors = Array.from({ length: count }, () => createTerminalMirror(COLUMNS, rows));
  const line = (i: number) => `\x1b[3${i % 8}m${`row ${i} `.padEnd(COLUMNS - 1, '·')}\x1b[0m\r\n`;
  const lines = TERMINAL_MIRROR_SCROLLBACK + rows + 500;
  for (const m of mirrors) {
    let text = '';
    for (let i = 0; i < lines; i++) text += line(i);
    m.write(text);
    await m.snapshot();
  }
  const after = used();
  const bytesPerTerminal = Math.round((after - before) / count);
  // A snapshot of a full mirror (serialised on main's thread when a window takes the terminal over).
  const t0 = performance.now();
  const snap = await mirrors[0]!.snapshot();
  const snapshotMs = +(performance.now() - t0).toFixed(1);
  for (const m of mirrors) m.dispose();
  return { terminals: count, cols: COLUMNS, rows, lines, bytesPerTerminal, snapshotMs, snapshotChars: snap.snapshot.length };
}

it('the mirror fits its budget: event-loop lag p99 under 20 ms at 50 MB, under 4 MB per terminal', async () => {
  const mem = await memory();   // first, on a clean heap
  const run = await throughput();
  console.log(JSON.stringify({
    node: process.version, cpus: os.cpus().length, throughput: run, memory: mem,
    budget: { lagP99Ms: LAG_P99_BUDGET_MS, bytesPerTerminal: MEMORY_BUDGET_BYTES },
  }, null, 2));
  expect(run.lagP99Ms).toBeLessThan(LAG_P99_BUDGET_MS);
  expect(mem.bytesPerTerminal).toBeLessThan(MEMORY_BUDGET_BYTES);
});
