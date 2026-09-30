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
import type { BrowserActivity, BrowserCursor, BrowserFrame, BrowserInputEvent, BrowserProfile, BrowserProfileStatus, BrowserView, ChromeInstall } from '@shared/browser';
import { AgentBrowser, type AgentBrowserOptions, type LaunchRequest } from '../../../../src/main/browser/AgentBrowser';
import { BrowserProfiles, type BrowserProfilesFile } from '../../../../src/main/browser/BrowserProfiles';
import {
  browserToolList, browserToolSite, LEAVE_CONFIRM_WAIT_MS, LOST_TAB, navigatedMidCall, runBrowserTool, TABS_CHANGED, TYPE_SLOWLY_MAX_CHARS, USER_DIALOG_REFUSED,
  USER_DIALOG_WAIT, USER_LEAVE_REFUSED, USER_LEAVE_WAITING, USER_STAYED,
} from '../../../../src/main/browser/browserTools';
import { CRASHED_TAB, CRASHED_UNREACHABLE, USER_TAB_CLOSE_REFUSED } from '../../../../src/main/browser/BrowserSession';
import { CAST_SIZE_WAIT_MS, VIEWPORT_AGENT_HOLD_MS, VIEWPORT_DEBOUNCE_MS } from '../../../../src/main/browser/Viewer';
import {
  CURSOR_PROBE, DEVICE_PIXEL_RATIO, FAVICON_LINKS, FOCUSED_SELECT_PROBE, SELECT_APPLY, SELECT_DESCRIBE, SELECT_PROBE, VISIBILITY_STATE,
} from '../../../../src/main/browser/pageScripts';
import { JsonStore } from '../../../../src/main/store/jsonStore';
import {
  BACKGROUND_AFTER_MS, CAST_COMMIT_RESTART_MS, CAST_WATCHDOG_MAX, CAST_WATCHDOG_MS, PRIME_AFTER_MS, REASSERT_AFTER_MS, type CdpLike,
} from '../../../../src/main/browser/TabDriver';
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
  onAccept?: () => void;
  onDismiss?: () => void;
  constructor(private readonly kind: string, private readonly text: string, private readonly owner: FakePage | null, private readonly def = '') {}
  type() { return this.kind; }
  message() { return this.text; }
  defaultValue() { return this.def; }
  page() { return this.owner as unknown as Page | null; }
  async accept(promptText?: string) {
    this.calls.push(promptText === undefined ? 'accept' : `accept:${promptText}`);
    if (this.acceptError) throw this.acceptError;
    this.onAccept?.();
  }
  async dismiss() {
    this.calls.push('dismiss');
    if (this.acceptError) throw this.acceptError;
    this.onDismiss?.();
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
  async screenshot(o: unknown) { this.record('screenshot', o); return Buffer.from([0xff, 0xd8, 0xff, 0xd9]); }
}

let nextTargetId = 0;

/** A tab: navigation emits framenavigated on its main frame; `onAction` lets a test open a dialog or a new tab mid-action. */
class FakePage extends EventEmitter {
  readonly calls: { name: string; selector?: string; args: unknown[] }[] = [];
  closed = false;
  titleText = '';
  gotoError?: Error;
  onAction: (name: string) => Promise<void> | void = () => undefined;
  /** What a main-world script in the page answers (clipboard.ts): by the function's name. */
  evaluateIn: (name: string, arg: unknown) => unknown = () => undefined;
  readonly frame = {
    url: () => this.currentUrl, parentFrame: () => null, childFrames: () => [],
    evaluate: async (fn: (...a: unknown[]) => unknown, arg?: unknown) => {
      this.calls.push({ name: `frame.evaluate:${fn.name}`, args: [arg] });
      return this.evaluateIn(fn.name, arg);
    },
  };
  /** A beforeunload handler: closing with runBeforeUnload raises "Leave site?" instead of closing. */
  beforeUnload = false;
  frames() { return [this.frame]; }
  readonly keyboard = { press: async (key: string) => { this.calls.push({ name: 'keyboard.press', args: [key] }); await this.onAction('keyboard.press'); } };
  /** What `Target.createTarget` answers with and `Target.getTargetInfo` reports: how a background tab is matched to its page (§5.19). */
  readonly targetId = `target-${(nextTargetId += 1)}`;
  constructor(private readonly owner: FakeContext, private currentUrl = 'about:blank') {
    super();
  }
  url() { return this.currentUrl; }
  isClosed() { return this.closed; }
  mainFrame() { return this.frame; }
  context() { return this.owner; }
  async title() { return this.titleText; }
  async close(o?: { runBeforeUnload?: boolean }) {
    if (this.closed) return;
    this.calls.push({ name: 'close', args: [o] });
    if (o?.runBeforeUnload && this.beforeUnload) {
      const dialog = new FakeDialog('beforeunload', '', this);
      dialog.onAccept = () => {
        this.closed = true;
        this.emit('close', this);
      };
      this.emit('dialog', dialog);
      return;
    }
    this.closed = true;
    this.emit('close', this);
  }
  locator(selector: string) { return new FakeLocator(this, selector); }
  /** Playwright's action pointer (§5.19a): shown on the viewed tab only, while watched. */
  readonly cast = { actions: 0, hidden: 0 };
  readonly screencast = {
    showActions: async () => {
      this.cast.actions += 1;
    },
    hideActions: async () => {
      this.cast.hidden += 1;
    },
  };
  /** The agent's screenshot tool (the options are recorded: always CSS pixels, TF 5.14). */
  async screenshot(o?: unknown) {
    this.calls.push({ name: 'screenshot', args: [o] });
    return Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x05, 0x00, 0x09, 0x01, 0x01, 0x11, 0x00]);
  }
  async bringToFront() { throw new Error('bringToFront would take the owner\'s focus (§5.19)'); }
  async waitForLoadState() {}
  async ariaSnapshot() {
    this.calls.push({ name: 'ariaSnapshot', args: [] });
    return '- heading "Berths" [level=1] [ref=e2]';
  }
  async evaluate(fn: unknown, arg: unknown) {
    this.calls.push({ name: 'evaluate', args: [fn, arg] });
    return 'evaluated';
  }
  async waitForTimeout(ms: number) {
    this.calls.push({ name: 'waitForTimeout', args: [ms] });
    await this.onAction('waitForTimeout');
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
  /** Every `Target.createTarget` MuxCode sent, so a test can prove tabs are made in the background. */
  readonly created: { url?: string; background?: boolean }[] = [];
  /** Set when `context.newPage()` was used, which for a tab would mean Chrome came to the front. */
  usedNewPage = false;
  /** Every command sent on a browser-level session (the no-focus-theft check reads it). */
  readonly browserSent: string[] = [];
  newPageGate?: Promise<void>;
  cdp?: EventEmitter & { send(method: string, params?: unknown): Promise<unknown> };
  async newPage(): Promise<Page> {
    this.usedNewPage = true;
    if (this.newPageGate) await this.newPageGate;
    const page = new FakePage(this);
    this.opened.push(page);
    return page as unknown as Page;
  }
  pages() { return this.opened; }
  /**
   * The browser-level DevTools session MuxCode asks for the download folder and for background tabs (§5.19). `Target.createTarget`
   * makes the tab and announces it on 'page' a tick later, like Chrome does: the code under test must not assume the event has
   * already arrived when the command answers, nor that it has not.
   */
  browser() {
    return {
      newBrowserCDPSession: async () => ({
        send: async (method: string, params?: { url?: string; background?: boolean }) => {
          this.browserSent.push(method);
          if (method !== 'Target.createTarget') return {};
          this.created.push({ url: params?.url, background: params?.background });
          if (this.newPageGate) await this.newPageGate;
          const page = new FakePage(this, params?.url ?? 'about:blank');
          this.opened.push(page);
          setTimeout(() => this.emit('page', page), 0);
          return { targetId: page.targetId };
        },
        detach: async () => undefined,
      }),
    };
  }
  /** Answers `Target.getTargetInfo` from the page itself; everything else is the session a test installed, events included. */
  async newCDPSession(page?: FakePage) {
    const delegate = this.cdp;
    const session = {
      send: async (method: string, params?: unknown) => {
        if (method === 'Target.getTargetInfo') return { targetInfo: { targetId: page?.targetId } };
        if (!delegate) throw new Error('no DevTools session in this fake');
        return delegate.send(method, params);
      },
      detach: async () => undefined,
      on: (event: string, listener: (...a: unknown[]) => void) => { delegate?.on(event, listener); return session; },
      once: (event: string, listener: (...a: unknown[]) => void) => { delegate?.once(event, listener); return session; },
      off: (event: string, listener: (...a: unknown[]) => void) => { delegate?.off(event, listener); return session; },
    };
    return session;
  }
  async close() {
    this.emit('close');
  }
}

let root: string;
let profiles: BrowserProfiles;
let browsers: AgentBrowser[];
const allCdps: FakeCdp[] = [];
const allContexts: FakeContext[] = [];
/** Every DevTools command any tab session sent, in order: a test can tell which of two sessions spoke first. */
const cdpLog: { cdp: FakeCdp; method: string }[] = [];

beforeEach(async () => {
  root = makeTempDir('muxcode-agent-browser-unit-');
  profiles = new BrowserProfiles({
    store: new JsonStore<BrowserProfilesFile>({ path: path.join(root, 'browser-profiles.json'), defaults: () => ({ version: 1, profiles: [] }), debounceMs: 5 }),
    root: path.join(root, 'browser-profiles'), home: root,
  });
  await profiles.load();
  browsers = [];
  named = 0;
  allCdps.length = 0;
  allContexts.length = 0;
  cdpLog.length = 0;
});

afterEach(async () => {
  vi.useRealTimers();
  // No focus theft, ever (§5.19): nothing here may activate a target or bring a page to front, with or without a window.
  for (const cdp of allCdps) expect(cdp.methods().filter((m) => m === 'Target.activateTarget' || m === 'Page.bringToFront')).toEqual([]);
  for (const c of allContexts) expect(c.browserSent.filter((m) => m === 'Target.activateTarget' || m === 'Page.bringToFront')).toEqual([]);
  for (const b of browsers) await b.dispose();
  await profiles.flush();
  fs.rmSync(root, { recursive: true, force: true });
});

function setup({ context = new FakeContext(), ...o }: Partial<AgentBrowserOptions> & { context?: FakeContext } = {}) {
  allContexts.push(context);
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

  it('opens tabs in the background, so working the browser never pulls Chrome in front of the owner', async () => {
    const { context } = await onPage();
    // Made by raw CDP with `background: true` — `context.newPage()` has no such flag, and Chrome raises the tab it makes.
    expect(context.created).toEqual([{ url: 'about:blank', background: true }]);
    expect(context.usedNewPage).toBe(false);
    // The start URL carries no marker: one with a fragment makes Chrome attach a second frame, and every aria-ref gains an `f1`.
    expect(context.created[0]!.url).toBe('about:blank');
  });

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

// ---- the in-app browser (§5.19a, TF 5.14) -----------------------------------------------------------------------------------------------

/** A 10×7 JPEG header (the shape of a 1000×700 page): a real SOF0 segment, so a frame's size is read the way production reads it. */
const JPEG_11x7 = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x07, 0x00, 0x0a, 0x01, 0x01, 0x11, 0x00]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A tab's DevTools session: records every command (and its detach), answers what the driver asks, emits what a test tells it to. */
class FakeCdp extends EventEmitter {
  readonly sent: { method: string; params?: Record<string, unknown> }[] = [];
  detached = false;
  title = '';
  history = { currentIndex: 0, entries: [{ id: 1, url: 'about:blank' }] };
  /** Runtime.callFunctionOn answers, by page script: a value, null (no element), or { objectId }. */
  probe: (fn: string, args: unknown[], objectId?: string) => unknown = () => undefined;
  /** Holds every Input.* reply while set (the page is busy). */
  hold?: Promise<void>;
  /** Holds only mouse presses and releases (the page has not handled the click yet). */
  holdPress?: Promise<void>;
  constructor(readonly page: FakePage) {
    super();
    allCdps.push(this);
  }
  methods() { return this.sent.map((x) => x.method); }
  of(method: string) { return this.sent.filter((x) => x.method === method).map((x) => x.params); }
  input() { return this.sent.filter((x) => x.method.startsWith('Input.dispatch') || x.method.startsWith('Input.ime') || x.method === 'Input.insertText'); }
  /** Delays one command's reply (a slow renderer), by method. */
  delay: Record<string, number> = {};
  async send(method: string, params?: Record<string, unknown>) {
    this.sent.push({ method, ...(params ? { params } : {}) });
    if (this.delay[method]) await sleep(this.delay[method]);
    cdpLog.push({ cdp: this, method });
    if (this.detached) throw new Error('Target closed');
    switch (method) {
      case 'Page.getFrameTree': return { frameTree: { frame: { id: 'main', url: this.page.url() } } };
      case 'Page.getNavigationHistory': return this.history;
      case 'Target.getTargetInfo': return { targetInfo: { title: this.title, url: this.page.url() } };
      case 'Runtime.evaluate': return { result: { value: [1280, 813] } };
      case 'Page.createIsolatedWorld': return { executionContextId: 7 };
      case 'Runtime.callFunctionOn': {
        const args = ((params?.arguments ?? []) as { value: unknown }[]).map((a) => a.value);
        const v = await this.probe(String(params?.functionDeclaration), args, params?.objectId as string | undefined);
        if (v === null) return { result: { type: 'object', subtype: 'null' } };
        if (v && typeof v === 'object' && 'objectId' in v) return { result: v };
        return { result: { type: typeof v, value: v } };
      }
      case 'Page.captureScreenshot': return { data: JPEG_11x7.toString('base64') };
      case 'Page.getLayoutMetrics': return { cssLayoutViewport: { clientWidth: 1280, clientHeight: 813 } };
      default:
        if (method.startsWith('Input.') && this.hold) await this.hold;
        if (method === 'Input.dispatchMouseEvent' && (params?.type === 'mousePressed' || params?.type === 'mouseReleased') && this.holdPress) await this.holdPress;
        return {};
    }
  }
  async detach() {
    this.sent.push({ method: 'detach' });
    this.detached = true;
  }
  frame(o: { deviceWidth?: number; deviceHeight?: number; sessionId?: number } = {}) {
    this.emit('Page.screencastFrame', { data: JPEG_11x7.toString('base64'), sessionId: o.sessionId ?? 1, metadata: { deviceWidth: o.deviceWidth ?? 1000, deviceHeight: o.deviceHeight ?? 700 } });
  }
}

