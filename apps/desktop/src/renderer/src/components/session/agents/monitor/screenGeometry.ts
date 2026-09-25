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
