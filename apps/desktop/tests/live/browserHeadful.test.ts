// Live check of the in-app browser against a VISIBLE Chrome window (ARCHITECTURE §5.19a, TF 5.14, Step S of the interactive-browser plan).
// Runs only with MUXCODE_LIVE=1 and MUXCODE_LIVE_HEADFUL=1, and only when the owner is at the Mac: it opens a real, visible Chrome window
// on a throwaway profile folder (mock keychain: no sign-ins, nothing of the owner's), and the dialogs it records bring that Chrome to the
// front. So `npm run test:live` alone (real accounts, which the owner may run while working) skips it and never takes the focus; run it
// on its own, from apps/desktop:
//   MUXCODE_LIVE=1 MUXCODE_LIVE_HEADFUL=1 npx vitest run tests/live/browserHeadful.test.ts
// It uses no Claude account. It never touches the owner's own Chrome profiles.
//
// What it records (as [live] lines, numbers and app names only — never a URL of the owner's):
// - No focus theft: `lsappinfo front` before and after each owner action (watch, a click, typing, a new tab, navigate, close, a file
//   chooser, a <select>). The frontmost app must not change. Compared by ASN, not by name: the owner's own Google Chrome may be in front,
//   and the throwaway one has the same name.
// - Known Chrome behaviour, recorded and not asserted (TF 5.14 [E], measured 2026-09-25 on Chrome 153): a page's JS dialog raised by the
//   owner's click brings a visible Chrome to the front; a page opening a tab (target=_blank) may too. After each, the app that was in front
//   is brought back (lsappinfo setfront, else AppleScript's activate), so the checks after it start from the owner's app again.
// - S1: does a never-activated background tab of a visible window cast (measured: 0 frames in 1.5 s), and does the view call it a
//   background tab (BrowserTab.background)? Does a minimised window's front tab still show?
// - S2: an override larger than the window: are frames whole, clipped or scaled?
// - S3: does a right click show a native menu (raising Chrome)? Do forwarded ⌘S / ⌘P / ⌘W / ⌘Q make Chrome act (a save panel, a print
//   dialog, a closed tab, a quit)? Run last, ⌘Q last of all, so a Chrome they close cannot spoil S1 or S2.
// When it ends, the app that was in front when it started is brought back if it is not in front, so the owner is not left in Chrome.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BrowserFrame, BrowserInputEvent, BrowserView, ChromeInstall } from '@shared/browser';
import { AgentBrowser } from '../../src/main/browser/AgentBrowser';
import { BrowserProfiles, type BrowserProfilesFile } from '../../src/main/browser/BrowserProfiles';
import { runBrowserTool } from '../../src/main/browser/browserTools';
import { findChrome } from '../../src/main/browser/chrome';
import { JsonStore } from '../../src/main/store/jsonStore';

const PAGE = `<!doctype html><title>Harbor desk</title><style>body{margin:0;height:3000px} .at{position:absolute}</style>
<input id="boat" class="at" style="left:40px;top:40px;width:300px;height:32px">
<button id="warn" class="at" style="left:40px;top:100px" onclick="alert('Tide turning')">Warn</button>
<input id="f" class="at" type="file" style="left:40px;top:160px">
<select id="s" class="at" style="left:40px;top:220px;width:120px;height:28px"><option>One</option><option>Two</option></select>
<a id="tides" class="at" style="left:40px;top:280px" href="/tides" target="_blank">Tides</a>
<script>addEventListener('keydown', (e) => { if (e.metaKey) e.preventDefault(); });</script>`;