async function inApp(o: { profileFor?: () => string | undefined; showWindow?: boolean; onCdp?: (cdp: FakeCdp) => void; reattach?: AgentBrowserOptions['reattach'] } = {}) {
  const profile = await harbor({ showWindow: o.showWindow ?? false });
  const context = new FakeContext();
  const cdps = new Map<FakePage, FakeCdp>();
  const written: { text: string; html?: string }[] = [];
  const state = { clip: { text: '', html: '' }, picks: [] as (string[] | null)[], asked: [] as { multiple: boolean; conversationId: string }[] };
  const { browser, launches } = setup({
    context,
    profileFor: o.profileFor ?? (() => profile.id),
    deviceScale: () => 2,
    openCdp: async (_c, page) => {
      const cdp = new FakeCdp(page as unknown as FakePage);
      cdps.set(page as unknown as FakePage, cdp);
      o.onCdp?.(cdp);
      return cdp as unknown as CdpLike;
    },
    clipboard: { read: async () => ({ ...state.clip }), write: async (c) => void written.push(c) },
    pickFiles: async (o) => {
      state.asked.push(o);
      return state.picks.shift() ?? null;
    },
    fetchIcon: async (url) => `data:image/png;base64,${Buffer.from(url).toString('base64')}`,
    ...(o.reattach ? { reattach: o.reattach } : {}),
  });
  const views: BrowserView[] = [];
  const frames: BrowserFrame[] = [];
  const cursors: BrowserCursor[] = [];
  const favicons: { tabId: string; favicon?: string }[] = [];
  const activities: BrowserActivity[] = [];
  browser.on('view', (v: BrowserView) => views.push(v));
  browser.on('frame', (f: BrowserFrame) => frames.push(f));
  browser.on('cursor', (c: { cursor: BrowserCursor }) => cursors.push(c.cursor));
  browser.on('favicon', (f: { tabId: string; favicon?: string }) => favicons.push(f));
  browser.on('activity', (a: BrowserActivity) => activities.push(a));
  const conv = 'conv-harbor';
  const session = browser.session(conv, profile.id);
  const run = (tool: string, args: Record<string, unknown> = {}) => runBrowserTool(session, tool, args);
  const idOf = (page: FakePage) => page.targetId;
  const cdpOf = (page: FakePage) => {
    const c = cdps.get(page);
    if (!c) throw new Error(`no driver on ${page.targetId}`);
    return c;
  };
  const view = () => browser.view(conv);
  const input = (page: FakePage, ev: BrowserInputEvent) => browser.input(conv, idOf(page), ev);
  const down = (page: FakePage, x = 10, y = 20, o: { clickCount?: number; button?: 'left' | 'right' } = {}) => input(page, {
    kind: 'mouse', type: 'down', x, y, button: o.button ?? 'left', buttons: o.button === 'right' ? 2 : 1, clickCount: o.clickCount ?? 1, modifiers: 0,
  });
  const up = (page: FakePage, x = 10, y = 20) => input(page, { kind: 'mouse', type: 'up', x, y, button: 'left', buttons: 0, clickCount: 1, modifiers: 0 });
  return { profile, context, browser, launches, session, run, conv, cdps, cdpOf, idOf, view, views, frames, cursors, favicons, activities, written, state, input, down, up };
}

const until = (fn: () => void | Promise<void>, timeout = 2_000) => vi.waitFor(fn, { timeout, interval: 5 });

describe('the in-app browser: drivers and sizes (D1–D3, TF 5.14)', () => {
  it('attaches to every tab; unsized, each attach heals a leftover size once (set to the page\'s own size, then clear)', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    await r.session.openTab();
    await r.browser.watch(r.conv);
    expect(r.cdps.size).toBe(2);
    for (const page of r.context.opened) {
      const cdp = r.cdpOf(page);
      expect(cdp.methods()).toEqual(expect.arrayContaining(['Page.enable', 'Emulation.setFocusEmulationEnabled', 'Input.setInterceptDrags']));
      expect(cdp.of('Input.setInterceptDrags')).toEqual([{ enabled: true }]);
      // A lone clear from a session that never set a size does nothing: set to the page's size, then clear (TF 5.14 [E]).
      expect(cdp.of('Emulation.setDeviceMetricsOverride')).toEqual([{ width: 1280, height: 813, deviceScaleFactor: 0, mobile: false }]);
      expect(cdp.methods().filter((m) => m === 'Emulation.clearDeviceMetricsOverride')).toHaveLength(1);
    }
  });

  it('applies a size reported before the watch at the watch, on every tab, with deviceScaleFactor 0 (never an emulated scale)', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    await r.session.openTab();
    r.browser.setViewport(r.conv, 'surface-tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    const view = await r.browser.watch(r.conv);
    expect(view).toMatchObject({ viewport: { width: 1000, height: 700 }, deviceScale: 2 });
    for (const page of r.context.opened) {
      expect(r.cdpOf(page).of('Emulation.setDeviceMetricsOverride')).toEqual([{ width: 1000, height: 700, deviceScaleFactor: 0, mobile: false }]);
      expect(r.cdpOf(page).methods()).not.toContain('Emulation.clearDeviceMetricsOverride');
    }
    // The viewed tab casts, boxed at the surface's device pixels.
    const viewed = r.context.opened.find((p) => p.targetId === view.viewedTabId)!;
    expect(r.cdpOf(viewed).of('Page.startScreencast')).toEqual([{ format: 'jpeg', quality: 80, maxWidth: 2000, maxHeight: 1400, everyNthFrame: 1 }]);
    const other = r.context.opened.find((p) => p !== viewed)!;
    expect(r.cdpOf(other).methods()).not.toContain('Page.startScreencast');
  });

  it('lets the largest surface decide, switches when it goes, clears 250 ms after the last one, and holds a resize while a tool runs', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    r.browser.setViewport(r.conv, 'tab', { width: 1200, height: 800, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    const sizes = () => r.cdpOf(page).of('Emulation.setDeviceMetricsOverride').map((p) => `${p!.width}x${p!.height}`);
    expect(sizes()).toEqual(['1200x800']);
    r.browser.setViewport(r.conv, 'dock', { width: 360, height: 300, zoom: 1, dpr: 2 });
    await sleep(200);
    expect(sizes()).toEqual(['1200x800']);   // the tab is larger
    r.browser.setViewport(r.conv, 'tab', null);
    await until(() => expect(sizes()).toEqual(['1200x800', '800x667']));   // the dock, at least 800 wide, its aspect kept
    expect(r.cdpOf(page).of('Page.startScreencast').at(-1)).toMatchObject({ maxWidth: 720, maxHeight: 600 });
    // A tool runs: the new size waits (never mid-action)...
    r.session.agentBegin('click');
    r.browser.setViewport(r.conv, 'dock', { width: 1400, height: 900, zoom: 1, dpr: 2 });
    await sleep(400);
    expect(sizes()).toHaveLength(2);
    r.session.agentEnd();
    await until(() => expect(sizes().at(-1)).toBe('1400x900'));
    // ...and with no surface left, the tabs go back to Chrome's own size after the handover grace.
    r.browser.setViewport(r.conv, 'dock', null);
    await sleep(150);
    expect(r.cdpOf(page).methods().filter((m) => m === 'Emulation.clearDeviceMetricsOverride')).toHaveLength(0);
    await until(() => expect(r.cdpOf(page).methods().filter((m) => m === 'Emulation.clearDeviceMetricsOverride')).toHaveLength(1));
    expect(r.view().viewport).toBeUndefined();
  });

  it('a resize restarts the viewed tab\'s cast at once even while another tab, held by a JS dialog, has not answered its new size', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    await r.run('open_tab', { url: 'https://harbor.example.com/tides' });
    const [held, viewed] = r.context.opened;
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    expect(r.view().viewedTabId).toBe(viewed!.targetId);
    r.cdpOf(held!).delay['Emulation.setDeviceMetricsOverride'] = 5_000;   // a dialog holds that tab's renderer
    r.browser.setViewport(r.conv, 'tab', { width: 1200, height: 800, zoom: 1, dpr: 2 });
    await until(() => expect(r.cdpOf(viewed!).of('Page.startScreencast').at(-1)).toMatchObject({ maxWidth: 2400, maxHeight: 1600 }), 1_000);
    expect(r.cdpOf(held!).of('Emulation.setDeviceMetricsOverride').at(-1)).toMatchObject({ width: 1200, height: 800 });   // sent all the same
  });

  it('clears each tab\'s size BEFORE its session detaches on unwatch (an override outlives its session, TF 5.14 [E])', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    await r.session.openTab();
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    await r.browser.unwatch(r.conv);
    for (const page of r.context.opened) {
      const m = r.cdpOf(page).methods();
      expect(m.at(-1)).toBe('detach');
      expect(m.lastIndexOf('Emulation.clearDeviceMetricsOverride')).toBeGreaterThan(m.lastIndexOf('Emulation.setDeviceMetricsOverride'));
      expect(m.lastIndexOf('Emulation.clearDeviceMetricsOverride')).toBeLessThan(m.indexOf('detach'));
    }
    // Setting a size for an unknown conversation's surface going away never throws.
    expect(() => r.browser.setViewport('conv-gone', 'surface', null)).not.toThrow();
  });
});

describe('the in-app browser: a panel closed and opened again (unwatch, then watch)', () => {
  it('the new watch waits for the old drivers to clear their sizes: a late clear would reset the page under the new size (TF 5.14 [E])', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    const old = r.cdpOf(page);
    old.delay['Page.stopScreencast'] = 40;   // a busy renderer: the old session is slow to let go
    const leaving = r.browser.unwatch(r.conv);
    r.browser.setViewport(r.conv, 'dock', { width: 1200, height: 800, zoom: 1, dpr: 2 });
    const view = await r.browser.watch(r.conv);
    await leaving;
    const fresh = r.cdpOf(page);
    expect(fresh).not.toBe(old);
    expect(view.viewport).toEqual({ width: 1200, height: 800 });
    const oldClear = cdpLog.findIndex((e) => e.cdp === old && e.method === 'Emulation.clearDeviceMetricsOverride');
    const freshSet = cdpLog.findIndex((e) => e.cdp === fresh && e.method === 'Emulation.setDeviceMetricsOverride');
    expect(oldClear).toBeGreaterThanOrEqual(0);
    expect(freshSet).toBeGreaterThan(oldClear);
    expect(fresh.of('Emulation.setDeviceMetricsOverride')).toEqual([{ width: 1200, height: 800, deviceScaleFactor: 0, mobile: false }]);
  });

  it('unwatch, watch, unwatch in quick succession ends unwatched: the watch that waited starts nothing', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    await r.browser.watch(r.conv);
    const old = r.cdpOf(page);
    old.delay['Page.stopScreencast'] = 40;
    const first = r.browser.unwatch(r.conv);
    const watching = r.browser.watch(r.conv);
    const second = r.browser.unwatch(r.conv);
    await Promise.all([first, watching, second]);
    await sleep(50);
    expect(r.cdpOf(page)).toBe(old);   // no new driver: nothing attached, nothing casting
    expect(r.view().streaming).toBe(false);
    expect(old.methods().at(-1)).toBe('detach');
  });
});

/** A tab's size commands as they went on the wire, in order ('1000x700' for a set, 'clear' for a clear). */
const sizeWire = (cdp: FakeCdp) => cdp.sent.flatMap((x) => (x.method === 'Emulation.setDeviceMetricsOverride' ? [`${x.params!.width}x${x.params!.height}`]
  : x.method === 'Emulation.clearDeviceMetricsOverride' ? ['clear'] : []));

describe('the in-app browser: a size asked for while a tab is still being attached (M1)', () => {
  it('is the size the tab ends at: the attach\'s heal, still probing, issues nothing after it', async () => {
    // The heal's probe is slow (a busy page): the surface reports its size while the tab is still being attached.
    const r = await inApp({ onCdp: (cdp) => { cdp.delay['Runtime.evaluate'] = 100; } });
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    const watching = r.browser.watch(r.conv);   // nobody sizes the session yet: the attach heals
    await until(() => expect(r.cdpOf(page).methods()).toContain('Runtime.evaluate'));
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await watching;
    await sleep(250);   // the probe answered long ago
    // Before the fix the heal's set-to-own-size and clear went out AFTER this size, leaving the page at Chrome's own 1280×813 while both
    // the viewer and the driver believed 1000×700 applied: nothing ever sent it again, and the page was drawn scaled down with bands.
    expect(sizeWire(r.cdpOf(page))).toEqual(['1000x700']);
    expect(r.view().viewport).toEqual({ width: 1000, height: 700 });
    // Asking again for the size it believes applied still sends nothing: the wire and the belief agree.
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await sleep(VIEWPORT_DEBOUNCE_MS + 50);
    expect(sizeWire(r.cdpOf(page))).toEqual(['1000x700']);
  });

  it('never lets a size land between the heal\'s set and its clear (they go out back to back)', async () => {
    // The heal's set answers slowly (its probe did not): a size asked for then must still be the last command.
    const r = await inApp({ onCdp: (cdp) => { cdp.delay['Emulation.setDeviceMetricsOverride'] = 100; } });
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    const watching = r.browser.watch(r.conv);
    await until(() => expect(r.cdpOf(page).methods()).toContain('Emulation.setDeviceMetricsOverride'));
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await watching;
    await sleep(250);
    expect(sizeWire(r.cdpOf(page))).toEqual(['1280x813', 'clear', '1000x700']);
  });

  it('a size that went away while its tab answered restarts no cast at its old box', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    const cdp = r.cdpOf(page);
    cdp.delay['Emulation.setDeviceMetricsOverride'] = 300;   // the tab is slow to answer this one
    r.browser.setViewport(r.conv, 'tab', { width: 1200, height: 800, zoom: 1, dpr: 2 });
    await until(() => expect(sizeWire(cdp).at(-1)).toBe('1200x800'));
    cdp.delay['Emulation.setDeviceMetricsOverride'] = 10;   // ...and quick with the next
    r.browser.setViewport(r.conv, 'dock', { width: 1400, height: 900, zoom: 1, dpr: 2 });
    await sleep(500);
    expect(sizeWire(cdp).at(-1)).toBe('1400x900');
    expect(cdp.of('Page.startScreencast').at(-1)).toMatchObject({ maxWidth: 2800, maxHeight: 1800 });
  });
});

