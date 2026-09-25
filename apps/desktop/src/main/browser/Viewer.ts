// One watched session's in-app browser (ARCHITECTURE §5.19a, TF 5.14): a TabDriver on each of its tabs, the size every tab is laid out at,
// which tab the surfaces show (following the agent, or the owner's pick), the frames of that tab, and the page's cursor and icons.
//
// What must outlive a watch — the surfaces' sizes (a surface may report its size before it watches), follow, the viewed tab and the
// frame sequence — lives in ViewerState, which AgentBrowser keeps per conversation. The Viewer itself exists only while watched.

import type { Page } from 'playwright-core';
import {
  clampViewport, frameBox, pickSurface, type BrowserCursor, type BrowserFrame, type BrowserSurfaceSize, type BrowserViewport,
} from '@shared/browser';
import type { BrowserSession } from './BrowserSession';
import { isLocalNetworkHost, pickIcon, type IconFetchOptions } from './favicons';
import { TabDriver, type CdpLike, type RawFrame } from './TabDriver';

export const FRAME_MIN_GAP_MS = 16;
export const FRAME_BYTES_PER_S = 48e6;
export const FRAME_BURST_BYTES = 8e6;
/** A surface handing over to another (Browser tab ↔ dock) reports null, then the other its size: the tabs keep their size meanwhile. */
export const SURFACE_GRACE_MS = 250;
/** A later size (a surface already showing the page was resized) waits for the resizing to settle. A new surface's first size does not. */
export const VIEWPORT_DEBOUNCE_MS = 150;
/**
 * A later size also waits while a browser tool runs on the tab the surfaces show (a relayout never lands inside that agent action), for at
 * most this long. A tool on another tab holds nothing, and neither does anything for a surface that has shown nothing yet: the
 * previous 2 s hold left a dock just opened, or the Browser tab just returned to, on the old size for over two seconds and then jumped.
 */
export const VIEWPORT_AGENT_HOLD_MS = 750;
const HOLD_POLL_MS = 50;
/**
 * A watch that starts before any surface has said its size casts nothing until one does, for at most this long. That is every watch after
 * the session was let go (the Browser tab or the dock mounted again): unwatch cleared the sizes and put every tab back at Chrome's own
 * size, and the surface says its size only once main's view is in (it waits for the tab strip). Cast at once, the first frame would be
 * the page at Chrome's own size, drawn scaled down with bands — the "screenshot look" — until the surface's size lands a frame later.
 */
export const CAST_SIZE_WAIT_MS = 250;
/** Following the agent never pulls the page from under a pointer that moved over it this recently. */
export const FOLLOW_HOVER_HOLD_MS = 1_500;
/** The page's cursor is probed this long after the pointer stops (one probe at a time). */
export const CURSOR_TRAILING_MS = 50;
/** Chrome 153 does not announce title changes (TF 5.14 [E]): the tabs' titles are asked for this often while watched. */
export const TITLE_POLL_MS = 1_000;
const STATS_EVERY_MS = 10_000;
/** How long Playwright's action pointer shows before each agent input action goes ahead (it holds the action meanwhile). */
const ACTIONS_MS = 300;
/** The cast box before any surface has reported its size. */
const DEFAULT_BOX = { width: 2560, height: 1800 };

export interface ViewerState {
  /** surfaceId → size, most recently reported last (pickSurface's tie → the later one). Kept whether or not the session is watched. */
  surfaces: Map<string, BrowserSurfaceSize>;
  follow: boolean;
  viewedTabId?: string;
  /** Where the viewed tab sat, so a closed one hands over to its left neighbour. */
  viewedIndex: number;
  lastOwnerMoveAt: number;
  /** Per conversation, strictly increasing, never reset (the renderer drops anything not newer). */
  seq: number;
  /** The icon last sent per tab (undefined: none sent, or none). */
  favicons: Map<string, string | undefined>;
}

