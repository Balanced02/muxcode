// The tablet layout's arithmetic (DESIGN §6.17 "On a tablet"): one breakpoint, and the widths everything wide is measured against.
//
// Pure TypeScript, no React Native: each number here is a decision, and tests/layout.test.ts pins it to the real windows it was
// chosen for. The hooks that read the live window sit beside it (hooks.ts).
//
// **One breakpoint, on the window, never on the device.** An iPad is not always wide: in Split View beside another app it can be a
// 320 pt sliver, and under Stage Manager or iPadOS's resizable windows it is any size the owner drags it to. So the question is
// never "is this an iPad" (`Platform.isPad`) but "how wide is the window this app has right now", asked again on every resize,
// and there are exactly two answers:
//   - **compact**: the phone's own layout, unchanged. A bottom tab bar, a session pushed over the list, sheets from the bottom.
//     Every phone, and an iPad window narrower than 700 pt (Slide Over, a Split View third or half on most iPads).
//   - **regular**: the tablet's. A rail down the left instead of the tab bar, the sessions list beside the open session, the
//     Inbox's queue beside its card, sheets centred as cards, and long text held to a readable measure. Every iPad full screen in
//     either orientation (the narrowest, iPad mini in portrait, is 744 pt) and the wider Split View and Stage Manager windows.
//
// 700 rather than UIKit's own size class because the split is what has to fit: a 300 pt list beside a 330 pt session is the
// tightest that still reads, and below 700 that is what it would come to. A window either side of it gets a whole layout, never
// half of one.

export type WindowClass = 'compact' | 'regular';

/** The narrowest window that gets the tablet layout (points). */
export const REGULAR_MIN_WIDTH = 700;

export function windowClass(width: number): WindowClass {
  return width >= REGULAR_MIN_WIDTH ? 'regular' : 'compact';
}

/** The rail that replaces the tab bar: a 56 pt item (an 18 pt glyph over its 10.5 pt word) with 8 either side. */
export const RAIL_WIDTH = 72;

/**
 * A list beside a detail: the sessions beside the open session, the Inbox's queue beside its card. A third of the room, held
 * between 300 (a 64 pt session row keeps its title, its branch and its badge) and 380 (wider only spreads a row that has nothing
 * more to say, and takes it from the transcript). `contentWidth` is the window less the rail.
 */
export const LIST_PANE_MIN = 300;
export const LIST_PANE_MAX = 380;

export function listPaneWidth(contentWidth: number): number {
  return Math.round(Math.min(LIST_PANE_MAX, Math.max(LIST_PANE_MIN, contentWidth * 0.36)));
}

/**
 * The longest line a transcript runs to: the desktop's own conversation measure (DESIGN §5, "max text width ~760"). A phone never
 * reaches it; a 13-inch iPad in landscape would otherwise set a reply 1,300 points wide.
 */
export const READABLE_WIDTH = 760;

/**
 * The horizontal padding that centres a column of at most `measure` points in `width`, and never less than the screen's own
 * `gutter`. On a phone it is the gutter, exactly as before; on a wide pane the column stays put and the air goes either side.
 * Applied as padding rather than a narrower view, so a full-width band (the composer's footer, its hairline) still runs edge to
 * edge while what is on it lines up with the transcript above.
 */
export function readableGutter(width: number, gutter: number, measure: number = READABLE_WIDTH): number {
  return Math.max(gutter, Math.floor((width - measure) / 2));
}

/** A page that is a column of cards or rows (Settings, Archived sessions, the Inbox's deck, the handoff screen). */
export const COLUMN_WIDTH = 640;
/** A page that is one centred composition (pairing). */
export const NARROW_COLUMN_WIDTH = 520;
/** A sheet, once it is a centred card rather than a drawer from the bottom edge. */
export const SHEET_MAX_WIDTH = 520;

/**
 * The Agents wall's tiles. Two across on every phone, as the canvas draws them; more as the room grows, never narrower than 220 pt
 * (a mini monitor's 9.5 pt mono line still shows a diff row's change) and never more than four (a fifth tile on a 13-inch iPad
 * would buy a column at the cost of every tile's line).
 */
export const TILE_GAP = 8;
export const TILE_MIN = 220;
export const WALL_MAX_COLUMNS = 4;

export function wallColumns(available: number): number {
  const fits = Math.floor((available + TILE_GAP) / (TILE_MIN + TILE_GAP));
  return Math.min(WALL_MAX_COLUMNS, Math.max(2, fits));
}

/** One tile's width for `columns` across `available` points, `TILE_GAP` between them. */
export function tileWidth(available: number, columns: number): number {
  return Math.floor((available - TILE_GAP * (columns - 1)) / columns);
}