describe('the in-app browser: a watch whose surface has not said its size yet', () => {
  it('casts nothing until the first size, then lays the tab out at it before its first frame (never a frame at Chrome\'s own size)', async () => {
    // A surface mounted again after its session was let go (the Browser tab returned to): unwatch cleared the sizes and put the tab back
    // at Chrome's own size, and the surface says its size only once main's view is in. The frame before it was the "screenshot look".
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    await r.browser.watch(r.conv);
    const cdp = r.cdpOf(page);
    await sleep(20);
    expect(cdp.methods()).not.toContain('Page.startScreencast');
    expect(cdp.methods()).not.toContain('Page.captureScreenshot');
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await until(() => expect(cdp.of('Page.startScreencast')).toHaveLength(1), 100);
    expect(cdp.of('Page.startScreencast')[0]).toMatchObject({ maxWidth: 2000, maxHeight: 1400 });
    const sent = cdp.sent.map((x) => (x.method === 'Emulation.setDeviceMetricsOverride' ? `set ${x.params!.width}x${x.params!.height}` : x.method));
    expect(sent.indexOf('set 1000x700')).toBeGreaterThan(-1);
    expect(sent.indexOf('set 1000x700')).toBeLessThan(sent.indexOf('Page.startScreencast'));
  });

  it('with no size at all it casts at the default box after CAST_SIZE_WAIT_MS; a size reported before the watch casts at once', async () => {
    expect(CAST_SIZE_WAIT_MS).toBe(250);
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    await r.browser.watch(r.conv);
    await sleep(CAST_SIZE_WAIT_MS - 100);
    expect(r.cdpOf(page).methods()).not.toContain('Page.startScreencast');
    await until(() => expect(r.cdpOf(page).of('Page.startScreencast')).toEqual([{ format: 'jpeg', quality: 80, maxWidth: 2560, maxHeight: 1800, everyNthFrame: 1 }]), 500);
    await r.browser.unwatch(r.conv);
    // The window's return after a hidden release says the sizes before it watches again (browserStore): nothing to wait for.
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    const again = r.cdpOf(page);
    expect(again.of('Page.startScreencast')).toEqual([{ format: 'jpeg', quality: 80, maxWidth: 2000, maxHeight: 1400, everyNthFrame: 1 }]);
  });

  it('an unwatch that keeps the surfaces leaves another window\'s size in place: the next watch casts at it at once (§5.10)', async () => {
    // A session moving to a window of its own: the new window's surface says its size before its watch arrives, and the old window's
    // unwatch (its own surfaces already forgotten by the handler) lands in between. Forgetting every surface there cast at Chrome's size.
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    r.browser.setViewport(r.conv, 'main', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    r.browser.setViewport(r.conv, 'main', null);
    r.browser.setViewport(r.conv, 'popout', { width: 1200, height: 800, zoom: 1, dpr: 2 });
    await r.browser.unwatch(r.conv, { keepSurfaces: true });
    const view = await r.browser.watch(r.conv);
    expect(r.cdpOf(page).of('Page.startScreencast')).toEqual([{ format: 'jpeg', quality: 80, maxWidth: 2400, maxHeight: 1600, everyNthFrame: 1 }]);
    expect(view.viewport).toEqual({ width: 1200, height: 800 });
  });
});

describe('the in-app browser: a size change while a screenshot of the tab is in flight', () => {
  // Measured on Chrome 153 (TF 5.14 [E]): a Page.captureScreenshot sent while the session has a size set puts that size back when it
  // answers. A second surface's watch primes a frame with one; the dock opened a moment later then never got its 800 px layout.
  it('sends the new size only once the screenshot answered, so the screenshot cannot put the old one back', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    const cdp = r.cdpOf(page);
    cdp.delay['Page.captureScreenshot'] = 150;
    await r.browser.watch(r.conv);   // a second surface: a frame is primed at once, with a screenshot
    await until(() => expect(cdp.methods()).toContain('Page.captureScreenshot'), 1_000);
    // The Browser tab hands over to the dock while the screenshot is in flight.
    r.browser.setViewport(r.conv, 'tab', null);
    r.browser.setViewport(r.conv, 'dock', { width: 360, height: 240, zoom: 1, dpr: 2 });
    await sleep(60);
    expect(sizeWire(cdp)).toEqual(['1000x700']);
    await until(() => expect(sizeWire(cdp)).toEqual(['1000x700', '800x533']), 500);
    const sent = cdp.sent.map((x) => (x.method === 'Emulation.setDeviceMetricsOverride' ? `set ${x.params!.width}x${x.params!.height}` : x.method));
    expect(sent.lastIndexOf('Page.captureScreenshot')).toBeLessThan(sent.indexOf('set 800x533'));
    // A newer size asked for while the first still waits supersedes it: only the last one goes out.
    await until(() => expect(cdp.of('Page.startScreencast')).toHaveLength(2));   // the cast restarted at the dock's box
    await sleep(10);
    cdp.delay['Page.captureScreenshot'] = 150;
    await r.browser.watch(r.conv);
    await until(() => expect(cdp.of('Page.captureScreenshot')).toHaveLength(2), 1_000);
    r.browser.setViewport(r.conv, 'dock', null);
    r.browser.setViewport(r.conv, 'tab-2', { width: 1100, height: 720, zoom: 1, dpr: 2 });
    r.browser.setViewport(r.conv, 'tab-2', null);
    r.browser.setViewport(r.conv, 'tab-3', { width: 1200, height: 760, zoom: 1, dpr: 2 });
    await sleep(300);
    expect(sizeWire(cdp)).toEqual(['1000x700', '800x533', '1200x760']);
  });

  it('sets the size again when a cast frame shows the page at another one well after it was set (an agent\'s screenshot put it back)', async () => {
    // Measured on Chrome 153 (TF 5.14 [E]): this session's screenshot overlapping one of Playwright's restores the size it started with
    // even over a size set after this session's own screenshot answered. The frames say so; the driver answers by setting it again.
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    const cdp = r.cdpOf(page);
    expect(sizeWire(cdp)).toEqual(['1000x700']);
    cdp.frame({ deviceWidth: 1280, deviceHeight: 813 });   // right after the set: a frame of the layout before it landed...
    await sleep(20);
    cdp.frame({ deviceWidth: 1000, deviceHeight: 700 });   // ...and the page at the size: nothing to do
    await sleep(REASSERT_AFTER_MS + 30);
    expect(sizeWire(cdp)).toEqual(['1000x700']);
    cdp.frame({ deviceWidth: 1280, deviceHeight: 813 });   // put back to Chrome's own size by someone else, well after the set
    await until(() => expect(sizeWire(cdp)).toEqual(['1000x700', '1000x700']), 200);
    await sleep(20);
    cdp.frame({ deviceWidth: 1280, deviceHeight: 813 });   // still not at the size: not again at once (once per REASSERT_AFTER_MS)...
    await sleep(20);
    expect(sizeWire(cdp)).toEqual(['1000x700', '1000x700']);
    // A still page sends no frame after that one: the last frame's word stands, and the size is set again once the wait is over.
    await until(() => expect(sizeWire(cdp)).toEqual(['1000x700', '1000x700', '1000x700']), 400);
    expect(r.view().viewport).toEqual({ width: 1000, height: 700 });
  });

  it('draws no frame of the page at another size in the first moments after a size is set (the layout before it landed); later it does', async () => {
    // Measured on Chrome 153 (TF 5.14 [E]): after a re-watch the first cast frame, 44 ms after the set was answered, showed the page at
    // Chrome's own 1280×813 while 828×694 was set; drawn, it was a frame of the "screenshot look" (journey 20 step 12c).
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    const cdp = r.cdpOf(page);
    const drawn = () => r.frames.map((f) => `${f.viewportWidth}x${f.viewportHeight}`);
    cdp.frame({ deviceWidth: 1280, deviceHeight: 813 });   // right after the set: the layout before it landed
    await sleep(20);
    expect(drawn()).toEqual([]);
    expect(cdp.of('Page.screencastFrameAck')).toHaveLength(1);   // acked all the same
    cdp.frame({ deviceWidth: 1000, deviceHeight: 700 });
    await until(() => expect(drawn()).toEqual(['1000x700']));
    await sleep(REASSERT_AFTER_MS + 30);
    cdp.frame({ deviceWidth: 1280, deviceHeight: 813 });   // well after the set: what the page shows is drawn (and the size set again)
    await until(() => expect(drawn()).toEqual(['1000x700', '1280x813']));
    await until(() => expect(sizeWire(cdp)).toEqual(['1000x700', '1000x700']), 400);
  });

  it('a size set again from the frames brings a frame at it, though Chrome sends no cast frame after the set (a still page)', async () => {
    // Measured on Chrome 154 (TF 5.14 [E]): after another session's detach dropped the size, the driver set it again and a still page
    // sent no cast frame of it (12 of 12 back to back), so the view kept showing the frame at Chrome's own size.
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    const cdp = r.cdpOf(page);
    cdp.frame({ deviceWidth: 1000, deviceHeight: 700 });
    await sleep(Math.max(REASSERT_AFTER_MS, PRIME_AFTER_MS) + 50);   // the watch settled: a frame came, so its prime had nothing to do
    const before = r.frames.length;
    const shots = cdp.of('Page.captureScreenshot').length;
    const drawn = () => r.frames.slice(before).map((f) => `${f.viewportWidth}x${f.viewportHeight}`);
    cdp.frame({ deviceWidth: 1280, deviceHeight: 813 });   // the size dropped by someone else, well after the set: drawn, and set again
    await until(() => expect(sizeWire(cdp)).toEqual(['1000x700', '1000x700']), 200);
    expect(drawn()).toEqual(['1280x813']);
    // No cast frame follows. A screenshot, taken once Chrome answered the set, replaces the frame at the other size.
    await until(() => expect(drawn()).toEqual(['1280x813', '1000x700']), PRIME_AFTER_MS + 300);
    expect(cdp.of('Page.captureScreenshot')).toHaveLength(shots + 1);
  });

  it('a frame dropped for its stale shape is followed by a frame of the page, though the page paints nothing more (the prime)', async () => {
    // Right after a resize Chrome can send one frame of the old layout labelled with the new size (TF 5.14 [E]): dropped, and the prime
    // it asks for brings the real one. The prime compared timestamps, and the dropped frame's own, in the same millisecond, counted as a
    // frame since: a still page then kept the frame from before, of the old layout, until it next painted.
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    const cdp = r.cdpOf(page);
    cdp.frame({ deviceWidth: 1000, deviceHeight: 700 });
    await sleep(Math.max(REASSERT_AFTER_MS, PRIME_AFTER_MS) + 50);   // the watch settled: a frame came, so its prime had nothing to do
    const before = r.frames.length;
    const shots = cdp.of('Page.captureScreenshot').length;
    cdp.frame({ deviceWidth: 1000, deviceHeight: 500 });   // a 10×7 picture labelled 1000×500: not its label's shape, so dropped
    await sleep(20);
    expect(r.frames.length).toBe(before);
    await until(() => expect(r.frames.length).toBe(before + 1), PRIME_AFTER_MS + 300);
    expect(cdp.of('Page.captureScreenshot')).toHaveLength(shots + 1);
    expect(sizeWire(cdp)).toEqual(['1000x700']);   // a stale frame says nothing of the size: nothing set again
  });

  it('an agent screenshot waits for the viewer\'s own in flight, and the viewer takes none while the agent\'s runs (together they mis-size the page)', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    const cdp = r.cdpOf(page);
    const events: string[] = [];
    const send = cdp.send.bind(cdp);
    cdp.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Page.captureScreenshot') events.push('viewer screenshot sent');
      const answer = await send(method, params);
      if (method === 'Page.captureScreenshot') events.push('viewer screenshot answered');
      return answer;
    };
    const agentShot = page.screenshot.bind(page);
    page.screenshot = async (o?: unknown) => {
      events.push('agent screenshot starts');
      await sleep(150);
      events.push('agent screenshot ends');
      return agentShot(o);
    };
    cdp.delay['Page.captureScreenshot'] = 100;
    await r.browser.watch(r.conv);   // a second surface: a frame primed at once, with a screenshot
    await until(() => expect(events).toEqual(['viewer screenshot sent']), 1_000);
    const shot = r.run('screenshot');
    await until(() => expect(events).toContain('agent screenshot starts'), 1_000);
    await sleep(10);   // a frame came when the viewer's screenshot answered: a prime asked for in that same millisecond has nothing to do
    await r.browser.watch(r.conv);   // another prime asked for while the agent's screenshot runs
    await shot;
    await until(() => expect(events).toHaveLength(6), 1_000);
    expect(events).toEqual([
      'viewer screenshot sent', 'viewer screenshot answered', 'agent screenshot starts', 'agent screenshot ends',
      'viewer screenshot sent', 'viewer screenshot answered',
    ]);
  });

  it('draws no cast frame painted while an agent screenshot of the tab runs (the page at half its size then), and primes one after', async () => {
    // Measured on Chrome 153 (TF 5.14 [E]): during the agent's CSS-pixel screenshot a cast frame showed the page at 400×267 for 800×533.
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    const cdp = r.cdpOf(page);
    cdp.frame({ deviceWidth: 1000, deviceHeight: 700 });
    await until(() => expect(r.frames.at(-1)).toMatchObject({ viewportWidth: 1000, viewportHeight: 700 }));
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const agentShot = page.screenshot.bind(page);
    page.screenshot = async (o?: unknown) => {
      await held;
      return agentShot(o);
    };
    const shot = r.run('screenshot');
    await sleep(20);
    const before = r.frames.length;
    const captures = cdp.of('Page.captureScreenshot').length;
    cdp.frame({ deviceWidth: 500, deviceHeight: 350 });   // painted during the agent's screenshot
    await sleep(120);
    expect(r.frames.length).toBe(before);
    expect(cdp.of('Page.captureScreenshot')).toHaveLength(captures);   // and none of the driver's own meanwhile
    release();
    await shot;
    await until(() => expect(r.frames.length).toBeGreaterThan(before), 1_000);   // primed once it is done
    expect(r.frames.slice(before).every((f) => f.viewportWidth === 1000 && f.viewportHeight === 700)).toBe(true);
  });

  it('lets a screenshot in flight answer before the clear that ends a watch (else its size would outlive the session)', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    const cdp = r.cdpOf(page);
    cdp.delay['Page.captureScreenshot'] = 150;
    await r.browser.watch(r.conv);
    await until(() => expect(cdp.methods()).toContain('Page.captureScreenshot'), 1_000);
    const leaving = r.browser.unwatch(r.conv);
    await sleep(60);
    expect(sizeWire(cdp)).toEqual(['1000x700']);   // the screenshot has not answered yet
    await leaving;
    expect(sizeWire(cdp)).toEqual(['1000x700', 'clear']);
    expect(cdp.detached).toBe(true);
  });
});

