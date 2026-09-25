// A desk's monitor in the Night shift office, painted onto the 1024 × 640 canvas that becomes the Screen mesh's texture (DESIGN §6.1
// "Agents view styles"; manifest.json `desk.screen.canvas`). It paints the rows screenLines() gives for the node's ScreenModel — the
// same rows as the Graph's card monitor and the close-up's DOM monitor — so the three can never disagree about what an agent is
// doing. Nothing is invented to fill the screen: a Read shows the lines main read from disk (§5.8f), or its path and range; a web
// fetch the frame screenLines.webFrame describes, with MuxCode's own picture of the page once it has loaded.
//
// Layout: a 64 px title bar (monogram badge, name, state dot and label, and the path or command on the right), 28 px mono rows, and
// a 44 px bottom bar with the call's footer ("Edit schedule.ts · +6 −3 · hunk 2 of 2", "$ npm test · running 0:12") and, while the
// agent runs, its elapsed clock. States without a call (queued, thinking, done, failed…) are a centred mark over a line or two.
//
// Colours come from the stage's dark --mux-* tokens (read once from the `.mux-stage` element, with constant fallbacks — the xterm
// theme precedent), so the screens match the DOM around them in either app theme. Pure canvas 2D: no three, no React.

import type { AgentNode, NodeTone, ScreenModel } from '@shared/agents/viewModel';
import {
  PLACARD_DETAIL_H, PLACARD_DISC, PLACARD_ICON_SIZE, PLACARD_METER_H, PLACARD_METER_W, PLACARD_TEXT_H, PLACARD_TITLE_H, READ_PLACARD_H, READ_PLACARD_TOP,
  SCREEN_BAR_H as BAR_H, SCREEN_FOOT_H as FOOT_H, SCREEN_H, SCREEN_ROW_H as ROW_H, SCREEN_ROWS, SCREEN_ROWS_GAP, SCREEN_W,
  WEB_BARE_SHEET_H, WEB_BARE_SHEET_LINES, WEB_CHROME_H, WEB_DOT_R, WEB_DOT_XS, WEB_INSET, WEB_LINE_H, WEB_LOAD_BAR_H, WEB_PAGE_H, WEB_PILL_H,
  WEB_PILL_X, WEB_SHEET_H, WEB_SHEET_LINES, placardLayout,
} from '../../monitor/screenGeometry';
import {
  readHiddenPlacard, readMeterOf, readRangeText, screenLines, WEB_PICTURE_FAILED_NOTICE, webFrame, type PlacardIcon, type ScreenLines,
  type ScreenRow, type WebFrame,
} from '../../monitor/screenLines';
import { tagClock } from '../officeModel';

// The geometry is shared with the close-up's DOM overlay (monitor/screenGeometry.ts), so both show the same SCREEN_ROWS rows.
export { SCREEN_H, SCREEN_ROWS, SCREEN_W };
const ROWS_TOP = BAR_H + SCREEN_ROWS_GAP;

const MONO = "'Geist Mono Variable', ui-monospace, Menlo, monospace";
const SANS = "'Geist Variable', -apple-system, 'Helvetica Neue', sans-serif";

export interface ScreenPalette {
  terminal: string;
  inset: string;
  border: string;
  surface3: string;
  text: string;
  text2: string;
  text3: string;
  text4: string;
  primary: string;
  primaryText: string;
  success: string;
  successText: string;
  warning: string;
  warningText: string;
  error: string;
  errorText: string;
  diffAdd: string;
  diffAddText: string;
  diffDel: string;
  diffDelText: string;
  diffContext: string;
  diffGutter: string;
}

/** The dark theme's values (globals.css `:root, .mux-stage`), used when a token cannot be read. */
export const FALLBACK_PALETTE: ScreenPalette = {
  terminal: '#101216', inset: '#191b20', border: '#42444a', surface3: '#2b2e33',
  text: '#e3e3e2', text2: '#afb1b6', text3: '#95989e', text4: '#7b7e84',
  primary: '#d97757', primaryText: '#e09878', success: '#4e9f72', successText: '#7fc79b',
  warning: '#c99a45', warningText: '#d8b26a', error: '#d65c5c', errorText: '#e38c8c',
  diffAdd: '#16301f', diffAddText: '#8fd4ac', diffDel: '#2c1519', diffDelText: '#d99a9a', diffContext: '#9a9da3', diffGutter: '#7b7e84',
};

const TOKENS: Record<keyof ScreenPalette, string> = {
  terminal: '--mux-terminal', inset: '--mux-inset', border: '--mux-border-soft', surface3: '--mux-surface-3',
  text: '--mux-text', text2: '--mux-text-2', text3: '--mux-text-3', text4: '--mux-text-4',
  primary: '--mux-primary', primaryText: '--mux-primary-text', success: '--mux-success', successText: '--mux-success-text',
  warning: '--mux-warning', warningText: '--mux-warning-text', error: '--mux-error', errorText: '--mux-error-text',
  diffAdd: '--mux-diff-add', diffAddText: '--mux-diff-add-text', diffDel: '--mux-diff-del', diffDelText: '--mux-diff-del-text',
  diffContext: '--mux-diff-context', diffGutter: '--mux-diff-gutter',
};

/** The stage's tokens (`.mux-stage` re-declares the dark set, so this is dark in the light theme too). */
export function readScreenPalette(el: Element | null | undefined): ScreenPalette {
  if (!el || typeof getComputedStyle !== 'function') return FALLBACK_PALETTE;
  const cs = getComputedStyle(el);
  const out = { ...FALLBACK_PALETTE };
  for (const k of Object.keys(TOKENS) as (keyof ScreenPalette)[]) {
    const v = cs.getPropertyValue(TOKENS[k]).trim();
    if (v) out[k] = v;
  }
  return out;
}

