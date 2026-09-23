// The agent browser's tools (ARCHITECTURE §5.19, TF 5.14): what `muxcode-browser` offers Claude, run on a session's own tabs with
// playwright-core. Pages are read as Playwright's AI aria snapshot (element refs like `ref=e12`, iframes included) and acted on through those
// refs. Every call reports the page it ended on. `siteFor` names the site a call reads or acts on, for MuxCode's per-site permission. A tool
// that reads or acts on page content runs only on the current tab, and only when that is a web page: a blank or other page has no site to
// approve (MuxCode allows such a call without asking), and a script there could still reach signed-in sites.

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Dialog, Locator, Page } from 'playwright-core';
import { BROWSER_UPLOAD_PATHS_MESSAGE, siteOf, uploadPaths } from '@shared/browser';
import type { BrowserSession } from './AgentBrowser';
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
].join(' ');

const OPEN_A_WEB_PAGE = 'Open a web page first with navigate or open_tab (with a url).';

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

/** "Page: <title> — <url>", plus an open dialog (the page can't be asked for its title while that shows). */
async function pageLine(session: BrowserSession, page: Page): Promise<string> {
  const dialog = session.dialogOf(page);
  const title = dialog ? '' : await page.title().catch(() => '');
  const lines = [`Page: ${title ? `${title} — ` : ''}${page.url()}`];
  if (dialog) lines.push(dialogLine(dialog));
  return lines.join('\n');
}

/** Loopback hosts, which get http:// when the scheme is left out (a local dev server rarely has TLS). */
const LOOPBACK_HOST = /^(localhost|[a-z0-9-]+(\.[a-z0-9-]+)*\.localhost|127(\.\d{1,3}){3}|\[::1\])$/i;