describe('the in-app browser: when a new size applies (M2)', () => {
  it('a surface that just appeared applies its size at once, even while a tool runs on the viewed tab (the dock opened, the tab returned to)', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    r.browser.setViewport(r.conv, 'tab', { width: 1200, height: 800, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    expect(r.view().viewedTabId).toBe(page.targetId);   // following the agent: the tab it works on is the one on screen
    r.session.agentBegin('click');
    // The Browser tab hands over to the dock: nothing of the dock is on screen yet, so there is nothing to hold for.
    r.browser.setViewport(r.conv, 'tab', null);
    r.browser.setViewport(r.conv, 'dock', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await until(() => expect(sizeWire(r.cdpOf(page)).at(-1)).toBe('1000x700'), 100);
    await until(() => expect(r.cdpOf(page).of('Page.startScreencast').at(-1)).toMatchObject({ maxWidth: 2000, maxHeight: 1400 }), 100);
    // And back to the Browser tab: at once again.
    r.browser.setViewport(r.conv, 'dock', null);
    r.browser.setViewport(r.conv, 'tab', { width: 1300, height: 850, zoom: 1, dpr: 2 });
    await until(() => expect(sizeWire(r.cdpOf(page)).at(-1)).toBe('1300x850'), 100);
    r.session.agentEnd();
  });

  it('a later size waits while a tool runs on the viewed tab, never more than 750 ms; a tool on another tab holds nothing', async () => {
    expect(VIEWPORT_AGENT_HOLD_MS).toBe(750);
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    await r.run('open_tab', { url: 'https://harbor.example.com/tides' });
    const [other, agents] = r.context.opened as [FakePage, FakePage];
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    expect(r.view().viewedTabId).toBe(agents.targetId);
    // A long tool on the viewed tab (a 30 s wait_for): the resize waits for it, but not for all of it.
    r.session.agentBegin('wait_for');
    r.browser.setViewport(r.conv, 'tab', { width: 1200, height: 800, zoom: 1, dpr: 2 });
    await sleep(VIEWPORT_DEBOUNCE_MS + 250);
    expect(sizeWire(r.cdpOf(agents)).at(-1)).toBe('1000x700');   // held
    await until(() => expect(sizeWire(r.cdpOf(agents)).at(-1)).toBe('1200x800'), 750);   // well before the 2 s it used to be
    r.session.agentEnd();
    // The owner views another tab: a tool on the agent's tab holds nothing there (only the debounce).
    r.browser.selectViewedTab(r.conv, other.targetId);
    r.session.agentBegin('click');
    r.browser.setViewport(r.conv, 'tab', { width: 1300, height: 850, zoom: 1, dpr: 2 });
    await until(() => expect(sizeWire(r.cdpOf(other)).at(-1)).toBe('1300x850'), VIEWPORT_DEBOUNCE_MS + 150);
    r.session.agentEnd();
  });
});

describe('the in-app browser: unwatched while it starts', () => {
  it('leaves no title poll running when the unwatch lands while the tabs are still being attached', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const intervals = vi.spyOn(globalThis, 'setInterval');
    const watching = r.browser.watch(r.conv);
    const leaving = r.browser.unwatch(r.conv);   // the panel closed before its first frame
    await Promise.allSettled([watching, leaving]);
    expect(intervals.mock.calls.filter((c) => c[1] === 1_000)).toEqual([]);
    intervals.mockRestore();
  });
});

describe('the in-app browser: frames (D4)', () => {
  it('acks first, sends the viewed tab\'s frames with their tab, seq and sizes, ignores other tabs, throttles with a trailing frame, primes a still page', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const first = r.context.opened[0]!;
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    const cdp = r.cdpOf(first);
    // Nothing painted for 200 ms: one screenshot primes the surface.
    await until(() => expect(cdp.methods()).toContain('Page.captureScreenshot'));
    await until(() => expect(r.frames).toHaveLength(1));
    expect(r.frames[0]).toMatchObject({ conversationId: r.conv, tabId: first.targetId, seq: 1, width: 10, height: 7, viewportWidth: 1000, viewportHeight: 700 });
    await until(() => expect(r.views.at(-1)).toMatchObject({ streaming: true }));

    let acksAtEmit = -1;
    r.browser.once('frame', () => {
      acksAtEmit = cdp.of('Page.screencastFrameAck').length;
    });
    await sleep(20);
    cdp.frame({ sessionId: 41, deviceWidth: 1000, deviceHeight: 700 });
    expect(acksAtEmit).toBe(1);   // acked before the frame went anywhere
    expect(cdp.of('Page.screencastFrameAck')).toEqual([{ sessionId: 41 }]);
    // Three at once: the first goes, the middle one is replaced, the last one is never lost.
    cdp.frame({ sessionId: 42 });
    cdp.frame({ sessionId: 43, deviceWidth: 999 });
    expect(r.frames).toHaveLength(2);
    await until(() => expect(r.frames).toHaveLength(3));
    expect(r.frames[2]!.viewportWidth).toBe(999);
    expect(r.frames.map((f) => f.seq)).toEqual([1, 2, 3]);
    // A frame whose shape does not match its metadata is the old layout's (TF 5.14 [E]): acked, never drawn.
    await sleep(20);
    cdp.frame({ sessionId: 44, deviceWidth: 1000, deviceHeight: 400 });
    await sleep(30);
    expect(r.frames).toHaveLength(3);
    expect(cdp.of('Page.screencastFrameAck').at(-1)).toEqual({ sessionId: 44 });

    // Another tab's frames (if any) are acked and dropped.
    const second = await r.session.openTab({ by: 'user' }) as unknown as FakePage;
    await until(() => expect(r.cdps.has(second)).toBe(true));
    r.cdpOf(second).frame({ sessionId: 7 });
    await sleep(30);
    expect(r.frames).toHaveLength(3);
    expect(r.cdpOf(second).of('Page.screencastFrameAck')).toEqual([{ sessionId: 7 }]);
  });

  it('switches to screenshots while Chrome says the tab is hidden, and back to the screencast when it shows again (capture mode)', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    await r.browser.watch(r.conv);
    const cdp = r.cdpOf(r.context.opened[0]!);
    cdp.frame();
    const shots = () => cdp.methods().filter((m) => m === 'Page.captureScreenshot').length;
    const before = shots();
    cdp.emit('Page.screencastVisibilityChanged', { visible: false });
    await until(() => expect(shots()).toBeGreaterThan(before));
    cdp.emit('Page.screencastVisibilityChanged', { visible: true });
    const after = shots();
    await sleep(1_200);
    expect(shots()).toBe(after);
  });
});

describe('the in-app browser: a cast that goes silent (the cast watchdog, TF 5.14 [E])', () => {
  const count = (cdp: FakeCdp, method: string) => cdp.methods().filter((m) => m === method).length;
  const wire = (cdp: FakeCdp) => ({ shots: count(cdp, 'Page.captureScreenshot'), stops: count(cdp, 'Page.stopScreencast'), starts: count(cdp, 'Page.startScreencast') });
  /** Watching one tab at a size, its cast started and alive (one frame came). */
  const casting = async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    const cdp = r.cdpOf(page);
    await until(() => expect(count(cdp, 'Page.startScreencast')).toBe(1));
    return { r, page, cdp };
  };
  const commit = (cdp: FakeCdp, url = 'https://harbor.example.com/latency') => cdp.emit('Page.frameNavigated', { frame: { id: 'main', loaderId: `L${url.length}`, url } });

  it('no cast frame 250 ms after the owner\'s input: one screenshot, then the cast is started again; a frame in time stands it down', async () => {
    const { r, page, cdp } = await casting();
    cdp.frame();
    await sleep(250);   // past the prime: the cast sent a frame
    const at = wire(cdp);
    expect(at.shots).toBe(0);

    // The page repaints after the press: nothing to do.
    r.down(page, 300, 300);
    r.up(page, 300, 300);
    await sleep(CAST_WATCHDOG_MS / 2);
    cdp.frame();
    await sleep(CAST_WATCHDOG_MS + 100);
    expect(wire(cdp)).toEqual(at);

    // A press after which nothing comes: not before 250 ms, then a screenshot as a frame, THEN stop and start at the same box.
    const drawn = r.frames.length;
    r.down(page, 300, 300);
    r.up(page, 300, 300);
    await sleep(CAST_WATCHDOG_MS - 80);
    expect(wire(cdp)).toEqual(at);
    await until(() => expect(wire(cdp)).toEqual({ shots: at.shots + 1, stops: at.stops + 1, starts: at.starts + 1 }));
    const order = cdp.methods().filter((m) => m === 'Page.captureScreenshot' || m.endsWith('Screencast'));
    expect(order.slice(-3)).toEqual(['Page.captureScreenshot', 'Page.stopScreencast', 'Page.startScreencast']);
    expect(cdp.of('Page.startScreencast').at(-1)).toEqual(cdp.of('Page.startScreencast')[0]);
    await until(() => expect(r.frames.length).toBe(drawn + 1));   // the screenshot, drawn at once
    // No prime of its own after the restart: the screenshot was just taken.
    await sleep(300);
    expect(wire(cdp).shots).toBe(at.shots + 1);
  });

  it('keys, the wheel and the toolbar arm it too; a moving pointer does not', async () => {
    const { r, page, cdp } = await casting();
    cdp.frame();
    await sleep(250);
    let at = wire(cdp);
    r.input(page, { kind: 'mouse', type: 'move', x: 10, y: 10, button: 'none', buttons: 0, clickCount: 0, modifiers: 0 });
    await sleep(CAST_WATCHDOG_MS + 150);
    expect(wire(cdp)).toEqual(at);
    r.input(page, { kind: 'key', type: 'down', key: 'a', code: 'KeyA', keyCode: 65, text: 'a', location: 0, repeat: false, modifiers: 0 });
    await until(() => expect(wire(cdp).starts).toBe(at.starts + 1));
    cdp.frame();   // the restart's first frame: alive again
    at = wire(cdp);
    r.input(page, { kind: 'wheel', x: 10, y: 10, deltaX: 0, deltaY: 120, modifiers: 0 });
    await until(() => expect(wire(cdp).starts).toBe(at.starts + 1));
    cdp.frame();
    at = wire(cdp);
    await r.browser.navigate(r.conv, page.targetId, { kind: 'reload' });
    await until(() => expect(wire(cdp).starts).toBe(at.starts + 1));
  });

  it('gives up after CAST_WATCHDOG_MAX restarts that bring no frame, and starts again once a frame came', async () => {
    const { r, page, cdp } = await casting();
    cdp.frame();
    await sleep(250);
    const at = wire(cdp);
    for (let i = 1; i <= CAST_WATCHDOG_MAX; i += 1) {
      r.down(page);
      r.up(page);
      await until(() => expect(wire(cdp).starts).toBe(at.starts + i));
    }
    r.down(page);
    r.up(page);
    await sleep(CAST_WATCHDOG_MS + 200);
    expect(wire(cdp)).toEqual({ shots: at.shots + CAST_WATCHDOG_MAX, stops: at.stops + CAST_WATCHDOG_MAX, starts: at.starts + CAST_WATCHDOG_MAX });
    cdp.frame();
    r.down(page);
    r.up(page);
    await until(() => expect(wire(cdp).starts).toBe(at.starts + CAST_WATCHDOG_MAX + 1));
  });

  it('never revives a crashed tab, and waits for an agent screenshot of the tab to end before taking its own', async () => {
    const { r, page, cdp } = await casting();
    cdp.frame();
    await sleep(250);
    let at = wire(cdp);

    // An agent screenshot runs across the moment the watchdog fires: no screenshot of ours overlaps it; after it, the revival.
    let finish!: () => void;
    const shot = r.session.agentScreenshot(page as unknown as Page, () => new Promise<void>((res) => { finish = res; }));
    await until(() => expect(r.session.isShooting(page as unknown as Page)).toBe(true));
    r.down(page);
    r.up(page);
    await sleep(CAST_WATCHDOG_MS + 150);
    expect(wire(cdp)).toEqual(at);
    finish();
    await shot;
    await until(() => expect(wire(cdp)).toEqual({ shots: at.shots + 1, stops: at.stops + 1, starts: at.starts + 1 }));
    cdp.frame();

    // Crashed: its view says so; no screenshot and no start go to the dead renderer.
    cdp.emit('Inspector.targetCrashed', {});
    await until(() => expect(r.view().tabs[0]!.crashed).toBe(true));
    at = wire(cdp);
    await r.browser.navigate(r.conv, page.targetId, { kind: 'back' });
    r.down(page);
    r.up(page);
    await sleep(CAST_WATCHDOG_MS + 200);
    expect(wire(cdp)).toEqual(at);
  });

  it('a main-frame commit right after the cast (re)started, before its first frame, restarts it at once; later ones are the watchdog\'s', async () => {
    const { cdp } = await casting();
    // The cast just started and has sent nothing: the commit restarts it (no screenshot).
    commit(cdp);
    await until(() => expect(wire(cdp)).toMatchObject({ stops: 1, starts: 2 }));
    expect(wire(cdp).shots).toBe(0);
    expect(cdp.of('Page.startScreencast')[1]).toEqual(cdp.of('Page.startScreencast')[0]);
    // A frame since that start: the next commit restarts nothing, and a frame after it keeps the watchdog quiet.
    cdp.frame();
    let at = wire(cdp);
    commit(cdp, 'https://harbor.example.com/tides');
    await sleep(CAST_WATCHDOG_MS / 2);
    cdp.frame();
    await sleep(CAST_WATCHDOG_MS + 100);
    expect(wire(cdp)).toEqual(at);
    // A commit after which nothing comes: the watchdog's screenshot and restart.
    commit(cdp, 'https://harbor.example.com/moorings');
    await until(() => expect(wire(cdp)).toEqual({ shots: at.shots + 1, stops: at.stops + 1, starts: at.starts + 1 }));
    // A same-document navigation commits nothing.
    cdp.frame();
    at = wire(cdp);
    cdp.emit('Page.navigatedWithinDocument', { frameId: 'main', url: 'https://harbor.example.com/moorings#b' });
    await sleep(CAST_WATCHDOG_MS + 150);
    expect(wire(cdp)).toEqual(at);
    // A start long enough before the commit is not the one it silences: no restart at the commit (the prime's screenshot aside).
    const r2 = await casting();
    await sleep(CAST_COMMIT_RESTART_MS + 50);
    const before = wire(r2.cdp);
    commit(r2.cdp);
    await sleep(CAST_WATCHDOG_MS / 2);
    expect(wire(r2.cdp)).toEqual(before);
  });
});

describe('the in-app browser: following the agent (D6, D7, C11)', () => {
  it('follows the agent\'s tab by default; the owner picking a tab or clicking stops it, moves do not; Follow Claude jumps back', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const [a] = r.context.opened;
    await r.browser.watch(r.conv);
    expect(r.view()).toMatchObject({ follow: true, viewedTabId: a!.targetId, agentTabId: a!.targetId });
    await r.run('open_tab', { url: 'https://harbor.example.com/tides' });
    const b = r.context.opened[1]!;
    await until(() => expect(r.view().viewedTabId).toBe(b.targetId));

    expect(r.browser.selectViewedTab(r.conv, a!.targetId)).toMatchObject({ follow: false, viewedTabId: a!.targetId, agentTabId: b.targetId });
    await r.run('open_tab', { url: 'https://harbor.example.com/moorings' });
    const c = r.context.opened[2]!;
    await sleep(20);
    expect(r.view()).toMatchObject({ viewedTabId: a!.targetId, agentTabId: c.targetId });

    expect(r.browser.setFollow(r.conv, true)).toMatchObject({ follow: true, viewedTabId: c.targetId });
    // The owner's pointer over the page: following goes on, but a jump waits until it has been still for 1.5 s.
    r.input(c, { kind: 'mouse', type: 'move', x: 5, y: 5, button: 'none', buttons: 0, clickCount: 0, modifiers: 0 });
    await r.run('tabs');
    await r.run('select_tab', { index: 0 });
    expect(r.view()).toMatchObject({ follow: true, viewedTabId: c.targetId, agentTabId: a!.targetId });
    await until(() => expect(r.view().viewedTabId).toBe(a!.targetId), 2_500);

    // Owner input on a tab views that tab and stops following, whatever was showing (C11).
    r.down(b);
    expect(r.view()).toMatchObject({ follow: false, viewedTabId: b.targetId });
    expect(() => r.browser.selectViewedTab(r.conv, 'gone')).toThrow('That tab is closed.');
  }, 10_000);

  it('when the viewed tab closes the view moves to its left neighbour, else its right one', async () => {
    const r = await inApp();
    for (const u of ['a', 'b', 'c']) await r.run('open_tab', { url: `https://harbor.example.com/${u}` });
    const [a, b, c] = r.context.opened;
    await r.browser.watch(r.conv);
    r.browser.selectViewedTab(r.conv, b!.targetId);
    await b!.close();
    await until(() => expect(r.view().viewedTabId).toBe(a!.targetId));
    await a!.close();
    await until(() => expect(r.view().viewedTabId).toBe(c!.targetId));
    await c!.close();
    await until(() => expect(r.view().tabs).toEqual([]));
    expect(r.view().viewedTabId).toBeUndefined();
  });

  it('the owner\'s tab joins the session in the background as theirs, is viewed, and never becomes the agent\'s tab', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const agentTab = r.context.opened[0]!;
    await r.browser.watch(r.conv);
    const tab = await r.browser.openUserTab(r.conv, 'moorings.example.com');
    expect(tab).toMatchObject({ openedBy: 'user', index: 1 });
    expect(r.context.created.every((c) => c.background === true && c.url === 'about:blank')).toBe(true);
    expect(r.context.usedNewPage).toBe(false);
    const owners = r.context.opened[1]!;
    expect(r.cdpOf(owners).of('Page.navigate')).toEqual([{ url: 'https://moorings.example.com/' }]);
    expect(r.view()).toMatchObject({ viewedTabId: tab.id, follow: false, agentTabId: agentTab.targetId });
    expect(r.views.at(-1)!.viewedTabId).toBe(tab.id);   // announced before the reply
    owners.titleText = 'Moorings';
    const tabs = textOf(await r.run('tabs'));
    expect(tabs).toBe([
      'Note: the user opened or closed tabs; tab numbers may have changed.',   // told once, at the top of the next result
      '* 0: (untitled) — https://harbor.example.com/',
      '  1: Moorings — about:blank (opened by the user) (the user is viewing it)',
    ].join('\n'));
    expect(textOf(await r.run('tabs'))).not.toContain('Note:');
  });

  it('B7: the address bar starts a stopped profile\'s Chrome (headless, at the display scale); no profile or a refused scheme never launches', async () => {
    const none = await inApp({ profileFor: () => undefined });
    await expect(none.browser.openUserTab(none.conv, 'harbor.example.com')).rejects.toThrow('This session has no browser profile. Choose one from the browser chip in the toolbar.');
    expect(none.launches).toHaveLength(0);
    const r = await inApp();
    await expect(r.browser.openUserTab(r.conv, 'javascript:alert(1)')).rejects.toThrow('Only web pages (http and https) can be opened here.');
    await expect(r.browser.openUserTab(r.conv, 'file:///etc/hosts')).rejects.toThrow('Only web pages (http and https) can be opened here.');
    expect(r.launches).toHaveLength(0);
    await r.browser.watch(r.conv);
    const tab = await r.browser.openUserTab(r.conv, 'berth tides');
    expect(r.launches).toHaveLength(1);
    expect(r.launches[0]!.headless).toBe(true);
    expect(r.launches[0]!.args).toContain('--force-device-scale-factor=2');
    expect(r.cdpOf(r.context.opened[0]!).of('Page.navigate')).toEqual([{ url: 'https://www.google.com/search?q=berth%20tides' }]);
    expect(r.view()).toMatchObject({ chrome: 'running', viewedTabId: tab.id, deviceScale: 2 });
    expect(r.view().agentTabId).toBeUndefined();
  });
});

