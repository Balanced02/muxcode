// AgentBrowser and the tool guards over fakes (ARCHITECTURE §5.19, TF 5.14): no Chrome, no process. Covers ending a sign-in Chrome (stop
// quits it and waits; one that ignores SIGTERM is killed), Sign in again while signing in, deleting a profile (no launch or sign-in until
// done), a released session opening no tab, the Chrome-wide dialog listener, and the browser tools' own checks: page tools only on a web
// page and never while it shows a dialog, dialogs Chrome closed, the console per document, typing slowly, host:port URLs, a new tab an
// action opens, and which tools the CLI may run side by side.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { BrowserContext, Page } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserProfile, BrowserProfileStatus, ChromeInstall } from '@shared/browser';
import { AgentBrowser, type AgentBrowserOptions, type LaunchRequest } from '../../../../src/main/browser/AgentBrowser';
import { BrowserProfiles, type BrowserProfilesFile } from '../../../../src/main/browser/BrowserProfiles';
import { browserToolList, browserToolSite, runBrowserTool, TYPE_SLOWLY_MAX_CHARS } from '../../../../src/main/browser/browserTools';
import { JsonStore } from '../../../../src/main/store/jsonStore';
import { makeTempDir } from '../../../fixtures/home.mjs';

const CHROME: ChromeInstall = { found: true, appPath: '/Applications/Google Chrome.app', executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', version: '152.0.7977.83' };
const OPEN_A_WEB_PAGE = 'Open a web page first with navigate or open_tab (with a url).';
const REMOVING = 'This browser profile is being deleted.';
const RELEASED = 'This session no longer uses this browser profile.';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise<void>((r) => setImmediate(r));
const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');

/** A sign-in Chrome process: records signals and exits only when told to. */
class FakeChild extends EventEmitter {
  pid = 4242;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly signals: string[] = [];
  onKill: (signal: string) => void = () => undefined;
  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.signals.push(signal);
    this.onKill(signal);
    return true;
  }
  exit(signal: NodeJS.Signals | null = null, code: number | null = signal ? null : 0): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
  }
}

class FakeDialog {
  readonly calls: string[] = [];
  acceptError?: Error;
  constructor(private readonly kind: string, private readonly text: string, private readonly owner: FakePage | null) {}
  type() { return this.kind; }
  message() { return this.text; }
  page() { return this.owner as unknown as Page | null; }
  async accept() {
    this.calls.push('accept');
    if (this.acceptError) throw this.acceptError;
  }
  async dismiss() {
    this.calls.push('dismiss');
    if (this.acceptError) throw this.acceptError;
  }
}

class FakeLocator {
  constructor(private readonly page: FakePage, readonly selector: string) {}
  private record(name: string, ...args: unknown[]) {
    this.page.calls.push({ name, selector: this.selector, args });
  }
  async click(o: unknown) { this.record('click', o); await this.page.onAction('click'); }
  async fill(value: string, o: unknown) { this.record('fill', value, o); }
  async pressSequentially(value: string, o: unknown) { this.record('pressSequentially', value, o); }
  async press(key: string, o: unknown) { this.record('press', key, o); await this.page.onAction('press'); }
  async setInputFiles(files: unknown, o: unknown) { this.record('setInputFiles', files, o); }
}

/** A tab: navigation emits framenavigated on its main frame; `onAction` lets a test open a dialog or a new tab mid-action. */
class FakePage extends EventEmitter {
  readonly calls: { name: string; selector?: string; args: unknown[] }[] = [];
  closed = false;
  titleText = '';
  gotoError?: Error;
  onAction: (name: string) => Promise<void> | void = () => undefined;
  readonly frame = { url: () => this.currentUrl, parentFrame: () => null };
  readonly keyboard = { press: async (key: string) => { this.calls.push({ name: 'keyboard.press', args: [key] }); await this.onAction('keyboard.press'); } };
  constructor(private readonly owner: FakeContext, private currentUrl = 'about:blank') {
    super();
  }
  url() { return this.currentUrl; }
  isClosed() { return this.closed; }
  mainFrame() { return this.frame; }
  context() { return this.owner; }
  async title() { return this.titleText; }
  async close() {
    if (this.closed) return;
    this.closed = true;
    this.emit('close', this);
  }
  locator(selector: string) { return new FakeLocator(this, selector); }
  async bringToFront() {}
  async waitForLoadState() {}
  async ariaSnapshot() {
    this.calls.push({ name: 'ariaSnapshot', args: [] });
    return '- heading "Berths" [level=1] [ref=e2]';
  }
  async evaluate(fn: unknown, arg: unknown) {
    this.calls.push({ name: 'evaluate', args: [fn, arg] });
    return 'evaluated';
  }
  async goto(url: string) {
    this.calls.push({ name: 'goto', args: [url] });
    if (this.gotoError) throw this.gotoError;
    this.navigate(url);
    return null;
  }
  /** A load: the new document commits, then fires domcontentloaded. */
  navigate(url: string) {
    this.currentUrl = url;
    this.emit('framenavigated', this.frame);
    this.emit('domcontentloaded');
  }

