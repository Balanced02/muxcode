// Test PtySpawn backed by child_process.spawn (pipes, no tty): TerminalManager tests never load node-pty (Electron ABI).
// Records every call (argv, cwd, env, size), the signals sent, writes and resizes; killAll() cleans up after a test.

import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import type { PtyLike, PtySpawn } from '../../../../src/main/terminal/TerminalManager';

export interface ChildPty extends PtyLike {
  readonly child: ChildProcess;
  readonly signals: string[];
  readonly writes: string[];
  readonly resizes: [number, number][];
  readonly exited: Promise<{ exitCode: number; signal?: number }>;
  output(): string;
}

export interface SpawnCall {
  file: string;
  args: string[];
  name: string;
  cols: number;
  rows: number;
  cwd: string;
  env: Record<string, string>;
  pty: ChildPty;
}

export interface ChildPtyFactory {
  spawn: PtySpawn;
  calls: SpawnCall[];
  killAll(): Promise<void>;
}

/** `detached`: each child leads its own process group, like a node-pty child (setsid), for process-group kill tests. */
export function childPtyFactory(onSpawn?: (call: Omit<SpawnCall, 'pty'>) => void, o: { detached?: boolean } = {}): ChildPtyFactory {
  const calls: SpawnCall[] = [];
  const spawnPty: PtySpawn = (file, args, opts) => {
    onSpawn?.({ file, args, ...opts });
    fs.accessSync(file, fs.constants.X_OK);   // node-pty fails synchronously for a missing binary; mirror that
    const child = spawn(file, args, { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'], detached: o.detached === true });
    const dataCbs = new Set<(d: string) => void>();
    const exitCbs = new Set<(e: { exitCode: number; signal?: number }) => void>();
    let out = '';
    const onChunk = (d: string) => {
      out += d;
      for (const cb of [...dataCbs]) cb(d);
    };
    child.stdout!.setEncoding('utf8');
    child.stderr!.setEncoding('utf8');
    child.stdout!.on('data', onChunk);
    child.stderr!.on('data', onChunk);
    child.stdin!.on('error', () => undefined);
    const exited = new Promise<{ exitCode: number; signal?: number }>((resolve) => {
      child.on('error', () => resolve({ exitCode: 127 }));
      child.on('close', (code, signal) => resolve({ exitCode: code ?? 0, ...(signal ? { signal: os.constants.signals[signal] } : {}) }));
    });
    void exited.then((e) => {
      for (const cb of [...exitCbs]) cb(e);
    });
    const signals: string[] = [];
    const writes: string[] = [];
    const resizes: [number, number][] = [];
    const pty: ChildPty = {
      get pid() {
        return child.pid ?? -1;
      },
      child, signals, writes, resizes, exited,
      output: () => out,
      onData(cb) {
        dataCbs.add(cb);
        return { dispose: () => void dataCbs.delete(cb) };
      },
      onExit(cb) {
        exitCbs.add(cb);
        return { dispose: () => void exitCbs.delete(cb) };
      },
      write(data) {
        writes.push(data);
        child.stdin!.write(data);
      },
      resize(cols, rows) {
        resizes.push([cols, rows]);
      },
      kill(signal) {
        signals.push(signal ?? 'SIGHUP');
        child.kill((signal ?? 'SIGHUP') as NodeJS.Signals);
      },
    };
    calls.push({ file, args, ...opts, pty });
    return pty;
  };
  return {
    spawn: spawnPty,
    calls,
    async killAll() {
      await Promise.all(calls.map(async ({ pty }) => {
        if (pty.child.exitCode === null && pty.child.signalCode === null) pty.child.kill('SIGKILL');
        await pty.exited;
      }));
    },
  };
}

/** Polls `pred` every 10 ms until it is truthy or `timeoutMs` passes. */
export async function waitFor<T>(pred: () => T | undefined | false | null, label: string, timeoutMs = 8000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = pred();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
