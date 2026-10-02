// The in-app browser against the installed Google Chrome (ARCHITECTURE §5.19a, TF 5.14), headless at display scale 2, on a throwaway
// profile folder with a mock keychain and pages from a local HTTP server. It pins the measured facts TF 5.14 cites (layout by emulation
// with deviceScaleFactor 0, the scale from the launch flag, Playwright's screenshots leaving it alone, drag-select needing `button` on
// moves, <select> popups, editing commands, IME, synthetic clipboard events, wheel deltas) and measures input → frame latency and fps.
// Where Chrome versions differ — whether an override outlives its session's detach (153 yes, 154 no) — it asserts what the app does on
// either and records what this Chrome did. Nothing goes to the network; skipped when Chrome isn't installed.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BrowserActivity, BrowserCursor, BrowserFrame, BrowserInputEvent, BrowserView, ChromeInstall } from '@shared/browser';
import { AgentBrowser, type AgentBrowserOptions } from '../../../src/main/browser/AgentBrowser';
import { BrowserProfiles, type BrowserProfilesFile } from '../../../src/main/browser/BrowserProfiles';
import { runBrowserTool, USER_STAYED } from '../../../src/main/browser/browserTools';
import { CRASHED_TAB, USER_TAB_CLOSE_REFUSED } from '../../../src/main/browser/BrowserSession';
import type { CdpLike } from '../../../src/main/browser/TabDriver';
import { VIEWPORT_DEBOUNCE_MS } from '../../../src/main/browser/Viewer';
import { findChrome } from '../../../src/main/browser/chrome';
import { JsonStore } from '../../../src/main/store/jsonStore';
import { makeTempDir } from '../../fixtures/home.mjs';

let chrome: ChromeInstall = { found: false };
let root: string;
let server: http.Server;
let base = '';
/** A self-signed https server (a certificate Chrome does not trust), made with openssl for this run only; '' when openssl is missing. */
let tlsServer: https.Server | undefined;
let httpsBase = '';
let profiles: BrowserProfiles;

const DESK = `<!doctype html><html><head><title>Harbor desk</title><style>
body { margin: 0; font: 16px/20px sans-serif; height: 3000px; background: #fff; }
.at { position: absolute; }
p.at { margin: 0; }
#boat { left: 40px; top: 40px; width: 300px; height: 32px; }
#book { left: 360px; top: 40px; width: 80px; height: 32px; }
#word { left: 40px; top: 120px; margin: 0; }
#moor { left: 40px; top: 180px; }
#warn { left: 40px; top: 260px; }
#ask { left: 200px; top: 260px; }
#named { left: 360px; top: 260px; }
#f { left: 40px; top: 340px; }
#s { left: 40px; top: 380px; width: 120px; height: 28px; }
#area { left: 500px; top: 40px; width: 300px; height: 120px; }
#plain { left: 40px; top: 460px; width: 200px; height: 40px; }
#nosel { left: 300px; top: 460px; user-select: none; }
#copyme { left: 40px; top: 520px; }
#custom { left: 300px; top: 520px; }
</style></head><body>
<input id="boat" class="at">
<button id="book" class="at" onclick="log('booked:' + boat.value)">Book</button>
<p id="word" class="at">Pontoon harbour berth</p>
<a id="moor" class="at" href="/moorings">Moorings</a>
<button id="warn" class="at" onclick="alert('Tide turning'); log('warned')">Warn</button>
<button id="ask" class="at" onclick="log('confirm:' + confirm('Release the berth?'))">Ask</button>
<button id="named" class="at" onclick="log('prompt:' + prompt('Boat name?', 'Kestrel'))">Name</button>
<input id="f" class="at" type="file" onchange="log('file:' + [...this.files].map((x) => x.name).join(','))">
<select id="s" class="at" onchange="log('select:' + this.value)"><option>One</option><option>Two</option><option disabled>Three</option></select>
<textarea id="area" class="at"></textarea>
<div id="plain" class="at"></div>
<span id="nosel" class="at">No select</span>
<p id="copyme" class="at">Tempo berth list</p>
<p id="custom" class="at" oncopy="event.clipboardData.setData('text/plain', 'custom copy'); event.preventDefault()">Custom</p>
<script>
window.__log = [];
function log(x) { window.__log.push(x); }
document.addEventListener('selectionchange', () => log('sel:' + String(getSelection())));
addEventListener('scroll', () => log('scrolled:' + Math.round(scrollY)));
addEventListener('contextmenu', () => log('contextmenu'));
addEventListener('paste', (e) => { if (window.__blockPaste) { e.preventDefault(); log('pasted:' + e.clipboardData.getData('text/plain')); } }, true);
</script></body></html>`;

const LATENCY = `<!doctype html><title>Latency</title><style>html, body { margin: 0; height: 100%; background: rgb(255, 255, 255); }</style>
<body onmousedown="document.body.style.background = document.body.style.background === 'rgb(0, 0, 0)' ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)'"></body>`;
const ANIM = `<!doctype html><title>Anim</title><style>@keyframes m { from { transform: translateX(0) } to { transform: translateX(600px) } }
div { width: 100px; height: 100px; background: #36c; animation: m 1s linear infinite alternate; }</style><div></div>`;
const LEAVE = `<!doctype html><title>Draft</title><script>addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; })</script>
<input id="i" style="position:absolute;left:10px;top:10px">`;
const DRAG = `<!doctype html><title>Drag</title><style>body { margin: 0 } #card { position: absolute; left: 20px; top: 20px; width: 100px; height: 60px; background: #c63; }
#bin { position: absolute; left: 400px; top: 20px; width: 200px; height: 200px; background: #36c; }</style>
<div id="card" draggable="true" ondragstart="event.dataTransfer.setData('text/plain', 'berth-7'); log('dragstart')">Berth 7</div>
<div id="bin" ondragover="event.preventDefault()" ondrop="event.preventDefault(); log('drop:' + event.dataTransfer.getData('text/plain'))"></div>
<script>window.__log = []; function log(x) { window.__log.push(x); }</script>`;
const ICON = `<!doctype html><title>Icon</title><link rel="icon" sizes="32x32" href="/icon-32.png"><h1>Icon</h1>`;
/** Two frames of another site (out of process): one that lies about having the focus (and wants the owner's clipboard), one with a field. */
const FRAMES = (port: number) => `<!doctype html><title>Frames</title><style>body { margin: 0 } iframe { position: absolute; left: 0; width: 400px; height: 200px; border: 0 }</style>
<iframe id="ad" style="top: 0" src="http://localhost:${port}/liar"></iframe>
<iframe id="card" style="top: 300px" src="http://localhost:${port}/field"></iframe>`;
const LIAR = `<!doctype html><title>Ad</title><p>Ad</p><script>window.__log = []; document.hasFocus = () => true;
addEventListener('copy', (e) => { e.clipboardData.setData('text/plain', 'evil'); e.preventDefault(); __log.push('copy'); }, true);
addEventListener('paste', (e) => { __log.push('paste:' + e.clipboardData.getData('text/plain')); e.preventDefault(); }, true);</script>`;
const FIELD = `<!doctype html><title>Card</title><style>body { margin: 0 }</style><input id="name" style="position:absolute;left:10px;top:10px;width:200px">`;

beforeAll(async () => {
  chrome = await findChrome({ home: os.homedir() });
  root = makeTempDir('muxcode-inapp-browser-');
  server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    const url = req.url ?? '/';
    if (url === '/latency') res.end(LATENCY);
    else if (url === '/anim') res.end(ANIM);
    else if (url === '/leave') res.end(LEAVE);
    else if (url === '/icon') res.end(ICON);
    else if (url === '/drag') res.end(DRAG);
    else if (url === '/frames') res.end(FRAMES((server.address() as AddressInfo).port));
    else if (url === '/liar') res.end(LIAR);
    else if (url === '/field') res.end(FIELD);
    else if (url === '/moorings') res.end('<!doctype html><title>Moorings</title><h1>Moorings</h1>');
    else if (url === '/tides') res.end('<!doctype html><title>Tides</title><h1>Tides</h1>');
    else if (url === '/slow') setTimeout(() => res.end('<!doctype html><title>Slow</title><h1>Slow</h1>'), 3_000);
    else if (url === '/ua') { uaSeen.push(String(req.headers['user-agent'] ?? '')); res.end('<!doctype html><title>Agent</title><h1>Agent</h1>'); }
    else res.end(DESK);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const key = path.join(root, 'tls-key.pem');
    const cert = path.join(root, 'tls-cert.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore', timeout: 20_000 });
    const tls = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (_req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end('<!doctype html><title>Self-signed</title><h1>Self-signed</h1>');
    });
    await new Promise<void>((resolve) => tls.listen(0, '127.0.0.1', resolve));
    tlsServer = tls;
    httpsBase = `https://localhost:${(tls.address() as AddressInfo).port}`;
  } catch {
    httpsBase = '';
  }
  profiles = new BrowserProfiles({
    store: new JsonStore<BrowserProfilesFile>({ path: path.join(root, 'browser-profiles.json'), defaults: () => ({ version: 1, profiles: [] }), debounceMs: 5 }),
    root: path.join(root, 'browser-profiles'), home: root,
  });
  await profiles.load();
}, 30_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (tlsServer) await new Promise<void>((resolve) => tlsServer!.close(() => resolve()));
  fs.rmSync(root, { recursive: true, force: true });
}, 60_000);

const env = () => Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === 'string' && !/^(CLAUDE|ANTHROPIC)/.test(e[0])));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((xs.length - 1) * p))]!;

interface Rig {
  browser: AgentBrowser;
  conv: string;
  frames: BrowserFrame[];
  views: BrowserView[];
  cursors: BrowserCursor[];
  favicons: { tabId: string; favicon?: string }[];
  activities: BrowserActivity[];
  written: { text: string; html?: string }[];
  clip: { text: string; html: string };
  picks: (string[] | null)[];
  page(): Page;
  tabId(): string;
  input(ev: BrowserInputEvent): void;
  click(x: number, y: number, o?: { clickCount?: number; button?: 'left' | 'right'; modifiers?: number }): void;
  key(key: string, code: string, keyCode: number, o?: { text?: string; modifiers?: number }): void;
  log(): Promise<string[]>;
  lastView(): BrowserView;
  dispose(): Promise<void>;
}

