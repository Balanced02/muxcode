// Page pictures for the agents' web monitors (lib/snapshotImages.ts; ARCHITECTURE §5.8f): every load is a CORS load (crossOrigin set
// BEFORE src, so no request ever goes out in no-cors mode and a desk's canvas is never tainted), only MuxCode's own snapshot URLs
// (and the dev mock's inline images) are loaded, at most SNAPSHOT_IMAGES_MAX are kept, and listeners hear when one loads or fails.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SNAPSHOT_IMAGES_MAX, onSnapshotImage, resetSnapshotImages, snapshotImage,
} from '../../../../src/renderer/src/lib/snapshotImages';

/** An Image that records the order its properties are set in, and loads only when told to. */
class FakeImage {
  static made: FakeImage[] = [];
  log: string[] = [];
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private _src = '';
  private _crossOrigin: string | null = null;
  decoding = 'auto';
  constructor() {
    FakeImage.made.push(this);
  }
  get crossOrigin() {
    return this._crossOrigin;
  }
  set crossOrigin(v: string | null) {
    this.log.push(`crossOrigin=${v}`);
    this._crossOrigin = v;
  }
  get src() {
    return this._src;
  }
  set src(v: string) {
    this.log.push('src');
    this._src = v;
  }
}

const id = (n: number) => n.toString(16).padStart(32, '0');
const url = (n: number) => `muxcode-image://snapshot/${id(n)}.jpg`;

beforeEach(() => {
  FakeImage.made = [];
  vi.stubGlobal('Image', FakeImage);
  resetSnapshotImages();
});
afterEach(() => {
  resetSnapshotImages();
  vi.unstubAllGlobals();
});

describe('snapshotImages', () => {
  it('loads in CORS mode: crossOrigin is set before the src, asynchronously decoded', () => {
    expect(snapshotImage(url(1))).toEqual({ status: 'loading' });
    const img = FakeImage.made[0]!;
    expect(img.log).toEqual(['crossOrigin=anonymous', 'src']);
    expect(img.src).toBe(url(1));
    expect(img.decoding).toBe('async');
    // Asked again: the same element, no second request.
    snapshotImage(url(1));
    expect(FakeImage.made).toHaveLength(1);
  });

  it('refuses anything but MuxCode\'s own snapshot URLs and inline images, without making an element', () => {
    for (const src of [
      'https://evil.example/p.jpg', 'file:///Users/alex/p.jpg', `muxcode-image://tool/${id(1)}.jpg`, `muxcode-image://snapshot/${'AB'.repeat(16)}.jpg`,
      'data:text/html;base64,PHA+', 'javascript:alert(1)', '',
    ]) {
      expect(snapshotImage(src), src).toEqual({ status: 'error' });
      const cb = vi.fn();
      onSnapshotImage(src, cb)();
    }
    expect(FakeImage.made).toHaveLength(0);
    expect(snapshotImage('data:image/png;base64,iVBORw0KGgo=').status).toBe('loading');
    expect(FakeImage.made).toHaveLength(1);
  });

  it('tells its listeners when the picture loads or fails, and a view is stable between changes', () => {
    const cb = vi.fn();
    const off = onSnapshotImage(url(2), cb);
    const before = snapshotImage(url(2));
    expect(snapshotImage(url(2))).toBe(before);   // useSyncExternalStore needs the same object while nothing changed
    FakeImage.made[0]!.onload!();
    expect(cb).toHaveBeenCalledTimes(1);
    const after = snapshotImage(url(2));
    expect(after.status).toBe('ready');
    expect(after.image).toBe(FakeImage.made[0]);
    off();
    const other = vi.fn();
    onSnapshotImage(url(3), other);
    FakeImage.made[1]!.onerror!();
    expect(other).toHaveBeenCalledTimes(1);
    expect(snapshotImage(url(3))).toEqual({ status: 'error' });
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('keeps at most SNAPSHOT_IMAGES_MAX pictures, the least recently used without listeners going first', () => {
    const keep = vi.fn();
    onSnapshotImage(url(0), keep);   // on screen: it stays
    for (let i = 1; i <= SNAPSHOT_IMAGES_MAX + 3; i++) snapshotImage(url(i));
    const made = FakeImage.made.length;
    expect(made).toBe(SNAPSHOT_IMAGES_MAX + 4);
    // The watched one is still cached (no new element); the oldest unwatched ones were dropped and load again.
    snapshotImage(url(0));
    expect(FakeImage.made).toHaveLength(made);
    snapshotImage(url(1));
    expect(FakeImage.made).toHaveLength(made + 1);
    snapshotImage(url(SNAPSHOT_IMAGES_MAX + 3));
    expect(FakeImage.made).toHaveLength(made + 1);
    // A dropped element's late load changes nothing.
    const dropped = FakeImage.made[2]!;
    expect(dropped.onload).toBeNull();
  });
});