export const newViewerState = (): ViewerState => ({ surfaces: new Map(), follow: true, viewedIndex: 0, lastOwnerMoveAt: 0, seq: 0, favicons: new Map() });

export interface ViewerHost {
  conversationId: string;
  state: ViewerState;
  session(): BrowserSession | undefined;
  openCdp(page: Page): Promise<CdpLike>;
  frame(frame: BrowserFrame): void;
  cursor(tabId: string, cursor: BrowserCursor): void;
  favicon(tabId: string, favicon: string | undefined): void;
  /** Something the view shows changed; `now` for the viewer's own changes, else coalesced (loading and title churn). */
  viewChanged(now: boolean): void;
  fetchIcon(url: string, o?: IconFetchOptions): Promise<string | undefined>;
  visibleWindow(): boolean;
  now(): number;
  stats?: boolean;
}

/** Leading + TRAILING frame throttle: at most one frame per 16 ms and 48 MB/s (burst 8 MB); the newest waiting frame is never lost. */
export class FrameThrottle<F extends { bytes: number }> {
  private lastSent = -Infinity;
  private tokens = FRAME_BURST_BYTES;
  private refilledAt: number;
  private pending?: F;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly send: (f: F) => void, private readonly now: () => number) {
    this.refilledAt = now();
  }

  push(f: F): void {
    this.pending = f;
    this.pump();
  }

  clear(): void {
    this.pending = undefined;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private pump(): void {
    if (!this.pending || this.timer) return;
    const now = this.now();
    this.tokens = Math.min(FRAME_BURST_BYTES, this.tokens + ((now - this.refilledAt) / 1000) * FRAME_BYTES_PER_S);
    this.refilledAt = now;
    const cost = Math.min(this.pending.bytes, FRAME_BURST_BYTES);
    const wait = Math.max(this.lastSent + FRAME_MIN_GAP_MS - now, cost > this.tokens ? ((cost - this.tokens) / FRAME_BYTES_PER_S) * 1000 : 0);
    if (wait <= 0) {
      const f = this.pending;
      this.pending = undefined;
      this.lastSent = now;
      this.tokens -= cost;
      this.send(f);
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.pump();
    }, Math.ceil(wait));
  }
}

interface PendingFrame extends RawFrame { bytes: number; tabId: string }

export class Viewer {
  /** The tabs' layout size while a surface sizes the session (undefined: Chrome's own). */
  applied?: BrowserViewport;
  box: { width: number; height: number } = DEFAULT_BOX;
  /** A frame of the viewed tab went out since it was attached. */
  streaming = false;
  /** Chrome's device scale factor, when a visible window revealed it. */
  dpr?: number;

  private readonly drivers = new Map<Page, TabDriver>();
  private readonly attaching = new Map<Page, Promise<TabDriver | undefined>>();
  private casting?: TabDriver;
  private readonly throttle: FrameThrottle<PendingFrame>;
  private disposed = false;
  private started = false;
  private graceTimer?: ReturnType<typeof setTimeout>;
  private sizeTimer?: ReturnType<typeof setTimeout>;
  private sizeWaitSince = 0;
  /** The surfaces whose size this viewer has taken in: one not among them is new (just mounted) and nothing of it is on screen yet. */
  private surfacesSeen = new Set<string>();
  /** Bumped by every apply: an older one still waiting for its tab's answer starts no cast at its (stale) box. */
  private applySeq = 0;
  /** The cast waits for a surface's first size (CAST_SIZE_WAIT_MS): set while it does. */
  private castHold?: ReturnType<typeof setTimeout>;
  private hoverTimer?: ReturnType<typeof setTimeout>;
  private titleTimer?: ReturnType<typeof setInterval>;
  private cursorTimer?: ReturnType<typeof setTimeout>;
  private cursorBusy = false;
  private cursorNext?: { driver: TabDriver; x: number; y: number };
  private cursor: BrowserCursor = 'default';
  private statsTimer?: ReturnType<typeof setInterval>;
  private stats = { frames: 0, bytes: 0, captured: 0 };
  private actionsOn?: Page;

