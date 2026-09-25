// One conversation's view of its profile's Chrome (ARCHITECTURE §5.19, §5.19a): the tabs it opened (the agent's, and since the in-app
// browser the owner's), the agent's current tab, their console messages, and the dialogs and file choosers waiting on them.
//
// The owner and the agent share these tabs (B1), and the agent must never act on the wrong tab silently (B5): tabs the owner opens never
// become the agent's current tab, the owner closing the agent's tab leaves it with none (lostByOwner), tab numbers the owner changed
// are refused until the agent lists them again (the epoch), and what the owner did is told to the agent in notes at the top of its next
// result. Dialogs and choosers the owner's own actions opened are the owner's to answer (TF 5.14).

import { randomUUID } from 'node:crypto';
import type { BrowserContext, ConsoleMessage, Dialog, FileChooser, Frame, Page } from 'playwright-core';
import { siteOf, type BrowserPrompt } from '@shared/browser';

export interface ConsoleEntry { type: string; text: string; location?: string }
export interface TabInfo {
  index: number;
  title: string;
  url: string;
  current: boolean;
  id?: string;
  openedBy: 'agent' | 'user';
  /** The owner is viewing it in MuxCode. */
  viewing: boolean;
}
export type TabOpener = 'agent' | 'user';
export type SessionChange = 'tabs' | 'current' | 'state' | 'nav';
export interface DialogEntry { dialog: Dialog; id: string; from: 'user' | 'agent' }
export interface ChooserEntry {
  chooser: FileChooser;
  id: string;
  /** MuxCode's open panel is up for it: a second answer (a double click) opens no second panel. */
  picking?: boolean;
}

export interface BrowserSessionHost {
  context(): Promise<BrowserContext>;
  /** Tabs opened or closed ('tabs'), the agent's tab changed ('current'), a tool / prompt changed ('state'), a page navigated ('nav'). */
  changed(kind: SessionChange, page?: Page): void;
  /** A tab's Playwright page was replaced by a live one for the same target (revive): the viewer's driver carries on under the new one. */
  replaced?(old: Page, fresh: Page): void;
  /** Test seam: a live Playwright page for a crashed tab that is back (default reattachPage). */
  reattach?(page: Page): Promise<Page>;
  /** A new tab, before anything loads in it: the viewer attaches and sizes it, so its first paint is already at the viewer's size. */
  prepareTab?(page: Page, targetId: string): Promise<void>;
  /** The tab the owner is viewing in MuxCode (undefined while nobody watches). */
  viewedTabId?(): string | undefined;
  /** The owner's own popup: shown at once, like a foreground tab. */
  viewTab?(page: Page): void;
  dialogOpened?(page: Page): void;
  dialogClosed?(page: Page): void;
  /** Resolves once the viewer has no screenshot of its own in flight on the tab (agentScreenshot waits for it). */
  screenshotIdle?(page: Page): Promise<void>;
}

const CONSOLE_KEEP = 200;
const NOTICES_MAX = 5;
/** How recent the owner's input on a tab must be for a dialog, popup or chooser there to count as theirs (TF 5.14). */
export const OWNER_ORIGIN_MS = 3_000;
/** How long Chrome gets to hand back the tab `Target.createTarget` just made before opening a tab gives up. */
const TAB_OPEN_MS = 15_000;
/** How long Playwright gets to report the live page for a crashed tab that is back (measured on Chrome 153: 3–45 ms). */
const REATTACH_MS = 5_000;
/** How long a crashed tab gets to come back after its navigation is sent (Inspector.targetReloadedAfterCrash). */
const RECOVER_MS = 10_000;

export const RELEASED = 'This session no longer uses this browser profile.';
/** A page tool on a tab whose page crashed and has not been loaded again (recover brings it back). */
export const CRASHED_TAB = 'The page in this tab crashed (Chrome\'s “Aw, Snap!”), so it can\'t be read or used. Reload it with navigate (action: reload), open another page in it with navigate (url), or use another tab.';
/** A crashed tab that is back, which the browser tools could not reconnect to (reattachPage failed). */
export const CRASHED_UNREACHABLE = 'This tab\'s page crashed earlier and the browser tools can\'t reconnect to it. Open the page in a new tab with open_tab (url).';
/** The agent's close_tab on a tab the owner opened: theirs to close. */
export const USER_TAB_CLOSE_REFUSED = 'That tab was opened by the user; ask them before closing it.';
export const NOTICE_TABS = 'Note: the user opened or closed tabs; tab numbers may have changed.';
export const noticeNavigated = (url: string) => `Note: the user navigated the current tab to ${url}.`;
export const noticeClosed = (url: string) => `Note: the user closed the tab you were working in (${url}).`;

