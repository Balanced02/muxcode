// The agent browser (ARCHITECTURE §5.19, DESIGN §6.14, TF 5.14): Chrome profiles MuxCode creates for agents, each with its own sign-ins, that
// a session drives through MuxCode's own in-process MCP server `muxcode-browser`. Pure: no node or electron imports.

export const BROWSER_MCP_SERVER = 'muxcode-browser';
export const BROWSER_TOOL_PREFIX = `mcp__${BROWSER_MCP_SERVER}__`;
export const isAgentBrowserTool = (name: string): boolean => name.startsWith(BROWSER_TOOL_PREFIX);

/**
 * The permission suggestion MuxCode adds to an agent browser request (never sent to the CLI): allowing it approves the site for the rest of
 * the session, like Claude in Chrome's `ClaudeInChromeDomain` rules.
 */
export const BROWSER_SITE_SUGGESTION = 'muxcodeBrowserSite';
export interface BrowserSiteSuggestion { type: typeof BROWSER_SITE_SUGGESTION; site: string; destination: 'session' }

/** The action named on the permission card: "Allow Claude to <click> on <site>?". */
export function browserActionLabel(tool: string): string {
  switch (tool) {
    case 'navigate': case 'open_tab': return 'open pages';
    case 'snapshot': return 'read pages';
    case 'click': return 'click';
    case 'type': return 'type';
    case 'press_key': return 'press keys';
    case 'select_option': return 'choose options';
    case 'hover': return 'hover';
    case 'scroll': return 'scroll';
    case 'screenshot': return 'take screenshots';
    case 'wait_for': return 'watch pages';
    case 'evaluate': return 'run JavaScript';
    case 'console': return 'read the console';
    case 'upload_file': return 'upload files';
    case 'handle_dialog': return 'answer dialogs';
    default: return 'use the browser';
  }
}

/** Chrome 136 stopped remote debugging on the default profile folder; MuxCode's profiles use their own folders, which needs 136 or later. */
export const MIN_CHROME_MAJOR = 136;
export const BROWSER_PROFILE_NAME_MAX = 60;
export const BROWSER_PROFILE_COLORS = ['#D97757', '#6A9BCC', '#7FB069', '#C58AF9', '#E3B341', '#4FB3BF', '#E07A9E'] as const;

export interface BrowserProfile {
  id: string;
  name: string;                    // "Work tools", "Client A"
  color: string;                   // hex
  createdAt: number;               // epoch ms
  lastUsedAt?: number;             // epoch ms: an agent last used it
  showWindow: boolean;             // agents drive a visible window (watch, take over, sign in); false: no window (headless)
}

export type BrowserProfilePatch = Partial<Pick<BrowserProfile, 'name' | 'color' | 'showWindow'>>;

export interface ChromeInstall {
  found: boolean;
  appPath?: string;                // /Applications/Google Chrome.app
  executablePath?: string;         // <app>/Contents/MacOS/Google Chrome
  version?: string;                // "152.0.7977.83"
  tooOld?: boolean;                // major version below MIN_CHROME_MAJOR
}

/** What a profile's Chrome is doing: stopped; started for agents (tabs = pages agents opened); open without automation for signing in. */
export type BrowserProfileState = 'stopped' | 'starting' | 'running' | 'signing_in' | 'error';
export interface BrowserProfileStatus {
  profileId: string;
  state: BrowserProfileState;
  tabs: number;
  error?: string;
  /**
   * Whether the profile's Chrome window is showing. Undefined when there is none to show: the Chrome is not running, or it was started
   * headless. It says what the RUNNING Chrome is, not the stored setting: a Show window change made while a browser tool ran applies when
   * Chrome next starts (ARCHITECTURE §5.19), so until then it can differ from `BrowserProfile.showWindow`. Not stored either — it is what
   * the window is doing now, and it goes back to shown when the Chrome is next started.
   */
  windowVisible?: boolean;
  /** A browser tool runs now for some session on this profile (running only; absent otherwise). Stopping Chrome now would cut it off. */
  agentActive?: boolean;
}

