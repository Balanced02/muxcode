// The agent browser's tools (ARCHITECTURE §5.19, TF 5.14): what `muxcode-browser` offers Claude, run on a session's own tabs with
// playwright-core. Pages are read as Playwright's AI aria snapshot (element refs like `ref=e12`, iframes included) and acted on through those
// refs. Every call reports the page it ended on. `siteFor` names the site a call reads or acts on, for MuxCode's per-site permission. A tool
// that reads or acts on page content runs only on the current tab, and only when that is a web page: a blank or other page has no site to
// approve (MuxCode allows such a call without asking), and a script there could still reach signed-in sites.

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Dialog, Locator, Page } from 'playwright-core';
import { BROWSER_UPLOAD_PATHS_MESSAGE, hostPortPrefix, isLoopbackHost, siteOf, uploadPaths } from '@shared/browser';
import { CRASHED_TAB, CRASHED_UNREACHABLE, OWNER_ORIGIN_MS, type BrowserSession } from './BrowserSession';
import type { McpContent, McpTool, McpToolResult } from './mcpServer';

export const SNAPSHOT_MAX_CHARS = 60_000;
export const EVALUATE_MAX_CHARS = 20_000;
/** type with slowly presses one key every 25 ms or so: longer text couldn't finish in time. */
export const TYPE_SLOWLY_MAX_CHARS = 1_500;
const ACTION_TIMEOUT_MS = 15_000;
const NAVIGATION_TIMEOUT_MS = 30_000;
const MAX_WAIT_S = 30;
/** How long an action that opened a tab waits for it (Playwright reports a new tab once its first response arrives). */
const NEW_TAB_WAIT_MS = 10_000;

export const BROWSER_INSTRUCTIONS = [
  "MuxCode's agent browser: a Chrome profile the user signed in to their tools with, so pages open already signed in.",
  'Open a web page with navigate (or open_tab with a url), read it with snapshot, and act with the element refs from the latest snapshot',
  '(click, type, select_option, hover). Take a screenshot when the layout or visuals matter. The user sees each site you act on and approves',
  "it once. upload_file only takes files inside the session's project folder.",
  'Never enter passwords or payment details; ask the user to sign in themselves.',
  'The user shares this browser: they can watch and use it in MuxCode and open their own tabs (tabs lists them, and the tab they are',
  'viewing). Notes at the top of a result say what they changed.',
].join(' ');

const OPEN_A_WEB_PAGE = 'Open a web page first with navigate or open_tab (with a url).';
/** The owner closed the tab the agent was working in (§5.19a): it is told, never moved to another tab silently. */
export const LOST_TAB = 'The user closed the tab you were working in. Use tabs and select_tab, or navigate / open_tab.';
export const USER_TABS_ONLY = `${OPEN_A_WEB_PAGE} The user's own tabs are listed by tabs; select_tab one to work in it.`;
export const TABS_CHANGED = 'The user opened or closed tabs since you last listed them, so tab numbers may have changed. Call tabs, then try again.';
export const USER_DIALOG_WAIT = 'Not done: the user has a dialog open on this tab; they answer it in MuxCode.';
export const USER_DIALOG_REFUSED = "That dialog came from the user's own action in the browser; they answer it in MuxCode.";
/** A "Leave site?" on a tab the owner opened: theirs to answer, whoever's action raised it. */
export const USER_LEAVE_REFUSED = 'That “Leave site?” dialog is on a tab the user opened; only they can answer it, in MuxCode.';
export const USER_LEAVE_WAITING = 'Not done: this tab was opened by the user and has unsaved changes. A “Leave site?” dialog is waiting for them in MuxCode; the page is left only if they choose Leave. Ask them, or work in your own tab (open_tab).';
export const USER_STAYED = 'Not done: the user chose to stay on this page (a “Leave site?” dialog on a tab they opened).';
/** How long an agent action waits for the owner to answer a "Leave site?" on their tab before saying it waits for them. */
export const LEAVE_CONFIRM_WAIT_MS = 15_000;
export const navigatedMidCall = (url: string) => `Not done: the user navigated this tab while the call ran (now ${url}). Call it again.`;
/** Tools that hand page content back: the owner navigating their tab mid-call voids the result (the site check ran when it started). */
const CONTENT_TOOLS: ReadonlySet<string> = new Set(['snapshot', 'screenshot', 'evaluate', 'console', 'wait_for']);

type Args = Record<string, unknown>;

export interface BrowserToolContext {
  /** Absolute folders upload_file may read from (the session's cwd and project path); without any, every upload is refused. */
  uploadRoots?: string[];
}