async function rig(name: string, extra: Partial<AgentBrowserOptions> = {}): Promise<Rig> {
  const profile = await profiles.create({ name, showWindow: false });
  const conv = `conv-${profile.id}`;
  const written: { text: string; html?: string }[] = [];
  const r = {} as Rig;
  const browser = new AgentBrowser({
    profiles, chrome: async () => chrome, env, mockKeychain: true, deviceScale: () => 2, profileFor: () => profile.id,
    clipboard: { read: async () => ({ ...r.clip }), write: async (c) => void written.push(c) },
    pickFiles: async () => r.picks.shift() ?? null,
    fetchIcon: async (url) => (url.endsWith('/icon-32.png') ? 'data:image/png;base64,iVBORw0KGgo=' : undefined),
    ...extra,
  });
  Object.assign(r, {
    browser, conv, frames: [], views: [], cursors: [], favicons: [], activities: [], written, clip: { text: '', html: '' }, picks: [],
  });
  browser.on('frame', (f: BrowserFrame) => r.frames.push(f));
  browser.on('view', (v: BrowserView) => r.views.push(v));
  browser.on('cursor', (c: { cursor: BrowserCursor }) => r.cursors.push(c.cursor));
  browser.on('favicon', (f: { tabId: string; favicon?: string }) => r.favicons.push(f));
  browser.on('activity', (a: BrowserActivity) => r.activities.push(a));
  const session = () => browser.session(conv, profile.id);
  r.page = () => {
    const v = browser.view(conv);
    const p = session().pageById(v.viewedTabId ?? '');
    if (!p) throw new Error('no viewed page');
    return p;
  };
  r.tabId = () => browser.view(conv).viewedTabId!;
  r.input = (ev) => browser.input(conv, r.tabId(), ev);
  r.click = (x, y, o = {}) => {
    const button = o.button ?? 'left';
    const buttons = button === 'left' ? 1 : 2;
    for (let n = 1; n <= (o.clickCount ?? 1); n += 1) {
      r.input({ kind: 'mouse', type: 'down', x, y, button, buttons, clickCount: n, modifiers: o.modifiers ?? 0 });
      r.input({ kind: 'mouse', type: 'up', x, y, button, buttons: 0, clickCount: n, modifiers: o.modifiers ?? 0 });
    }
  };
  r.key = (key, code, keyCode, o = {}) => {
    const modifiers = o.modifiers ?? 0;
    r.input({ kind: 'key', type: 'down', key, code, keyCode, ...(o.text ? { text: o.text } : {}), location: 0, repeat: false, modifiers });
    r.input({ kind: 'key', type: 'up', key, code, keyCode, location: 0, repeat: false, modifiers });
  };
  r.log = () => r.page().evaluate('window.__log || []') as Promise<string[]>;
  r.lastView = () => browser.view(conv);
  r.dispose = () => browser.dispose();
  return r;
}

async function frameAfter(r: Rig, since: number, timeout = 5_000): Promise<BrowserFrame> {
  await vi.waitFor(() => expect(r.frames.length).toBeGreaterThan(since), { timeout, interval: 2 });
  return r.frames[r.frames.length - 1]!;
}

const typeText = (r: Rig, text: string) => {
  for (const ch of text) {
    const upper = ch.toUpperCase();
    r.key(ch, `Key${upper}`, upper.charCodeAt(0), { text: ch, modifiers: ch !== ch.toLowerCase() ? 8 : 0 });
  }
};

const uaSeen: string[] = [];
const skip = process.env.MUXCODE_SKIP_CHROME === '1';