describe('the in-app browser: the agent is never moved silently (D8)', () => {
  it('the owner closing the agent\'s tab leaves it with none: told once, page tools refuse, tab numbers refused until listed, navigate opens a new one', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    await r.run('open_tab', { url: 'https://harbor.example.com/tides' });
    const [, tides] = r.context.opened;
    await r.browser.watch(r.conv);
    await r.browser.closeUserTab(r.conv, tides!.targetId);
    expect(r.session.currentPage()).toBeUndefined();   // never a silent fallback to the other tab
    expect(r.view().agentTabId).toBeUndefined();
    const snap = await r.run('snapshot');
    expect(snap).toEqual({ isError: true, content: [{ type: 'text', text: `Note: the user closed the tab you were working in (https://harbor.example.com/tides).\n${LOST_TAB}` }] });
    expect(await r.run('select_tab', { index: 0 })).toEqual({ isError: true, content: [{ type: 'text', text: TABS_CHANGED }] });
    expect(await r.run('close_tab', { index: 0 })).toMatchObject({ isError: true, content: [{ text: TABS_CHANGED }] });
    await r.run('tabs');
    expect((await r.run('select_tab', { index: 0 })).isError).toBeUndefined();
    await r.browser.closeUserTab(r.conv, r.context.opened[0]!.targetId);
    await r.run('navigate', { url: 'https://harbor.example.com/moorings' });
    expect(r.context.opened).toHaveLength(3);
    expect(r.session.currentPage()).toBe(r.context.opened[2] as unknown as Page);
  });

  it('a user tab is never taken implicitly: with only the owner\'s tabs, page tools say how to pick one', async () => {
    const r = await inApp();
    await r.browser.watch(r.conv);
    await r.browser.openUserTab(r.conv, 'harbor.example.com');
    expect(await r.run('snapshot')).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("The user's own tabs are listed by tabs; select_tab one to work in it.") }] });
  });

  it('tells the agent the owner navigated its tab, and drops what a content call read when the owner navigated mid-call (C18)', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    await r.browser.watch(r.conv);
    await r.browser.navigate(r.conv, page.targetId, { kind: 'url', input: 'tempo.example.com' });
    expect(r.cdpOf(page).of('Page.navigate')).toEqual([{ url: 'https://tempo.example.com/' }]);
    expect(textOf(await r.run('tabs'))).toMatch(/^Note: the user navigated the current tab to https:\/\/tempo\.example\.com\/\.\n/);
    page.onAction = async (name) => {
      if (name === 'waitForTimeout') await r.browser.navigate(r.conv, page.targetId, { kind: 'reload' });
    };
    expect(await r.run('wait_for', { seconds: 1 })).toEqual({ content: [{ type: 'text', text: navigatedMidCall('https://harbor.example.com/') }] });
    page.onAction = () => undefined;
    expect(textOf(await r.run('wait_for', { seconds: 1 }))).toMatch(/^Waited 1 s\./);
    await expect(r.browser.navigate(r.conv, page.targetId, { kind: 'url', input: 'view-source:https://example.com' })).rejects.toThrow('Only web pages (http and https) can be opened here.');
    await expect(r.browser.navigate(r.conv, 'gone', { kind: 'reload' })).rejects.toThrow('That tab is closed.');
  });

  it('drops what a content call read when a link the owner clicked took the agent\'s tab to another site during it, or just before it', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    await r.browser.watch(r.conv);
    // The owner clicks a link while the call runs: the site check ran on harbor, the page is now tempo.
    page.onAction = async (name) => {
      if (name !== 'waitForTimeout') return;
      r.down(page);
      r.up(page);
      page.navigate('https://tempo.example.com/');
    };
    expect(await r.run('wait_for', { seconds: 1 })).toEqual({ content: [{ type: 'text', text: navigatedMidCall('https://tempo.example.com/') }] });
    // Staying on the site the call started on is the owner using the page, not a reason to drop anything.
    page.onAction = async (name) => {
      if (name !== 'waitForTimeout') return;
      r.down(page);
      page.navigate('https://tempo.example.com/berths');
    };
    expect(textOf(await r.run('wait_for', { seconds: 1 }))).toMatch(/^Waited 1 s\./);
    // The owner's click came just before the call; its navigation commits during it.
    r.down(page);
    r.up(page);
    page.onAction = async (name) => {
      if (name === 'waitForTimeout') page.navigate('https://moorings.example.com/');
    };
    expect(await r.run('wait_for', { seconds: 1 })).toEqual({ content: [{ type: 'text', text: navigatedMidCall('https://moorings.example.com/') }] });
  });

  it('never drops a content call for a site change the owner had no hand in (a redirect of the agent\'s own)', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    await r.browser.watch(r.conv);
    page.onAction = async (name) => {
      if (name === 'waitForTimeout') page.navigate('https://accounts.example.com/');
    };
    expect(textOf(await r.run('wait_for', { seconds: 1 }))).toMatch(/^Waited 1 s\./);
  });

  it('screenshots are always CSS-sized (a headless Chrome renders at the display scale, TF 5.14)', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    await r.run('screenshot');
    await r.run('screenshot', { fullPage: true });
    await r.run('screenshot', { ref: 'e2' });
    expect(page.calls.filter((c) => c.name === 'screenshot').map((c) => (c.args[0] as { scale: string }).scale)).toEqual(['css', 'css', 'css']);
  });
});

describe('the in-app browser: prompts (D11, TF 5.14)', () => {
  it('a dialog after the owner\'s click is theirs: shown in the view, waiting in B9, refused to handle_dialog, answered in MuxCode', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    await r.browser.watch(r.conv);
    r.down(page);
    r.up(page);
    const dialog = new FakeDialog('prompt', 'Boat name?', page, 'Kestrel');
    page.emit('dialog', dialog);
    const prompt = r.view().tabs[0]!.prompt!;
    expect(prompt).toEqual({ kind: 'dialog', id: expect.any(String), type: 'prompt', message: 'Boat name?', defaultValue: 'Kestrel', from: 'user' });
    await until(() => expect(r.activities.at(-1)).toMatchObject({ waiting: true }));
    expect(r.browser.activities()).toEqual([expect.objectContaining({ conversationId: r.conv, waiting: true })]);
    expect(await r.run('handle_dialog', { accept: true })).toMatchObject({ isError: true, content: [{ text: USER_DIALOG_REFUSED }] });
    expect(textOf(await r.run('snapshot'))).toBe(`${USER_DIALOG_WAIT}\nPage: https://harbor.example.com/\nThe user has a dialog open on this tab; they answer it in MuxCode.`);
    // Input to a tab showing a dialog is dropped (Input.* would stall).
    const sent = r.cdpOf(page).input().length;
    r.down(page, 30, 30);
    expect(r.cdpOf(page).input().length).toBe(sent);
    await r.browser.answer(r.conv, page.targetId, 'stale', { kind: 'dialog', accept: true });
    expect(dialog.calls).toEqual([]);
    await r.browser.answer(r.conv, page.targetId, prompt.id, { kind: 'select', index: 0 });   // a kind that does not match
    expect(dialog.calls).toEqual([]);
    await r.browser.answer(r.conv, page.targetId, prompt.id, { kind: 'dialog', accept: true, promptText: 'Osprey' });
    expect(dialog.calls).toEqual(['accept:Osprey']);
    expect(r.view().tabs[0]!.prompt).toBeUndefined();
    await until(() => expect(r.activities.at(-1)).toMatchObject({ waiting: false }));
  });

  it('a dialog an agent action opened stays the agent\'s: handle_dialog answers it and the view drops it at once', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    await r.browser.watch(r.conv);
    const dialog = new FakeDialog('confirm', 'Release the berth?', page);
    page.onAction = () => void page.emit('dialog', dialog);
    expect(textOf(await r.run('click', { ref: 'e2' }))).toContain('A confirm dialog is open: “Release the berth?”. Answer it with handle_dialog.');
    expect(r.view().tabs[0]!.prompt).toMatchObject({ kind: 'dialog', from: 'agent' });
    const before = r.views.length;
    await r.run('handle_dialog', { accept: false });
    expect(dialog.calls).toEqual(['dismiss']);
    await until(() => expect(r.views.length).toBeGreaterThan(before));
    expect(r.views.at(-1)!.tabs[0]!.prompt).toBeUndefined();
  });

  it('the agent\'s "Leave site?" never waits; the owner\'s closing a tab with one is theirs, and Leave closes it', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    const agentLeave = new FakeDialog('beforeunload', '', page);
    page.onAction = () => void page.emit('dialog', agentLeave);
    await r.run('click', { ref: 'e2' });
    expect(agentLeave.calls).toEqual(['accept']);
    page.onAction = () => undefined;

    await r.browser.watch(r.conv);
    page.beforeUnload = true;
    await r.browser.closeUserTab(r.conv, page.targetId);
    expect(page.closed).toBe(false);
    const leave = r.view().tabs[0]!.prompt!;
    expect(leave).toMatchObject({ kind: 'dialog', type: 'beforeunload', from: 'user' });
    await r.browser.answer(r.conv, page.targetId, leave.id, { kind: 'dialog', accept: true });
    expect(page.closed).toBe(true);
    expect(r.view().tabs).toEqual([]);
  });

  it('close_tab never closes a tab the owner opened (M5), by number or as the current tab; the agent\'s own tabs still close', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    await r.browser.watch(r.conv);
    const mine = await r.browser.openUserTab(r.conv);
    await r.run('tabs');
    expect(await r.run('close_tab', { index: 1 })).toMatchObject({ isError: true, content: [{ text: USER_TAB_CLOSE_REFUSED }] });
    await r.run('select_tab', { index: 1 });   // the agent may work in it, but not close it
    expect(await r.run('close_tab')).toMatchObject({ isError: true, content: [{ text: USER_TAB_CLOSE_REFUSED }] });
    expect(r.context.opened.find((p) => p.targetId === mine.id)!.closed).toBe(false);
    expect(textOf(await r.run('close_tab', { index: 0 }))).toContain('Closed the tab.');
    expect(r.view().tabs.map((t) => t.id)).toEqual([mine.id]);
  });

  it('a "Leave site?" the agent raises on a tab the OWNER opened is theirs (M5): shown in MuxCode, never accepted for them; the agent waits for Leave or Stay', async () => {
    const r = await inApp();
    await r.browser.watch(r.conv);
    const tab = await r.browser.openUserTab(r.conv);
    const page = r.context.opened.find((p) => p.targetId === tab.id)!;
    page.navigate('https://tempo.example.com/draft');   // their draft, with unsaved changes
    await r.run('tabs');
    await r.run('select_tab', { index: 0 });
    let leave: FakeDialog | undefined;
    // Playwright's click waits for the page's "Leave site?" to be answered (measured on Chrome 153).
    page.onAction = () => new Promise<void>((resolve) => {
      leave = new FakeDialog('beforeunload', '', page);
      leave.onAccept = () => {
        page.navigate('https://tempo.example.com/next');
        resolve();
      };
      leave.onDismiss = () => resolve();
      page.emit('dialog', leave);
    });
    const prompt = () => r.view().tabs[0]!.prompt;

    // Leave: the click finishes once the owner chooses it.
    const clicking = r.run('click', { ref: 'e2' });
    await until(() => expect(prompt()).toMatchObject({ kind: 'dialog', type: 'beforeunload', from: 'user' }));
    expect(leave!.calls).toEqual([]);   // never accepted for them
    expect(r.browser.activities()).toEqual([expect.objectContaining({ waiting: true })]);
    expect(await r.run('handle_dialog', { accept: true })).toMatchObject({ isError: true, content: [{ text: USER_LEAVE_REFUSED }] });
    await r.browser.answer(r.conv, tab.id, prompt()!.id, { kind: 'dialog', accept: true });
    const left = await clicking;
    expect(left.isError).toBeUndefined();
    expect(textOf(left)).toBe('Clicked e2.\nPage: https://tempo.example.com/next');
    expect(leave!.calls).toEqual(['accept']);

    // Stay: the agent is told the user chose to stay.
    const again = r.run('click', { ref: 'e2' });
    await until(() => expect(prompt()).toMatchObject({ type: 'beforeunload', from: 'user' }));
    await r.browser.answer(r.conv, tab.id, prompt()!.id, { kind: 'dialog', accept: false });
    expect(await again).toMatchObject({ isError: true, content: [{ text: USER_STAYED }] });
    expect(leave!.calls).toEqual(['dismiss']);
    expect(page.url()).toBe('https://tempo.example.com/next');
  });

  it('with nobody answering the owner\'s "Leave site?", the agent\'s call returns after the bounded wait saying the user must confirm; page tools and navigate wait for them', async () => {
    const r = await inApp();
    await r.browser.watch(r.conv);
    const tab = await r.browser.openUserTab(r.conv);
    const page = r.context.opened.find((p) => p.targetId === tab.id)!;
    page.navigate('https://tempo.example.com/draft');
    await r.run('tabs');
    await r.run('select_tab', { index: 0 });
    let leave: FakeDialog | undefined;
    page.onAction = () => new Promise<void>((resolve) => {
      leave = new FakeDialog('beforeunload', '', page);
      leave.onAccept = () => {
        page.navigate('https://tempo.example.com/next');
        resolve();
      };
      page.emit('dialog', leave);
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let settled = false;
    const clicking = r.run('click', { ref: 'e2' }).finally(() => { settled = true; });
    await vi.waitFor(() => expect(r.view().tabs[0]!.prompt).toMatchObject({ type: 'beforeunload', from: 'user' }));
    await vi.advanceTimersByTimeAsync(LEAVE_CONFIRM_WAIT_MS - 1_000);
    expect(settled).toBe(false);   // still waiting for the owner
    await vi.advanceTimersByTimeAsync(1_000);
    const res = await clicking;
    vi.useRealTimers();
    expect(res.isError).toBeUndefined();
    expect(textOf(res)).toBe(`Clicked e2.\nPage: https://tempo.example.com/draft\n${USER_LEAVE_WAITING}`);
    expect(leave!.calls).toEqual([]);   // still theirs
    // Meanwhile page tools, and a navigate to another address, wait for the owner (no second navigation behind their dialog).
    expect(textOf(await r.run('snapshot'))).toBe(`${USER_LEAVE_WAITING}\nPage: https://tempo.example.com/draft`);
    expect(textOf(await r.run('navigate', { url: 'https://tempo.example.com/other' }))).toBe(`${USER_LEAVE_WAITING}\nPage: https://tempo.example.com/draft`);
    expect(page.calls.filter((c) => c.name === 'goto')).toEqual([]);
    // They choose Leave later: the click the agent made goes ahead.
    await r.browser.answer(r.conv, tab.id, r.view().tabs[0]!.prompt!.id, { kind: 'dialog', accept: true });
    expect(page.url()).toBe('https://tempo.example.com/next');
  });

  it('the owner\'s file chooser opens MuxCode\'s own panel; the agent\'s is dropped (it uses upload_file)', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    await r.browser.watch(r.conv);
    const chooser = { isMultiple: () => true, setFiles: vi.fn(async () => undefined) };
    page.onAction = () => void page.emit('filechooser', chooser);
    await r.run('click', { ref: 'e4' });
    expect(r.view().tabs[0]!.prompt).toBeUndefined();
    r.down(page);
    page.emit('filechooser', chooser);
    const prompt = r.view().tabs[0]!.prompt!;
    expect(prompt).toEqual({ kind: 'files', id: expect.any(String), multiple: true });
    r.state.picks.push(['/Users/alex/Documents/crew.txt', '/Users/alex/Documents/tides.csv']);
    // A double click on Choose: one open panel, not two.
    await Promise.all([
      r.browser.answer(r.conv, page.targetId, prompt.id, { kind: 'files', pick: true }),
      r.browser.answer(r.conv, page.targetId, prompt.id, { kind: 'files', pick: true }),
    ]);
    expect(chooser.setFiles).toHaveBeenCalledTimes(1);
    expect(chooser.setFiles).toHaveBeenCalledWith(['/Users/alex/Documents/crew.txt', '/Users/alex/Documents/tides.csv']);
    // The panel names its session, so main puts it on the window that holds it (ARCHITECTURE §5.10), not the focused one.
    expect(r.state.asked).toEqual([{ multiple: true, conversationId: r.conv }]);
    expect(r.view().tabs[0]!.prompt).toBeUndefined();
  });

  it('popups: the owner\'s are theirs and shown at once; the agent\'s become its current tab', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    await r.browser.watch(r.conv);
    r.down(page);
    r.up(page);
    const ownerPopup = new FakePage(r.context, 'https://harbor.example.com/help');
    page.emit('popup', ownerPopup);
    await until(() => expect(r.view().viewedTabId).toBe(ownerPopup.targetId));
    expect(r.view()).toMatchObject({ follow: false, agentTabId: page.targetId });
    expect(r.view().tabs.find((t) => t.id === ownerPopup.targetId)?.openedBy).toBe('user');
    const agentPopup = new FakePage(r.context, 'https://harbor.example.com/tides');
    page.onAction = () => void page.emit('popup', agentPopup);
    await r.run('click', { ref: 'e2' });
    expect(r.session.currentPage()).toBe(agentPopup as unknown as Page);
    await until(() => expect(r.view().tabs.find((t) => t.id === agentPopup.targetId)?.openedBy).toBe('agent'));
  });
});

