// The agent browser's Chrome instances (ARCHITECTURE §5.19, TF 5.14). One Chrome per profile, started with MuxCode's own flags
// (chrome.ts agentChromeArgs) over the DevTools pipe through playwright-core and shared by every session that uses the profile. A session
// only sees and acts on the tabs it opened, and the popups those opened. Signing in opens the same profile without the pipe, so sites see
// a normal browser; that Chrome keeps running on macOS after its last window closes, so MuxCode ends it (stop) when the user is done.
// The agent Chrome exits when MuxCode quits (the pipe closes).

import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { BrowserContext, ConsoleMessage, Dialog, Frame, Page } from 'playwright-core';
import { siteOf, type BrowserProfileState, type BrowserProfileStatus, type ChromeInstall } from '@shared/browser';
import type { BrowserProfiles } from './BrowserProfiles';
import { agentChromeArgs, profileInUse, signInChromeArgs } from './chrome';

export interface LaunchRequest { executablePath: string; profileDir: string; args: string[]; headless: boolean; env: Record<string, string> }

export interface AgentBrowserOptions {
  profiles: BrowserProfiles;
  chrome: () => Promise<ChromeInstall>;
  /** Child env for Chrome (buildChildEnv). */
  env: () => Record<string, string>;
  /** Default: playwright-core chromium.launchPersistentContext with every default flag ignored. */
  launch?: (o: LaunchRequest) => Promise<BrowserContext>;
  /** Default: spawn the Chrome executable detached (sign-in window, no pipe). */
  spawnSignIn?: (executablePath: string, args: string[], env: Record<string, string>) => ChildProcess;
  /** Default: chrome.ts profileInUse. */
  inUse?: (profileDir: string) => Promise<boolean>;
  /** Tests only: launch Chrome with a mock keychain, so a temp HOME with no login keychain raises no macOS dialog (chrome.ts). */
  mockKeychain?: boolean;
}

export interface ConsoleEntry { type: string; text: string; location?: string }
export interface TabInfo { index: number; title: string; url: string; current: boolean }

const CONSOLE_KEEP = 200;
/** How long a sign-in Chrome gets to quit after SIGTERM (it saves its cookies) before it is killed. */
const SIGN_IN_QUIT_MS = 10_000;
const REMOVING = 'This browser profile is being deleted.';
const RELEASED = 'This session no longer uses this browser profile.';


async function defaultLaunch(o: LaunchRequest): Promise<BrowserContext> {
  const { chromium } = await import('playwright-core');
  const context = await chromium.launchPersistentContext(o.profileDir, {
    executablePath: o.executablePath, headless: o.headless, ignoreDefaultArgs: true, args: o.args, viewport: null, env: o.env,
    handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false, timeout: 60_000,
  });
  // Playwright sends downloads to a temporary folder it deletes: agents' and the user's downloads go where Chrome normally puts them.
  const page = context.pages()[0] ?? (await context.newPage());
  const cdp = await context.newCDPSession(page);
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' }).catch(() => undefined);
  await cdp.detach().catch(() => undefined);
  return context;
}

function defaultSpawnSignIn(executablePath: string, args: string[], env: Record<string, string>): ChildProcess {
  const child = spawn(executablePath, args, { env, stdio: 'ignore', detached: true });
  child.unref();
  return child;
}

interface Instance {
  context?: BrowserContext;
  starting?: Promise<BrowserContext>;
  error?: string;
}

export class AgentBrowser extends EventEmitter {   // emits 'status' (BrowserProfileStatus)
  private readonly instances = new Map<string, Instance>();
  private readonly sessions = new Map<string, BrowserSession>();
  private readonly signIns = new Map<string, ChildProcess>();
  /** Profiles whose sign-in Chrome is being quit: signing in again waits for it, so no untracked Chrome is handed the folder. */
  private readonly quitting = new Map<string, Promise<void>>();
  private readonly removing = new Set<string>();
  private disposed = false;

  constructor(private readonly o: AgentBrowserOptions) {
    super();
  }

  status(profileId: string): BrowserProfileStatus {
    let state: BrowserProfileState = 'stopped';
    const inst = this.instances.get(profileId);
    if (this.signIns.has(profileId)) state = 'signing_in';
    else if (inst?.context) state = 'running';
    else if (inst?.starting) state = 'starting';
    else if (inst?.error) state = 'error';
    let tabs = 0;
    for (const s of this.sessions.values()) if (s.profileId === profileId) tabs += s.tabCount();
    return { profileId, state, tabs, ...(state === 'error' && inst?.error ? { error: inst.error } : {}) };
  }

  statuses(): BrowserProfileStatus[] {
    return this.o.profiles.list().map((p) => this.status(p.id));
  }