  /** The page's own route change (pushState, a #hash): Playwright reports it as framenavigated, with no load. */
  route(url: string) {
    this.currentUrl = url;
    this.emit('framenavigated', this.frame);
  }
}

class FakeContext extends EventEmitter {
  readonly opened: FakePage[] = [];
  newPageGate?: Promise<void>;
  cdp?: EventEmitter & { send(method: string): Promise<unknown> };
  async newPage(): Promise<Page> {
    if (this.newPageGate) await this.newPageGate;
    const page = new FakePage(this);
    this.opened.push(page);
    return page as unknown as Page;
  }
  pages() { return this.opened; }
  async newCDPSession() {
    if (!this.cdp) throw new Error('no DevTools session in this fake');
    return this.cdp;
  }
  async close() {
    this.emit('close');
  }
}

let root: string;
let profiles: BrowserProfiles;
let browsers: AgentBrowser[];

beforeEach(async () => {
  root = makeTempDir('muxcode-agent-browser-unit-');
  profiles = new BrowserProfiles({
    store: new JsonStore<BrowserProfilesFile>({ path: path.join(root, 'browser-profiles.json'), defaults: () => ({ version: 1, profiles: [] }), debounceMs: 5 }),
    root: path.join(root, 'browser-profiles'), home: root,
  });
  await profiles.load();
  browsers = [];
  named = 0;
});

afterEach(async () => {
  vi.useRealTimers();
  for (const b of browsers) await b.dispose();
  await profiles.flush();
  fs.rmSync(root, { recursive: true, force: true });
});

function setup({ context = new FakeContext(), ...o }: Partial<AgentBrowserOptions> & { context?: FakeContext } = {}) {
  const launches: LaunchRequest[] = [];
  const children: FakeChild[] = [];
  const spawns: { executablePath: string; args: string[] }[] = [];
  const statuses: BrowserProfileStatus[] = [];
  const browser = new AgentBrowser({
    profiles,
    chrome: async () => CHROME,
    env: () => ({ HOME: '/Users/alex' }),
    launch: async (req) => {
      launches.push(req);
      return context as unknown as BrowserContext;
    },
    spawnSignIn: (executablePath, args) => {
      spawns.push({ executablePath, args });
      const child = new FakeChild();
      children.push(child);
      return child as unknown as ChildProcess;
    },
    inUse: async () => false,
    ...o,
  });
  browser.on('status', (s: BrowserProfileStatus) => statuses.push(s));
  browsers.push(browser);
  return { browser, context, launches, children, spawns, statuses };
}

let named = 0;
const harbor = (o: Partial<Pick<BrowserProfile, 'showWindow'>> = {}) => profiles.create({ name: named++ ? `Harbor tools ${named}` : 'Harbor tools', showWindow: o.showWindow ?? false });