function webUrl(url: string): string {
  const trimmed = url.trim();
  // "localhost:3000" and "app.example.com:8443/path" are a host and a port, not a "localhost:" scheme.
  const hostPort = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+):\d{1,5}(?:[/?#]|$)/i.test(trimmed);
  let withScheme = trimmed;
  if (hostPort || !/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    const host = /^(\[[^\]]*\]|[^/?#:]*)/.exec(trimmed)?.[1] ?? '';
    withScheme = `${LOOPBACK_HOST.test(host) ? 'http' : 'https'}://${trimmed}`;
  }
  if (!siteOf(withScheme)) throw new Error(`Only web pages (http and https) can be opened: ${url}`);
  return withScheme;
}

/** The session's current tab when it is a web page (a page tool never opens a tab). */
function webPage(session: BrowserSession): Page {
  const page = session.currentPage();
  if (!page || !siteOf(page.url())) throw new Error(OPEN_A_WEB_PAGE);
  return page;
}

function refLocator(page: Page, ref: unknown): Locator {
  const r = str(ref).trim();
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(r)) throw new Error('A ref from the latest snapshot is required (e.g. "e12").');
  return page.locator(`aria-ref=${r}`);
}

/**
 * Runs a page action that may open an alert, confirm or prompt: the action waits for the dialog's answer, so the call returns as soon as one
 * opens (pageLine then says so and handle_dialog answers it; the action finishes by itself after that). A page loading with an alert in it
 * is the same: its navigation waits for the answer.
 */
async function withDialog(page: Page, action: () => Promise<unknown>): Promise<void> {
  let listener: ((d: Dialog) => void) | undefined;
  const opened = new Promise<'dialog'>((resolve) => {
    listener = (d: Dialog) => {
      if (d.type() !== 'beforeunload') resolve('dialog');
    };
    page.on('dialog', listener);
  });
  const done = action();
  try {
    const first = await Promise.race([done.then(() => 'done' as const), opened]);
    if (first === 'dialog') done.catch(() => undefined);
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
    await withDialog(page, action);
    if (session.dialogOf(page)) return [await pageLine(session, page)];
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

export const BROWSER_TOOLS: ToolDef[] = [
  {
    name: 'tabs',
    description: "Lists this session's browser tabs: index, title, URL and which one is current.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'List tabs', readOnlyHint: true },
    siteFor: () => undefined,
    async run(session) {
      const tabs = await session.tabs();
      if (!tabs.length) return ok('No tabs are open. Use navigate or open_tab to open a page.');
      return ok(...tabs.map((t) => `${t.current ? '*' : ' '} ${t.index}: ${t.title || '(untitled)'} — ${t.url}`));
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
    siteFor: (args, session) => (!navAction(args) && str(args.url) ? siteOf(webUrl(str(args.url))) : pageSite(args, session)),
    onPage: (args) => !!navAction(args),
    async run(session, args) {
      const action = navAction(args);
      if (action) {
        const page = webPage(session);
        const options = { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS } as const;
        await withDialog(page, () => (action === 'back' ? page.goBack(options) : action === 'forward' ? page.goForward(options) : page.reload(options)));
        return ok(await pageLine(session, page));
      }
      if (!str(args.url)) throw new Error('Pass a url, or an action: back, forward or reload.');
      const url = webUrl(str(args.url));   // before a tab (or Chrome) opens for it
      const page = await session.page();
      await withDialog(page, () => page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS }));
      return ok(await pageLine(session, page));
    },
  },
  {
    name: 'open_tab',
    description: 'Opens a new tab (optionally at a URL) and makes it the current tab.',
    inputSchema: { type: 'object', properties: { url: { type: 'string', description: 'The http(s) URL to open.' } }, additionalProperties: false },
    annotations: { title: 'Open a tab', openWorldHint: true },
    siteFor: (args) => (str(args.url) ? siteOf(webUrl(str(args.url))) : undefined),
    async run(session, args) {
      const url = str(args.url) ? webUrl(str(args.url)) : undefined;
      const page = await session.openTab();
      if (url) await withDialog(page, () => page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS }));
      return ok(await pageLine(session, page));
    },
  },
  {
    name: 'select_tab',
    description: "Makes one of this session's tabs current (see tabs for the index).",
    inputSchema: { type: 'object', properties: { index: { type: 'number' } }, required: ['index'], additionalProperties: false },
    // Not read-only: the CLI runs read-only tools side by side (TF 5.14), and a read next to this one could land on either tab.
    annotations: { title: 'Switch tab' },
    siteFor: () => undefined,
    async run(session, args) {
      // Deliberately no `bringToFront()`: this makes the tab current for the SESSION, and every tool works on a tab that is neither
      // Chrome's active one nor in a visible window. Raising it would take the owner's focus mid-turn (§5.19).
      const page = session.selectTab(num(args.index) ?? -1);
      return ok(await pageLine(session, page));
    },
  },
  {
    name: 'close_tab',
    description: "Closes one of this session's tabs (the current one by default).",
    inputSchema: { type: 'object', properties: { index: { type: 'number' } }, additionalProperties: false },
    annotations: { title: 'Close a tab', destructiveHint: false },
    siteFor: () => undefined,
    async run(session, args) {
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
    siteFor: pageSite,
    onPage,
    async run(session) {
      const page = webPage(session);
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
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = webPage(session);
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
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = webPage(session);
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
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = webPage(session);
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
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = webPage(session);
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
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = webPage(session);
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
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = webPage(session);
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
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = webPage(session);
      const shot = str(args.ref)
        ? await refLocator(page, args.ref).screenshot({ type: 'jpeg', quality: 80, timeout: ACTION_TIMEOUT_MS })
        : await page.screenshot({ type: 'jpeg', quality: 80, fullPage: args.fullPage === true, timeout: ACTION_TIMEOUT_MS });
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
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = webPage(session);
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
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = webPage(session);
      if (!str(args.expression).trim()) throw new Error('An expression is required.');
      let value: unknown;
      await withDialog(page, async () => {
        // An indirect eval runs the source in the page's global scope, statement lists ("a; b") included; Playwright's own evaluate of a
        // string would hand back a function uncalled.
        value = await page.evaluate(async (source: string) => {
          const result: unknown = (0, eval)(source);
          return typeof result === 'function' ? await (result as () => unknown)() : result;
        }, str(args.expression));
      });
      if (session.dialogOf(page)) return ok('The script opened a dialog before it finished.', await pageLine(session, page));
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
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = webPage(session);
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
    siteFor: pageSite,
    onPage,
    async run(session, args, ctx) {
      const page = webPage(session);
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
    siteFor: pageSite,
    onPage,
    async run(session, args) {
      const page = webPage(session);
      const dialog = session.dialogOf(page);
      if (!dialog) throw new Error('No dialog is open in the current tab.');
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

/** The tools as MCP lists them (no handlers). */
export function browserToolList(): McpTool[] {
  return BROWSER_TOOLS.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, ...(annotations ? { annotations } : {}) }));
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
  try {
    if (def.onPage?.(args) && tool !== 'handle_dialog') {
      // A tab showing a dialog runs no script until it is answered: every other page call would only time out.
      const page = webPage(session);
      if (session.dialogOf(page)) return ok("Not done: answer the page's dialog first.", await pageLine(session, page));
    }
    return await def.run(session, args, ctx);
  } catch (e) {
    const message = e instanceof Error ? e.message.split('\n')[0]!.replace(/^[a-zA-Z.]+: /, '') : String(e);
    const page = session.currentPage();
    const dialog = page && session.dialogOf(page);
    return { content: [text(dialog ? `${message}\n${dialogLine(dialog)}` : message)], isError: true };
  }
}