/**
 * The CDP target id behind a Playwright page, so a tab made by raw CDP can be matched to the `Page` Playwright hands back.
 *
 * A marker in the tab's start URL would be simpler and is wrong: a start URL carrying a fragment makes Chrome attach a second frame, and
 * every `aria-ref` in the agent's snapshots then gains an `f1` prefix (measured on Chrome 153 — `about:blank` gives `e2`, `about:blank#x`
 * gives `f1e2`).
 */
export async function targetIdOf(context: BrowserContext, page: Page): Promise<string | undefined> {
  const cdp = await context.newCDPSession(page).catch(() => undefined);
  if (!cdp) return undefined;
  try {
    return (await cdp.send('Target.getTargetInfo')).targetInfo.targetId;
  } catch {
    return undefined;
  } finally {
    // Not awaited: detaching waits for a JS dialog on the tab to close (TabDriver ATTACH_WAIT_MS), and a popup that opens with an alert
    // must still be matched to its tab, so the view can show that alert.
    void cdp.detach().catch(() => undefined);
  }
}

interface PlaywrightInternals {
  /** Playwright's browser-level (root) DevTools session. */
  root: { send(method: string, params?: object): Promise<unknown> };
  /** Playwright's own session on the page's target. */
  sessionId: string;
  targetId: string;
}

/**
 * The server-side objects behind a client `Page` of the in-process playwright-core (pinned at 1.63.0: `Connection.toImpl`, the chromium
 * `CRPage` delegate, its main frame session and its browser's root session). Private API, so every field is checked: undefined when any is
 * not there (another playwright-core), and nothing is touched.
 */
function playwrightInternals(page: Page): PlaywrightInternals | undefined {
  try {
    type Cr = { _targetId?: unknown; _mainFrameSession?: { _client?: { _sessionId?: unknown } }; _browserContext?: { _browser?: { _session?: { send?: unknown } } } };
    const connection = (page as unknown as { _connection?: { toImpl?: (o: unknown) => { delegate?: Cr } | undefined } })._connection;
    const cr = connection?.toImpl?.(page)?.delegate;
    const targetId = cr?._targetId;
    const sessionId = cr?._mainFrameSession?._client?._sessionId;
    const root = cr?._browserContext?._browser?._session;
    if (typeof targetId !== 'string' || typeof sessionId !== 'string' || !root || typeof root.send !== 'function') return undefined;
    return { root: root as PlaywrightInternals['root'], sessionId, targetId };
  } catch {
    return undefined;
  }
}

/**
 * A live Playwright page for a tab whose renderer crashed and that a navigation has brought back since (a reload, the owner's or the
 * agent's). Playwright marks a page's DevTools session crashed for good when its renderer dies, so every call on that `Page` fails ("Target
 * crashed") even once the tab shows a page again — and it makes a `Page` only when its browser-level session attaches to a target, which
 * its public API never does again for one it holds (measured on Chrome 153 with playwright-core 1.63, TF 5.14 [E]). So Playwright's own
 * session is detached from the target and attached again: Playwright closes the dead page and reports a new one for the SAME target —
 * the same tab id, history and document (3–45 ms). Nothing is activated. Rejects, having detached nothing, when playwright-core's
 * internals are not what this was written against.
 */
export async function reattachPage(page: Page): Promise<Page> {
  const internals = playwrightInternals(page);
  if (!internals) throw new Error('This playwright-core cannot reconnect to a tab.');
  const context = page.context();
  let onPage: ((p: Page) => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const found = new Promise<Page>((resolve, reject) => {
    onPage = (p: Page) => {
      void targetIdOf(context, p).then((id) => {
        if (id === internals.targetId) resolve(p);
      });
    };
    context.on('page', onPage);
    timer = setTimeout(() => reject(new Error('Chrome did not hand the tab back.')), REATTACH_MS);
  });
  found.catch(() => undefined);
  try {
    // Playwright hears its session go (Target.detachedFromTarget) and closes the dead page; only then may it attach again (one page per
    // target, or it asserts).
    const closed = page.isClosed() ? Promise.resolve() : new Promise<void>((resolve) => page.once('close', () => resolve()));
    await internals.root.send('Target.detachFromTarget', { sessionId: internals.sessionId });
    await Promise.race([closed, found.then(() => undefined, () => undefined)]);
    await internals.root.send('Target.attachToTarget', { targetId: internals.targetId, flatten: true });
    return await found;
  } finally {
    if (timer) clearTimeout(timer);
    if (onPage) context.off('page', onPage);
  }
}

const within = <T>(p: Promise<T>, ms: number): Promise<T | undefined> => new Promise((resolve) => {
  const t = setTimeout(() => resolve(undefined), ms);
  p.then((v) => {
    clearTimeout(t);
    resolve(v);
  }, () => {
    clearTimeout(t);
    resolve(undefined);
  });
});

/** How the agent's navigate brings a crashed tab back (recover). */
export type RecoverHow = 'reload' | 'back' | 'forward' | { url: string };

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
export async function openBackgroundPage(context: BrowserContext): Promise<{ page: Page; targetId?: string }> {
  const browser = context.browser();
  // No browser-level session to ask: a tab that takes the focus beats no tab at all (the one allowed newPage, noFocusTheft.test.ts).
  if (!browser) return { page: await context.newPage() };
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
    return { page: await arrived, targetId: wanted };
  } finally {
    if (timer) clearTimeout(timer);
    context.off('page', onPage);
    await cdp.detach().catch(() => undefined);
  }
}

