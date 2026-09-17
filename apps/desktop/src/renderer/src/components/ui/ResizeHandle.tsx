// Pane resize handle (DESIGN §0 R2): a 1 px border line with a 6 px invisible hit area, col-/row-resize cursor, `primary` at 40 %
// on hover or drag, double-click to reset, and keyboard resizing (focusable separator, arrows ±10 px, Home/End).
// It only reports requested sizes; the owner (layout/ResizablePanes SplitPane) clamps, collapses and persists.

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { cn } from '../../lib/cn';

export type ResizeSource = 'drag' | 'keyboard';

export interface ResizeHandleProps {
  /** Split direction: `horizontal` = panes side by side (vertical line, col-resize); `vertical` = stacked (row-resize). */
  direction: 'horizontal' | 'vertical';
  /** Which pane this handle sizes: `start` grows when dragged right/down, `end` grows when dragged left/up. */
  side: 'start' | 'end';
  /** Current (rendered) size of the sized pane, px. */
  size: number;
  /** Range announced to assistive tech and used by Home/End. */
  min: number;
  max: number;
  /**
   * A requested size. Drags report the raw pointer-derived value (not clamped, so the owner can collapse below a threshold),
   * at most once per animation frame; keyboard steps report `size ± step` (Home/End: min/max).
   */
  onResize(size: number, source: ResizeSource): void;
  onResizeStart?(): void;
  /** Pointer released (or the drag was cancelled); the owner persists here. */
  onResizeEnd?(): void;
  /** Double-click: back to the default size. */
  onReset?(): void;
  /** Arrow-key step, px. Default 10. */
  step?: number;
  /** Accessible name, e.g. "Resize sidebar". */
  label: string;
  /** id of the sized pane (aria-controls). */
  controls?: string;
  className?: string;
}

export function ResizeHandle({
  direction, side, size, min, max, onResize, onResizeStart, onResizeEnd, onReset, step = 10, label, controls, className,
}: ResizeHandleProps) {
  const horizontal = direction === 'horizontal';
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ pointerId: number; origin: number; startSize: number; latest: number; frame: number | null; scheduled: boolean; stop(): void } | null>(null);

  // Latest callbacks for the window listeners of a drag in progress.
  const cb = useRef({ onResize, onResizeEnd });
  cb.current = { onResize, onResizeEnd };

  const endDrag = useCallback((notify: boolean) => {
    const d = drag.current;
    if (!d) return;
    d.stop();   // cancels a pending frame (reads drag.current), then detaches
    drag.current = null;
    setDragging(false);
    if (notify) cb.current.onResizeEnd?.();
  }, []);

  // Unmounting mid-drag (e.g. the pane collapsed) must restore the cursor and text selection.
  useEffect(() => () => endDrag(false), [endDrag]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || drag.current) return;
    e.preventDefault();   // no text selection, keep focus where it was
    const el = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      el.setPointerCapture?.(pointerId);
    } catch {
      /* synthetic pointers (tests) cannot be captured; window listeners still see the moves */
    }
    const body = document.body;
    const prev = { cursor: body.style.cursor, userSelect: body.style.userSelect, webkitUserSelect: body.style.getPropertyValue('-webkit-user-select') };
    body.style.cursor = horizontal ? 'col-resize' : 'row-resize';
    body.style.userSelect = 'none';
    body.style.setProperty('-webkit-user-select', 'none');

    const flush = () => {
      const d = drag.current;
      if (!d || !d.scheduled) return;
      d.scheduled = false;
      d.frame = null;
      cb.current.onResize(d.latest, 'drag');
    };
    const onMove = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d || ev.pointerId !== d.pointerId) return;
      const pos = horizontal ? ev.clientX : ev.clientY;
      const delta = pos - d.origin;
      d.latest = side === 'start' ? d.startSize + delta : d.startSize - delta;
      if (d.scheduled) return;   // one update per animation frame
      d.scheduled = true;
      if (typeof window.requestAnimationFrame !== 'function') return flush();
      const frame = window.requestAnimationFrame(flush);
      if (d.scheduled) d.frame = frame;
    };
    const onUp = () => {
      const d = drag.current;
      if (d?.scheduled) {
        if (d.frame !== null) window.cancelAnimationFrame?.(d.frame);
        flush();   // apply the last position before ending
      }
      endDrag(true);
    };
    const stop = () => {
      const d = drag.current;
      if (d?.scheduled && d.frame !== null) window.cancelAnimationFrame?.(d.frame);
      if (d) d.scheduled = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onUp);
      try {
        if (el.hasPointerCapture?.(pointerId)) el.releasePointerCapture(pointerId);
      } catch {
        /* already released */
      }
      body.style.cursor = prev.cursor;
      body.style.userSelect = prev.userSelect;
      body.style.setProperty('-webkit-user-select', prev.webkitUserSelect);
    };

    drag.current = { pointerId, origin: horizontal ? e.clientX : e.clientY, startSize: size, latest: size, frame: null, scheduled: false, stop };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onUp);
    setDragging(true);
    onResizeStart?.();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The line moves with the arrow; for an `end` pane moving the line left/up makes it larger.
    const grow = side === 'start' ? 1 : -1;
    let next: number | undefined;
    switch (e.key) {
      case horizontal ? 'ArrowRight' : 'ArrowDown': next = size + step * grow; break;
      case horizontal ? 'ArrowLeft' : 'ArrowUp': next = size - step * grow; break;
      case 'Home': next = min; break;
      case 'End': next = max; break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
    onResize(next, 'keyboard');
  };

  const finite = (v: number) => (Number.isFinite(v) ? Math.round(v) : undefined);

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-controls={controls}
      aria-orientation={horizontal ? 'vertical' : 'horizontal'}
      aria-valuenow={Math.round(size)}
      aria-valuemin={finite(min)}
      aria-valuemax={finite(max)}
      data-dragging={dragging || undefined}
      data-direction={direction}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={onReset ? () => onReset() : undefined}
      className={cn(
        // The ::before is the 6 px hit area centred on the 1 px line.
        'relative z-10 shrink-0 touch-none bg-border outline-none transition-colors duration-150 ease-out before:absolute',
        horizontal
          ? 'w-px cursor-col-resize self-stretch before:inset-y-0 before:-left-[2.5px] before:w-[6px]'
          : 'h-px cursor-row-resize before:inset-x-0 before:-top-[2.5px] before:h-[6px]',
        'hover:bg-primary/40 data-[dragging]:bg-primary/40',
        'focus-visible:bg-primary/60 focus-visible:before:bg-primary/15',
        className,
      )}
    />
  );
}
