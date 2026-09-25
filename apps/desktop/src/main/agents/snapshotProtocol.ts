// Page snapshots over muxcode-image:// (ARCHITECTURE §5.8f, §5.10). The pictures PageSnapshots keeps in memory are served at
// muxcode-image://snapshot/<32 hex>.jpg, next to the tool images (muxcode-image://tool/…, sessions/toolImages.ts). The Office draws them
// into a WebGL texture, which needs a CORS-clean image: the renderer loads them with crossOrigin="anonymous", and only the app's own
// origin gets an Access-Control-Allow-Origin back — any other origin gets the bytes of nothing it can read (no ACAO), and a 404 carries
// the same headers so a CORS load fails as a plain error rather than a CORS one. Pure: no electron (index.ts calls it from
// protocol.handle on the default session only, so a page inside the snapshot partition can never reach it).

/** The URL host of a page snapshot (muxcode-image://snapshot/<id>.jpg). */
export const SNAPSHOT_HOST = 'snapshot';
const NAME_RE = /^\/([0-9a-f]{32})\.jpg$/;

/**
 * The response for a muxcode-image:// request, or undefined when its host is not `snapshot` (the tool-image path answers it). 404 for
 * anything but /<32 lowercase hex>.jpg of a ready picture.
 */
export function snapshotResponse(
  url: string,
  origin: string | null,
  source: { image(id: string): Buffer | undefined } | undefined,
  isAppOrigin: (origin: string) => boolean,
): Response | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (u.hostname !== SNAPSHOT_HOST) return undefined;
  const headers: Record<string, string> = { 'X-Content-Type-Options': 'nosniff', Vary: 'Origin' };
  if (origin !== null && origin !== undefined && isAppOrigin(origin)) headers['Access-Control-Allow-Origin'] = origin;
  const notFound = () => new Response('Not found', {
    status: 404, headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
  let name: string;
  try {
    name = decodeURIComponent(u.pathname);
  } catch {
    return notFound();
  }
  const m = NAME_RE.exec(name);
  if (!m || u.search !== '' || u.port !== '' || u.username !== '') return notFound();
  const image = source?.image(m[1]!);
  if (!image || image.length === 0) return notFound();
  return new Response(new Uint8Array(image), {
    status: 200,
    headers: { ...headers, 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=600, immutable' },
  });
}
