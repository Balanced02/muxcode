// MuxCode's own pictures of the pages sub-agents fetch (ARCHITECTURE §5.8f). When an agent's WebFetch call is on a monitor, main loads the
// same URL itself — off-screen, without scripts or cookies, public sites only (offscreenCapturer.ts) — and the monitor shows a picture of
// the page while Claude reads it. This file is the policy, the queue and the cache; it imports no electron (index.ts passes the capturer
// in), so all of it runs under plain node in the tests.
//
//   - Only http(s) URLs, never a host on this Mac or its network (snapshotUrlPolicy); http: is loaded as https:, as the CLI's WebFetch
//     does (TF 5.16). The capturer checks every request again (redirects, subresources, DNS answers, the address it connected to).
//   - At most SNAPSHOT_CONCURRENCY captures at once and SNAPSHOT_QUEUE_MAX waiting; past that the oldest waiting one is skipped.
//   - An LRU of SNAPSHOT_CACHE_MAX pictures by URL, each kept SNAPSHOT_TTL_MS, in memory only (never on disk, never in the project).
//   - The setting (AppSettings.agentPageSnapshots) is read on every call: off means no capture at all, and `clear()` drops what is kept.
// The views carry a PageSnapshotRef (state, id, a muxcode-image://snapshot/<id>.jpg URL, size), never bytes; snapshotProtocol.ts serves
// the JPEG from here.

import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { isLoopbackHost } from '@shared/browser';
import type { PageSnapshotReason, PageSnapshotRef } from '@shared/transcript/agentActivity';
import { isLocalNetworkHost } from '../browser/favicons';
import { TOOL_IMAGE_SCHEME } from '../sessions/toolImages';

/** A capture engine (offscreenCapturer.ts in the app; a fake in tests). */
export interface PageCapturer {
  capture(url: string, o: { timeoutMs: number; allowLocal: boolean; signal: AbortSignal }): Promise<CaptureResult>;
  /** A snapshot window's webContents (index.ts filters these out of the app's windows and client-certificate prompts). */
  owns(contents: { id: number }): boolean;
  dispose(): void;
}

export type CaptureResult =
  | { ok: true; jpeg: Buffer; width: number; height: number }
  | { ok: false; reason: 'local' | 'timeout' | 'not-page' | 'blank' | 'crashed' | 'error' };

/** Pictures kept, by URL, least recently used first out. */
export const SNAPSHOT_CACHE_MAX = 40;
/** A picture (or a failure) is reused this long; after that the next request loads the page again. */
export const SNAPSHOT_TTL_MS = 10 * 60_000;
/** A capture's hard limit: whatever painted by then is the picture. */
export const SNAPSHOT_TIMEOUT_MS = 8_000;
/** Captures at once (offscreen renderers alive while loading). */
export const SNAPSHOT_CONCURRENCY = 2;
/** Captures waiting; past this the oldest waiting one fails as `skipped`. */
export const SNAPSHOT_QUEUE_MAX = 6;
/** How long a skipped page reads "too many pages at once" before a request may try it again. */
export const SNAPSHOT_SKIP_HOLD_MS = 15_000;
/** One picture's JPEG at most (the capturer re-encodes to fit): 40 of them stay under 16 MB. */
export const SNAPSHOT_MAX_BYTES = 400 * 1024;
export const SNAPSHOT_ID_RE = /^[0-9a-f]{32}$/;

/** The URL a view's PageSnapshotRef.src names: muxcode-image://snapshot/<id>.jpg (served by snapshotProtocol.ts). */
export function snapshotImageUrl(id: string): string {
  return `${TOOL_IMAGE_SCHEME}://snapshot/${id}.jpg`;
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** Parses a dotted IPv4 address; undefined for anything else. */
function v4(ip: string): [number, number, number, number] | undefined {
  const m = IPV4.exec(ip);
  if (!m) return undefined;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] as [number, number, number, number];
  return parts.every((n) => n <= 255) ? parts : undefined;
}

/** An IPv4 address that is not on the public internet: this Mac, its network, CGNAT, link-local, benchmark, multicast, reserved. */
function v4Local([a, b]: readonly number[]): boolean {
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168)
    || (a === 100 && b! >= 64 && b! <= 127) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a! >= 224;
}