export class BrowserSession {
  private pages: Page[] = [];
  private current?: Page;
  /** Set by close(): a call still running for the conversation opens no tab, and a late popup closes. */
  private released = false;
  private readonly consoles = new WeakMap<Page, ConsoleEntry[]>();
  private readonly dialogs = new WeakMap<Page, DialogEntry>();
  private readonly choosers = new WeakMap<Page, ChooserEntry>();
  private readonly openers = new WeakMap<Page, TabOpener>();
  private readonly ids = new WeakMap<Page, string>();
  private readonly resolving = new WeakMap<Page, Promise<void>>();
  private readonly ownerInputs = new WeakMap<Page, number>();
  private readonly ownerNavs = new WeakMap<Page, number>();
  private readonly navMarks = new WeakMap<Page, number>();
  /** Tabs the owner asked to close (beforeunload may keep them open; the bookkeeping happens when one really closes). */
  private readonly ownerClosing = new WeakSet<Page>();
  /** Tabs whose renderer crashed ("Aw, Snap!"), until a page loads there again. */
  private readonly crashedPages = new WeakSet<Page>();
  /** Playwright pages that heard their renderer crash: unusable for good, even once the tab is back (reattachPage replaces them). */
  private readonly dead = new WeakSet<Page>();
  /** Revivals in flight, by the dead page (one at a time per tab). */
  private readonly reviving = new Map<Page, Promise<Page | undefined>>();
  /** Dead pages being swapped for a live one: still the tab (openPages keeps them) though Playwright closed them. */
  private readonly replacing = new WeakSet<Page>();
  /** A revived tab's new page, by its old one (a call that started on the old page ends on the new one). */
  private readonly successors = new WeakMap<Page, Page>();
  /** How the owner answered each dialog they answered in MuxCode (true: OK / Leave), for the agent action that waited on it. */
  private readonly ownerAnswers = new WeakMap<Dialog, boolean>();
  /** The owner closed the agent's tab: the agent has no current tab until it opens or selects one (never a silent fallback). */
  private lostByOwner = false;
  private notices: string[] = [];
  private ownerTabsEpoch = 0;
  private agentSeenEpoch = 0;
  /** Browser tools running now (read-only ones run side by side, TF 5.14). */
  private agentRuns = 0;
  private tool?: string;
  /** Agent screenshots running, by tab (agentScreenshot). */
  private readonly shooting = new Map<Page, number>();
  private agentBeganAt = 0;

  constructor(
    readonly conversationId: string,
    readonly profileId: string,
    private readonly host: BrowserSessionHost,
    private readonly now: () => number = Date.now,
  ) {}

  // ---- tabs ----------------------------------------------------------------------------------------------------------------------------

  tabCount(): number {
    return this.openPages().length;
  }

  /** The session's open tabs, in the agent's numbering (a crashed tab whose page is being replaced counts: the tab is still there). */
  openPages(): Page[] {
    return this.pages.filter((p) => !p.isClosed() || this.replacing.has(p));
  }

  tabIdOf(page: Page): string | undefined {
    return this.ids.get(page);
  }

  pageById(tabId: string): Page | undefined {
    return this.openPages().find((p) => this.ids.get(p) === tabId);
  }

  openedByOf(page: Page): TabOpener {
    return this.openers.get(page) ?? 'agent';
  }

  /** The current tab (a new one when the session has none; after the owner closed the agent's tab, a new one too). */
  async page(): Promise<Page> {
    return this.currentPage() ?? this.openTab();
  }

  /**
   * The agent's current tab: undefined after the owner closed it (lostByOwner); else the current one while open; else the newest tab the
   * AGENT opened (a tab the owner opened is never taken implicitly, B5); else undefined. Never opens one.
   */
  currentPage(): Page | undefined {
    if (this.lostByOwner) return undefined;
    if (this.current && (!this.current.isClosed() || this.replacing.has(this.current))) return this.current;
    const agentTabs = this.openPages().filter((p) => this.openedByOf(p) === 'agent');
    this.current = agentTabs[agentTabs.length - 1];
    return this.current;
  }

  /** Whether the owner closed the tab the agent was working in (page tools say so rather than pick another). */
  get lostTabToOwner(): boolean {
    return this.lostByOwner;
  }

