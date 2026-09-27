// MuxCode's own Electron fuses, read by main from the binary it is running (docs/ARCHITECTURE.md §5.21, TF 5.17): what Settings'
// "Electron fuses" cell shows, whether or not the helper runs. A packaged MuxCode closes them at build time (build/fuses.cjs, which
// build/sign.cjs runs before it signs anything); the dev and E2E Electron in node_modules is the stock one, with them open.
//
// Electron keeps its fuse wire right after a sentinel in `Electron Framework`: one version byte (1), one length byte, then one byte per
// fuse — '0' disabled, '1' enabled, 'r' removed (@electron/fuses FuseV1Options; the helper's Fuses.swift reads the same wire from its
// peer's framework). The framework is ~200 MB and the wire sits ~150 MB in, so it is scanned in chunks, never read whole, once a run.

import { open } from 'node:fs/promises';
import path from 'node:path';
import type { FuseState } from '@shared/computer';

export const FUSE_SENTINEL = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX';
/** A fuse's index in the wire (@electron/fuses FuseV1Options). */
export const FUSE_INDEX = {
  RunAsNode: 0,
  EnableCookieEncryption: 1,
  EnableNodeOptionsEnvironmentVariable: 2,
  EnableNodeCliInspectArguments: 3,
  EnableEmbeddedAsarIntegrityValidation: 4,
  OnlyLoadAppFromAsar: 5,
  LoadBrowserProcessSpecificV8Snapshot: 6,
  GrantFileProtocolExtraPrivileges: 7,
} as const;
/**
 * The fuses that, while any is enabled, let another program run its own code as MuxCode (ELECTRON_RUN_AS_NODE, NODE_OPTIONS, the
 * --inspect flags and SIGUSR1): the helper's `fuseIndexes`, so both sides call the same wire open or closed.
 */
export const IMPERSONATION_FUSES: readonly number[] = [
  FUSE_INDEX.RunAsNode, FUSE_INDEX.EnableNodeOptionsEnvironmentVariable, FUSE_INDEX.EnableNodeCliInspectArguments,
];
/** Bytes read per chunk while looking for the sentinel. */
export const FUSE_SCAN_CHUNK = 8 << 20;

export interface FuseWire {
  version: number;
  /** One character per fuse: '0', '1' or 'r'. */
  states: string;
}

const SENTINEL = Buffer.from(FUSE_SENTINEL, 'latin1');
/** The sentinel, the version and length bytes, and the longest wire a length byte can describe. */
const WIRE_SPAN = SENTINEL.length + 2 + 255;

/** The wire right after the first sentinel in `bytes`; undefined when there is none or it is cut off. Pure. */
export function findFuseWire(bytes: Uint8Array): FuseWire | undefined {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const at = buf.indexOf(SENTINEL);
  if (at < 0) return undefined;
  const offset = at + SENTINEL.length;
  if (offset + 2 > buf.length) return undefined;
  const length = buf[offset + 1]!;
  if (offset + 2 + length > buf.length) return undefined;
  return { version: buf[offset]!, states: buf.toString('latin1', offset + 2, offset + 2 + length) };
}

/**
 * `open` when any impersonation fuse is enabled, `closed` when all are disabled or removed, else `unknown` (no wire, another version,
 * too short, an unreadable byte). The same rule as the helper's `summarize` (Fuses.swift). Pure.
 */
export function summarizeFuses(wire: FuseWire | undefined): FuseState {
  if (!wire || wire.version !== 1 || wire.states.length <= Math.max(...IMPERSONATION_FUSES)) return 'unknown';
  const states = IMPERSONATION_FUSES.map((i) => wire.states[i]);
  if (states.includes('1')) return 'open';
  return states.every((s) => s === '0' || s === 'r') ? 'closed' : 'unknown';
}

/** Two readings of the same fuses (main's own, the helper's of its peer): open if either is, else closed if either is. Pure. */
export function combineFuses(a: FuseState | undefined, b: FuseState | undefined): FuseState {
  if (a === 'open' || b === 'open') return 'open';
  if (a === 'closed' || b === 'closed') return 'closed';
  return 'unknown';
}

/** …/Contents/MacOS/<name> (process.execPath) → …/Contents/Frameworks/Electron Framework.framework/Electron Framework. */
export function electronFramework(execPath: string): string {
  return path.join(path.dirname(path.dirname(execPath)), 'Frameworks', 'Electron Framework.framework', 'Electron Framework');
}

/**
 * The fuse wire of an Electron framework binary, scanned in `chunkBytes` chunks. Consecutive chunks overlap by the sentinel's length
 * less one, so a sentinel across a boundary is still found; the wire is then read from where the sentinel starts.
 */
export async function readFuseWire(file: string, chunkBytes = FUSE_SCAN_CHUNK): Promise<FuseWire | undefined> {
  const handle = await open(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(Math.max(chunkBytes, WIRE_SPAN));
    let position = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buf, 0, buf.length, position);
      if (bytesRead < SENTINEL.length) return undefined;
      const at = buf.subarray(0, bytesRead).indexOf(SENTINEL);
      if (at >= 0) {
        const span = Buffer.alloc(WIRE_SPAN);
        const read = await handle.read(span, 0, span.length, position + at);
        return findFuseWire(span.subarray(0, read.bytesRead));
      }
      if (bytesRead < buf.length) return undefined;
      position += bytesRead - (SENTINEL.length - 1);
    }
  } finally {
    await handle.close();
  }
}

/** The fuses of the Electron whose main executable is `execPath` (process.execPath); `unknown` when they can't be read. */
export async function readOwnFuses(execPath: string, chunkBytes = FUSE_SCAN_CHUNK): Promise<FuseState> {
  try {
    return summarizeFuses(await readFuseWire(electronFramework(execPath), chunkBytes));
  } catch {
    return 'unknown';
  }
}

/**
 * This binary's fuses, read once (ComputerServiceOptions.ownFuses). The file on disk is read, not the running image, so WHEN matters:
 * `atLaunch` (a packaged build, index.ts) starts the read now, while the framework on disk is the one this process was started from. Read
 * on first use instead — Settings opened hours later — a MuxCode.app replaced under the running one (an update copied over it) would have
 * the old process show the new build's fuses. Dev and E2E read on the first call: the stock Electron's are open either way.
 */
export function ownFusesReader(execPath: string, atLaunch: boolean, read: (execPath: string) => Promise<FuseState> = readOwnFuses): () => Promise<FuseState> {
  let reading = atLaunch ? read(execPath) : undefined;
  return () => (reading ??= read(execPath));
}
