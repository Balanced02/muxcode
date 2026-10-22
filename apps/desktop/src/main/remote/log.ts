// What remote control is allowed to write to the app's own log (docs/REMOTE.md §5.5).
//
// One structured line per event, and the list of fields is the whole contract: a minute-bucketed timestamp, the device ref's short
// hash, the role, the close code, frame and byte counts, and an error class. **Never** frame bodies, the psk, a SAS, device names, or
// a full address — an address is bucketed to its /24 exactly as the relay design bucketed it, because a log on the owner's own Mac is
// still a log and MuxCode's logs are the thing people attach to a bug report.
//
// A regression here is the whole design failing quietly, so the shape is a type rather than a free-form string and a test replays a
// scripted session and asserts the captured lines contain no substring of the payload.

import { createHash } from 'node:crypto';
import { normaliseAddress } from './addresses';

export type RemoteLogEvent =
  | 'listen' | 'listen-failed' | 'stop'
  | 'refused'          // the pre-handshake address check, or a rate limit
  | 'handshake' | 'handshake-failed'
  | 'session' | 'session-closed'
  | 'paired' | 'revoked'
  | 'advertise' | 'advertise-stopped' | 'advertise-failed';   // the DNS-SD announcement (advertise.ts): a port and an error class, nothing else

export interface RemoteLogLine {
  at: number;
  event: RemoteLogEvent;
  /** `sha256(deviceId)` truncated — enough to correlate two lines, useless for naming a device. */
  device?: string;
  role?: 'pair' | 'reconnect';
  /** The /24 (or /48 for IPv6) the peer was in. */
  net?: string;
  code?: number;
  frames?: number;
  bytes?: number;
  /** The class of failure, never its message: a message may quote what the peer sent. */
  error?: string;
  port?: number;
}

export type RemoteLogger = (line: RemoteLogLine) => void;

/** Timestamps are bucketed to the minute: precise enough to correlate, too coarse to reconstruct a keystroke pattern. */
export function minuteBucket(at: number): number {
  return Math.floor(at / 60_000) * 60_000;
}

/** An address reduced to the network it was on: `192.168.1.0/24`, `fd12:3456:789a::/48`. Empty for anything unparseable. */
export function bucketAddress(address: string): string {
  const a = normaliseAddress(address);
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(a);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  if (!a.includes(':')) return '';
  const groups = a.split(':');
  return `${groups.slice(0, 3).join(':')}::/48`;
}

/** A device id as a log may name it. Not reversible, and stable across a run so two lines can be tied together. */
export function deviceRef(deviceId: string): string {
  return createHash('sha256').update(`muxcode/remote/log/${deviceId}`).digest('hex').slice(0, 8);
}

/** The class of an error, never its message. */
export function errorClass(e: unknown): string {
  if (e && typeof e === 'object') {
    const name = (e as { name?: unknown }).name;
    if (typeof name === 'string' && name !== '') return name;
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string' && code !== '') return code;
  }
  return 'Error';
}

/** The default logger: one JSON object per line into the app's own console log, which is where every other subsystem writes. */
export function consoleRemoteLogger(line: RemoteLogLine): void {
  console.log(`[muxcode:remote] ${JSON.stringify({ ...line, at: minuteBucket(line.at) })}`);
}
