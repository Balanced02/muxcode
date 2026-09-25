// Test harness for the in-app browser's renderer (jsdom): a ResizeObserver that reports sizes on demand, a createImageBitmap / canvas
// stand-in whose "JPEG" carries its own size, and an animation-frame queue the test flushes by hand. Placeholder data only.
import { vi } from 'vitest';
import type { BrowserFrame } from '@shared/browser';

type RoCallback = (entries: Array<{ contentRect: { width: number; height: number } }>) => void;

/** Every ResizeObserver created, with what it observes; `resize(el, w, h)` fires the ones watching `el`. */
export class FakeResizeObserver {
  static all = new Set<FakeResizeObserver>();
  /** The size an element reports as soon as it is observed (the stage's content box), or undefined to wait for resize(). */
  static initial = new WeakMap<Element, { width: number; height: number }>();
  static defaultSize: { width: number; height: number } | undefined;
  targets = new Set<Element>();
  constructor(private readonly callback: RoCallback) {
    FakeResizeObserver.all.add(this);
  }
  observe(el: Element) {
    this.targets.add(el);
    const size = FakeResizeObserver.initial.get(el) ?? FakeResizeObserver.defaultSize;
    if (size) this.callback([{ contentRect: size }]);
  }
  unobserve(el: Element) {
    this.targets.delete(el);
  }
  disconnect() {
    this.targets.clear();
    FakeResizeObserver.all.delete(this);
  }
  static resize(el: Element, width: number, height: number) {
    for (const ro of FakeResizeObserver.all) if (ro.targets.has(el)) ro.callback([{ contentRect: { width, height } }]);
  }
}

/** A frame whose data is its own width and height (the fake decoder reads them back). */
export function frame(o: Partial<BrowserFrame> & { conversationId: string; tabId: string; seq: number }): BrowserFrame {
  const width = o.width ?? 1600;
  const height = o.height ?? 1000;
  return {
    width, height, viewportWidth: o.viewportWidth ?? 800, viewportHeight: o.viewportHeight ?? 500,
    data: new Uint8Array([width >> 8, width & 255, height >> 8, height & 255]), ...o,
  };
}

export interface FakeBitmap { width: number; height: number; closed: boolean; close(): void }

export interface FakeDecoder {
  drawImage: (...args: unknown[]) => void;
  bitmaps: FakeBitmap[];
  /** Lets the oldest waiting decode finish (manual mode). */
  release(): void;
  waiting(): number;
}

/** createImageBitmap reads the size back from the blob; each decode waits for release() when `manual`. */
export function installDecoder(o: { manual?: boolean } = {}): FakeDecoder {
  const pending: Array<() => void> = [];
  const bitmaps: FakeBitmap[] = [];
  const decode = async (blob: Blob): Promise<FakeBitmap> => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (o.manual) await new Promise<void>((resolve) => pending.push(resolve));
    const bitmap: FakeBitmap = { width: (bytes[0]! << 8) | bytes[1]!, height: (bytes[2]! << 8) | bytes[3]!, closed: false, close() { this.closed = true; } };
    bitmaps.push(bitmap);
    return bitmap;
  };
  vi.stubGlobal('createImageBitmap', vi.fn(decode));
  const drawImage: FakeDecoder['drawImage'] = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ drawImage }) as unknown as CanvasRenderingContext2D);
  return {
    drawImage,
    bitmaps,
    /** Lets the oldest waiting decode finish (manual mode). */
    release: () => pending.shift()?.(),
    waiting: () => pending.length,
  };
}

/** requestAnimationFrame into a queue the test flushes. */
export function installRaf(): { flush(): void; size(): number } {
  let queue: Array<[number, FrameRequestCallback]> = [];
  let next = 1;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    queue.push([next, cb]);
    return next++;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    queue = queue.filter(([i]) => i !== id);
  });
  return {
    flush() {
      const run = queue;
      queue = [];
      for (const [, cb] of run) cb(performance.now());
    },
    size: () => queue.length,
  };
}
