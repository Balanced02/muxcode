// Mock: a page picture for the dev mock's web monitors (main's is MuxCode's own JPEG snapshot of the page, ARCHITECTURE §5.8f). Drawn
// once per title at runtime on a canvas — a neutral light page: a site header, a headline, a lede and grey text lines, a small rates
// table — and handed out as a data:image/jpeg URL, which the renderer's isSnapshotSrc accepts for the mock only. Without a canvas
// (jsdom) it is a constant 1 × 1 grey PNG. Placeholder text only. Browser-only: no node/electron imports.

/** A 1 × 1 grey PNG: the picture where no canvas can draw one (unit tests). */
export const MOCK_PAGE_PIXEL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGOYAwAAngCdlBo8mgAAAABJRU5ErkJggg==';

const W = 1024;
const H = 640;
const cache = new Map<string, string>();

function canDraw(): boolean {
  if (typeof document === 'undefined') return false;
  // jsdom has a canvas element without a 2D context, and says so on the console: do not ask it.
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) return false;
  return true;
}

function draw(title: string, site: string): string | undefined {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return undefined;
  const sans = "'Geist Variable', -apple-system, 'Helvetica Neue', sans-serif";
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  // Site header.
  ctx.fillStyle = '#f3f4f6';
  ctx.fillRect(0, 0, W, 64);
  ctx.fillStyle = '#e5e7eb';
  ctx.fillRect(0, 63, W, 1);
  ctx.fillStyle = '#1f6f8b';
  ctx.beginPath();
  ctx.arc(52, 32, 14, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#111827';
  ctx.font = `600 20px ${sans}`;
  ctx.fillText(site, 78, 39);
  ctx.fillStyle = '#6b7280';
  ctx.font = `16px ${sans}`;
  ['Guides', 'Pricing', 'Contact'].forEach((t, i) => ctx.fillText(t, W - 300 + i * 92, 38));
  // Headline and lede.
  ctx.fillStyle = '#111827';
  ctx.font = `700 40px ${sans}`;
  ctx.fillText(title, 64, 140);
  ctx.fillStyle = '#4b5563';
  ctx.font = `20px ${sans}`;
  ctx.fillText('Nightly rates by berth length, for the high and low seasons.', 64, 182);
  // Text lines.
  ctx.fillStyle = '#d1d5db';
  [0.92, 0.86, 0.9, 0.62].forEach((w, i) => ctx.fillRect(64, 222 + i * 26, (W - 128) * w, 12));
  // A rates table.
  const top = 340;
  ctx.fillStyle = '#f9fafb';
  ctx.fillRect(64, top, W - 128, 200);
  ctx.strokeStyle = '#e5e7eb';
  ctx.lineWidth = 1;
  ctx.strokeRect(64.5, top + 0.5, W - 129, 199);
  ctx.fillStyle = '#374151';
  ctx.font = `600 18px ${sans}`;
  ['Length', 'High season', 'Low season'].forEach((t, i) => ctx.fillText(t, 88 + i * 280, top + 34));
  ctx.font = `18px ${sans}`;
  ctx.fillStyle = '#4b5563';
  [['8 m', '28', '20'], ['10 m', '35', '25'], ['12 m', '42', '30'], ['15 m', '55', '38']].forEach((row, r) => {
    ctx.fillStyle = '#e5e7eb';
    ctx.fillRect(64, top + 50 + r * 36, W - 128, 1);
    ctx.fillStyle = '#4b5563';
    row.forEach((t, i) => ctx.fillText(t, 88 + i * 280, top + 76 + r * 36));
  });
  ctx.fillStyle = '#d1d5db';
  [0.8, 0.7].forEach((w, i) => ctx.fillRect(64, 572 + i * 26, (W - 128) * w, 12));
  try {
    return canvas.toDataURL('image/jpeg', 0.82);
  } catch {
    return undefined;
  }
}

/** The mock's picture of a page titled `title` on `site` (cached: drawn once per title). */
export function mockPageImage(title = 'Berth pricing guide', site = 'Harbor docs'): string {
  const key = `${site}\n${title}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const url = (canDraw() && draw(title, site)) || MOCK_PAGE_PIXEL;
  cache.set(key, url);
  return url;
}