describe('the in-app browser: the owner\'s input (D19, D20, C6, C7, C10)', () => {
  async function watched() {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    await r.browser.watch(r.conv);
    const cdp = r.cdpOf(page);
    cdp.sent.length = 0;
    return { ...r, page, cdp };
  }

  it('maps mouse, wheel, keys and IME to CDP: a move carries the held button (drag-select), a press moves there first', async () => {
    const r = await watched();
    r.input(r.page, { kind: 'mouse', type: 'move', x: 40, y: 50, button: 'none', buttons: 1, clickCount: 0, modifiers: 0 });
    r.down(r.page, 60, 70, { clickCount: 2 });
    r.input(r.page, { kind: 'mouse', type: 'up', x: 60, y: 70, button: 'left', buttons: 0, clickCount: 2, modifiers: 0 });
    r.input(r.page, { kind: 'wheel', x: 60, y: 70, deltaX: 0, deltaY: 120, modifiers: 2 });
    r.input(r.page, { kind: 'key', type: 'down', key: 'a', code: 'KeyA', keyCode: 65, text: 'a', location: 0, repeat: false, modifiers: 0 });
    r.input(r.page, { kind: 'key', type: 'down', key: 'c', code: 'KeyC', keyCode: 67, location: 0, repeat: false, modifiers: 4 });
    r.input(r.page, { kind: 'ime', type: 'update', text: 'に', selectionStart: 1, selectionEnd: 1 });
    r.input(r.page, { kind: 'ime', type: 'commit', text: '日本' });
    r.input(r.page, { kind: 'ime', type: 'cancel' });
    await until(() => expect(r.cdp.input()).toHaveLength(9));
    expect(r.cdp.input().map((x) => [x.method, x.params])).toEqual([
      ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 40, y: 50, modifiers: 0, pointerType: 'mouse', button: 'left', buttons: 1 }],
      ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 60, y: 70, modifiers: 0, pointerType: 'mouse', button: 'none', buttons: 0 }],
      ['Input.dispatchMouseEvent', { type: 'mousePressed', x: 60, y: 70, modifiers: 0, pointerType: 'mouse', button: 'left', buttons: 1, clickCount: 2 }],
      ['Input.dispatchMouseEvent', { type: 'mouseReleased', x: 60, y: 70, modifiers: 0, pointerType: 'mouse', button: 'left', buttons: 0, clickCount: 2 }],
      ['Input.dispatchMouseEvent', { type: 'mouseWheel', x: 60, y: 70, deltaX: 0, deltaY: 120, modifiers: 2, pointerType: 'mouse' }],
      ['Input.dispatchKeyEvent', expect.objectContaining({ type: 'keyDown', key: 'a', text: 'a' })],
      // ⌘C never goes to the page as a key: the clipboard channel owns it
      ['Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 }],
      ['Input.insertText', { text: '日本' }],
      ['Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 }],
    ]);
    expect(r.view().follow).toBe(false);
  });

  it('keeps order behind the <select> probe, and opens a single <select> in MuxCode instead of dispatching the click (C7, C10)', async () => {
    const r = await watched();
    let release!: () => void;
    const gate = new Promise<void>((res) => { release = res; });
    r.cdp.probe = async (fn, args, objectId) => {
      if (fn === SELECT_PROBE) {
        await gate;
        return (args[0] as number) < 100 ? { objectId: 'select-1', type: 'object' } : null;
      }
      if (fn === SELECT_DESCRIBE) {
        expect(objectId).toBe('select-1');
        return { x: 40, y: 380, width: 120, height: 28, options: [{ label: 'One', value: 'One', disabled: false }, { label: 'Two', value: 'Two', disabled: false }], selectedIndex: 0 };
      }
      if (fn === SELECT_APPLY) return true;
      return undefined;
    };
    r.down(r.page, 50, 390);
    r.up(r.page, 50, 390);
    r.input(r.page, { kind: 'key', type: 'down', key: 'x', code: 'KeyX', keyCode: 88, text: 'x', location: 0, repeat: false, modifiers: 0 });
    await sleep(20);
    expect(r.cdp.input()).toEqual([]);   // everything behind the probe waits
    release();
    await until(() => expect(r.view().tabs[0]!.prompt).toMatchObject({ kind: 'select', x: 40, y: 380, width: 120, height: 28, selectedIndex: 0 }));
    await until(() => expect(r.cdp.input()).toHaveLength(1));
    expect(r.cdp.input()[0]!.params).toMatchObject({ type: 'keyDown', key: 'x' });   // the click and its release never reached the page
    const prompt = r.view().tabs[0]!.prompt!;
    await r.browser.answer(r.conv, r.page.targetId, prompt.id, { kind: 'select', index: 1 });
    expect(r.cdp.of('Runtime.callFunctionOn').find((p) => p!.functionDeclaration === SELECT_APPLY)).toMatchObject({ objectId: 'select-1', arguments: [{ value: 1 }] });
    expect(r.view().tabs[0]!.prompt).toBeUndefined();
    // A click elsewhere dispatches normally.
    r.down(r.page, 500, 500);
    await until(() => expect(r.cdp.input().some((x) => x.params?.type === 'mousePressed')).toBe(true));
  });

  it('opens a focused <select> on Space, Enter, the arrows or ⌥↓ instead of sending the key', async () => {
    const r = await watched();
    r.cdp.probe = (fn) => {
      if (fn === FOCUSED_SELECT_PROBE) return { objectId: 'select-2', type: 'object' };
      if (fn === SELECT_DESCRIBE) return { x: 1, y: 2, width: 3, height: 4, options: [{ label: 'One', value: 'One', disabled: false }], selectedIndex: 0 };
      return undefined;
    };
    r.input(r.page, { kind: 'key', type: 'down', key: ' ', code: 'Space', keyCode: 32, text: ' ', location: 0, repeat: false, modifiers: 0 });
    r.input(r.page, { kind: 'key', type: 'up', key: ' ', code: 'Space', keyCode: 32, location: 0, repeat: false, modifiers: 0 });
    await until(() => expect(r.view().tabs[0]!.prompt).toMatchObject({ kind: 'select' }));
    await sleep(20);
    expect(r.cdp.input()).toEqual([]);
  });

  it('keys wait until the click before them is handled (the focus moves only then), moves and the wheel do not', async () => {
    const r = await watched();
    let handled!: () => void;
    r.cdp.holdPress = new Promise<void>((res) => { handled = res; });
    r.down(r.page, 60, 70, { clickCount: 2 });   // no <select> probe on a second click
    r.input(r.page, { kind: 'mouse', type: 'up', x: 60, y: 70, button: 'left', buttons: 0, clickCount: 2, modifiers: 0 });
    r.input(r.page, { kind: 'key', type: 'down', key: 'k', code: 'KeyK', keyCode: 75, text: 'k', location: 0, repeat: false, modifiers: 0 });
    r.input(r.page, { kind: 'ime', type: 'commit', text: 'é' });
    r.input(r.page, { kind: 'mouse', type: 'move', x: 61, y: 70, button: 'none', buttons: 0, clickCount: 0, modifiers: 0 });
    await sleep(20);
    const kinds = () => r.cdp.input().map((x) => (x.method === 'Input.dispatchMouseEvent' ? String(x.params!.type) : x.method === 'Input.dispatchKeyEvent' ? `key:${String(x.params!.key)}` : x.method));
    expect(kinds()).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased']);   // the key waits; so does all after it, in order
    handled();
    r.cdp.holdPress = undefined;
    await until(() => expect(kinds()).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased', 'key:k', 'Input.insertText', 'mouseMoved']));
  });

  it('drops queued input when a dialog opens (in-flight sends stay), and collapses moves while Chrome is busy; downs and keys never drop', async () => {
    const r = await watched();
    let release!: () => void;
    r.cdp.hold = new Promise<void>((res) => { release = res; });
    const key = (k: string) => r.input(r.page, { kind: 'key', type: 'down', key: k, code: `Key${k.toUpperCase()}`, keyCode: 65, text: k, location: 0, repeat: false, modifiers: 0 });
    for (const k of 'abcdefgh') key(k);   // 8 in flight
    for (let x = 0; x < 5; x += 1) r.input(r.page, { kind: 'mouse', type: 'move', x, y: 0, button: 'none', buttons: 0, clickCount: 0, modifiers: 0 });
    key('i');
    await sleep(10);
    expect(r.cdp.input()).toHaveLength(8);
    release();
    r.cdp.hold = undefined;
    await until(() => expect(r.cdp.input()).toHaveLength(10));
    await sleep(20);
    expect(r.cdp.input().filter((x) => x.params?.type === 'mouseMoved').map((x) => x.params!.x)).toEqual([4]);   // one move, the last
    expect(r.cdp.input().at(-1)!.params).toMatchObject({ key: 'i' });

    r.cdp.sent.length = 0;
    r.cdp.hold = new Promise<void>((res) => { release = res; });
    for (const k of 'abcdefghij') key(k);   // 8 in flight, 2 queued
    r.page.emit('dialog', new FakeDialog('alert', 'Tide turning', r.page));
    release();
    r.cdp.hold = undefined;
    await sleep(30);
    expect(r.cdp.input()).toHaveLength(8);
  });
});

