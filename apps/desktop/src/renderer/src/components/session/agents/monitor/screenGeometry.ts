// The desk screen's geometry (DESIGN §6.1 "Monitor screens": the close-up's stage is "the desk texture's geometry"). The Office's
// canvas painter (office/screens/drawScreen.ts) and the close-up's crisp DOM overlay (MonitorScreen's `stage` size inside
// OfficeCloseup's StageMonitor) both lay out from these numbers, so the texture and the overlay that cross-fades over it show the
// same rows: one row count, not one per painter. Pure constants: no DOM, no three (the Graph's bundle imports this too).

/** The canvas the Screen mesh's texture is painted on (manifest.json `desk.screen.canvas`), and the DOM overlay's own box. */
export const SCREEN_W = 1024;
export const SCREEN_H = 640;
/** The title bar (monogram, name, state, path or command). */
export const SCREEN_BAR_H = 64;
/** The footer bar ("Edit schedule.ts · +6 −3", "$ npm test · running 0:12", the clock). */
export const SCREEN_FOOT_H = 44;
/** One mono row: 20 px text on a 28 px pitch. */
export const SCREEN_ROW_H = 28;
/** The gap between the title bar and the first row (the DOM overlay's `pt-3`). */
export const SCREEN_ROWS_GAP = 12;
/**
 * Rows that fit between the bars: 18. The 16 px is the 12 px gap above the first row and 4 px kept clear above the footer. The
 * canvas paints this many and the DOM overlay asks screenLines for this many, so a long command output shows the same tail, and
 * its last line (a test result) on both.
 */
export const SCREEN_ROWS = Math.floor((SCREEN_H - SCREEN_BAR_H - SCREEN_FOOT_H - 16) / SCREEN_ROW_H);

// ---- the web monitor (a WebFetch): a mini browser frame under the title bar (DESIGN §6.1 "Monitor screens") --------------------
// The texture (drawScreen's drawWeb) and the close-up's stage WebScreen both lay out from these, with inline styles, not literals.

/** The browser chrome under the title bar: traffic lights and the address pill. */
export const WEB_CHROME_H = 48;
/** The loading bar over the page's top edge while MuxCode loads its picture. */
export const WEB_LOAD_BAR_H = 4;
/** The page: everything between the chrome and the footer (484). */
export const WEB_PAGE_H = SCREEN_H - SCREEN_BAR_H - SCREEN_FOOT_H - WEB_CHROME_H;
/** "What Claude found" over the page's lower part: the page keeps 308 px above it. */
export const WEB_SHEET_H = 176;
/** Body lines in the sheet, at 20 px text on a 28 px pitch. */
export const WEB_SHEET_LINES = 4;
/** The sheet's and the notice's inset. */
export const WEB_INSET = 24;
/** One line of the sheet and the notice (20 px sans on a 28 px pitch, as the rows). */
export const WEB_LINE_H = 28;
/** With no picture, the sheet is taller (the placard above it needs less room than a page): its title and five body lines. */
export const WEB_BARE_SHEET_H = 200;
export const WEB_BARE_SHEET_LINES = 5;

// ---- the placard: a monitor with nothing of the file or page to show says why, in the middle of its screen ----------------------
// A web fetch without MuxCode's picture (loading, blocked, failed, off) and a Read whose lines are hidden (a secrets file, outside the
// project, binary) are not a black screen with one line: an icon on a disc, a title (the host; the reason), a line under it (the
// notice; the range) and a one-line detail, centred in the room they have. placardLayout is the one layout the texture and the
// close-up's DOM both use.

/** The icon's disc (its icon: PLACARD_ICON_SIZE px). */
export const PLACARD_DISC = 96;
export const PLACARD_ICON_SIZE = 46;
/** The gap under the disc. */
export const PLACARD_GAP = 20;
/** The title: sans 600 30 px (a path: mono 24 px). */
export const PLACARD_TITLE_H = 42;
/** The line under it: sans 22 px (the notice), or mono 20 px (a read's range). */
export const PLACARD_TEXT_H = 34;
/** The detail: sans 19 px, one line. */
export const PLACARD_DETAIL_H = 30;
/** A read's place in its file, under the placard: a 10 px meter this far below the detail. */
export const PLACARD_METER_GAP = 16;
export const PLACARD_METER_H = 10;
export const PLACARD_METER_W = 360;

/**
 * A hidden read on the desk: its editor tab on the first row, then the placard in the room below it down to 8 px above the footer.
 * From the top of the rows' area (the texture's SCREEN_BAR_H; the overlay's MonitorScreen body).
 */
export const READ_PLACARD_TOP = SCREEN_ROWS_GAP + SCREEN_ROW_H;
export const READ_PLACARD_H = SCREEN_H - SCREEN_BAR_H - SCREEN_FOOT_H - READ_PLACARD_TOP - 8;

export interface PlacardLayout {
  /** The disc's centre. */
  discCy: number;
  /** Each line's box top (its text is vertically centred in it). Absent lines take no room. */
  titleTop: number;
  textTop?: number;
  detailTop?: number;
  meterTop?: number;
}

/** The placard's boxes, from `top`, centred in `height` px: the disc, the title, and (when present) the text, detail and meter. */
export function placardLayout(top: number, height: number, o: { text: boolean; detail: boolean; meter?: boolean }): PlacardLayout {
  const total = PLACARD_DISC + PLACARD_GAP + PLACARD_TITLE_H + (o.text ? PLACARD_TEXT_H : 0) + (o.detail ? PLACARD_DETAIL_H : 0)
    + (o.meter ? PLACARD_METER_GAP + PLACARD_METER_H : 0);
  let y = top + Math.max(0, Math.round((height - total) / 2));
  const out: PlacardLayout = { discCy: y + PLACARD_DISC / 2, titleTop: 0 };
  y += PLACARD_DISC + PLACARD_GAP;
  out.titleTop = y;
  y += PLACARD_TITLE_H;
  if (o.text) {
    out.textTop = y;
    y += PLACARD_TEXT_H;
  }
  if (o.detail) {
    out.detailTop = y;
    y += PLACARD_DETAIL_H;
  }
  if (o.meter) out.meterTop = y + PLACARD_METER_GAP;
  return out;
}
/** The address pill: from x 100 to SCREEN_W − 24, 32 px tall, mono 18. The dots: r 7 at x 28 / 50 / 72. */
export const WEB_PILL_X = 100;
export const WEB_PILL_H = 32;
export const WEB_DOT_R = 7;
export const WEB_DOT_XS = [28, 50, 72] as const;
