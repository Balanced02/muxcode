// Page snapshots over muxcode-image://snapshot/<id>.jpg (src/main/agents/snapshotProtocol.ts, ARCHITECTURE §5.8f / §5.10): only a
// ready picture by its exact id, CORS-readable by the app's own origin only, the same safe headers on a 404.
import { describe, expect, it } from 'vitest';
import { SNAPSHOT_HOST, snapshotResponse } from '../../../../src/main/agents/snapshotProtocol';

const ID = '0123456789abcdef0123456789abcdef';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const source = { image: (id: string) => (id === ID ? JPEG : undefined) };
const DEV = 'http://localhost:5173';
const isApp = (origin: string) => origin === 'null' || origin === 'file://' || origin === DEV;
const url = (path: string) => `muxcode-image://${SNAPSHOT_HOST}${path}`;

describe('snapshotResponse', () => {
  it('leaves other hosts to the tool-image path', () => {
    expect(snapshotResponse(`muxcode-image://tool/${'a'.repeat(64)}.png`, null, source, isApp)).toBeUndefined();
    expect(snapshotResponse('not a url', null, source, isApp)).toBeUndefined();
  });

  it('serves a ready picture: image/jpeg, private cache, nosniff, Vary: Origin', async () => {
    const r = snapshotResponse(url(`/${ID}.jpg`), 'null', source, isApp)!;
    expect(r.status).toBe(200);
    expect(Buffer.from(await r.arrayBuffer())).toEqual(JPEG);
    expect(r.headers.get('content-type')).toBe('image/jpeg');
    expect(r.headers.get('cache-control')).toBe('private, max-age=600, immutable');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('vary')).toBe('Origin');
    expect(r.headers.get('access-control-allow-origin')).toBe('null');
    expect(r.headers.get('cross-origin-resource-policy')).toBeNull();
  });

  it('Access-Control-Allow-Origin only for the app\'s origin', () => {
    for (const origin of ['null', 'file://', DEV]) {
      expect(snapshotResponse(url(`/${ID}.jpg`), origin, source, isApp)!.headers.get('access-control-allow-origin'), origin).toBe(origin);
    }
    for (const origin of ['https://evil.example', 'http://localhost:5174', 'muxcode-image://snapshot']) {
      expect(snapshotResponse(url(`/${ID}.jpg`), origin, source, isApp)!.headers.get('access-control-allow-origin'), origin).toBeNull();
    }
    // A no-cors <img> load sends no Origin: the bytes, no ACAO.
    const plain = snapshotResponse(url(`/${ID}.jpg`), null, source, isApp)!;
    expect(plain.status).toBe(200);
    expect(plain.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('404 (with the same safe headers) for anything but a ready /<32 lowercase hex>.jpg', () => {
    for (const path of [
      '/../x.jpg', `/%2e%2e/${ID}x.jpg`, `/${ID.toUpperCase()}.jpg`, `/${ID}.png`, `/${ID}.jpeg`, `/a/${ID}.jpg`, `/${ID}.jpg/x`,
      `/${ID.slice(1)}.jpg`, `/${ID}0.jpg`, `/${'f'.repeat(32)}.jpg`, `/${ID}.jpg?v=1`, '/%E0%A4%A.jpg', '/',
    ]) {
      const r = snapshotResponse(url(path), 'null', source, isApp)!;
      expect(r.status, path).toBe(404);
      expect(r.headers.get('x-content-type-options'), path).toBe('nosniff');
      expect(r.headers.get('content-type'), path).toMatch(/^text\/plain/);
      expect(r.headers.get('cache-control'), path).toBe('no-store');
      expect(r.headers.get('vary'), path).toBe('Origin');
      expect(r.headers.get('access-control-allow-origin'), path).toBe('null');
    }
    expect(snapshotResponse(url(`/${ID}.jpg`), 'null', undefined, isApp)!.status).toBe(404);   // no snapshot service (preview mock)
    expect(snapshotResponse(url(`/${ID}.jpg`), 'https://evil.example', { image: () => undefined }, isApp)!.headers.get('access-control-allow-origin')).toBeNull();
  });
});