  /** The conversation's browser on `profileId` (a session moved to another profile starts over with no tabs). */
  session(conversationId: string, profileId: string): BrowserSession {
    const existing = this.sessions.get(conversationId);
    if (existing?.profileId === profileId) return existing;
    if (existing) void existing.close();
    const s = new BrowserSession(conversationId, profileId, {
      context: () => this.contextFor(profileId),
      changed: () => this.emitStatus(profileId),
    });
    this.sessions.set(conversationId, s);
    return s;
  }

  /** The profile's running Chrome, started when needed. Rejects when Chrome is missing or the profile is open elsewhere or being deleted. */
  async contextFor(profileId: string): Promise<BrowserContext> {
    if (this.disposed) throw new Error('MuxCode is quitting');
    if (this.removing.has(profileId)) throw new Error(REMOVING);
    const profile = this.o.profiles.get(profileId);
    if (!profile) throw new Error('This browser profile no longer exists. Pick another one for the session.');
    let inst = this.instances.get(profileId);
    if (inst?.context) return inst.context;
    if (inst?.starting) return inst.starting;
    if (this.signIns.has(profileId)) {
      // Closing the window doesn't quit Chrome on macOS: "Done signing in" (stop) does.
      throw new Error(`“${profile.name}” is open for signing in. Try again after the user clicks Done signing in in MuxCode (or quits that Chrome).`);
    }
    inst = { ...(inst ?? {}), error: undefined };
    this.instances.set(profileId, inst);
    const current = inst;
    current.starting = (async () => {
      const chrome = await this.o.chrome();
      if (!chrome.found || !chrome.executablePath) throw new Error('Google Chrome is not installed. Install it to use the agent browser.');
      if (chrome.tooOld) throw new Error(`Google Chrome ${chrome.version ?? ''} is too old for the agent browser. Update Chrome.`.replace('  ', ' '));
      const dir = this.o.profiles.dirFor(profileId);
      if (await (this.o.inUse ?? profileInUse)(dir)) {
        throw new Error(`“${profile.name}” is already open in another Chrome window. Quit that Chrome, then try again.`);
      }
      const headless = !profile.showWindow;
      const context = await (this.o.launch ?? defaultLaunch)({
        executablePath: chrome.executablePath, profileDir: dir, args: agentChromeArgs(dir, { headless, mockKeychain: this.o.mockKeychain }), headless,
        env: this.o.env(),
      });
      context.on('close', () => {
        if (current.context === context) current.context = undefined;
        for (const s of this.sessions.values()) if (s.profileId === profileId) s.forgetAll();
        this.emitStatus(profileId);
      });
      // With no listener Playwright answers every dialog itself, even in a tab the user opened in the window. A session's tab waits for
      // handle_dialog (its own listener); any other tab's dialog stays up for the user, or, with no window to answer it in, gets
      // Playwright's usual answer (leaving a page goes ahead, anything else is dismissed).
      context.on('dialog', (dialog: Dialog) => {
        const page = dialog.page();
        if (page && [...this.sessions.values()].some((s) => s.owns(page))) return;
        if (!headless) return;
        void (dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss()).catch(() => undefined);
      });
      return context;
    })();
    this.emitStatus(profileId);
    try {
      const context = await current.starting;
      if (this.disposed) {
        await context.close().catch(() => undefined);
        throw new Error('MuxCode is quitting');
      }
      current.context = context;
      this.o.profiles.touch(profileId);
      return context;
    } catch (e) {
      current.error = e instanceof Error ? e.message : String(e);
      throw e;
    } finally {
      current.starting = undefined;
      this.emitStatus(profileId);
    }
  }