/** Eight 16-bit groups of an IPv6 address (brackets and a zone id allowed, an IPv4 tail too); undefined when it is not one. */
function v6(ip: string): number[] | undefined {
  let s = ip.replace(/^\[/, '').replace(/\]$/, '').replace(/%.*$/, '').toLowerCase();
  if (!s.includes(':')) return undefined;
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (tail) {
    const q = v4(tail[1]!);
    if (!q) return undefined;
    s = `${s.slice(0, -tail[1]!.length)}${((q[0] << 8) | q[1]).toString(16)}:${((q[2] << 8) | q[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return undefined;
  const part = (h: string) => (h === '' ? [] : h.split(':'));
  const head = part(halves[0]!);
  const rest = halves.length === 2 ? part(halves[1]!) : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return undefined;
  const groups = [...head, ...Array<string>(fill).fill('0'), ...rest];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return undefined;
  return groups.map((g) => parseInt(g, 16));
}

/**
 * An IP address (as a URL host, a DNS answer or the address a request connected to) that is on this Mac or its network, or otherwise not
 * a public web server: favicons.ts isLocalNetworkHost's ranges, plus benchmark, multicast and reserved IPv4, and IPv6 forms that carry
 * an IPv4 address (mapped, compatible, NAT64, 6to4) judged by that address. Undefined when `ip` is not an address at all.
 */
export function ipIsLocal(ip: string): boolean | undefined {
  const q = v4(ip.replace(/^\[/, '').replace(/\]$/, ''));
  if (q) return v4Local(q);
  const g = v6(ip);
  if (!g) return undefined;
  const embedded = (hi: number, lo: number) => [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    if (g[5] === 0 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return true;   // :: and ::1
    return g[5] === 0 ? true : v4Local(embedded(g[6]!, g[7]!));                 // IPv4-compatible (deprecated): never a public server
  }
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return v4Local(embedded(g[6]!, g[7]!));   // NAT64
  if (g[0] === 0x2002) return v4Local(embedded(g[1]!, g[2]!));                  // 6to4
  const top = g[0]!;
  return (top & 0xfe00) === 0xfc00 || (top & 0xffc0) === 0xfe80 || (top & 0xffc0) === 0xfec0 || (top & 0xff00) === 0xff00;
}

/** A host (as `URL.hostname` writes it) on this Mac or its network: a local name or address (isLocalNetworkHost, ipIsLocal). */
export function hostIsLocal(host: string): boolean {
  return isLocalNetworkHost(host) || ipIsLocal(host) === true;
}

/** Loopback only: localhost, *.localhost, 127.0.0.0/8, ::1 (the test override's allowance; never a LAN, link-local or metadata host). */
export function hostIsLoopback(host: string): boolean {
  if (isLoopbackHost(host)) return true;
  const q = v4(host);
  if (q) return q[0] === 127;
  const g = v6(host);
  return !!g && g.slice(0, 7).every((x) => x === 0) && g[7] === 1;
}

/**
 * Whether MuxCode may load `url` for a picture: http(s) only (`scheme`), never a host on this Mac or its network (`local`) unless
 * `allowLocal` (the test override) and it is loopback. `key` is the cache key (no userinfo, no #fragment); `load` is what is loaded:
 * http: upgraded to https: as the CLI does (TF 5.16), except for the override's loopback host.
 */
export function snapshotUrlPolicy(url: string, o: { allowLocal: boolean }):
  | { ok: true; key: string; load: string } | { ok: false; reason: 'scheme' | 'local' } {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, reason: 'scheme' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: 'scheme' };
  u.username = '';
  u.password = '';
  u.hash = '';
  const loopbackAllowed = o.allowLocal && hostIsLoopback(u.hostname);
  if (hostIsLocal(u.hostname) && !loopbackAllowed) return { ok: false, reason: 'local' };
  const key = u.href;
  if (u.protocol === 'http:' && !loopbackAllowed) u.protocol = 'https:';
  return { ok: true, key, load: u.href };
}

/**
 * The E2E override (index.ts): pictures of loopback pages, which the journey serves itself. Only when the app is NOT packaged AND
 * (MUXCODE_E2E is exactly '1' or NODE_ENV is 'test') AND MUXCODE_SNAPSHOT_ALLOW_LOCAL is exactly '1'. It allows loopback only.
 */
export function snapshotTestOverride(env: Record<string, string | undefined>, packaged: boolean): boolean {
  if (packaged) return false;
  return (env.MUXCODE_E2E === '1' || env.NODE_ENV === 'test') && env.MUXCODE_SNAPSHOT_ALLOW_LOCAL === '1';
}

export interface PageSnapshotsOptions {
  capturer: PageCapturer;
  /** AppSettings.agentPageSnapshots !== false, read on every call. */
  enabled(): boolean;
  /** The test override (snapshotTestOverride): loopback pages are loaded too. */
  allowLocal?: boolean;
  now?: () => number;
  cacheMax?: number;
  ttlMs?: number;
  timeoutMs?: number;
  concurrency?: number;
  queueMax?: number;
  /** Test seam: default SNAPSHOT_SKIP_HOLD_MS. */
  skipHoldMs?: number;
}

type EntryState = 'loading' | 'ready' | 'blocked' | 'failed';

interface Entry {
  key: string;
  load: string;
  id: string;
  state: EntryState;
  reason?: PageSnapshotReason;
  jpeg?: Buffer;
  width?: number;
  height?: number;
  /** When it settled (ready, blocked, failed). */
  settledAt?: number;
  /** Set while its capture runs. */
  controller?: AbortController;
  /** A skipped entry: dropped (and a request tries again) once this passes. */
  holdUntil?: number;
}

/**
 * The page-picture service. Emits `changed` (no arguments) whenever an entry settles, is skipped or dropped, or the cache is cleared:
 * the watcher re-emits the monitors that show a web call.
 */
export class PageSnapshots extends EventEmitter {
  private readonly entries = new Map<string, Entry>();   // by key, least recently used first
  private readonly byId = new Map<string, Entry>();
  private readonly waiting: Entry[] = [];
  private running = 0;
  private skipTimer?: NodeJS.Timeout;
  private disposed = false;

  constructor(private readonly o: PageSnapshotsOptions) {
    super();
    this.setMaxListeners(0);
  }

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }

  /**
   * The picture of `url` as it stands, without starting anything: `blocked/off` when the setting is off, `blocked/<scheme|local>` for a
   * URL that is never loaded, the cached entry while it is fresh (it becomes the most recently used), else undefined.
   */
  peek(url: string): PageSnapshotRef | undefined {
    if (this.disposed || !this.o.enabled()) return { state: 'blocked', reason: 'off' };
    const policy = snapshotUrlPolicy(url, { allowLocal: this.o.allowLocal === true });
    if (!policy.ok) return { state: 'blocked', reason: policy.reason };
    const entry = this.entries.get(policy.key);
    if (!entry) return undefined;
    const now = this.now();
    const expired = entry.state === 'failed' && entry.reason === 'skipped'
      ? (entry.holdUntil ?? 0) <= now
      : entry.state !== 'loading' && now - (entry.settledAt ?? now) >= (this.o.ttlMs ?? SNAPSHOT_TTL_MS);
    if (expired) {
      this.drop(entry);
      return undefined;
    }
    this.entries.delete(entry.key);
    this.entries.set(entry.key, entry);
    return refOf(entry);
  }

  /** peek(), or else a new capture: queued, and `{ state: 'loading', id }` at once. */
  request(url: string): PageSnapshotRef {
    const known = this.peek(url);
    if (known) return known;
    const policy = snapshotUrlPolicy(url, { allowLocal: this.o.allowLocal === true });
    if (!policy.ok) return { state: 'blocked', reason: policy.reason };   // peek answered already; kept for the type
    const entry: Entry = { key: policy.key, load: policy.load, id: randomBytes(16).toString('hex'), state: 'loading' };
    this.entries.set(entry.key, entry);
    this.byId.set(entry.id, entry);
    this.waiting.push(entry);
    let changed = false;
    while (this.waiting.length > (this.o.queueMax ?? SNAPSHOT_QUEUE_MAX)) {
      const oldest = this.waiting.shift()!;
      this.settle(oldest, { state: 'failed', reason: 'skipped' }, false);
      oldest.holdUntil = this.now() + (this.o.skipHoldMs ?? SNAPSHOT_SKIP_HOLD_MS);
      this.armSkipTimer();
      changed = true;
    }
    this.evict();
    this.pump();
    if (changed) this.emit('changed');
    return refOf(entry);
  }

  /** The JPEG of a ready picture, by its id. */
  image(id: string): Buffer | undefined {
    if (typeof id !== 'string' || !SNAPSHOT_ID_RE.test(id)) return undefined;
    const entry = this.byId.get(id);
    return entry?.state === 'ready' ? entry.jpeg : undefined;
  }

  /** Stops every capture (their AbortSignal), and forgets the queue and every picture. */
  clear(): void {
    for (const entry of this.entries.values()) entry.controller?.abort();
    this.entries.clear();
    this.byId.clear();
    this.waiting.length = 0;
    if (this.skipTimer) clearTimeout(this.skipTimer);
    this.skipTimer = undefined;
    this.emit('changed');
  }

  dispose(): void {
    if (this.disposed) return;
    this.clear();
    this.disposed = true;
    this.removeAllListeners();
    try {
      this.o.capturer.dispose();
    } catch (err) {
      console.warn('[page-snapshots] disposing the capturer failed', err);
    }
  }

  // ---- internals ----

  private pump(): void {
    const concurrency = this.o.concurrency ?? SNAPSHOT_CONCURRENCY;
    while (this.running < concurrency && this.waiting.length > 0 && !this.disposed) this.start(this.waiting.shift()!);
  }

  private start(entry: Entry): void {
    this.running++;
    const controller = new AbortController();
    entry.controller = controller;
    const opts = { timeoutMs: this.o.timeoutMs ?? SNAPSHOT_TIMEOUT_MS, allowLocal: this.o.allowLocal === true, signal: controller.signal };
    void Promise.resolve()
      .then(() => this.o.capturer.capture(entry.load, opts))
      .catch((err: unknown): CaptureResult => {
        console.warn('[page-snapshots] a capture failed', err instanceof Error ? err.message : String(err));
        return { ok: false, reason: 'error' };
      })
      .then((r) => {
        entry.controller = undefined;
        // Cleared, evicted or superseded meanwhile: the result belongs to nobody.
        if (controller.signal.aborted || this.byId.get(entry.id) !== entry) return;
        if (r.ok && Buffer.isBuffer(r.jpeg) && r.jpeg.length > 0 && r.jpeg.length <= SNAPSHOT_MAX_BYTES) {
          this.settle(entry, { state: 'ready', jpeg: r.jpeg, width: r.width, height: r.height });
        } else if (!r.ok && r.reason === 'local') {
          this.settle(entry, { state: 'blocked', reason: 'local' });
        } else {
          this.settle(entry, { state: 'failed', reason: r.ok ? 'error' : r.reason });
        }
      })
      .finally(() => {
        this.running--;
        this.pump();
      });
  }

  private settle(entry: Entry, to: Pick<Entry, 'state' | 'reason' | 'jpeg' | 'width' | 'height'>, emit = true): void {
    entry.state = to.state;
    entry.reason = to.reason;
    entry.jpeg = to.jpeg;
    entry.width = to.width;
    entry.height = to.height;
    entry.settledAt = this.now();
    this.evict();
    if (emit) this.emit('changed');
  }

  /** Past cacheMax, the least recently used settled entries go (with their pictures); a capture in progress is never evicted. */
  private evict(): void {
    const max = this.o.cacheMax ?? SNAPSHOT_CACHE_MAX;
    if (this.entries.size <= max) return;
    for (const entry of [...this.entries.values()]) {
      if (this.entries.size <= max) break;
      if (entry.state !== 'loading') this.drop(entry);
    }
  }

  private drop(entry: Entry): void {
    entry.controller?.abort();
    if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    if (this.byId.get(entry.id) === entry) this.byId.delete(entry.id);
    const i = this.waiting.indexOf(entry);
    if (i >= 0) this.waiting.splice(i, 1);
  }

  /** One timer for the earliest skipped entry: when it passes, the entry is forgotten and the monitors are told (a request retries). */
  private armSkipTimer(): void {
    if (this.skipTimer) return;
    const next = Math.min(...[...this.entries.values()].map((e) => e.holdUntil ?? Infinity));
    if (!Number.isFinite(next)) return;
    this.skipTimer = setTimeout(() => {
      this.skipTimer = undefined;
      const now = this.now();
      let dropped = false;
      for (const e of [...this.entries.values()]) {
        if (e.holdUntil !== undefined && e.holdUntil <= now) {
          this.drop(e);
          dropped = true;
        }
      }
      this.armSkipTimer();
      if (dropped) this.emit('changed');
    }, Math.max(0, next - this.now()));
    this.skipTimer.unref?.();
  }
}

function refOf(e: Entry): PageSnapshotRef {
  if (e.state === 'ready') {
    return { state: 'ready', id: e.id, src: snapshotImageUrl(e.id), ...(e.width ? { width: e.width } : {}), ...(e.height ? { height: e.height } : {}) };
  }
  if (e.state === 'loading') return { state: 'loading', id: e.id };
  return { state: e.state, id: e.id, ...(e.reason ? { reason: e.reason } : {}) };
}
