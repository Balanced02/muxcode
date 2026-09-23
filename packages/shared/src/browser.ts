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
   * Whether the profile's Chrome window is showing. Undefined when there is none to show: the Chrome is not running, or the profile has
   * `showWindow: false` and is headless. Not a stored setting — it is what the window is doing now, and it goes back to shown when the
   * Chrome is next started.
   */
  windowVisible?: boolean;
}

/**
 * The browser mirror (§5.19a). MuxCode cannot put the agent's Chrome inside its own window — an Electron view would be Electron's
 * Chromium with its own cookie jar, and the whole point of a profile is the sign-ins that live in Chrome's. So the panel shows a picture
 * of the real page instead: CDP screencast frames, painted into a canvas. Read-only by design; the owner watches, the agent drives.
 */
export interface BrowserView {
  conversationId: string;
  /** False when there is nothing to mirror yet: no profile, no Chrome, or the session has opened no tab. */
  streaming: boolean;
  url?: string;
  title?: string;
  /** The session's own tabs (it never sees another session's), and which of them the mirror is showing. */
  tabs: number;
  tabIndex?: number;
}

/** One mirrored frame: a JPEG and the size it was encoded at. Aspect follows the page's viewport, so the panel can just draw it. */
export interface BrowserFrame {
  conversationId: string;
  width: number;
  height: number;
  data: Uint8Array;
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