  /** The site of the current tab (undefined without one, or on a non-web page). */
  currentSite(): string | undefined {
    const page = this.currentPage();
    return page ? siteOf(page.url()) : undefined;
  }

  /**
   * A new blank tab, in the background, so working the browser never pulls Chrome in front of the owner (§5.19). The agent's becomes its
   * current tab; the owner's joins the session and leaves the agent's current tab alone.
   */
  async openTab(o: { by?: TabOpener } = {}): Promise<Page> {
    const by = o.by ?? 'agent';
    if (this.released) throw new Error(RELEASED);
    const context = await this.host.context();
    if (this.released) throw new Error(RELEASED);
    const { page, targetId } = await openBackgroundPage(context);
    if (this.released) {
      await page.close().catch(() => undefined);
      throw new Error(RELEASED);
    }
    if (targetId) this.ids.set(page, targetId);
    this.openers.set(page, by);
    if (by === 'agent') {
      // Current BEFORE track: `track` announces the change, and anything listening (the viewer) asks which tab is current.
      this.current = page;
      this.lostByOwner = false;
    } else {
      this.ownerTabsEpoch += 1;
      this.notice(NOTICE_TABS);
    }
    this.track(page, by);
    if (targetId) await this.host.prepareTab?.(page, targetId).catch(() => undefined);
    if (by === 'agent') this.host.changed('current', page);
    return page;
  }

  async tabs(): Promise<TabInfo[]> {
    const open = this.openPages();
    const viewing = this.host.viewedTabId?.();
    return Promise.all(open.map(async (p, index) => {
      const id = this.ids.get(p);
      return {
        index, title: await p.title().catch(() => ''), url: p.url(), current: p === this.currentPage(), openedBy: this.openedByOf(p),
        viewing: !!id && id === viewing, ...(id ? { id } : {}),
      };
    }));
  }

  /** The agent picks a tab by its number (a tab the owner opened too: explicit, and its site still needs approval for page tools). */
  selectTab(index: number): Page {
    const page = this.openPages()[index];
    if (!page) throw new Error(`There is no tab ${index}. Call tabs to list this session's tabs.`);
    this.current = page;
    this.lostByOwner = false;
    this.host.changed('current', page);   // which tab is current is a change like any other: the viewer follows it (§5.19a)
    return page;
  }

  /**
   * The agent closes a tab (its current one by default). Never one the owner opened: it may hold their unsaved work, and closing it
   * skips its "Leave site?" (only the owner's own close runs beforeunload), so the agent is told to ask them instead.
   */
  async closeTab(index?: number): Promise<void> {
    const open = this.openPages();
    const page = index === undefined ? this.currentPage() : open[index];
    if (!page || page.isClosed()) throw new Error(index === undefined ? 'No tab is open.' : `There is no tab ${index}.`);
    if (this.openedByOf(page) === 'user') throw new Error(USER_TAB_CLOSE_REFUSED);
    await page.close();
  }

  /**
   * The owner closes a tab from MuxCode. The page's beforeunload runs (a "Leave site?" prompt may keep it open); what closing means for
   * the agent is settled when it really closes. Returns false for a tab that is already gone.
   */
  async closeTabById(tabId: string): Promise<boolean> {
    const page = this.pageById(tabId);
    if (!page) return false;
    this.markOwnerNav(page);
    this.ownerClosing.add(page);
    // A page whose renderer crashed has no beforeunload to run, and Playwright asks for one over the page's own (dead) session: that
    // resolves and closes nothing (measured on Chrome 153). Closed from the browser side instead.
    await page.close({ runBeforeUnload: !this.dead.has(page) }).catch(() => undefined);
    return true;
  }

  /** Whether the tab is one of this session's. */
  owns(page: Page): boolean {
    return this.pages.includes(page);
  }

  consoleOf(page: Page): ConsoleEntry[] {
    return this.consoles.get(page) ?? [];
  }

  // ---- the agent's calls -----------------------------------------------------------------------------------------------------------------

  /**
   * An agent screenshot of `page` (Playwright's). Measured on Chrome 153 (TF 5.14 [E]): a screenshot the viewer takes of the same tab while
   * it runs leaves the page at the wrong size when both answer — the size before a change made meanwhile, or even half the size (the
   * agent's CSS-pixel scale). So it waits for a viewer screenshot in flight, and the viewer starts none while it runs (isShooting).
   */
  async agentScreenshot<T>(page: Page, take: () => Promise<T>): Promise<T> {
    this.shooting.set(page, (this.shooting.get(page) ?? 0) + 1);
    try {
      await this.host.screenshotIdle?.(page);
      return await take();
    } finally {
      const left = (this.shooting.get(page) ?? 1) - 1;
      if (left > 0) this.shooting.set(page, left);
      else this.shooting.delete(page);
    }
  }

