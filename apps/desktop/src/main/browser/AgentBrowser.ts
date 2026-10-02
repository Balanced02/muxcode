// The agent browser's Chrome instances (ARCHITECTURE §5.19, §5.19a, TF 5.14). One Chrome per profile, started with MuxCode's own flags
// (chrome.ts agentChromeArgs) over the DevTools pipe through playwright-core and shared by every session that uses the profile. A session
// only sees and acts on the tabs it opened, and the popups those opened. Signing in opens the same profile without the pipe, so sites see
// a normal browser; that Chrome keeps running on macOS after its last window closes, so MuxCode ends it (stop) when the user is done.
// The agent Chrome exits when MuxCode quits (the pipe closes).
//
// The in-app browser (§5.19a): while a session's Browser tab or dock is on screen (watch), a Viewer drives its tabs for the owner — the
// frames, their input, tabs and navigation, and the prompts a screencast cannot show. B9's per-session activity (how many tabs, whether a
// browser tool runs, whether a page waits for the owner) is pushed whether or not anything watches.

import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { BrowserContext, Dialog, Page } from 'playwright-core';
import {
  BROWSER_ADDRESS_REFUSED, BROWSER_NO_PROFILE, BROWSER_TAB_CLOSED, browserAddressTarget, idleActivity, siteOf,
  type BrowserActivity, type BrowserClipboardAction, type BrowserInputEvent, type BrowserNavAction, type BrowserProfileState,
  type BrowserProfileStatus, type BrowserPromptAnswer, type BrowserSurfaceSize, type BrowserTab, type BrowserView, type ChromeInstall,
} from '@shared/browser';
import type { BrowserProfiles } from './BrowserProfiles';
import { BrowserSession, type SessionChange } from './BrowserSession';
import { agentChromeArgs, profileInUse, signInChromeArgs } from './chrome';
import { runClipboard, type ClipboardAccess } from './clipboard';
import { cachedIconFetcher, type IconFetchOptions } from './favicons';
import type { CdpLike } from './TabDriver';
import { newViewerState, Viewer, type ViewerState } from './Viewer';

export { BrowserSession } from './BrowserSession';
export type { ConsoleEntry, TabInfo } from './BrowserSession';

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
  // ---- the in-app browser (§5.19a) ----
  /** The session's profile (services: the conversation's browserProfileId, when that profile exists). Default: the profile it last used. */
  profileFor?: (conversationId: string) => string | undefined;
  /** The Mac's clipboard (services: Electron's). Default: an empty one that keeps nothing. */
  clipboard?: ClipboardAccess;
  /** MuxCode's open panel for a page's file chooser (services: Electron's dialog). Default: cancelled. */
  pickFiles?: (o: { multiple: boolean; conversationId: string }) => Promise<string[] | null>;
  /** A tab icon as a data: URL (default: favicons.ts, fetched without cookies; `allowLocal` only for a page on the local network). */
  fetchIcon?: (url: string, o?: IconFetchOptions) => Promise<string | undefined>;
  /** The Mac's display scale, for a headless Chrome's --force-device-scale-factor (services: Electron's screen). Default 1. */
  deviceScale?: () => number;
  /** Test seam: the DevTools session a tab's driver uses (default context.newCDPSession(page)). */
  openCdp?: (context: BrowserContext, page: Page) => Promise<CdpLike>;
  /** Test seam: a live Playwright page for a crashed tab that is back (default BrowserSession.ts reattachPage). */
  reattach?: (page: Page) => Promise<Page>;
  /** Default Date.now. */
  now?: () => number;
}

/** How long a sign-in Chrome gets to quit after SIGTERM (it saves its cookies) before it is killed. */
const SIGN_IN_QUIT_MS = 10_000;
const REMOVING = 'This browser profile is being deleted.';
/** How long a view's loading / title churn and B9's activity are coalesced before they go out. */
const EMIT_COALESCE_MS = 50;
/** The longest a watch waits for the previous watch of its conversation to let go of the tabs (unwatch). */
const UNWATCH_WAIT_MS = 2_000;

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

function defaultSpawnSignIn(executablePath: string, args: string[], env: Record<string, string>): ChildProcess {
  const child = spawn(executablePath, args, { env, stdio: 'ignore', detached: true });
  child.unref();
  return child;
}

interface Instance {
  context?: BrowserContext;
  starting?: Promise<BrowserContext>;
  error?: string;
  headless?: boolean;
  /** The --force-device-scale-factor this Chrome was launched with (headless only; read once per launch, TF 5.14). */
  deviceScale?: number;
}

