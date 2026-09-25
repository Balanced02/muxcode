// Roving focus over the Graph (DESIGN §6.1 "Agents view styles"; DESIGN §7 keyboard): one Tab stop for the whole graph, then the
// arrows. Up/Down move within a column; Left/Right jump to the item nearest in height in the next column that has items (the lead
// is column −1); Home/End go to the first and last item. Enter and Space are the focused button's own (open the monitor, toggle a
// stack). No ⌘[ / ⌘] (⌘[ is Back) and no ⌘↵ (interrupt-and-send): plain arrows only, and only inside the graph.
// The zoom keys (zoomKey) are the viewport's: + or = in, - out, 0 Fit, unmodified only, because ⌘+ / ⌘− / ⌘0 are the app's text size.

import { useCallback, useEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import type { NavItem } from './graphLayout';

export interface GraphKeyboard {
  activeId: string | undefined;
  tabIndexFor(id: string): number;
  onKeyDown(e: KeyboardEvent<HTMLElement>): void;
  onFocus(e: FocusEvent<HTMLElement>): void;
  /** Put focus on an item (e.g. back on the card that opened the panel). */
  focusItem(id: string): void;
  containerRef: (el: HTMLElement | null) => void;
}

const centerY = (it: NavItem) => it.rect.y + it.rect.h / 2;

export function nextNavItem(items: readonly NavItem[], currentId: string, key: string): NavItem | undefined {
  const cur = items.find((i) => i.id === currentId);
  if (!cur) return items[0];
  const inCol = items.filter((i) => i.col === cur.col);
  const idx = inCol.indexOf(cur);
  switch (key) {
    case 'ArrowUp':
      return inCol[idx - 1];
    case 'ArrowDown':
      return inCol[idx + 1];
    case 'Home':
      return items[0];
    case 'End':
      return items[items.length - 1];
    case 'ArrowLeft':
    case 'ArrowRight': {
      const dir = key === 'ArrowRight' ? 1 : -1;
      const cols = [...new Set(items.map((i) => i.col))].sort((a, b) => a - b);
      const target = dir > 0 ? cols.find((c) => c > cur.col) : [...cols].reverse().find((c) => c < cur.col);
      if (target === undefined) return undefined;
      const y = centerY(cur);
      let best: NavItem | undefined;
      for (const it of items) {
        if (it.col !== target) continue;
        if (!best || Math.abs(centerY(it) - y) < Math.abs(centerY(best) - y)) best = it;
      }
      return best;
    }
    default:
      return undefined;
  }
}

export type ZoomKey = 'in' | 'out' | 'fit';

/** Where a typed + or 0 is text, not a command: never taken from these. */
const TEXT_ENTRY = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="searchbox"]';

/**
 * The graph's zoom keys, while focus is inside it: + or = zoom in, - zooms out, 0 fits. Unmodified only (Shift is how + is typed on
 * most layouts), so ⌘+ / ⌘− / ⌘0 stay the app's text size (DESIGN §7), and never from a text field or a key something already took.
 */
export function zoomKey(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; defaultPrevented?: boolean; target: EventTarget | null }): ZoomKey | undefined {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return undefined;
  if (typeof Element !== 'undefined' && e.target instanceof Element && e.target.closest(TEXT_ENTRY)) return undefined;
  switch (e.key) {
    case '+':
    case '=':
      return 'in';
    case '-':
      return 'out';
    case '0':
      return 'fit';
    default:
      return undefined;
  }
}

export function useGraphKeyboard(items: readonly NavItem[], onFocusItem?: (item: NavItem) => void): GraphKeyboard {
  const [active, setActive] = useState<string | undefined>(items[0]?.id);
  const container = useRef<HTMLElement | null>(null);
  const activeId = active && items.some((i) => i.id === active) ? active : items[0]?.id;

  // When the focused item disappears (a stack folded, an agent left the scope), the stop moves to the first item.
  useEffect(() => {
    if (active !== activeId) setActive(activeId);
  }, [active, activeId]);

  const focusItem = useCallback((id: string) => {
    const el = [...(container.current?.querySelectorAll<HTMLElement>('[data-nav-id]') ?? [])].find((e) => e.dataset.navId === id);
    if (!el) return;
    setActive(id);
    el.focus({ preventScroll: true });
  }, []);

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const from = (e.target as HTMLElement).closest<HTMLElement>('[data-nav-id]')?.dataset.navId;
      if (!from) return;
      const next = nextNavItem(items, from, e.key);
      if (!next) {
        if (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End') e.preventDefault();
        return;
      }
      e.preventDefault();
      focusItem(next.id);
    },
    [items, focusItem],
  );

  const onFocus = useCallback(
    (e: FocusEvent<HTMLElement>) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('[data-nav-id]')?.dataset.navId;
      if (!id) return;
      setActive(id);
      const item = items.find((i) => i.id === id);
      if (item) onFocusItem?.(item);
    },
    [items, onFocusItem],
  );

  return {
    activeId,
    tabIndexFor: (id) => (id === activeId ? 0 : -1),
    onKeyDown,
    onFocus,
    focusItem,
    containerRef: (el) => {
      container.current = el;
    },
  };
}