  constructor(private readonly host: ViewerHost) {
    this.throttle = new FrameThrottle<PendingFrame>((f) => this.emitFrame(f), host.now);
  }

  // ---- lifecycle ---------------------------------------------------------------------------------------------------------------------

  /** Attaches to every tab, applies the stored sizes, picks the viewed tab and starts its screencast. Again: re-primes a frame. */
  async start(): Promise<void> {
    if (this.started) {
      await this.syncDrivers();
      this.refreshViewed();
      this.casting?.schedulePrime(0);
      return;
    }
    this.started = true;
    this.surfacesSeen = new Set(this.host.state.surfaces.keys());
    if (this.host.state.surfaces.size) this.applySizeNow();
    else this.castHold = setTimeout(() => this.releaseCast(), CAST_SIZE_WAIT_MS);
    await this.syncDrivers();
    // Unwatched while the tabs were being attached: dispose has run, and a timer started now would never be cleared.
    if (this.disposed) return;
    this.refreshViewed();
    this.titleTimer = setInterval(() => {
      for (const d of this.drivers.values()) void d.refreshTitle();
    }, TITLE_POLL_MS);
    this.titleTimer.unref?.();
    if (this.host.stats) {
      this.statsTimer = setInterval(() => this.logStats(), STATS_EVERY_MS);
      this.statsTimer.unref?.();
    }
  }

