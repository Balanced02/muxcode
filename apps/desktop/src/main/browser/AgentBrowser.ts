// The agent browser's Chrome instances (ARCHITECTURE §5.19, TF 5.14). One Chrome per profile, started with MuxCode's own flags
// (chrome.ts agentChromeArgs) over the DevTools pipe through playwright-core and shared by every session that uses the profile. A session
// only sees and acts on the tabs it opened, and the popups those opened. Signing in opens the same profile without the pipe, so sites see
// a normal browser; that Chrome keeps running on macOS after its last window closes, so MuxCode ends it (stop) when the user is done.
// The agent Chrome exits when MuxCode quits (the pipe closes).

import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { BrowserContext, ConsoleMessage, Dialog, Frame, Page } from 'playwright-core';
import { siteOf, type BrowserFrame, type BrowserProfileState, type BrowserProfileStatus, type BrowserView, type ChromeInstall } from '@shared/browser';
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
  // Asked on a BROWSER-level session, not a page's: `--no-startup-window` means there is no page yet, and making one to carry this
  // question is exactly what used to pull Chrome in front of the owner (§5.19).
  const browser = context.browser();
  if (browser) {
    const cdp = await browser.newBrowserCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' }).catch(() => undefined);
    await cdp.detach().catch(() => undefined);
  }
  return context;
}

/**
 * The pixel size of a JPEG, read from its SOF segment. The screencast reports the page's VIEWPORT, which is not the size of the image it
 * sent (a 1280×813 viewport inside a 1000×1000 box comes back as 1000×635), and the panel needs the image's own size to draw it.
 */