  /** An agent screenshot of `page` runs now. */
  isShooting(page: Page): boolean {
    return this.shooting.has(page);
  }

  /** A browser tool starts (runBrowserTool). Never waits for anything: the viewer follows in parallel. */
  agentBegin(tool: string): void {
    this.agentRuns += 1;
    this.tool = tool;
    this.agentBeganAt = this.now();
    this.host.changed('state');
  }

  agentEnd(): void {
    this.agentRuns = Math.max(0, this.agentRuns - 1);
    if (this.agentRuns === 0) this.tool = undefined;
    this.host.changed('state');
  }

  get agentActive(): number {
    return this.agentRuns;
  }

  get agentTool(): string | undefined {
    return this.tool;
  }

  get agentStartedAt(): number {
    return this.agentBeganAt;
  }

  /** The owner's notes for the agent's next result (at most 5, each once), cleared as they are taken. */
  takeNotices(): string[] {
    const out = this.notices;
    this.notices = [];
    return out;
  }

  private notice(text: string): void {
    if (this.notices.includes(text)) return;
    this.notices.push(text);
    if (this.notices.length > NOTICES_MAX) this.notices.splice(0, this.notices.length - NOTICES_MAX);
  }

  /** The agent listed the tabs: its numbers are current again. */
  markTabsSeen(): void {
    this.agentSeenEpoch = this.ownerTabsEpoch;
  }

  /** The owner opened or closed tabs since the agent last listed them: its tab numbers may be stale. */
  tabsChangedByUser(): boolean {
    return this.ownerTabsEpoch !== this.agentSeenEpoch;
  }

  // ---- the owner's input -----------------------------------------------------------------------------------------------------------------

  /** The owner clicked, typed or scrolled in this tab (dialogs, popups and choosers right after are theirs). */
  markOwnerInput(page: Page): void {
    this.ownerInputs.set(page, this.now());
  }

  /** The owner navigated this tab (address bar, back / forward, reload, stop, close). */
  markOwnerNav(page: Page): void {
    this.ownerNavs.set(page, this.now());
    this.navMarks.set(page, (this.navMarks.get(page) ?? 0) + 1);
  }

  /** A mark of the owner's navigations of `page` so far (a counter: exact, where two clock readings can share a millisecond). */
  navMark(page: Page): number {
    return this.navMarks.get(page) ?? 0;
  }

  /** The owner sent this tab to `url`: the agent is told when it is its current tab. */
  ownerNavigated(page: Page, url: string): void {
    this.markOwnerNav(page);
    if (page === this.currentPage()) this.notice(noticeNavigated(url));
  }

  /** Whether the owner navigated `page` after `mark` (navMark) was taken: the mid-call guard of content-returning tools (TF 5.14). */
  ownerNavigatedSince(page: Page, mark: number): boolean {
    return this.navMark(page) > mark;
  }

  /**
   * Whether the owner clicked, typed or scrolled in `page` at or after `since` (epoch ms). A link the owner clicks navigates without
   * going through ownerNavigated, so the mid-call guard also asks this (with the site the call started on).
   */
  ownerTouchedSince(page: Page, since: number): boolean {
    return (this.ownerInputs.get(page) ?? 0) >= since;
  }

  private ownerLatest(page: Page): number {
    return Math.max(this.ownerInputs.get(page) ?? 0, this.ownerNavs.get(page) ?? 0);
  }

  /**
   * Whose action opened a dialog, popup or file chooser on `page`: the agent's when a tool runs that began after the owner's last input
   * there; the owner's when they acted there in the last 3 s; else the agent's (a page's own timer: the agent may answer it, as before).
   */
  originOf(page: Page): 'user' | 'agent' {
    const owner = this.ownerLatest(page);
    if (this.agentRuns > 0 && owner < this.agentBeganAt) return 'agent';
    if (owner > 0 && this.now() - owner <= OWNER_ORIGIN_MS) return 'user';
    return 'agent';
  }

  // ---- prompts ---------------------------------------------------------------------------------------------------------------------------

  dialogOf(page: Page): Dialog | undefined {
    return this.dialogs.get(page)?.dialog;
  }

  dialogEntry(page: Page): DialogEntry | undefined {
    return this.dialogs.get(page);
  }

  /**
   * The dialog was answered (handle_dialog, or the owner in MuxCode — `ownerAccepted` says how): the in-app card goes away. The owner's
   * answer is kept for the agent action that waited on it (a "Leave site?" on their tab: browserTools says whether they stayed).
   */
  clearDialog(page: Page, ownerAccepted?: boolean): void {
    const entry = this.dialogs.get(page);
    if (!entry) return;
    this.dialogs.delete(page);
    if (ownerAccepted !== undefined) this.ownerAnswers.set(entry.dialog, ownerAccepted);
    this.host.dialogClosed?.(page);
    this.host.changed('state', page);
  }