interface ToolDef extends McpTool {
  /**
   * The site the call reads or acts on. Undefined: it touches no page content (e.g. listing tabs), or it needs a web page and the current tab
   * isn't one (the run then refuses).
   */
  siteFor(args: Args, session: BrowserSession): string | undefined;
  /** Whether the call reads or acts on the current tab's content: it needs a web page, and waits while that shows a dialog. */
  onPage?(args: Args): boolean;
  run(session: BrowserSession, args: Args, ctx: BrowserToolContext): Promise<McpToolResult>;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const text = (t: string): McpContent => ({ type: 'text', text: t });
const ok = (...lines: string[]): McpToolResult => ({ content: [text(lines.filter(Boolean).join('\n'))] });

const REF_SCHEMA = { type: 'string', description: 'The element ref from the latest snapshot, e.g. "e12".' } as const;
const ELEMENT_SCHEMA = { type: 'string', description: 'A short description of the element, for the user (e.g. "Save button").' } as const;

const dialogLine = (dialog: Dialog) => `A ${dialog.type()} dialog is open: “${dialog.message()}”. Answer it with handle_dialog.`;
/** A dialog the owner's own action opened: theirs to answer, and its text is not the agent's to read (§5.19a). */
const USER_DIALOG_LINE = 'The user has a dialog open on this tab; they answer it in MuxCode.';

/** A "Leave site?" the owner answers on a tab they opened, whoever's action raised it (BrowserSession). */
const isOwnerLeave = (session: BrowserSession, page: Page, dialog: Dialog): boolean =>
  dialog.type() === 'beforeunload' && session.openedByOf(page) === 'user';

/** The line for a tab's open dialog, by whose action opened it. */
function openDialogLine(session: BrowserSession, page: Page): string | undefined {
  const entry = session.dialogEntry(page);
  if (!entry) return undefined;
  if (entry.from === 'user' && isOwnerLeave(session, page, entry.dialog)) return USER_LEAVE_WAITING;
  return entry.from === 'user' ? USER_DIALOG_LINE : dialogLine(entry.dialog);
}

/** "Page: <title> — <url>", plus an open dialog (the page can't be asked for its title while that shows), or its crash. */
async function pageLine(session: BrowserSession, page: Page): Promise<string> {
  if (session.crashedOf(page)) return `Page: ${page.url()}\n${CRASHED_TAB}`;
  const dialog = openDialogLine(session, page);
  const title = dialog ? '' : await page.title().catch(() => '');
  const lines = [`Page: ${title ? `${title} — ` : ''}${page.url()}`];
  if (dialog) lines.push(dialog);
  return lines.join('\n');
}

/** An http(s) URL for what the agent passed: a host without a scheme gets http:// on loopback (a local dev server rarely has TLS). */
function webUrl(url: string): string {
  const trimmed = url.trim();
  // "localhost:3000" and "app.example.com:8443/path" are a host and a port, not a "localhost:" scheme (the address bar reads it the same, D16).
  const hostPort = hostPortPrefix(trimmed);
  let withScheme = trimmed;
  if (hostPort || !/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    const host = /^(\[[^\]]*\]|[^/?#:]*)/.exec(trimmed)?.[1] ?? '';
    withScheme = `${isLoopbackHost(host) ? 'http' : 'https'}://${trimmed}`;
  }
  if (!siteOf(withScheme)) throw new Error(`Only web pages (http and https) can be opened: ${url}`);
  return withScheme;
}

/**
 * The session's current tab when it is a web page (a page tool never opens a tab). After the owner closed the agent's tab there is none,
 * and the agent is told so rather than moved to another tab; a tab the owner opened is never taken implicitly (B5).
 */
function webPage(session: BrowserSession): Page {
  const page = session.currentPage();
  if (!page && session.lostTabToOwner) throw new Error(LOST_TAB);
  if (!page && session.openPages().length > 0) throw new Error(USER_TABS_ONLY);
  if (!page || !siteOf(page.url())) throw new Error(OPEN_A_WEB_PAGE);
  return page;
}

/**
 * A tab's page as the tools can drive it. Playwright's page for a tab whose renderer crashed stays dead even once the tab is back (TF 5.14
 * [E]): while the tab is still crashed the agent is told what to do (CRASHED_TAB); once a reload or any page load brought it back, a
 * live page for the same tab takes the dead one's place (BrowserSession.revive).
 */
async function alive(session: BrowserSession, page: Page): Promise<Page> {
  if (!session.isDead(page)) return page;
  if (session.crashedOf(page)) throw new Error(CRASHED_TAB);
  const live = await session.revive(page);
  if (!live) throw new Error(session.crashedOf(page) ? CRASHED_TAB : CRASHED_UNREACHABLE);
  return live;
}

/** The session's current tab when it is a web page (webPage), as the tools can drive it (alive). */
const livePage = (session: BrowserSession): Promise<Page> => alive(session, webPage(session));

/** A crashed tab (its Playwright page heard it, and nothing has loaded there since): navigate brings it back (BrowserSession.recover). */
const crashed = (session: BrowserSession, page: Page): boolean => session.isDead(page) && session.crashedOf(page);

function refLocator(page: Page, ref: unknown): Locator {
  const r = str(ref).trim();
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(r)) throw new Error('A ref from the latest snapshot is required (e.g. "e12").');
  return page.locator(`aria-ref=${r}`);
}

/**
 * Runs a page action that may open an alert, confirm or prompt: the action waits for the dialog's answer, so the call returns as soon as one
 * opens (pageLine then says so and handle_dialog answers it; the action finishes by itself after that). A page loading with an alert in it
 * is the same: its navigation waits for the answer.
 *
 * A "Leave site?" the agent's action raised on its own tab was accepted already (BrowserSession). One on a tab the OWNER opened is theirs
 * too: the action waits up to LEAVE_CONFIRM_WAIT_MS for their answer in MuxCode — Leave lets it finish (measured on Chrome 153: the
 * navigation then completes), Stay ends it with USER_STAYED (a goto rejects with net::ERR_ABORTED, a click resolves) — and otherwise returns
 * with the dialog still open, which pageLine reports (USER_LEAVE_WAITING). The action still finishes if they choose Leave later.
 */
async function withDialog(session: BrowserSession, page: Page, action: () => Promise<unknown>): Promise<void> {
  let listener: ((d: Dialog) => void) | undefined;
  const opened = new Promise<{ kind: 'dialog' } | { kind: 'leave'; dialog: Dialog }>((resolve) => {
    listener = (d: Dialog) => {
      if (d.type() !== 'beforeunload') resolve({ kind: 'dialog' });
      // The session's listener ran first (it was added when the tab joined): it kept this one for the owner.
      else if (session.dialogEntry(page)?.dialog === d && isOwnerLeave(session, page, d)) resolve({ kind: 'leave', dialog: d });
    };
    page.on('dialog', listener);
  });
  const done = action();
  try {
    const first = await Promise.race([done.then(() => ({ kind: 'done' as const })), opened]);
    if (first.kind === 'dialog') done.catch(() => undefined);
    if (first.kind !== 'leave') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      done.then(() => 'done' as const, (e: unknown) => ({ error: e })),
      new Promise<'waiting'>((resolve) => { timer = setTimeout(() => resolve('waiting'), LEAVE_CONFIRM_WAIT_MS); }),
    ]);
    clearTimeout(timer);
    if (outcome === 'waiting') {
      done.catch(() => undefined);   // still open: the caller's pageLine says the user must confirm
      return;
    }
    if (session.ownerAnswerOf(first.dialog) === false) throw new Error(USER_STAYED);
    if (outcome !== 'done') throw outcome.error;
  } finally {
    if (listener) page.off('dialog', listener);
  }
}

