// Horizontal scroll affordance for rows whose scrollbar is hidden (Mission Control's filter tabs and board): which edges have more
// content, and the mask that fades those edges out.

import { useEffect, useState, type CSSProperties, type RefObject } from 'react';

export interface OverflowEdges {
  /** Content is scrolled away to the left. */
  start: boolean;
  /** More content to the right. */
  end: boolean;
}

/** Edges with hidden content for a horizontal scroller (1 px tolerance for sub-pixel widths). */
export function overflowEdges(el: Pick<HTMLElement, 'scrollLeft' | 'scrollWidth' | 'clientWidth'>): OverflowEdges {
  const max = el.scrollWidth - el.clientWidth;
  return { start: max > 1 && el.scrollLeft > 1, end: max > 1 && el.scrollLeft < max - 1 };
}

/** A mask fading the edges that hide content; undefined when nothing overflows. */
export function fadeMaskStyle(edges: OverflowEdges, size = 28): CSSProperties | undefined {
  if (!edges.start && !edges.end) return undefined;
  const mask = `linear-gradient(to right, ${edges.start ? `transparent, #000 ${size}px` : '#000 0'}, ${edges.end ? `#000 calc(100% - ${size}px), transparent` : '#000 100%'})`;
  return { maskImage: mask, WebkitMaskImage: mask };
}

/** Tracks overflowEdges for `ref` on scroll and resize (of the scroller and its content). */
export function useOverflowEdges(ref: RefObject<HTMLElement | null>, deps: readonly unknown[] = []): OverflowEdges {
  const [edges, setEdges] = useState<OverflowEdges>({ start: false, end: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const next = overflowEdges(el);
      setEdges((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update);
    ro?.observe(el);
    for (const child of Array.from(el.children)) ro?.observe(child);
    return () => {
      el.removeEventListener('scroll', update);
      ro?.disconnect();
    };
  }, deps);
  return edges;
}