  /** How the owner answered `dialog` in MuxCode (true: OK / Leave); undefined while unanswered, or answered otherwise. */
  ownerAnswerOf(dialog: Dialog): boolean | undefined {
    return this.ownerAnswers.get(dialog);
  }

  // ---- crashes ---------------------------------------------------------------------------------------------------------------------------

  /** Whether the tab's renderer crashed and nothing has loaded there since. */
  crashedOf(page: Page): boolean {
    return this.crashedPages.has(page);
  }

  /**
   * The tab crashed (Playwright's `crash`, or the viewer's Inspector.targetCrashed), or loaded a page again. Announced only on change. A
   * page again on a tab whose Playwright page heard the crash gets a live one (revive), so the agent's tools work there again.
   */
  setCrashed(page: Page, crashed: boolean): void {
    if (crashed !== this.crashedPages.has(page) && !(crashed && !this.owns(page))) {
      if (crashed) this.crashedPages.add(page);
      else this.crashedPages.delete(page);
      this.host.changed('state', page);
    }
    if (!crashed && this.dead.has(page) && !this.released) void this.revive(page);
  }

  /** Whether Playwright's page for the tab heard its renderer crash (every call on it fails; revive replaces it once the tab is back). */
  isDead(page: Page): boolean {
    return this.dead.has(page);
  }

  /** The page a tab has now: `page` itself, or the live one that replaced it (revive). */
  latest(page: Page): Page {
    let p = page;
    for (let next = this.successors.get(p); next; next = this.successors.get(p)) p = next;
    return p;
  }

  /**
   * A usable Playwright page for the tab: `page` while its Playwright page is alive; for one that heard a crash and is back, a live one for
   * the same target (reattachPage), which takes its place — the same tab id, opener, position and agent's-tab status. Undefined while the
   * tab is still crashed (nothing to attach to: recover loads a page first), or when Playwright could not be reconnected.
   */
  async revive(page: Page): Promise<Page | undefined> {
    const now = this.latest(page);
    if (!this.dead.has(now)) return now;
    if (this.crashedPages.has(now) || this.released || !this.pages.includes(now)) return undefined;
    let pending = this.reviving.get(now);
    if (!pending) {
      // In the map before the reattach starts: Playwright reports the new page to its opener as a popup meanwhile (listen's popup).
      let start!: (p: Promise<Page | undefined>) => void;
      pending = new Promise<Page | undefined>((resolve) => { start = resolve; });
      this.reviving.set(now, pending);
      start(this.replace(now).finally(() => this.reviving.delete(now)));
    }
    return pending;
  }

  private async replace(old: Page): Promise<Page | undefined> {
    this.replacing.add(old);
    let fresh: Page | undefined;
    try {
      fresh = await (this.host.reattach ?? reattachPage)(old);
    } catch {
      fresh = undefined;
    }
    this.replacing.delete(old);
    const at = this.pages.indexOf(old);
    if (!fresh || at < 0 || this.released) {
      if (fresh) void fresh.close().catch(() => undefined);   // the session let go of its tabs meanwhile
      if (old.isClosed() && at >= 0) {
        // Playwright let go of the tab and did not take it back: nothing can drive it now, so it closes rather than linger unseen.
        const id = this.ids.get(old);
        const browser = old.context().browser();
        if (id && browser) {
          void browser.newBrowserCDPSession().then(async (cdp) => {
            await cdp.send('Target.closeTarget', { targetId: id }).catch(() => undefined);
            await cdp.detach().catch(() => undefined);
          }, () => undefined);
        }
        this.closed(old);
      }
      return undefined;
    }
    this.pages[at] = fresh;
    this.successors.set(old, fresh);
    const id = this.ids.get(old);
    if (id) this.ids.set(fresh, id);
    this.openers.set(fresh, this.openedByOf(old));
    for (const marks of [this.ownerInputs, this.ownerNavs, this.navMarks]) {
      const v = marks.get(old);
      if (v !== undefined) marks.set(fresh, v);
    }
    if (this.current === old) this.current = fresh;
    this.listen(fresh);
    this.host.replaced?.(old, fresh);
    this.host.changed('tabs', fresh);
    return fresh;
  }