/** Waits briefly for a navigation an action may have started. */
async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded', { timeout: 5_000 }).catch(() => undefined);
}

/**
 * Counts Chrome's Page.windowOpen on a tab (its own DevTools session): it arrives before the action that opens a tab returns, while
 * Playwright's popup event waits for the new tab's first response. Undefined when the session can't be had.
 */
const windowOpens = new WeakMap<Page, Promise<{ count: number } | undefined>>();
function windowOpenCount(page: Page): Promise<{ count: number } | undefined> {
  let counter = windowOpens.get(page);
  if (!counter) {
    counter = (async () => {
      const cdp = await page.context().newCDPSession(page);
      const c = { count: 0 };
      cdp.on('Page.windowOpen', () => {
        c.count += 1;
      });
      await cdp.send('Page.enable');
      return c;
    })().catch(() => undefined);
    windowOpens.set(page, counter);
  }
  return counter;
}

/**
 * Runs an action that may open a dialog (withDialog) or a new tab (a target=_blank link, window.open, a form), and reports the tab the
 * session ended on: the new tab, once loaded, is the current one. Only an action Chrome says opened a tab waits for it.
 */
async function act(session: BrowserSession, page: Page, action: () => Promise<unknown>): Promise<string[]> {
  const counter = await windowOpenCount(page);
  const before = counter?.count ?? 0;
  let popup: Page | undefined;
  let arrived: (() => void) | undefined;
  const onPopup = (p: Page) => {
    popup ??= p;
    arrived?.();
  };
  page.on('popup', onPopup);
  try {
    await withDialog(session, page, action);
    if (session.dialogEntry(page)) return [await pageLine(session, page)];
    if (!popup && counter && counter.count > before) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, NEW_TAB_WAIT_MS);
        arrived = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  } finally {
    page.off('popup', onPopup);
  }
  if (popup) await popup.waitForLoadState('domcontentloaded', { timeout: 5_000 }).catch(() => undefined);
  else await settle(page);
  const now = session.currentPage() ?? page;
  // The current tab can also change because the action closed the one it ran on (a "Close" button): that is not a new tab.
  const moved = now === page ? '' : popup ? 'Opened a new tab (now the current tab).' : page.isClosed() ? 'That tab closed; this is the tab it left behind.' : '';
  return [moved, await pageLine(session, now)];
}

function describe(args: Args, fallback: string): string {
  const element = str(args.element).trim();
  return element ? `${element} (${str(args.ref)})` : fallback;
}

/**
 * The files upload_file may hand the page: absolute paths that are, with symlinks resolved, regular files inside one of the session's
 * folders. Anything else would let a page (or a prompt on it) take any file on the Mac.
 */
async function uploadableFiles(paths: string[], roots: string[]): Promise<string[]> {
  const realRoots = (await Promise.all(roots.filter((r) => path.isAbsolute(r)).map((r) => fsp.realpath(r).catch(() => undefined))))
    .filter((r): r is string => !!r);
  const inside = (p: string, rootList: string[]) => rootList.some((root) => p.startsWith(root.endsWith(path.sep) ? root : root + path.sep));
  const outside = (p: string) => new Error(`${p} is outside the session's project folder. Files to upload must be inside it: ask the user to copy the file there.`);
  return Promise.all(paths.map(async (p) => {
    if (!path.isAbsolute(p)) throw new Error(`Not an absolute path: ${p}`);
    // Outside every folder as written: refused before looking at the disk (nothing says what exists there).
    if (!inside(path.resolve(p), [...roots.filter((r) => path.isAbsolute(r)).map((r) => path.resolve(r)), ...realRoots])) throw outside(p);
    const real = await fsp.realpath(p).catch(() => undefined);
    if (!real) throw new Error(`No such file: ${p}`);
    if (!inside(real, realRoots)) throw outside(p);
    // The file itself, not a link to another one: the card names the path the model gave, so that must be what the page receives.
    const realDir = await fsp.realpath(path.dirname(p)).catch(() => undefined);
    if (!realDir || real !== path.join(realDir, path.basename(p))) {
      throw new Error(`${p} is a link to another file (${path.basename(real)}). Give that file's own path.`);
    }
    if (!(await fsp.stat(real).catch(() => undefined))?.isFile()) throw new Error(`Not a file: ${p}`);
    return real;
  }));
}