const toneDot = (p: ScreenPalette, tone: NodeTone) =>
  tone === 'active' ? p.primary : tone === 'warning' ? p.warning : tone === 'success' ? p.success : tone === 'error' ? p.error : tone === 'queued' ? p.text3 : p.text4;
const toneText = (p: ScreenPalette, tone: NodeTone) =>
  tone === 'active' ? p.primaryText : tone === 'warning' ? p.warningText : tone === 'success' ? p.successText : tone === 'error' ? p.errorText : p.text3;

/** `#rrggbb` → [r, g, b]; anything else → undefined. */
function rgb(hex: string): [number, number, number] | undefined {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return undefined;
  const v = parseInt(m[1]!, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/** `a` mixed `t` of the way toward `b` (hex in, css out). */
function mix(a: string, b: string, t: number): string {
  const x = rgb(a);
  const y = rgb(b);
  if (!x || !y) return a;
  const c = x.map((v, i) => Math.round(v + (y[i]! - v) * t));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

/** Shortens `text` with an ellipsis until it fits `max` px; `fromStart` keeps the end (a path's file name). */
function fit(ctx: CanvasRenderingContext2D, text: string, max: number, fromStart = false): string {
  if (max <= 0) return '';
  if (ctx.measureText(text).width <= max) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const s = fromStart ? `…${text.slice(text.length - mid)}` : `${text.slice(0, mid)}…`;
    if (ctx.measureText(s).width <= max) lo = mid;
    else hi = mid - 1;
  }
  return fromStart ? `…${text.slice(text.length - lo)}` : `${text.slice(0, lo)}…`;
}

/** Word-wraps `text` into at most `maxLines` lines of `max` px (the last one ellipsized). */
function wrap(ctx: CanvasRenderingContext2D, text: string, max: number, maxLines: number): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const out: string[] = [];
  let line = '';
  for (let i = 0; i < words.length; i++) {
    const next = line ? `${line} ${words[i]}` : words[i]!;
    if (ctx.measureText(next).width <= max || !line) {
      line = next;
      continue;
    }
    out.push(line);
    line = words[i]!;
    if (out.length === maxLines - 1) {
      line = words.slice(i).join(' ');
      break;
    }
  }
  if (line) out.push(fit(ctx, line, max));
  return out.slice(0, maxLines);
}

/** Where a web screen's page picture stands in the renderer (lib/snapshotImages): it is drawn only once `ready`. */
export type ScreenImageStatus = 'none' | 'loading' | 'ready' | 'error';
export interface ScreenImage {
  status: ScreenImageStatus;
  image?: CanvasImageSource & { naturalWidth: number; naturalHeight: number };
}

/**
 * What the screen shows, as a string: a repaint (and a texture upload) happens only when this changes. A web screen's frame and its
 * picture's status are in it, so the texture repaints when the picture arrives (or fails).
 */
export function screenSignature(node: AgentNode, now: number, imageStatus: ScreenImageStatus = 'none'): string {
  const lines = screenLines(node.screen, SCREEN_ROWS, now);
  const clock = node.live && node.counters.elapsedMs != null ? tagClock(node.counters.elapsedMs) : '';
  const web = node.screen.kind === 'web' ? webFrame(node.screen) : null;
  return JSON.stringify([node.name, node.monogram, node.color, node.stateLabel, node.tone, lines, clock, readMeter(node.screen), web, imageStatus]);
}

/** A read's place in its file, for a read WITHOUT its lines (with them, the editor rows say where it is). */
function readMeter(s: ScreenModel): [number, number] | undefined {
  if (s.kind !== 'read' || s.content?.state === 'lines') return undefined;
  return readMeterOf(s);
}

const STATUS_KINDS: ReadonlySet<ScreenModel['kind']> = new Set(['queued', 'starting', 'thinking', 'quiet', 'paused', 'wrapping', 'done', 'failed', 'halted']);
const TITLED_KINDS: ReadonlySet<ScreenModel['kind']> = new Set(['edit', 'bash', 'read', 'search', 'tool', 'web', 'websearch']);

function rowColor(p: ScreenPalette, r: ScreenRow): string {
  if (r.tone === 'success') return p.successText;
  if (r.tone === 'error') return p.errorText;
  switch (r.kind) {
    case 'add': return p.diffAddText;
    case 'del': return p.diffDelText;
    case 'ctx': return p.diffContext;
    case 'hunk': return p.text4;
    case 'cmd': return p.text;
    case 'err': return p.errorText;
    case 'meta': return p.text3;
    case 'tab':
    case 'query':
    case 'file': return p.text;
    case 'result': return p.primaryText;
    case 'url': return p.text3;
    default: return p.text2;
  }
}

/** A rounded rectangle's path (no ctx.roundRect: the unit tests' recording context has none, and it is newer than we need). */
function roundedPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, bottom = true): void {
  const rr = Math.min(r, h / 2, w / 2);
  ctx.beginPath();
  ctx.moveTo(x, y + h - (bottom ? rr : 0));
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - (bottom ? rr : 0));
  if (bottom) {
    ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
    ctx.lineTo(x + rr, y + h);
    ctx.arcTo(x, y + h, x, y + h - rr, rr);
    ctx.closePath();
  }
}