describe('signing in', () => {
  it('stop quits the sign-in Chrome with SIGTERM and resolves once it has exited; agent calls wait for it with the Done signing in copy', async () => {
    const profile = await harbor();
    const { browser, children, launches, statuses } = setup();
    await browser.openForSignIn(profile.id, 'https://mail.example.com/');
    expect(browser.status(profile.id).state).toBe('signing_in');
    expect(browser.isSigningIn(profile.id)).toBe(true);
    await expect(browser.contextFor(profile.id)).rejects.toThrow(
      '“Harbor tools” is open for signing in. Try again after the user clicks Done signing in in MuxCode (or quits that Chrome).',
    );

    const [child] = children;
    let stopped = false;
    const stopping = browser.stop(profile.id).then(() => {
      stopped = true;
    });
    await tick();
    expect(child!.signals).toEqual(['SIGTERM']);
    expect(stopped).toBe(false);   // not before the process is gone
    expect(browser.isSigningIn(profile.id)).toBe(true);
    child!.exit('SIGTERM');
    await stopping;
    expect(browser.isSigningIn(profile.id)).toBe(false);
    expect(browser.status(profile.id)).toEqual({ profileId: profile.id, state: 'stopped', tabs: 0 });
    expect(statuses.at(-1)).toMatchObject({ state: 'stopped' });

    await browser.contextFor(profile.id);
    expect(launches).toHaveLength(1);
  });

  it('signing in again while that Chrome is quitting waits for it, then starts one MuxCode tracks', async () => {
    const profile = await harbor();
    const { browser, children, spawns } = setup();
    await browser.openForSignIn(profile.id);
    const [first] = children;
    const stopping = browser.stop(profile.id);
    await tick();
    expect(first!.signals).toEqual(['SIGTERM']);

    // The user clicks Sign in… while Chrome is still shutting down: handing the folder over now would leave a Chrome in no map.
    let signedIn = false;
    const again = browser.openForSignIn(profile.id).then(() => {
      signedIn = true;
    });
    await tick();
    expect(spawns).toHaveLength(1);
    expect(signedIn).toBe(false);

    first!.exit('SIGTERM');
    await stopping;
    await again;
    expect(spawns).toHaveLength(2);
    expect(browser.isSigningIn(profile.id)).toBe(true);
    expect(browser.status(profile.id).state).toBe('signing_in');
    // The new one is tracked: stopping quits it too.
    const stoppingAgain = browser.stop(profile.id);
    await tick();
    expect(children[1]!.signals).toEqual(['SIGTERM']);
    children[1]!.exit('SIGTERM');
    await stoppingAgain;
    expect(browser.isSigningIn(profile.id)).toBe(false);
  });

  it('kills a sign-in Chrome still running 10 s after SIGTERM', async () => {
    const profile = await harbor();
    const { browser, children } = setup();
    await browser.openForSignIn(profile.id);
    vi.useFakeTimers();
    const [child] = children;
    child!.onKill = (signal) => {
      if (signal === 'SIGKILL') queueMicrotask(() => child!.exit('SIGKILL'));
    };
    let stopped = false;
    const stopping = browser.stop(profile.id).then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(child!.signals).toEqual(['SIGTERM']);
    expect(stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await stopping;
    expect(child!.signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(browser.status(profile.id).state).toBe('stopped');
  });

  it('Sign in again while signing in opens a window in that Chrome: the same flags, not tracked, the first process still decides the state', async () => {
    const profile = await harbor();
    const { browser, children, spawns, launches } = setup();
    await browser.openForSignIn(profile.id);
    await browser.openForSignIn(profile.id, 'https://calendar.example.com/');
    await browser.openForSignIn(profile.id, 'javascript:alert(1)');
    const dir = profiles.dirFor(profile.id);
    expect(spawns.map((s) => s.args)).toEqual([
      [`--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check'],
      [`--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', 'https://calendar.example.com/'],
      [`--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check'],
    ]);
    expect(launches).toHaveLength(0);
    children[1]!.exit();   // the hand-over launch exits at once
    children[1]!.emit('error', new Error('spawn failed'));   // and its errors don't throw
    expect(browser.status(profile.id).state).toBe('signing_in');
    const stopping = browser.stop(profile.id);
    await tick();
    expect(children[0]!.signals).toEqual(['SIGTERM']);
    expect(children[1]!.signals).toEqual([]);
    children[0]!.exit();
    await stopping;
    expect(browser.status(profile.id).state).toBe('stopped');
  });

  it("stop with nothing running, or after the sign-in Chrome quit by itself, resolves at once", async () => {
    const profile = await harbor();
    const { browser, children } = setup();
    await browser.stop(profile.id);
    await browser.openForSignIn(profile.id);
    children[0]!.exit();
    expect(browser.status(profile.id).state).toBe('stopped');
    await browser.stop(profile.id);
    expect(children[0]!.signals).toEqual([]);
  });
});

describe('deleting a profile', () => {
  it('between beginRemove and endRemove no Chrome starts: agent calls and signing in are refused', async () => {
    const profile = await harbor();
    const { browser, launches, spawns } = setup();
    browser.beginRemove(profile.id);
    await expect(browser.contextFor(profile.id)).rejects.toThrow(REMOVING);
    await expect(browser.openForSignIn(profile.id)).rejects.toThrow(REMOVING);
    const session = browser.session('conv-harbor', profile.id);
    expect(await runBrowserTool(session, 'navigate', { url: 'https://app.example.com/' })).toEqual({ content: [{ type: 'text', text: REMOVING }], isError: true });
    expect(launches).toHaveLength(0);
    expect(spawns).toHaveLength(0);
    browser.endRemove(profile.id);
    await browser.contextFor(profile.id);
    expect(launches).toHaveLength(1);
  });

  it('a sign-in asked for just before the delete began spawns nothing', async () => {
    const profile = await harbor();
    const chrome = deferred<ChromeInstall>();
    const { browser, spawns } = setup({ chrome: () => chrome.promise });
    const signingIn = browser.openForSignIn(profile.id);
    browser.beginRemove(profile.id);
    chrome.resolve(CHROME);
    await expect(signingIn).rejects.toThrow(REMOVING);
    expect(spawns).toHaveLength(0);
  });
});

describe('a released session', () => {
  it('opens no tab when its Chrome finishes starting afterwards', async () => {
    const profile = await harbor();
    const launch = deferred<BrowserContext>();
    const context = new FakeContext();
    const { browser } = setup({ launch: () => launch.promise });
    const session = browser.session('conv-harbor', profile.id);
    const call = runBrowserTool(session, 'navigate', { url: 'https://app.example.com/' });
    await tick();
    await browser.releaseConversation('conv-harbor');
    launch.resolve(context as unknown as BrowserContext);
    expect(await call).toEqual({ content: [{ type: 'text', text: RELEASED }], isError: true });
    expect(context.opened).toHaveLength(0);
    expect(browser.status(profile.id).tabs).toBe(0);
  });

  it('closes a tab whose newPage finishes afterwards, and a popup of a tab closing with it', async () => {
    const profile = await harbor();
    const context = new FakeContext();
    const gate = deferred<void>();
    context.newPageGate = gate.promise;
    const { browser } = setup({ context });
    const session = browser.session('conv-harbor', profile.id);
    const call = runBrowserTool(session, 'open_tab', { url: 'https://app.example.com/' });
    await tick();
    await browser.releaseConversation('conv-harbor');
    gate.resolve();
    expect(await call).toEqual({ content: [{ type: 'text', text: RELEASED }], isError: true });
    expect(context.opened).toHaveLength(1);
    expect(context.opened[0]!.closed).toBe(true);
    expect(context.opened[0]!.calls.some((c) => c.name === 'goto')).toBe(false);

    context.newPageGate = undefined;
    const other = browser.session('conv-tempo', profile.id);
    await runBrowserTool(other, 'navigate', { url: 'https://app.example.com/' });
    const tab = context.opened[1]!;
    await browser.releaseConversation('conv-tempo');
    const popup = new FakePage(context, 'https://app.example.com/help');
    tab.emit('popup', popup);
    expect(popup.closed).toBe(true);
    expect(other.currentPage()).toBeUndefined();
    expect(browser.status(profile.id).tabs).toBe(0);
  });
});

describe("the Chrome's dialog listener", () => {
  it('leaves session tabs to handle_dialog; with no window other tabs are answered as Playwright would; with a window they stay for the user', async () => {
    for (const showWindow of [false, true]) {
      const profile = await profiles.create({ name: showWindow ? 'Tempo tools' : 'Harbor tools', showWindow });
      const context = new FakeContext();
      const { browser } = setup({ context });
      const session = browser.session(`conv-${profile.id}`, profile.id);
      await runBrowserTool(session, 'navigate', { url: 'https://app.example.com/' });
      const own = new FakeDialog('confirm', 'Release the berth?', context.opened[0]!);
      const userTab = new FakeDialog('confirm', 'Delete the draft?', new FakePage(context, 'https://app.example.com/drafts'));
      const leaving = new FakeDialog('beforeunload', '', new FakePage(context, 'https://app.example.com/drafts'));
      const pageless = new FakeDialog('alert', 'Saved', null);
      for (const d of [own, userTab, leaving, pageless]) context.emit('dialog', d);
      await tick();
      expect(own.calls, `showWindow ${showWindow}`).toEqual([]);
      expect(userTab.calls).toEqual(showWindow ? [] : ['dismiss']);
      expect(leaving.calls).toEqual(showWindow ? [] : ['accept']);
      expect(pageless.calls).toEqual(showWindow ? [] : ['dismiss']);
    }
  });
});

describe('browser tools', () => {
  async function onPage(url = 'https://app.example.com/berths') {
    const profile = await harbor();
    const context = new FakeContext();
    const { browser, launches } = setup({ context });
    const session = browser.session('conv-harbor', profile.id);
    const run = (tool: string, args: Record<string, unknown> = {}) => runBrowserTool(session, tool, args);
    await run('open_tab', url === 'about:blank' ? {} : { url });
    const page = context.opened[0]!;
    page.titleText = 'Berths';
    return { browser, context, session, page, run, launches };
  }

  it('page tools refuse a session without tabs (opening none) and a tab that is not a web page; that call has no site', async () => {
    const profile = await harbor();
    const { browser, launches } = setup();
    const session = browser.session('conv-harbor', profile.id);
    for (const tool of ['snapshot', 'evaluate', 'screenshot', 'console', 'hover', 'scroll', 'wait_for', 'upload_file', 'handle_dialog']) {
      expect(await runBrowserTool(session, tool, { expression: '1', ref: 'e2', paths: ['/Users/alex/tempo/a.txt'], seconds: 1, accept: true }), tool)
        .toEqual({ content: [{ type: 'text', text: OPEN_A_WEB_PAGE }], isError: true });
    }
    expect(await runBrowserTool(session, 'navigate', { action: 'back' })).toMatchObject({ isError: true, content: [{ text: OPEN_A_WEB_PAGE }] });
    expect(launches).toHaveLength(0);

    for (const url of ['about:blank', 'data:text/html,<h1>Berths</h1>', 'chrome-error://chromewebdata/']) {
      const { session: s, page, run } = await onPage('about:blank');
      page.navigate(url);
      expect(browserToolSite('evaluate', { expression: '1' }, s)).toBeUndefined();
      expect(browserToolSite('tabs', {}, s)).toBeUndefined();
      expect(await run('evaluate', { expression: 'fetch("https://mail.example.com/", { credentials: "include" })' })).toMatchObject({ isError: true, content: [{ text: OPEN_A_WEB_PAGE }] });
      expect(await run('snapshot')).toMatchObject({ isError: true, content: [{ text: OPEN_A_WEB_PAGE }] });
      expect(page.calls.filter((c) => c.name === 'evaluate' || c.name === 'ariaSnapshot')).toEqual([]);
      expect(textOf(await run('tabs'))).toBe(`* 0: Berths — ${url}`);
      for (const b of browsers.splice(0)) await b.dispose();
    }
  });

  it('a tab showing a dialog: page tools return at once saying so, errors name it, and a main-frame navigation clears it', async () => {
    const { session, page, run } = await onPage();
    const dialog = new FakeDialog('confirm', 'Release the berth?', page);
    page.emit('dialog', dialog);
    expect(session.dialogOf(page as unknown as Page)).toBe(dialog);

    const waiting = await run('snapshot');
    expect(waiting).toEqual({ content: [{ type: 'text', text: `Not done: answer the page's dialog first.\nPage: https://app.example.com/berths\nA confirm dialog is open: “Release the berth?”. Answer it with handle_dialog.` }] });
    expect(await run('evaluate', { expression: '1' })).toMatchObject({ content: [{ text: expect.stringMatching(/^Not done: answer the page's dialog first\./) }] });
    expect(page.calls.filter((c) => c.name === 'ariaSnapshot' || c.name === 'evaluate')).toEqual([]);

    // A failing call that isn't held back (navigating away) still names the dialog.
    page.gotoError = new Error('page.goto: Timeout 30000ms exceeded.\nCall log: …');
    expect(await run('navigate', { url: 'https://app.example.com/moorings' })).toEqual({
      content: [{ type: 'text', text: 'Timeout 30000ms exceeded.\nA confirm dialog is open: “Release the berth?”. Answer it with handle_dialog.' }], isError: true,
    });
    page.gotoError = undefined;

    // The tab navigated: Chrome closed the dialog.
    await run('navigate', { url: 'https://app.example.com/moorings' });
    expect(session.dialogOf(page as unknown as Page)).toBeUndefined();
    expect(await run('handle_dialog', { accept: true })).toMatchObject({ isError: true, content: [{ text: 'No dialog is open in the current tab.' }] });
  });

  it('handle_dialog on a dialog Chrome already closed says so; other failures stay errors', async () => {
    const { page, run } = await onPage();
    const closed = new FakeDialog('alert', 'Saved', page);
    closed.acceptError = new Error('dialog.accept: Protocol error (Page.handleJavaScriptDialog): No dialog is showing');
    page.emit('dialog', closed);
    expect(await run('handle_dialog', { accept: true })).toEqual({ content: [{ type: 'text', text: 'The dialog was already closed.\nPage: Berths — https://app.example.com/berths' }] });
    const broken = new FakeDialog('prompt', 'Boat name?', page);
    broken.acceptError = new Error('dialog.dismiss: Target page, context or browser has been closed');
    page.emit('dialog', broken);
    expect(await run('handle_dialog', { accept: false })).toMatchObject({ isError: true, content: [{ text: 'Target page, context or browser has been closed' }] });
  });

  it("keeps a tab's console for its current document: a load starts over (a reload too), the page's own route changes don't", async () => {
    const { session, page, run } = await onPage();
    const message = (text: string) => ({ type: () => 'error', text: () => text, location: () => ({ url: page.url(), lineNumber: 3 }) });
    const texts = () => session.consoleOf(page as unknown as Page).map((e) => e.text);
    page.emit('console', message('tide feed offline'));
    // pushState and a #hash keep the live document's messages: nothing reloaded.
    page.route('https://app.example.com/berths#list');
    page.emit('pageerror', new Error('berth list failed'));
    page.route('https://app.example.com/berths/42');
    expect(texts()).toEqual(['tide feed offline', 'berth list failed']);
    page.navigate('https://app.example.com/moorings');
    expect(textOf(await run('console'))).toBe('No console messages.\nPage: Berths — https://app.example.com/moorings');
    page.emit('console', message('moorings ready'));
    expect(textOf(await run('console'))).toMatch(/^\[error\] moorings ready \(https:\/\/app\.example\.com\/moorings:3\)/);
    // A reload is a new document at the same URL: what the last load logged goes.
    page.navigate('https://app.example.com/moorings');
    expect(texts()).toEqual([]);
    // Messages logged between the commit and the load belong to the new document.
    page.emit('console', message('moorings ready'));
    page.emit('framenavigated', page.frame);
    page.emit('console', message('early on the next page'));
    page.emit('domcontentloaded');
    expect(texts()).toEqual(['early on the next page']);
  });

  it('type slowly: the timeout grows with the text; text too long to finish is refused before the field is emptied', async () => {
    const { page, run } = await onPage();
    await run('type', { ref: 'e5', text: 'Kestrel', slowly: true });
    await run('type', { ref: 'e5', text: 'ä'.repeat(TYPE_SLOWLY_MAX_CHARS), slowly: true });
    const timeouts = page.calls.filter((c) => c.name === 'pressSequentially').map((c) => (c.args[1] as { timeout: number }).timeout);
    expect(timeouts).toEqual([15_000 + 7 * 50, 15_000 + TYPE_SLOWLY_MAX_CHARS * 50]);
    page.calls.length = 0;
    expect(await run('type', { ref: 'e5', text: 'x'.repeat(TYPE_SLOWLY_MAX_CHARS + 1), slowly: true })).toEqual({
      content: [{ type: 'text', text: `The text is too long to type slowly (${TYPE_SLOWLY_MAX_CHARS + 1} characters, at most ${TYPE_SLOWLY_MAX_CHARS}). Type it without slowly.` }], isError: true,
    });
    expect(page.calls).toEqual([]);
    await run('type', { ref: 'e5', text: 'x'.repeat(5_000) });
    expect(page.calls.map((c) => c.name)).toEqual(['fill']);
  });

  it('a host:port or bare host gets http:// on loopback and https:// elsewhere; other schemes are refused before any tab opens', async () => {
    const profile = await harbor();
    const context = new FakeContext();
    const { browser, launches } = setup({ context });
    const session = browser.session('conv-harbor', profile.id);
    const cases: [string, string, string][] = [
      ['localhost:3000', 'localhost', 'http://localhost:3000'],
      ['localhost', 'localhost', 'http://localhost'],
      ['app.localhost:5173/berths', 'app.localhost', 'http://app.localhost:5173/berths'],
      ['127.0.0.1:5173', '127.0.0.1', 'http://127.0.0.1:5173'],
      ['127.1.2.3', '127.1.2.3', 'http://127.1.2.3'],
      ['[::1]:8080/', '[::1]', 'http://[::1]:8080/'],
      ['app.example.com:8443/path', 'app.example.com', 'https://app.example.com:8443/path'],
      ['example.com', 'example.com', 'https://example.com'],
      ['  http://example.com/tide ', 'example.com', 'http://example.com/tide'],
    ];
    for (const [input, site] of cases) expect(browserToolSite('navigate', { url: input }, session), input).toBe(site);
    for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'file:///etc/hosts', 'about:blank', 'mailto:alex@example.com', 'chrome://settings']) {
      expect(() => browserToolSite('navigate', { url: bad }, session), bad).toThrow(`Only web pages (http and https) can be opened: ${bad}`);
      expect(await runBrowserTool(session, 'navigate', { url: bad }), bad).toMatchObject({ isError: true });
      expect(await runBrowserTool(session, 'open_tab', { url: bad }), bad).toMatchObject({ isError: true });
    }
    expect(launches).toHaveLength(0);
    for (const [input, , url] of cases) await runBrowserTool(session, 'navigate', { url: input });
    expect(context.opened).toHaveLength(1);
    expect(context.opened[0]!.calls.filter((c) => c.name === 'goto').map((c) => c.args[0])).toEqual(cases.map((c) => c[2]));
    // With an action, navigate works on the current tab (its site), whatever url says.
    expect(browserToolSite('navigate', { action: 'reload', url: 'https://mail.example.com/' }, session)).toBe('example.com');
  });

  it('an action Chrome says opened a tab reports that tab once it arrives; any other action waits for none', async () => {
    const { context, page, run } = await onPage();
    const cdp = Object.assign(new EventEmitter(), { send: async () => ({}) });
    context.cdp = cdp;
    // No window opened: the click returns right away with the page it acted on.
    let started = Date.now();
    expect(textOf(await run('click', { ref: 'e2', element: 'Book berth' }))).toBe('Clicked Book berth (e2).\nPage: Berths — https://app.example.com/berths');
    expect(Date.now() - started).toBeLessThan(1_000);

    // Chrome announces the window during the click; Playwright's popup comes later (after the new tab's first response).
    const popup = new FakePage(context, 'https://app.example.com/moorings');
    popup.titleText = 'Moorings';
    page.onAction = () => {
      cdp.emit('Page.windowOpen', { url: 'https://app.example.com/moorings' });
      setTimeout(() => page.emit('popup', popup), 300);
    };
    started = Date.now();
    expect(textOf(await run('press_key', { key: 'Enter' }))).toBe('Pressed Enter.\nOpened a new tab (now the current tab).\nPage: Moorings — https://app.example.com/moorings');
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect(textOf(await run('tabs'))).toBe('  0: Berths — https://app.example.com/berths\n* 1: Moorings — https://app.example.com/moorings');
  });

  it('a click that closed its own tab says so, instead of claiming a new tab opened', async () => {
    const { session, context, page, run } = await onPage();
    const second = await session.openTab() as unknown as FakePage;
    second.navigate('https://app.example.com/moorings');
    second.titleText = 'Moorings';
    session.selectTab(0);
    const cdp = Object.assign(new EventEmitter(), { send: async () => ({}) });
    context.cdp = cdp;
    // window.close() on the tab the click ran on: the session falls back to the tab left open.
    page.onAction = () => {
      void page.close();
    };
    expect(textOf(await run('click', { ref: 'e2', element: 'Close' })))
      .toBe('Clicked Close (e2).\nThat tab closed; this is the tab it left behind.\nPage: Moorings — https://app.example.com/moorings');
  });

  it('upload_file refuses every path without upload roots, before touching the input', async () => {
    const { page, run } = await onPage();
    expect(await run('upload_file', { ref: 'e4', paths: ['/Users/alex/.ssh/id_ed25519'] })).toEqual({
      content: [{ type: 'text', text: "/Users/alex/.ssh/id_ed25519 is outside the session's project folder. Files to upload must be inside it: ask the user to copy the file there." }], isError: true,
    });
    expect(page.calls.filter((c) => c.name === 'setInputFiles')).toEqual([]);
  });

  it('marks as read-only only the tools that change nothing, since the CLI runs those side by side', () => {
    const readOnly = browserToolList().filter((t) => t.annotations?.readOnlyHint).map((t) => t.name);
    expect(readOnly).toEqual(['tabs', 'snapshot', 'screenshot', 'console']);
    expect(browserToolList().find((t) => t.name === 'evaluate')?.description).toContain('a function such as () => … which is called');
  });
});