const sameActivity = (a: BrowserActivity, b: BrowserActivity): boolean =>
  a.tabs === b.tabs && a.agentActive === b.agentActive && a.agentTool === b.agentTool && a.agentUrl === b.agentUrl && a.waiting === b.waiting;
const isIdle = (a: BrowserActivity): boolean => a.tabs === 0 && !a.agentActive && !a.waiting;

// Emits 'status' (BrowserProfileStatus), 'view' (BrowserView), 'frame' (BrowserFrame), 'cursor' {conversationId, tabId, cursor},
// 'favicon' {conversationId, tabId, favicon?} and 'activity' (BrowserActivity).
export class AgentBrowser extends EventEmitter {
  private readonly instances = new Map<string, Instance>();
  private readonly sessions = new Map<string, BrowserSession>();
  private readonly signIns = new Map<string, ChildProcess>();
  /** Profiles whose sign-in Chrome is being quit: signing in again waits for it, so no untracked Chrome is handed the folder. */
  private readonly quitting = new Map<string, Promise<void>>();
  /** Profiles whose window the owner has minimised (§5.19). Not persisted: a Chrome that starts again starts showing. */
  private readonly hidden = new Set<string>();
  private readonly removing = new Set<string>();
  /** Per conversation, whether or not it is watched: the surfaces' sizes, follow, the viewed tab, the frame sequence (§5.19a). */
  private readonly viewerStates = new Map<string, ViewerState>();
  /** The watched conversations' viewers. */
  private readonly viewers = new Map<string, Viewer>();
  /** Viewers still letting go of their tabs (unwatch): a new watch of the conversation waits for them. */
  private readonly disposing = new Map<string, Promise<void>>();
  /** Per conversation, how many unwatches there have been: a watch that waited for one and was unwatched again meanwhile starts nothing. */
  private readonly unwatches = new Map<string, number>();
  private readonly viewTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly activityTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly lastActivity = new Map<string, BrowserActivity>();
  /** The profile each watched conversation's view last showed (conversationChanged acts only when it moves). */
  private readonly viewedProfiles = new Map<string, string | undefined>();
  /** Profiles whose last status said a browser tool runs (status.agentActive): a change of it is sent. */
  private readonly busyProfiles = new Set<string>();
  private readonly fetchIcon: (url: string, o?: IconFetchOptions) => Promise<string | undefined>;
  private readonly now: () => number;
  private disposed = false;

  constructor(private readonly o: AgentBrowserOptions) {
    super();
    this.now = o.now ?? Date.now;
    this.fetchIcon = o.fetchIcon ?? cachedIconFetcher();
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
    // Only a running Chrome launched with a window has one to report on; anything else has nothing to show or hide. The launch's own mode,
    // not the stored setting: a Show window change made while a browser tool ran applies at Chrome's next start (handlers updateProfile).
    const hasWindow = state === 'running' && inst?.headless === false;
    return {
      profileId, state, tabs,
      ...(hasWindow ? { windowVisible: !this.hidden.has(profileId) } : {}),
      ...(state === 'running' && this.agentActiveOn(profileId) ? { agentActive: true } : {}),
      ...(state === 'error' && inst?.error ? { error: inst.error } : {}),
    };
  }

  /** Whether a browser tool runs now for any session on the profile: stopping its Chrome would cut that tool off. */
  agentActiveOn(profileId: string): boolean {
    for (const s of this.sessions.values()) if (s.profileId === profileId && s.agentActive > 0) return true;
    return false;
  }

  /**
   * How the profile's agent Chrome, running or starting, was launched: true with a window, false headless. Undefined when none runs (or
   * its launch has not got as far as choosing). A Show window change that matches it has nothing to restart (handlers updateProfile).
   */
  launchedWithWindow(profileId: string): boolean | undefined {
    const inst = this.instances.get(profileId);
    if (!inst || (!inst.context && !inst.starting) || inst.headless === undefined) return undefined;
    return !inst.headless;
  }

  statuses(): BrowserProfileStatus[] {
    return this.o.profiles.list().map((p) => this.status(p.id));
  }

