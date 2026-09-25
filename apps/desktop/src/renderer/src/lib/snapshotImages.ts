// Page pictures for the agents' web monitors (ARCHITECTURE §5.8f): MuxCode's own snapshot of a WebFetch page, served by main at
// muxcode-image://snapshot/<id>.jpg (the dev mock: an inline data:image URL). Deliberately NOT a store, like agentActivity.ts: a
// handful of image elements the Office's desk textures draw from and the DOM monitors wait on, keyed by src.
//
// Every element is a CORS load (crossOrigin = 'anonymous', set before src): main answers the app's own origin with
// Access-Control-Allow-Origin, so the picture can be drawn onto a desk's canvas and uploaded as a WebGL texture without tainting it.
// A CORS load either succeeds clean or errors ("Couldn't show the picture"); it never taints. The DOM <img> elements use the same
// mode, so the browser serves both from one request. Only isSnapshotSrc values are ever loaded.

import { isSnapshotSrc } from '../components/session/agents/monitor/snapshotSrc';

export type SnapshotImageStatus = 'loading' | 'ready' | 'error';

export interface SnapshotImageView {
  status: SnapshotImageStatus;
  /** Once `ready`. */
  image?: HTMLImageElement;
}

interface Entry {
  view: SnapshotImageView;
  image: HTMLImageElement;
  listeners: Set<() => void>;
}

/** Pictures kept: a few monitors on screen at once, and the ones just scrolled past. */
export const SNAPSHOT_IMAGES_MAX = 16;

const REFUSED: SnapshotImageView = Object.freeze({ status: 'error' as const });
const entries = new Map<string, Entry>();

function notify(e: Entry): void {
  for (const l of [...e.listeners]) {
    try {
      l();
    } catch (err) {
      console.error('[snapshotImages] listener failed', err);
    }
  }
}

/** Drops the oldest pictures past the cap, those nobody listens to first (a monitor on screen keeps its own). */
function evict(): void {
  if (entries.size <= SNAPSHOT_IMAGES_MAX) return;
  for (const [src, e] of entries) {
    if (entries.size <= SNAPSHOT_IMAGES_MAX) return;
    if (e.listeners.size === 0) drop(src, e);
  }
  for (const [src, e] of entries) {
    if (entries.size <= SNAPSHOT_IMAGES_MAX * 2) return;
    drop(src, e);
  }
}

function drop(src: string, e: Entry): void {
  entries.delete(src);
  e.image.onload = null;
  e.image.onerror = null;
}

function load(src: string): Entry {
  const image = new Image();
  const e: Entry = { view: { status: 'loading' }, image, listeners: new Set() };
  // CORS mode before the src: set after, the first request would already be a no-cors one (and a canvas drawing it tainted).
  image.crossOrigin = 'anonymous';
  image.decoding = 'async';
  image.onload = () => {
    if (entries.get(src) !== e) return;
    e.view = { status: 'ready', image };
    notify(e);
  };
  image.onerror = () => {
    if (entries.get(src) !== e) return;
    e.view = { status: 'error' };
    notify(e);
  };
  image.src = src;
  return e;
}

/** The picture at `src`, loading it the first time it is asked for. A src that is not MuxCode's own is refused, never loaded. */
export function snapshotImage(src: string): SnapshotImageView {
  if (!isSnapshotSrc(src)) return REFUSED;
  let e = entries.get(src);
  if (e) {
    // Most recently used last.
    entries.delete(src);
    entries.set(src, e);
    return e.view;
  }
  e = load(src);
  entries.set(src, e);
  evict();
  return e.view;
}

/** Calls `cb` whenever the picture at `src` changes (loaded, failed). Returns the unsubscribe. */
export function onSnapshotImage(src: string, cb: () => void): () => void {
  if (!isSnapshotSrc(src)) return () => undefined;
  let e = entries.get(src);
  if (!e) {
    snapshotImage(src);
    e = entries.get(src);
    if (!e) return () => undefined;
  }
  const own = e;
  own.listeners.add(cb);
  return () => {
    own.listeners.delete(cb);
  };
}

/** Tests: forget every picture. */
export function resetSnapshotImages(): void {
  for (const [src, e] of entries) drop(src, e);
}