  /**
   * Opens the profile in a normal Chrome window (no DevTools pipe) to sign in to sites; its agent Chrome is closed first. While it is already
   * open for signing in, that Chrome opens a window again (it may have none left).
   */
  async openForSignIn(profileId: string, url?: string): Promise<void> {
    const profile = this.o.profiles.get(profileId);
    if (!profile) throw new Error('Unknown browser profile');
    if (this.removing.has(profileId)) throw new Error(REMOVING);
    // A "Done signing in" still running: its Chrome is quitting, so handing a window over to it would leave a Chrome MuxCode doesn't track.
    await this.quitting.get(profileId)?.catch(() => undefined);
    if (this.removing.has(profileId)) throw new Error(REMOVING);
    if (this.disposed) throw new Error('MuxCode is quitting');
    const chrome = await this.o.chrome();
    if (!chrome.found || !chrome.executablePath) throw new Error('Google Chrome is not installed.');
    const dir = this.o.profiles.dirFor(profileId);
    const safeUrl = url && siteOf(url) ? url : undefined;
    const args = signInChromeArgs(dir, safeUrl, { mockKeychain: this.o.mockKeychain });
    const spawnSignIn = this.o.spawnSignIn ?? defaultSpawnSignIn;
    if (!this.signIns.has(profileId)) {
      await this.stopAgent(profileId);
      const inUse = await (this.o.inUse ?? profileInUse)(dir);
      if (inUse && !this.signIns.has(profileId)) throw new Error(`“${profile.name}” is already open in a Chrome window.`);
    }
    if (this.removing.has(profileId)) throw new Error(REMOVING);
    if (this.signIns.has(profileId)) {
      // A second launch on the folder hands over to the running Chrome, which opens a window, and exits at once (TF 5.14): not tracked.
      spawnSignIn(chrome.executablePath, args, this.o.env()).once('error', () => undefined);
      return;
    }
    const child = spawnSignIn(chrome.executablePath, args, this.o.env());
    this.signIns.set(profileId, child);
    const done = () => {
      if (this.signIns.get(profileId) !== child) return;
      this.signIns.delete(profileId);
      this.emitStatus(profileId);
    };
    child.once('exit', done);
    child.once('error', done);
    this.emitStatus(profileId);
  }

  /** Closes the profile's agent Chrome (its sessions' tabs go with it) and quits a Chrome MuxCode opened for signing in; resolves once both are gone. */
  async stop(profileId: string): Promise<void> {
    await Promise.all([this.stopAgent(profileId), this.endSignIn(profileId)]);
  }

  isSigningIn(profileId: string): boolean {
    return this.signIns.has(profileId);
  }

  /** From here until endRemove, the profile's Chrome doesn't start: agent calls and signing in are refused while its folder is deleted. */
  beginRemove(profileId: string): void {
    this.removing.add(profileId);
  }

  endRemove(profileId: string): void {
    this.removing.delete(profileId);
  }

  private async stopAgent(profileId: string): Promise<void> {
    const inst = this.instances.get(profileId);
    if (!inst) return;
    const context = inst.context ?? (inst.starting ? await inst.starting.catch(() => undefined) : undefined);
    this.instances.delete(profileId);
    for (const s of this.sessions.values()) if (s.profileId === profileId) s.forgetAll();
    if (context) await context.close().catch(() => undefined);
    this.emitStatus(profileId);
  }

  /**
   * SIGTERM lets the sign-in Chrome save its cookies and quit (MuxCode started that process itself); one still running after 10 s is killed.
   * Its exit ends `signing_in` (openForSignIn's listener).
   */
  private async endSignIn(profileId: string): Promise<void> {
    const running = this.quitting.get(profileId);
    if (running) return running;
    const child = this.signIns.get(profileId);
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const quit = new Promise<void>((resolve) => {
      const timers: NodeJS.Timeout[] = [];
      const gone = () => {
        for (const t of timers) clearTimeout(t);
        resolve();
      };
      child.once('exit', gone);
      child.once('error', gone);
      timers.push(setTimeout(() => child.kill('SIGKILL'), SIGN_IN_QUIT_MS));
      timers.push(setTimeout(gone, SIGN_IN_QUIT_MS + 5_000));   // never wait forever for an exit event
      child.kill('SIGTERM');
    });
    this.quitting.set(profileId, quit);
    try {
      await quit;
    } finally {
      if (this.quitting.get(profileId) === quit) this.quitting.delete(profileId);
    }
  }

  /** The conversation's tabs close (archive, removal, a profile change). */
  async releaseConversation(conversationId: string): Promise<void> {
    const s = this.sessions.get(conversationId);
    if (!s) return;
    this.sessions.delete(conversationId);
    await s.close();
    this.emitStatus(s.profileId);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const child of this.signIns.values()) child.removeAllListeners();
    this.signIns.clear();
    await Promise.all([...this.instances.keys()].map((id) => this.stop(id)));
  }

  private emitStatus(profileId: string): void {
    if (!this.disposed) this.emit('status', this.status(profileId));
  }
}

/** One conversation's view of its profile's Chrome: the tabs it opened, the current one, their console messages and open dialogs. */
export class BrowserSession {
  private pages: Page[] = [];
  private current?: Page;
  /** Set by close(): a call still running for the conversation opens no tab, and a late popup closes. */
  private released = false;
  private readonly consoles = new WeakMap<Page, ConsoleEntry[]>();
  private readonly dialogs = new WeakMap<Page, Dialog>();

  constructor(
    readonly conversationId: string,
    readonly profileId: string,
    private readonly host: { context(): Promise<BrowserContext>; changed(): void },
  ) {}

  tabCount(): number {
    return this.pages.length;
  }

  /** The current tab (a new one when the session has none). */
  async page(): Promise<Page> {
    return this.currentPage() ?? this.openTab();
  }