// ---- the in-app browser (§5.19a) ----------------------------------------------------------------------------------------------------
//
// MuxCode cannot put the agent's Chrome inside its own window: an Electron view would be Electron's Chromium with its own cookie jar,
// and the whole point of a profile is the sign-ins that live in Chrome's. So the Browser tab and dock paint the real page from CDP
// screencast frames and send the owner's input back over CDP. The owner and the agent share this browser (B1): the owner's input is
// never gated by the agent's site approvals and never grants the agent anything.

/**
 * A surface's box as the renderer measures it: MuxCode CSS px (the stage content box minus its 1 px border), the app's UI zoom (appStore
 * uiScale) and window.devicePixelRatio (display scale × zoom).
 */
export interface BrowserSurfaceSize { width: number; height: number; zoom: number; dpr: number }
/** What every tab of a sized session is laid out at: page CSS px. Chrome keeps its own device scale factor (TF 5.14). */
export interface BrowserViewport { width: number; height: number }
export const BROWSER_VIEWPORT_MIN = { width: 800, height: 400 } as const;
export const BROWSER_VIEWPORT_MAX = { width: 3840, height: 2400 } as const;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const intIn = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

/** All four finite; width and height in (0, 20 000]; zoom in [0.5, 3]; dpr in (0, 8]. */
export function isBrowserSurfaceSize(v: unknown): v is BrowserSurfaceSize {
  if (!isRecord(v)) return false;
  const { width, height, zoom, dpr } = v;
  return finite(width) && finite(height) && finite(zoom) && finite(dpr)
    && width > 0 && width <= 20_000 && height > 0 && height <= 20_000 && zoom >= 0.5 && zoom <= 3 && dpr > 0 && dpr <= 8;
}

/**
 * The page viewport for a surface: its box at 100 % zoom (so a page looks the same size at every MuxCode zoom step), at least
 * BROWSER_VIEWPORT_MIN wide — a narrower surface keeps its aspect and draws the page scaled down — and at most BROWSER_VIEWPORT_MAX.
 * Invalid input gives the minimum.
 */
export function clampViewport(s: BrowserSurfaceSize): BrowserViewport {
  if (!isBrowserSurfaceSize(s)) return { ...BROWSER_VIEWPORT_MIN };
  const w = s.width * s.zoom;
  const h = s.height * s.zoom;
  const k = Math.max(1, BROWSER_VIEWPORT_MIN.width / w);
  return {
    width: Math.min(BROWSER_VIEWPORT_MAX.width, Math.round(w * k)),
    height: Math.min(BROWSER_VIEWPORT_MAX.height, Math.max(BROWSER_VIEWPORT_MIN.height, Math.round(h * k))),
  };
}

/** The screencast's max box for a surface, in device px: Chrome fits each frame into the surface's own pixels, never more. */
export function frameBox(s: BrowserSurfaceSize): { width: number; height: number } {
  if (!isBrowserSurfaceSize(s)) return { width: BROWSER_VIEWPORT_MIN.width, height: BROWSER_VIEWPORT_MIN.height };
  // The epsilon keeps float noise (0.1 × 3 = 0.30000000000000004) from adding a pixel.
  return { width: Math.max(1, Math.ceil(s.width * s.dpr - 1e-6)), height: Math.max(1, Math.ceil(s.height * s.dpr - 1e-6)) };
}

/** The surface that decides the viewport when several show one session: the largest width × height; on a tie the later one. */
export function pickSurface(sizes: readonly BrowserSurfaceSize[]): BrowserSurfaceSize | undefined {
  let best: BrowserSurfaceSize | undefined;
  for (const s of sizes) if (!best || s.width * s.height >= best.width * best.height) best = s;
  return best;
}

export const BROWSER_SEARCH_URL = 'https://www.google.com/search?q=';
export const BROWSER_ADDRESS_REFUSED = 'Only web pages (http and https) can be opened here.';
export const BROWSER_TAB_CLOSED = 'That tab is closed.';
export const BROWSER_NO_PROFILE = 'This session has no browser profile. Choose one from the browser chip in the toolbar.';

const LOOPBACK_HOST = /^(localhost|[a-z0-9-]+(\.[a-z0-9-]+)*\.localhost|127(\.\d{1,3}){3}|\[::1\])$/i;