let chrome: ChromeInstall = { found: false };
let root = '';
let server: http.Server;
let base = '';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The frontmost app: its ASN (what the checks compare), its name and bundle id (for the log and for bringing it back). */
interface FrontApp { asn: string; name: string; bundleId?: string }
const lsappinfo = (...args: string[]): string => execFileSync('/usr/bin/lsappinfo', args, { encoding: 'utf8' });
const frontApp = (): FrontApp => {
  try {
    const asn = lsappinfo('front').trim();
    const named = lsappinfo('info', '-only', 'name', asn);
    const bundle = lsappinfo('info', '-only', 'bundleid', asn);
    // Older macOS prints "LSDisplayName"="…"; macOS 27 prints the name first ("Google Chrome" ASN:…) and bundleID="…".
    const name = /"LSDisplayName"="([^"]*)"/.exec(named)?.[1] ?? /^"([^"]*)"\s+ASN:/.exec(named.trim())?.[1] ?? asn;
    const bundleId = /(?:"CFBundleIdentifier"|bundleID)="([^"]*)"/.exec(bundle)?.[1];
    return { asn, name, ...(bundleId ? { bundleId } : {}) };
  } catch {
    return { asn: 'unknown', name: 'unknown' };
  }
};
const label = (a: FrontApp): string => `${a.name} (${a.asn})`;

/**
 * Brings `app` back to the front when something else is there (the throwaway Chrome, after a dialog or a popup raised it):
 * `lsappinfo setfront`, else AppleScript's `activate` by bundle id. Returns whether it is in front afterwards.
 */
async function restoreFront(app: FrontApp, why: string): Promise<boolean> {
  const now = frontApp();
  if (app.asn === 'unknown' || now.asn === app.asn) return true;
  try {
    lsappinfo('setfront', app.asn);
  } catch {
    // not allowed here: AppleScript below
  }
  await sleep(500);
  // Never by bundle id when the owner's app is a Google Chrome: the test's throwaway Chrome shares the id, and `activate` could bring THAT
  // one forward instead (the reason AgentBrowser never names Chrome's bundle id, §5.19).
  const sharesChromeId = !!app.bundleId && /^com\.google\.chrome/i.test(app.bundleId);
  if (frontApp().asn !== app.asn && app.bundleId && !sharesChromeId && /^[A-Za-z0-9.-]+$/.test(app.bundleId)) {
    try {
      execFileSync('/usr/bin/osascript', ['-e', `tell application id "${app.bundleId}" to activate`], { stdio: 'ignore', timeout: 5_000 });
    } catch {
      // recorded below
    }
    await sleep(500);
  }
  const after = frontApp();
  console.log(`[live] brought back the front app (${why}): ${label(now)} -> ${label(after)}${after.asn === app.asn ? '' : ' — NOT restored'}`);
  return after.asn === app.asn;
}

/** The owner's own switch for this file (see the header): a visible Chrome raised by a dialog takes the focus. */
const HEADFUL = process.env.MUXCODE_LIVE_HEADFUL === '1';