  /** The current tab, or the newest open one when it closed; undefined without tabs (never opens one). */
  currentPage(): Page | undefined {
    if (this.current && !this.current.isClosed()) return this.current;
    const open = this.pages.filter((p) => !p.isClosed());
    this.current = open[open.length - 1];
    return this.current;
  }

  /** The site of the current tab (undefined without one, or on a non-web page). */
  currentSite(): string | undefined {
    const page = this.currentPage();
    return page ? siteOf(page.url()) : undefined;
  }

  /** A new blank tab, made current. */
  async openTab(): Promise<Page> {
    if (this.released) throw new Error(RELEASED);
    const context = await this.host.context();
    if (this.released) throw new Error(RELEASED);
    const page = await context.newPage();
    if (this.released) {
      await page.close().catch(() => undefined);
      throw new Error(RELEASED);
    }
    this.track(page);
    this.current = page;
    return page;
  }

  async tabs(): Promise<TabInfo[]> {
    const open = this.pages.filter((p) => !p.isClosed());
    return Promise.all(open.map(async (p, index) => ({
      index, title: await p.title().catch(() => ''), url: p.url(), current: p === this.current,
    })));
  }

  selectTab(index: number): Page {
    const page = this.pages.filter((p) => !p.isClosed())[index];
    if (!page) throw new Error(`There is no tab ${index}. Call tabs to list this session's tabs.`);
    this.current = page;
    return page;
  }

  async closeTab(index?: number): Promise<void> {
    const open = this.pages.filter((p) => !p.isClosed());
    const page = index === undefined ? this.current : open[index];
    if (!page || page.isClosed()) throw new Error(index === undefined ? 'No tab is open.' : `There is no tab ${index}.`);
    await page.close();
  }

  /** Whether the tab is one of this session's. */
  owns(page: Page): boolean {
    return this.pages.includes(page);
  }

  consoleOf(page: Page): ConsoleEntry[] {
    return this.consoles.get(page) ?? [];
  }

  dialogOf(page: Page): Dialog | undefined {
    return this.dialogs.get(page);
  }

  clearDialog(page: Page): void {
    this.dialogs.delete(page);
  }

  /** The Chrome went away: the session's tabs are gone. */
  forgetAll(): void {
    this.pages = [];
    this.current = undefined;
  }

  async close(): Promise<void> {
    this.released = true;
    const pages = this.pages.filter((p) => !p.isClosed());
    this.forgetAll();
    await Promise.all(pages.map((p) => p.close().catch(() => undefined)));
  }

  private track(page: Page): void {
    if (this.pages.includes(page)) return;
    if (this.released) {   // a popup of a tab that closed with the session
      void page.close().catch(() => undefined);
      return;
    }
    this.pages.push(page);
    const log: ConsoleEntry[] = [];
    this.consoles.set(page, log);
    const add = (entry: ConsoleEntry) => {
      log.push(entry);
      if (log.length > CONSOLE_KEEP) log.splice(0, log.length - CONSOLE_KEEP);
    };
    page.on('console', (m: ConsoleMessage) => {
      const loc = m.location();
      add({ type: m.type(), text: m.text(), ...(loc?.url ? { location: `${loc.url}:${loc.lineNumber}` } : {}) });
    });
    page.on('pageerror', (err: Error) => add({ type: 'error', text: err.message }));
    // A dialog waits for handle_dialog (Playwright would dismiss it without a listener); leaving a page never waits for an answer.
    page.on('dialog', (dialog: Dialog) => {
      if (dialog.type() === 'beforeunload') void dialog.accept().catch(() => undefined);
      else this.dialogs.set(page, dialog);
    });
    // The tab moved on: Chrome closed the old document's dialog itself, and the console starts over for the new document — including a
    // reload of the same URL. Playwright reports a page's own route changes (pushState) as `framenavigated` too, and those deliver no
    // `domcontentloaded`, so what the live document logged survives them: the messages before the commit go only once the new page loads.
    let cutAt: number | undefined;
    page.on('framenavigated', (frame: Frame) => {
      if (frame !== page.mainFrame()) return;
      this.dialogs.delete(page);
      cutAt = log.length;
    });
    page.on('domcontentloaded', () => {
      if (cutAt === undefined) return;
      log.splice(0, cutAt);
      cutAt = undefined;
    });
    page.on('popup', (popup: Page) => {
      this.track(popup);
      if (this.released) return;
      this.current = popup;
      this.host.changed();
    });
    page.on('close', () => {
      this.pages = this.pages.filter((p) => p !== page);
      if (this.current === page) this.current = this.pages[this.pages.length - 1];
      this.host.changed();
    });
    this.host.changed();
  }
}
