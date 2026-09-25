// The browser-only build's stand-in for a page (§5.19a; browserMock.ts). There is no Chrome in a plain browser, and a made-up picture of
// a site is worse than an honest empty state, so the mock's frames are an unmistakable placeholder: a striped test card that says what
// it is, with a few targets that react to the owner's input (a toggle, a text box, "Show dialog", "Choose") so the in-app browser's
// input, cursor, prompts and frame pipeline can be exercised without Chrome. Browser-only code; drawn with OffscreenCanvas.

import type { BrowserCursor, BrowserViewport } from '@shared/browser';

/** What the owner has done to one placeholder tab. */
export interface PlaceholderTabState {
  title: string;
  url: string;
  toggled: boolean;
  clicks: number;
  text: string;
  textFocused: boolean;
  note?: string;
  hover?: { x: number; y: number };
}

export type PlaceholderTarget = 'toggle' | 'text' | 'dialog' | 'choose';

interface Rect { x: number; y: number; width: number; height: number }

/** The targets' boxes in page CSS px, laid out from the viewport's top-left (so a narrow viewport still has them all). */
export function placeholderLayout(viewport: BrowserViewport): Record<PlaceholderTarget, Rect> & { card: Rect } {
  const card = { x: 32, y: 32, width: Math.min(640, viewport.width - 64), height: Math.min(360, viewport.height - 64) };
  const left = card.x + 24;
  const row = card.y + 150;
  return {
    card,
    toggle: { x: left, y: row, width: 150, height: 34 },
    dialog: { x: left + 162, y: row, width: 130, height: 34 },
    choose: { x: left + 304, y: row, width: 110, height: 34 },
    text: { x: left, y: row + 54, width: Math.max(200, card.width - 48), height: 36 },
  };
}

export function placeholderHit(viewport: BrowserViewport, x: number, y: number): PlaceholderTarget | undefined {
  const layout = placeholderLayout(viewport);
  for (const key of ['toggle', 'dialog', 'choose', 'text'] as const) {
    const r = layout[key];
    if (x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height) return key;
  }
  return undefined;
}

export function placeholderCursor(viewport: BrowserViewport, x: number, y: number): BrowserCursor {
  const hit = placeholderHit(viewport, x, y);
  return hit === 'text' ? 'text' : hit ? 'pointer' : 'default';
}

export const canPaintPlaceholder = (): boolean => typeof OffscreenCanvas !== 'undefined';

/** One frame: the placeholder at `scale` device px per CSS px, as a JPEG (quality 0.8). Undefined where OffscreenCanvas is missing. */
export async function paintPlaceholder(
  viewport: BrowserViewport, scale: number, tab: PlaceholderTabState,
): Promise<{ data: Uint8Array; width: number; height: number } | undefined> {
  if (!canPaintPlaceholder()) return undefined;
  const width = Math.max(1, Math.round(viewport.width * scale));
  const height = Math.max(1, Math.round(viewport.height * scale));
  const canvas = new OffscreenCanvas(width, height);
  const g = canvas.getContext('2d');
  if (!g) return undefined;
  g.scale(scale, scale);
  const { width: w, height: h } = viewport;

  // Diagonal test-card stripes: nobody mistakes this for a web page.
  g.fillStyle = '#e9e7e2';
  g.fillRect(0, 0, w, h);
  g.strokeStyle = '#dcd9d2';
  g.lineWidth = 14;
  for (let d = -h; d < w + h; d += 40) {
    g.beginPath();
    g.moveTo(d, 0);
    g.lineTo(d + h, h);
    g.stroke();
  }

  const layout = placeholderLayout(viewport);
  const c = layout.card;
  g.fillStyle = '#fbfaf8';
  g.strokeStyle = '#b9b5ac';
  g.lineWidth = 1;
  roundRect(g, c.x, c.y, c.width, c.height, 12);
  g.fill();
  g.stroke();

  g.fillStyle = '#8a5a12';
  g.font = '600 12px ui-monospace, Menlo, monospace';
  g.fillText('PLACEHOLDER', c.x + 24, c.y + 36);
  g.fillStyle = '#1f1e1c';
  g.font = '600 18px -apple-system, system-ui, sans-serif';
  g.fillText('Placeholder: the browser-only build has no Chrome', c.x + 24, c.y + 64, c.width - 48);
  g.fillStyle = '#55524c';
  g.font = '13px -apple-system, system-ui, sans-serif';
  g.fillText(`Tab “${tab.title}” · ${tab.url}`, c.x + 24, c.y + 92, c.width - 48);
  g.fillText('The real app shows the agent’s Chrome here. These targets only test the input.', c.x + 24, c.y + 114, c.width - 48);

  const button = (r: Rect, label: string, on: boolean) => {
    g.fillStyle = on ? '#2f6f4f' : '#ffffff';
    g.strokeStyle = on ? '#2f6f4f' : '#9c978d';
    roundRect(g, r.x, r.y, r.width, r.height, 7);
    g.fill();
    g.stroke();
    g.fillStyle = on ? '#ffffff' : '#1f1e1c';
    g.font = '600 13px -apple-system, system-ui, sans-serif';
    g.fillText(label, r.x + 12, r.y + r.height / 2 + 4.5, r.width - 24);
  };
  button(layout.toggle, tab.toggled ? `On · ${tab.clicks} clicks` : `Off · ${tab.clicks} clicks`, tab.toggled);
  button(layout.dialog, 'Show dialog', false);
  button(layout.choose, 'Choose', false);

  const t = layout.text;
  g.fillStyle = '#ffffff';
  g.strokeStyle = tab.textFocused ? '#c26a3d' : '#9c978d';
  g.lineWidth = tab.textFocused ? 2 : 1;
  roundRect(g, t.x, t.y, t.width, t.height, 7);
  g.fill();
  g.stroke();
  g.lineWidth = 1;
  g.font = '14px ui-monospace, Menlo, monospace';
  g.fillStyle = tab.text ? '#1f1e1c' : '#8f8a80';
  const shown = tab.text || 'Click here and type';
  g.fillText(shown + (tab.textFocused ? '▏' : ''), t.x + 12, t.y + t.height / 2 + 5, t.width - 24);

  if (tab.note) {
    g.fillStyle = '#55524c';
    g.font = '13px -apple-system, system-ui, sans-serif';
    g.fillText(tab.note, c.x + 24, t.y + t.height + 30, c.width - 48);
  }
  if (tab.hover) {
    g.strokeStyle = 'rgba(194,106,61,0.8)';
    g.beginPath();
    g.arc(tab.hover.x, tab.hover.y, 6, 0, Math.PI * 2);
    g.stroke();
  }

  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  return { data: new Uint8Array(await blob.arrayBuffer()), width, height };
}

function roundRect(g: OffscreenCanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