function jpegSize(buf: Buffer): { width: number; height: number } | undefined {
  for (let i = 2; i + 9 < buf.length;) {
    if (buf[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = buf[i + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
    }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return undefined;
}

/** How long Chrome gets to hand back the tab `Target.createTarget` just made before `open_tab` gives up. */
const TAB_OPEN_MS = 15_000;

/**
 * The CDP target id behind a Playwright page, so a tab made by raw CDP can be matched to the `Page` Playwright hands back.
 *
 * A marker in the tab's start URL would be simpler and is wrong: a start URL carrying a fragment makes Chrome attach a second frame, and
 * every `aria-ref` in the agent's snapshots then gains an `f1` prefix (measured on Chrome 153 — `about:blank` gives `e2`, `about:blank#x`
 * gives `f1e2`).
 */
async function targetIdOf(context: BrowserContext, page: Page): Promise<string | undefined> {
  const cdp = await context.newCDPSession(page).catch(() => undefined);
  if (!cdp) return undefined;
  try {
    return (await cdp.send('Target.getTargetInfo')).targetInfo.targetId;
  } catch {
    return undefined;
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

/**
 * A new tab that does not bring Chrome forward.
 *
 * `context.newPage()` reaches CDP `Target.createTarget` without its `background` flag, so Chrome shows the new tab — and macOS activates
 * Chrome to show it. That was the second of the two moments MuxCode took the owner's focus; the first is the launch, which
 * `--no-startup-window` removes (chrome.ts). The flag is only on the raw command, so the tab is made there and matched back by target id.
 *
 * "Whichever page is new" would not do: one Chrome is shared by every session using the profile (§5.19), so a site opening a popup in the
 * same moment would be taken for this tab. The listener goes on before the command because the page event can land first — and for the
 * same reason the pages already seen are re-checked once the id is known.
 */
async function openBackgroundPage(context: BrowserContext): Promise<Page> {
  const browser = context.browser();
  if (!browser) return context.newPage();   // no browser-level session to ask: a tab that takes the focus beats no tab at all
  const cdp = await browser.newBrowserCDPSession();
  const seen: Page[] = [];
  let wanted: string | undefined;
  let found: ((page: Page) => void) | undefined;
  const check = async (page: Page): Promise<void> => {
    if (wanted !== undefined && (await targetIdOf(context, page)) === wanted) found?.(page);
  };
  const onPage = (page: Page): void => {
    seen.push(page);
    void check(page);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  context.on('page', onPage);
  try {
    const arrived = new Promise<Page>((resolve, reject) => {
      found = resolve;
      timer = setTimeout(() => reject(new Error('Chrome did not open the tab.')), TAB_OPEN_MS);
    });
    wanted = (await cdp.send('Target.createTarget', { url: 'about:blank', background: true })).targetId;
    for (const page of seen) void check(page);
    return await arrived;
  } finally {
    if (timer) clearTimeout(timer);
    context.off('page', onPage);
    await cdp.detach().catch(() => undefined);
  }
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

/** One mirrored session (§5.19a): the page being cast, and when its last frame went out. */
interface Watch {
  page?: Page;
  stop?: () => Promise<void>;
  lastFrameAt: number;
  view?: BrowserView;
}

/**
 * The mirror's ceiling. Chrome offers frames as fast as the page paints — 55 fps measured on a moving page — and a browser being watched
 * out of the corner of an eye does not need them. Frames above this are dropped in the callback rather than throttled at the CDP end,
 * because what costs is the trip to the renderer, not the encode.
 */
const MIRROR_FPS = 15;
const MIRROR_MIN_GAP_MS = Math.floor(1000 / MIRROR_FPS);
/**
 * A maximum box, not a size: Chrome preserves the page's aspect inside it (a 1280×813 viewport comes back as 1000×635), so the panel can
 * draw the frame without knowing anything about the viewport. ~6 KB a frame at this quality.
 */
const MIRROR_BOX = { width: 1000, height: 1000 };
const MIRROR_QUALITY = 55;

export class AgentBrowser extends EventEmitter {   // emits 'status' (BrowserProfileStatus), 'view' (BrowserView), 'frame' (BrowserFrame)
  private readonly instances = new Map<string, Instance>();
  private readonly sessions = new Map<string, BrowserSession>();
  private readonly signIns = new Map<string, ChildProcess>();
  /** Profiles whose sign-in Chrome is being quit: signing in again waits for it, so no untracked Chrome is handed the folder. */
  private readonly quitting = new Map<string, Promise<void>>();
  /** Profiles whose window the owner has minimised (§5.19). Not persisted: a Chrome that starts again starts showing. */
  private readonly hidden = new Set<string>();
  /** Conversations whose browser is mirrored into the Browser panel (§5.19a), by conversation id. */
  private readonly watches = new Map<string, Watch>();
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
    // Only a running, non-headless Chrome has a window to report on; anything else has nothing to show or hide.
    const hasWindow = state === 'running' && this.o.profiles.get(profileId)?.showWindow !== false;
    return {
      profileId, state, tabs,
      ...(hasWindow ? { windowVisible: !this.hidden.has(profileId) } : {}),
      ...(state === 'error' && inst?.error ? { error: inst.error } : {}),
    };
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
      changed: () => {
        this.emitStatus(profileId);
        // A tab opened, closed, was selected or navigated: the mirror follows whatever is current now (§5.19a).
        if (this.watches.has(conversationId)) void this.refreshWatch(conversationId).catch(() => undefined);
      },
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
        this.dropWatchesOn(profileId);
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

  /**
   * Minimises or restores the profile's Chrome window (§5.19). `Browser.setWindowBounds` alone does it: no Apple Events entitlement, no
   * consent prompt, and no AppleScript that would have to name a bundle id the owner's own Chrome shares.
   *
   * A minimised Chrome keeps serving every tool — measured on Chrome 153, a screenshot of a minimised window takes ~40 ms and returns the
   * same bytes as a restored one — so hiding the window never costs the agent anything. Restoring deliberately does not activate Chrome:
   * the owner asked to see the window, not to be taken out of what they were doing.
   *
   * A stopped or headless profile has no window, and this is a no-op rather than an error: the UI offers it from a status that may be one
   * event out of date.
   */
  async setWindowVisible(profileId: string, visible: boolean): Promise<void> {
    if (visible) this.hidden.delete(profileId);
    else this.hidden.add(profileId);
    const context = this.instances.get(profileId)?.context;
    const page = context?.pages().find((p) => !p.isClosed());
    if (!page) {
      this.emitStatus(profileId);
      return;
    }
    const cdp = await context!.newCDPSession(page).catch(() => undefined);
    if (cdp) {
      try {
        const { windowId } = await cdp.send('Browser.getWindowForTarget');
        await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: visible ? 'normal' : 'minimized' } });
      } catch {
        // A window that went away between the status and the click: the flag still stands for the next one.
      } finally {
        await cdp.detach().catch(() => undefined);
      }
    }
    this.emitStatus(profileId);
  }

  /**
   * Starts mirroring a session's current tab into the Browser panel (§5.19a), and keeps mirroring whatever becomes current.
   *
   * Repeating it on the same page is a no-op rather than an error: playwright's screencast refuses a second `start()` on one page, and
   * the panel may ask again after a re-render.
   */
  async watch(conversationId: string): Promise<BrowserView> {
    if (this.disposed) throw new Error('MuxCode is quitting');
    if (!this.watches.has(conversationId)) this.watches.set(conversationId, { lastFrameAt: 0 });
    await this.refreshWatch(conversationId);
    return this.watches.get(conversationId)?.view ?? { conversationId, streaming: false, tabs: 0 };
  }

  /** Stops mirroring. The screencast really stops, so a closed panel costs nothing — that is why visibility is a call and not a flag. */
  async unwatch(conversationId: string): Promise<void> {
    const watch = this.watches.get(conversationId);
    this.watches.delete(conversationId);
    await watch?.stop?.().catch(() => undefined);
  }

  /** Attaches the screencast to whatever tab is current, detaching from the last one. Called again whenever the session's tabs change. */
  private async refreshWatch(conversationId: string): Promise<void> {
    const watch = this.watches.get(conversationId);
    if (!watch) return;
    const session = this.sessions.get(conversationId);
    const page = session?.currentPage();
    if (page === watch.page) {
      // Already mirroring this page. Still prime a frame: a second surface (the dock opening while the tab is up, or a re-mount) would
      // otherwise stare at nothing until the page next painted — the screencast has no notion of "send me the current picture".
      if (page) {
        this.emitView(conversationId);
        void this.primeFrame(conversationId, page);
      }
      return;
    }
    const previous = watch.stop;
    watch.page = page;
    watch.stop = undefined;
    await previous?.().catch(() => undefined);
    if (!page || page.isClosed() || !this.watches.has(conversationId)) {
      this.emitView(conversationId);
      return;
    }
    try {
      await page.screencast.start({
        quality: MIRROR_QUALITY,
        size: MIRROR_BOX,
        onFrame: ({ data }) => {
          const live = this.watches.get(conversationId);
          if (!live || live.page !== page) return;
          const now = Date.now();
          if (now - live.lastFrameAt < MIRROR_MIN_GAP_MS) return;   // see MIRROR_FPS: dropped here, not asked for less
          live.lastFrameAt = now;
          const size = jpegSize(data);
          const frame: BrowserFrame = { conversationId, width: size?.width ?? 0, height: size?.height ?? 0, data: new Uint8Array(data) };
          this.emit('frame', frame);
        },
      });
      // The animated pointer that shows where each action lands. Verified not to reach the agent's own `screenshot` (byte-identical
      // with and without), so what the model sees is still the page and nothing of MuxCode's.
      await page.screencast.showActions({ cursor: 'pointer' }).catch(() => undefined);
      // The session only announces itself when its TABS change, so without this the panel's URL would stay on whatever the tab was
      // showing when the mirror attached. `framenavigated` is filtered to the main frame, or an ad iframe would rewrite the address.
      const onNavigated = (frame?: Frame): void => {
        if (frame && frame !== page.mainFrame()) return;
        this.emitView(conversationId);
      };
      page.on('domcontentloaded', () => onNavigated());
      page.on('framenavigated', onNavigated);
      watch.stop = async () => {
        page.off('framenavigated', onNavigated);
        await page.screencast.hideActions().catch(() => undefined);
        await page.screencast.stop().catch(() => undefined);
      };
      // One frame, taken by hand, so the panel has a picture at once. The screencast only emits when the compositor paints, so
      // attaching to a page that has finished loading and is sitting still yields NOTHING until the agent moves it — which for a
      // mirror opened to watch an idle page means a blank rectangle. Its size may differ from the screencast's box; the panel follows
      // whatever arrives.
      void this.primeFrame(conversationId, page);
    } catch {
      // A tab that closed while we were attaching, or a Chrome that went away: the view says it is not streaming and the next tab change
      // tries again.
      watch.page = undefined;
    }
    this.emitView(conversationId);
  }

  /** The first frame of a mirror: a screenshot, because a still page produces no screencast frames to wait for. */
  private async primeFrame(conversationId: string, page: Page): Promise<void> {
    const shot = await page.screenshot({ type: 'jpeg', quality: MIRROR_QUALITY }).catch(() => undefined);
    const live = this.watches.get(conversationId);
    if (!shot || !live || live.page !== page) return;
    const size = jpegSize(shot);
    live.lastFrameAt = Date.now();
    this.emit('frame', { conversationId, width: size?.width ?? 0, height: size?.height ?? 0, data: new Uint8Array(shot) });
  }

  private emitView(conversationId: string): void {
    const watch = this.watches.get(conversationId);
    if (!watch) return;
    const session = this.sessions.get(conversationId);
    const page = watch.page && !watch.page.isClosed() ? watch.page : undefined;
    const view: BrowserView = {
      conversationId,
      streaming: !!page && !!watch.stop,
      tabs: session?.tabCount() ?? 0,
      ...(page ? { url: page.url() } : {}),
      ...(session?.currentTabIndex() !== undefined ? { tabIndex: session.currentTabIndex() } : {}),
    };
    watch.view = view;
    this.emit('view', view);
    // The title is a round trip, so it follows the view rather than holding it up.
    if (page) {
      void page.title().then((title) => {
        const live = this.watches.get(conversationId);
        if (!live || live.view !== view || !title) return;
        live.view = { ...view, title };
        this.emit('view', live.view);
      }).catch(() => undefined);
    }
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
    this.dropWatchesOn(profileId);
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
    await this.unwatch(conversationId);   // its pages are about to close; a screencast on one of them would outlive them
    const s = this.sessions.get(conversationId);
    if (!s) return;
    this.sessions.delete(conversationId);
    await s.close();
    this.emitStatus(s.profileId);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.all([...this.watches.keys()].map((id) => this.unwatch(id)));
    for (const child of this.signIns.values()) child.removeAllListeners();
    this.signIns.clear();
    await Promise.all([...this.instances.keys()].map((id) => this.stop(id)));
  }

  private emitStatus(profileId: string): void {
    if (!this.disposed) this.emit('status', this.status(profileId));
  }

  /** A Chrome that stopped takes every mirror on it with it: the pages are gone, so the panels say so rather than freezing on a still. */
  private dropWatchesOn(profileId: string): void {
    for (const [conversationId, watch] of this.watches) {
      if (this.sessions.get(conversationId)?.profileId !== profileId) continue;
      watch.page = undefined;
      watch.stop = undefined;
      this.emitView(conversationId);
    }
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

  /** Where the current tab sits in `tabs()`'s numbering, for the mirror's tab line (§5.19a). */
  currentTabIndex(): number | undefined {
    const at = this.pages.filter((pg) => !pg.isClosed()).indexOf(this.currentPage() as Page);
    return at < 0 ? undefined : at;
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

  /** A new blank tab, made current. Opened in the background, so the agent working never pulls Chrome in front of the owner (§5.19). */
  async openTab(): Promise<Page> {
    if (this.released) throw new Error(RELEASED);
    const context = await this.host.context();
    if (this.released) throw new Error(RELEASED);
    const page = await openBackgroundPage(context);
    if (this.released) {
      await page.close().catch(() => undefined);
      throw new Error(RELEASED);
    }
    // Current BEFORE track: `track` announces the change, and anything listening (the mirror, §5.19a) asks which tab is current.
    this.current = page;
    this.track(page);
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
    this.host.changed();   // which tab is current is a change like any other: the mirror follows it (§5.19a)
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
