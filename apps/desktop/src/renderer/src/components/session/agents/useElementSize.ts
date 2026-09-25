// The rendered size of an element, kept current by a ResizeObserver. The Agents Graph lays out from it (graphLayout: rail under
// 640 px, full or compact by the Fit scale), and the header and monitor panel pick their breakpoints from it. A callback ref, so an
// element that mounts later (the panel opening) is observed from its first frame. 0 × 0 until measured (and in jsdom, unless a
// test stubs ResizeObserver).

import { useCallback, useLayoutEffect, useRef, useState } from 'react';

export interface ElementSize {
  width: number;
  height: number;
}

export function useElementSize<T extends HTMLElement>(): [(el: T | null) => void, ElementSize] {
  const [size, setSize] = useState<ElementSize>({ width: 0, height: 0 });
  const [el, setEl] = useState<T | null>(null);
  const last = useRef(size);
  const update = useCallback((width: number, height: number) => {
    const w = Math.round(width);
    const h = Math.round(height);
    if (w === last.current.width && h === last.current.height) return;
    last.current = { width: w, height: h };
    setSize(last.current);
  }, []);
  // Layout effect: the first paint already uses the measured size (no frame laid out at 0 × 0).
  useLayoutEffect(() => {
    if (!el) return;
    const r = el.getBoundingClientRect();
    update(r.width, r.height);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect ?? el.getBoundingClientRect();
      update(box.width, box.height);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [el, update]);
  return [setEl, size];
}