/** A secondary text on a row's right (a glob and path, a domain), right-aligned at `right`; returns where it starts. */
function drawNote(ctx: CanvasRenderingContext2D, note: string | undefined, right: number, base: number, p: ScreenPalette, maxW: number): number {
  if (!note) return right;
  ctx.font = `18px ${MONO}`;
  const t = fit(ctx, note, maxW);
  const w = ctx.measureText(t).width;
  ctx.fillStyle = p.text3;
  ctx.textAlign = 'right';
  ctx.fillText(t, right, base);
  ctx.textAlign = 'left';
  return right - w;
}

function drawTitleBar(ctx: CanvasRenderingContext2D, node: AgentNode, lines: ScreenLines, p: ScreenPalette): void {
  ctx.fillStyle = p.inset;
  ctx.fillRect(0, 0, SCREEN_W, BAR_H);
  ctx.fillStyle = p.border;
  ctx.fillRect(0, BAR_H - 2, SCREEN_W, 2);
  // Monogram badge: a circle in the agent's colour (agents are circles, accounts are squares).
  const cx = 44;
  const cy = BAR_H / 2;
  ctx.beginPath();
  ctx.arc(cx, cy, 19, 0, Math.PI * 2);
  ctx.fillStyle = mix(p.inset, node.color, 0.28);
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = mix(p.inset, node.color, 0.75);
  ctx.stroke();
  ctx.fillStyle = mix(node.color, '#ffffff', 0.55);
  ctx.font = `700 17px ${SANS}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(node.monogram, cx, cy + 1);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  // Name, then the state dot and label.
  const title = TITLED_KINDS.has(node.screen.kind) ? lines.bar.title : '';
  const right = SCREEN_W - 24;
  ctx.font = `18px ${MONO}`;
  const titleW = title ? Math.min(ctx.measureText(title).width, 400) : 0;
  ctx.font = `600 24px ${SANS}`;
  const nameMax = right - (titleW ? titleW + 32 : 0) - 76 - 200;
  const name = fit(ctx, node.name, Math.max(120, nameMax));
  ctx.fillStyle = p.text;
  ctx.fillText(name, 76, 41);
  let x = 76 + ctx.measureText(name).width + 18;
  ctx.beginPath();
  ctx.arc(x + 6, 33, 6, 0, Math.PI * 2);
  if (node.tone === 'queued') {
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = p.text3;
    ctx.stroke();
    ctx.setLineDash([]);
  } else {
    ctx.fillStyle = toneDot(p, node.tone);
    ctx.fill();
  }
  x += 20;
  ctx.font = `500 20px ${SANS}`;
  ctx.fillStyle = toneText(p, node.tone);
  ctx.fillText(fit(ctx, node.stateLabel, 220), x, 40);

  if (title) {
    ctx.font = `18px ${MONO}`;
    ctx.fillStyle = p.text3;
    ctx.textAlign = 'right';
    ctx.fillText(fit(ctx, title, titleW, true), right, 40);
    ctx.textAlign = 'left';
  }
}

function drawFooter(ctx: CanvasRenderingContext2D, node: AgentNode, lines: ScreenLines, p: ScreenPalette): void {
  const y = SCREEN_H - FOOT_H;
  ctx.fillStyle = p.inset;
  ctx.fillRect(0, y, SCREEN_W, FOOT_H);
  ctx.fillStyle = p.border;
  ctx.fillRect(0, y, SCREEN_W, 2);
  ctx.font = `18px ${MONO}`;
  const clock = node.live && node.counters.elapsedMs != null ? tagClock(node.counters.elapsedMs) : '';
  if (clock) {
    ctx.fillStyle = p.text3;
    ctx.textAlign = 'right';
    ctx.fillText(clock, SCREEN_W - 24, y + 29);
    ctx.textAlign = 'left';
  }
  if (lines.footer) {
    ctx.fillStyle = p.text3;
    ctx.fillText(fit(ctx, lines.footer, SCREEN_W - 48 - (clock ? 120 : 0)), 24, y + 29);
  }
}

/** The centred mark for a state without a call on screen. */
function drawMark(ctx: CanvasRenderingContext2D, kind: ScreenModel['kind'], cx: number, cy: number, p: ScreenPalette, color: string): void {
  const r = 50;
  ctx.lineWidth = 9;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  switch (kind) {
    case 'done':
    case 'wrapping':
      ctx.strokeStyle = p.success;
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 22, cy + 2);
      ctx.lineTo(cx - 6, cy + 18);
      ctx.lineTo(cx + 24, cy - 16);
      ctx.stroke();
      break;
    case 'failed':
      ctx.strokeStyle = p.error;
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 18, cy - 18);
      ctx.lineTo(cx + 18, cy + 18);
      ctx.moveTo(cx + 18, cy - 18);
      ctx.lineTo(cx - 18, cy + 18);
      ctx.stroke();
      break;
    case 'queued':
      ctx.strokeStyle = color;
      ctx.setLineDash([14, 14]);
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      break;
    case 'starting':
      ctx.strokeStyle = p.surface3;
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.arc(cx, cy, r, -Math.PI / 2, Math.PI / 3);
      ctx.stroke();
      break;
    case 'thinking':
      ctx.strokeStyle = p.surface3;
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = p.primary;
      for (const dx of [-20, 0, 20]) {
        ctx.beginPath();
        ctx.arc(cx + dx, cy, 6, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    case 'quiet':
    case 'paused':
      ctx.strokeStyle = p.warning;
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 11, cy - 18);
      ctx.lineTo(cx - 11, cy + 18);
      ctx.moveTo(cx + 11, cy - 18);
      ctx.lineTo(cx + 11, cy + 18);
      ctx.stroke();
      break;
    default:
      ctx.strokeStyle = p.text4;
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 35, cy + 35);
      ctx.lineTo(cx + 35, cy - 35);
      ctx.stroke();
  }
  ctx.lineCap = 'butt';
}

function drawStatus(ctx: CanvasRenderingContext2D, node: AgentNode, lines: ScreenLines, p: ScreenPalette): void {
  const cx = SCREEN_W / 2;
  const top = BAR_H;
  const bottom = SCREEN_H - FOOT_H;
  const rows = lines.rows;
  const blockH = 100 + 28 + 58 + Math.max(0, rows.length - 1) * 34;
  let y = top + Math.max(24, (bottom - top - blockH) / 2);
  drawMark(ctx, node.screen.kind, cx, y + 50, p, node.color);
  y += 100 + 58;
  ctx.textAlign = 'center';
  rows.forEach((r, i) => {
    if (i === 0) {
      ctx.font = `600 32px ${SANS}`;
      ctx.fillStyle = p.text;
      ctx.fillText(fit(ctx, r.text, SCREEN_W - 120), cx, y);
      y += 46;
      return;
    }
    ctx.font = `21px ${MONO}`;
    ctx.fillStyle = r.tone ? rowColor(p, r) : r.kind === 'err' ? p.errorText : p.text3;
    for (const l of wrap(ctx, r.text, SCREEN_W - 160, 2)) {
      if (y > bottom - 14) break;
      ctx.fillText(l, cx, y);
      y += 32;
    }
  });
  ctx.textAlign = 'left';
}

function drawRows(ctx: CanvasRenderingContext2D, node: AgentNode, lines: ScreenLines, p: ScreenPalette): void {
  const s = node.screen;
  const diff = s.kind === 'edit';
  let y = ROWS_TOP;
  if (s.kind === 'prose') {
    // The CLI's own progress sentence: a paragraph, not a code row.
    const text = lines.rows[0]?.text ?? '';
    ctx.font = `500 30px ${SANS}`;
    ctx.fillStyle = p.text2;
    y += 40;
    for (const l of wrap(ctx, text, SCREEN_W - 96, 6)) {
      ctx.fillText(l, 48, y);
      y += 42;
    }
    const meta = lines.rows[1]?.text;
    if (meta) {
      ctx.font = `20px ${MONO}`;
      ctx.fillStyle = p.text4;
      ctx.fillText(meta, 48, y + 14);
    }
    return;
  }
  ctx.font = `20px ${MONO}`;
  for (const r of lines.rows) {
    if (y + ROW_H > SCREEN_H - FOOT_H) break;
    if (drawRichRow(ctx, node, r, y, p)) {
      ctx.font = `20px ${MONO}`;
      y += ROW_H;
      continue;
    }
    if (r.kind === 'add' || r.kind === 'del') {
      ctx.fillStyle = r.kind === 'add' ? p.diffAdd : p.diffDel;
      ctx.fillRect(0, y, SCREEN_W, ROW_H);
      ctx.fillStyle = r.kind === 'add' ? p.success : p.error;
      ctx.fillRect(0, y, 5, ROW_H);
    }
    const base = y + 20;
    let x = 24;
    if (diff) {
      ctx.font = `17px ${MONO}`;
      ctx.fillStyle = p.diffGutter;
      ctx.textAlign = 'right';
      ctx.fillText(r.no != null ? String(r.no) : '', 76, base);
      ctx.textAlign = 'left';
      ctx.font = `20px ${MONO}`;
      ctx.fillStyle = r.kind === 'add' ? p.diffAddText : r.kind === 'del' ? p.diffDelText : p.text4;
      ctx.fillText(r.kind === 'add' ? '+' : r.kind === 'del' ? '-' : ' ', 90, base);
      x = 116;
    }
    ctx.fillStyle = rowColor(p, r);
    ctx.fillText(fit(ctx, r.text.replace(/\t/g, '  '), SCREEN_W - x - 20), x, base);
    y += ROW_H;
  }
  const meter = s.kind === 'read' && s.content?.state === 'hidden' ? undefined : readMeter(s);
  if (meter) {
    // A read's place in its file: where the range sits in the whole (its lines are not on screen: hidden, or none were read).
    const mx = 24;
    const mw = SCREEN_W - 48;
    const my = y + 18;
    ctx.fillStyle = p.surface3;
    ctx.fillRect(mx, my, mw, 10);
    ctx.fillStyle = node.color;
    ctx.fillRect(mx + meter[0] * mw, my, Math.max(6, meter[1] * mw), 10);
  }
}

/** How much of the terminal colour is washed over a page picture on the texture (see drawWeb). */
const PAGE_DIM = 0.4;

/** The code gutter and text columns: the diff's (gutter right-aligned at 76, text at 116), so an editor lines up with a diff. */
const GUTTER_RIGHT = 76;
const CODE_X = 116;

/** The file glyph: a page with a folded corner, 14 × 18, at (x, y). */
function fileGlyph(ctx: CanvasRenderingContext2D, x: number, y: number, color: string): void {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + 9, y);
  ctx.lineTo(x + 14, y + 5);
  ctx.lineTo(x + 14, y + 18);
  ctx.lineTo(x, y + 18);
  ctx.closePath();
  ctx.lineWidth = 1.8;
  ctx.strokeStyle = color;
  ctx.stroke();
}

/** A magnifier (the search box's icon), centred near (cx, cy). */
function searchGlyph(ctx: CanvasRenderingContext2D, cx: number, cy: number, color: string): void {
  ctx.lineWidth = 2;
  ctx.strokeStyle = color;
  ctx.beginPath();
  ctx.arc(cx - 1.5, cy - 1.5, 5.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx + 2.5, cy + 2.5);
  ctx.lineTo(cx + 7, cy + 7);
  ctx.stroke();
}

/**
 * The rows the editor, search panel and results page add (screenLines): painted with the stage DOM's numbers (MonitorScreen `stage`).
 * Returns false for the rows drawRows paints itself (diff, command, text, meta).
 */
function drawRichRow(ctx: CanvasRenderingContext2D, node: AgentNode, r: ScreenRow, y: number, p: ScreenPalette): boolean {
  const base = y + 20;
  const right = SCREEN_W - 24;
  switch (r.kind) {
    case 'code':
    case 'match': {
      if (r.hl) {
        // The range the Read asked for: a wash and a bar in the agent's colour.
        ctx.fillStyle = mix(p.terminal, node.color, 0.14);
        ctx.fillRect(0, y, SCREEN_W, ROW_H);
        ctx.fillStyle = node.color;
        ctx.fillRect(0, y, 5, ROW_H);
      }
      ctx.font = `17px ${MONO}`;
      ctx.fillStyle = p.diffGutter;
      ctx.textAlign = 'right';
      ctx.fillText(r.no != null ? String(r.no) : '', GUTTER_RIGHT, base);
      ctx.textAlign = 'left';
      ctx.font = `20px ${MONO}`;
      ctx.fillStyle = rowColor(p, r);
      ctx.fillText(fit(ctx, r.text.replace(/\t/g, '  '), SCREEN_W - CODE_X - 20), CODE_X, base);
      return true;
    }
    case 'tab': {
      // An editor tab: a chip with the file name, the rest of the row its bottom rule.
      ctx.font = `20px ${MONO}`;
      const label = fit(ctx, r.text, SCREEN_W - 48 - 36);
      const x0 = 24;
      const x1 = x0 + ctx.measureText(label).width + 36;
      roundedPath(ctx, x0 + 1, y + 1, x1 - x0 - 2, ROW_H - 1, 7, false);
      ctx.fillStyle = p.inset;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = p.border;
      ctx.stroke();
      ctx.fillStyle = p.border;
      ctx.fillRect(x1, y + ROW_H - 2, Math.max(0, right - x1), 2);
      ctx.fillStyle = rowColor(p, r);
      ctx.fillText(label, x0 + 18, base);
      return true;
    }
    case 'query': {
      // The search box: the pattern or query, and where it looked on the right.
      roundedPath(ctx, 25, y + 1, SCREEN_W - 50, ROW_H - 2, 7);
      ctx.fillStyle = p.inset;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = p.border;
      ctx.stroke();
      searchGlyph(ctx, 44, y + ROW_H / 2, p.text3);
      const noteStart = drawNote(ctx, r.note, right - 12, base, p, 420);
      ctx.font = `20px ${MONO}`;
      ctx.fillStyle = rowColor(p, r);
      ctx.fillText(fit(ctx, r.text, noteStart - 16 - 60), 60, base);
      return true;
    }
    case 'file': {
      fileGlyph(ctx, 26, y + 5, p.text3);
      const noteStart = drawNote(ctx, r.note, right, base, p, 300);
      ctx.font = `500 20px ${MONO}`;
      ctx.fillStyle = rowColor(p, r);
      ctx.fillText(fit(ctx, r.text, noteStart - 16 - 56, true), 56, base);
      return true;
    }
    case 'result': {
      const noteStart = drawNote(ctx, r.note, right, base, p, 360);
      ctx.font = `500 20px ${SANS}`;
      ctx.fillStyle = rowColor(p, r);
      ctx.fillText(fit(ctx, r.text, noteStart - 16 - 24), 24, base);
      return true;
    }
    case 'url':
      ctx.font = `17px ${MONO}`;
      ctx.fillStyle = rowColor(p, r);
      ctx.fillText(fit(ctx, r.text, SCREEN_W - 48), 24, base);
      return true;
    default:
      return false;
  }
}

/** `text`'s lines, each word-wrapped to `max` px, at most `maxLines` in all (the last ellipsized when more was left). */
function wrapParagraphs(ctx: CanvasRenderingContext2D, text: string, max: number, maxLines: number): string[] {
  const paras = text.split('\n').filter((l) => l.trim() !== '');
  const out: string[] = [];
  for (let i = 0; i < paras.length && out.length < maxLines; i++) {
    out.push(...wrap(ctx, paras[i]!, max, maxLines - out.length));
    if (out.length >= maxLines && i < paras.length - 1) {
      const last = out[maxLines - 1]!;
      out[maxLines - 1] = last.endsWith('…') ? last : fit(ctx, `${last} …`, max);
    }
  }
  return out.slice(0, maxLines);
}

/** The picture scaled to the page's width, anchored at the top, its bottom cropped: CSS `object-cover object-top`. */
function drawCoverTop(ctx: CanvasRenderingContext2D, img: NonNullable<ScreenImage['image']>, dx: number, dy: number, dw: number, dh: number): void {
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  if (!nw || !nh) return;
  const scale = Math.max(dw / nw, dh / nh);
  const sw = dw / scale;
  const sh = dh / scale;
  ctx.drawImage(img, (nw - sw) / 2, 0, sw, sh, dx, dy, dw, dh);
}

const SHEET_COLOR = (p: ScreenPalette, tone: NonNullable<WebFrame['sheet']>['tone']) =>
  tone === 'error' ? p.errorText : tone === 'muted' ? p.text3 : p.text;

/** The sheet's title and body from `top` (the title's line box), the body under it, at most `maxLines` body lines. */
function drawSheet(ctx: CanvasRenderingContext2D, sheet: NonNullable<WebFrame['sheet']>, top: number, maxLines: number, p: ScreenPalette): void {
  const width = SCREEN_W - WEB_INSET * 2;
  ctx.font = `600 20px ${SANS}`;
  ctx.fillStyle = SHEET_COLOR(p, sheet.tone);
  ctx.fillText(fit(ctx, sheet.title, width), WEB_INSET, top + 20);
  if (!sheet.body) return;
  ctx.font = `20px ${SANS}`;
  ctx.fillStyle = p.text2;
  wrapParagraphs(ctx, sheet.body, width, maxLines).forEach((l, i) => ctx.fillText(l, WEB_INSET, top + WEB_LINE_H * (i + 1) + 20));
}

// ---- the placard (monitor/Placard.tsx's StagePlacard paints the same boxes in the close-up) ------------------------------------

/**
 * One placard icon, drawn in a 24-unit box like lucide's (scaled to `size`) around (cx, cy): the glyph each PlacardIcon stands for,
 * reduced to lines and arcs (no ellipse or curves: the tests' recording context has neither).
 */
function placardGlyph(ctx: CanvasRenderingContext2D, icon: PlacardIcon, cx: number, cy: number, size: number, color: string): void {
  const k = size / 24;
  const X = (u: number) => cx + (u - 12) * k;
  const Y = (u: number) => cy + (u - 12) * k;
  const poly = (pts: [number, number][], close = false) => {
    ctx.beginPath();
    pts.forEach(([u, v], i) => (i === 0 ? ctx.moveTo(X(u), Y(v)) : ctx.lineTo(X(u), Y(v))));
    if (close) ctx.closePath();
    ctx.stroke();
  };
  const circle = (u: number, v: number, r: number, fill = false) => {
    ctx.beginPath();
    ctx.arc(X(u), Y(v), r * k, 0, Math.PI * 2);
    if (fill) ctx.fill();
    else ctx.stroke();
  };
  const file = () => {
    poly([[14, 2], [6, 2], [4, 4], [4, 20], [6, 22], [18, 22], [20, 20], [20, 8], [14, 2]], true);
    poly([[14, 2], [14, 8], [20, 8]]);
  };
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.8 * k;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  switch (icon) {
    case 'page':
    case 'loading':
      circle(12, 12, 10);
      poly([[2, 12], [22, 12]]);
      ctx.beginPath();
      ctx.arc(X(12), Y(12 + 13), 15.5 * k, -Math.PI / 2 - 0.72, -Math.PI / 2 + 0.72);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(X(12), Y(12 - 13), 15.5 * k, Math.PI / 2 - 0.72, Math.PI / 2 + 0.72);
      ctx.stroke();
      poly([[12, 2], [12, 22]]);
      break;
    case 'off':
      ctx.beginPath();
      ctx.arc(X(12), Y(21), 12 * k, -Math.PI + 0.72, -0.72);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(X(12), Y(3), 12 * k, 0.72, Math.PI - 0.72);
      ctx.stroke();
      circle(12, 12, 3);
      poly([[2, 2], [22, 22]]);
      break;
    case 'blocked':
      poly([[12, 22], [5, 18], [4, 16], [4, 5], [12, 2], [20, 5], [20, 16], [19, 18]], true);
      circle(12, 11.5, 4.5);
      poly([[8.8, 8.3], [15.2, 14.7]]);
      break;
    case 'approval':
      poly([[5, 22], [19, 22]]);
      poly([[5, 2], [19, 2]]);
      poly([[17, 22], [17, 17.8], [12, 12], [7, 17.8], [7, 22]]);
      poly([[7, 2], [7, 6.2], [12, 12], [17, 6.2], [17, 2]]);
      break;
    case 'failed':
      circle(12, 12, 10);
      poly([[12, 8], [12, 12]]);
      circle(12, 16, 1.2, true);
      break;
    case 'not-page':
      file();
      poly([[12, 11], [12, 18]]);
      poly([[9, 15], [12, 18], [15, 15]]);
      break;
    case 'blank':
      ctx.setLineDash([3.2 * k, 3.2 * k]);
      circle(12, 12, 10);
      ctx.setLineDash([]);
      break;
    case 'skipped':
      poly([[12, 2], [22, 7], [12, 12], [2, 7]], true);
      poly([[2, 12], [12, 17], [22, 12]]);
      poly([[2, 17], [12, 22], [22, 17]]);
      break;
    case 'picture':
      poly([[21, 15], [21, 5], [19, 3], [9, 3]]);
      poly([[3, 7], [3, 19], [5, 21], [17, 21]]);
      poly([[3, 16], [8, 11], [13, 16]]);
      poly([[2, 2], [22, 22]]);
      break;
    case 'secret':
      poly([[5, 11], [19, 11], [19, 22], [5, 22]], true);
      poly([[7, 11], [7, 7]]);
      poly([[17, 11], [17, 7]]);
      ctx.beginPath();
      ctx.arc(X(12), Y(7), 5 * k, Math.PI, Math.PI * 2);
      ctx.stroke();
      break;
    case 'outside':
      poly([[2, 5], [2, 20], [22, 20], [22, 8], [12, 8], [10, 5]], true);
      poly([[9.5, 11], [14.5, 16]]);
      poly([[14.5, 11], [9.5, 16]]);
      break;
    case 'binary':
      poly([[14, 4], [14, 10]]);
      poly([[6, 14], [6, 20]]);
      poly([[6, 4], [10, 4], [10, 10], [6, 10]], true);
      poly([[14, 14], [18, 14], [18, 20], [14, 20]], true);
      break;
    case 'large':
      file();
      poly([[12, 10], [12, 14]]);
      circle(12, 18, 1.1, true);
      break;
    case 'unreadable':
      file();
      poly([[9.5, 12.5], [14.5, 17.5]]);
      poly([[14.5, 12.5], [9.5, 17.5]]);
      break;
  }
  ctx.restore();
}

interface PlacardPaint {
  icon: PlacardIcon;
  tone: 'muted' | 'error';
  title: string;
  titleMono?: boolean;
  text?: string;
  textMono?: boolean;
  detail?: string;
  meter?: [number, number];
}

/** The placard centred in `height` px from `top` (placardLayout's boxes, as the overlay's StagePlacard): `under` is its background. */
function drawPlacard(ctx: CanvasRenderingContext2D, c: PlacardPaint, top: number, height: number, p: ScreenPalette, under: string, agentColor: string): void {
  const l = placardLayout(top, height, { text: !!c.text, detail: !!c.detail, meter: !!c.meter });
  const cx = SCREEN_W / 2;
  const width = SCREEN_W - WEB_INSET * 2;
  ctx.beginPath();
  ctx.arc(cx, l.discCy, PLACARD_DISC / 2, 0, Math.PI * 2);
  ctx.fillStyle = c.tone === 'error' ? mix(under, p.error, 0.15) : p.surface3;
  ctx.fill();
  placardGlyph(ctx, c.icon, cx, l.discCy, PLACARD_ICON_SIZE, c.tone === 'error' ? p.errorText : p.text3);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = c.titleMono ? `24px ${MONO}` : `600 30px ${SANS}`;
  ctx.fillStyle = p.text;
  ctx.fillText(fit(ctx, c.title, width), cx, l.titleTop + PLACARD_TITLE_H / 2);
  if (c.text && l.textTop != null) {
    ctx.font = c.textMono ? `20px ${MONO}` : `22px ${SANS}`;
    ctx.fillStyle = c.textMono ? p.text3 : c.tone === 'error' ? p.errorText : p.text2;
    ctx.fillText(fit(ctx, c.text, width), cx, l.textTop + PLACARD_TEXT_H / 2);
  }
  if (c.detail && l.detailTop != null) {
    ctx.font = `19px ${SANS}`;
    ctx.fillStyle = p.text3;
    ctx.fillText(fit(ctx, c.detail, width), cx, l.detailTop + PLACARD_DETAIL_H / 2);
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  if (c.meter && l.meterTop != null) {
    const mx = cx - PLACARD_METER_W / 2;
    ctx.fillStyle = p.surface3;
    ctx.fillRect(mx, l.meterTop, PLACARD_METER_W, PLACARD_METER_H);
    ctx.fillStyle = agentColor;
    ctx.fillRect(mx + c.meter[0] * PLACARD_METER_W, l.meterTop, Math.max(6, c.meter[1] * PLACARD_METER_W), PLACARD_METER_H);
  }
}

/** A read whose lines are hidden: its editor tab, then the placard (the reason, the range, MuxCode's rule, the meter). */
function drawReadHidden(ctx: CanvasRenderingContext2D, node: AgentNode, m: Extract<ScreenModel, { kind: 'read' }>, lines: ScreenLines, p: ScreenPalette): void {
  const tab = lines.rows.find((r) => r.kind === 'tab');
  if (tab) {
    ctx.font = `20px ${MONO}`;
    drawRichRow(ctx, node, tab, ROWS_TOP, p);
  }
  const reason = m.content?.state === 'hidden' ? m.content.reason : '';
  const c = readHiddenPlacard(reason);
  const meter = readMeterOf(m);
  drawPlacard(ctx, {
    icon: c.icon, tone: 'muted', title: c.text, text: readRangeText(m), textMono: true, ...(c.detail ? { detail: c.detail } : {}), ...(meter ? { meter } : {}),
  }, BAR_H + READ_PLACARD_TOP, READ_PLACARD_H, p, p.terminal, node.color);
}

/**
 * A web fetch: a mini browser under the title bar (DESIGN §6.1 "Monitor screens"). The chrome (traffic lights, the address pill with
 * a padlock), then the page: MuxCode's picture once it has loaded (cover-top), the loading bar while main loads it, and the sheet
 * ("What Claude found") over the page's lower part. With no picture, the notice says why and the sheet takes the page. The stage's
 * DOM (WebScreen `stage`) lays out from the same numbers.
 */
function drawWeb(ctx: CanvasRenderingContext2D, m: Extract<ScreenModel, { kind: 'web' }>, p: ScreenPalette, img: ScreenImage | undefined): void {
  const f = webFrame(m);
  const top = BAR_H;
  ctx.fillStyle = p.border;
  ctx.fillRect(0, top + WEB_CHROME_H - 2, SCREEN_W, 2);
  const cy = top + WEB_CHROME_H / 2;
  [p.error, p.warning, p.success].forEach((c, i) => {
    ctx.globalAlpha = 0.7;
    ctx.beginPath();
    ctx.arc(WEB_DOT_XS[i]!, cy, WEB_DOT_R, 0, Math.PI * 2);
    ctx.fillStyle = c;
    ctx.fill();
  });
  ctx.globalAlpha = 1;

  // The address pill.
  const px1 = SCREEN_W - WEB_INSET;
  roundedPath(ctx, WEB_PILL_X + 1, cy - WEB_PILL_H / 2 + 1, px1 - WEB_PILL_X - 2, WEB_PILL_H - 2, WEB_PILL_H / 2);
  ctx.fillStyle = p.inset;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = p.border;
  ctx.stroke();
  const ix = WEB_PILL_X + 24;
  ctx.lineWidth = 2;
  ctx.strokeStyle = p.text3;
  ctx.fillStyle = p.text3;
  if (f.address.secure) {
    // A padlock: a 10 × 8 body and its shackle.
    roundedPath(ctx, ix - 5, cy - 1, 10, 8, 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ix, cy - 1, 3.5, Math.PI, Math.PI * 2);
    ctx.stroke();
  } else {
    // A globe: the outline, the equator and one meridian.
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(ix, cy, 6.5, 0, Math.PI * 2);
    ctx.moveTo(ix - 6.5, cy);
    ctx.lineTo(ix + 6.5, cy);
    ctx.stroke();
    if (typeof ctx.ellipse === 'function') {
      ctx.beginPath();
      ctx.ellipse(ix, cy, 3, 6.5, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.font = `18px ${MONO}`;
  const tx = WEB_PILL_X + 40;
  const room = px1 - 18 - tx;
  const host = fit(ctx, f.address.host, room);
  ctx.fillStyle = p.text2;
  ctx.fillText(host, tx, cy + 6);
  const hostW = ctx.measureText(host).width;
  if (f.address.path && room - hostW > 24) {
    ctx.fillStyle = p.text4;
    ctx.fillText(fit(ctx, f.address.path, room - hostW), tx + hostW, cy + 6);
  }

  // The page.
  const pageTop = top + WEB_CHROME_H;
  ctx.fillStyle = p.inset;
  ctx.fillRect(0, pageTop, SCREEN_W, WEB_PAGE_H);
  const failed = !!f.image && img?.status === 'error';
  const withImage = !!f.image && !failed;
  const notice: WebFrame['notice'] = failed ? { ...WEB_PICTURE_FAILED_NOTICE } : f.notice;
  if (withImage && img?.status === 'ready' && img.image) {
    drawCoverTop(ctx, img.image, 0, pageTop, SCREEN_W, WEB_PAGE_H);
    // Most pages are white, and the Screen material runs the texture at 1.4 (manifest `desk.screen.intensity`) into a bloom
    // threshold of 0.6: a bare page would blow out into a white glare. A 40 % wash of the terminal colour keeps its brightest
    // pixel under the threshold (a night-mode monitor); the close-up's crisp DOM overlay shows the picture as it is.
    ctx.globalAlpha = PAGE_DIM;
    ctx.fillStyle = p.terminal;
    ctx.fillRect(0, pageTop, SCREEN_W, WEB_PAGE_H);
    ctx.globalAlpha = 1;
  }
  if (f.loading) {
    // The DOM's bar slides; the texture holds a still 40 % segment (as reduced motion does).
    ctx.fillStyle = mix(p.inset, p.primary, 0.18);
    ctx.fillRect(0, pageTop, SCREEN_W, WEB_LOAD_BAR_H);
    ctx.fillStyle = p.primary;
    ctx.fillRect(0, pageTop, SCREEN_W * 0.4, WEB_LOAD_BAR_H);
  }
  if (withImage) {
    if (!f.sheet) return;
    const sy = pageTop + WEB_PAGE_H - WEB_SHEET_H;
    // Opaque: the page's own text must not ghost through what Claude found.
    ctx.fillStyle = p.inset;
    ctx.fillRect(0, sy, SCREEN_W, WEB_SHEET_H);
    ctx.fillStyle = p.border;
    ctx.fillRect(0, sy, SCREEN_W, 2);
    drawSheet(ctx, f.sheet, sy + WEB_INSET, WEB_SHEET_LINES, p);
    return;
  }
  // No picture: the placard (the host, and why) in the room above a taller sheet.
  drawPlacard(ctx, {
    icon: notice?.icon ?? 'page', tone: notice?.tone ?? 'muted', title: f.address.host,
    ...(notice ? { text: notice.text } : {}), ...(notice?.detail ? { detail: notice.detail } : {}),
  }, pageTop, WEB_PAGE_H - (f.sheet ? WEB_BARE_SHEET_H : 0), p, p.inset, p.primary);
  if (!f.sheet) return;
  const sy = pageTop + WEB_PAGE_H - WEB_BARE_SHEET_H;
  ctx.fillStyle = p.border;
  ctx.fillRect(0, sy, SCREEN_W, 2);
  drawSheet(ctx, f.sheet, sy + WEB_INSET, WEB_BARE_SHEET_LINES, p);
}

/**
 * Paints `node`'s screen at `now` onto a SCREEN_W × SCREEN_H context. `img`: a web screen's page picture (DeskStation's
 * useSnapshotImage); it is drawn only once `ready`.
 */
export function drawScreen(ctx: CanvasRenderingContext2D, node: AgentNode, now: number, p: ScreenPalette, img?: ScreenImage): void {
  const lines = screenLines(node.screen, SCREEN_ROWS, now);
  ctx.save();
  ctx.fillStyle = p.terminal;
  ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
  drawTitleBar(ctx, node, lines, p);
  if (STATUS_KINDS.has(node.screen.kind)) drawStatus(ctx, node, lines, p);
  else if (node.screen.kind === 'web') drawWeb(ctx, node.screen, p, img);
  else if (node.screen.kind === 'read' && node.screen.content?.state === 'hidden') drawReadHidden(ctx, node, node.screen, lines, p);
  else drawRows(ctx, node, lines, p);
  drawFooter(ctx, node, lines, p);
  ctx.restore();
}
