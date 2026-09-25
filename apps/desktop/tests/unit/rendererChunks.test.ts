// The renderer's build output keeps three.js out of the entry bundle (DESIGN §6.1 "Agents view styles", Night shift): the Office view
// is a LAZY chunk like the Monaco CodeEditor (components/session/agents/office/OfficeSlot.tsx), so a session that never opens Office
// never downloads or parses three. A stray value import from the Office chunk into the main one would silently undo that; this
// builds the renderer (vite.renderer.config.ts, ~20 s) into a temp dir and reads what the page loads up front — the entry
// <script> and every modulepreload. three's error strings ("WebGLRenderer") survive minification, so they are the marker.
//
// With the Office view built (OFFICE_VIEW_BUILT in office/officeAvailability.ts), three must be reached through the OfficeView
// chunk — in it, or in a chunk it imports — and the GLB/PNG assets must be emitted as files (never inlined as data: URLs, which
// the renderer CSP and GLTFLoader handle badly; see office/assets/manifest.json). With the flag off (a build without Office) the lazy
// chunk must still exist on its own.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../..');
/**
 * office/officeAvailability.ts's flag, read from its source: this is a node-side test (tsconfig.node.json), which cannot import
 * renderer modules. Flipping the flag when the Office chunk lands turns on the three.js and asset assertions below.
 */
const OFFICE_VIEW_BUILT = /export const OFFICE_VIEW_BUILT\s*=\s*true\b/.test(
  readFileSync(path.join(ROOT, 'src/renderer/src/components/session/agents/office/officeAvailability.ts'), 'utf8'),
);
const THREE_MARKER = 'WebGLRenderer';
const BUILD_TIMEOUT = 240_000;

let out = '';
let html = '';
let assets: string[] = [];
/** What the page loads before any lazy import: the entry module and every modulepreload, as paths relative to `out`. */
let upFront: string[] = [];

const read = (rel: string) => readFileSync(path.join(out, rel), 'utf8');
const rel = (ref: string) => ref.replace(/^\.?\//, '');

beforeAll(async () => {
  out = mkdtempSync(path.join(tmpdir(), 'mux-renderer-chunks-'));
  await build({
    configFile: path.join(ROOT, 'vite.renderer.config.ts'),
    mode: 'production',
    logLevel: 'silent',
    build: { outDir: out, emptyOutDir: true, reportCompressedSize: false },
  });
  html = read('index.html');
  assets = readdirSync(path.join(out, 'assets'));
  const entry = [...html.matchAll(/<script\b[^>]*type="module"[^>]*\bsrc="([^"]+)"/g)].map((m) => rel(m[1]!));
  const preloads = [...html.matchAll(/<link\b[^>]*rel="modulepreload"[^>]*\bhref="([^"]+)"/g)].map((m) => rel(m[1]!));
  upFront = [...entry, ...preloads];
}, BUILD_TIMEOUT);

afterAll(() => {
  if (out) rmSync(out, { recursive: true, force: true });
});

describe('renderer chunks', () => {
  it('the entry and its modulepreloads carry no three.js', () => {
    expect(upFront.length).toBeGreaterThan(0);
    for (const file of upFront) {
      expect(existsSync(path.join(out, file)), file).toBe(true);
      expect(read(file).includes(THREE_MARKER), `${file} must not contain three.js`).toBe(false);
      expect(read(file).includes('data:model/gltf-binary'), `${file} must not inline a GLB`).toBe(false);
    }
  });

  it('the Office view is its own lazy chunk, not preloaded', () => {
    const office = assets.filter((f) => /^OfficeView-[\w-]+\.js$/.test(f));
    expect(office).toHaveLength(1);
    expect(upFront).not.toContain(`assets/${office[0]}`);
  });

  it.runIf(OFFICE_VIEW_BUILT)('three.js ships only in lazy chunks, and the office assets are emitted as files', () => {
    const js = assets.filter((f) => f.endsWith('.js'));
    const withThree = js.filter((f) => read(`assets/${f}`).includes(THREE_MARKER));
    expect(withThree.length).toBeGreaterThan(0);
    for (const f of withThree) expect(upFront).not.toContain(`assets/${f}`);
    // The OfficeView chunk carries three itself or imports the chunk that does: opening Office is what loads it.
    const office = js.find((f) => /^OfficeView-[\w-]+\.js$/.test(f))!;
    const officeSrc = read(`assets/${office}`);
    const reached = withThree.some((f) => f === office || officeSrc.includes(`./${f}`));
    expect(reached, `${office} must carry or import three (${withThree.join(', ')})`).toBe(true);
    for (const name of ['office-room', 'office-desk', 'office-agent']) {
      expect(assets.some((f) => f.startsWith(`${name}-`) && f.endsWith('.glb')), `${name}.glb`).toBe(true);
    }
    for (const name of ['office-city', 'office-room-lightmap', 'office-desk-lightmap', 'office-desk-glow', 'office-desk-shadow']) {
      expect(assets.some((f) => f.startsWith(`${name}-`) && f.endsWith('.png')), `${name}.png`).toBe(true);
    }
  });
});