/** The current tab's site (undefined without a tab or on a page that isn't a web page, where page tools don't run). */
const pageSite = (_args: Args, session: BrowserSession) => session.currentSite();
const onPage = () => true;
const navAction = (args: Args): string => (['back', 'forward', 'reload'].includes(str(args.action)) ? str(args.action) : '');

/**
 * The tools, in the order the model sees them. With tool search on, the CLI defers every MCP tool behind ToolSearch (TF 5.14); only
 * navigate and snapshot load up front (`alwaysLoad`): nearly every use opens a page and reads it, the instructions name them first, and
 * together they cost the model about 160 tokens a turn (641 characters as the CLI sends them). Every other tool waits behind ToolSearch
 * with a `searchHint`, and the model fetches click, type and the rest by name once a snapshot gave it refs. Up front only in a
 * conversation that had the browser from its first request: on --resume 2.1.292 defers every tool its transcript's recorded tool set
 * lacks, alwaysLoad or not, so a profile picked mid-conversation (its process comes back with --resume) leaves all 18 behind ToolSearch
 * (TF 5.14).
 */
export const BROWSER_TOOLS: ToolDef[] = [
  {
    name: 'tabs',
    description: "Lists this session's browser tabs: index, title, URL and which one is current.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'List tabs', readOnlyHint: true },
    searchHint: "list the open browser tabs, the user's own and the one they are viewing",
    siteFor: () => undefined,
    async run(session) {
      const tabs = await session.tabs();
      session.markTabsSeen();
      if (!tabs.length) return ok('No tabs are open. Use navigate or open_tab to open a page.');
      return ok(...tabs.map((t) => `${t.current ? '*' : ' '} ${t.index}: ${t.title || '(untitled)'} — ${t.url}`
        + `${t.openedBy === 'user' ? ' (opened by the user)' : ''}${t.viewing ? ' (the user is viewing it)' : ''}`));
    },
  },
  {
    name: 'navigate',
    description: 'Opens a URL in the current tab (a new tab when the session has none). Use back, forward or reload with "action".',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: 'The http(s) URL to open.' }, action: { type: 'string', enum: ['back', 'forward', 'reload'] } },
      additionalProperties: false,
    },
    annotations: { title: 'Navigate', openWorldHint: true },
    alwaysLoad: true,
    siteFor: (args, session) => (!navAction(args) && str(args.url) ? siteOf(webUrl(str(args.url))) : pageSite(args, session)),
    onPage: (args) => !!navAction(args),
    async run(session, args) {
      const action = navAction(args);
      const options = { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS } as const;
      if (action) {
        const tab = webPage(session);
        if (crashed(session, tab)) {
          // The page crashed: Chrome's own reload (or history step) brings the tab back, and the tools get a live page for it.
          const page = await session.recover(tab, action as 'back' | 'forward' | 'reload');
          await page.waitForLoadState('domcontentloaded', { timeout: NAVIGATION_TIMEOUT_MS }).catch(() => undefined);
          return ok(await pageLine(session, page));
        }
        const page = await alive(session, tab);
        await withDialog(session, page, () => (action === 'back' ? page.goBack(options) : action === 'forward' ? page.goForward(options) : page.reload(options)));
        return ok(await pageLine(session, page));
      }
      if (!str(args.url)) throw new Error('Pass a url, or an action: back, forward or reload.');
      const url = webUrl(str(args.url));   // before a tab (or Chrome) opens for it
      const tab = await session.page();
      if (crashed(session, tab)) {
        // Opened straight from the crashed page (never a reload of it first: that could send a form again).
        const page = await session.recover(tab, { url });
        await page.waitForLoadState('domcontentloaded', { timeout: NAVIGATION_TIMEOUT_MS }).catch(() => undefined);
        return ok(await pageLine(session, page));
      }
      const page = await alive(session, tab);
      await withDialog(session, page, () => page.goto(url, options));
      return ok(await pageLine(session, page));
    },
  },
  {
    name: 'open_tab',
    description: 'Opens a new tab (optionally at a URL) and makes it the current tab.',
    inputSchema: { type: 'object', properties: { url: { type: 'string', description: 'The http(s) URL to open.' } }, additionalProperties: false },
    annotations: { title: 'Open a tab', openWorldHint: true },
    searchHint: 'start a fresh browser tab, blank or at a web page',
    siteFor: (args) => (str(args.url) ? siteOf(webUrl(str(args.url))) : undefined),
    async run(session, args) {
      const url = str(args.url) ? webUrl(str(args.url)) : undefined;
      const page = await session.openTab();
      if (url) await withDialog(session, page, () => page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS }));
      return ok(await pageLine(session, page));
    },
  },
  {
    name: 'select_tab',
    description: "Makes one of this session's tabs current (see tabs for the index).",
    inputSchema: { type: 'object', properties: { index: { type: 'number' } }, required: ['index'], additionalProperties: false },
    // Not read-only: the CLI runs read-only tools side by side (TF 5.14), and a read next to this one could land on either tab.
    annotations: { title: 'Switch tab' },
    searchHint: 'switch to another browser tab',
    siteFor: () => undefined,
    async run(session, args) {
      // Tab numbers the owner changed since the agent last listed them could point at another tab: refused until it lists them again.
      if (session.tabsChangedByUser()) throw new Error(TABS_CHANGED);
      // Deliberately no `bringToFront()`: this makes the tab current for the SESSION, and every tool works on a tab that is neither
      // Chrome's active one nor in a visible window. Raising it would take the owner's focus mid-turn (§5.19).
      const page = session.selectTab(num(args.index) ?? -1);
      return ok(await pageLine(session, crashed(session, page) ? page : await alive(session, page).catch(() => page)));
    },
  },
  {
    name: 'close_tab',
    description: "Closes one of this session's tabs (the current one by default).",
    inputSchema: { type: 'object', properties: { index: { type: 'number' } }, additionalProperties: false },
    annotations: { title: 'Close a tab', destructiveHint: false },
    searchHint: 'shut a browser tab you are done with',
    siteFor: () => undefined,
    async run(session, args) {
      if (num(args.index) !== undefined && session.tabsChangedByUser()) throw new Error(TABS_CHANGED);
      await session.closeTab(num(args.index));
      const tabs = await session.tabs();
      return ok('Closed the tab.', tabs.length ? `${tabs.length} tab${tabs.length === 1 ? '' : 's'} left.` : 'No tabs are open.');
    },
  },
  {
    name: 'snapshot',
    description: 'Reads the current page as an accessibility snapshot with element refs (ref=e12) to use with click, type, select_option and hover.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Read the page', readOnlyHint: true },
    alwaysLoad: true,
    siteFor: pageSite,
    onPage,
    async run(session) {
      const page = await livePage(session);
      const snap = await page.ariaSnapshot({ mode: 'ai', timeout: ACTION_TIMEOUT_MS });
      const cut = snap.length > SNAPSHOT_MAX_CHARS ? `${snap.slice(0, SNAPSHOT_MAX_CHARS)}\n… (snapshot cut at ${SNAPSHOT_MAX_CHARS} characters)` : snap;
      return ok(await pageLine(session, page), '', cut);
    },
  },
  {
    name: 'click',
    description: 'Clicks an element by its ref from the latest snapshot.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: REF_SCHEMA, element: ELEMENT_SCHEMA, double: { type: 'boolean' },
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
        modifiers: { type: 'array', items: { type: 'string', enum: ['Alt', 'Control', 'Meta', 'Shift'] } },
      },
      required: ['ref'], additionalProperties: false,
    },
    annotations: { title: 'Click' },
    searchHint: 'click a link or button on a web page',
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = await livePage(session);
      const button = str(args.button) as 'left' | 'right' | 'middle' | '';
      const modifiers = Array.isArray(args.modifiers) ? args.modifiers.filter((m): m is 'Alt' | 'Control' | 'Meta' | 'Shift' => ['Alt', 'Control', 'Meta', 'Shift'].includes(String(m))) : [];
      const target = refLocator(page, args.ref);
      const ended = await act(session, page, () => (args.double === true
        ? target.dblclick({ timeout: ACTION_TIMEOUT_MS, ...(button ? { button } : {}), modifiers })
        : target.click({ timeout: ACTION_TIMEOUT_MS, ...(button ? { button } : {}), modifiers })));
      return ok(`Clicked ${describe(args, str(args.ref))}.`, ...ended);
    },
  },
  {
    name: 'type',
    description: 'Types text into an editable element by its ref (replacing what it holds); submit presses Enter afterwards.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: REF_SCHEMA, element: ELEMENT_SCHEMA, text: { type: 'string' }, submit: { type: 'boolean' },
        slowly: { type: 'boolean', description: `Type one key at a time (for fields that react to each key; at most ${TYPE_SLOWLY_MAX_CHARS} characters).` },
      },
      required: ['ref', 'text'], additionalProperties: false,
    },
    annotations: { title: 'Type' },
    searchHint: 'fill in a text field or form input on a web page',
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = await livePage(session);
      const target = refLocator(page, args.ref);
      const value = str(args.text);
      if (args.slowly === true) {
        const length = [...value].length;
        // Checked before the field is emptied: a run that can't finish would leave it half typed.
        if (length > TYPE_SLOWLY_MAX_CHARS) {
          throw new Error(`The text is too long to type slowly (${length} characters, at most ${TYPE_SLOWLY_MAX_CHARS}). Type it without slowly.`);
        }
        await target.fill('', { timeout: ACTION_TIMEOUT_MS });
        // One timeout covers the whole run: it grows with the text.
        await target.pressSequentially(value, { delay: 25, timeout: Math.min(ACTION_TIMEOUT_MS + length * 50, 100_000) });
      } else {
        await target.fill(value, { timeout: ACTION_TIMEOUT_MS });
      }
      if (args.submit !== true) return ok(`Typed into ${describe(args, str(args.ref))}.`, await pageLine(session, page));
      const ended = await act(session, page, () => target.press('Enter', { timeout: ACTION_TIMEOUT_MS }));
      return ok(`Typed into ${describe(args, str(args.ref))} and pressed Enter.`, ...ended);
    },
  },
  {
    name: 'press_key',
    description: 'Presses a key or a combination in the current tab, e.g. "Enter", "Escape", "ArrowDown", "Meta+A".',
    inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'], additionalProperties: false },
    annotations: { title: 'Press a key' },
    searchHint: 'press Enter, Escape, Tab or a keyboard shortcut on a web page',
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = await livePage(session);
      if (!str(args.key).trim()) throw new Error('A key is required.');
      const ended = await act(session, page, () => page.keyboard.press(str(args.key).trim()));
      return ok(`Pressed ${str(args.key).trim()}.`, ...ended);
    },
  },
  {
    name: 'select_option',
    description: 'Selects one or more options in a <select> by its ref (option values or labels).',
    inputSchema: {
      type: 'object',
      properties: { ref: REF_SCHEMA, element: ELEMENT_SCHEMA, values: { type: 'array', items: { type: 'string' } } },
      required: ['ref', 'values'], additionalProperties: false,
    },
    annotations: { title: 'Select an option' },
    searchHint: 'choose from a dropdown menu on a web page',
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = await livePage(session);
      const values = Array.isArray(args.values) ? args.values.map(String) : [];
      if (!values.length) throw new Error('At least one value is required.');
      let picked: string[] = values;
      const ended = await act(session, page, async () => {
        picked = await refLocator(page, args.ref).selectOption(values, { timeout: ACTION_TIMEOUT_MS });
      });
      return ok(`Selected ${picked.join(', ')} in ${describe(args, str(args.ref))}.`, ...ended);
    },
  },
  {
    name: 'hover',
    description: 'Moves the mouse over an element by its ref.',
    inputSchema: { type: 'object', properties: { ref: REF_SCHEMA, element: ELEMENT_SCHEMA }, required: ['ref'], additionalProperties: false },
    annotations: { title: 'Hover' },
    searchHint: 'mouse over an element on a web page to show a tooltip or menu',
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = await livePage(session);
      await refLocator(page, args.ref).hover({ timeout: ACTION_TIMEOUT_MS });
      return ok(`Hovered ${describe(args, str(args.ref))}.`, await pageLine(session, page));
    },
  },
  {
    name: 'scroll',
    description: 'Scrolls the current tab up or down (default 600 pixels), or scrolls an element by its ref into view.',
    inputSchema: {
      type: 'object',
      properties: { direction: { type: 'string', enum: ['up', 'down'] }, amount: { type: 'number' }, ref: REF_SCHEMA },
      additionalProperties: false,
    },
    // Not read-only: it changes what a screenshot next to it would show.
    annotations: { title: 'Scroll' },
    searchHint: 'scroll a web page down or up',
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = await livePage(session);
      if (str(args.ref)) {
        await refLocator(page, args.ref).scrollIntoViewIfNeeded({ timeout: ACTION_TIMEOUT_MS });
        return ok(`Scrolled ${str(args.ref)} into view.`, await pageLine(session, page));
      }
      const amount = Math.min(Math.max(num(args.amount) ?? 600, 1), 20_000);
      await page.mouse.wheel(0, str(args.direction) === 'up' ? -amount : amount);
      return ok(`Scrolled ${str(args.direction) === 'up' ? 'up' : 'down'} ${amount} pixels.`, await pageLine(session, page));
    },
  },
  {
    name: 'screenshot',
    description: 'Takes a screenshot of the current tab (the visible part, the full page, or one element by its ref).',
    inputSchema: { type: 'object', properties: { fullPage: { type: 'boolean' }, ref: REF_SCHEMA }, additionalProperties: false },
    annotations: { title: 'Screenshot', readOnlyHint: true },
    searchHint: 'capture an image of a web page',
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = await livePage(session);
      // CSS pixels always: a headless Chrome renders at the Mac's display scale (chrome.ts), and a 1000×700 page would otherwise come
      // back as 2000×1400 (TF 5.14 [E]).
      // Never alongside a screenshot of the in-app browser's own (BrowserSession.agentScreenshot): together they leave the page's size wrong.
      const shot = await session.agentScreenshot(page, () => (str(args.ref)
        ? refLocator(page, args.ref).screenshot({ type: 'jpeg', quality: 80, scale: 'css', timeout: ACTION_TIMEOUT_MS })
        : page.screenshot({ type: 'jpeg', quality: 80, scale: 'css', fullPage: args.fullPage === true, timeout: ACTION_TIMEOUT_MS })));
      return { content: [text(await pageLine(session, page)), { type: 'image', data: shot.toString('base64'), mimeType: 'image/jpeg' }] };
    },
  },
  {
    name: 'wait_for',
    description: 'Waits until text appears, until text is gone, or for a number of seconds (at most 30).',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' }, textGone: { type: 'string' }, seconds: { type: 'number' } },
      additionalProperties: false,
    },
    // Not read-only: a wait is meant to hold up the call after it, which the CLI would otherwise run alongside.
    annotations: { title: 'Wait' },
    searchHint: 'wait for a web page to load, or for text to appear or disappear',
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = await livePage(session);
      const seconds = Math.min(Math.max(num(args.seconds) ?? 0, 0), MAX_WAIT_S);
      if (str(args.text)) {
        await page.getByText(str(args.text)).first().waitFor({ state: 'visible', timeout: (seconds || 10) * 1000 });
        return ok(`“${str(args.text)}” is on the page.`, await pageLine(session, page));
      }
      if (str(args.textGone)) {
        await page.getByText(str(args.textGone)).first().waitFor({ state: 'hidden', timeout: (seconds || 10) * 1000 });
        return ok(`“${str(args.textGone)}” is gone.`, await pageLine(session, page));
      }
      if (!seconds) throw new Error('Pass text, textGone or seconds.');
      await page.waitForTimeout(seconds * 1000);
      return ok(`Waited ${seconds} s.`, await pageLine(session, page));
    },
  },
  {
    name: 'evaluate',
    description: 'Runs JavaScript in the current tab (an expression, or a function such as () => … which is called) and returns its JSON value (a promise is awaited).',
    inputSchema: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'], additionalProperties: false },
    annotations: { title: 'Run JavaScript' },
    searchHint: 'run JavaScript in a web page, read the DOM',
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = await livePage(session);
      if (!str(args.expression).trim()) throw new Error('An expression is required.');
      let value: unknown;
      await withDialog(session, page, async () => {
        // An indirect eval runs the source in the page's global scope, statement lists ("a; b") included; Playwright's own evaluate of a
        // string would hand back a function uncalled.
        value = await page.evaluate(async (source: string) => {
          const result: unknown = (0, eval)(source);
          return typeof result === 'function' ? await (result as () => unknown)() : result;
        }, str(args.expression));
      });
      if (session.dialogEntry(page)) return ok('The script opened a dialog before it finished.', await pageLine(session, page));
      let out: string;
      try {
        out = value === undefined ? 'undefined' : JSON.stringify(value, null, 2) ?? String(value);
      } catch {
        out = String(value);
      }
      if (out.length > EVALUATE_MAX_CHARS) out = `${out.slice(0, EVALUATE_MAX_CHARS)}\n… (cut at ${EVALUATE_MAX_CHARS} characters)`;
      return ok(out, '', await pageLine(session, page));
    },
  },
  {
    name: 'console',
    description: "Lists the current tab's console messages and page errors since its page loaded (the newest 200), optionally errors only.",
    inputSchema: { type: 'object', properties: { onlyErrors: { type: 'boolean' } }, additionalProperties: false },
    annotations: { title: 'Console messages', readOnlyHint: true },
    searchHint: 'browser console log, JavaScript errors and warnings',
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = await livePage(session);
      const entries = session.consoleOf(page).filter((e) => args.onlyErrors !== true || e.type === 'error');
      if (!entries.length) return ok(args.onlyErrors === true ? 'No errors.' : 'No console messages.', await pageLine(session, page));
      return ok(...entries.map((e) => `[${e.type}] ${e.text}${e.location ? ` (${e.location})` : ''}`), '', await pageLine(session, page));
    },
  },
  {
    name: 'upload_file',
    description: "Sets files on a file input by its ref (absolute paths of files inside the session's project folder).",
    inputSchema: {
      type: 'object',
      properties: { ref: REF_SCHEMA, element: ELEMENT_SCHEMA, paths: { type: 'array', items: { type: 'string' } } },
      required: ['ref', 'paths'], additionalProperties: false,
    },
    annotations: { title: 'Upload files' },
    searchHint: 'attach a file to a web form',
    siteFor: pageSite,
    onPage,
    async run(session, args, ctx) {
      const page = await livePage(session);
      // The same reading as the permission card (§5.19): a path it could not show is never uploaded.
      const paths = uploadPaths(args.paths);
      if (!paths) throw new Error(BROWSER_UPLOAD_PATHS_MESSAGE);
      const target = refLocator(page, args.ref);
      const files = await uploadableFiles(paths, ctx.uploadRoots ?? []);
      await target.setInputFiles(files, { timeout: ACTION_TIMEOUT_MS });
      return ok(`Chose ${files.map((p) => path.basename(p)).join(', ')} in ${describe(args, str(args.ref))}.`, await pageLine(session, page));
    },
  },
  {
    name: 'handle_dialog',
    description: 'Accepts or dismisses the open alert, confirm or prompt dialog of the current tab (promptText answers a prompt).',
    inputSchema: {
      type: 'object',
      properties: { accept: { type: 'boolean' }, promptText: { type: 'string' } },
      required: ['accept'], additionalProperties: false,
    },
    annotations: { title: 'Answer a dialog' },
    searchHint: "accept or dismiss a web page's alert, confirm or prompt popup",
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = webPage(session);
      const entry = session.dialogEntry(page);
      if (!entry) throw new Error('No dialog is open in the current tab.');
      if (entry.from === 'user') throw new Error(isOwnerLeave(session, page, entry.dialog) ? USER_LEAVE_REFUSED : USER_DIALOG_REFUSED);
      const dialog = entry.dialog;
      session.clearDialog(page);
      try {
        if (args.accept === true) await dialog.accept(str(args.promptText) || undefined);
        else await dialog.dismiss();
      } catch (e) {
        // Chrome closes a dialog by itself when its page goes away, and a user can answer it in a visible window.
        if (!/No dialog is showing|already handled/i.test(e instanceof Error ? e.message : String(e))) throw e;
        return ok('The dialog was already closed.', await pageLine(session, page));
      }
      await settle(page);
      return ok(`${args.accept === true ? 'Accepted' : 'Dismissed'} the dialog.`, await pageLine(session, page));
    },
  },
];

