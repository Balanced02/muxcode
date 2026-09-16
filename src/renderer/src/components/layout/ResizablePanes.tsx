// Resizable two-pane split (DESIGN §0 R2). One child has a size (px) that the handle between them changes; the other fills the rest.
// Sizes persist per `storageKey` in localStorage (uiStore readPaneSize / writePaneSize, try/catch), or come from the owner (`size` +
// `onSizeChange`, e.g. AppShell and the terminal dock, which keep them in uiStore). Recipes: ARCHITECTURE §6.1 "Resizable panes".

import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { cn } from '../../lib/cn';
import { readPaneSize, writePaneSize } from '../../state/uiStore';
import { ResizeHandle, type ResizeSource } from '../ui/ResizeHandle';

export { ResizeHandle } from '../ui/ResizeHandle';
export type { ResizeHandleProps, ResizeSource } from '../ui/ResizeHandle';

/** Width (horizontal split) or height (vertical split) of the handle line in the flow. */
export const HANDLE_PX = 1;

export type PaneSizeLimit = number | `${number}%`;

export interface SplitPaneProps {
  /** `horizontal`: panes side by side (widths); `vertical`: stacked (heights). */
  direction: 'horizontal' | 'vertical';
  /** Which child is sized: `start` = children[0] (sidebar, list), `end` = children[1] (right panel, terminal dock). */
  side: 'start' | 'end';
  /** Persistence key (localStorage `muxcode.pane.<storageKey>`). With a controlled `size`, the owner persists instead. */
  storageKey: string;
  /** Initial size and the double-click reset target, px. */
  defaultSize: number;
  minSize: number;
  /** px, or a percentage of the split container (`'75%'`). */
  maxSize: PaneSizeLimit;
  /** Dragging below this (px) calls `onCollapse` and ends the drag; the size from before the drag is kept for reopening. */
  collapseBelow?: number;
  onCollapse?(): void;
  /**
   * Controlled size: the stored *preference*, not a pre-clamped value (rendering clamps it), so a collapse or reset in a cramped
   * container keeps it. Omit for a self-persisting pane.
   */
  size?: number;
  /** Every change: `done` is false for drag frames and true for drag end, keyboard steps and reset (which reports `defaultSize`). */
  onSizeChange?(size: number, done: boolean): void;
  /** The other pane never gets smaller than this; the sized pane shrinks first (container resize, drag). Default 0. */
  minOtherSize?: number;
  /** Accessible name of the handle. Default "Resize". */
  label?: string;
  /** Arrow-key step, px. Default 10. */
  step?: number;
  className?: string;
  /** Classes for the sized pane wrapper and the fill pane wrapper (both are flex columns; give children flex-1). */
  sizedClassName?: string;
  fillClassName?: string;
  /** [start, end]. A null/false sized child is not rendered (no handle; the other pane takes the whole space, without remounting). */
  children: [ReactNode, ReactNode];
}

export const clampSize = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/**
 * The range the sized pane may take: `maxSize` (px or % of the container), capped so the other pane keeps `minOtherSize`.
 * If there isn't room for `minSize`, the other pane wins. `container` 0 means "not measured" (percentages are then unbounded).
 */
export function paneRange(o: { minSize: number; maxSize: PaneSizeLimit; container: number; minOtherSize?: number; handle?: number }): { min: number; max: number } {
  const { minSize, maxSize, container, minOtherSize = 0, handle = HANDLE_PX } = o;
  let max = typeof maxSize === 'number' ? maxSize : container > 0 ? (container * Number.parseFloat(maxSize)) / 100 : Infinity;
  if (container > 0) max = Math.min(max, Math.max(0, container - handle - minOtherSize));
  return { min: Math.min(minSize, max), max };
}

const present = (node: ReactNode) => node !== null && node !== undefined && node !== false;

