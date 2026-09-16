// Pure fitting of the Variant A frame (DESIGN §0 R2): [sidebar | main | right panel] in the window width, main >= MAIN_MIN_WIDTH.
// When space runs out the panes shrink to their minimums (right panel first), then the right panel hides, then the sidebar.
// Preferences (uiStore sidebarWidth / rightPanelWidth / *Open) are never changed here, so widening the window restores them.

import { MAIN_MIN_WIDTH, PANE_SIZES } from '../../state/uiStore';
import { HANDLE_PX } from './ResizablePanes';

export interface ShellLayoutInput {
  /** Width of the row that holds the panes (the window width). */
  width: number;
  /** Preferred sidebar width, or null when there is no sidebar or it is closed. */
  sidebar: number | null;
  /** Preferred right panel width, or null when there is none, it is closed, or auto-hidden. */
  right: number | null;
  mainMin?: number;
}

export interface ShellLayout {
  /** Rendered widths; null = not rendered. */
  sidebar: number | null;
  right: number | null;
  /** Largest width a drag or keyboard step may give each pane without squeezing main (or the other pane below its minimum). */
  sidebarMax: number;
  rightMax: number;
}

export function computeShellLayout({ width, sidebar, right, mainMin = MAIN_MIN_WIDTH }: ShellLayoutInput): ShellLayout {
  const S = PANE_SIZES.sidebar;
  const R = PANE_SIZES.rightPanel;
  const need = (s: number | null, r: number | null) => mainMin + (s === null ? 0 : s + HANDLE_PX) + (r === null ? 0 : r + HANDLE_PX);

  let fitted: { sidebar: number | null; right: number | null } = { sidebar: null, right: null };
  // Hide order: right panel first, then the sidebar.
  const candidates: [number | null, number | null][] = [[sidebar, right], [sidebar, null], [null, null]];
  for (const [s, r] of candidates) {
    const sMin = s === null ? null : Math.min(s, S.min);
    const rMin = r === null ? null : Math.min(r, R.min);
    if (need(sMin, rMin) > width && (s !== null || r !== null)) continue;
    let sw = s;
    let rw = r;
    let excess = need(sw, rw) - width;
    if (excess > 0 && rw !== null && rMin !== null) {
      const take = Math.min(excess, rw - rMin);
      rw -= take;
      excess -= take;
    }
    if (excess > 0 && sw !== null && sMin !== null) {
      const take = Math.min(excess, sw - sMin);
      sw -= take;
    }
    fitted = { sidebar: sw, right: rw };
    break;
  }

  const room = width - mainMin - HANDLE_PX;
  return {
    ...fitted,
    sidebarMax: Math.max(S.min, Math.min(S.max, room - (fitted.right === null ? 0 : R.min + HANDLE_PX))),
    rightMax: Math.max(R.min, Math.min(R.max, room - (fitted.sidebar === null ? 0 : fitted.sidebar + HANDLE_PX))),
  };
}