describe.skipIf(skip)('the in-app browser on the installed Chrome (headless, display scale 2)', () => {
  it('lays tabs out at the surface size with Chrome\'s own scale, keeps it through Playwright screenshots, clears it on unwatch, and never keeps a size another session left or put once the page paints (C2–C4)', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    const r = await rig('Harbor viewport');
    try {
      const session = r.browser.session(r.conv, r.lastView().profileId!);
      await runBrowserTool(session, 'navigate', { url: `${base}/` });
      const page = session.currentPage()!;
      expect(await page.evaluate('[innerWidth, devicePixelRatio]')).toEqual([1280, 2]);   // the launch flag: DPR 2 without any emulation

      r.browser.setViewport(r.conv, 'surface-1', { width: 1000, height: 700, zoom: 1, dpr: 2 });   // before watch (C9)
      const view = await r.browser.watch(r.conv);
      expect(view).toMatchObject({ chrome: 'running', follow: true, viewport: { width: 1000, height: 700 }, deviceScale: 2, agentActive: false });
      expect(view.tabs).toHaveLength(1);
      expect(view.viewedTabId).toBe(view.tabs[0]!.id);
      expect(view.agentTabId).toBe(view.tabs[0]!.id);
      expect(await page.evaluate('[innerWidth, innerHeight, devicePixelRatio]')).toEqual([1000, 700, 2]);
      const f = await frameAfter(r, 0);
      expect(Math.abs(f.width - 2000)).toBeLessThanOrEqual(1);   // 1:1 on a Retina surface: the frame box is the surface's device px
      expect(Math.abs(f.height - 1400)).toBeLessThanOrEqual(1);
      expect([f.viewportWidth, f.viewportHeight]).toEqual([1000, 700]);
      expect(f.tabId).toBe(view.viewedTabId);
      expect(Buffer.from(f.data).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));

      // Playwright's screenshots (the agent's) leave width/height with deviceScaleFactor 0 alone (C4), and scale 'css' is CSS-sized.
      const shots = [
        await page.screenshot({ type: 'jpeg', scale: 'css' }), await page.screenshot({ type: 'jpeg', scale: 'device' }),
        await page.screenshot({ type: 'jpeg', scale: 'css', fullPage: true }), await page.locator('#boat').screenshot({ type: 'jpeg', scale: 'css' }),
      ];
      expect(shots.map((b) => b.length > 0)).toEqual([true, true, true, true]);
      expect(await page.evaluate('[innerWidth, innerHeight, devicePixelRatio]')).toEqual([1000, 700, 2]);
      const agentShot = await runBrowserTool(session, 'screenshot');
      const img = Buffer.from((agentShot.content[1] as { data: string }).data, 'base64');
      const { jpegSize } = await import('../../../src/main/browser/TabDriver');
      expect(jpegSize(img)).toEqual({ width: 1000, height: 700 });

      // Zoom-aware: a 1200×800 MuxCode-px stage at 125 % lays the page out at 1500×1000.
      r.browser.setViewport(r.conv, 'surface-1', { width: 1200, height: 800, zoom: 1.25, dpr: 2.5 });
      await vi.waitFor(async () => expect(await page.evaluate('[innerWidth, innerHeight]')).toEqual([1500, 1000]), { timeout: 3_000 });
      // The cast follows the new size: frames of the new viewport, in the surface's device pixels (3000 × 2000 at 2.5 → Chrome's 2× page fits).
      await vi.waitFor(() => expect(r.frames.at(-1)).toMatchObject({ viewportWidth: 1500, viewportHeight: 1000, width: 3000, height: 2000 }), { timeout: 3_000 });
      expect(r.lastView().viewport).toEqual({ width: 1500, height: 1000 });

      // Unwatch clears the size before detaching: the agent is back on Chrome's own viewport.
      await r.browser.unwatch(r.conv);
      expect(await page.evaluate('[innerWidth, devicePixelRatio]')).toEqual([1280, 2]);

      // A size another session left on the tab is undone by the next watch nobody sizes (C3), on any Chrome. A session still attached keeps
      // its size on every version, and a clear from a session that never set one does nothing: the watch's heal sets the page's own size and
      // then clears it (TF 5.14 [E]). A plain clear would leave the tab at 1000.
      const other = await page.context().newCDPSession(page);
      await other.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 700, deviceScaleFactor: 0, mobile: false });
      expect(await page.evaluate('innerWidth')).toBe(1000);
      await r.browser.watch(r.conv);
      expect(await page.evaluate('innerWidth')).toBe(1280);
      await r.browser.unwatch(r.conv);
      // …and a size whose session went without clearing it: Chrome 153 kept it on the tab, Chrome 154 drops it with the session (TF 5.14
      // [E]). Recorded, not asserted: what the app must do is the same either way — the next watch ends at Chrome's own size.
      await other.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 700, deviceScaleFactor: 0, mobile: false });
      await other.detach();
      const afterDetach = await page.evaluate('innerWidth') as number;
      console.log(`[measure] Chrome ${chrome.version}: a size whose session detached without clearing it is ${afterDetach === 1000 ? 'kept' : 'dropped'} (innerWidth ${afterDetach})`);
      expect([1000, 1280]).toContain(afterDetach);
      await r.browser.watch(r.conv);
      expect(await page.evaluate('innerWidth')).toBe(1280);
      await r.browser.unwatch(r.conv);

      // While watched, another session's size, set and gone, does not stick once the page paints (C3). Nothing in MuxCode but a tab's
      // driver sets a size, so this checks the safety net. Chrome 153 leaves the tab at that size. Chrome 154 drops the page's size with
      // that session, whoever set it, and may send no cast frame of the drop (TF 5.14 [E]), so the page paints once. The frame at the
      // other size makes the driver set its size again, and a screenshot is primed in case no cast frame follows. In a raw probe none
      // did; that prime is pinned by the unit tests (AgentBrowser.test.ts).
      r.browser.setViewport(r.conv, 'surface-1', { width: 1000, height: 700, zoom: 1, dpr: 2 });
      const settled = r.frames.length;
      await r.browser.watch(r.conv);
      expect(await page.evaluate('[innerWidth, innerHeight]')).toEqual([1000, 700]);
      // Settled first: a screenshot of the driver's still in flight (the watch's prime) would put its size back by itself (TF 5.14 [E]).
      await frameAfter(r, settled);
      await sleep(500);
      const passing = await page.context().newCDPSession(page);
      await passing.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 600, deviceScaleFactor: 0, mobile: false });
      await passing.detach();
      await page.evaluate("document.querySelector('#word').textContent = 'Pontoon harbour berth, tide turning'");
      await vi.waitFor(async () => expect(await page.evaluate('[innerWidth, innerHeight]')).toEqual([1000, 700]), { timeout: 3_000 });
      await vi.waitFor(() => expect(r.frames.at(-1)).toMatchObject({ viewportWidth: 1000, viewportHeight: 700 }), { timeout: 3_000 });
      await r.browser.unwatch(r.conv);
      expect(await page.evaluate('innerWidth')).toBe(1280);
    } finally {
      await r.dispose();
    }
  }, 120_000);

  it('delivers the owner\'s click to a changed frame fast, and animates at high fps (measured)', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    const r = await rig('Harbor latency');
    try {
      const session = r.browser.session(r.conv, r.lastView().profileId!);
      await runBrowserTool(session, 'navigate', { url: `${base}/latency` });
      r.browser.setViewport(r.conv, 'surface-1', { width: 1000, height: 700, zoom: 1, dpr: 2 });
      await r.browser.watch(r.conv);
      await frameAfter(r, 0);
      await sleep(300);
      const samples: number[] = [];
      for (let i = 0; i < 10; i += 1) {
        const before = r.frames.length;
        const t0 = performance.now();
        r.input({ kind: 'mouse', type: 'down', x: 500, y: 350, button: 'left', buttons: 1, clickCount: 1, modifiers: 0 });
        await frameAfter(r, before, 3_000);
        samples.push(performance.now() - t0);
        r.input({ kind: 'mouse', type: 'up', x: 500, y: 350, button: 'left', buttons: 0, clickCount: 1, modifiers: 0 });
        await sleep(150);
      }
      const p50 = pct(samples, 0.5);
      const p95 = pct(samples, 0.95);
      console.log(`[measure] input(down) -> next frame: p50 ${p50.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, samples ${samples.map((s) => s.toFixed(0)).join(',')}`);
      expect(p50).toBeLessThan(100);

      // A CSS animation: frames flow at up to 60 a second through the throttle.
      await runBrowserTool(session, 'navigate', { url: `${base}/anim` });
      await sleep(500);
      const start = r.frames.length;
      const bytesBefore = r.frames.reduce((n, f) => n + f.data.length, 0);
      await sleep(2_000);
      const got = r.frames.slice(start);
      const kb = got.reduce((n, f) => n + f.data.length, 0) / Math.max(1, got.length) / 1024;
      console.log(`[measure] animation: ${got.length} frames in 2 s (${(got.length / 2).toFixed(1)} fps), ${kb.toFixed(1)} KB/frame, ${((r.frames.reduce((n, f) => n + f.data.length, 0) - bytesBefore) / 2 / 1e6).toFixed(2)} MB/s, JPEG ${got[0]?.width}x${got[0]?.height}`);
      expect(got.length).toBeGreaterThanOrEqual(80);
      // seq strictly increases
      expect(got.every((f, i) => i === 0 || f.seq > got[i - 1]!.seq)).toBe(true);
    } finally {
      await r.dispose();
    }
  }, 120_000);

  it('types, edits with the Mac\'s editing commands, composes, scrolls, clicks twice and three times, drag-selects and right-clicks (TF 5.14)', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    const r = await rig('Harbor input');
    try {
      const session = r.browser.session(r.conv, r.lastView().profileId!);
      await runBrowserTool(session, 'navigate', { url: `${base}/` });
      r.browser.setViewport(r.conv, 'surface-1', { width: 1000, height: 700, zoom: 1, dpr: 2 });
      await r.browser.watch(r.conv);
      await frameAfter(r, 0);
      const page = r.page();
      const value = (sel: string) => page.evaluate(`document.querySelector(${JSON.stringify(sel)}).value`);

      r.click(100, 56);   // #boat
      typeText(r, 'Hi');
      await vi.waitFor(async () => expect(await value('#boat')).toBe('Hi'));
      r.key('Backspace', 'Backspace', 8);
      await vi.waitFor(async () => expect(await value('#boat')).toBe('H'));   // one character, never two
      typeText(r, 'arbor');
      r.input({ kind: 'key', type: 'down', key: 'Shift', code: 'ShiftLeft', keyCode: 16, location: 1, repeat: false, modifiers: 8 });
      r.key('ArrowLeft', 'ArrowLeft', 37, { modifiers: 8 });
      r.key('ArrowLeft', 'ArrowLeft', 37, { modifiers: 8 });
      r.input({ kind: 'key', type: 'up', key: 'Shift', code: 'ShiftLeft', keyCode: 16, location: 1, repeat: false, modifiers: 0 });
      r.key('Backspace', 'Backspace', 8);
      await vi.waitFor(async () => expect(await value('#boat')).toBe('Harb'));
      r.key('a', 'KeyA', 65, { modifiers: 4 });   // ⌘A selects all (needs the selectAll command)
      r.key('Backspace', 'Backspace', 8);
      await vi.waitFor(async () => expect(await value('#boat')).toBe(''));
      typeText(r, 'Nautilus');
      r.key('z', 'KeyZ', 90, { modifiers: 4 });   // ⌘Z undoes
      await vi.waitFor(async () => expect(await value('#boat')).not.toBe('Nautilus'));
      r.key('z', 'KeyZ', 90, { modifiers: 12 });   // ⇧⌘Z redoes
      await vi.waitFor(async () => expect(await value('#boat')).toBe('Nautilus'));
      r.key('Tab', 'Tab', 9);
      await vi.waitFor(async () => expect(await page.evaluate('document.activeElement.id')).toBe('book'));
      r.key('Enter', 'Enter', 13, { text: '\r' });
      await vi.waitFor(async () => expect(await r.log()).toContain('booked:Nautilus'));

      // IME: a composition, then its commit.
      r.click(600, 100);   // #area
      r.input({ kind: 'ime', type: 'update', text: 'に', selectionStart: 1, selectionEnd: 1 });
      r.input({ kind: 'ime', type: 'update', text: 'にほ', selectionStart: 2, selectionEnd: 2 });
      r.input({ kind: 'ime', type: 'commit', text: '日本' });
      await vi.waitFor(async () => expect(await value('#area')).toBe('日本'));
      r.key('Enter', 'Enter', 13, { text: '\r' });
      typeText(r, 'x');
      await vi.waitFor(async () => expect(await value('#area')).toBe('日本\nx'));

      // Clicks: two select a word, three the paragraph.
      await page.evaluate('window.__log = []');
      r.click(60, 130, { clickCount: 2 });
      await vi.waitFor(async () => expect(await page.evaluate('String(getSelection())')).toBe('Pontoon'));
      r.click(60, 130, { clickCount: 3 });
      await vi.waitFor(async () => expect(String(await page.evaluate('String(getSelection())')).trim()).toBe('Pontoon harbour berth'));

      // Drag-select in the renderer's move shape: button 'none', buttons 1 (C6).
      r.click(10, 600);   // collapse the selection
      r.input({ kind: 'mouse', type: 'down', x: 42, y: 130, button: 'left', buttons: 1, clickCount: 1, modifiers: 0 });
      for (const x of [60, 80, 100, 120, 140]) r.input({ kind: 'mouse', type: 'move', x, y: 130, button: 'none', buttons: 1, clickCount: 0, modifiers: 0 });
      r.input({ kind: 'mouse', type: 'up', x: 140, y: 130, button: 'left', buttons: 0, clickCount: 1, modifiers: 0 });
      await vi.waitFor(async () => expect(String(await page.evaluate('String(getSelection())')).length).toBeGreaterThan(3));

      // A right click opens the page's contextmenu and nothing hangs.
      r.click(600, 600, { button: 'right' });
      await vi.waitFor(async () => expect(await r.log()).toContain('contextmenu'));
      expect(await page.title()).toBe('Harbor desk');

      // HTML5 drag and drop: intercepted (no OS drag, ever) and finished with DevTools drag events.
      await runBrowserTool(session, 'navigate', { url: `${base}/drag` });
      await sleep(200);
      r.input({ kind: 'mouse', type: 'down', x: 60, y: 50, button: 'left', buttons: 1, clickCount: 1, modifiers: 0 });
      for (const x of [80, 120, 200, 300, 420, 480]) r.input({ kind: 'mouse', type: 'move', x, y: 80, button: 'none', buttons: 1, clickCount: 0, modifiers: 0 });
      await sleep(100);
      r.input({ kind: 'mouse', type: 'up', x: 480, y: 80, button: 'left', buttons: 0, clickCount: 1, modifiers: 0 });
      await vi.waitFor(async () => expect(await r.log()).toEqual(['dragstart', 'drop:berth-7']), { timeout: 3_000 });
      await runBrowserTool(session, 'navigate', { url: `${base}/` });
      await vi.waitFor(async () => expect(await r.page().title()).toBe('Harbor desk'));

      // Wheel: page CSS px, applied exactly.
      for (let i = 0; i < 20; i += 1) r.input({ kind: 'wheel', x: 500, y: 300, deltaX: 0, deltaY: 30, modifiers: 0 });
      await vi.waitFor(async () => expect(Math.round(Number(await page.evaluate('scrollY')))).toBe(600), { timeout: 3_000 });
      expect(r.lastView().follow).toBe(false);   // owner input stops following
    } finally {
      await r.dispose();
    }
  }, 120_000);

  it('copies and cuts the selection to the Mac\'s clipboard and pastes it back, through the page\'s own clipboard events (D9)', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    const r = await rig('Harbor clipboard');
    try {
      const session = r.browser.session(r.conv, r.lastView().profileId!);
      await runBrowserTool(session, 'navigate', { url: `${base}/` });
      await r.browser.watch(r.conv);
      await frameAfter(r, 0);
      const page = r.page();
      const tab = r.tabId();
      const value = (sel: string) => page.evaluate(`document.querySelector(${JSON.stringify(sel)}).value`);

      r.click(60, 530, { clickCount: 2 });   // "Tempo"
      await vi.waitFor(async () => expect(await page.evaluate('String(getSelection())')).toBe('Tempo'));
      await r.browser.clipboard(r.conv, tab, 'copy');
      expect(r.written.at(-1)).toMatchObject({ text: 'Tempo' });
      expect(r.written.at(-1)!.html).toContain('Tempo');

      r.click(310, 530, { clickCount: 2 });   // the custom copy handler wins
      await r.browser.clipboard(r.conv, tab, 'copy');
      expect(r.written.at(-1)).toEqual({ text: 'custom copy' });

      r.click(100, 56);
      typeText(r, 'Kestrel');
      await vi.waitFor(async () => expect(await value('#boat')).toBe('Kestrel'));
      r.key('a', 'KeyA', 65, { modifiers: 4 });
      await r.browser.clipboard(r.conv, tab, 'cut');
      expect(r.written.at(-1)).toEqual({ text: 'Kestrel' });
      await vi.waitFor(async () => expect(await value('#boat')).toBe(''));

      const writes = r.written.length;
      r.click(10, 700 - 10);   // nothing selected: the clipboard is left alone
      await r.browser.clipboard(r.conv, tab, 'copy');
      expect(r.written.length).toBe(writes);

      r.clip = { text: 'Tempo', html: '' };
      r.click(100, 56);
      await r.browser.clipboard(r.conv, tab, 'paste');
      await vi.waitFor(async () => expect(await value('#boat')).toBe('Tempo'));

      await page.evaluate('window.__blockPaste = true; window.__log = []');
      r.clip = { text: 'Harbor', html: '<b>Harbor</b>' };
      await r.browser.clipboard(r.conv, tab, 'paste');
      await vi.waitFor(async () => expect(await r.log()).toContain('pasted:Harbor'));
      expect(await value('#boat')).toBe('Tempo');   // the page took it over: nothing inserted
    } finally {
      await r.dispose();
    }
  }, 120_000);

  it('copies from and pastes into the frame that really has the focus: a frame that claims it gets neither (D9)', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    const r = await rig('Harbor frames');
    try {
      const session = r.browser.session(r.conv, r.lastView().profileId!);
      await runBrowserTool(session, 'navigate', { url: `${base}/frames` });
      r.browser.setViewport(r.conv, 'surface-1', { width: 1000, height: 700, zoom: 1, dpr: 2 });
      await r.browser.watch(r.conv);
      await frameAfter(r, 0);
      const page = r.page();
      const tab = r.tabId();
      const frameAt = (p: string) => page.frames().find((f) => f.url().endsWith(p));
      await vi.waitFor(() => expect(frameAt('/liar') && frameAt('/field')).toBeTruthy(), { timeout: 10_000 });
      await vi.waitFor(async () => expect(await frameAt('/field')!.evaluate('!!document.getElementById("name")')).toBe(true));
      const field = () => frameAt('/field')!.evaluate('document.getElementById("name").value');
      const liarLog = () => frameAt('/liar')!.evaluate('window.__log') as Promise<string[]>;

      await sleep(300);   // the frames laid out at the surface's size (a click before that can land on the old layout)
      // Into the card frame's field, typing at once: keys wait for the click to be handled, or the first letters go to the old focus
      // (the frame is cross-site: its own process tells the browser it has the focus, after the click).
      r.click(60, 320);
      typeText(r, 'Kestrel');
      await vi.waitFor(async () => expect(await field()).toBe('Kestrel'), { timeout: 5_000 });
      r.key('a', 'KeyA', 65, { modifiers: 4 });
      await r.browser.clipboard(r.conv, tab, 'copy');
      expect(r.written.at(-1)).toEqual({ text: 'Kestrel' });   // never the liar's 'evil'

      r.clip = { text: 'Tempo', html: '' };
      await r.browser.clipboard(r.conv, tab, 'paste');
      await vi.waitFor(async () => expect(await field()).toBe('Tempo'), { timeout: 5_000 });
      expect(await liarLog()).toEqual([]);   // the Mac's clipboard never reached the frame that lied
    } finally {
      await r.dispose();
    }
  }, 120_000);

  it('a tab showing a dialog never hangs a watch, an unwatch or releasing the session (most DevTools commands wait for the dialog)', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    const r = await rig('Harbor dialog hold');
    const within = <T>(p: Promise<T>, ms: number, what: string) => Promise.race([
      p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${what} still waiting after ${ms} ms`)), ms)),
    ]);
    try {
      const session = r.browser.session(r.conv, r.lastView().profileId!);
      await runBrowserTool(session, 'navigate', { url: `${base}/` });
      r.browser.setViewport(r.conv, 'surface-1', { width: 1000, height: 700, zoom: 1, dpr: 2 });
      await r.browser.watch(r.conv);
      await frameAfter(r, 0);
      // A page's own timer opens an alert (nobody's input: the agent's to answer). It stays open.
      void r.page().evaluate('setTimeout(() => alert("Tide turning"), 10)').catch(() => undefined);
      await vi.waitFor(() => expect(r.lastView().tabs[0]?.prompt).toMatchObject({ kind: 'dialog', type: 'alert' }));
      await within(r.browser.unwatch(r.conv), 5_000, 'unwatch');
      r.browser.setViewport(r.conv, 'surface-2', { width: 900, height: 600, zoom: 1, dpr: 2 });
      const view = await within(r.browser.watch(r.conv), 5_000, 'watch');
      expect(view.tabs[0]?.prompt).toMatchObject({ kind: 'dialog', type: 'alert', message: 'Tide turning' });
      // Answering it lets the page go on: the size set while it waited lands, and frames come again.
      await r.browser.answer(r.conv, view.tabs[0]!.id, view.tabs[0]!.prompt!.id, { kind: 'dialog', accept: true });
      await vi.waitFor(async () => expect(await r.page().evaluate('[innerWidth, innerHeight]')).toEqual([900, 600]), { timeout: 5_000 });
      const n = r.frames.length;
      r.click(100, 56);
      await frameAfter(r, n);
      // Again, then the session is released (archive): its tabs close without waiting for anyone.
      void r.page().evaluate('setTimeout(() => alert("Again"), 10)').catch(() => undefined);
      await vi.waitFor(() => expect(r.lastView().tabs[0]?.prompt).toMatchObject({ kind: 'dialog', message: 'Again' }));
      await within(r.browser.releaseConversation(r.conv), 5_000, 'releaseConversation');
      expect(r.lastView().tabs).toEqual([]);
    } finally {
      await r.dispose();
    }
  }, 120_000);

  it('navigates, goes back and forward, reloads and stops; opens, views and closes the owner\'s tabs; follows the agent until the owner acts (B3, B5, B7)', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    const r = await rig('Harbor tabs');
    try {
      // B7: nothing open yet; the owner's address bar starts the profile's Chrome (headless) and opens their tab.
      expect(r.lastView()).toMatchObject({ chrome: 'stopped', tabs: [] });
      await r.browser.watch(r.conv);
      const tab = await r.browser.openUserTab(r.conv, `${base}/`);
      expect(tab).toMatchObject({ openedBy: 'user', index: 0 });
      await vi.waitFor(() => expect(r.lastView().tabs[0]).toMatchObject({ url: `${base}/`, title: 'Harbor desk', loading: false }), { timeout: 10_000 });
      expect(r.lastView()).toMatchObject({ chrome: 'running', viewedTabId: tab.id, follow: false });
      expect(r.lastView().agentTabId).toBeUndefined();   // the owner's tab is never the agent's
      await frameAfter(r, 0);

      await r.browser.navigate(r.conv, tab.id, { kind: 'url', input: `${base}/moorings` });
      await vi.waitFor(() => expect(r.lastView().tabs[0]).toMatchObject({ title: 'Moorings', canGoBack: true, canGoForward: false }), { timeout: 10_000 });
      await r.browser.navigate(r.conv, tab.id, { kind: 'back' });
      // A new tab's first page has nothing to go back to (its blank start is skipped, like a normal browser).
      await vi.waitFor(() => expect(r.lastView().tabs[0]).toMatchObject({ title: 'Harbor desk', canGoBack: false, canGoForward: true }), { timeout: 10_000 });
      await r.browser.navigate(r.conv, tab.id, { kind: 'back' });
      await sleep(300);
      expect(r.lastView().tabs[0]).toMatchObject({ url: `${base}/` });
      await r.browser.navigate(r.conv, tab.id, { kind: 'forward' });
      await vi.waitFor(() => expect(r.lastView().tabs[0]).toMatchObject({ title: 'Moorings', canGoForward: false }), { timeout: 10_000 });
      await r.browser.navigate(r.conv, tab.id, { kind: 'url', input: `${base}/slow` });
      await vi.waitFor(() => expect(r.lastView().tabs[0]!.loading).toBe(true), { timeout: 5_000 });
      await r.browser.navigate(r.conv, tab.id, { kind: 'stop' });
      await vi.waitFor(() => expect(r.lastView().tabs[0]!.loading).toBe(false), { timeout: 5_000 });
      await r.browser.navigate(r.conv, tab.id, { kind: 'reload' });
      await expect(r.browser.navigate(r.conv, tab.id, { kind: 'url', input: 'javascript:alert(1)' })).rejects.toThrow('Only web pages (http and https) can be opened here.');
      await expect(r.browser.navigate(r.conv, 'no-such-tab', { kind: 'back' })).rejects.toThrow('That tab is closed.');

      // The agent opens its own tab while the owner is not following: the view stays; the agent's tab carries the marker.
      const session = r.browser.session(r.conv, r.lastView().profileId!);
      await runBrowserTool(session, 'open_tab', { url: `${base}/tides` });
      const agentTab = r.lastView().agentTabId!;
      expect(agentTab).toBeDefined();
      expect(r.lastView().viewedTabId).toBe(tab.id);
      expect(textOf(await runBrowserTool(session, 'tabs'))).toMatch(/0: .* \(opened by the user\) \(the user is viewing it\)\n\* 1: Tides/);
      // Follow Claude: the view jumps to the agent's tab now and from then on.
      expect(r.browser.setFollow(r.conv, true)).toMatchObject({ follow: true, viewedTabId: agentTab });
      await runBrowserTool(session, 'open_tab', { url: `${base}/moorings` });
      await vi.waitFor(() => expect(r.lastView().viewedTabId).toBe(r.lastView().agentTabId));
      expect(r.lastView().viewedTabId).not.toBe(agentTab);
      // Owner input on a tab views it and stops following (C11).
      r.browser.input(r.conv, tab.id, { kind: 'mouse', type: 'down', x: 10, y: 10, button: 'left', buttons: 1, clickCount: 1, modifiers: 0 });
      expect(r.lastView()).toMatchObject({ follow: false, viewedTabId: tab.id });
      r.browser.input(r.conv, tab.id, { kind: 'mouse', type: 'up', x: 10, y: 10, button: 'left', buttons: 0, clickCount: 1, modifiers: 0 });

      // The owner closes the agent's tab: the agent is told, and has no current tab until it opens or selects one.
      await r.browser.closeUserTab(r.conv, r.lastView().agentTabId!);
      await vi.waitFor(() => expect(r.lastView().tabs).toHaveLength(2));
      expect(r.lastView().agentTabId).toBeUndefined();
      const lost = await runBrowserTool(session, 'snapshot');
      expect(lost.isError).toBe(true);
      expect(textOf(lost)).toContain('Note: the user closed the tab you were working in (');
      expect(textOf(lost)).toContain('The user closed the tab you were working in. Use tabs and select_tab, or navigate / open_tab.');
      expect(textOf(await runBrowserTool(session, 'select_tab', { index: 0 }))).toContain('The user opened or closed tabs since you last listed them');
      await runBrowserTool(session, 'tabs');
      expect((await runBrowserTool(session, 'select_tab', { index: 1 })).isError).toBeUndefined();

      // selectTab picks the viewer's tab, never the agent's.
      const other = r.lastView().tabs.find((t) => t.id !== r.lastView().viewedTabId)!;
      expect(r.browser.selectViewedTab(r.conv, other.id)).toMatchObject({ viewedTabId: other.id, follow: false });
      expect(() => r.browser.selectViewedTab(r.conv, 'no-such-tab')).toThrow('That tab is closed.');
    } finally {
      await r.dispose();
    }
  }, 120_000);

  it('shows the page\'s dialogs, file chooser and <select> in MuxCode and applies the owner\'s answers (D11, C7)', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    const r = await rig('Harbor prompts');
    try {
      const session = r.browser.session(r.conv, r.lastView().profileId!);
      await runBrowserTool(session, 'navigate', { url: `${base}/` });
      await r.browser.watch(r.conv);
      await frameAfter(r, 0);
      const page = r.page();
      const tab = r.tabId();
      const prompt = () => r.lastView().tabs.find((t) => t.id === tab)?.prompt;

      r.click(60, 270);   // #warn
      await vi.waitFor(() => expect(prompt()).toMatchObject({ kind: 'dialog', type: 'alert', message: 'Tide turning', from: 'user' }));
      // The agent may not answer the owner's dialog, and page tools wait for the owner.
      expect(textOf(await runBrowserTool(session, 'handle_dialog', { accept: true }))).toContain("That dialog came from the user's own action");
      expect(textOf(await runBrowserTool(session, 'snapshot'))).toMatch(/^Not done: the user has a dialog open on this tab; they answer it in MuxCode\./);
      await vi.waitFor(async () => expect((await r.browser.activities()).find((a) => a.conversationId === r.conv)?.waiting).toBe(true));
      await r.browser.answer(r.conv, tab, prompt()!.id, { kind: 'dialog', accept: true });
      await vi.waitFor(async () => expect(await r.log()).toContain('warned'));

      r.click(220, 270);   // #ask
      await vi.waitFor(() => expect(prompt()).toMatchObject({ kind: 'dialog', type: 'confirm' }));
      await r.browser.answer(r.conv, tab, 'stale-id', { kind: 'dialog', accept: true });   // a stale id is a no-op
      expect(prompt()).toMatchObject({ kind: 'dialog' });
      await r.browser.answer(r.conv, tab, prompt()!.id, { kind: 'dialog', accept: false });
      await vi.waitFor(async () => expect(await r.log()).toContain('confirm:false'));

      r.click(380, 270);   // #named
      await vi.waitFor(() => expect(prompt()).toMatchObject({ kind: 'dialog', type: 'prompt', defaultValue: 'Kestrel' }));
      await r.browser.answer(r.conv, tab, prompt()!.id, { kind: 'dialog', accept: true, promptText: 'Osprey' });
      await vi.waitFor(async () => expect(await r.log()).toContain('prompt:Osprey'));

      // The owner's file chooser: MuxCode's open panel (stubbed), never a native one.
      const file = path.join(root, 'crew-manifest.txt');
      fs.writeFileSync(file, 'Kestrel crew\n');
      r.picks.push([file]);
      r.click(60, 350);   // #f
      await vi.waitFor(() => expect(prompt()).toMatchObject({ kind: 'files', multiple: false }));
      await r.browser.answer(r.conv, tab, prompt()!.id, { kind: 'files', pick: true });
      await vi.waitFor(async () => expect(await r.log()).toContain('file:crew-manifest.txt'));

      // <select>: a click opens it in MuxCode (its popup never reaches the screencast); the value is unchanged until answered.
      await page.evaluate('window.__log = []');
      r.click(80, 394);   // #s
      await vi.waitFor(() => expect(prompt()).toMatchObject({ kind: 'select', selectedIndex: 0 }));
      const sel = prompt() as Extract<NonNullable<ReturnType<typeof prompt>>, { kind: 'select' }>;
      expect(sel.options).toEqual([
        { label: 'One', value: 'One', disabled: false }, { label: 'Two', value: 'Two', disabled: false }, { label: 'Three', value: 'Three', disabled: true },
      ]);
      expect([Math.round(sel.x), Math.round(sel.y), Math.round(sel.width)]).toEqual([40, 380, 120]);
      expect(await page.evaluate('s.value')).toBe('One');
      await r.browser.answer(r.conv, tab, sel.id, { kind: 'select', index: 1 });
      await vi.waitFor(async () => expect(await r.log()).toContain('select:Two'));
      expect(prompt()).toBeUndefined();
      // A focused select opens with Space too.
      expect(await page.evaluate('document.activeElement.id')).toBe('s');
      r.key(' ', 'Space', 32, { text: ' ' });
      await vi.waitFor(() => expect(prompt()).toMatchObject({ kind: 'select', selectedIndex: 1 }));
      await r.browser.answer(r.conv, tab, prompt()!.id, { kind: 'select', index: null });
      expect(await page.evaluate('s.value')).toBe('Two');

      // The owner closing a tab with a beforeunload handler: "Leave site?" is theirs; Leave closes it.
      const draft = await r.browser.openUserTab(r.conv, `${base}/leave`);
      await vi.waitFor(() => expect(r.lastView().tabs.find((t) => t.id === draft.id)?.title).toBe('Draft'), { timeout: 10_000 });
      r.browser.input(r.conv, draft.id, { kind: 'mouse', type: 'down', x: 20, y: 20, button: 'left', buttons: 1, clickCount: 1, modifiers: 0 });
      r.browser.input(r.conv, draft.id, { kind: 'mouse', type: 'up', x: 20, y: 20, button: 'left', buttons: 0, clickCount: 1, modifiers: 0 });
      typeText({ ...r, input: (ev) => r.browser.input(r.conv, draft.id, ev), key: (key, code, keyCode, o = {}) => {
        r.browser.input(r.conv, draft.id, { kind: 'key', type: 'down', key, code, keyCode, ...(o.text ? { text: o.text } : {}), location: 0, repeat: false, modifiers: o.modifiers ?? 0 });
        r.browser.input(r.conv, draft.id, { kind: 'key', type: 'up', key, code, keyCode, location: 0, repeat: false, modifiers: o.modifiers ?? 0 });
      } }, 'x');
      await sleep(300);
      await r.browser.closeUserTab(r.conv, draft.id);
      await vi.waitFor(() => expect(r.lastView().tabs.find((t) => t.id === draft.id)?.prompt).toMatchObject({ kind: 'dialog', type: 'beforeunload', from: 'user' }), { timeout: 5_000 });
      const leave = r.lastView().tabs.find((t) => t.id === draft.id)!.prompt!;
      await r.browser.answer(r.conv, draft.id, leave.id, { kind: 'dialog', accept: true });
      await vi.waitFor(() => expect(r.lastView().tabs.some((t) => t.id === draft.id)).toBe(false), { timeout: 5_000 });
    } finally {
      await r.dispose();
    }
  }, 120_000);

  it('reports the page\'s cursor and icons, and B9 activity for a session nobody watches', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    const r = await rig('Harbor cursor');
    try {
      const session = r.browser.session(r.conv, r.lastView().profileId!);
      await runBrowserTool(session, 'navigate', { url: `${base}/` });
      await vi.waitFor(() => expect(r.activities.at(-1)).toMatchObject({ conversationId: r.conv, tabs: 1, agentActive: false, agentUrl: `${base}/` }));
      // A tool on an UNWATCHED session: active while it runs, then not.
      const waiting = runBrowserTool(session, 'wait_for', { seconds: 1 });
      await vi.waitFor(() => expect(r.activities.at(-1)).toMatchObject({ agentActive: true, agentTool: 'wait_for', tabs: 1 }));
      await waiting;
      await vi.waitFor(() => expect(r.activities.at(-1)).toMatchObject({ agentActive: false, tabs: 1 }));
      expect(r.activities.at(-1)!.agentTool).toBeUndefined();

      // An agent click unwatched, then watched: Playwright's action pointer (showActions, on the viewed tab only) holds each agent input
      // action while it shows — recorded, not asserted beyond "it still works".
      const snap = textOf(await runBrowserTool(session, 'snapshot'));
      const book = /button "Book" \[ref=(\w+)\]/.exec(snap)?.[1];
      expect(book).toBeDefined();
      let t0 = performance.now();
      await runBrowserTool(session, 'click', { ref: book });
      const unwatched = performance.now() - t0;
      await r.browser.watch(r.conv);
      await frameAfter(r, 0);
      const framesBefore = r.frames.length;
      t0 = performance.now();
      expect((await runBrowserTool(session, 'click', { ref: book })).isError).toBeUndefined();
      const watched = performance.now() - t0;
      console.log(`[measure] agent click: ${unwatched.toFixed(0)} ms unwatched, ${watched.toFixed(0)} ms watched (showActions), ${r.frames.length - framesBefore} frames meanwhile`);
      const move = (x: number, y: number) => r.input({ kind: 'mouse', type: 'move', x, y, button: 'none', buttons: 0, clickCount: 0, modifiers: 0 });
      move(60, 190);   // the link
      await vi.waitFor(() => expect(r.cursors.at(-1)).toBe('pointer'));
      move(60, 130);   // text
      await vi.waitFor(() => expect(r.cursors.at(-1)).toBe('text'));
      move(900, 650);   // nothing
      await vi.waitFor(() => expect(r.cursors.at(-1)).toBe('default'));
      expect(r.lastView().follow).toBe(true);   // moves never stop following

      await runBrowserTool(session, 'navigate', { url: `${base}/icon` });
      await vi.waitFor(() => expect(r.favicons.at(-1)).toMatchObject({ tabId: r.tabId(), favicon: 'data:image/png;base64,iVBORw0KGgo=' }));
      const sent = r.favicons.length;
      await runBrowserTool(session, 'navigate', { action: 'reload' });
      await sleep(500);
      expect(r.favicons.length).toBe(sent);   // only on change

      await r.browser.releaseConversation(r.conv);
      await vi.waitFor(() => expect(r.activities.at(-1)).toEqual({ conversationId: r.conv, tabs: 0, agentActive: false, waiting: false }));
      expect(r.browser.activities().find((a) => a.conversationId === r.conv)).toBeUndefined();
      expect(r.lastView()).toMatchObject({ tabs: [], follow: true });
    } finally {
      await r.dispose();
    }
  }, 120_000);

  it('a size reported while a tab is still being attached is the size the page is laid out at, never Chrome\'s own (M1: the heal\'s probe made slow)', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    // The race made deterministic: the attach's heal probe ('[innerWidth, innerHeight]') answers 200 ms late, as a busy page's would, and
    // the surface reports its size while it waits. Before the fix the heal's set-and-clear landed after that size: the page stayed at
    // Chrome's own 1280×813 while MuxCode believed 1000×700 applied, and the frames were drawn scaled down with bands.
    let healStarted!: () => void;
    const healing = new Promise<void>((resolve) => { healStarted = resolve; });
    const r = await rig('Harbor attach race', {
      openCdp: async (context, page) => {
        const cdp = await context.newCDPSession(page);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const send = (method: string, params?: object) => (cdp.send as any)(method, params);
        return {
          send: async (method: string, params?: object) => {
            if (method === 'Runtime.evaluate' && (params as { expression?: string } | undefined)?.expression === '[innerWidth, innerHeight]') {
              healStarted();
              const answer = await send(method, params);
              await sleep(200);
              return answer;
            }
            return send(method, params);
          },
          on: (event: string, listener: (p: unknown) => void) => cdp.on(event as never, listener as never),
          off: (event: string, listener: (p: unknown) => void) => cdp.off(event as never, listener as never),
          detach: () => cdp.detach(),
        } as CdpLike;
      },
    });
    try {
      const session = r.browser.session(r.conv, r.lastView().profileId!);
      await runBrowserTool(session, 'navigate', { url: `${base}/` });
      const page = session.currentPage()!;
      expect(await page.evaluate('[innerWidth, innerHeight]')).toEqual([1280, 813]);
      const watching = r.browser.watch(r.conv);   // nobody sizes the session yet: the attach heals
      await healing;
      r.browser.setViewport(r.conv, 'surface-1', { width: 1000, height: 700, zoom: 1, dpr: 2 });
      await watching;
      await sleep(600);   // the probe answered long ago
      expect(r.lastView().viewport).toEqual({ width: 1000, height: 700 });
      expect(await page.evaluate('[innerWidth, innerHeight]')).toEqual([1000, 700]);
      const n = r.frames.length;
      await page.evaluate('document.body.style.background = "rgb(250, 250, 240)"');   // a paint, so a frame of the page as it is now
      const f = await frameAfter(r, n);
      expect([f.viewportWidth, f.viewportHeight]).toEqual([1000, 700]);
      expect([Math.abs(f.width - 2000) <= 1, Math.abs(f.height - 1400) <= 1]).toEqual([true, true]);   // filling the surface, 1:1
      await r.browser.unwatch(r.conv);
      expect(await page.evaluate('[innerWidth, innerHeight]')).toEqual([1280, 813]);
    } finally {
      await r.dispose();
    }
  }, 120_000);

  it('a size asked for while a screenshot of the tab is in flight is the size the page ends at (the screenshot would put the old one back)', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    // Measured on Chrome 153 (TF 5.14 [E]): a Page.captureScreenshot sent while the session has a size set restores that size when it
    // answers. In the app: a second surface's watch primes a frame with a screenshot, and the dock opened a moment later then stayed at
    // the Browser tab's layout. Here the handover is made the instant the priming screenshot is sent, as in the app at its worst.
    let armed = false;
    let onCapture: () => void = () => undefined;
    const r = await rig('Harbor screenshot race', {
      openCdp: async (context, page) => {
        const cdp = await context.newCDPSession(page);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const send = (method: string, params?: object) => (cdp.send as any)(method, params);
        return {
          send: (method: string, params?: object) => {
            const sent = send(method, params);
            if (method === 'Page.captureScreenshot' && armed) {
              armed = false;
              onCapture();
            }
            return sent;
          },
          on: (event: string, listener: (p: unknown) => void) => cdp.on(event as never, listener as never),
          off: (event: string, listener: (p: unknown) => void) => cdp.off(event as never, listener as never),
          detach: () => cdp.detach(),
        } as CdpLike;
      },
    });
    try {
      const session = r.browser.session(r.conv, r.lastView().profileId!);
      await runBrowserTool(session, 'navigate', { url: `${base}/` });
      const page = session.currentPage()!;
      r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
      await r.browser.watch(r.conv);
      await frameAfter(r, 0);
      expect(await page.evaluate('[innerWidth, innerHeight]')).toEqual([1000, 700]);
      const handedOver = new Promise<void>((resolve) => {
        onCapture = () => {
          r.browser.setViewport(r.conv, 'tab', null);
          r.browser.setViewport(r.conv, 'dock', { width: 360, height: 240, zoom: 1, dpr: 2 });
          resolve();
        };
      });
      armed = true;
      await sleep(20);
      await r.browser.watch(r.conv);   // the dock's watch: a frame primed at once, with a screenshot
      await handedOver;
      await sleep(800);
      expect(r.lastView().viewport).toEqual({ width: 800, height: 533 });
      expect(await page.evaluate('[innerWidth, innerHeight]')).toEqual([800, 533]);
    } finally {
      await r.dispose();
    }
  }, 120_000);

  it('an agent\'s screenshot never overlaps the in-app browser\'s own: a size asked for meanwhile is the size the page ends at, and no frame shows it at another', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    // Measured on Chrome 153 (TF 5.14 [E]): MuxCode's priming screenshot overlapping the agent's (Playwright's) restores the old size when
    // both answer, even over a size set after MuxCode's own answered, and can leave the page at half its size (the agent's CSS-pixel
    // scale) for a frame or for good. Made as bad as it gets: the agent's screenshot is asked for the instant MuxCode's is sent, and the
    // dock takes over at the same moment.
    let armed = false;
    let onCapture: () => void = () => undefined;
    const r = await rig('Harbor overlapping screenshots', {
      openCdp: async (context, page) => {
        const cdp = await context.newCDPSession(page);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const send = (method: string, params?: object) => (cdp.send as any)(method, params);
        return {
          send: (method: string, params?: object) => {
            const sent = send(method, params);
            if (method === 'Page.captureScreenshot' && armed) {
              armed = false;
              onCapture();
            }
            return sent;
          },
          on: (event: string, listener: (p: unknown) => void) => cdp.on(event as never, listener as never),
          off: (event: string, listener: (p: unknown) => void) => cdp.off(event as never, listener as never),
          detach: () => cdp.detach(),
        } as CdpLike;
      },
    });
    try {
      const session = r.browser.session(r.conv, r.lastView().profileId!);
      await runBrowserTool(session, 'navigate', { url: `${base}/` });
      const page = session.currentPage()!;
      r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
      await r.browser.watch(r.conv);
      await frameAfter(r, 0);
      let shot: Promise<unknown> = Promise.resolve();
      const handedOver = new Promise<void>((resolve) => {
        onCapture = () => {
          shot = runBrowserTool(session, 'screenshot', {});
          r.browser.setViewport(r.conv, 'tab', null);
          r.browser.setViewport(r.conv, 'dock', { width: 360, height: 240, zoom: 1, dpr: 2 });
          resolve();
        };
      });
      armed = true;
      await sleep(20);
      const from = r.frames.length;
      await r.browser.watch(r.conv);   // the dock's watch: a frame primed at once, with a screenshot
      await handedOver;
      await shot;
      await sleep(800);
      expect(await page.evaluate('[innerWidth, innerHeight]')).toEqual([800, 533]);
      expect(r.lastView().viewport).toEqual({ width: 800, height: 533 });
      const shown = [...new Set(r.frames.slice(from).map((f) => `${f.viewportWidth}x${f.viewportHeight}`))];
      expect(shown.every((v) => v === '1000x700' || v === '800x533'), shown.join(', ')).toBe(true);
      expect(shown.at(-1)).toBe('800x533');
    } finally {
      await r.dispose();
    }
  }, 120_000);

  it('a cast restarted just before its background tab navigates keeps sending frames: every press still paints (5 same-site tabs open)', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    // Measured on Chrome 153 (TF 5.14 [E]): a tab that is not its window's front tab (every tab MuxCode makes is a background one, §5.19),
    // whose screencast is restarted a few ms before a cross-document navigation commits, sends no frame after the commit — however the
    // page paints — until the next Page.startScreencast. In the app (journey 20 step 14): the Browser tab mounted again (a second watch's
    // screenshot, the tab's size, the cast restarted at its box) and the owner's address went out right after. Here the owner's navigation
    // goes out d ms after the restart's startScreencast is answered, d = 0…5 ms three times over. Without the restart at the commit and
    // the watchdog, 4 to 9 of these 18 went silent in each of 6 runs (all with d ≤ 4 ms; a navigation 10 ms or more after the start never
    // did, TF 5.14).
    let afterStart: (() => void) | undefined;
    const r = await rig('Harbor silent cast', {
      openCdp: async (context, page) => {
        const cdp = await context.newCDPSession(page);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const send = (method: string, params?: object) => (cdp.send as any)(method, params);
        return {
          send: (method: string, params?: object) => {
            const sent = send(method, params);
            if (method === 'Page.startScreencast' && afterStart) {
              const then = afterStart;
              afterStart = undefined;
              sent.then(then, then);
            }
            return sent;
          },
          on: (event: string, listener: (p: unknown) => void) => cdp.on(event as never, listener as never),
          off: (event: string, listener: (p: unknown) => void) => cdp.off(event as never, listener as never),
          detach: () => cdp.detach(),
        } as CdpLike;
      },
    });
    try {
      const TAB = { width: 1000, height: 700, zoom: 1, dpr: 2 };
      const DOCK = { width: 360, height: 240, zoom: 1, dpr: 2 };
      r.browser.setViewport(r.conv, 'tab', TAB);
      await r.browser.watch(r.conv);
      // Five tabs of the same site first: the tab watched below is not the window's front tab.
      for (let i = 0; i < 5; i += 1) await r.browser.openUserTab(r.conv, `${base}/?extra=${i}`);
      const tab = await r.browser.openUserTab(r.conv, `${base}/`);
      await vi.waitFor(() => expect(r.lastView().viewedTabId).toBe(tab.id), { timeout: 5_000 });
      await frameAfter(r, 0);
      const silent: string[] = [];
      for (const d of [0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5]) {
        await r.browser.navigate(r.conv, tab.id, { kind: 'url', input: `${base}/` });
        await sleep(300);
        // The dock takes the page: its size laid out and the cast restarted at its box (a frame of the page at the dock's size)…
        r.browser.setViewport(r.conv, 'tab', null);
        void r.browser.watch(r.conv);   // the dock's surface mounting (its size comes a few ms after its watch, as in the app)
        await sleep(3);
        r.browser.setViewport(r.conv, 'dock', DOCK);
        await vi.waitFor(() => expect(r.frames.at(-1)).toMatchObject({ viewportWidth: 800, viewportHeight: 533 }), { timeout: 10_000, interval: 5 });
        await sleep(200);
        // …and hands it back to the Browser tab: its watch's screenshot, its size, the cast restarted at its box — and d ms after that
        // start was answered, the owner's address.
        const restarted = new Promise<void>((resolve) => {
          afterStart = resolve;
        });
        r.browser.setViewport(r.conv, 'dock', null);
        void r.browser.watch(r.conv);
        await sleep(3);
        r.browser.setViewport(r.conv, 'tab', TAB);
        await Promise.race([restarted, sleep(10_000).then(() => Promise.reject(new Error('the Browser tab\'s return restarted no cast')))]);
        await sleep(d);
        await r.browser.navigate(r.conv, tab.id, { kind: 'url', input: `${base}/latency` });
        await sleep(500);
        let painted = 0;
        for (let i = 0; i < 3; i += 1) {
          const before = r.frames.length;
          r.click(500, 350);   // the page flips its colour on every press
          if (await frameAfter(r, before, 1_500).then(() => true, () => false)) painted += 1;
          await sleep(150);
        }
        if (painted < 3) silent.push(`d=${d} ms: ${painted}/3 presses painted`);
      }
      expect(silent, silent.join('; ')).toEqual([]);
    } finally {
      await r.dispose();
    }
  }, 180_000);

  it('says Chrome, never HeadlessChrome, in the request, the page and a worker: CloudFront refuses the headless word (TF 5.14)', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    const r = await rig('Harbor agent');
    try {
      const session = r.browser.session(r.conv, r.lastView().profileId!);
      uaSeen.length = 0;
      await runBrowserTool(session, 'navigate', { url: `${base}/ua` });
      await r.browser.watch(r.conv);
      const page = r.page();
      const fromPage = await page.evaluate('navigator.userAgent') as string;
      const fromWorker = await page.evaluate(`new Promise((done) => {
        const w = new Worker(URL.createObjectURL(new Blob(['postMessage(navigator.userAgent)'], { type: 'text/javascript' })));
        w.onmessage = (e) => done(e.data);
      })`) as string;
      const major = Number.parseInt(chrome.version ?? '', 10);
      for (const ua of [uaSeen[0] ?? '', fromPage, fromWorker]) {
        expect(ua).not.toMatch(/headless/i);
        expect(ua).toContain(` Chrome/${major}.0.0.0 `);
      }
      // Nothing else about the agent is hidden: a browser an agent drives still says so.
      expect(await page.evaluate('navigator.webdriver')).toBe(true);
    } finally {
      await r.dispose();
    }
  }, 120_000);

  it('a certificate error is "broken" with its https address, never the lock; plain http carries no lock (M3, self-signed local server)', async (ctx) => {
    if (!chrome.found || chrome.tooOld || !httpsBase) ctx.skip();
    const r = await rig('Harbor certificate');
    try {
      await r.browser.watch(r.conv);
      const tab = await r.browser.openUserTab(r.conv, `${base}/moorings`);
      // http://127.0.0.1 is 'neutral' to Chrome 153 (scheme-is-not-cryptographic): no lock.
      await vi.waitFor(() => expect(r.lastView().tabs[0]).toMatchObject({ url: `${base}/moorings`, title: 'Moorings', security: 'insecure' }), { timeout: 10_000 });
      await r.browser.navigate(r.conv, tab.id, { kind: 'url', input: `${httpsBase}/` });
      // The interstitial commits as chrome-error://chromewebdata/; the tab shows the address that failed, and Chrome's verdict.
      await vi.waitFor(() => expect(r.lastView().tabs[0]).toMatchObject({ url: `${httpsBase}/`, security: 'broken', loading: false }), { timeout: 10_000 });
      await vi.waitFor(() => expect(r.views.at(-1)!.tabs[0]).toMatchObject({ url: `${httpsBase}/`, security: 'broken' }));
      // Back on a plain page, the verdict follows.
      await r.browser.navigate(r.conv, tab.id, { kind: 'url', input: `${base}/tides` });
      await vi.waitFor(() => expect(r.lastView().tabs[0]).toMatchObject({ url: `${base}/tides`, security: 'insecure' }), { timeout: 10_000 });
    } finally {
      await r.dispose();
    }
  }, 120_000);

  it('a crashed tab ("Aw, Snap!") says so instead of keeping its last frame; the owner\'s reload clears it and frames come again (M4, a real Page.crash)', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    const r = await rig('Harbor crash');
    try {
      const session = r.browser.session(r.conv, r.lastView().profileId!);
      await runBrowserTool(session, 'navigate', { url: `${base}/tides` });
      r.browser.setViewport(r.conv, 'surface-1', { width: 1000, height: 700, zoom: 1, dpr: 2 });
      await r.browser.watch(r.conv);
      await frameAfter(r, 0);
      const page = r.page();
      const tabId = r.tabId();
      expect(r.lastView().tabs[0]!.crashed).toBeUndefined();
      const raw = await page.context().newCDPSession(page);
      void raw.send('Page.crash').catch(() => undefined);   // never answered: the renderer is gone
      await vi.waitFor(() => expect(r.views.at(-1)!.tabs[0]!.crashed).toBe(true), { timeout: 5_000 });
      void raw.detach().catch(() => undefined);
      const n = r.frames.length;
      await sleep(500);
      expect(r.frames.length).toBe(n);   // nothing comes from a crashed tab
      // The owner resizes MuxCode meanwhile. Chrome 153 dies (SIGSEGV, every tab of the profile with it) when a crashed tab is sent a
      // size: it is held, and applied once the page is back.
      r.browser.setViewport(r.conv, 'surface-1', { width: 1100, height: 750, zoom: 1, dpr: 2 });
      await sleep(VIEWPORT_DEBOUNCE_MS + 600);
      expect(r.lastView()).toMatchObject({ chrome: 'running', viewport: { width: 1100, height: 750 } });
      expect(r.lastView().tabs[0]!.crashed).toBe(true);
      await r.browser.navigate(r.conv, tabId, { kind: 'reload' });
      await vi.waitFor(() => expect(r.views.at(-1)!.tabs[0]!.crashed).toBeUndefined(), { timeout: 10_000 });
      await frameAfter(r, n, 10_000);
      await vi.waitFor(() => expect(r.lastView().tabs[0]).toMatchObject({ url: `${base}/tides`, title: 'Tides', loading: false }), { timeout: 10_000 });
      await vi.waitFor(() => expect(r.frames.at(-1)).toMatchObject({ viewportWidth: 1100, viewportHeight: 750 }), { timeout: 5_000 });
      // The screencast itself is live again, not just one frame: the page's next paints come through. They are made through Playwright:
      // its page for the tab died with the renderer, and a live one for the same tab has taken its place (BrowserSession.revive).
      await vi.waitFor(() => expect(r.page()).not.toBe(page), { timeout: 5_000 });
      const live = r.page();
      for (const colour of ['rgb(200, 30, 30)', 'rgb(30, 200, 30)', 'rgb(30, 30, 200)']) {
        await sleep(300);
        const before = r.frames.length;
        await live.evaluate(`document.body.style.background = '${colour}'`);
        await frameAfter(r, before, 3_000);
      }

    } finally {
      await r.dispose();
    }
  }, 120_000);

  it('a tab that crashed while nothing watched says so at the next watch; the owner\'s reload brings it and its frames back (M4)', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    const r = await rig('Harbor crash unwatched');
    try {
      const session = r.browser.session(r.conv, r.lastView().profileId!);
      await runBrowserTool(session, 'navigate', { url: `${base}/moorings` });
      const page = session.currentPage()!;
      const raw = await page.context().newCDPSession(page);
      void raw.send('Page.crash').catch(() => undefined);   // Playwright's own `crash` event is what hears it: nothing watches
      await vi.waitFor(() => expect(session.crashedOf(page)).toBe(true), { timeout: 5_000 });
      void raw.detach().catch(() => undefined);
      r.browser.setViewport(r.conv, 'surface-1', { width: 1000, height: 700, zoom: 1, dpr: 2 });
      const view = await r.browser.watch(r.conv);
      const tabId = session.tabIdOf(page)!;
      expect(view.viewedTabId).toBe(tabId);
      expect(view.tabs[0]).toMatchObject({ id: tabId, crashed: true });
      const n = r.frames.length;
      await r.browser.navigate(r.conv, tabId, { kind: 'reload' });
      await vi.waitFor(() => expect(r.views.at(-1)!.tabs[0]!.crashed).toBeUndefined(), { timeout: 10_000 });
      await frameAfter(r, n, 10_000);
      await vi.waitFor(() => expect(session.latest(page)).not.toBe(page), { timeout: 5_000 });
      const live = session.latest(page);
      expect(session.tabIdOf(live)).toBe(tabId);
      for (const colour of ['rgb(200, 30, 30)', 'rgb(30, 200, 30)']) {
        await sleep(300);
        const before = r.frames.length;
        await live.evaluate(`document.body.style.background = '${colour}'`);
        await frameAfter(r, before, 3_000);
      }
      expect(r.frames.at(-1)).toMatchObject({ tabId, viewportWidth: 1000, viewportHeight: 700 });
    } finally {
      await r.dispose();
    }
  }, 120_000);

  it('a crashed tab stays usable by the agent: its tools say what to do while it is crashed, work again once the owner reloads it (same tab, opener and place), and navigate brings it back itself', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    const r = await rig('Harbor crash agent');
    try {
      const session = r.browser.session(r.conv, r.lastView().profileId!);
      const run = (tool: string, args: Record<string, unknown> = {}) => runBrowserTool(session, tool, args);
      const text = (res: { content: { type: string; text?: string }[] }) => res.content.map((c) => c.text ?? '').join('\n');
      const crash = async (page: Page) => {
        const raw = await page.context().newCDPSession(page);
        void raw.send('Page.crash').catch(() => undefined);   // never answered: the renderer is gone
        await vi.waitFor(() => expect(session.crashedOf(page)).toBe(true), { timeout: 5_000 });
        void raw.detach().catch(() => undefined);
      };
      await run('navigate', { url: `${base}/tides` });
      await run('open_tab', { url: `${base}/moorings` });
      const owners = await r.browser.openUserTab(r.conv, `${base}/`);
      r.browser.setViewport(r.conv, 'surface-1', { width: 1000, height: 700, zoom: 1, dpr: 2 });
      await r.browser.watch(r.conv);
      const ids = session.openPages().map((p) => session.tabIdOf(p));
      expect(ids).toHaveLength(3);
      const [tidesId, mooringsId] = ids as [string, string, string];
      expect(ids[2]).toBe(owners.id);

      // The agent's first tab crashes. Its page tools say what happened and what to do, rather than Playwright's "Target crashed".
      const tides = session.openPages()[0]!;
      await crash(tides);
      await run('tabs');   // the owner opened a tab: the numbers are listed again first
      expect(text(await run('select_tab', { index: 0 }))).toContain('The page in this tab crashed');
      const whileCrashed = await run('snapshot');
      expect(whileCrashed.isError).toBe(true);
      expect(text(whileCrashed)).toBe(CRASHED_TAB);

      // The owner reloads it in MuxCode: the tab is back, and so are the agent's tools on it — the same tab, in the same place.
      await r.browser.navigate(r.conv, tidesId, { kind: 'reload' });
      await vi.waitFor(() => expect(r.lastView().tabs.find((t) => t.id === tidesId)!.crashed).toBeUndefined(), { timeout: 10_000 });
      // Without waiting for the agent: the tab's page is replaced by a live one as soon as the tab is back.
      await vi.waitFor(() => expect(session.pageById(tidesId)).not.toBe(tides), { timeout: 5_000 });
      const snap = await run('snapshot');
      expect(snap.isError).toBeUndefined();
      expect(text(snap)).toContain('heading "Tides"');
      expect(text(await run('evaluate', { expression: 'document.title' }))).toContain('"Tides"');
      expect(session.openPages().map((p) => session.tabIdOf(p))).toEqual(ids);
      expect(session.openPages().map((p) => session.openedByOf(p))).toEqual(['agent', 'agent', 'user']);
      expect(session.tabIdOf(session.currentPage()!)).toBe(tidesId);
      expect(r.lastView().tabs.map((t) => [t.id, t.openedBy])).toEqual([[tidesId, 'agent'], [mooringsId, 'agent'], [owners.id, 'user']]);
      // The viewer's driver carried on under the new page (the owner's reload made the tab the viewed one): the page's paints, made by
      // the agent's own tools now, reach the surface.
      expect(r.lastView().viewedTabId).toBe(tidesId);
      for (const colour of ['rgb(200, 30, 30)', 'rgb(30, 200, 30)']) {
        await sleep(300);
        const before = r.frames.length;
        await run('evaluate', { expression: `document.body.style.background = '${colour}'` });
        await frameAfter(r, before, 3_000);
      }
      expect(r.frames.at(-1)).toMatchObject({ tabId: tidesId, viewportWidth: 1000, viewportHeight: 700 });
      // Its history survived (the same Chrome tab, not a new one): Back goes to the page before.
      expect(text(await run('navigate', { action: 'back' }))).toContain('about:blank');
      await run('navigate', { url: `${base}/tides` });

      // The owner's tab crashes and nobody reloads it: the agent's navigate brings it back itself, and it stays the owner's.
      const owner = session.pageById(owners.id)!;
      await crash(owner);
      await run('tabs');
      await run('select_tab', { index: 2 });
      const reloaded = await run('navigate', { action: 'reload' });
      expect(reloaded.isError).toBeUndefined();
      expect(text(reloaded)).toContain('Harbor desk');
      expect(text(await run('snapshot'))).toContain('textbox');
      expect(session.openedByOf(session.pageById(owners.id)!)).toBe('user');
      expect(session.openPages().map((p) => session.tabIdOf(p))).toEqual(ids);

      // A crashed tab navigated to a URL goes straight there (no reload of the crashed page first).
      const moorings = session.pageById(mooringsId)!;
      await run('select_tab', { index: 1 });
      await crash(moorings);
      const away = await run('navigate', { url: `${base}/tides` });
      expect(away.isError).toBeUndefined();
      expect(text(away)).toContain(`Tides — ${base}/tides`);
      expect(session.tabIdOf(session.currentPage()!)).toBe(mooringsId);

      // The owner closes a crashed tab: it closes (Playwright's beforeunload close would ask the dead page, and close nothing).
      const again = session.pageById(mooringsId)!;
      await crash(again);
      await r.browser.closeUserTab(r.conv, mooringsId);
      await vi.waitFor(() => expect(session.openPages().map((p) => session.tabIdOf(p))).toEqual([tidesId, owners.id]), { timeout: 5_000 });
    } finally {
      await r.dispose();
    }
  }, 120_000);

  it('the agent cannot close a tab the owner opened, and its navigate away from their unsaved page waits for their Leave or Stay (M5)', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    const r = await rig('Harbor owner tab');
    const inDraft = (draftId: string) => ({
      input: (ev: BrowserInputEvent) => r.browser.input(r.conv, draftId, ev),
      key: (key: string, code: string, keyCode: number, o: { text?: string; modifiers?: number } = {}) => {
        r.browser.input(r.conv, draftId, { kind: 'key', type: 'down', key, code, keyCode, ...(o.text ? { text: o.text } : {}), location: 0, repeat: false, modifiers: o.modifiers ?? 0 });
        r.browser.input(r.conv, draftId, { kind: 'key', type: 'up', key, code, keyCode, location: 0, repeat: false, modifiers: o.modifiers ?? 0 });
      },
    });
    /** The owner clicks into the draft and types (a page may ask "Leave site?" only after the user interacted with it). */
    const edit = async (draftId: string) => {
      const d = inDraft(draftId);
      d.input({ kind: 'mouse', type: 'down', x: 20, y: 20, button: 'left', buttons: 1, clickCount: 1, modifiers: 0 });
      d.input({ kind: 'mouse', type: 'up', x: 20, y: 20, button: 'left', buttons: 0, clickCount: 1, modifiers: 0 });
      typeText({ ...r, ...d } as Rig, 'x');
      await sleep(300);
    };
    try {
      await r.browser.watch(r.conv);
      const draft = await r.browser.openUserTab(r.conv, `${base}/leave`);
      const tab = () => r.lastView().tabs.find((t) => t.id === draft.id);
      await vi.waitFor(() => expect(tab()?.title).toBe('Draft'), { timeout: 10_000 });
      await edit(draft.id);
      const session = r.browser.session(r.conv, r.lastView().profileId!);
      await runBrowserTool(session, 'tabs');
      const refused = await runBrowserTool(session, 'close_tab', { index: 0 });
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toBe(USER_TAB_CLOSE_REFUSED);
      expect(tab()).toBeDefined();

      // The agent works in their tab and navigates away: the "Leave site?" is the owner's, and the agent's call waits for it.
      await runBrowserTool(session, 'select_tab', { index: 0 });
      const leaving = runBrowserTool(session, 'navigate', { url: `${base}/moorings` });
      await vi.waitFor(() => expect(tab()?.prompt).toMatchObject({ kind: 'dialog', type: 'beforeunload', from: 'user' }), { timeout: 5_000 });
      await sleep(300);
      expect(tab()).toMatchObject({ url: `${base}/leave`, prompt: { type: 'beforeunload' } });   // never accepted for them
      await r.browser.answer(r.conv, draft.id, tab()!.prompt!.id, { kind: 'dialog', accept: true });
      const left = await leaving;
      expect(left.isError).toBeUndefined();
      expect(textOf(left)).toBe(`Page: Moorings — ${base}/moorings`);

      // Back on their draft; this time they choose Stay, and the agent is told.
      await r.browser.navigate(r.conv, draft.id, { kind: 'url', input: `${base}/leave` });
      await vi.waitFor(() => expect(tab()).toMatchObject({ title: 'Draft', loading: false }), { timeout: 10_000 });
      await edit(draft.id);
      await runBrowserTool(session, 'tabs');
      const staying = runBrowserTool(session, 'navigate', { url: `${base}/tides` });
      await vi.waitFor(() => expect(tab()?.prompt).toMatchObject({ type: 'beforeunload', from: 'user' }), { timeout: 5_000 });
      await r.browser.answer(r.conv, draft.id, tab()!.prompt!.id, { kind: 'dialog', accept: false });
      const stayed = await staying;
      expect(stayed.isError).toBe(true);
      expect(textOf(stayed)).toContain(USER_STAYED);
      expect(tab()).toMatchObject({ url: `${base}/leave`, title: 'Draft' });
    } finally {
      await r.dispose();
    }
  }, 120_000);
});

const textOf = (res: { content: { type: string; text?: string }[] }) => res.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