describe('the in-app browser: clipboard, cursor, icons (D9, D13, D15)', () => {
  async function watched() {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    await r.browser.watch(r.conv);
    return { ...r, page, cdp: r.cdpOf(page) };
  }

  it('copy and cut write the page\'s answer to the Mac\'s clipboard; a cut in a field deletes it; nothing selected writes nothing; paste types unless the page takes it', async () => {
    const r = await watched();
    let copy = { text: 'Tempo', html: '<b>Tempo</b>', editable: false, prevented: false };
    let pasted = false;
    r.page.evaluateIn = (name) => (name === 'COPY_EVENT' ? copy : name === 'PASTE_EVENT' ? pasted : undefined);
    await r.browser.clipboard(r.conv, r.page.targetId, 'copy');
    expect(r.written).toEqual([{ text: 'Tempo', html: '<b>Tempo</b>' }]);
    const keys = r.cdp.of('Input.dispatchKeyEvent');
    expect(keys.map((k) => [k!.type, k!.key, k!.modifiers, k!.commands])).toEqual([['rawKeyDown', 'c', 4, undefined], ['keyUp', 'c', 4, undefined]]);

    copy = { text: 'Kestrel', html: '', editable: true, prevented: false };
    r.cdp.sent.length = 0;
    await r.browser.clipboard(r.conv, r.page.targetId, 'cut');
    expect(r.written.at(-1)).toEqual({ text: 'Kestrel' });
    expect(r.cdp.of('Input.dispatchKeyEvent').map((k) => [k!.type, k!.key, k!.commands])).toEqual([
      ['rawKeyDown', 'x', undefined], ['rawKeyDown', 'Backspace', ['deleteBackward']], ['keyUp', 'Backspace', undefined], ['keyUp', 'x', undefined],
    ]);

    copy = { text: '', html: '', editable: false, prevented: false };
    await r.browser.clipboard(r.conv, r.page.targetId, 'copy');
    expect(r.written).toHaveLength(2);

    r.state.clip = { text: 'Harbor', html: '' };
    r.cdp.sent.length = 0;
    await r.browser.clipboard(r.conv, r.page.targetId, 'paste');
    expect(r.cdp.of('Input.insertText')).toEqual([{ text: 'Harbor' }]);
    pasted = true;
    r.cdp.sent.length = 0;
    await r.browser.clipboard(r.conv, r.page.targetId, 'paste');
    expect(r.cdp.of('Input.insertText')).toEqual([]);
    expect(r.page.calls.find((c) => c.name === 'frame.evaluate:PASTE_EVENT')?.args[0]).toEqual({ text: 'Harbor', html: '' });
  });

  it('sends the page\'s cursor only when it changes, from the allowlist', async () => {
    const r = await watched();
    let cursor: unknown = 'pointer';
    r.cdp.probe = (fn) => (fn === CURSOR_PROBE ? cursor : undefined);
    const move = (x: number) => r.input(r.page, { kind: 'mouse', type: 'move', x, y: 10, button: 'none', buttons: 0, clickCount: 0, modifiers: 0 });
    move(1);
    await until(() => expect(r.cursors).toEqual(['pointer']));
    move(2);
    await sleep(100);
    expect(r.cursors).toEqual(['pointer']);
    cursor = 'url(x.png), not-a-cursor';
    move(3);
    await until(() => expect(r.cursors).toEqual(['pointer', 'default']));
    cursor = 'text';
    move(4);
    await until(() => expect(r.cursors).toEqual(['pointer', 'default', 'text']));
  });

  it('sends a tab\'s icon once per change, as a data: URL', async () => {
    const r = await watched();
    r.cdp.probe = (fn) => (fn === FAVICON_LINKS ? [{ href: 'https://harbor.example.com/icon-32.png', sizes: '32x32', type: 'image/png' }] : fn === DEVICE_PIXEL_RATIO ? 2 : undefined);
    r.cdp.emit('Page.loadEventFired', {});
    await until(() => expect(r.favicons.at(-1)).toMatchObject({ tabId: r.page.targetId, favicon: `data:image/png;base64,${Buffer.from('https://harbor.example.com/icon-32.png').toString('base64')}` }));
    const sent = r.favicons.length;
    r.cdp.emit('Page.loadEventFired', {});
    await sleep(50);
    expect(r.favicons).toHaveLength(sent);
  });
});

describe('the in-app browser: the page\'s connection and crashes (M3, M4)', () => {
  it('carries Chrome\'s own verdict on the connection: a certificate error is broken (never the lock) and shows the address that failed', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    await r.browser.watch(r.conv);
    const cdp = r.cdpOf(page);
    expect(cdp.methods()).toContain('Security.enable');
    expect(r.view().tabs[0]!.security).toBeUndefined();   // not said yet
    cdp.emit('Security.visibleSecurityStateChanged', { visibleSecurityState: { securityState: 'secure', securityStateIssueIds: [] } });
    await until(() => expect(r.views.at(-1)!.tabs[0]!.security).toBe('secure'));
    // The owner goes to a self-signed site: Chrome commits its interstitial as chrome-error:// with the https address as unreachableUrl
    // (measured on Chrome 153), and judges it insecure-broken.
    cdp.emit('Page.frameNavigated', { frame: { id: 'main', url: 'chrome-error://chromewebdata/', unreachableUrl: 'https://tempo.example.com/' } });
    cdp.emit('Security.visibleSecurityStateChanged', { visibleSecurityState: { securityState: 'insecure-broken', securityStateIssueIds: [] } });
    await until(() => expect(r.views.at(-1)!.tabs[0]).toMatchObject({ url: 'https://tempo.example.com/', security: 'broken' }));
    // Plain http (and Chrome's 'neutral': localhost, mixed content) carries no lock; 'unknown' says nothing.
    cdp.emit('Page.frameNavigated', { frame: { id: 'main', url: 'http://127.0.0.1:8080/' } });
    cdp.emit('Security.visibleSecurityStateChanged', { visibleSecurityState: { securityState: 'neutral', securityStateIssueIds: ['scheme-is-not-cryptographic'] } });
    await until(() => expect(r.views.at(-1)!.tabs[0]).toMatchObject({ url: 'http://127.0.0.1:8080/', security: 'insecure' }));
    cdp.emit('Security.visibleSecurityStateChanged', { visibleSecurityState: { securityState: 'unknown' } });
    await until(() => expect(r.views.at(-1)!.tabs[0]!.security).toBeUndefined());
  });

  it('never sends a size to a crashed tab (Chrome 153 dies of it, SIGSEGV): it is held, and applied once a page is back', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    const cdp = r.cdpOf(page);
    cdp.emit('Inspector.targetCrashed', {});
    await until(() => expect(r.view().tabs[0]!.crashed).toBe(true));
    r.browser.setViewport(r.conv, 'tab', { width: 1200, height: 800, zoom: 1, dpr: 2 });   // the owner resizes MuxCode meanwhile
    await sleep(VIEWPORT_DEBOUNCE_MS + 100);
    expect(sizeWire(cdp)).toEqual(['1000x700']);   // held
    expect(r.view().viewport).toEqual({ width: 1200, height: 800 });
    cdp.emit('Inspector.targetReloadedAfterCrash', {});
    await until(() => expect(sizeWire(cdp)).toEqual(['1000x700', '1200x800']));
    // A tab that crashed while nothing watched: its driver attaches with no set (and no heal probe), and sizes it once it is back.
    await r.browser.unwatch(r.conv);
    page.emit('crash', page);
    r.browser.setViewport(r.conv, 'tab', { width: 1200, height: 800, zoom: 1, dpr: 2 });   // an unwatch forgets the surfaces
    await r.browser.watch(r.conv);
    const fresh = r.cdpOf(page);
    expect(fresh).not.toBe(cdp);
    expect(sizeWire(fresh)).toEqual([]);
    expect(fresh.methods()).not.toContain('Runtime.evaluate');
    fresh.emit('Inspector.targetReloadedAfterCrash', {});
    await until(() => expect(sizeWire(fresh)).toEqual(['1200x800']));
    // What attach enabled is enabled again (it waited on the crashed page and never took), before the size and the cast.
    const m = fresh.methods();
    expect(m.lastIndexOf('Page.enable')).toBeLessThan(m.lastIndexOf('Emulation.setDeviceMetricsOverride'));
    expect(m.filter((x) => x === 'Page.enable')).toHaveLength(2);
    // Unsized and crashed: the attach's heal only clears (a clear is harmless), with no probe.
    await r.browser.unwatch(r.conv);
    page.emit('crash', page);
    await r.browser.watch(r.conv);
    expect(sizeWire(r.cdpOf(page))).toEqual(['clear']);
    expect(r.cdpOf(page).methods()).not.toContain('Runtime.evaluate');
  });

  it('says a tab crashed ("Aw, Snap!") instead of staying on its last frame; a reload, or any page loading there, clears it', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    const surface = { width: 1000, height: 700, zoom: 1, dpr: 2 };
    r.browser.setViewport(r.conv, 'tab', surface);   // a surface on screen: the viewed tab casts from the watch on
    await r.browser.watch(r.conv);
    const cdp = r.cdpOf(page);
    expect(cdp.methods()).toContain('Inspector.enable');
    expect(r.view().tabs[0]!.crashed).toBeUndefined();
    cdp.emit('Inspector.targetCrashed', {});
    await until(() => expect(r.views.at(-1)!.tabs[0]!.crashed).toBe(true));
    // The owner's reload goes through the viewer's own session (Playwright's page stays dead after a crash): Chrome brings the tab back.
    await r.browser.navigate(r.conv, page.targetId, { kind: 'reload' });
    expect(cdp.of('Page.reload')).toEqual([{ ignoreCache: false }]);
    const casts = cdp.of('Page.startScreencast').length;
    cdp.emit('Inspector.targetReloadedAfterCrash', {});
    await until(() => expect(r.views.at(-1)!.tabs[0]!.crashed).toBeUndefined());
    // The screencast does not come back by itself after a crash (TF 5.14 [E]): it is started again.
    await until(() => expect(cdp.of('Page.startScreencast')).toHaveLength(casts + 1));
    expect(cdp.methods().lastIndexOf('Page.stopScreencast')).toBeGreaterThan(cdp.methods().lastIndexOf('Page.reload'));
    // A crash while nothing watches (Playwright's own event) shows at the next watch; the page loading again clears it and casts again.
    await r.browser.unwatch(r.conv);
    page.emit('crash', page);
    r.browser.setViewport(r.conv, 'tab', surface);
    expect((await r.browser.watch(r.conv)).tabs[0]!.crashed).toBe(true);
    const fresh = r.cdpOf(page);
    expect(fresh).not.toBe(cdp);
    expect(sizeWire(fresh)).toEqual([]);   // the size is held on the crashed tab (a set would take Chrome down)
    const freshCasts = fresh.of('Page.startScreencast').length;
    fresh.emit('Page.frameNavigated', { frame: { id: 'main', url: 'https://harbor.example.com/' } });
    await until(() => expect(r.views.at(-1)!.tabs[0]!.crashed).toBeUndefined());
    await until(() => expect(fresh.of('Page.startScreencast')).toHaveLength(freshCasts + 1));
    expect(sizeWire(fresh)).toEqual(['1000x700']);   // ...and laid out at it once the page is back
    // An ordinary navigation, with no crash before it and the cast sending frames, restarts nothing (one right after a start that has
    // sent nothing yet would: the cast watchdog's tests).
    fresh.frame();
    await sleep(5);
    fresh.emit('Page.frameNavigated', { frame: { id: 'main', url: 'https://harbor.example.com/tides' } });
    await sleep(50);
    expect(fresh.of('Page.startScreencast')).toHaveLength(freshCasts + 1);
  });
});

describe('the in-app browser: a crashed tab comes back for the agent too (TF 5.14 [E])', () => {
  /** Playwright's side of reattachPage: the dead page closes and a live one for the SAME target is reported (to its opener too). */
  const reviver = (context: () => FakeContext, o: { opener?: () => FakePage | undefined; fail?: () => boolean } = {}) => {
    const calls: FakePage[] = [];
    const reattach = async (dead: Page): Promise<Page> => {
      const old = dead as unknown as FakePage;
      calls.push(old);
      if (o.fail?.()) throw new Error('This playwright-core cannot reconnect to a tab.');
      old.closed = true;
      old.emit('close', old);
      const fresh = new FakePage(context(), old.url());
      Object.defineProperty(fresh, 'targetId', { value: old.targetId });
      fresh.titleText = old.titleText;
      context().opened.push(fresh);
      context().emit('page', fresh);
      o.opener?.()?.emit('popup', fresh);
      await sleep(5);
      return fresh as unknown as Page;
    };
    return { calls, reattach };
  };

  it('a page tool on a crashed tab says what to do; once the tab is back its page is replaced in place (id, opener, position, the agent\'s tab, the driver)', async () => {
    let ctx!: FakeContext;
    let fail = false;
    let openerOf: FakePage | undefined;
    const rv = reviver(() => ctx, { opener: () => openerOf, fail: () => fail });
    const r = await inApp({ reattach: rv.reattach });
    ctx = r.context;
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const owner = await r.browser.openUserTab(r.conv, 'https://tempo.example.com/');
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    const [agentTab, ownerTab] = r.context.opened as [FakePage, FakePage];
    agentTab.titleText = 'Berths';
    const ids = [agentTab.targetId, owner.id];
    const drivers = r.cdps.size;

    await r.run('tabs');   // takes the note about the owner's tab
    agentTab.emit('crash', agentTab);
    await until(() => expect(r.view().tabs[0]!.crashed).toBe(true));
    for (const tool of ['snapshot', 'click', 'evaluate', 'screenshot']) {
      expect(await r.run(tool, { ref: 'e2', expression: '1' }), tool).toEqual({ content: [{ type: 'text', text: CRASHED_TAB }], isError: true });
    }
    expect(agentTab.calls.filter((c) => c.name === 'ariaSnapshot' || c.name === 'evaluate')).toEqual([]);
    expect(rv.calls).toEqual([]);   // nothing to attach to while it is crashed

    // The owner's reload brought it back (the driver hears Chrome say so): a live page takes the dead one's place.
    r.cdpOf(agentTab).emit('Inspector.targetReloadedAfterCrash', {});
    await until(() => expect(r.session.pageById(agentTab.targetId)).not.toBe(agentTab));
    const fresh = r.session.pageById(agentTab.targetId) as unknown as FakePage;
    expect(rv.calls).toEqual([agentTab]);
    expect(r.session.openPages().map((p) => r.session.tabIdOf(p))).toEqual(ids);
    expect(r.session.openPages().map((p) => r.session.openedByOf(p))).toEqual(['agent', 'user']);
    expect(r.session.currentPage()).toBe(fresh);
    expect(r.session.latest(agentTab as unknown as Page)).toBe(fresh);
    expect(r.view().tabs.map((t) => [t.id, t.openedBy, t.crashed])).toEqual([[ids[0], 'agent', undefined], [ids[1], 'user', undefined]]);
    expect(r.cdps.size).toBe(drivers);   // the tab's driver carried on (same target): none attached again
    expect(r.browser.view(r.conv).viewedTabId).toBe(ids[1]);   // what the owner views is untouched (their own tab)
    expect(textOf(await r.run('snapshot'))).toContain('Page: Berths — https://harbor.example.com/');
    expect(fresh.calls.map((c) => c.name)).toContain('ariaSnapshot');
    // The owner's input still reaches the tab, through the same driver.
    r.down(fresh);
    r.up(fresh);
    await until(() => expect(r.cdpOf(agentTab).input().filter((x) => x.params?.type === 'mousePressed')).toHaveLength(1));

    // A revived tab that was a popup is reported to its opener again by Playwright: it is the same tab, and nothing joins or changes.
    await r.run('tabs');
    openerOf = fresh;
    ownerTab.emit('crash', ownerTab);
    await until(() => expect(r.view().tabs[1]!.crashed).toBe(true));
    r.cdpOf(ownerTab).emit('Page.frameNavigated', { frame: { id: 'main', url: 'https://tempo.example.com/' } });
    await until(() => expect(r.session.pageById(owner.id)).not.toBe(ownerTab));
    await sleep(20);
    expect(r.session.openPages().map((p) => r.session.tabIdOf(p))).toEqual(ids);
    expect(r.session.openPages().map((p) => r.session.openedByOf(p))).toEqual(['agent', 'user']);
    expect(r.session.currentPage()).toBe(fresh);
    expect(r.session.tabsChangedByUser()).toBe(false);
    expect(r.session.takeNotices()).toEqual([]);

    // Playwright cannot be reconnected (another playwright-core): the tab stays, and the tools say to use another tab.
    fail = true;
    fresh.emit('crash', fresh);
    await until(() => expect(r.view().tabs[0]!.crashed).toBe(true));
    r.cdpOf(agentTab).emit('Inspector.targetReloadedAfterCrash', {});
    await until(() => expect(r.view().tabs[0]!.crashed).toBeUndefined());
    expect(await r.run('snapshot')).toEqual({ content: [{ type: 'text', text: CRASHED_UNREACHABLE }], isError: true });
    expect(r.session.openPages().map((p) => r.session.tabIdOf(p))).toEqual(ids);

    // The owner closes a crashed tab: from the browser side (a dead page asked for its beforeunload closes nothing, TF 5.14 [E]).
    const ownerNow = r.session.pageById(owner.id) as unknown as FakePage;
    ownerNow.emit('crash', ownerNow);
    await r.browser.closeUserTab(r.conv, owner.id);
    expect(ownerNow.calls.filter((c) => c.name === 'close').map((c) => c.args[0])).toEqual([{ runBeforeUnload: false }]);
    await until(() => expect(r.session.openPages().map((p) => r.session.tabIdOf(p))).toEqual([ids[0]]));
  });
});