  /**
   * Brings a crashed tab back the way the agent's navigate asked — Chrome's own reload, a history entry or a new URL, sent over a DevTools
   * session of its own (Playwright's page for the tab is dead) — and returns the live page for it (revive). A tab that is not crashed, or
   * is already back, only gets its live page. Rejects with CRASHED_UNREACHABLE when Playwright cannot be reconnected, and with Chrome's
   * error for a URL that could not be opened.
   */
  async recover(page: Page, how: RecoverHow): Promise<Page> {
    const tab = this.latest(page);
    if (this.dead.has(tab) && this.crashedPages.has(tab)) {
      const cdp = await tab.context().newCDPSession(tab);
      let came = false;
      let failure: string | undefined;
      try {
        await within(cdp.send('Inspector.enable'), 1_000);
        const back = new Promise<void>((resolve) => cdp.once('Inspector.targetReloadedAfterCrash', () => resolve()));
        if (how === 'reload') {
          await cdp.send('Page.reload');
        } else if (how === 'back' || how === 'forward') {
          const h = await cdp.send('Page.getNavigationHistory');
          const entry = h.entries[h.currentIndex + (how === 'back' ? -1 : 1)];
          if (!entry) throw new Error(`There is no page to go ${how} to.`);
          await cdp.send('Page.navigateToHistoryEntry', { entryId: entry.id });
        } else {
          // A URL that fails still brings the tab back, on Chrome's error page: that is waited for too, then the error is Chrome's.
          const r = await cdp.send('Page.navigate', { url: how.url });
          if (r.errorText) failure = `${r.errorText} at ${how.url}`;
        }
        came = (await within(back.then(() => true), RECOVER_MS)) === true;
      } finally {
        void cdp.detach().catch(() => undefined);
      }
      if (!came) throw new Error(CRASHED_TAB);
      this.setCrashed(tab, false);   // revives it
      if (failure) {
        await this.revive(tab);
        throw new Error(failure);
      }
    }
    const live = await this.revive(tab);
    if (!live) throw new Error(this.crashedPages.has(tab) ? CRASHED_TAB : CRASHED_UNREACHABLE);
    return live;
  }

  chooserOf(page: Page): ChooserEntry | undefined {
    return this.choosers.get(page);
  }

  clearChooser(page: Page): void {
    if (this.choosers.delete(page)) this.host.changed('state', page);
  }

  /** The dialog or file chooser the tab shows the owner (the <select> prompt lives in the viewer's TabDriver). */
  promptOf(page: Page): BrowserPrompt | undefined {
    const d = this.dialogs.get(page);
    if (d) {
      const type = d.dialog.type() as 'alert' | 'confirm' | 'prompt' | 'beforeunload';
      const def = type === 'prompt' ? d.dialog.defaultValue() : '';
      return { kind: 'dialog', id: d.id, type, message: d.dialog.message().slice(0, 10_000), ...(type === 'prompt' ? { defaultValue: def } : {}), from: d.from };
    }
    const c = this.choosers.get(page);
    if (c) return { kind: 'files', id: c.id, multiple: c.chooser.isMultiple() };
    return undefined;
  }

  /** Whether a dialog or chooser from the owner's own action waits for them on one of the tabs (B9's `waiting`). */
  ownerPromptWaiting(): boolean {
    return this.openPages().some((p) => this.dialogs.get(p)?.from === 'user' || this.choosers.has(p));
  }

  // ---- lifecycle ------------------------------------------------------------------------------------------------------------------------

  /** The Chrome went away: the session's tabs are gone. */
  forgetAll(): void {
    this.pages = [];
    this.current = undefined;
    this.lostByOwner = false;
  }

  async close(): Promise<void> {
    this.released = true;
    const pages = this.openPages();
    this.forgetAll();
    await Promise.all(pages.map((p) => p.close().catch(() => undefined)));
  }

  private track(page: Page, by: TabOpener): void {
    if (this.pages.includes(page)) return;
    if (this.released) {   // a popup of a tab that closed with the session
      void page.close().catch(() => undefined);
      return;
    }
    this.pages.push(page);
    if (!this.openers.has(page)) this.openers.set(page, by);
    this.listen(page);
    if (!this.ids.has(page)) void this.resolveId(page);
    this.host.changed('tabs', page);
  }