/** localhost, *.localhost, 127.0.0.0/8 and [::1], case-insensitive: hosts that get http:// when the scheme is left out. */
export function isLoopbackHost(host: string): boolean {
  return typeof host === 'string' && LOOPBACK_HOST.test(host);
}

const HOST_PORT = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+):\d{1,5}(?=[/?#]|$)/i;

/** The "host:port" a scheme-less input starts with ("localhost:3000/x" → "localhost:3000"), or undefined: a port is not a scheme. */
export function hostPortPrefix(input: string): string | undefined {
  if (typeof input !== 'string') return undefined;
  return HOST_PORT.exec(input.trim())?.[0];
}

/**
 * Schemes the address bar refuses even when the input also has spaces ("javascript: alert(1)" is a script, not a search). Any other
 * word followed by a colon counts as a scheme only without whitespace, so "Note: tide tables" is still searched for.
 */
const URL_SCHEMES = new Set([
  'javascript', 'vbscript', 'file', 'data', 'blob', 'filesystem', 'about', 'chrome', 'chrome-extension', 'chrome-untrusted', 'chrome-search',
  'devtools', 'view-source', 'mailto', 'tel', 'sms', 'ftp', 'ws', 'wss', 'intent', 'content', 'edge', 'brave', 'opera',
]);
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const DOTTED_HOST = /^(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:\p{L}{2,63}|xn--[a-z0-9-]{1,59})$/iu;

function looksLikeHost(host: string): boolean {
  if (/^localhost$/i.test(host) || /\.localhost$/i.test(host)) return /^[a-z0-9.-]+$/i.test(host);
  const v4 = IPV4.exec(host);
  if (v4) return v4.slice(1).every((n) => Number(n) <= 255);
  if (/^\[[0-9a-f:.]+\]$/i.test(host)) return true;
  return DOTTED_HOST.test(host);
}

/**
 * What the address bar opens for what was typed (§5.19a). Trims the input.
 * - Empty → undefined. 'about:blank' → itself.
 * - With a scheme: http(s) → the parsed URL (spaces get encoded); any other scheme (javascript:, file:, chrome:, data:, mailto:,
 *   view-source:, …) → undefined (refused). "localhost:3000" is a host and a port, not a scheme.
 * - Without one: whitespace → a search. A host:port, localhost, *.localhost, a dotted-quad IPv4, an [IPv6] or a dotted host whose last
 *   label is alphabetic (2–63 letters, or xn--…), optionally followed by / ? # → a URL, http:// for loopback and https:// otherwise.
 *   Anything else → a search.
 */
export function browserAddressTarget(input: string): { url: string; search: boolean } | undefined {
  if (typeof input !== 'string') return undefined;
  const text = input.trim();
  if (!text) return undefined;
  if (text.toLowerCase() === 'about:blank') return { url: 'about:blank', search: false };
  const search = () => ({ url: BROWSER_SEARCH_URL + encodeURIComponent(text), search: true });
  const hostPort = hostPortPrefix(text);
  const scheme = hostPort ? undefined : /^([a-z][a-z0-9+.-]*):/i.exec(text)?.[1]?.toLowerCase();
  const spaced = /\s/.test(text);
  if (scheme === 'http' || scheme === 'https') {
    try {
      const url = new URL(text);
      return siteOf(url.href) ? { url: url.href, search: false } : undefined;
    } catch {
      return undefined;
    }
  }
  if (scheme && (URL_SCHEMES.has(scheme) || !spaced || text.slice(scheme.length + 1).startsWith('//'))) return undefined;
  if (spaced) return search();
  const host = hostPort ? hostPort.replace(/:\d+$/, '') : (/^(\[[^\]]*\]|[^/?#]*)/.exec(text)?.[1] ?? '');
  if (!hostPort && !looksLikeHost(host)) return search();
  try {
    const url = new URL(`${isLoopbackHost(host) ? 'http' : 'https'}://${text}`);
    return siteOf(url.href) ? { url: url.href, search: false } : search();
  } catch {
    return search();
  }
}

/** The CSS cursors the page's cursor may be shown as over the surface (anything else shows as 'default'). */
export const BROWSER_CURSORS = [
  'default', 'pointer', 'text', 'vertical-text', 'crosshair', 'move', 'grab', 'grabbing', 'not-allowed', 'no-drop', 'wait', 'progress',
  'help', 'cell', 'copy', 'alias', 'context-menu', 'zoom-in', 'zoom-out', 'all-scroll', 'col-resize', 'row-resize', 'ew-resize',
  'ns-resize', 'nesw-resize', 'nwse-resize', 'n-resize', 'e-resize', 's-resize', 'w-resize', 'ne-resize', 'nw-resize', 'se-resize',
  'sw-resize', 'none',
] as const;
export type BrowserCursor = (typeof BROWSER_CURSORS)[number];

export interface BrowserSelectOption { label: string; value: string; disabled: boolean; group?: string }
/** A native surface the screencast cannot show, drawn by MuxCode instead (§5.19a). At most one per tab. */
export type BrowserPrompt =
  | { kind: 'dialog'; id: string; type: 'alert' | 'confirm' | 'prompt' | 'beforeunload'; message: string; defaultValue?: string; from: 'user' | 'agent' }   // 'user': the owner's own action opened it; handle_dialog may not answer it
  | { kind: 'files'; id: string; multiple: boolean }                                                                                                     // the owner's file chooser only (the agent uses upload_file)
  | { kind: 'select'; id: string; x: number; y: number; width: number; height: number; options: BrowserSelectOption[]; selectedIndex: number };          // the <select>'s box in page CSS px; ≤ 500 options, labels ≤ 200 chars
export type BrowserPromptAnswer =
  | { kind: 'dialog'; accept: boolean; promptText?: string }   // promptText ≤ 10 000 chars
  | { kind: 'files'; pick: boolean }                           // pick: MuxCode's open panel; false: cancel
  | { kind: 'select'; index: number | null };                  // null: closed without choosing

export const BROWSER_PROMPT_TEXT_MAX = 10_000;
export const BROWSER_SELECT_OPTIONS_MAX = 500;

export function isBrowserPromptAnswer(v: unknown): v is BrowserPromptAnswer {
  if (!isRecord(v)) return false;
  switch (v.kind) {
    case 'dialog':
      return typeof v.accept === 'boolean'
        && (v.promptText === undefined || (typeof v.promptText === 'string' && v.promptText.length <= BROWSER_PROMPT_TEXT_MAX));
    case 'files':
      return typeof v.pick === 'boolean';
    case 'select':
      return v.index === null || intIn(v.index, 0, BROWSER_SELECT_OPTIONS_MAX - 1);
    default:
      return false;
  }
}

/**
 * The tab's connection as Chrome itself judges it (Security.visibleSecurityStateChanged, TF 5.14 [E]) — never guessed from the URL: a
 * certificate-error page keeps its https URL.
 * - 'secure': an https page Chrome trusts (the lock).
 * - 'insecure': plain http, or a page Chrome marks insecure for another reason (no lock; "Not secure" for http is the renderer's call).
 * - 'broken': a certificate error — its interstitial, or a page the owner went on to past it. Always "Not secure", never the lock.
 */
export type BrowserTabSecurity = 'secure' | 'insecure' | 'broken';

export interface BrowserTab {
  id: string;                  // Chrome's target id, stable for the tab's life
  index: number;               // the agent's numbering (the tabs tool), 0-based, in open order
  url: string;                 // 'about:blank' for a new tab
  title: string;               // '' when none
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  openedBy: 'agent' | 'user';
  prompt?: BrowserPrompt;
  security?: BrowserTabSecurity; // Chrome's verdict for the page it shows; undefined: not known (not watched, about:blank, or not said yet)
  crashed?: boolean;           // the page's renderer crashed ("Aw, Snap!"): no frame will come; a reload (or a navigation) clears it
  background?: boolean;        // a visible window's background tab: Chrome draws no frame of it (TF 5.14 [E]); any frame of it clears it
}                              // no favicon here: browser.favicon carries it, once per change

/** One session's in-app browser (§5.19a), while watched. The owner and the agent share this browser (B1). */
export interface BrowserView {
  conversationId: string;
  profileId?: string;          // the session's profile; undefined: no agent browser (the "No agent browser" guidance)
  chrome: BrowserProfileState; // that profile's Chrome ('stopped' without a profile)
  error?: string;              // chrome === 'error' or 'signing_in': the sentence to show
  tabs: BrowserTab[];          // in index order (a tab whose target id is still resolving is left out)
  viewedTabId?: string;        // what the surfaces show
  agentTabId?: string;         // the agent's current tab; undefined: none yet, or the owner closed it
  agentActive: boolean;        // a browser tool runs now
  agentTool?: string;          // its tool name while agentActive
  follow: boolean;             // the view jumps to the agent's tab
  streaming: boolean;          // a frame of the viewed tab went out since it was attached
  viewport?: BrowserViewport;  // what the tabs are laid out at; undefined: no override
  deviceScale?: number;        // Chrome's own device scale factor (frame px per page CSS px); undefined while unknown
}

/** The tab the surfaces show. */
export function viewedTab(view: BrowserView | undefined): BrowserTab | undefined {
  if (!view?.viewedTabId) return undefined;
  return view.tabs.find((t) => t.id === view.viewedTabId);
}

/** One frame of the viewed tab. */
export interface BrowserFrame {
  conversationId: string;
  tabId: string;
  seq: number;                 // per conversation, strictly increasing, never reset
  width: number;               // the JPEG's own pixel size, from its SOF segment
  height: number;
  viewportWidth: number;       // the page area it shows, page CSS px: the space BrowserInputEvent x, y live in
  viewportHeight: number;
  data: Uint8Array;
}

/** B9: one session's use of its agent browser, pushed whenever it changes, watched or not. Desktop only. */
export interface BrowserActivity {
  conversationId: string;
  tabs: number;                // the session's own open tabs (the agent's and the owner's), NOT the profile's status.tabs
  agentActive: boolean;        // a browser tool runs for this session now
  agentTool?: string;          // that tool while agentActive
  agentUrl?: string;           // the agent's current tab when it is an http(s) page
  waiting: boolean;            // a dialog or file chooser from the owner's own action waits for them on one of its tabs
}
export const idleActivity = (conversationId: string): BrowserActivity => ({ conversationId, tabs: 0, agentActive: false, waiting: false });

/** CDP's modifier bits (Input.dispatch*Event `modifiers`). */
export const BROWSER_MODIFIERS = { alt: 1, ctrl: 2, meta: 4, shift: 8 } as const;
export type BrowserMouseButton = 'none' | 'left' | 'middle' | 'right' | 'back' | 'forward';
/** The owner's input, in PAGE coordinates: CSS px of the drawn frame's viewport, origin top-left, floats allowed. */
export type BrowserInputEvent =
  | { kind: 'mouse'; type: 'move' | 'down' | 'up'; x: number; y: number; button: BrowserMouseButton;   // 'none' on moves
      buttons: number;       // DOM MouseEvent.buttons (1 left, 2 right, 4 middle, 8 back, 16 forward); main derives a move's button from it
      clickCount: number;    // 0 for a move; down/up: the OS click count (DOM `detail`, 1..4)
      modifiers: number }
  | { kind: 'wheel'; x: number; y: number; deltaX: number; deltaY: number; modifiers: number }   // page CSS px, +y scrolls down
  | { kind: 'key'; type: 'down' | 'up'; key: string; code: string; keyCode: number; text?: string;   // text only on 'down'
      location: 0 | 1 | 2 | 3; repeat: boolean; modifiers: number }
  | { kind: 'ime'; type: 'update'; text: string; selectionStart: number; selectionEnd: number }
  | { kind: 'ime'; type: 'commit'; text: string }
  | { kind: 'ime'; type: 'cancel' };

const MOUSE_BUTTONS: readonly string[] = ['none', 'left', 'middle', 'right', 'back', 'forward'];
const COORD_MAX = 100_000;
const coord = (v: unknown): v is number => finite(v) && Math.abs(v) <= COORD_MAX;
const shortString = (v: unknown, min: number, max: number): v is string => typeof v === 'string' && v.length >= min && v.length <= max;

/**
 * Bounds: x, y and deltas finite within ±100 000; modifiers an integer 0..15; buttons 0..31; clickCount 0..4; key 1..32 chars and code
 * ≤ 32; keyCode 0..65 535; key text ≤ 8 code points; IME text ≤ 10 000 chars with the selection inside it.
 */
export function isBrowserInputEvent(v: unknown): v is BrowserInputEvent {
  if (!isRecord(v)) return false;
  switch (v.kind) {
    case 'mouse':
      return (v.type === 'move' || v.type === 'down' || v.type === 'up') && coord(v.x) && coord(v.y)
        && typeof v.button === 'string' && MOUSE_BUTTONS.includes(v.button)
        && intIn(v.buttons, 0, 31) && intIn(v.clickCount, 0, 4) && intIn(v.modifiers, 0, 15);
    case 'wheel':
      return coord(v.x) && coord(v.y) && coord(v.deltaX) && coord(v.deltaY) && intIn(v.modifiers, 0, 15);
    case 'key':
      return (v.type === 'down' || v.type === 'up') && shortString(v.key, 1, 32) && shortString(v.code, 0, 32)
        && intIn(v.keyCode, 0, 65_535) && (v.location === 0 || v.location === 1 || v.location === 2 || v.location === 3)
        && typeof v.repeat === 'boolean' && intIn(v.modifiers, 0, 15)
        && (v.text === undefined || (typeof v.text === 'string' && v.text.length <= 32 && Array.from(v.text).length <= 8));
    case 'ime':
      if (v.type === 'cancel') return true;
      if (!shortString(v.text, 0, BROWSER_PROMPT_TEXT_MAX)) return false;
      if (v.type === 'commit') return true;
      return v.type === 'update' && intIn(v.selectionStart, 0, v.text.length) && intIn(v.selectionEnd, 0, v.text.length);
    default:
      return false;
  }
}

export type BrowserClipboardAction = 'copy' | 'cut' | 'paste';
export const isBrowserClipboardAction = (v: unknown): v is BrowserClipboardAction => v === 'copy' || v === 'cut' || v === 'paste';

export type BrowserNavAction =
  | { kind: 'url'; input: string }   // what was typed (≤ 8 192 chars); browserAddressTarget decides URL or search
  | { kind: 'back' } | { kind: 'forward' } | { kind: 'reload'; hard?: boolean } | { kind: 'stop' };

export const BROWSER_ADDRESS_MAX = 8_192;

export function isBrowserNavAction(v: unknown): v is BrowserNavAction {
  if (!isRecord(v)) return false;
  switch (v.kind) {
    case 'url':
      return shortString(v.input, 0, BROWSER_ADDRESS_MAX);
    case 'back':
    case 'forward':
    case 'stop':
      return true;
    case 'reload':
      return v.hard === undefined || typeof v.hard === 'boolean';
    default:
      return false;
  }
}

/** C0 and C1 controls, and the invisible formatting characters a name could hide behind: bidi marks and overrides, zero-width characters. */
const HIDDEN_CHARS = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u061c\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2069\\ufeff]', 'g');

/**
 * A profile name: hidden and control characters dropped (a control character becomes a space), runs of whitespace one space, trimmed, at most
 * BROWSER_PROFILE_NAME_MAX characters (counted in code points, so an emoji is never cut in half).
 */
export function cleanProfileName(name: unknown): string {
  if (typeof name !== 'string') return '';
  const visible = name.replace(HIDDEN_CHARS, (c) => (c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f ? ' ' : '')).replace(/\s+/g, ' ').trim();
  return Array.from(visible).slice(0, BROWSER_PROFILE_NAME_MAX).join('').trim();
}

/** What an upload names when its `paths` are not a list of paths (the card and the tool read them the same way, so neither can miss one). */
export const BROWSER_UPLOAD_PATHS_MESSAGE = 'upload_file needs paths: a list of absolute file paths, one per file.';

/** An upload's files: the non-empty list of paths it names, or undefined when `paths` is anything else. */
export function uploadPaths(input: unknown): string[] | undefined {
  if (!Array.isArray(input) || input.length === 0) return undefined;
  if (!input.every((p) => typeof p === 'string' && p.trim() !== '')) return undefined;
  return input as string[];
}

/** The site a browser action is on: the host of an http(s) URL without "www.", lowercase; undefined for anything else. */
export function siteOf(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    return u.hostname.toLowerCase().replace(/^www\./, '') || undefined;
  } catch {
    return undefined;
  }
}