  /** The conversation's browser on `profileId` (a session moved to another profile starts over with no tabs). */
  session(conversationId: string, profileId: string): BrowserSession {
    const existing = this.sessions.get(conversationId);
    if (existing?.profileId === profileId) return existing;
    if (existing) void existing.close();
    const s: BrowserSession = new BrowserSession(conversationId, profileId, {
      context: () => this.contextFor(profileId),
      changed: (kind, page) => this.sessionChanged(s, kind, page),
      replaced: (old, fresh) => {
        if (this.sessions.get(conversationId) === s) this.viewers.get(conversationId)?.replacePage(old, fresh);
      },
      ...(this.o.reattach ? { reattach: this.o.reattach } : {}),
      prepareTab: async (page, targetId) => {
        if (this.sessions.get(conversationId) === s) await this.viewers.get(conversationId)?.ensureDriver(page, targetId);
      },
      viewedTabId: () => (this.viewers.has(conversationId) ? this.viewerStates.get(conversationId)?.viewedTabId : undefined),
      viewTab: (page) => {
        const id = s.tabIdOf(page);
        if (!id || this.sessions.get(conversationId) !== s) return;
        const st = this.stateOf(conversationId);
        st.viewedTabId = id;
        st.follow = false;
        void this.viewers.get(conversationId)?.syncDrivers().then(() => this.refreshViewer(conversationId, true));
      },
      dialogOpened: (page) => this.viewers.get(conversationId)?.driverFor(page)?.clearQueue(),
      dialogClosed: (page) => this.viewers.get(conversationId)?.driverFor(page)?.releaseAll(),
      screenshotIdle: async (page) => {
        if (this.sessions.get(conversationId) === s) await this.viewers.get(conversationId)?.driverFor(page)?.captureIdle();
      },
    }, this.now);
    this.sessions.set(conversationId, s);
    // A tool still running on the replaced session no longer counts for its profile: its status says so if that made the profile idle.
    if (existing) this.noteAgentActive(existing.profileId);
    return s;
  }

  private sessionChanged(s: BrowserSession, kind: SessionChange, _page?: Page): void {
    const id = s.conversationId;
    if (this.sessions.get(id) !== s) return;   // a session replaced by another profile's
    if (kind === 'tabs') this.emitStatus(s.profileId);
    else if (kind === 'state') this.noteAgentActive(s.profileId);
    this.scheduleActivity(id);
    const viewer = this.viewers.get(id);
    if (!viewer) return;
    if (kind === 'tabs') void viewer.syncDrivers().then(() => this.refreshViewer(id, true));
    else this.refreshViewer(id, false);
  }