  /** Stops the screencast and every driver, clearing each tab's size before its session detaches (TF 5.14 [E]). */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    for (const t of [this.graceTimer, this.sizeTimer, this.hoverTimer, this.cursorTimer, this.castHold]) if (t) clearTimeout(t);
    if (this.titleTimer) clearInterval(this.titleTimer);
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.throttle.clear();
    this.casting = undefined;
    this.moveActions(undefined);
    const pending = [...this.attaching.values()];
    await Promise.all(pending.map((p) => p.catch(() => undefined)));
    await Promise.all([...this.drivers.entries()].map(([page, d]) => d.detach({ tabGone: page.isClosed() })));
    this.drivers.clear();
  }

  /** The profile's Chrome went away: its tabs and their sessions are gone, nothing to clear. */
  async dropAll(): Promise<void> {
    this.throttle.clear();
    this.actionsOn = undefined;
    this.casting = undefined;
    this.streaming = false;
    const drivers = [...this.drivers.values()];
    this.drivers.clear();
    await Promise.all(drivers.map((d) => d.detach({ tabGone: true })));
  }

  /** The session's tabs are closing (released): each tab's size is cleared first, then its driver goes. */
  async detachAll(): Promise<void> {
    this.throttle.clear();
    this.moveActions(undefined);
    this.casting = undefined;
    this.streaming = false;
    const drivers = [...this.drivers.entries()];
    this.drivers.clear();
    await Promise.all(drivers.map(([page, d]) => d.detach({ tabGone: page.isClosed() })));
  }

  driverFor(page: Page): TabDriver | undefined {
    const d = this.drivers.get(page);
    return d && !d.isDisposed ? d : undefined;
  }

  get castingTabId(): string | undefined {
    return this.casting?.tabId;
  }

  // ---- drivers ------------------------------------------------------------------------------------------------------------------------

  /** A driver on every open tab with a known id; drivers of tabs that closed go. */
  async syncDrivers(): Promise<void> {
    if (this.disposed) return;
    const session = this.host.session();
    const open = new Set(session?.openPages() ?? []);
    for (const [page, d] of this.drivers) {
      if (open.has(page)) continue;
      this.drivers.delete(page);
      this.host.state.favicons.delete(d.tabId);   // up to 32 KB a tab: a long watch must not keep every closed tab's icon
      if (this.casting === d) {
        this.casting = undefined;
        this.throttle.clear();
      }
      void d.detach({ tabGone: page.isClosed() });
    }
    if (!session) return;
    await Promise.all([...open].map((page) => {
      const id = session.tabIdOf(page);
      return id ? this.ensureDriver(page, id) : undefined;
    }));
  }

  /**
   * A crashed tab's Playwright page was replaced by a live one for the same target (BrowserSession.revive): the tab's driver — its own
   * DevTools session on that target, which the crash never broke — carries on under the new page, cast and size untouched.
   */
  replacePage(old: Page, fresh: Page): void {
    if (this.disposed) return;
    const d = this.drivers.get(old);
    if (d && !this.drivers.has(fresh)) {
      this.drivers.delete(old);
      this.drivers.set(fresh, d);
    }
    if (this.actionsOn === old) {
      this.actionsOn = undefined;
      this.moveActions(this.casting);
    }
  }

  /** The tab's driver, attached (and sized) once. */
  ensureDriver(page: Page, tabId: string): Promise<TabDriver | undefined> {
    const existing = this.drivers.get(page);
    if (existing) return Promise.resolve(existing);
    let pending = this.attaching.get(page);
    if (pending) return pending;
    pending = (async () => {
      try {
        const cdp = await this.host.openCdp(page);
        if (this.disposed || page.isClosed()) {
          await cdp.detach().catch(() => undefined);
          return undefined;
        }
        const driver = new TabDriver(tabId, cdp, this.driverHost, page.url(), { visibleWindow: this.host.visibleWindow(), now: this.host.now });
        this.drivers.set(page, driver);
        await driver.attach(this.applied);
        if (this.disposed) return undefined;
        if (this.host.visibleWindow() && this.dpr === undefined) {
          void driver.devicePixelRatio().then((dpr) => {
            if (dpr === undefined || this.dpr !== undefined) return;
            this.dpr = dpr;
            this.host.viewChanged(false);
          });
        }
        void this.refreshFavicon(driver);
        this.host.viewChanged(false);
        return driver;
      } catch {
        return undefined;
      } finally {
        this.attaching.delete(page);
      }
    })();
    this.attaching.set(page, pending);
    return pending;
  }

  private readonly driverHost = {
    state: () => this.host.viewChanged(false),
    frame: (driver: TabDriver, f: RawFrame) => {
      if (driver !== this.casting || this.disposed) return;   // an unviewed tab's frame (acked by the driver) goes nowhere
      this.throttle.push({ ...f, bytes: f.data.length, tabId: driver.tabId });
    },
    loaded: (driver: TabDriver) => void this.refreshFavicon(driver),
    blocked: (driver: TabDriver) => {
      const session = this.host.session();
      const page = this.pageOf(driver);
      return !!(session && page && session.dialogEntry(page));
    },
    hot: (driver: TabDriver) => {
      const session = this.host.session();
      const page = this.pageOf(driver);
      return !!(session && page && session.agentActive > 0 && session.currentPage() === page);
    },
    crashed: (driver: TabDriver, crashed: boolean) => {
      const page = this.pageOf(driver);
      if (page) this.host.session()?.setCrashed(page, crashed);
    },
    isCrashed: (driver: TabDriver) => {
      const page = this.pageOf(driver);
      return !!page && this.host.session()?.crashedOf(page) === true;
    },
    shooting: (driver: TabDriver) => {
      const page = this.pageOf(driver);
      return !!page && this.host.session()?.isShooting(page) === true;
    },
  };

  private pageOf(driver: TabDriver): Page | undefined {
    for (const [page, d] of this.drivers) if (d === driver) return page;
    return undefined;
  }

  // ---- the viewed tab --------------------------------------------------------------------------------------------------------------

  /**
   * Which tab the surfaces show: the agent's while following (not while the owner's pointer moved over the page in the last 1.5 s);
   * otherwise the owner's pick while it is open; otherwise the closed one's left neighbour, its right one, the newest, or none.
   */
  refreshViewed(): void {
    if (this.disposed) return;
    const st = this.host.state;
    const session = this.host.session();
    const pages = session?.openPages().filter((p) => session.tabIdOf(p)) ?? [];
    const ids = pages.map((p) => session!.tabIdOf(p)!);
    const agentPage = session?.currentPage();
    const agentId = agentPage ? session!.tabIdOf(agentPage) : undefined;
    let next: string | undefined;
    if (st.follow && agentId) {
      const wait = st.lastOwnerMoveAt + FOLLOW_HOVER_HOLD_MS - this.host.now();
      if (wait > 0 && st.viewedTabId && st.viewedTabId !== agentId && ids.includes(st.viewedTabId)) {
        next = st.viewedTabId;
        if (this.hoverTimer) clearTimeout(this.hoverTimer);
        this.hoverTimer = setTimeout(() => {
          this.hoverTimer = undefined;
          const before = this.host.state.viewedTabId;
          this.refreshViewed();
          if (this.host.state.viewedTabId !== before) this.host.viewChanged(true);
        }, wait);
      } else {
        next = agentId;
      }
    }
    if (!next && st.viewedTabId && ids.includes(st.viewedTabId)) next = st.viewedTabId;
    // The viewed tab closed: its left neighbour, else its right one. Nothing viewed yet: the newest.
    if (!next && ids.length) next = (st.viewedTabId ? ids[st.viewedIndex - 1] ?? ids[st.viewedIndex] : undefined) ?? ids[ids.length - 1];
    st.viewedTabId = next;
    if (next) st.viewedIndex = ids.indexOf(next);
    this.ensureCast();
  }

  /** The screencast runs on the viewed tab only: moving it lets go of what the owner held on the old tab and resets the cursor. */
  private ensureCast(): void {
    const session = this.host.session();
    const page = session && this.host.state.viewedTabId ? session.pageById(this.host.state.viewedTabId) : undefined;
    const target = page ? this.driverFor(page) : undefined;
    if (target === this.casting) return;
    const old = this.casting;
    this.casting = target;
    this.streaming = false;
    this.throttle.clear();
    if (old && !old.isDisposed) {
      void old.stopCast();
      old.releaseAll();
    }
    if (this.cursor !== 'default' && old) {
      this.cursor = 'default';
      this.host.cursor(old.tabId, 'default');
    }
    if (target && !this.castHold) void target.startCast(this.box);
    this.moveActions(target);
  }

  /** The first size came (apply), or none did in CAST_SIZE_WAIT_MS: the viewed tab casts, at the box known by now. */
  private releaseCast(): void {
    if (!this.castHold) return;
    clearTimeout(this.castHold);
    this.castHold = undefined;
    if (!this.disposed && this.casting && !this.casting.isDisposed) void this.casting.startCast(this.box);
  }

  /**
   * Playwright's action pointer (where each agent click lands) on the viewed tab only. It works without Playwright's own screencast (its
   * listener is there from the page's start), draws inside the page, and holds each agent input action for `duration` ms while it shows
   * (TF 5.14 [E]) — so it is short, and only while someone watches. The agent's own screenshots never contain it.
   */
  private moveActions(target: TabDriver | undefined): void {
    const next = target ? this.pageOf(target) : undefined;
    if (next === this.actionsOn) return;
    const old = this.actionsOn;
    this.actionsOn = next;
    if (old && !old.isClosed()) void old.screencast?.hideActions().catch(() => undefined);
    if (next && !next.isClosed()) void next.screencast?.showActions({ cursor: 'pointer', duration: ACTIONS_MS }).catch(() => undefined);
  }

  // ---- sizes (D2, D3) ----------------------------------------------------------------------------------------------------------------

  /**
   * The surfaces' sizes changed (AgentBrowser.setViewport). A surface that just appeared (the dock opened, the Browser tab returned to, a
   * handover between them) shows nothing yet: its size applies at once, with no debounce and no hold. A surface already showing the
   * page that was resized waits for the resizing to settle, and while a tool runs on the viewed tab (applyWhenIdle).
   */
  sizesChanged(): void {
    if (this.disposed) return;
    const ids = [...this.host.state.surfaces.keys()];
    const fresh = ids.some((id) => !this.surfacesSeen.has(id));
    this.surfacesSeen = new Set(ids);   // one that goes and comes back (another conversation in between) is new again
    const sizes = [...this.host.state.surfaces.values()];
    if (!sizes.length) {
      if (this.sizeTimer) clearTimeout(this.sizeTimer);
      this.sizeTimer = undefined;
      if (this.graceTimer || !this.applied) return;
      this.graceTimer = setTimeout(() => {
        this.graceTimer = undefined;
        if (!this.host.state.surfaces.size) void this.apply(undefined, this.box);
      }, SURFACE_GRACE_MS);
      return;
    }
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.graceTimer = undefined;
    if (!this.applied || fresh) {
      if (this.sizeTimer) clearTimeout(this.sizeTimer);
      this.sizeTimer = undefined;
      this.sizeWaitSince = 0;
      this.applySizeNow();
      return;
    }
    if (this.sizeTimer) clearTimeout(this.sizeTimer);
    this.sizeWaitSince = 0;
    this.sizeTimer = setTimeout(() => this.applyWhenIdle(), VIEWPORT_DEBOUNCE_MS);
  }

  /** Whether a browser tool runs on the tab the surfaces show (its relayout would land inside the agent's action there). */
  private agentOnViewedTab(): boolean {
    const session = this.host.session();
    if (!session || session.agentActive <= 0) return false;
    const agentPage = session.currentPage();
    const agentTabId = agentPage ? session.tabIdOf(agentPage) : undefined;
    return !!agentTabId && agentTabId === this.host.state.viewedTabId;
  }

  private applyWhenIdle(): void {
    this.sizeTimer = undefined;
    if (this.disposed) return;
    if (this.agentOnViewedTab()) {
      const now = this.host.now();
      if (!this.sizeWaitSince) this.sizeWaitSince = now;
      const left = this.sizeWaitSince + VIEWPORT_AGENT_HOLD_MS - now;
      if (left > 0) {
        this.sizeTimer = setTimeout(() => this.applyWhenIdle(), Math.min(HOLD_POLL_MS, left));
        return;
      }
    }
    this.sizeWaitSince = 0;
    this.applySizeNow();
  }

  private applySizeNow(): void {
    const pick = pickSurface([...this.host.state.surfaces.values()]);
    if (!pick) return;
    void this.apply(clampViewport(pick), frameBox(pick));
  }

  private async apply(viewport: BrowserViewport | undefined, box: { width: number; height: number }): Promise<void> {
    if (this.disposed) return;
    const same = viewport?.width === this.applied?.width && viewport?.height === this.applied?.height;
    const boxChanged = box.width !== this.box.width || box.height !== this.box.height;
    this.applied = viewport;
    this.box = box;
    if (same && !boxChanged) return;
    const seq = ++this.applySeq;
    // Every tab is laid out again, but only the viewed one is waited for (its cast restarts at the new box): another tab held by a JS
    // dialog answers nothing until it closes (TabDriver ATTACH_WAIT_MS), and must not keep the viewed tab's frames at the old box.
    const viewed = this.casting;
    for (const d of this.drivers.values()) if (d !== viewed) void d.setViewport(viewport);
    if (viewed) await viewed.setViewport(viewport);
    // A newer size came while the tab answered: it restarts the cast itself, at its own box (this one's would be stale).
    if (seq !== this.applySeq || this.disposed) return;
    if (this.castHold) {
      // The first size of this watch, laid out on the viewed tab: its first frame is of the page at this size.
      this.releaseCast();
    } else if (this.casting && !this.casting.isDisposed) {
      await this.casting.startCast(this.box);
    }
    this.host.viewChanged(true);
  }

  // ---- the owner --------------------------------------------------------------------------------------------------------------------

  /** The owner's pointer moved over the page: the cursor is probed when it stops, and following waits while it moves. */
  pointerMoved(driver: TabDriver, x: number, y: number): void {
    this.host.state.lastOwnerMoveAt = this.host.now();
    this.cursorNext = { driver, x, y };
    if (this.cursorTimer) clearTimeout(this.cursorTimer);
    this.cursorTimer = setTimeout(() => {
      this.cursorTimer = undefined;
      void this.probeCursor();
    }, CURSOR_TRAILING_MS);
  }

  private async probeCursor(): Promise<void> {
    if (this.cursorBusy || !this.cursorNext || this.disposed) return;
    const { driver, x, y } = this.cursorNext;
    this.cursorNext = undefined;
    this.cursorBusy = true;
    try {
      const cursor = await driver.probeCursor(x, y);
      if (driver === this.casting && cursor !== this.cursor) {
        this.cursor = cursor;
        this.host.cursor(driver.tabId, cursor);
      }
    } finally {
      this.cursorBusy = false;
      if (this.cursorNext && !this.cursorTimer) void this.probeCursor();
    }
  }

  // ---- frames ------------------------------------------------------------------------------------------------------------------------

  private emitFrame(f: PendingFrame): void {
    if (this.disposed || f.tabId !== this.casting?.tabId) return;
    const st = this.host.state;
    st.seq += 1;
    this.stats.frames += 1;
    this.stats.bytes += f.bytes;
    if (f.captured) this.stats.captured += 1;
    this.host.frame({
      conversationId: this.host.conversationId, tabId: f.tabId, seq: st.seq, width: f.width, height: f.height,
      viewportWidth: f.viewportWidth, viewportHeight: f.viewportHeight, data: new Uint8Array(f.data),
    });
    if (!this.streaming) {
      this.streaming = true;
      this.host.viewChanged(true);
    }
  }

  /** MUXCODE_BROWSER_STATS=1: numbers only — never a URL, a title or page content. */
  private logStats(): void {
    const { frames, bytes, captured } = this.stats;
    this.stats = { frames: 0, bytes: 0, captured: 0 };
    const secs = STATS_EVERY_MS / 1000;
    console.log(`[browser-stats] fps=${(frames / secs).toFixed(1)} kbPerFrame=${frames ? (bytes / frames / 1024).toFixed(1) : '0'} mbPerS=${(bytes / secs / 1e6).toFixed(2)} captureShare=${frames ? (captured / frames).toFixed(2) : '0'} tabs=${this.drivers.size}`);
  }

  // ---- icons -------------------------------------------------------------------------------------------------------------------------

  private async refreshFavicon(driver: TabDriver): Promise<void> {
    if (this.disposed || driver.isDisposed) return;
    const links = /^https?:/i.test(driver.url) ? await driver.iconLinks() : [];
    const href = pickIcon(links, driver.url);
    // An icon on this Mac or its network is fetched only for a page that is there too (favicons.ts): a web page cannot aim it at them.
    let allowLocal = false;
    try {
      allowLocal = isLocalNetworkHost(new URL(driver.url).hostname);
    } catch {
      // not a URL: nothing local about it
    }
    const icon = href ? await this.host.fetchIcon(href, { allowLocal }).catch(() => undefined) : undefined;
    if (this.disposed || driver.isDisposed) return;
    const st = this.host.state;
    if (st.favicons.has(driver.tabId) && st.favicons.get(driver.tabId) === icon) return;
    st.favicons.set(driver.tabId, icon);
    this.host.favicon(driver.tabId, icon);
  }
}
