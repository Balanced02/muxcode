// Placeholder app icons for the computer-control mock (dev:web, the gallery, the overlay page's mock): a tinted rounded square with a
// white initial, as a data:image/svg+xml URL — the shape `computer.icons` answers with (a data URL per bundle id). No real app artwork.

const TINTS: Readonly<Record<string, string>> = {
  'com.apple.preview': '#3b82f6',
  'com.figma.desktop': '#8c7ae6',
  'com.apple.ical': '#e5484d',
  'com.apple.notes': '#e0b030',
  'com.apple.finder': '#4a90e2',
  'com.apple.safari': '#2f80ed',
  'com.apple.terminal': '#3a3d42',
  'com.apple.iphonesimulator': '#2563eb',
  'com.apple.mail': '#3b82f6',
  'com.apple.mobilesms': '#34c759',
  'com.example.ledgerline': '#1f9d68',
  'com.apple.textedit': '#8a8f98',
  'com.1password.1password': '#1a6ce8',
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A 64 × 64 placeholder icon for a bundle id, with the app's initial. */
export function mockAppIcon(bundleId: string, name: string): string {
  const tint = TINTS[bundleId.toLowerCase()] ?? '#6b6f76';
  const letter = esc((name.trim()[0] ?? '?').toUpperCase());
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect x="2" y="2" width="60" height="60" rx="14" fill="${tint}"/><rect x="2.5" y="2.5" width="59" height="59" rx="13.5" fill="none" stroke="#000" stroke-opacity=".18"/><text x="32" y="43" text-anchor="middle" font-family="Geist, -apple-system, sans-serif" font-size="30" font-weight="700" fill="#fff">${letter}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