export function SplitPane({
  direction, side, storageKey, defaultSize, minSize, maxSize, collapseBelow, onCollapse, size: controlledSize, onSizeChange,
  minOtherSize = 0, label = 'Resize', step, className, sizedClassName, fillClassName, children,
}: SplitPaneProps) {
  const horizontal = direction === 'horizontal';
  const controlled = controlledSize !== undefined;
  const rootRef = useRef<HTMLDivElement>(null);
  const paneId = `split-pane-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const container = useContainerSize(rootRef, horizontal, typeof maxSize === 'string' || minOtherSize > 0);

  const readStored = () => readPaneSize(storageKey, defaultSize, minSize, typeof maxSize === 'number' ? maxSize : Infinity);
  const [stored, setStored] = useState(() => ({ key: storageKey, size: readStored() }));
  if (stored.key !== storageKey) setStored({ key: storageKey, size: readStored() });   // key changed: adopt that key's size

  const preferred = controlled ? controlledSize : stored.size;
  const { min, max } = paneRange({ minSize, maxSize, container, minOtherSize });
  const rendered = Math.round(clampSize(preferred, min, max));

  const drag = useRef<{ startPreferred: number; pending: number | null; collapsed: boolean } | null>(null);

  const apply = useCallback(
    (next: number, done: boolean) => {
      const v = Math.round(next);
      if (!controlled) {
        setStored((s) => (s.size === v ? s : { key: s.key, size: v }));
        if (done) writePaneSize(storageKey, v);
      }
      onSizeChange?.(v, done);
    },
    [controlled, onSizeChange, storageKey],
  );

  const onResize = (requested: number, source: ResizeSource) => {
    if (source === 'keyboard') return apply(clampSize(requested, min, max), true);
    const d = drag.current;
    if (!d || d.collapsed) return;
    if (collapseBelow !== undefined && onCollapse && requested < collapseBelow) {
      d.collapsed = true;
      apply(d.startPreferred, true);   // reopening restores the size from before this drag
      onCollapse();
      return;
    }
    d.pending = clampSize(requested, min, max);
    apply(d.pending, false);
  };

  const sizedIndex = side === 'start' ? 0 : 1;
  const sized = children[sizedIndex];
  const fill = children[1 - sizedIndex];

  const sizedPaneEl = (
    <div
      key="pane"
      id={paneId}
      data-pane="sized"
      // transition-none: globals.css reduced-motion gives every element a 1 ms transition (default property `all`), which would
      // make the size trail one frame behind each drag/keyboard step.
      className={cn('flex min-h-0 min-w-0 shrink-0 flex-col overflow-hidden transition-none', sizedClassName)}
      style={horizontal ? { width: rendered } : { height: rendered }}
    >
      {sized}
    </div>
  );
  const handleEl = (
    <ResizeHandle
      key="handle"
      direction={direction}
      side={side}
      size={rendered}
      min={min}
      max={max}
      step={step}
      label={label}
      controls={paneId}
      onResizeStart={() => {
        drag.current = { startPreferred: preferred, pending: null, collapsed: false };
      }}
      onResize={onResize}
      onResizeEnd={() => {
        const d = drag.current;
        drag.current = null;
        if (d && !d.collapsed && d.pending !== null) apply(d.pending, true);
      }}
      onReset={() => apply(defaultSize, true)}   // the preference; rendering clamps it to the current range
    />
  );
  // The handle always sits between the panes.
  const sizedPane = present(sized) ? (side === 'start' ? [sizedPaneEl, handleEl] : [handleEl, sizedPaneEl]) : null;

  // Children keep their positions (sized pane slot, fill slot), so hiding the sized pane never remounts the fill pane.
  return (
    <div ref={rootRef} data-split={direction} className={cn('flex min-h-0 min-w-0', horizontal ? 'flex-row' : 'flex-col', className)}>
      {side === 'start' ? sizedPane : null}
      <div data-pane="fill" className={cn('flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden', fillClassName)}>
        {fill}
      </div>
      {side === 'end' ? sizedPane : null}
    </div>
  );
}

/** Container length along the split axis (0 until measured, or when not needed). */
function useContainerSize(ref: RefObject<HTMLElement | null>, horizontal: boolean, enabled: boolean): number {
  const [size, setSize] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!enabled || !el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const next = Math.round(horizontal ? r.width : r.height);
      setSize((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, horizontal, enabled]);
  return enabled ? size : 0;
}