describe.runIf(HEADFUL)('the in-app browser on a VISIBLE Chrome (live)', () => {
  // Inside the gated suite, so that without MUXCODE_LIVE_HEADFUL=1 not even Chrome is looked for or a server started.
  beforeAll(async () => {
    chrome = await findChrome({ home: os.homedir() });
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'muxcode-live-headful-'));
    server = http.createServer((req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(req.url === '/tides' ? '<!doctype html><title>Tides</title><h1>Tides</h1>' : PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 30_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it('never takes the owner\'s focus on its own, and records Step S1–S3 and the dialog that does', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    const profiles = new BrowserProfiles({
      store: new JsonStore<BrowserProfilesFile>({ path: path.join(root, 'browser-profiles.json'), defaults: () => ({ version: 1, profiles: [] }), debounceMs: 5 }),
      root: path.join(root, 'browser-profiles'), home: root,
    });
    await profiles.load();
    const profile = await profiles.create({ name: 'Harbor live', showWindow: true });
    const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === 'string' && !/^(CLAUDE|ANTHROPIC)/.test(e[0])));
    const picks: string[][] = [];
    const browser = new AgentBrowser({
      profiles, chrome: async () => chrome, env: () => env, mockKeychain: true, profileFor: () => profile.id,
      pickFiles: async () => picks.shift() ?? null, fetchIcon: async () => undefined,
    });
    const frames: BrowserFrame[] = [];
    browser.on('frame', (f: BrowserFrame) => frames.push(f));
    const conv = 'conv-live';
    /** The owner's app when the test started: every check starts from it, and it is brought back at the end. */
    const start = frontApp();
    console.log(`[live] front app at the start: ${label(start)}`);
    /** Logs the front app now against `before`; returns the ASN now (the checks compare ASNs). */
    const record = (what: string, before: FrontApp): string => {
      const after = frontApp();
      console.log(`[live] ${what}: front ${label(before)} -> ${label(after)}`);
      return after.asn;
    };
    /**
     * A known Chrome behaviour: recorded, never asserted; then `settle` (dismissing what raised Chrome), and the owner's app brought back so
     * the next check starts from it.
     */
    const recordKnown = async (what: string, before: FrontApp, settle?: () => Promise<void>) => {
      const after = record(`${what} (known Chrome behaviour, not asserted)`, before);
      await settle?.();
      if (after !== start.asn || frontApp().asn !== start.asn) await restoreFront(start, what);
    };
    try {
      const session = browser.session(conv, profile.id);
      await runBrowserTool(session, 'navigate', { url: `${base}/` });
      record('agent navigate (launch)', start);
      const f0 = frontApp();
      browser.setViewport(conv, 'live-surface', { width: 1000, height: 700, zoom: 1, dpr: 2 });
      const view: BrowserView = await browser.watch(conv);
      expect(record('watch', f0)).toBe(f0.asn);
      const tab = view.viewedTabId!;
      const input = (ev: BrowserInputEvent) => browser.input(conv, tab, ev);
      const click = (x: number, y: number, button: 'left' | 'right' = 'left') => {
        input({ kind: 'mouse', type: 'down', x, y, button, buttons: button === 'left' ? 1 : 2, clickCount: 1, modifiers: 0 });
        input({ kind: 'mouse', type: 'up', x, y, button, buttons: 0, clickCount: 1, modifiers: 0 });
      };
      const key = (k: string, code: string, keyCode: number, modifiers = 0, text?: string) => {
        input({ kind: 'key', type: 'down', key: k, code, keyCode, ...(text ? { text } : {}), location: 0, repeat: false, modifiers });
        input({ kind: 'key', type: 'up', key: k, code, keyCode, location: 0, repeat: false, modifiers });
      };
      await sleep(1_000);

      let f = frontApp();
      click(100, 56);
      for (const ch of 'Kestrel') key(ch, `Key${ch.toUpperCase()}`, ch.toUpperCase().charCodeAt(0), 0, ch);
      await sleep(500);
      expect(record('owner click + typing', f)).toBe(f.asn);

      f = frontApp();
      const owners = await browser.openUserTab(conv, `${base}/tides`);
      await sleep(1_000);
      expect(record('owner new tab', f)).toBe(f.asn);
      // S1: a never-activated background tab of a visible window — does it cast, and does the view call it a background tab?
      const before = frames.length;
      await sleep(1_500);
      const s1 = frames.slice(before).filter((fr) => fr.tabId === owners.id).length;
      const flagged = browser.view(conv).tabs.find((t) => t.id === owners.id)?.background === true;
      console.log(`[live] S1 background tab: ${s1} frames in 1.5 s while viewed; the view calls it a background tab: ${flagged}`);
      await browser.navigate(conv, owners.id, { kind: 'url', input: `${base}/` });
      await sleep(800);
      expect(record('owner navigate', f)).toBe(f.asn);
      await browser.closeUserTab(conv, owners.id);
      await sleep(500);
      expect(record('owner close tab', f)).toBe(f.asn);
      browser.selectViewedTab(conv, tab);

      // A page's alert from the owner's click: Chrome raises its visible window for it (TF 5.14 [E]). Recorded, then dismissed in MuxCode.
      f = frontApp();
      click(60, 110);
      await sleep(800);
      const alert = browser.view(conv).tabs.find((t) => t.id === tab)?.prompt;
      console.log(`[live] dialog: MuxCode shows it as a prompt: ${alert?.kind === 'dialog'}`);
      await recordKnown('dialog from the owner\'s click', f, async () => {
        if (alert) await browser.answer(conv, tab, alert.id, { kind: 'dialog', accept: false });
        await sleep(300);
        console.log(`[live] dialog dismissed: ${!browser.view(conv).tabs.find((t) => t.id === tab)?.prompt}`);
      });

      f = frontApp();
      click(60, 170);   // file chooser
      await sleep(800);
      const chooser = browser.view(conv).tabs.find((t) => t.id === tab)?.prompt;
      if (chooser) await browser.answer(conv, tab, chooser.id, { kind: 'files', pick: false });
      expect(record('file chooser', f)).toBe(f.asn);

      f = frontApp();
      click(80, 234);   // select
      await sleep(500);
      const select = browser.view(conv).tabs.find((t) => t.id === tab)?.prompt;
      if (select) await browser.answer(conv, tab, select.id, { kind: 'select', index: 1 });
      expect(record('select', f)).toBe(f.asn);

      // S2: an override larger than the window.
      browser.setViewport(conv, 'live-surface', { width: 2400, height: 1600, zoom: 1, dpr: 2 });
      await sleep(1_500);
      const big = frames.at(-1);
      console.log(`[live] S2 override 2400x1600: last frame ${big?.width}x${big?.height} for viewport ${big?.viewportWidth}x${big?.viewportHeight}`);
      browser.setViewport(conv, 'live-surface', { width: 1000, height: 700, zoom: 1, dpr: 2 });
      await sleep(800);

      // S1 again: the window minimised.
      await browser.setWindowVisible(profile.id, false);
      const hidden = frames.length;
      click(100, 56);
      await sleep(2_000);
      console.log(`[live] S1 minimised window: ${frames.length - hidden} frames in 2 s after a click`);
      // The chip's Show window (Browser.setWindowBounds 'normal') is meant never to activate Chrome: recorded, since it is unmeasured.
      f = frontApp();
      await browser.setWindowVisible(profile.id, true);
      await sleep(500);
      await recordKnown('minimised window restored (setWindowBounds normal)', f);

      // A page opening a tab (target=_blank) MAY raise a visible Chrome: recorded, not asserted (TF 5.14).
      f = frontApp();
      click(60, 290);
      await sleep(1_500);
      await recordKnown('target=_blank from the owner\'s click', f);
      await vi.waitFor(() => expect(browser.view(conv).tabs.length).toBeGreaterThanOrEqual(1));
      browser.selectViewedTab(conv, tab);

      // S3: a right click (a native menu would raise Chrome), then ⌘S / ⌘P / ⌘W / ⌘Q forwarded to a page that ignores them.
      f = frontApp();
      click(600, 600, 'right');
      await sleep(800);
      await recordKnown('S3 right click', f);
      for (const [k, code, kc] of [['s', 'KeyS', 83], ['p', 'KeyP', 80], ['w', 'KeyW', 87], ['q', 'KeyQ', 81]] as const) {
        f = frontApp();
        key(k, code, kc, 4);
        await sleep(800);
        console.log(`[live] S3 ⌘${k.toUpperCase()}: tab still open: ${browser.view(conv).tabs.some((t) => t.id === tab)}, Chrome ${browser.status(profile.id).state}`);
        await recordKnown(`S3 ⌘${k.toUpperCase()} to a page ignoring it`, f);
      }
    } finally {
      await browser.dispose();
      await sleep(500);
      await restoreFront(start, 'the test is over');
    }
  }, 180_000);
});
