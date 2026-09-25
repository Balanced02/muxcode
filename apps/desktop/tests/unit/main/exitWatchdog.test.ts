// The exit watchdog (src/main/exitWatchdog.ts, ARCHITECTURE §5.10) against real processes. A stand-in for MuxCode arms it and then
// either blocks its main thread for good — what Electron's stalled native shutdown looks like from outside: no JS of ours runs any
// more — or exits by itself.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXIT_WATCHDOG_SCRIPT } from '../../../src/main/exitWatchdog';

let dir: string;
let app: string;

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'muxcode-exit-watchdog-'));
  // The module itself, as plain JS a separate node process can import (it needs node:child_process and node:path only).
  const source = readFileSync(path.resolve(__dirname, '../../../src/main/exitWatchdog.ts'), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  writeFileSync(path.join(dir, 'exitWatchdog.mjs'), js);
  app = path.join(dir, 'app.mjs');
  // Its "helper apps" are the node binary's own folder: a node child stands in for a Chromium helper, /bin/sleep for anything else.
  writeFileSync(app, [
    "import { spawn } from 'node:child_process';",
    "import path from 'node:path';",
    "import { armExitWatchdog } from './exitWatchdog.mjs';",
    'const [ms, then, helpers] = process.argv.slice(2);',
    "const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1_000)'], { stdio: 'ignore' });",
    "const bystander = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });",
    "const watchdog = armExitWatchdog(Number(ms), helpers === 'none' ? '' : path.dirname(process.execPath));",
    'console.log(JSON.stringify({ watchdog: watchdog?.pid ?? null, helper: helper.pid, bystander: bystander.pid }));',
    "if (then === 'stall') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);   // no JS runs from here on",
    'else setTimeout(() => { helper.kill(); bystander.kill(); process.exit(3); }, Number(then));',
  ].join('\n'));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface Ended { code: number | null; signal: NodeJS.Signals | null; elapsedMs: number; watchdog: number | null; helper: number; bystander: number }

/** Runs the stand-in: it arms the watchdog for `ms` (with no helper folder for `'none'`), then stalls or exits with code 3 after `then` ms. */
function runApp(ms: number, then: 'stall' | number, helpers: 'node' | 'none' = 'node'): Promise<Ended> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(process.execPath, [app, String(ms), String(then), helpers], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      const line = out.trim().split('\n')[0] ?? '{}';
      resolve({ code, signal, elapsedMs: Date.now() - started, ...(JSON.parse(line) as { watchdog: number | null; helper: number; bystander: number }) });
    });
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function goneWithin(pid: number, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return !alive(pid);
}

describe('armExitWatchdog', () => {
  it('ends a process whose main thread never comes back, with SIGKILL, once its time is up; its helper apps go with it', async () => {
    const ended = await runApp(400, 'stall');
    try {
      expect(ended.watchdog).toEqual(expect.any(Number));
      expect(ended.signal).toBe('SIGKILL');
      expect(ended.elapsedMs).toBeGreaterThanOrEqual(400);
      expect(ended.elapsedMs).toBeLessThan(10_000);   // the stall itself lasts 30 s
      expect(await goneWithin(ended.helper, 2_000)).toBe(true);   // not left behind as an orphan
      expect(alive(ended.bystander)).toBe(true);                  // not a helper app: not the watchdog's to kill
      expect(await goneWithin(ended.watchdog!, 2_000)).toBe(true);
    } finally {
      for (const pid of [ended.helper, ended.bystander]) if (alive(pid)) process.kill(pid, 'SIGKILL');
    }
  });

  it('with no helper folder, kills the process alone (an empty folder must never match every child)', async () => {
    const ended = await runApp(400, 'stall', 'none');
    try {
      expect(ended.signal).toBe('SIGKILL');
      expect(alive(ended.helper)).toBe(true);
      expect(alive(ended.bystander)).toBe(true);
    } finally {
      for (const pid of [ended.helper, ended.bystander]) if (alive(pid)) process.kill(pid, 'SIGKILL');
    }
  });

  it('goes as soon as the process it guards exits by itself, and kills nothing', async () => {
    const ended = await runApp(5_000, 100);
    expect(ended.code).toBe(3);   // its own exit, not a kill
    expect(ended.signal).toBeNull();
    // Within a tick or two, long before its own time is up: it never lingers as an orphan.
    expect(await goneWithin(ended.watchdog!, 2_000)).toBe(true);
  });

  it('never kills a pid that is not its parent', async () => {
    // A process that is alive, but not the watchdog's parent (this test is): the watchdog leaves it alone and exits.
    const bystander = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30_000)'], { stdio: 'ignore' });
    try {
      const watchdog = spawn('/bin/sh', ['-c', EXIT_WATCHDOG_SCRIPT, 'muxcode-exit-watchdog', String(bystander.pid), '1'], {
        stdio: 'ignore', env: { PATH: '/usr/bin:/bin' },
      });
      const code = await new Promise<number | null>((resolve) => watchdog.on('close', (c) => resolve(c)));
      expect(code).toBe(0);
      expect(alive(bystander.pid!)).toBe(true);
    } finally {
      bystander.kill('SIGKILL');
    }
  });
});
