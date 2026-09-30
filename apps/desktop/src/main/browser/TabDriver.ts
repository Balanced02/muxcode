// One tab of the in-app browser while a session is watched (ARCHITECTURE §5.19a, TF 5.14): its own DevTools session, beside Playwright's,
// for what the owner sees and does — the tab's loading / URL / history / title, its layout size, the screencast (or screenshots when a
// visible window stops casting, and the word that Chrome draws nothing of a visible window's background tab), the owner's mouse, wheel,
// keys and IME in order, the probes behind the page's cursor and <select> popups, and the toolbar's navigation.
//
// It never answers a JS dialog (Playwright's Dialog does: BrowserSession), never activates a target or brings a page to front (no focus
// theft, §5.19), and never detaches without clearing the size it set: on Chrome 153 an override outlives the session that set it, while
// on Chrome 154 the detach drops it (TF 5.14 [E]); clearing first leaves the tab at its own size on both.

import { randomUUID } from 'node:crypto';
import {
  BROWSER_CURSORS, BROWSER_MODIFIERS, type BrowserCursor, type BrowserInputEvent, type BrowserPrompt, type BrowserTabSecurity, type BrowserViewport,
} from '@shared/browser';
import { cdpKeyParams, type CdpKeyParams } from './keys';
import {
  CURSOR_PROBE, DEVICE_PIXEL_RATIO, FAVICON_LINKS, FOCUSED_SELECT_PROBE, SELECT_APPLY, SELECT_DESCRIBE, SELECT_PROBE, VISIBILITY_STATE,
} from './pageScripts';
import type { IconLink } from './favicons';

/** The slice of a DevTools session the driver uses (Playwright's CDPSession, or a test double). */
export interface CdpLike {
  send<T = any>(method: string, params?: object): Promise<T>;   // eslint-disable-line @typescript-eslint/no-explicit-any
  on(event: string, listener: (params: any) => void): unknown;   // eslint-disable-line @typescript-eslint/no-explicit-any
  off(event: string, listener: (params: any) => void): unknown;   // eslint-disable-line @typescript-eslint/no-explicit-any
  detach(): Promise<void>;
}

export const FRAME_QUALITY = 80;
/** No frame this long after a cast starts or its size changes: one screenshot, so a still page is never a blank rectangle. */
export const PRIME_AFTER_MS = 200;
/** A visible window: no screencast frame this long after the owner's input → screenshots instead (capture mode). */
export const CAPTURE_MODE_AFTER_MS = 300;
/**
 * A visible window: a cast tab that has sent no CAST frame this long after its cast started (or after Chrome said it went hidden), whose
 * page says it is hidden, and whose window is not minimised, is a background tab Chrome does not draw (TF 5.14 [E], Chrome 153: 0 frames
 * in 1.5 s). Screenshots do not count: the prime's answers even for such a tab, and left the view on one still of it for good (inferred
 * from the live run, TF 5.14 [I]). The view says so (`BrowserTab.background`) rather than keep a frozen frame. Never fixed by activating the tab (§5.19 Focus).
 */
export const BACKGROUND_AFTER_MS = 1_000;
/** How long the page gets to say whether it is hidden (and Chrome which state its window is in); a page that doesn't answer (a dialog holds
 *  it) is not called a background tab. */
const VISIBILITY_PROBE_MS = 300;
/** Input sends pipelined at once (Chrome runs a session's Input.* in order); beyond this, moves collapse into one. */
export const INPUT_IN_FLIGHT_MAX = 8;
/** How long a <select> probe may hold the owner's click before the click goes to the page as it is. */
export const PROBE_TIMEOUT_MS = 50;
/** Capture mode polls back to back this long after the owner's input, then once a second. */
const HOT_MS = 2_000;
const COLD_CAPTURE_MS = 1_000;
const HOT_CAPTURE_GAP_MS = 16;
const WORLD_NAME = 'muxcode-viewer';
const HEAL_PROBE_MS = 300;
/**
 * While a tab shows a JS dialog, most DevTools commands wait for it to close (measured on Chrome 153: Page.enable, Page.getFrameTree,
 * Page.start/stopScreencast, Emulation.set/clearDeviceMetricsOverride, Emulation.setFocusEmulationEnabled, Runtime.*, and even detaching
 * the session; browser-side ones such as Page.getNavigationHistory, Target.getTargetInfo and Input.setInterceptDrags answer at once). Nothing that watching or letting go
 * of a tab awaits may therefore wait for the page for long: the dialog is answered IN the view, and an archive must never wait on a
 * dialog nobody is looking at. The commands still land once the dialog closes (a size set meanwhile applies then).
 */
export const ATTACH_WAIT_MS = 1_000;
export const DETACH_STEP_MS = 500;
/**
 * The cast frames say what the page is laid out at. Still another size than the one set this long after the set was answered means
 * something outside this driver put another size back — measured on Chrome 153 (TF 5.14 [E]): a screenshot of this session overlapping
 * one of Playwright's (an agent's screenshot) restores, when they answer, the size it started with, even over a size set after this
 * session's own screenshot answered. The size is then set again: at most once per this long, and at most REASSERT_MAX times in a row
 * without a frame at the size (a page Chrome will not lay out at it must not be set again for ever).
 */
export const REASSERT_AFTER_MS = 150;
const REASSERT_MAX = 5;
/** A screenshot put off while an agent screenshot of the tab runs is tried again after this long. */
const SHOOTING_RETRY_MS = 50;
/**
 * The cast watchdog. No cast frame this long after the owner's input, or after the tab's main frame committed a new document, while the
 * tab casts: one screenshot shows the page as it is now, and the screencast is started again. Measured on Chrome 153 (TF 5.14 [E]): a
 * screencast (re)started a few ms before a cross-document navigation of a background tab commits sends nothing after the commit, however
 * the page paints, until the next Page.startScreencast. A page the input does not repaint sends nothing either: that costs one screenshot
 * and a restart, whose first frame then says the cast is alive.
 */
export const CAST_WATCHDOG_MS = 250;
/** Watchdog restarts in a row with no cast frame after any of them: beyond this none until a cast frame comes (a tab Chrome won't draw). */
export const CAST_WATCHDOG_MAX = 2;
/**
 * A main-frame commit this soon after the cast was (re)started, with no cast frame since the start, restarts the cast at once (TF 5.14
 * [E]: that start is the one the commit leaves silent; frames flowing before the commit keep flowing after it).
 */
export const CAST_COMMIT_RESTART_MS = 1_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(undefined), ms);
    p.then((v) => {
      clearTimeout(t);
      resolve(v);
    }, () => {
      clearTimeout(t);
      resolve(undefined);
    });
  });
}
const CURSORS: ReadonlySet<string> = new Set(BROWSER_CURSORS);

const sameSize = (a: BrowserViewport | 'own' | undefined, b: BrowserViewport | 'own' | undefined): boolean =>
  a === b || (typeof a === 'object' && typeof b === 'object' && a.width === b.width && a.height === b.height);

/**
 * Chrome's own verdict on the page (Security.visibleSecurityStateChanged, TF 5.14 [E]) as the view carries it. Measured on Chrome 153: a
 * self-signed https page is 'insecure-broken' (its interstitial commits as chrome-error://chromewebdata/ with the https URL as
 * `unreachableUrl`), http://127.0.0.1 is 'neutral' with 'scheme-is-not-cryptographic'. 'unknown' says nothing.
 */
export function tabSecurity(state: unknown): BrowserTabSecurity | undefined {
  switch (state) {
    case 'secure': return 'secure';
    case 'insecure-broken': return 'broken';
    case 'insecure': case 'neutral': return 'insecure';
    default: return undefined;
  }
}

/**
 * The pixel size of a JPEG, read from its SOF segment. The screencast's metadata gives the page area a frame shows, not the size of the
 * image (a boxed frame is smaller), and the surface draws the image at its own size.
 */
