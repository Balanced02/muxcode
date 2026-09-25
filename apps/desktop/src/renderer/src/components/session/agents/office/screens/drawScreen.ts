// A desk's monitor in the Night shift office, painted onto the 1024 × 640 canvas that becomes the Screen mesh's texture (DESIGN §6.1
// "Agents view styles"; manifest.json `desk.screen.canvas`). It paints the rows screenLines() gives for the node's ScreenModel — the
// same rows as the Graph's card monitor and the close-up's DOM monitor — so the three can never disagree about what an agent is
// doing. Nothing is invented to fill the screen: a Read shows its path and range, never file content.
//
// Layout: a 64 px title bar (monogram badge, name, state dot and label, and the path or command on the right), 28 px mono rows, and
// a 44 px bottom bar with the call's footer ("Edit schedule.ts · +6 −3 · hunk 2 of 2", "$ npm test · running 0:12") and, while the
// agent runs, its elapsed clock. States without a call (queued, thinking, done, failed…) are a centred mark over a line or two.
//
// Colours come from the stage's dark --mux-* tokens (read once from the `.mux-stage` element, with constant fallbacks — the xterm
// theme precedent), so the screens match the DOM around them in either app theme. Pure canvas 2D: no three, no React.

import type { AgentNode, NodeTone, ScreenModel } from '@shared/agents/viewModel';
import {
  SCREEN_BAR_H as BAR_H, SCREEN_FOOT_H as FOOT_H, SCREEN_H, SCREEN_ROW_H as ROW_H, SCREEN_ROWS, SCREEN_ROWS_GAP, SCREEN_W,
} from '../../monitor/screenGeometry';
import { screenLines, type ScreenLines, type ScreenRow } from '../../monitor/screenLines';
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

/** What the screen shows, as a string: a repaint (and a texture upload) happens only when this changes. */
export function screenSignature(node: AgentNode, now: number): string {
  const lines = screenLines(node.screen, SCREEN_ROWS, now);
  const clock = node.live && node.counters.elapsedMs != null ? tagClock(node.counters.elapsedMs) : '';
  return JSON.stringify([node.name, node.monogram, node.color, node.stateLabel, node.tone, lines, clock, readMeter(node.screen)]);
}

function readMeter(s: ScreenModel): [number, number] | undefined {
  if (s.kind !== 'read' || !s.totalLines || s.startLine == null) return undefined;
  const end = s.endLine ?? s.startLine;
  return [(s.startLine - 1) / s.totalLines, Math.max(0.01, (end - s.startLine + 1) / s.totalLines)];
}

const STATUS_KINDS: ReadonlySet<ScreenModel['kind']> = new Set(['queued', 'starting', 'thinking', 'quiet', 'paused', 'wrapping', 'done', 'failed', 'halted']);
const TITLED_KINDS: ReadonlySet<ScreenModel['kind']> = new Set(['edit', 'bash', 'read', 'search', 'tool']);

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
    default: return p.text2;
  }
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
  const meter = readMeter(s);
  if (meter) {
    // A read's place in its file: where the range sits in the whole (no content is shown; there is none to show).
    const mx = 24;
    const mw = SCREEN_W - 48;
    const my = y + 18;
    ctx.fillStyle = p.surface3;
    ctx.fillRect(mx, my, mw, 10);
    ctx.fillStyle = node.color;
    ctx.fillRect(mx + meter[0] * mw, my, Math.max(6, meter[1] * mw), 10);
  }
}

/** Paints `node`'s screen at `now` onto a SCREEN_W × SCREEN_H context. */
export function drawScreen(ctx: CanvasRenderingContext2D, node: AgentNode, now: number, p: ScreenPalette): void {
  const lines = screenLines(node.screen, SCREEN_ROWS, now);
  ctx.save();
  ctx.fillStyle = p.terminal;
  ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
  drawTitleBar(ctx, node, lines, p);
  if (STATUS_KINDS.has(node.screen.kind)) drawStatus(ctx, node, lines, p);
  else drawRows(ctx, node, lines, p);
  drawFooter(ctx, node, lines, p);
  ctx.restore();
}
