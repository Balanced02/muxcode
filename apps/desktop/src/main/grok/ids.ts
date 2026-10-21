// Grok session ids (docs/ARCHITECTURE.md §5.3b, grok design D19). MuxCode picks the id and sends it as `session/new`
// `_meta.sessionId`, so the app lock holds it before the process starts. Grok's own ids are UUIDv7 (TF 10.4); a client-chosen v7 and v4
// were both accepted (TF 10.12).

import { randomBytes } from 'node:crypto';

/** Any UUID, the shape `_meta.sessionId` must have ("Invalid UUID format for _meta.sessionId", TF 10.4). Lower case is what MuxCode sends. */
export const GROK_SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A UUIDv7: version nibble 7, RFC 9562 variant (10xx). */
export const UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function isGrokSessionId(v: unknown): v is string {
  return typeof v === 'string' && GROK_SESSION_ID_RE.test(v);
}

/**
 * A new UUIDv7 (RFC 9562): 48 bits of `now` in epoch ms, then the version, 12 random bits, the variant and 62 random bits. Lower case.
 * `now` and `random` are test seams.
 */
export function newGrokSessionId(now: number = Date.now(), random: (n: number) => Uint8Array = randomBytes): string {
  const b = Buffer.from(random(16).subarray(0, 16));
  if (b.length !== 16) throw new Error('newGrokSessionId: 16 random bytes are needed');
  let ms = BigInt(Math.max(0, Math.floor(now))) & 0xffff_ffff_ffffn;
  for (let i = 5; i >= 0; i--) {
    b[i] = Number(ms & 0xffn);
    ms >>= 8n;
  }
  b[6] = (b[6]! & 0x0f) | 0x70;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** The epoch-ms timestamp a UUIDv7 carries, else undefined. */
export function uuidV7Time(id: string): number | undefined {
  if (!UUID_V7_RE.test(id)) return undefined;
  return Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
}