export function jpegSize(buf: Buffer): { width: number; height: number } | undefined {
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

export interface RawFrame { data: Buffer; width: number; height: number; viewportWidth: number; viewportHeight: number; captured: boolean }
export type SelectPrompt = Extract<BrowserPrompt, { kind: 'select' }>;
type CdpButton = 'none' | 'left' | 'middle' | 'right' | 'back' | 'forward';
type MouseEvent_ = Extract<BrowserInputEvent, { kind: 'mouse' }>;
type KeyEvent_ = Extract<BrowserInputEvent, { kind: 'key' }>;

export interface TabDriverHost {
  /** Loading, URL, history, title or the <select> prompt changed. */
  state(driver: TabDriver): void;
  /** A frame of this tab (the host decides whether it is the viewed one). */
  frame(driver: TabDriver, frame: RawFrame): void;
  /** A document finished loading (the tab's icon may have changed). */
  loaded(driver: TabDriver): void;
  /** The tab shows a JS dialog: Input.* would stall until it closes, so the owner's input is dropped (TF 5.14). */
  blocked(driver: TabDriver): boolean;
  /** An agent tool works on this tab: capture mode polls fast. */
  hot?(driver: TabDriver): boolean;
  /** The tab's renderer crashed (true), or the tab loaded a page again after it (false): Inspector.targetCrashed / targetReloadedAfterCrash. */
  crashed?(driver: TabDriver, crashed: boolean): void;
  /** Whether the session knows the tab crashed (Playwright's `crash`, which also hears it while no driver is attached). */
  isCrashed?(driver: TabDriver): boolean;
  /** An agent screenshot of this tab runs (BrowserSession.agentScreenshot): the driver takes none of its own meanwhile. */
  shooting?(driver: TabDriver): boolean;
}

export interface TabDriverOptions {
  /** A visible Chrome window (Show window): a hidden tab may stop casting, so owner input watches for that (capture mode). */
  visibleWindow: boolean;
  now?: () => number;
}

/** DOM MouseEvent.buttons bits → the CDP button a move carries while held (TF 5.14 [E]: drag-select needs it; 'none' selects nothing). */
export function buttonFromButtons(buttons: number): CdpButton {
  if (buttons & 1) return 'left';
  if (buttons & 2) return 'right';
  if (buttons & 4) return 'middle';
  if (buttons & 8) return 'back';
  if (buttons & 16) return 'forward';
  return 'none';
}

const BUTTON_BIT: Record<CdpButton, number> = { none: 0, left: 1, right: 2, middle: 4, back: 8, forward: 16 };

/**
 * The first history entry Back may reach. Every tab starts on about:blank (it is made in the background with that URL, §5.19), and a
 * normal browser never goes back to a new tab's blank page: that entry is skipped.
 */
function firstEntry(entries: readonly { url: string }[]): number {
  return entries.length > 1 && entries[0]!.url === 'about:blank' ? 1 : 0;
}

const isContextGone = (e: unknown): boolean =>
  /Cannot find context|context with specified id|Execution context was destroyed|No frame with given id/i.test(e instanceof Error ? e.message : String(e));

/**
 * The address a main frame shows, as Chrome's own address bar does: an error page (a certificate error's interstitial, a failed load)
 * commits as chrome-error://chromewebdata/ with the address that failed as `unreachableUrl` (TF 5.14 [E]).
 */
function pageUrl(frame: { url: string; urlFragment?: string; unreachableUrl?: string }): string {
  return frame.unreachableUrl || frame.url + (frame.urlFragment ?? '');
}

/** Chrome's title for a page without one is its URL without the scheme: the tab strip shows its own fallback instead. */
function realTitle(title: string, url: string): string {
  if (!title || title === 'about:blank') return '';
  const bare = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  return title === url || title === bare || title === bare.replace(/\/$/, '') ? '' : title;
}

export class TabDriver {
  url: string;
  title = '';
  loading = false;
  canGoBack = false;
  canGoForward = false;
  /** An owner's <select> waiting for an answer in MuxCode (its popup never reaches the screencast). */
  select?: { prompt: SelectPrompt; objectId: string };
  /**
   * Frames of this tab that went out (cast or captured), counted. A prime asks whether any went out since it was asked for. It used to
   * compare timestamps, and within one millisecond that went wrong twice. A cast frame dropped as stale, or as the layout before a size
   * landed, was stamped at the same millisecond as the prime it asked for, so it cancelled that prime. And a frame drawn in the same
   * millisecond as a prime was asked for counted as one since.
   */
  private framesOut = 0;
  readonly createdAt: number;
  /** Chrome's verdict on the page it shows (undefined until Chrome says). */
  security?: BrowserTabSecurity;
  /** A visible window's background tab: Chrome casts no frame of it (BACKGROUND_AFTER_MS). Its first cast frame clears it. */
  background = false;

  private readonly now: () => number;
  private mainFrameId?: string;
  /** The size this driver means the tab to be laid out at (undefined: Chrome's own). */
  private override?: BrowserViewport;
  /**
   * The size intent last put on the wire ('own': a clear, or a heal), in the order the intents came. DevTools runs one session's commands
   * in order, so the tab ends at what was issued last: every set, clear and heal goes through `issueSize` / `heal`, and nothing is ever
   * issued after a newer intent. Undefined: nothing issued yet.
   */
  private onWire?: BrowserViewport | 'own';
  /** Bumped by every size intent issued: a heal whose probe answers after a newer one issues nothing (the newer one wins). */
  private sizeEpoch = 0;
  /**
   * The renderer crashed (Inspector.targetCrashed here; isCrashed also asks the session, which hears Playwright's `crash` even before this
   * driver attached) and no page has loaded since. No size is SET meanwhile: measured on Chrome 153, Emulation.setDeviceMetricsOverride sent
   * to a crashed tab takes the whole browser process down (SIGSEGV) — every session's tabs with it — while a clear is harmless. The size
   * meant is issued when a page is back, and the cast started again (recovered).
   */
  private crashed = false;
  private disposed = false;
  private attached?: Promise<void>;

  private casting = false;
  private castBox?: { width: number; height: number };
  private lastCastFrameAt = 0;
  /** When Page.startScreencast last went out, and when any cast frame last arrived (a dropped one too: the cast is alive). */
  private castStartedAt = 0;
  private castHeardAt = 0;
  /** The cast watchdog's timer (CAST_WATCHDOG_MS), and its restarts since the last cast frame. */
  private castWatch?: ReturnType<typeof setTimeout>;
  private castRevivals = 0;
  private primeTimer?: ReturnType<typeof setTimeout>;
  private captureMode: 'hidden' | 'input' | undefined;
  private captureTimer?: ReturnType<typeof setTimeout>;
  private captureInFlight = false;
  /**
   * Resolves when the screenshot in flight answers. Measured on Chrome 153 (TF 5.14 [E]): a Page.captureScreenshot sent while this session
   * has a size set puts that size back when it answers, undoing any size sent meanwhile — so a size change waits for it (issueSize), and
   * so does the clear before a detach.
   */
  private captureDone?: Promise<void>;
  /** When the last size change was sent, and again when it was answered; when a frame last made this driver set its size again. */
  private sizeAnsweredAt = 0;
  private reassertedAt = 0;
  private reasserts = 0;
  private reassertTimer?: ReturnType<typeof setTimeout>;
  /** The page size (CSS px) the last cast frame showed. */
  private lastCast?: { width: number; height: number };
  private inputWatch?: ReturnType<typeof setTimeout>;
  private backgroundTimer?: ReturnType<typeof setTimeout>;
  private hotUntil = 0;

  private worldId?: number;
  private worldPending?: Promise<number>;

  private queue: BrowserInputEvent[] = [];
  private inFlight = 0;
  /** Mouse presses and releases sent and not yet handled by the page: keys wait for them (pump). */
  private pressesInFlight = 0;
  private gated = false;
  private readonly held = new Set<CdpButton>();
  private readonly keysDown = new Map<string, CdpKeyParams>();
  private pos?: { x: number; y: number };
  private swallowUp?: CdpButton;
  private readonly swallowKeyUp = new Set<string>();
  private drag?: unknown;
  private readonly idleWaiters: (() => void)[] = [];

  constructor(
    readonly tabId: string,
    private readonly cdp: CdpLike,
    private readonly host: TabDriverHost,
    initialUrl: string,
    private readonly o: TabDriverOptions,
  ) {
    this.url = initialUrl;
    this.now = o.now ?? Date.now;
    this.createdAt = this.now();
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** The size this driver laid its tab out at (undefined: Chrome's own). */
  get viewport(): BrowserViewport | undefined {
    return this.override;
  }

  /**
   * Starts watching the tab. With a size, the tab is laid out at it before anything else; without one, a heal undoes a size another
   * session left: one still attached, on any Chrome, or one that detached without clearing on Chrome 153, which keeps its override
   * (Chrome 154 drops it with the session, TF 5.14 [E]).
   */
  attach(viewport: BrowserViewport | undefined): Promise<void> {
    this.attached ??= withTimeout((async () => {
      this.cdp.on('Page.frameStartedLoading', this.onStartedLoading);
      this.cdp.on('Page.frameStoppedLoading', this.onStoppedLoading);
      this.cdp.on('Page.frameNavigated', this.onNavigated);
      this.cdp.on('Page.navigatedWithinDocument', this.onWithinDocument);
      this.cdp.on('Page.loadEventFired', this.onLoad);
      this.cdp.on('Page.screencastFrame', this.onScreencastFrame);
      this.cdp.on('Page.screencastVisibilityChanged', this.onVisibility);
      this.cdp.on('Input.dragIntercepted', this.onDragIntercepted);
      this.cdp.on('Security.visibleSecurityStateChanged', this.onSecurity);
      this.cdp.on('Inspector.targetCrashed', this.onCrashed);
      this.cdp.on('Inspector.targetReloadedAfterCrash', this.onReloadedAfterCrash);
      const quiet = <T>(p: Promise<T>) => p.catch(() => undefined);
      this.override = viewport;
      // A tab that crashed before this driver attached (the session heard it): remembered here, since the session's flag may clear before
      // this driver sees the page come back (Playwright reports the reload's navigation too), and the held size and cast restart need it.
      if (this.host.isCrashed?.(this)) this.crashed = true;
      await Promise.all([
        quiet(this.cdp.send('Page.enable')),
        quiet(this.cdp.send<{ frameTree: { frame: { id: string; url: string; urlFragment?: string; unreachableUrl?: string } } }>('Page.getFrameTree').then((t) => {
          this.mainFrameId = t.frameTree.frame.id;
          this.url = pageUrl(t.frameTree.frame);
        })),
        quiet(this.refreshHistory()),
        quiet(this.cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })),
        // MUST: no OS drag ever starts from a page in a visible Chrome; the owner's drags are mirrored with dispatchDragEvent instead.
        quiet(this.cdp.send('Input.setInterceptDrags', { enabled: true })),
        // Chrome's verdict on the connection (enabling it sends the current one): a certificate error keeps an https URL (TF 5.14 [E]).
        quiet(this.cdp.send('Security.enable')),
        // The renderer crashing ("Aw, Snap!") and a reload bringing it back (Inspector.targetCrashed / targetReloadedAfterCrash).
        quiet(this.cdp.send('Inspector.enable')),
        viewport ? this.issueSize() : this.heal(),
        quiet(this.refreshTitle()),
      ]);
    })(), ATTACH_WAIT_MS).then(() => {
      // Whatever happened meanwhile, the size meant is the size issued last (a no-op when it already is).
      if (!this.disposed) void this.issueSize();
    });   // a tab held by a dialog: the rest lands when it closes
    return this.attached;
  }

  /**
   * Undoes a size another session left on the tab. A clear from a session that never set a size does nothing, but a set from this one
   * followed by its clear resets the page (TF 5.14 [E], Chrome 153 and 154 alike). The set is the page's current size, so nothing
   * relayouts when there was nothing to heal. A page held by a dialog does not answer: then there is nothing to do until the next attach.
   *
   * The probe takes a while, and a size may be asked for meanwhile (the surface reports it while the tab is still being attached): that
   * one is issued at once, and the heal then issues nothing. Issued after it, the heal's clear would put the tab back at Chrome's own size
   * while this driver believes the new one applied, and nothing would ever send it again: the page drawn scaled down with bands.
   * The set and the clear go out back to back (Chrome runs them in order), so no intent can land between them either.
   */
  private async heal(): Promise<void> {
    const epoch = ++this.sizeEpoch;
    this.onWire = 'own';
    if (this.isCrashed) {
      // No probe (a crashed page answers nothing) and never a set (it would kill Chrome): a clear is harmless, and all there is to do.
      await this.cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
      return;
    }
    const dims = await withTimeout(this.cdp.send<{ result?: { value?: unknown } }>('Runtime.evaluate', { expression: '[innerWidth, innerHeight]', returnByValue: true }), HEAL_PROBE_MS);
    // A newer size is on the wire already, and it wins; a tab that crashed meanwhile gets no set (it would kill Chrome).
    if (epoch !== this.sizeEpoch || this.disposed || this.isCrashed) return;
    const v = dims?.result?.value;
    const quiet = (p: Promise<unknown>) => p.catch(() => undefined);
    // The page's own world answers (a page can redefine innerWidth): only a plausible window size is ever set.
    const set = Array.isArray(v) && v.length === 2 && v.every((n) => Number.isInteger(n) && n > 0 && n <= 20_000)
      ? quiet(this.cdp.send('Emulation.setDeviceMetricsOverride', { width: v[0], height: v[1], deviceScaleFactor: 0, mobile: false }))
      : undefined;
    await Promise.all([set, quiet(this.cdp.send('Emulation.clearDeviceMetricsOverride'))]);
  }

  // ---- layout size (TF 5.14: width/height only, deviceScaleFactor 0 keeps Chrome's own scale) ------------------------------------

  /** Lays the tab out at `v` (undefined: Chrome's own size). Resolves once Chrome answered (a tab held by a dialog answers when it closes). */
  setViewport(v: BrowserViewport | undefined): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.override = v;
    return this.issueSize();
  }

  /**
   * Issues the size meant, unless it is what was issued last (then nothing: the tab is at it, or will be once Chrome gets there). While a
   * screenshot of this session is in flight it waits for it to answer, which would otherwise put the old size back (captureDone); a newer
   * intent issued meanwhile supersedes it (the epoch), so the last one asked for is still the last one sent.
   */
  private issueSize(): Promise<void> {
    const want = this.override ?? 'own';
    if (this.disposed || (this.onWire !== undefined && sameSize(want, this.onWire))) return Promise.resolve();
    if (want !== 'own' && this.isCrashed) return Promise.resolve();   // held until a page is back (recovered): a set would kill Chrome
    const epoch = ++this.sizeEpoch;
    this.onWire = want;
    const send = (): Promise<void> => {
      if (epoch !== this.sizeEpoch || this.disposed) return Promise.resolve();
      this.sizeAnsweredAt = this.now();   // a frame on its way before this lands is not a size put back (checkLaidOut)
      const sent = want === 'own'
        ? this.cdp.send('Emulation.clearDeviceMetricsOverride')
        : this.cdp.send('Emulation.setDeviceMetricsOverride', { width: want.width, height: want.height, deviceScaleFactor: 0, mobile: false });
      return sent.then(() => {
        this.sizeAnsweredAt = this.now();
      }, () => undefined);
    };
    return this.captureDone ? this.captureDone.then(send) : send();
  }

  // ---- frames -----------------------------------------------------------------------------------------------------------------------

  get isCasting(): boolean {
    return this.casting;
  }

  async startCast(box: { width: number; height: number }): Promise<void> {
    if (this.disposed) return;
    const same = this.casting && this.castBox?.width === box.width && this.castBox.height === box.height;
    const restart = this.casting && !same;
    this.casting = true;
    this.castBox = box;
    if (!same) {
      this.scheduleBackgroundCheck();   // before anything is awaited: it must not wait on a command the tab is slow to answer
      // A new box restarts the cast: a frame already encoded at the old box can still arrive after a mere second start, and on a still
      // page nothing would replace it (TF 5.14 [E]). A fresh start sends a frame at the new box.
      if (restart) await this.cdp.send('Page.stopScreencast').catch(() => undefined);
      await this.sendStart(box);
    }
    this.schedulePrime();
  }

  private sendStart(box: { width: number; height: number }): Promise<void> {
    this.castStartedAt = this.now();
    return this.cdp.send('Page.startScreencast', { format: 'jpeg', quality: FRAME_QUALITY, maxWidth: box.width, maxHeight: box.height, everyNthFrame: 1 })
      .then(() => undefined, () => undefined);
  }

  async stopCast(): Promise<void> {
    if (!this.casting) return;
    this.casting = false;
    this.castBox = undefined;
    if (this.primeTimer) clearTimeout(this.primeTimer);
    if (this.inputWatch) clearTimeout(this.inputWatch);
    if (this.castWatch) clearTimeout(this.castWatch);
    this.castWatch = undefined;
    this.castRevivals = 0;
    if (this.backgroundTimer) clearTimeout(this.backgroundTimer);
    this.backgroundTimer = undefined;
    this.exitCapture();
    if (!this.disposed) await this.cdp.send('Page.stopScreencast').catch(() => undefined);
  }

  /**
   * A visible window only: in BACKGROUND_AFTER_MS, a tab whose cast has sent no frame since now, whose page says it is hidden and whose
   * window is not minimised is a background tab. A captured frame proves nothing: Chrome answers a screenshot of a tab it never paints
   * (the prime's did, TF 5.14 [I]), so only a cast frame says Chrome draws it. A minimised window's tabs are hidden too, but a screenshot
   * of a minimised window is the page as it is (AgentBrowser.setWindowVisible), which capture mode shows: not a background tab. The flag outlives the cast, so coming back to the
   * tab shows the placeholder at once; its first cast frame clears it.
   */
  private scheduleBackgroundCheck(): void {
    if (!this.o.visibleWindow || this.disposed) return;
    if (this.backgroundTimer) clearTimeout(this.backgroundTimer);
    const from = this.now();
    this.backgroundTimer = setTimeout(() => {
      this.backgroundTimer = undefined;
      void this.checkBackground(from);
    }, BACKGROUND_AFTER_MS);
  }

  private async checkBackground(from: number): Promise<void> {
    const undrawn = () => this.o.visibleWindow && this.casting && !this.disposed && this.castHeardAt < from && !this.isCrashed && !this.host.blocked(this);
    if (this.background || !undrawn()) return;
    const r = await withTimeout(this.callInWorld(VISIBILITY_STATE, [], true), VISIBILITY_PROBE_MS);
    if (r?.value !== 'hidden' || this.background || !undrawn()) return;
    const w = await withTimeout(this.cdp.send<{ bounds?: { windowState?: string } }>('Browser.getWindowForTarget'), VISIBILITY_PROBE_MS);
    if (w?.bounds?.windowState === 'minimized' || this.background || !undrawn()) return;
    this.background = true;
    this.host.state(this);
  }

  /** A cast frame of the tab came: Chrome draws it (again), so it is not a background tab now. */
  private drawn(): void {
    if (!this.background || this.disposed) return;
    this.background = false;
    this.host.state(this);
  }

  /** A frame now, from a screenshot: a new surface or size must not wait for the page to paint (a still page never does). */
  schedulePrime(delay = PRIME_AFTER_MS): void {
    if (this.primeTimer) clearTimeout(this.primeTimer);
    const seen = this.framesOut;
    this.primeTimer = setTimeout(() => {
      this.primeTimer = undefined;
      if (this.casting && !this.disposed && this.framesOut === seen) void this.capture();
    }, delay);
  }

  /**
   * One screenshot as a frame (the prime, and capture mode). One at a time, and never while an agent screenshot of the tab runs (the two
   * together leave the page at the wrong size, TF 5.14 [E]): a prime is then tried again shortly (a still page sends no frame by itself).
   */
  async capture(): Promise<void> {
    if (this.captureInFlight || this.disposed || !this.casting) return;
    if (this.host.shooting?.(this)) {
      this.schedulePrime(SHOOTING_RETRY_MS);
      return;
    }
    this.captureInFlight = true;
    let answered!: () => void;
    this.captureDone = new Promise<void>((resolve) => { answered = resolve; });
    try {
      const viewport = this.override ?? await this.layoutViewport();
      const shot = await this.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality: FRAME_QUALITY, optimizeForSpeed: true });
      if (!this.casting || this.disposed || !shot?.data) return;
      const data = Buffer.from(shot.data, 'base64');
      const size = jpegSize(data);
      this.framesOut += 1;   // a screenshot is no word that Chrome draws the tab: the background flag stays (checkBackground)
      this.host.frame(this, {
        data, width: size?.width ?? 0, height: size?.height ?? 0, captured: true,
        viewportWidth: viewport?.width ?? 0, viewportHeight: viewport?.height ?? 0,
      });
    } catch {
      // the tab went away, or a dialog holds the renderer: the next frame comes when it can
    } finally {
      this.captureInFlight = false;
      this.captureDone = undefined;
      answered();
    }
  }

  private async layoutViewport(): Promise<BrowserViewport | undefined> {
    const m = await this.cdp.send<{ cssLayoutViewport?: { clientWidth: number; clientHeight: number } }>('Page.getLayoutMetrics').catch(() => undefined);
    return m?.cssLayoutViewport ? { width: m.cssLayoutViewport.clientWidth, height: m.cssLayoutViewport.clientHeight } : undefined;
  }

  /** Resolves once no screenshot of this driver's is in flight (at most ATTACH_WAIT_MS): an agent screenshot waits for it. */
  captureIdle(): Promise<void> {
    return this.captureDone ? withTimeout(this.captureDone, ATTACH_WAIT_MS).then(() => undefined) : Promise.resolve();
  }

  get inCaptureMode(): boolean {
    return this.captureMode !== undefined;
  }

  private enterCapture(reason: 'hidden' | 'input'): void {
    if (this.captureMode === 'hidden') return;
    if (this.captureMode === 'input') {
      this.captureMode = reason;
      return;
    }
    this.captureMode = reason;
    void this.captureLoop();
  }

  private exitCapture(): void {
    this.captureMode = undefined;
    if (this.captureTimer) clearTimeout(this.captureTimer);
    this.captureTimer = undefined;
  }

  private captureLoop = async (): Promise<void> => {
    this.captureTimer = undefined;
    if (!this.captureMode || !this.casting || this.disposed) return;
    await this.capture();
    if (!this.captureMode || !this.casting || this.disposed) return;
    const hot = this.now() < this.hotUntil || this.loading || !!this.host.hot?.(this);
    this.captureTimer = setTimeout(() => void this.captureLoop(), hot ? HOT_CAPTURE_GAP_MS : COLD_CAPTURE_MS);
  };

  private onScreencastFrame = (p: { data: string; sessionId: number; metadata?: { deviceWidth?: number; deviceHeight?: number } }): void => {
    // Acked FIRST, before any other work: Chrome sends the next frame only after the ack (TF 5.14).
    void this.cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => undefined);
    if (!this.casting || this.disposed) return;
    this.castHeardAt = this.now();   // the cast is alive (even if this frame is not drawn): the watchdog stands down
    this.castRevivals = 0;
    this.drawn();   // and Chrome draws the tab: not a background one
    // An agent screenshot of the tab runs: Chrome lays the page out at its CSS-pixel scale meanwhile, and a frame painted then shows it at
    // half its size (measured on Chrome 153, TF 5.14 [E]: 400×267 for 800×533). Not drawn; a frame is primed once the screenshot is done.
    if (this.host.shooting?.(this)) {
      this.schedulePrime(SHOOTING_RETRY_MS);
      return;
    }
    const now = this.now();
    this.lastCastFrameAt = now;
    if (this.captureMode === 'input') this.exitCapture();   // it casts after all
    const data = Buffer.from(p.data, 'base64');
    const size = jpegSize(data);
    // metadata is in DIP (TF 5.14 [E]: 1800×1100 for a 3600×2200 frame): the page CSS px the owner's input lives in.
    const viewportWidth = Math.round(p.metadata?.deviceWidth ?? this.override?.width ?? 0);
    const viewportHeight = Math.round(p.metadata?.deviceHeight ?? this.override?.height ?? 0);
    // Right after a size change Chrome can send one frame of the OLD layout whose metadata already names the new size (TF 5.14 [E]:
    // 2000×1270 labelled 1000×700). A screencast scales uniformly, so a frame whose shape does not match its metadata is stale: drawn,
    // it would map the owner's clicks wrongly. Dropped (it is acked); the prime or the next paint brings the real one.
    if (size && viewportWidth > 0 && viewportHeight > 0) {
      const expectedWidth = (size.height * viewportWidth) / viewportHeight;
      if (Math.abs(size.width - expectedWidth) > Math.max(2, size.width * 0.01)) {
        this.schedulePrime();
        return;
      }
    }
    // A frame of the page at another size than the one just set, labelled as such: within REASSERT_AFTER_MS of the set it is the layout
    // before the set landed, not the page's (TF 5.14 [E]: after a re-watch the first cast frame, 44 ms after the set was answered, showed
    // the page at Chrome's own 1280×813 while 828×694 was set — journey 20 step 12c drew it, the "screenshot look" for a frame). Not drawn:
    // checkLaidOut sets the size again if the page stays at another one, and the prime brings a frame. After that window whatever comes
    // is drawn (a page Chrome will not lay out at the size still shows).
    if (this.beforeSizeLanded(viewportWidth, viewportHeight)) {
      this.lastCast = { width: viewportWidth, height: viewportHeight };
      this.checkLaidOut();
      this.schedulePrime();
      return;
    }
    // Only a frame that goes out counts for the prime: one dropped above is no frame of the page (its prime must still bring one).
    this.framesOut += 1;
    this.host.frame(this, { data, width: size?.width ?? 0, height: size?.height ?? 0, captured: false, viewportWidth, viewportHeight });
    if (viewportWidth > 0 && viewportHeight > 0) {
      this.lastCast = { width: viewportWidth, height: viewportHeight };
      this.checkLaidOut();
    }
  };

  /** A cast frame of the page at another size than the one this driver set, less than REASSERT_AFTER_MS after the set was answered. */
  private beforeSizeLanded(width: number, height: number): boolean {
    const o = this.override;
    if (!o || width <= 0 || height <= 0 || typeof this.onWire !== 'object' || !sameSize(o, this.onWire)) return false;
    if (Math.abs(width - o.width) <= 1 && Math.abs(height - o.height) <= 1) return false;
    return this.now() - this.sizeAnsweredAt < REASSERT_AFTER_MS;
  }

  /**
   * The last cast frame showed the page at another size than the one set, well after it was set (REASSERT_AFTER_MS): it is set again.
   * Checked on every cast frame, and once more when the wait is over (a still page sends no further frame).
   */
  private checkLaidOut(): void {
    const o = this.override;
    const seen = this.lastCast;
    if (!o || !seen || this.disposed || this.isCrashed || typeof this.onWire !== 'object' || !sameSize(o, this.onWire)) return;
    if (Math.abs(seen.width - o.width) <= 1 && Math.abs(seen.height - o.height) <= 1) {
      this.reasserts = 0;
      return;
    }
    if (this.reasserts >= REASSERT_MAX) return;
    const now = this.now();
    const wait = this.captureDone ? REASSERT_AFTER_MS : Math.max(this.sizeAnsweredAt, this.reassertedAt) + REASSERT_AFTER_MS - now;
    if (wait > 0) {
      this.reassertTimer ??= setTimeout(() => {
        this.reassertTimer = undefined;
        this.checkLaidOut();
      }, wait);
      return;
    }
    this.reassertedAt = now;
    this.reasserts += 1;
    this.onWire = undefined;   // not what the page shows: issued again
    // The page is laid out at the size again, but Chrome may send no cast frame of it: measured on Chrome 154 (TF 5.14 [E]), after
    // another session's detach dropped the size, a still page sent none after it was set again (12 of 12 back to back, 2 of 4 among
    // other trials), and the view stayed on the frame at Chrome's own size. So a frame is primed once Chrome has answered, as for any
    // new size (Viewer.apply). The next paint sends cast frames again.
    void this.issueSize().then(() => {
      if (!this.disposed) this.schedulePrime();
    });
  }

  private onVisibility = (p: { visible: boolean }): void => {
    if (!this.casting || this.disposed) return;
    if (p.visible === false) {
      this.enterCapture('hidden');
      // The window minimised or covered (its screenshots still come), or the owner brought another tab to the front in Chrome's own
      // window (nothing comes): which one, the next BACKGROUND_AFTER_MS says.
      this.scheduleBackgroundCheck();
    } else {
      if (this.captureMode === 'hidden') this.exitCapture();
      this.drawn();
    }
  };

  // ---- page state -------------------------------------------------------------------------------------------------------------------

  private onStartedLoading = (p: { frameId: string }): void => {
    if (p.frameId !== this.mainFrameId || this.loading) return;
    this.loading = true;
    this.host.state(this);
  };

  private onStoppedLoading = (p: { frameId: string }): void => {
    if (p.frameId !== this.mainFrameId || !this.loading) return;
    this.loading = false;
    void this.refreshTitle();
    this.host.state(this);
  };

  private onNavigated = (p: { frame: { id: string; parentId?: string; url: string; urlFragment?: string; unreachableUrl?: string } }): void => {
    if (p.frame.parentId) return;
    this.mainFrameId = p.frame.id;
    this.url = pageUrl(p.frame);
    this.worldId = undefined;   // a new document: the isolated world goes with the old one
    this.dropSelect(false);
    const wasCrashed = this.isCrashed;
    this.recovered();   // a page again, however it came (targetReloadedAfterCrash says so too); a no-op when none crashed
    if (!wasCrashed) this.castCommitted();   // after a crash, recovered() starts the cast again itself
    void this.refreshHistory();
    void this.refreshTitle();
    this.host.state(this);
  };

  /**
   * The main frame committed a new document while the tab casts (Page.frameNavigated: cross-document only). Measured on Chrome 153 (TF 5.14
   * [E]): when the cast was (re)started just before the commit and had sent nothing yet, a background tab's cast can stay silent from the
   * commit on — no frame, however the page paints, until the next startScreencast. Such a start is made again now (no screenshot: the
   * restart's own first frame, or else the watchdog's, shows the page); whatever the cast did before, the watchdog looks at the quiet
   * after the commit.
   */
  private castCommitted(): void {
    if (!this.casting || this.disposed || this.isCrashed) return;
    if (this.castHeardAt <= this.castStartedAt && this.now() - this.castStartedAt < CAST_COMMIT_RESTART_MS) void this.restartCast(false);
    this.watchCast();
  }

  private onSecurity = (p: { visibleSecurityState?: { securityState?: string } }): void => {
    const next = tabSecurity(p.visibleSecurityState?.securityState);
    if (next === this.security || this.disposed) return;
    this.security = next;
    this.host.state(this);
  };

  /** Crashed as this driver saw it (Inspector), or as the session knows it (Playwright's `crash`, heard even before this driver attached). */
  private get isCrashed(): boolean {
    return this.crashed || this.host.isCrashed?.(this) === true;
  }

  /**
   * The renderer is gone (measured on Chrome 153: Page.crash → Inspector.targetCrashed, and no frame comes until a reload). The view says
   * so rather than stay on the last frame. The crash is the session's to keep (BrowserSession also hears Playwright's `crash` while
   * nothing watches); a reload from this session brings the tab back (targetReloadedAfterCrash, then frames again).
   */
  private onCrashed = (): void => {
    if (this.disposed) return;
    this.crashed = true;
    this.worldId = undefined;   // the crashed renderer took the isolated world with it
    this.dropSelect(false);
    this.host.crashed?.(this, true);
  };

  private onReloadedAfterCrash = (): void => {
    if (this.disposed) return;
    this.recovered();
  };

  /**
   * A page again after a crash: the size held meanwhile is issued, and the screencast started again — it does not come back by itself
   * (measured on Chrome 153: after Page.crash and a reload no frame arrived for 10 s until a screenshot was taken), with a frame at once.
   */
  private recovered(): void {
    const was = this.isCrashed;
    this.crashed = false;
    this.host.crashed?.(this, false);
    if (!was) return;
    void this.reenable().then(() => {
      if (this.disposed) return;
      this.onWire = undefined;   // issued again whatever went before: a set sent to the crashed page never took
      void this.issueSize();
      void this.restartCast();
    });
  }

  /** What attach enabled, again: a session that attached to a crashed tab had those commands wait, and they never took. */
  private async reenable(): Promise<void> {
    const quiet = <T>(p: Promise<T>) => withTimeout(p, ATTACH_WAIT_MS);
    await Promise.all([
      quiet(this.cdp.send('Page.enable')),
      quiet(this.cdp.send<{ frameTree: { frame: { id: string; url: string; urlFragment?: string; unreachableUrl?: string } } }>('Page.getFrameTree').then((t) => {
        this.mainFrameId = t.frameTree.frame.id;
        this.url = pageUrl(t.frameTree.frame);
      })),
      quiet(this.cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })),
    ]);
  }

  /** Stops and starts the screencast at its box; then a prime `prime` ms later (none: false). */
  private async restartCast(prime: number | false = 0): Promise<void> {
    if (!this.casting || this.disposed) return;
    await this.cdp.send('Page.stopScreencast').catch(() => undefined);
    const box = this.castBox;
    if (!this.casting || this.disposed || !box) return;
    await this.sendStart(box);
    if (prime !== false) this.schedulePrime(prime);
  }

  /**
   * The cast watchdog (CAST_WATCHDOG_MS), armed by the owner's input and by a main-frame commit while the tab casts. A later arm replaces
   * an earlier one: it is the quiet after the last of them that counts.
   */
  private watchCast(): void {
    if (!this.casting || this.disposed) return;
    const since = this.now();
    if (this.castWatch) clearTimeout(this.castWatch);
    this.castWatch = setTimeout(() => {
      this.castWatch = undefined;
      void this.reviveCast(since);
    }, CAST_WATCHDOG_MS);
  }

  /**
   * No cast frame since `since`: one screenshot (the prime's path: one at a time, never over an agent screenshot, a size change waits for
   * it), then the cast is started again. At most CAST_WATCHDOG_MAX in a row without a cast frame, so it can never loop; and nothing for a
   * tab a restart cannot bring back — a crashed one (a size or a start would reach a dead renderer; its view says it crashed), one a
   * dialog holds (it answers nothing until it closes), a visible window's background tab (Chrome draws none) or one in capture mode
   * (screenshots come already).
   */
  private async reviveCast(since: number): Promise<void> {
    // A frame in the very millisecond of the arm is not taken as one after it: one restart too many costs nothing, a frozen page does.
    if (!this.casting || this.disposed || this.castHeardAt > since) return;
    if (this.isCrashed || this.host.blocked(this) || this.captureMode || this.background) return;
    if (this.castRevivals >= CAST_WATCHDOG_MAX) return;
    if (this.host.shooting?.(this)) {
      // An agent screenshot of the tab runs (cast frames are dropped meanwhile, and no screenshot of ours may overlap it): after it.
      this.castWatch ??= setTimeout(() => {
        this.castWatch = undefined;
        void this.reviveCast(since);
      }, SHOOTING_RETRY_MS);
      return;
    }
    this.castRevivals += 1;
    await this.capture();
    if (!this.casting || this.disposed || this.castHeardAt > since || this.isCrashed) return;
    await this.restartCast(false);
  }

  private onWithinDocument = (p: { frameId: string; url: string }): void => {
    if (p.frameId !== this.mainFrameId) return;
    this.url = p.url;
    void this.refreshHistory();
    void this.refreshTitle();
    this.host.state(this);
  };

  private onLoad = (): void => {
    void this.refreshTitle();
    this.host.loaded(this);
  };

  async refreshHistory(): Promise<void> {
    if (this.disposed) return;
    const h = await this.cdp.send<{ currentIndex: number; entries: { id: number; url: string }[] }>('Page.getNavigationHistory').catch(() => undefined);
    if (!h || this.disposed) return;
    const back = h.currentIndex > firstEntry(h.entries);
    const forward = h.currentIndex < h.entries.length - 1;
    if (back === this.canGoBack && forward === this.canGoForward) return;
    this.canGoBack = back;
    this.canGoForward = forward;
    this.host.state(this);
  }

  /**
   * The tab's title, from Chrome's target info (browser-side: it never waits on a busy or dialog-held page). Chrome 153 does not announce
   * title changes (Target.targetInfoChanged fires on navigation only, TF 5.14 [E]), so the viewer also polls this.
   */
  async refreshTitle(): Promise<void> {
    if (this.disposed) return;
    const info = await this.cdp.send<{ targetInfo?: { title?: string; url?: string } }>('Target.getTargetInfo').catch(() => undefined);
    if (!info?.targetInfo || this.disposed) return;
    const title = realTitle(info.targetInfo.title ?? '', info.targetInfo.url ?? this.url);
    if (title === this.title) return;
    this.title = title;
    this.host.state(this);
  }

  // ---- the owner's input (TF 5.14): ordered, pipelined, never waiting for Chrome in the IPC handler -------------------------------

  /** Queues one owner input event. Synchronous: two calls can never overtake each other. Dropped while the tab shows a dialog. */
  enqueue(ev: BrowserInputEvent): void {
    if (this.disposed || this.host.blocked(this)) return;
    if (ev.kind !== 'mouse' || ev.type !== 'move') this.noteOwnerInput();
    const last = this.queue[this.queue.length - 1];
    if (ev.kind === 'mouse' && ev.type === 'move' && last?.kind === 'mouse' && last.type === 'move') this.queue[this.queue.length - 1] = ev;
    else this.queue.push(ev);
    this.pump();
  }

  /** A dialog opened: what is queued would only stall behind it (in-flight sends stay). */
  clearQueue(): void {
    this.queue = [];
  }

  /** Lets go of every button and key the owner still holds on this tab (the view moved away, a dialog closed, the surface went). */
  releaseAll(): void {
    if (this.disposed) return;
    const at = this.pos ?? { x: 0, y: 0 };
    if (this.drag !== undefined) {
      void this.send('Input.dispatchDragEvent', { type: 'dragCancel', x: at.x, y: at.y, data: this.drag, modifiers: 0 });
      this.drag = undefined;
    }
    for (const button of this.held) {
      void this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button, buttons: 0, clickCount: 1, modifiers: 0, pointerType: 'mouse' });
    }
    this.held.clear();
    for (const p of this.keysDown.values()) {
      const { text: _t, unmodifiedText: _u, commands: _c, ...up } = p;
      void this.send('Input.dispatchKeyEvent', { ...up, type: 'keyUp', autoRepeat: false });
    }
    this.keysDown.clear();
    this.swallowUp = undefined;
    this.swallowKeyUp.clear();
  }

  private noteOwnerInput(): void {
    const now = this.now();
    this.hotUntil = now + HOT_MS;
    this.watchCast();
    if (!this.o.visibleWindow || !this.casting || this.captureMode) return;
    // A visible window can stop casting a tab it hides (TF 5.14, Step S1): no frame soon after the owner acted → screenshots instead.
    if (this.inputWatch) clearTimeout(this.inputWatch);
    this.inputWatch = setTimeout(() => {
      this.inputWatch = undefined;
      if (this.casting && this.lastCastFrameAt < now) this.enterCapture('input');
    }, CAPTURE_MODE_AFTER_MS);
  }

  private pump(): void {
    while (!this.gated && this.queue.length && this.inFlight < INPUT_IN_FLIGHT_MAX && !this.disposed) {
      // Keys and text wait until the clicks before them are handled: the focus moves where a click lands only once the page has handled
      // it, and for a cross-site frame the browser hears of it from that frame's own process. A key sent meanwhile goes to the old focus
      // and is lost (measured on Chrome 153: the first letters typed right after a click into an out-of-process iframe never arrived).
      if (this.pressesInFlight > 0 && (this.queue[0]!.kind === 'key' || this.queue[0]!.kind === 'ime')) break;
      this.dispatch(this.queue.shift()!);
    }
    if (!this.gated && !this.queue.length && this.inFlight === 0 && this.idleWaiters.length) {
      for (const done of this.idleWaiters.splice(0)) done();
    }
  }

  /**
   * Resolves once every input queued so far has been handled by the page (Chrome answers Input.* after the renderer did), or after
   * `timeoutMs`. The clipboard waits for it: a double-click and an immediate ⌘C must copy what the double-click selected.
   */
  idle(timeoutMs = 1_000): Promise<void> {
    if (this.disposed || (!this.gated && !this.queue.length && this.inFlight === 0)) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(resolve, timeoutMs);
      this.idleWaiters.push(() => {
        clearTimeout(t);
        resolve();
      });
    });
  }

  private send(method: string, params: object, o: { press?: boolean } = {}): Promise<void> {
    this.inFlight += 1;
    if (o.press) this.pressesInFlight += 1;
    return this.cdp.send(method, params).then(() => undefined, () => undefined).finally(() => {
      this.inFlight -= 1;
      if (o.press) this.pressesInFlight -= 1;
      this.pump();
    });
  }

  /** Holds every later event until `probe` settles (at most PROBE_TIMEOUT_MS), so a probe can never reorder the owner's input. */
  private gate<T>(probe: () => Promise<T | undefined>, onHit: (hit: T) => void, onMiss: () => void): void {
    this.gated = true;
    let settled = false;
    const finish = (hit: T | undefined, late = false) => {
      if (settled) {
        if (late && hit && typeof hit === 'string') void this.cdp.send('Runtime.releaseObject', { objectId: hit }).catch(() => undefined);
        return;
      }
      settled = true;
      clearTimeout(timer);
      this.gated = false;
      if (hit !== undefined && !this.disposed) onHit(hit);
      else onMiss();
      this.pump();
    };
    const timer = setTimeout(() => finish(undefined), PROBE_TIMEOUT_MS);
    probe().then((hit) => finish(hit, true), () => finish(undefined, true));
  }

  private dispatch(ev: BrowserInputEvent): void {
    switch (ev.kind) {
      case 'mouse':
        return this.dispatchMouse(ev);
      case 'wheel':
        this.dropSelect(true);
        this.pos = { x: ev.x, y: ev.y };
        void this.send('Input.dispatchMouseEvent', {
          type: 'mouseWheel', x: ev.x, y: ev.y, deltaX: ev.deltaX, deltaY: ev.deltaY, modifiers: ev.modifiers, pointerType: 'mouse',
        });
        return;
      case 'key':
        return this.dispatchKey(ev);
      case 'ime':
        this.dropSelect(true);
        if (ev.type === 'update') void this.send('Input.imeSetComposition', { text: ev.text, selectionStart: ev.selectionStart, selectionEnd: ev.selectionEnd });
        else if (ev.type === 'commit') void this.send('Input.insertText', { text: ev.text });
        else void this.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
        return;
    }
  }

  private dispatchMouse(ev: MouseEvent_): void {
    // A move says 'none' (the renderer's shape); the button held comes from `buttons`, or drag-select selects nothing (TF 5.14 [E]).
    const button: CdpButton = ev.button !== 'none' ? ev.button : buttonFromButtons(ev.buttons);
    const base = { x: ev.x, y: ev.y, modifiers: ev.modifiers, pointerType: 'mouse' as const };
    if (ev.type === 'move') {
      this.pos = { x: ev.x, y: ev.y };
      if (this.drag !== undefined) {
        void this.send('Input.dispatchDragEvent', { type: 'dragOver', x: ev.x, y: ev.y, data: this.drag, modifiers: ev.modifiers });
        return;
      }
      void this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...base, button, buttons: ev.buttons });
      return;
    }
    if (ev.type === 'down') {
      this.dropSelect(true);
      const press = () => {
        if (!this.pos || this.pos.x !== ev.x || this.pos.y !== ev.y) {
          void this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...base, button: 'none', buttons: ev.buttons & ~BUTTON_BIT[button] });
        }
        this.pos = { x: ev.x, y: ev.y };
        this.held.add(button);
        void this.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base, button, buttons: ev.buttons, clickCount: Math.max(1, ev.clickCount) }, { press: true });
      };
      // MUST (TF 5.14 [E]): a <select>'s popup is never in the screencast and cannot be operated blind, so it opens in MuxCode instead.
      if (button === 'left' && ev.clickCount === 1) {
        this.gate(() => this.probeSelect(ev.x, ev.y), (objectId) => {
          this.swallowUp = 'left';
          this.pos = { x: ev.x, y: ev.y };
          void this.openSelect(objectId);
        }, press);
        return;
      }
      press();
      return;
    }
    // up
    if (this.swallowUp === button) {
      this.swallowUp = undefined;
      return;
    }
    if (this.drag !== undefined && button === 'left') {
      void this.send('Input.dispatchDragEvent', { type: 'drop', x: ev.x, y: ev.y, data: this.drag, modifiers: ev.modifiers });
      this.drag = undefined;
    }
    this.pos = { x: ev.x, y: ev.y };
    this.held.delete(button);
    void this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base, button, buttons: ev.buttons, clickCount: Math.max(1, ev.clickCount) }, { press: true });
  }

  private dispatchKey(ev: KeyEvent_): void {
    const id = ev.code || ev.key;
    if (ev.type === 'up') {
      if (this.swallowKeyUp.delete(id)) return;
      this.keysDown.delete(id);
      const p = cdpKeyParams(ev);
      if (p) void this.send('Input.dispatchKeyEvent', p);
      return;
    }
    if (ev.key === 'Escape' && this.drag !== undefined) {
      const at = this.pos ?? { x: 0, y: 0 };
      void this.send('Input.dispatchDragEvent', { type: 'dragCancel', x: at.x, y: at.y, data: this.drag, modifiers: ev.modifiers });
      this.drag = undefined;
    }
    const opensSelect = !ev.repeat && (
      (ev.modifiers === 0 && (ev.code === 'Space' || ev.key === ' ' || ev.key === 'Enter' || ev.key === 'ArrowUp' || ev.key === 'ArrowDown'))
      || (ev.modifiers === BROWSER_MODIFIERS.alt && ev.key === 'ArrowDown'));
    const down = () => {
      const p = cdpKeyParams(ev);
      if (!p) return;
      this.keysDown.set(id, p);
      void this.send('Input.dispatchKeyEvent', p);
    };
    this.dropSelect(true);
    if (opensSelect) {
      this.gate(() => this.probeFocusedSelect(), (objectId) => {
        this.swallowKeyUp.add(id);
        void this.openSelect(objectId);
      }, down);
      return;
    }
    down();
  }

  private onDragIntercepted = (p: { data: unknown }): void => {
    // The owner's drag (a button is held): mirrored as DevTools drag events, like Playwright's own drag. Anything else is cancelled —
    // an intercepted drag nobody finishes would leave the page mid-drag.
    const at = this.pos ?? { x: 0, y: 0 };
    if (this.held.has('left')) {
      this.drag = p.data;
      void this.send('Input.dispatchDragEvent', { type: 'dragEnter', x: at.x, y: at.y, data: p.data, modifiers: 0 });
    } else {
      void this.send('Input.dispatchDragEvent', { type: 'dragCancel', x: at.x, y: at.y, data: p.data, modifiers: 0 });
    }
  };

  // ---- isolated-world probes ----------------------------------------------------------------------------------------------------------

  private world(): Promise<number> {
    if (this.worldId !== undefined) return Promise.resolve(this.worldId);
    this.worldPending ??= (async () => {
      if (!this.mainFrameId) {
        const t = await this.cdp.send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree');
        this.mainFrameId = t.frameTree.frame.id;
      }
      const r = await this.cdp.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId: this.mainFrameId, worldName: WORLD_NAME, grantUniveralAccess: false });
      this.worldId = r.executionContextId;
      return r.executionContextId;
    })().finally(() => {
      this.worldPending = undefined;
    });
    return this.worldPending;
  }

  private async callInWorld(fn: string, args: unknown[], returnByValue: boolean): Promise<{ value?: unknown; objectId?: string; subtype?: string; type?: string }> {
    for (let attempt = 0; ; attempt += 1) {
      const executionContextId = await this.world();
      try {
        const r = await this.cdp.send<{ result: { value?: unknown; objectId?: string; subtype?: string; type?: string }; exceptionDetails?: unknown }>('Runtime.callFunctionOn', {
          functionDeclaration: fn, executionContextId, arguments: args.map((value) => ({ value })), returnByValue, awaitPromise: false,
        });
        if (r.exceptionDetails) throw new Error('The page script failed.');
        return r.result;
      } catch (e) {
        if (attempt === 0 && isContextGone(e)) {
          this.worldId = undefined;
          continue;
        }
        throw e;
      }
    }
  }

  /** The page's cursor at (x, y) (page CSS px), as one of BROWSER_CURSORS. */
  async probeCursor(x: number, y: number): Promise<BrowserCursor> {
    const r = await this.callInWorld(CURSOR_PROBE, [x, y], true).catch(() => undefined);
    const c = typeof r?.value === 'string' ? r.value : 'default';
    return (CURSORS.has(c) ? c : 'default') as BrowserCursor;
  }

  /** The object id of a single-choice <select> at (x, y), or undefined. */
  async probeSelect(x: number, y: number): Promise<string | undefined> {
    const r = await this.callInWorld(SELECT_PROBE, [x, y], false);
    return r.subtype === 'null' ? undefined : r.objectId;
  }

  /** The object id of the focused single-choice <select>, or undefined. */
  async probeFocusedSelect(): Promise<string | undefined> {
    const r = await this.callInWorld(FOCUSED_SELECT_PROBE, [], false);
    return r.subtype === 'null' ? undefined : r.objectId;
  }

  private async openSelect(objectId: string): Promise<void> {
    try {
      const r = await this.cdp.send<{ result: { value?: Omit<SelectPrompt, 'kind' | 'id'> } }>('Runtime.callFunctionOn', {
        functionDeclaration: SELECT_DESCRIBE, objectId, returnByValue: true,
      });
      const v = r.result.value;
      if (!v || this.disposed) throw new Error('gone');
      if (this.select) void this.cdp.send('Runtime.releaseObject', { objectId: this.select.objectId }).catch(() => undefined);
      this.select = { objectId, prompt: { kind: 'select', id: randomUUID(), x: v.x, y: v.y, width: v.width, height: v.height, options: v.options, selectedIndex: v.selectedIndex } };
      this.host.state(this);
    } catch {
      void this.cdp.send('Runtime.releaseObject', { objectId }).catch(() => undefined);
    }
  }

  /** The owner's answer to the <select> prompt: pick option `index` (input + change events), or close it (null). A stale id is a no-op. */
  async answerSelect(promptId: string, index: number | null): Promise<void> {
    const s = this.select;
    if (!s || s.prompt.id !== promptId) return;
    this.select = undefined;
    try {
      if (index !== null && index < s.prompt.options.length) {
        await this.cdp.send('Runtime.callFunctionOn', { functionDeclaration: SELECT_APPLY, objectId: s.objectId, arguments: [{ value: index }], returnByValue: true });
      }
    } catch {
      // the page moved on meanwhile
    } finally {
      void this.cdp.send('Runtime.releaseObject', { objectId: s.objectId }).catch(() => undefined);
      this.host.state(this);
    }
  }

  private dropSelect(announce: boolean): void {
    const s = this.select;
    if (!s) return;
    this.select = undefined;
    void this.cdp.send('Runtime.releaseObject', { objectId: s.objectId }).catch(() => undefined);
    if (announce) this.host.state(this);
  }

  /** The page's icon links (favicons.ts pickIcon). */
  async iconLinks(): Promise<IconLink[]> {
    const r = await this.callInWorld(FAVICON_LINKS, [], true).catch(() => undefined);
    return Array.isArray(r?.value) ? (r.value as IconLink[]) : [];
  }

  /** window.devicePixelRatio (a visible window's display scale). */
  async devicePixelRatio(): Promise<number | undefined> {
    const r = await this.callInWorld(DEVICE_PIXEL_RATIO, [], true).catch(() => undefined);
    return typeof r?.value === 'number' && Number.isFinite(r.value) && r.value > 0 ? r.value : undefined;
  }

  // ---- navigation (raw CDP: nothing here waits for a page to load, or throws for one that fails) ----------------------------------

  navigate(url: string): void {
    this.noteOwnerInput();
    this.dropSelect(true);
    // Sent, not awaited: a beforeunload prompt can hold the reply, and a network error shows Chrome's error page in the tab.
    void this.cdp.send('Page.navigate', { url }).catch(() => undefined);
  }

  async history(direction: 'back' | 'forward'): Promise<void> {
    this.noteOwnerInput();
    const h = await this.cdp.send<{ currentIndex: number; entries: { id: number; url: string }[] }>('Page.getNavigationHistory').catch(() => undefined);
    const at = h ? h.currentIndex + (direction === 'back' ? -1 : 1) : -1;
    const entry = h && at >= firstEntry(h.entries) ? h.entries[at] : undefined;
    if (!entry) return;
    void this.cdp.send('Page.navigateToHistoryEntry', { entryId: entry.id }).catch(() => undefined);
  }

  reload(hard: boolean): void {
    this.noteOwnerInput();
    void this.cdp.send('Page.reload', { ignoreCache: hard }).catch(() => undefined);
  }

  stopLoading(): void {
    void this.cdp.send('Page.stopLoading').catch(() => undefined);
  }

  /** A raw key down / up for clipboard.ts (⌘C / ⌘X / ⌘V reach the page's keydown handlers; no editing commands). */
  sendRawKey(params: CdpKeyParams): Promise<void> {
    return this.send('Input.dispatchKeyEvent', params);
  }

  /** Types text as the keyboard would (Input.insertText: real beforeinput / input events). */
  insertText(text: string): Promise<void> {
    return this.send('Input.insertText', { text });
  }

  // ---- teardown ------------------------------------------------------------------------------------------------------------------------

  /**
   * Stops watching the tab. `tabGone`: the tab closed, so there is nothing to send. Otherwise the owner's held input is released and the
   * size cleared BEFORE the session detaches: on Chrome 153 a detach alone leaves the override on the tab (TF 5.14 [E]). Chrome 154 drops
   * it with the session — and the page's size with it, whoever set that — so after the clear the detach changes nothing on either.
   */
  async detach(o: { tabGone?: boolean } = {}): Promise<void> {
    if (this.disposed) return;
    if (!o.tabGone) this.releaseAll();
    this.disposed = true;
    this.queue = [];
    for (const t of [this.primeTimer, this.captureTimer, this.inputWatch, this.reassertTimer, this.backgroundTimer, this.castWatch]) if (t) clearTimeout(t);
    this.captureMode = undefined;
    this.cdp.off('Page.frameStartedLoading', this.onStartedLoading);
    this.cdp.off('Page.frameStoppedLoading', this.onStoppedLoading);
    this.cdp.off('Page.frameNavigated', this.onNavigated);
    this.cdp.off('Page.navigatedWithinDocument', this.onWithinDocument);
    this.cdp.off('Page.loadEventFired', this.onLoad);
    this.cdp.off('Page.screencastFrame', this.onScreencastFrame);
    this.cdp.off('Page.screencastVisibilityChanged', this.onVisibility);
    this.cdp.off('Input.dragIntercepted', this.onDragIntercepted);
    this.cdp.off('Security.visibleSecurityStateChanged', this.onSecurity);
    this.cdp.off('Inspector.targetCrashed', this.onCrashed);
    this.cdp.off('Inspector.targetReloadedAfterCrash', this.onReloadedAfterCrash);
    // No heal still probing may issue anything after the clear below.
    this.sizeEpoch += 1;
    if (!o.tabGone) {
      // Each step is bounded: a tab held by a dialog answers none of them until it closes (ATTACH_WAIT_MS). They are sent all the same,
      // and Chrome applies them when it can; the detach below never waits for the page.
      const quiet = (p: Promise<unknown>) => withTimeout(p, DETACH_STEP_MS);
      await this.attached;
      // A screenshot still in flight would put this session's size back after the clear below (TF 5.14 [E]), and whatever that leaves
      // could then outlive the session (Chrome 153) — the next watch's size undone with it.
      if (this.captureDone) await quiet(this.captureDone);
      if (this.select) await quiet(this.cdp.send('Runtime.releaseObject', { objectId: this.select.objectId }));
      this.select = undefined;
      const stop = this.casting ? this.cdp.send('Page.stopScreencast') : undefined;
      // Always a clear, whatever was issued last: it is the one command that must never be missing before the session goes.
      this.onWire = 'own';
      const clear = this.cdp.send('Emulation.clearDeviceMetricsOverride');
      await quiet(Promise.all([stop, clear]));
    }
    this.casting = false;
    this.override = undefined;
    // Detaching a session waits for a dialog on its tab too (measured, Chrome 153): it completes when the dialog closes.
    await withTimeout(this.cdp.detach(), DETACH_STEP_MS);
  }
}