describe('the in-app browser: the view and B9 activity (D18)', () => {
  it('the view carries loading, history, the title Chrome reports, the marker and the scale', async () => {
    const r = await inApp();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    const page = r.context.opened[0]!;
    await r.browser.watch(r.conv);
    const cdp = r.cdpOf(page);
    cdp.emit('Page.frameStartedLoading', { frameId: 'main' });
    await until(() => expect(r.views.at(-1)!.tabs[0]!.loading).toBe(true));
    cdp.title = 'Berth desk';
    cdp.history = { currentIndex: 1, entries: [{ id: 1, url: 'about:blank' }, { id: 2, url: 'https://harbor.example.com/' }, { id: 3, url: 'https://harbor.example.com/b' }] };
    cdp.emit('Page.frameNavigated', { frame: { id: 'main', url: 'https://harbor.example.com/', urlFragment: '#tides' } });
    cdp.emit('Page.frameStoppedLoading', { frameId: 'main' });
    await until(() => expect(r.views.at(-1)!.tabs[0]).toMatchObject({
      url: 'https://harbor.example.com/#tides', title: 'Berth desk', loading: false, canGoBack: false, canGoForward: true, openedBy: 'agent',
    }));
    // A new tab's blank start is not somewhere Back goes; the next entry is.
    cdp.history = { currentIndex: 2, entries: cdp.history.entries };
    await r.browser.navigate(r.conv, page.targetId, { kind: 'back' });
    expect(cdp.of('Page.navigateToHistoryEntry')).toEqual([{ entryId: 2 }]);
    expect(r.view()).toMatchObject({ agentTabId: page.targetId, deviceScale: 2, chrome: 'running', profileId: r.profile.id });
    // Titles Chrome makes up from the URL are not titles.
    cdp.title = 'harbor.example.com';   // what Chrome reports for https://harbor.example.com/ without a <title>
    cdp.emit('Page.loadEventFired', {});
    await until(() => expect(r.view().tabs[0]!.title).toBe(''));
  });

  it('pushes each session\'s activity whether or not anything watches, only when it changes; activities() lists the busy ones; release says idle', async () => {
    const r = await inApp();
    let hold!: () => void;
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    await until(() => expect(r.activities.at(-1)).toEqual({ conversationId: r.conv, tabs: 1, agentActive: false, agentUrl: 'https://harbor.example.com/', waiting: false }));
    const page = r.context.opened[0]!;
    page.onAction = () => new Promise<void>((res) => { hold = res; });
    const click = r.run('click', { ref: 'e2' });
    await until(() => expect(r.activities.at(-1)).toMatchObject({ agentActive: true, agentTool: 'click', tabs: 1 }));
    expect(r.browser.activities()).toEqual([expect.objectContaining({ conversationId: r.conv, agentActive: true })]);
    hold();
    await click;
    await until(() => expect(r.activities.at(-1)).toMatchObject({ agentActive: false }));
    const count = r.activities.length;
    await r.run('tabs');   // a quick tool: at most one on / off pair, and nothing when it nets out unchanged
    await sleep(120);
    expect(r.activities.length - count).toBeLessThanOrEqual(2);
    expect(r.activities.at(-1)).toMatchObject({ agentActive: false });
    expect(r.activities.at(-1)!.agentTool).toBeUndefined();
    // Another session's tabs never count here.
    const other = r.browser.session('conv-tempo', r.profile.id);
    await runBrowserTool(other, 'open_tab', { url: 'https://tempo.example.com/' });
    await sleep(80);
    expect(r.activities.filter((a) => a.conversationId === r.conv).at(-1)!.tabs).toBe(1);
    expect(r.browser.status(r.profile.id).tabs).toBe(2);

    await r.browser.watch(r.conv);
    await r.browser.releaseConversation(r.conv);
    expect(r.activities.filter((a) => a.conversationId === r.conv).at(-1)).toEqual({ conversationId: r.conv, tabs: 0, agentActive: false, waiting: false });
    expect(r.browser.activities().map((a) => a.conversationId)).toEqual(['conv-tempo']);
    // The viewer stays (its surfaces still watch) and says there is nothing; follow starts over.
    expect(r.views.at(-1)).toMatchObject({ tabs: [], follow: true, streaming: false });
  });
});

describe('the in-app browser: a visible Chrome window (Show window; TF 5.14)', () => {
  /** A tab of a visible window that is not in front: its page says it is hidden, and a screenshot of it never answers while we look. */
  const background = (cdp: FakeCdp) => {
    cdp.delay['Page.captureScreenshot'] = 3_000;
    cdp.probe = (fn) => (fn === VISIBILITY_STATE ? 'hidden' : undefined);
  };

  it('calls a viewed tab that Chrome draws nothing of, and whose page says it is hidden, a background tab until a frame of it comes', async () => {
    const r = await inApp({ showWindow: true, onCdp: background });
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    await r.browser.watch(r.conv);
    const page = r.context.opened[0]!;
    const flag = () => r.view().tabs.find((t) => t.id === page.targetId)?.background;
    await sleep(BACKGROUND_AFTER_MS / 2);
    expect(flag()).toBeUndefined();   // not before BACKGROUND_AFTER_MS: a page may simply be slow to paint
    await until(() => expect(flag()).toBe(true), BACKGROUND_AFTER_MS + 1_500);
    await until(() => expect(r.views.at(-1)!.tabs[0]!.background).toBe(true));   // announced
    expect(r.cdpOf(page).of('Runtime.callFunctionOn').some((p) => p!.functionDeclaration === VISIBILITY_STATE)).toBe(true);
    // The owner brought it to the front in Chrome's own window: its frames come again, and the flag goes with the first.
    r.cdpOf(page).frame();
    await until(() => expect(flag()).toBeUndefined());
    await until(() => expect(r.views.at(-1)!.tabs[0]!.background).toBeUndefined());
    // Nothing was activated to get there (afterEach checks every DevTools session for Target.activateTarget / Page.bringToFront).
  }, 10_000);

  /** What Chrome 153 did in the live run (TF 5.14): the page says it is hidden, no cast frame ever comes, but a screenshot of it answers. */
  const neverCast = (cdp: FakeCdp) => {
    cdp.probe = (fn) => (fn === VISIBILITY_STATE ? 'hidden' : undefined);
  };
  /** Its window is minimised (Browser.getWindowForTarget): every tab is hidden, and screenshots are the page as it is. */
  const minimised = (cdp: FakeCdp) => {
    neverCast(cdp);
    const send = cdp.send.bind(cdp);
    (cdp as unknown as { send(method: string, params?: Record<string, unknown>): Promise<unknown> }).send = async (method, params) => (
      method === 'Browser.getWindowForTarget' ? (cdp.sent.push({ method }), { windowId: 7, bounds: { windowState: 'minimized' } }) : send(method, params));
  };

  it('a tab that only screenshots, never casts, and says it is hidden is a background tab: the prime\'s still does not hide it (the live run\'s frozen picture)', async () => {
    const r = await inApp({ showWindow: true, onCdp: neverCast });
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    r.browser.setViewport(r.conv, 'tab', { width: 1000, height: 700, zoom: 1, dpr: 2 });
    await r.browser.watch(r.conv);
    const page = r.context.opened[0]!;
    const flag = () => r.view().tabs.find((t) => t.id === page.targetId)?.background;
    await until(() => expect(r.frames.length).toBeGreaterThan(0));   // the prime's screenshot, drawn
    expect(flag()).toBeUndefined();
    await until(() => expect(flag()).toBe(true), BACKGROUND_AFTER_MS + 1_500);
    await until(() => expect(r.views.at(-1)!.tabs[0]!.background).toBe(true));   // announced: the view shows the placeholder
    expect(r.cdpOf(page).methods()).toContain('Browser.getWindowForTarget');
    // More screenshots (a prime after a resize) still say nothing about whether Chrome draws it: the flag stays.
    const shots = r.cdpOf(page).of('Page.captureScreenshot').length;
    r.browser.setViewport(r.conv, 'tab', { width: 1100, height: 750, zoom: 1, dpr: 2 });
    await until(() => expect(r.cdpOf(page).of('Page.captureScreenshot').length).toBeGreaterThan(shots));
    await sleep(100);
    expect(flag()).toBe(true);
    // Its first cast frame (the owner brought it to the front in Chrome's own window) clears it.
    r.cdpOf(page).frame({ deviceWidth: 1100, deviceHeight: 750 });
    await until(() => expect(flag()).toBeUndefined());
    await until(() => expect(r.views.at(-1)!.tabs[0]!.background).toBeUndefined());
  }, 10_000);

  it('never calls a tab that casts a background tab, nor one of a minimised window (its screenshots are the page as it is)', async () => {
    const casting = await inApp({ showWindow: true, onCdp: neverCast });
    await casting.run('open_tab', { url: 'https://harbor.example.com/' });
    await casting.browser.watch(casting.conv);
    const cast = casting.cdpOf(casting.context.opened[0]!);
    await until(() => expect(cast.methods()).toContain('Page.startScreencast'));
    cast.frame();
    const min = await inApp({ showWindow: true, onCdp: minimised });
    await min.run('open_tab', { url: 'https://harbor.example.com/' });
    await min.browser.watch(min.conv);
    await sleep(BACKGROUND_AFTER_MS + 400);
    expect(casting.view().tabs[0]!.background).toBeUndefined();
    expect(min.view().tabs[0]!.background).toBeUndefined();
    expect(min.cdpOf(min.context.opened[0]!).methods()).toContain('Browser.getWindowForTarget');
    expect(min.frames.length).toBeGreaterThan(0);
  }, 10_000);

  it('never calls a headless Chrome\'s tab a background tab, even one that only screenshots and says it is hidden: headless draws every tab (TF 5.14 [E])', async () => {
    for (const onCdp of [background, neverCast]) {
      const r = await inApp({ showWindow: false, onCdp });
      await r.run('open_tab', { url: 'https://harbor.example.com/' });
      await r.browser.watch(r.conv);
      await sleep(BACKGROUND_AFTER_MS + 400);
      expect(r.view().tabs[0]!.background).toBeUndefined();
      const cdp = r.cdpOf(r.context.opened[0]!);
      expect(cdp.of('Runtime.callFunctionOn').some((p) => p!.functionDeclaration === VISIBILITY_STATE)).toBe(false);
      expect(cdp.methods()).not.toContain('Browser.getWindowForTarget');
    }
  }, 10_000);

  it('status says what the RUNNING Chrome is (its launch mode, not the stored setting) and whether a browser tool runs on the profile', async () => {
    const r = await inApp({ showWindow: true });
    const statuses: BrowserProfileStatus[] = [];
    r.browser.on('status', (st: BrowserProfileStatus) => statuses.push(st));
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    expect(r.launches.at(-1)!.headless).toBe(false);
    expect(r.browser.status(r.profile.id)).toEqual({ profileId: r.profile.id, state: 'running', tabs: 1, windowVisible: true });
    // Show window turned off while this Chrome runs (handlers leave it running while a tool runs): it still has its window.
    profiles.update(r.profile.id, { showWindow: false });
    expect(r.browser.status(r.profile.id).windowVisible).toBe(true);

    // A tool on the profile: the status says so, once per change (another session's tool counts too).
    statuses.length = 0;
    r.session.agentBegin('click');
    expect(r.browser.agentActiveOn(r.profile.id)).toBe(true);
    expect(statuses).toEqual([expect.objectContaining({ profileId: r.profile.id, agentActive: true })]);
    const other = r.browser.session('conv-tempo', r.profile.id);
    other.agentBegin('snapshot');
    r.session.agentEnd();
    expect(statuses).toHaveLength(1);   // still busy: nothing new to say
    other.agentEnd();
    expect(r.browser.agentActiveOn(r.profile.id)).toBe(false);
    expect(statuses).toHaveLength(2);
    expect(statuses[1]!.agentActive).toBeUndefined();
    expect(r.browser.status(r.profile.id).agentActive).toBeUndefined();

    // A headless launch has no window to report, whatever the stored setting says now.
    await r.browser.stop(r.profile.id);
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    expect(r.launches.at(-1)!.headless).toBe(true);
    profiles.update(r.profile.id, { showWindow: true });
    expect(r.browser.status(r.profile.id).windowVisible).toBeUndefined();
  });

  it('launchedWithWindow says how the running Chrome was launched (what a Show window change is compared with), nothing when none runs', async () => {
    const r = await inApp({ showWindow: true });
    expect(r.browser.launchedWithWindow(r.profile.id)).toBeUndefined();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    expect(r.browser.launchedWithWindow(r.profile.id)).toBe(true);
    profiles.update(r.profile.id, { showWindow: false });
    expect(r.browser.launchedWithWindow(r.profile.id)).toBe(true);   // the stored setting is not the launch
    await r.browser.stop(r.profile.id);
    expect(r.browser.launchedWithWindow(r.profile.id)).toBeUndefined();
    await r.run('open_tab', { url: 'https://harbor.example.com/' });
    expect(r.browser.launchedWithWindow(r.profile.id)).toBe(false);
  });

  it('a session released or moved while its tool runs leaves the profile idle, and the next tool\'s busy turn is still announced', async () => {
    const r = await inApp({ showWindow: true });
    const statuses: BrowserProfileStatus[] = [];
    r.browser.on('status', (st: BrowserProfileStatus) => statuses.push(st));
    await r.run('open_tab', { url: 'https://harbor.example.com/' });

    // Released (archived) mid-tool: its agentEnd comes from a session main no longer tracks.
    r.session.agentBegin('click');
    expect(statuses.at(-1)).toMatchObject({ state: 'running', agentActive: true });
    await r.browser.releaseConversation(r.conv);
    expect(statuses.at(-1)!.agentActive).toBeUndefined();
    r.session.agentEnd();
    statuses.length = 0;
    const other = r.browser.session('conv-tempo', r.profile.id);   // the same Chrome, still running
    other.agentBegin('snapshot');
    // Without this event the renderer would think no tool runs and offer Restart Chrome now, which would cut the tool off.
    expect(statuses).toEqual([expect.objectContaining({ profileId: r.profile.id, agentActive: true })]);

    // Moved to another profile mid-tool: the old profile goes idle at once, and says so.
    const tempo = await profiles.create({ name: 'Tempo tools', showWindow: false });
    statuses.length = 0;
    r.browser.session('conv-tempo', tempo.id);
    expect(r.browser.agentActiveOn(r.profile.id)).toBe(false);
    expect(statuses.filter((st) => st.profileId === r.profile.id).at(-1)).toMatchObject({ state: 'running' });
    expect(statuses.filter((st) => st.profileId === r.profile.id).at(-1)!.agentActive).toBeUndefined();
    other.agentEnd();
  });
});