const byName = new Map(BROWSER_TOOLS.map((t) => [t.name, t]));

/** The tools as McpServerSession lists them (no handlers; their flags become `_meta` there). */
export function browserToolList(): McpTool[] {
  return BROWSER_TOOLS.map(({ name, description, inputSchema, annotations, alwaysLoad, searchHint }) => ({
    name, description, inputSchema,
    ...(annotations ? { annotations } : {}), ...(alwaysLoad ? { alwaysLoad } : {}), ...(searchHint ? { searchHint } : {}),
  }));
}

/**
 * The site a call of `tool` reads or acts on. Undefined: the call touches no page content (listing / switching / closing the session's tabs,
 * a blank new tab), or there is no web page for it (the tool then refuses to run). Throws for a non-web URL.
 */
export function browserToolSite(tool: string, args: Args, session: BrowserSession): string | undefined {
  const def = byName.get(tool);
  if (!def) return undefined;
  return def.siteFor(args, session);
}

export async function runBrowserTool(session: BrowserSession, tool: string, args: Args = {}, ctx: BrowserToolContext = {}): Promise<McpToolResult> {
  const def = byName.get(tool);
  if (!def) return { content: [text(`Unknown browser tool: ${tool}`)], isError: true };
  // The viewer shows the owner that a tool runs, and follows the agent's tab (§5.19a) — in parallel: nothing here waits for it.
  session.agentBegin(tool);
  const onTab = session.currentPage();
  const navMark = onTab ? session.navMark(onTab) : 0;
  const startedAt = session.agentStartedAt;
  const siteAtStart = onTab ? siteOf(onTab.url()) : undefined;
  try {
    let result: McpToolResult;
    try {
      // A tab showing a dialog runs no script until it is answered: every other page call would only time out. A navigate to a URL is
      // held too while the user's dialog is open on the current tab (a "Leave site?" there is theirs to answer).
      const checked = def.onPage?.(args) && tool !== 'handle_dialog' ? webPage(session)
        : tool === 'navigate' ? session.currentPage() : undefined;
      const entry = checked ? session.dialogEntry(checked) : undefined;
      if (checked && entry && (entry.from === 'user' || def.onPage?.(args))) {
        return withNotices(session, entry.from === 'user' && isOwnerLeave(session, checked, entry.dialog)
          ? ok(USER_LEAVE_WAITING, `Page: ${checked.url()}`)
          : entry.from === 'user'
            ? ok(USER_DIALOG_WAIT, await pageLine(session, checked))
            : ok("Not done: answer the page's dialog first.", await pageLine(session, checked)));
      }
      result = await def.run(session, args, ctx);
    } catch (e) {
      const page = session.currentPage();
      const raw = e instanceof Error ? e.message.split('\n')[0]!.replace(/^[a-zA-Z.]+: /, '') : String(e);
      // The page crashed under the call (Playwright: "Target crashed", "Page crashed"): what to do about it, not Playwright's words.
      const message = page && session.crashedOf(page) && /crash/i.test(raw) ? CRASHED_TAB : raw;
      const dialog = page && message !== USER_DIALOG_REFUSED && message !== USER_LEAVE_REFUSED ? openDialogLine(session, page) : undefined;
      result = { content: [text(dialog ? `${message}\n${dialog}` : message)], isError: true };
    }
    // The owner navigated the tab while a content-returning call ran: what it read may be a site the agent was never approved for, so
    // the content is dropped and the agent asked to call again (the site check then runs on the new page). The owner's toolbar says so
    // itself (navMark); a link they clicked does not, so a tab they touched just before or during the call that ends on another site
    // counts too (their click's navigation can commit after the call's site check ran).
    // A crashed tab brought back during the call has a new page (BrowserSession.revive): the same tab, so the guard reads that one.
    const tabNow = onTab ? session.latest(onTab) : undefined;
    const siteNow = tabNow && !tabNow.isClosed() ? siteOf(tabNow.url()) : undefined;
    const ownerMoved = !!tabNow && (session.ownerNavigatedSince(tabNow, navMark)
      || (siteNow !== siteAtStart && session.ownerTouchedSince(tabNow, startedAt - OWNER_ORIGIN_MS)));
    if (CONTENT_TOOLS.has(tool) && tabNow && ownerMoved) {
      result = ok(navigatedMidCall(tabNow.isClosed() ? 'closed' : tabNow.url()));
    }
    return withNotices(session, result);
  } finally {
    session.agentEnd();
  }
}

/** The owner's notes since the agent's last call ("the user navigated…", "…closed the tab…"), at the top of the result, errors too. */
function withNotices(session: BrowserSession, result: McpToolResult): McpToolResult {
  const notes = session.takeNotices();
  if (!notes.length) return result;
  const [first, ...rest] = result.content;
  if (first?.type === 'text') return { ...result, content: [{ ...first, text: `${notes.join('\n')}\n${first.text}` }, ...rest] };
  return { ...result, content: [text(notes.join('\n')), ...result.content] };
}
