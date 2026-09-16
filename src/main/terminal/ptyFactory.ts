// Default PtySpawn for TerminalManager: node-pty, loaded on first use only (docs/ARCHITECTURE.md §5.9, BUILD-NOTES §3).
// node-pty is rebuilt for Electron's ABI, so nothing may import it at module load: vitest (plain Node) never loads this addon,
// and tests inject their own PtySpawn.

import { createRequire } from 'node:module';
import { killProcessGroup } from '../processGroup';
import type { PtyLike, PtySpawn } from './TerminalManager';

interface NodePtyModule {
  spawn(file: string, args: string[], o: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> }): PtyLike;
}

let loaded: NodePtyModule | undefined;

function loadNodePty(): NodePtyModule {
  if (!loaded) {
    // `require` exists in the CommonJS main bundle; createRequire covers ESM runners.
    const req = typeof require === 'function' ? require : createRequire(import.meta.url);
    loaded = req('node-pty') as NodePtyModule;
  }
  return loaded;
}

/**
 * `pty` whose `kill('SIGKILL')` kills the pty's whole process group: node-pty starts the child with setsid, so the shell or claude TUI
 * leads its group, and the escalation (TerminalManager.killRun) must also stop what it started there (MCP servers, tool commands, a
 * shell's non-job children). Other signals (SIGHUP on close) go to the leader only, which passes them on as a terminal would.
 */
export function withGroupKill(pty: PtyLike): PtyLike {
  return {
    get pid() {
      return pty.pid;
    },
    onData: (cb) => pty.onData(cb),
    onExit: (cb) => pty.onExit(cb),
    write: (data) => pty.write(data),
    resize: (cols, rows) => pty.resize(cols, rows),
    kill(signal) {
      if (signal === 'SIGKILL' && killProcessGroup(pty.pid, 'SIGKILL')) return;
      pty.kill(signal);
    },
  };
}

/** node-pty's spawn behind the PtySpawn shape (withGroupKill). Throws what node-pty throws (e.g. a binary that cannot be executed). */
export const nodePtySpawn: PtySpawn = (file, args, o) => withGroupKill(loadNodePty().spawn(file, args, o));
