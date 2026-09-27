// MuxCode main's half of the mutual check (docs/ARCHITECTURE.md §5.21, TF 5.17), with no native addon: the connected socket is
// handed to muxcode-peercheck as its fd 3, and the tool reads the LISTENER's audit token from it and holds it against the helper's
// code requirement (identifier, and MuxCode's own team). Main writes nothing to the socket until this has passed.
//
// Node stops reading a socket it lends to a child as stdio (child_process: readStop, pause, readableFlowing = false); the caller
// resumes it once the check is over (HelperClient does).

import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import type { Socket } from 'node:net';

export const PEERCHECK_TIMEOUT_MS = 3_000;

/** What muxcode-peercheck prints (one JSON line). The team is compared inside the tool and never printed. */
export interface PeerIdentity {
  ok: boolean;
  pid?: number;
  identifier?: string | null;
  cdhash?: string | null;
  mainExecutable?: string | null;
  sameTeam?: boolean;
  runtime?: boolean;
  error?: string;
  status?: number;
}

export const LISTENER_MISMATCH_MESSAGE = "Something other than MuxCode's helper is listening at its address.";
export const NO_TEAM_MESSAGE =
  "Computer control needs a Developer ID or Apple Development signature: this build is ad-hoc signed, so the helper and MuxCode can't verify each other.";
export const PEERCHECK_FAILED_MESSAGE = "MuxCode couldn't check the computer helper's signature.";

export const OTHER_COPY_MESSAGE = 'Another copy of the computer helper (from another MuxCode build) is holding its address.';

/** `otherCopy`: the listener IS a MuxCode computer helper of this team, but not the copy main launched — another path (a stale dev
 *  build, a copy elsewhere) or, for the installed release helper, other code than the cdhash main verified (an older helper still
 *  running from before an update); main stops it by that pid and launches its own. */
export type PeerVerdict = { ok: true; pid: number } | { ok: false; message: string; fatal: boolean; otherCopy?: number };

/** Runs peercheck with `socket` as fd 3. Resolves with its report; never rejects (a failure to run is a report with ok: false). */
export function runPeercheck(o: {
  peercheckPath: string; socket: Socket; expectIdentifier: string; env: Record<string, string>; timeoutMs?: number;
}): Promise<PeerIdentity> {
  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    const done = (id: PeerIdentity) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(id);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(o.peercheckPath, ['--expect-identifier', o.expectIdentifier], { stdio: ['ignore', 'pipe', 'ignore', o.socket], env: o.env });
    } catch (e) {
      resolve({ ok: false, error: `spawn: ${e instanceof Error ? e.message : String(e)}` });
      return;
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      done({ ok: false, error: 'timeout' });
    }, o.timeoutMs ?? PEERCHECK_TIMEOUT_MS);
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => {
      if (out.length < 16_384) out += d;
    });
    child.on('error', (e) => done({ ok: false, error: `spawn: ${e.message}` }));
    child.on('close', () => {
      const line = out.trim().split('\n').pop() ?? '';
      try {
        const parsed = JSON.parse(line) as unknown;
        if (typeof parsed === 'object' && parsed !== null && typeof (parsed as { ok?: unknown }).ok === 'boolean') {
          done(parsed as PeerIdentity);
          return;
        }
      } catch {
        // fall through
      }
      done({ ok: false, error: 'unreadable' });
    });
  });
}

const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/**
 * Main's decision on a peercheck report: the listener must be the helper main launched, at the path main launched it from — and, for
 * the installed release helper, running exactly the code main verified before launching it (`cdhash`, helperInstall.ts).
 */
export function judgePeer(id: PeerIdentity, expected: { identifier: string; executablePath: string; cdhash?: string }): PeerVerdict {
  if (!id.ok) {
    if (id.error === 'no_team') return { ok: false, message: NO_TEAM_MESSAGE, fatal: true };
    if (id.error === 'requirement' || id.error === 'no_code') return { ok: false, message: LISTENER_MISMATCH_MESSAGE, fatal: false };
    return { ok: false, message: PEERCHECK_FAILED_MESSAGE, fatal: false };
  }
  if (id.identifier !== expected.identifier || id.sameTeam !== true || typeof id.pid !== 'number' || id.pid <= 1) {
    return { ok: false, message: LISTENER_MISMATCH_MESSAGE, fatal: false };
  }
  if (!id.mainExecutable) return { ok: false, message: LISTENER_MISMATCH_MESSAGE, fatal: false };
  if (real(id.mainExecutable) !== real(expected.executablePath)) {
    return { ok: false, message: OTHER_COPY_MESSAGE, fatal: false, otherCopy: id.pid };
  }
  if (expected.cdhash && id.cdhash?.toLowerCase() !== expected.cdhash.toLowerCase()) {
    return { ok: false, message: OTHER_COPY_MESSAGE, fatal: false, otherCopy: id.pid };
  }
  return { ok: true, pid: id.pid };
}