  /** The tab's page events: its console, crash, dialogs, file choosers, navigations, popups and closing. */
  private listen(page: Page): void {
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
    // The renderer crashed: the view says so (nothing else would: the screencast just stops). Playwright's page stays unusable after it,
    // even once a reload from the viewer's own session brings the tab back (measured on Chrome 153): once the tab is back, revive swaps in
    // a live page for the same target.
    page.on('crash', () => {
      this.dead.add(page);
      this.setCrashed(page, true);
    });
    // A dialog waits for its answer (Playwright would dismiss it without a listener). The agent's own "Leave site?" never waits; the
    // owner's is theirs to answer in MuxCode, like every dialog their own action opened (TF 5.14). A "Leave site?" on a tab the OWNER
    // opened is theirs too, whoever's action raised it: it guards their unsaved work, and the agent's action waits for their answer
    // (browserTools withDialog) instead of it being accepted for them.
    page.on('dialog', (dialog: Dialog) => {
      const leaving = dialog.type() === 'beforeunload';
      const from = leaving && this.openedByOf(page) === 'user' ? 'user' : this.originOf(page);
      if (leaving && from === 'agent') {
        void dialog.accept().catch(() => undefined);
        return;
      }
      this.dialogs.set(page, { dialog, id: randomUUID(), from });
      this.host.dialogOpened?.(page);
      this.host.changed('state', page);
    });
    // Listening makes Playwright intercept every file chooser on the page: none ever opens a native panel (in a visible Chrome that would
    // take the owner's focus). The owner's is answered with MuxCode's own open panel; the agent uses upload_file, so its is dropped.
    page.on('filechooser', (chooser: FileChooser) => {
      if (this.originOf(page) !== 'user') return;
      this.choosers.set(page, { chooser, id: randomUUID() });
      this.host.changed('state', page);
    });
    // The tab moved on: Chrome closed the old document's dialog itself, and the console starts over for the new document — including a
    // reload of the same URL. Playwright reports a page's own route changes (pushState) as `framenavigated` too, and those deliver no
    // `domcontentloaded`, so what the live document logged survives them: the messages before the commit go only once the new page loads.
    let cutAt: number | undefined;
    page.on('framenavigated', (frame: Frame) => {
      if (frame !== page.mainFrame()) return;
      if (this.dialogs.delete(page)) this.host.dialogClosed?.(page);
      this.choosers.delete(page);
      this.setCrashed(page, false);
      cutAt = log.length;
      this.host.changed('nav', page);
    });
    page.on('domcontentloaded', () => {
      if (cutAt === undefined) return;
      log.splice(0, cutAt);
      cutAt = undefined;
    });
    page.on('popup', (popup: Page) => {
      if (this.released) {
        this.track(popup, 'agent');   // closes it
        return;
      }
      // The agent's click opened it (a tool runs that began after the owner last touched the opener): its current tab, as before. Any
      // other popup is the owner's: it joins the tabs, is shown to them at once, and the agent's current tab stays put.
      const owner = this.ownerLatest(page);
      const byAgent = this.agentRuns > 0 && owner < this.agentBeganAt;
      // A revived tab that was a popup is reported to its opener as one again (Playwright, on attaching to it): it is the same tab, and
      // it joins nothing. Which page is the revived one is known once its revival ends.
      if (this.reviving.size) void Promise.allSettled([...this.reviving.values()]).then(() => this.joinPopup(popup, byAgent));
      else this.joinPopup(popup, byAgent);
    });
    page.on('close', () => {
      if (!this.replacing.has(page)) this.closed(page);
    });
  }

  /** A popup of one of the session's tabs joins it: the agent's becomes its current tab, the owner's is shown to them. */
  private joinPopup(popup: Page, byAgent: boolean): void {
    if (this.pages.includes(popup) || popup.isClosed()) return;
    if (this.released) {
      this.track(popup, 'agent');   // closes it
      return;
    }
    this.openers.set(popup, byAgent ? 'agent' : 'user');
    if (byAgent) {
      this.current = popup;
      this.lostByOwner = false;
    } else {
      this.ownerTabsEpoch += 1;
      this.notice(NOTICE_TABS);
    }
    this.track(popup, byAgent ? 'agent' : 'user');
    void this.resolveId(popup).then(() => {
      if (byAgent) this.host.changed('current', popup);
      else this.host.viewTab?.(popup);
    });
  }

  /** The tab closed: what that means for the agent (lostByOwner, its notes, its current tab). */
  private closed(page: Page): void {
    this.pages = this.pages.filter((p) => p !== page);
    if (this.dialogs.delete(page)) this.host.dialogClosed?.(page);
    this.choosers.delete(page);
    if (this.ownerClosing.has(page)) {
      this.ownerTabsEpoch += 1;
      if (page === this.current && !this.lostByOwner) {
        this.lostByOwner = true;
        this.current = undefined;
        this.notice(noticeClosed(page.url()));
      } else {
        this.notice(NOTICE_TABS);
      }
    } else if (this.current === page && !this.lostByOwner) {
      const agentTabs = this.openPages().filter((p) => this.openedByOf(p) === 'agent');
      this.current = agentTabs[agentTabs.length - 1];
    }
    this.host.changed('tabs', page);
  }

  /** A popup's target id arrives after the popup: the tab shows in the viewer once it is known. */
  private resolveId(page: Page): Promise<void> {
    if (this.ids.has(page)) return Promise.resolve();
    let pending = this.resolving.get(page);
    if (!pending) {
      pending = (async () => {
        const id = await targetIdOf(page.context(), page);
        if (!id || page.isClosed()) return;
        this.ids.set(page, id);
        this.host.changed('tabs', page);
      })();
      this.resolving.set(page, pending);
    }
    return pending;
  }
}