  /** Re-picks the viewed tab (the cast follows it) and announces the view: at once when the viewed tab moved. */
  private refreshViewer(conversationId: string, now: boolean): void {
    const viewer = this.viewers.get(conversationId);
    if (!viewer) return;
    const before = this.viewerStates.get(conversationId)?.viewedTabId;
    viewer.refreshViewed();
    this.scheduleView(conversationId, now || this.viewerStates.get(conversationId)?.viewedTabId !== before);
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
      // A headless Chrome renders at the Mac's display scale, so the in-app browser's frames are 1:1 on a Retina panel: an emulated scale
      // never reaches the screencast (TF 5.14 [E]). Read once per launch.
      const deviceScale = headless ? Math.min(2, Math.max(1, Math.round(this.o.deviceScale?.() ?? 1))) : undefined;
      current.headless = headless;
      current.deviceScale = deviceScale;
      const context = await (this.o.launch ?? defaultLaunch)({
        executablePath: chrome.executablePath, profileDir: dir, headless, env: this.o.env(),
        args: agentChromeArgs(dir, { headless, mockKeychain: this.o.mockKeychain, deviceScale, version: chrome.version }),
      });
      context.on('close', () => {
        if (current.context === context) current.context = undefined;
        for (const s of this.sessions.values()) if (s.profileId === profileId) s.forgetAll();
        void this.dropViewersOn(profileId);
        this.emitStatus(profileId);
      });
      // With no listener Playwright answers every dialog itself, even in a tab the user opened in the window. A session's tab waits for its
      // answer (its own listener: handle_dialog, or the owner in MuxCode); any other tab's dialog stays up for the user, or, with no window
      // to answer it in, gets Playwright's usual answer (leaving a page goes ahead, anything else is dismissed).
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
        // Not awaited: detaching waits for a JS dialog on that tab to close (TabDriver ATTACH_WAIT_MS); the window is already done.
        void cdp.detach().catch(() => undefined);
      }
    }
    this.emitStatus(profileId);
  }

  // ---- the in-app browser (§5.19a) ----------------------------------------------------------------------------------------------------

  private stateOf(conversationId: string): ViewerState {
    let st = this.viewerStates.get(conversationId);
    if (!st) this.viewerStates.set(conversationId, (st = newViewerState()));
    return st;
  }

  private profileFor(conversationId: string): string | undefined {
    const id = this.o.profileFor ? this.o.profileFor(conversationId) : this.sessions.get(conversationId)?.profileId;
    return id && this.o.profiles.get(id) ? id : undefined;
  }

  /** The conversation's session, when it is on the conversation's profile. */
  private liveSession(conversationId: string): BrowserSession | undefined {
    const s = this.sessions.get(conversationId);
    const profileId = this.profileFor(conversationId);
    return s && (!profileId || s.profileId === profileId) ? s : undefined;
  }

  /**
   * Starts showing a session's browser: a driver on every tab, the stored sizes applied, the viewed tab cast. Repeating it re-primes a
   * frame (a second surface must not stare at nothing until the page next paints).
   */
  async watch(conversationId: string): Promise<BrowserView> {
    if (this.disposed) throw new Error('MuxCode is quitting');
    // A watch right after an unwatch (the panel closed and opened again) waits until the old viewer's drivers have cleared their sizes
    // and detached: its clear, landing after this watch's set, would reset every tab to Chrome's own size (any clear resets the page,
    // TF 5.14 [E]) while the new viewer believes its size is applied.
    const leaving = this.disposing.get(conversationId);
    if (leaving) {
      const asOf = this.unwatches.get(conversationId) ?? 0;
      // Bounded: letting go of a tab never waits long for its page (TabDriver DETACH_STEP_MS), and this never waits for more than that.
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([leaving, new Promise<void>((resolve) => { timer = setTimeout(resolve, UNWATCH_WAIT_MS); })]);
      clearTimeout(timer);
      if (this.disposed) throw new Error('MuxCode is quitting');
      // watch, unwatch, then this: the last word was stop (IPC order), so nothing starts.
      if ((this.unwatches.get(conversationId) ?? 0) !== asOf) return this.view(conversationId);
    }
    if (this.disposed) throw new Error('MuxCode is quitting');
    let viewer = this.viewers.get(conversationId);
    if (!viewer) {
      const st = this.stateOf(conversationId);
      st.favicons.clear();   // a new watch sends every tab's icon again
      const created: Viewer = new Viewer({
        conversationId,
        state: st,
        session: () => this.liveSession(conversationId),
        openCdp: (page) => (this.o.openCdp ? this.o.openCdp(page.context(), page) : page.context().newCDPSession(page) as unknown as Promise<CdpLike>),
        frame: (frame) => {
          if (this.viewers.get(conversationId) === created) this.emit('frame', frame);
        },
        cursor: (tabId, cursor) => this.emit('cursor', { conversationId, tabId, cursor }),
        favicon: (tabId, favicon) => this.emit('favicon', { conversationId, tabId, ...(favicon ? { favicon } : {}) }),
        viewChanged: (now) => this.scheduleView(conversationId, now),
        fetchIcon: this.fetchIcon,
        visibleWindow: () => {
          const s = this.liveSession(conversationId);
          return !!s && this.instances.get(s.profileId)?.headless === false;
        },
        now: this.now,
        stats: process.env.MUXCODE_BROWSER_STATS === '1',
      });
      viewer = created;
      this.viewers.set(conversationId, viewer);
    }
    this.viewedProfiles.set(conversationId, this.profileFor(conversationId));
    await viewer.start();
    return this.view(conversationId);
  }

  /**
   * Stops showing: the screencast really stops and every tab goes back to its own size (cleared before detaching, TF 5.14). The surfaces'
   * sizes are forgotten too, unless `keepSurfaces`: a window's unwatch forgets its own surfaces itself (handlers.ts), and a surface of
   * another window that said its size before that window's watch arrived keeps it (§5.10 session windows).
   */
  async unwatch(conversationId: string, o: { keepSurfaces?: boolean } = {}): Promise<void> {
    this.unwatches.set(conversationId, (this.unwatches.get(conversationId) ?? 0) + 1);
    const viewer = this.viewers.get(conversationId);
    this.viewers.delete(conversationId);
    const timer = this.viewTimers.get(conversationId);
    if (timer) clearTimeout(timer);
    this.viewTimers.delete(conversationId);
    if (o.keepSurfaces !== true) this.viewerStates.get(conversationId)?.surfaces.clear();
    this.viewedProfiles.delete(conversationId);
    if (!viewer) {
      await this.disposing.get(conversationId);
      return;
    }
    const done = viewer.dispose();
    this.disposing.set(conversationId, done);
    try {
      await done;
    } finally {
      if (this.disposing.get(conversationId) === done) this.disposing.delete(conversationId);
    }
  }

  /** A surface's size (null: that surface is gone). Kept whether or not the session is watched; the largest decides (D2, D3). */
  setViewport(conversationId: string, surfaceId: string, size: BrowserSurfaceSize | null): void {
    if (!size && !this.viewerStates.has(conversationId)) return;
    const st = this.stateOf(conversationId);
    st.surfaces.delete(surfaceId);   // re-inserted last: a tie goes to the most recent report
    if (size) st.surfaces.set(surfaceId, { width: size.width, height: size.height, zoom: size.zoom, dpr: size.dpr });
    this.viewers.get(conversationId)?.sizesChanged();
  }

  /** The owner's input on a tab (SYNCHRONOUS: queued in order, never waiting for Chrome). Dropped for a closed tab or one showing a dialog. */
  input(conversationId: string, tabId: string, ev: BrowserInputEvent): void {
    const session = this.liveSession(conversationId);
    const viewer = this.viewers.get(conversationId);
    const page = session?.pageById(tabId);
    const driver = page ? viewer?.driverFor(page) : undefined;
    if (!session || !viewer || !page || !driver) return;
    if (ev.kind === 'mouse' && ev.type === 'move') {
      viewer.pointerMoved(driver, ev.x, ev.y);
    } else {
      session.markOwnerInput(page);
      this.ownerActed(conversationId, tabId);
    }
    driver.enqueue(ev);
  }

  /** Owner input or a tab action: following stops, and the view is the tab they acted on (C11: never a tab they are not looking at). */
  private ownerActed(conversationId: string, tabId: string): void {
    const st = this.stateOf(conversationId);
    if (!st.follow && st.viewedTabId === tabId) return;
    st.follow = false;
    st.viewedTabId = tabId;
    this.refreshViewer(conversationId, true);
  }

  /** ⌘C / ⌘X / ⌘V (clipboard.ts). Resolves for a stale tab, an empty selection or a page error (logged without content). */
  async clipboard(conversationId: string, tabId: string, action: BrowserClipboardAction): Promise<void> {
    const session = this.liveSession(conversationId);
    const page = session?.pageById(tabId);
    const driver = page ? this.viewers.get(conversationId)?.driverFor(page) : undefined;
    if (!session || !page || !driver || session.dialogEntry(page)) return;
    session.markOwnerInput(page);
    this.ownerActed(conversationId, tabId);
    const clipboard = this.o.clipboard ?? { read: async () => ({ text: '', html: '' }), write: async () => undefined };
    await runClipboard(page, driver, action, clipboard).catch((e: unknown) => {
      console.warn(`[muxcode] browser ${action} failed (${e instanceof Error ? e.name : 'error'})`);
    });
  }

  /** The owner's address bar and toolbar. Resolves once sent (loading shows in the view); a network error shows Chrome's error page. */
  async navigate(conversationId: string, tabId: string, action: BrowserNavAction): Promise<void> {
    const session = this.liveSession(conversationId);
    const page = session?.pageById(tabId);
    if (!session || !page) throw new Error(BROWSER_TAB_CLOSED);
    const target = action.kind === 'url' ? browserAddressTarget(action.input) : undefined;
    if (action.kind === 'url' && !target) throw new Error(BROWSER_ADDRESS_REFUSED);
    const driver = this.viewers.get(conversationId)?.driverFor(page);
    this.ownerActed(conversationId, tabId);
    switch (action.kind) {
      case 'url':
        session.ownerNavigated(page, target!.url);
        if (driver) driver.navigate(target!.url);
        else void page.goto(target!.url, { waitUntil: 'commit' }).catch(() => undefined);
        break;
      case 'back':
      case 'forward':
        session.markOwnerNav(page);
        if (driver) await driver.history(action.kind);
        else void (action.kind === 'back' ? page.goBack({ waitUntil: 'commit' }) : page.goForward({ waitUntil: 'commit' })).catch(() => undefined);
        break;
      case 'reload':
        session.markOwnerNav(page);
        if (driver) driver.reload(action.hard === true);
        else void page.reload({ waitUntil: 'commit' }).catch(() => undefined);
        break;
      case 'stop':
        session.markOwnerNav(page);
        driver?.stopLoading();
        break;
    }
  }

  /**
   * The owner's new tab (B7): the profile's Chrome starts when needed (headless unless Show window), the tab opens in the background,
   * joins the session as the owner's, and is viewed; following stops. With `input`, it goes there without waiting for the load.
   */
  async openUserTab(conversationId: string, input?: string): Promise<BrowserTab> {
    const profileId = this.profileFor(conversationId);
    if (!profileId) throw new Error(BROWSER_NO_PROFILE);
    let url: string | undefined;
    if (input !== undefined && input.trim() !== '') {
      const target = browserAddressTarget(input);
      if (!target) throw new Error(BROWSER_ADDRESS_REFUSED);   // before Chrome starts
      url = target.url;
    }
    const session = this.session(conversationId, profileId);
    const page = await session.openTab({ by: 'user' });
    const tabId = session.tabIdOf(page);
    if (!tabId) throw new Error('Chrome did not open the tab.');
    const st = this.stateOf(conversationId);
    st.viewedTabId = tabId;
    st.follow = false;
    if (url) {
      session.markOwnerNav(page);
      const driver = this.viewers.get(conversationId)?.driverFor(page);
      if (driver) driver.navigate(url);
      else void page.goto(url, { waitUntil: 'commit' }).catch(() => undefined);
    }
    this.refreshViewer(conversationId, true);
    return this.tabOf(session, page) ?? {
      id: tabId, index: session.openPages().indexOf(page), url: page.url(), title: '', loading: !!url, canGoBack: false, canGoForward: false, openedBy: 'user',
    };
  }

  /** The owner closes a tab: its beforeunload runs (a "Leave site?" prompt may follow). An already closed tab resolves. */
  async closeUserTab(conversationId: string, tabId: string): Promise<void> {
    const session = this.liveSession(conversationId);
    if (!session?.pageById(tabId)) return;
    this.stateOf(conversationId).follow = false;
    await session.closeTabById(tabId);
    this.refreshViewer(conversationId, true);
  }

  /** The owner picks the tab the surfaces show (never the agent's current tab). Following stops. */
  selectViewedTab(conversationId: string, tabId: string): BrowserView {
    const session = this.liveSession(conversationId);
    if (!session?.pageById(tabId)) throw new Error(BROWSER_TAB_CLOSED);
    const st = this.stateOf(conversationId);
    st.viewedTabId = tabId;
    st.follow = false;
    this.refreshViewer(conversationId, true);
    return this.view(conversationId);
  }

  /** Follow Claude on: the view jumps to the agent's tab now (the hover hold does not apply to asking) and from then on. */
  setFollow(conversationId: string, follow: boolean): BrowserView {
    const st = this.stateOf(conversationId);
    st.follow = follow;
    if (follow) st.lastOwnerMoveAt = 0;
    this.refreshViewer(conversationId, true);
    return this.view(conversationId);
  }

  /** The owner answers a tab's dialog, file chooser or <select> in MuxCode. A stale id or a kind that does not match is a no-op. */
  async answer(conversationId: string, tabId: string, promptId: string, answer: BrowserPromptAnswer): Promise<void> {
    const session = this.liveSession(conversationId);
    const page = session?.pageById(tabId);
    if (!session || !page) return;
    if (answer.kind === 'dialog') {
      const entry = session.dialogEntry(page);
      if (!entry || entry.id !== promptId) return;
      session.clearDialog(page, answer.accept);
      try {
        // A prompt accepted without text keeps its default, as OK on the page's own prompt would.
        if (answer.accept) await entry.dialog.accept(entry.dialog.type() === 'prompt' ? answer.promptText ?? entry.dialog.defaultValue() : undefined);
        else await entry.dialog.dismiss();
      } catch (e) {
        // Chrome closes a dialog by itself when its page goes away; the agent may have answered it first.
        if (!/No dialog is showing|already handled/i.test(e instanceof Error ? e.message : String(e))) throw e;
      }
    } else if (answer.kind === 'files') {
      const entry = session.chooserOf(page);
      if (!entry || entry.id !== promptId || entry.picking) return;
      entry.picking = true;
      try {
        // The owner's own pick, from anywhere on the Mac: the project-folder rule is the agent's (upload_file), not the owner's.
        const paths = answer.pick ? await (this.o.pickFiles ?? (async () => null))({ multiple: entry.chooser.isMultiple(), conversationId }) : null;
        if (paths?.length && !page.isClosed()) await entry.chooser.setFiles(paths).catch(() => undefined);
      } finally {
        session.clearChooser(page);
      }
    } else {
      await this.viewers.get(conversationId)?.driverFor(page)?.answerSelect(promptId, answer.index);
    }
    this.scheduleView(conversationId, true);
  }

  /** B9: every session with tabs, a running tool or a page waiting for the owner. */
  activities(): BrowserActivity[] {
    return [...this.sessions.keys()].map((id) => this.activityOf(id)).filter((a) => !isIdle(a));
  }

  /**
   * The conversation changed (store 'conversation', which fires on every update): when its profile did, a watched view is sent again —
   * "No agent browser" or the new profile's Chrome.
   */
  conversationChanged(conversationId: string): void {
    const viewer = this.viewers.get(conversationId);
    if (!viewer) return;
    const profileId = this.profileFor(conversationId);
    if (this.viewedProfiles.get(conversationId) === profileId) return;
    this.viewedProfiles.set(conversationId, profileId);
    void viewer.syncDrivers().then(() => this.refreshViewer(conversationId, true));
  }

  /** One session's in-app browser as the surfaces show it (§5.19a). */
  view(conversationId: string): BrowserView {
    const profileId = this.profileFor(conversationId);
    const st = this.stateOf(conversationId);
    const session = profileId ? this.liveSession(conversationId) : undefined;
    const viewer = this.viewers.get(conversationId);
    const status = profileId ? this.status(profileId) : undefined;
    const tabs = session ? session.openPages().flatMap((p) => {
      const tab = this.tabOf(session, p);
      return tab ? [tab] : [];
    }) : [];
    const agentPage = session?.currentPage();
    const agentTabId = agentPage ? session!.tabIdOf(agentPage) : undefined;
    const inst = profileId ? this.instances.get(profileId) : undefined;
    const deviceScale = inst?.headless ? inst.deviceScale : viewer?.dpr;
    const profileName = profileId ? this.o.profiles.get(profileId)?.name : undefined;
    const error = status?.state === 'error' ? status.error
      : status?.state === 'signing_in' ? `“${profileName ?? 'This profile'}” is open for signing in. Finish signing in, then click Done signing in.` : undefined;
    const active = (session?.agentActive ?? 0) > 0;
    return {
      conversationId,
      ...(profileId ? { profileId } : {}),
      chrome: status?.state ?? 'stopped',
      ...(error ? { error } : {}),
      tabs,
      ...(st.viewedTabId && tabs.some((t) => t.id === st.viewedTabId) ? { viewedTabId: st.viewedTabId } : {}),
      ...(agentTabId && tabs.some((t) => t.id === agentTabId) ? { agentTabId } : {}),
      agentActive: active,
      ...(active && session?.agentTool ? { agentTool: session.agentTool } : {}),
      follow: st.follow,
      streaming: viewer?.streaming ?? false,
      ...(viewer?.applied ? { viewport: { ...viewer.applied } } : {}),
      ...(deviceScale ? { deviceScale } : {}),
    };
  }

  private tabOf(session: BrowserSession, page: Page): BrowserTab | undefined {
    const id = session.tabIdOf(page);
    if (!id || page.isClosed()) return undefined;
    const driver = this.viewers.get(session.conversationId)?.driverFor(page);
    const prompt = session.promptOf(page) ?? driver?.select?.prompt;
    return {
      id,
      index: session.openPages().indexOf(page),
      url: driver?.url ?? page.url(),
      title: driver?.title ?? '',
      loading: driver?.loading ?? false,
      canGoBack: driver?.canGoBack ?? false,
      canGoForward: driver?.canGoForward ?? false,
      openedBy: session.openedByOf(page),
      ...(prompt ? { prompt } : {}),
      ...(driver?.security ? { security: driver.security } : {}),
      ...(session.crashedOf(page) ? { crashed: true } : {}),
      ...(driver?.background ? { background: true } : {}),
    };
  }

  /** The viewer's own changes go out at once; loading and title churn and the agent's begin / end are coalesced (50 ms, trailing). */
  private scheduleView(conversationId: string, now: boolean): void {
    if (!this.viewers.has(conversationId) || this.disposed) return;
    const pending = this.viewTimers.get(conversationId);
    if (now) {
      if (pending) clearTimeout(pending);
      this.viewTimers.delete(conversationId);
      this.emit('view', this.view(conversationId));
      return;
    }
    if (pending) return;
    this.viewTimers.set(conversationId, setTimeout(() => {
      this.viewTimers.delete(conversationId);
      if (this.viewers.has(conversationId) && !this.disposed) this.emit('view', this.view(conversationId));
    }, EMIT_COALESCE_MS));
  }

  // ---- B9 activity -------------------------------------------------------------------------------------------------------------------

  private activityOf(conversationId: string): BrowserActivity {
    const s = this.sessions.get(conversationId);
    if (!s) return idleActivity(conversationId);
    const url = s.currentPage()?.url();
    const active = s.agentActive > 0;
    return {
      conversationId,
      tabs: s.tabCount(),
      agentActive: active,
      ...(active && s.agentTool ? { agentTool: s.agentTool } : {}),
      ...(url && siteOf(url) ? { agentUrl: url } : {}),
      waiting: s.ownerPromptWaiting(),
    };
  }

  /** Pushed when it changes (50 ms trailing, compared with the last one sent), watched or not: it costs nothing while unchanged. */
  private scheduleActivity(conversationId: string): void {
    if (this.disposed || this.activityTimers.has(conversationId)) return;
    this.activityTimers.set(conversationId, setTimeout(() => {
      this.activityTimers.delete(conversationId);
      this.flushActivity(conversationId);
    }, EMIT_COALESCE_MS));
  }

  private flushActivity(conversationId: string): void {
    if (this.disposed) return;
    const next = this.activityOf(conversationId);
    const last = this.lastActivity.get(conversationId) ?? idleActivity(conversationId);
    if (sameActivity(next, last)) return;
    if (isIdle(next)) this.lastActivity.delete(conversationId);
    else this.lastActivity.set(conversationId, next);
    this.emit('activity', next);
  }

  // ---- lifecycle -----------------------------------------------------------------------------------------------------------------------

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
    await this.dropViewersOn(profileId);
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

  /**
   * The conversation's tabs close (archive, removal, a profile change). A viewer still on screen stays (its surfaces keep watching and say
   * there is no page); follow and the viewed tab start over, and B9 says idle.
   */
  async releaseConversation(conversationId: string): Promise<void> {
    await this.viewers.get(conversationId)?.detachAll();   // each tab's size cleared before its pages close
    const st = this.viewerStates.get(conversationId);
    if (st) {
      st.follow = true;
      st.viewedTabId = undefined;
      st.viewedIndex = 0;
      st.favicons.clear();
    }
    const s = this.sessions.get(conversationId);
    if (s) {
      this.sessions.delete(conversationId);
      await s.close();
      this.emitStatus(s.profileId);
    }
    this.scheduleView(conversationId, true);
    const timer = this.activityTimers.get(conversationId);
    if (timer) clearTimeout(timer);
    this.activityTimers.delete(conversationId);
    if (this.lastActivity.delete(conversationId) && !this.disposed) this.emit('activity', idleActivity(conversationId));
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const t of [...this.viewTimers.values(), ...this.activityTimers.values()]) clearTimeout(t);
    this.viewTimers.clear();
    this.activityTimers.clear();
    await Promise.all([...this.viewers.keys()].map((id) => this.unwatch(id)));
    for (const child of this.signIns.values()) child.removeAllListeners();
    this.signIns.clear();
    await Promise.all([...this.instances.keys()].map((id) => this.stop(id)));
  }

  /** A tool began or ended on the profile: its status says so when that turns the profile busy or idle (status.agentActive). */
  private noteAgentActive(profileId: string): void {
    const busy = this.agentActiveOn(profileId);
    if (busy === this.busyProfiles.has(profileId)) return;
    if (busy) this.busyProfiles.add(profileId);
    else this.busyProfiles.delete(profileId);
    if (!this.disposed) this.emit('status', this.status(profileId));
  }

  private emitStatus(profileId: string): void {
    if (this.disposed) return;
    // Every status sent says whether a tool runs, so it is what noteAgentActive compares with next: a session released or replaced while
    // its tool ran (its agentEnd is then ignored) must not leave the profile marked busy and swallow the next busy turn's event.
    if (this.agentActiveOn(profileId)) this.busyProfiles.add(profileId);
    else this.busyProfiles.delete(profileId);
    this.emit('status', this.status(profileId));
    // A watched session on this profile shows its Chrome's state (starting, running, stopped, signing in, an error).
    for (const id of this.viewers.keys()) if (this.profileFor(id) === profileId) this.scheduleView(id, true);
  }

  /** A Chrome that stopped takes every viewer's tabs with it: the surfaces say so rather than freezing on a still. */
  private async dropViewersOn(profileId: string): Promise<void> {
    for (const [conversationId, viewer] of this.viewers) {
      if (this.sessions.get(conversationId)?.profileId !== profileId) continue;
      await viewer.dropAll();
      const st = this.stateOf(conversationId);
      st.viewedTabId = undefined;
      st.follow = true;
      this.scheduleView(conversationId, true);
    }
    for (const s of this.sessions.values()) if (s.profileId === profileId) this.scheduleActivity(s.conversationId);
  }
}
