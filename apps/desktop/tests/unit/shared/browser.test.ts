// The agent browser's shared rules (ARCHITECTURE §5.19, DESIGN §6.14, TF 5.14): profile names (control characters and whitespace runs become
// one space, trimmed, capped), the site a permission is asked for (http/https hosts only, without "www.", lowercase), the action named on the
// permission card for every muxcode-browser tool, and the tool-name and suggestion constants.
import { describe, expect, it } from 'vitest';
import {
  BROWSER_MCP_SERVER, BROWSER_PROFILE_COLORS, BROWSER_PROFILE_NAME_MAX, BROWSER_SEARCH_URL, BROWSER_SITE_SUGGESTION, BROWSER_TOOL_PREFIX,
  BROWSER_VIEWPORT_MAX, BROWSER_VIEWPORT_MIN, browserActionLabel, browserAddressTarget, clampViewport, cleanProfileName, frameBox, hostPortPrefix,
  idleActivity, isAgentBrowserTool, isBrowserInputEvent, isBrowserNavAction, isBrowserPromptAnswer, isBrowserSurfaceSize, isLoopbackHost,
  MIN_CHROME_MAJOR, pickSurface, siteOf, viewedTab, type BrowserSurfaceSize, type BrowserView,
} from '@shared/browser';

describe('cleanProfileName', () => {
  it('trims and collapses runs of whitespace to one space', () => {
    expect(cleanProfileName('Harbor tools')).toBe('Harbor tools');
    expect(cleanProfileName('  Harbor   tools  ')).toBe('Harbor tools');
    expect(cleanProfileName('Harbor\ttools')).toBe('Harbor tools');
    expect(cleanProfileName('Client\r\n\r\nportal\n')).toBe('Client portal');
    expect(cleanProfileName('Tempo\u00a0\u2003admin')).toBe('Tempo admin');
    expect(cleanProfileName('Tempo\u2028admin')).toBe('Tempo admin');
  });

  it('turns control characters (C0 and DEL) into spaces', () => {
    expect(cleanProfileName('Harbor\u0000tools')).toBe('Harbor tools');
    expect(cleanProfileName('Harbor\u0007\u0008\u001btools')).toBe('Harbor tools');
    expect(cleanProfileName('\u001fHarbor tools\u007f')).toBe('Harbor tools');
    expect(cleanProfileName('Harbor \u0000 \u007f tools')).toBe('Harbor tools');
    expect(cleanProfileName('\u001b[31mHarbor\u001b[0m')).toBe('[31mHarbor [0m');
  });

  it('is empty for blank, control-only and non-string names', () => {
    for (const name of ['', ' ', '\t\n\r', '\u0000', '\u0000\u0001\u001f\u007f', '\u00a0\u3000']) expect(cleanProfileName(name)).toBe('');
    for (const name of [undefined, null, 0, 42, true, {}, ['Harbor tools'], { toString: () => 'Harbor tools' }, new String('Harbor tools'), Symbol('x')]) {
      expect(cleanProfileName(name)).toBe('');
    }
  });

  it('caps the name at BROWSER_PROFILE_NAME_MAX characters, measured after cleaning, and trims what the cut leaves', () => {
    expect(BROWSER_PROFILE_NAME_MAX).toBe(60);
    expect(cleanProfileName('a'.repeat(60))).toBe('a'.repeat(60));
    expect(cleanProfileName('a'.repeat(61))).toBe('a'.repeat(60));
    expect(cleanProfileName('a'.repeat(10_000))).toHaveLength(60);
    // Leading whitespace and collapsed runs do not count towards the cap.
    expect(cleanProfileName(`${' '.repeat(100)}${'b'.repeat(60)}`)).toBe('b'.repeat(60));
    expect(cleanProfileName(`${'c'.repeat(30)}${' '.repeat(50)}${'d'.repeat(29)}`)).toBe(`${'c'.repeat(30)} ${'d'.repeat(29)}`);
    // A space right at the cut is not left dangling.
    expect(cleanProfileName(`${'e'.repeat(59)} tail`)).toBe('e'.repeat(59));
    expect(cleanProfileName(`${'e'.repeat(59)}\u0000tail`)).toBe('e'.repeat(59));
  });

  it('keeps ordinary Unicode', () => {
    expect(cleanProfileName('Café Tempo – admin')).toBe('Café Tempo – admin');
    expect(cleanProfileName('Harbor 港湾 tools')).toBe('Harbor 港湾 tools');
  });
});

describe('siteOf', () => {
  it('is the lowercase host of an http or https URL without "www."', () => {
    expect(siteOf('https://calendar.example.com/week?day=2026-09-17#now')).toBe('calendar.example.com');
    expect(siteOf('http://example.com')).toBe('example.com');
    expect(siteOf('https://www.example.com/')).toBe('example.com');
    expect(siteOf('HTTPS://WWW.Example.COM/Path')).toBe('example.com');
    expect(siteOf('https://Portal.Example.com')).toBe('portal.example.com');
  });

  it('strips only one leading "www." label', () => {
    expect(siteOf('https://www.www.example.com')).toBe('www.example.com');
    expect(siteOf('https://www2.example.com')).toBe('www2.example.com');
    expect(siteOf('https://wwwexample.com')).toBe('wwwexample.com');
    expect(siteOf('https://example.www.com')).toBe('example.www.com');
    expect(siteOf('https://www.')).toBeUndefined();
  });

  it('ignores ports, credentials, paths and query strings', () => {
    expect(siteOf('http://calendar.example.com:8080/x')).toBe('calendar.example.com');
    expect(siteOf('https://www.example.com:443')).toBe('example.com');
    expect(siteOf('http://localhost:5173/')).toBe('localhost');
    expect(siteOf('http://127.0.0.1:3000/api')).toBe('127.0.0.1');
    expect(siteOf('http://[::1]:8080/')).toBe('[::1]');
    expect(siteOf('https://alex:secret@portal.example.com/login')).toBe('portal.example.com');
    expect(siteOf('https://example.com/?next=https://other.example.org')).toBe('example.com');
  });

  it('reports the host the browser would really open, not a look-alike in the userinfo or path', () => {
    expect(siteOf('https://calendar.example.com@attacker.example.net/')).toBe('attacker.example.net');
    expect(siteOf('https://attacker.example.net\\@calendar.example.com')).toBe('attacker.example.net');
    expect(siteOf('https://attacker.example.net/calendar.example.com')).toBe('attacker.example.net');
    expect(siteOf('https://calendar.example.com.attacker.example.net')).toBe('calendar.example.com.attacker.example.net');
    expect(siteOf('https://bücher.example')).toBe('xn--bcher-kva.example');
    expect(siteOf('  https://example.com  ')).toBe('example.com');
  });

  it('is undefined for other schemes, garbage and non-strings', () => {
    const others = [
      'file:///Users/alex/Projects/harbor/index.html', 'javascript:alert(1)', 'JavaScript:alert(document.cookie)', 'data:text/html,<p>hi</p>',
      'about:blank', 'chrome://settings', 'chrome-extension://abcdefghijklmnop/popup.html', 'ftp://files.example.com', 'ws://example.com/socket',
      'wss://example.com', 'blob:https://example.com/0b6f2c3e', 'view-source:https://example.com', 'mailto:alex@example.com',
    ];
    for (const url of others) expect(siteOf(url), url).toBeUndefined();
    for (const url of ['', ' ', 'example.com', 'www.example.com/path', '//example.com', 'not a url', 'https://', 'http://exa mple.com', 'https://[::1']) {
      expect(siteOf(url), url).toBeUndefined();
    }
    for (const url of [undefined, null, 42, {}, ['https://example.com'], new URL('https://example.com'), { href: 'https://example.com' }]) {
      expect(siteOf(url)).toBeUndefined();
    }
  });
});

describe('browserActionLabel', () => {
  it('names the action for every muxcode-browser tool and "use the browser" for the rest', () => {
    const labels: Record<string, string> = {
      tabs: 'use the browser',
      navigate: 'open pages',
      open_tab: 'open pages',
      select_tab: 'use the browser',
      close_tab: 'use the browser',
      snapshot: 'read pages',
      click: 'click',
      type: 'type',
      press_key: 'press keys',
      select_option: 'choose options',
      hover: 'hover',
      scroll: 'scroll',
      screenshot: 'take screenshots',
      wait_for: 'watch pages',
      evaluate: 'run JavaScript',
      console: 'read the console',
      upload_file: 'upload files',
      handle_dialog: 'answer dialogs',
    };
    expect(Object.keys(labels)).toHaveLength(18);
    for (const [tool, label] of Object.entries(labels)) expect(browserActionLabel(tool), tool).toBe(label);
  });

  it('matches the bare tool name only (not the prefixed name, other cases or unknown tools)', () => {
    for (const tool of ['', 'unknown', 'Navigate', 'CLICK', ' click', `${BROWSER_TOOL_PREFIX}click`, 'mcp__claude-in-chrome__navigate', 'toString', '__proto__']) {
      expect(browserActionLabel(tool), tool).toBe('use the browser');
    }
  });
});

describe('agent browser constants', () => {
  it('names the MCP server, its tool prefix and the site suggestion', () => {
    expect(BROWSER_MCP_SERVER).toBe('muxcode-browser');
    expect(BROWSER_TOOL_PREFIX).toBe('mcp__muxcode-browser__');
    expect(BROWSER_SITE_SUGGESTION).toBe('muxcodeBrowserSite');
    expect(MIN_CHROME_MAJOR).toBe(136);
  });

  it('isAgentBrowserTool matches exactly the muxcode-browser server prefix', () => {
    expect(isAgentBrowserTool('mcp__muxcode-browser__navigate')).toBe(true);
    expect(isAgentBrowserTool('mcp__muxcode-browser__handle_dialog')).toBe(true);
    for (const name of ['navigate', 'mcp__muxcode-browsers__navigate', 'mcp__muxcode-browser_navigate', 'mcp__claude-in-chrome__navigate', 'MCP__muxcode-browser__navigate', 'x_mcp__muxcode-browser__navigate', '']) {
      expect(isAgentBrowserTool(name), name).toBe(false);
    }
  });

  it('the profile palette is distinct six-digit hex colours', () => {
    expect(BROWSER_PROFILE_COLORS.length).toBeGreaterThan(1);
    for (const c of BROWSER_PROFILE_COLORS) expect(c).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(new Set(BROWSER_PROFILE_COLORS.map((c) => c.toLowerCase())).size).toBe(BROWSER_PROFILE_COLORS.length);
  });
});

describe('cleanProfileName hidden characters', () => {
  it('drops C1 controls, bidi marks and overrides, and zero-width characters; caps by code points', () => {
    const hidden = ['\u0085', '\u009f', '\u061c', '\u200b', '\u200d', '\u200e', '\u200f', '\u202a', '\u202e', '\u2060', '\u2066', '\u2069', '\ufeff'];
    for (const h of hidden) expect(cleanProfileName(`Harbor${h} tools`), JSON.stringify(h)).toBe('Harbor tools');
    expect(cleanProfileName('\u202etools harbor')).toBe('tools harbor');
    expect(cleanProfileName('\u200b\u200b')).toBe('');
    const emoji = '\u{1F6A2}';
    const long = `${'a'.repeat(BROWSER_PROFILE_NAME_MAX - 1)}${emoji}${emoji}`;
    expect(cleanProfileName(long)).toBe(`${'a'.repeat(BROWSER_PROFILE_NAME_MAX - 1)}${emoji}`);
    expect(Array.from(cleanProfileName(emoji.repeat(100)))).toHaveLength(BROWSER_PROFILE_NAME_MAX);
  });
});

// ---- the in-app browser (§5.19a) ----------------------------------------------------------------------------------------------------

describe('browserAddressTarget (the address bar, D16)', () => {
  const url = (input: string) => browserAddressTarget(input);
  const search = (input: string) => ({ url: BROWSER_SEARCH_URL + encodeURIComponent(input.trim()), search: true });

  it('opens hosts, with http:// for loopback and https:// elsewhere', () => {
    expect(url('example.com')).toEqual({ url: 'https://example.com/', search: false });
    expect(url('localhost:3000')).toEqual({ url: 'http://localhost:3000/', search: false });
    expect(url('localhost')).toEqual({ url: 'http://localhost/', search: false });
    expect(url('app.localhost:5173/berths')).toEqual({ url: 'http://app.localhost:5173/berths', search: false });
    expect(url('127.0.0.1:8080/x')).toEqual({ url: 'http://127.0.0.1:8080/x', search: false });
    expect(url('[::1]')).toEqual({ url: 'http://[::1]/', search: false });
    expect(url('[::1]:8080/')).toEqual({ url: 'http://[::1]:8080/', search: false });
    expect(url('harbor.example.com/a?b')).toEqual({ url: 'https://harbor.example.com/a?b', search: false });
    expect(url('harbor.example.com#tides')).toEqual({ url: 'https://harbor.example.com/#tides', search: false });
    expect(url('app.example.com:8443/path')).toEqual({ url: 'https://app.example.com:8443/path', search: false });
    expect(url('10.0.0.8')).toEqual({ url: 'https://10.0.0.8/', search: false });
    expect(url('xn--bcher-kva.example')).toEqual({ url: 'https://xn--bcher-kva.example/', search: false });
    expect(url('  example.com  ')).toEqual({ url: 'https://example.com/', search: false });
  });

  it('takes an explicit http(s) URL as it is, spaces encoded', () => {
    expect(url('https://example.com/a b')).toEqual({ url: 'https://example.com/a%20b', search: false });
    expect(url('http://harbor.example.com/tides')).toEqual({ url: 'http://harbor.example.com/tides', search: false });
    expect(url('HTTPS://Example.com')).toEqual({ url: 'https://example.com/', search: false });
  });

  it('searches for everything else', () => {
    for (const q of ['berth tides', 'harbor', '1.2', 'what is x?', 'Note: tide tables', 'alex@example.com', '999.1.1.1']) {
      expect(url(q), q).toEqual(search(q));
    }
    expect(search('what is x?').url).toBe('https://www.google.com/search?q=what%20is%20x%3F');
  });

  it('refuses every other scheme, and nothing typed', () => {
    for (const bad of ['javascript:alert(1)', 'javascript: alert(1)', 'file:///etc/hosts', 'chrome://settings', 'data:text/html,hi', 'mailto:alex@example.com',
      'view-source:https://example.com', 'about:settings', 'ftp://example.com', 'https://', 'foo:bar']) {
      expect(url(bad), bad).toBeUndefined();
    }
    expect(url('')).toBeUndefined();
    expect(url('   ')).toBeUndefined();
    expect(url(42 as unknown as string)).toBeUndefined();
  });

  it('opens about:blank', () => {
    expect(url('about:blank')).toEqual({ url: 'about:blank', search: false });
  });
});

describe('isLoopbackHost and hostPortPrefix (shared with the agent tools, D16)', () => {
  it('knows the loopback hosts', () => {
    for (const h of ['localhost', 'LOCALHOST', 'app.localhost', '127.0.0.1', '127.1.2.3', '[::1]']) expect(isLoopbackHost(h), h).toBe(true);
    for (const h of ['example.com', '128.0.0.1', 'localhost.example.com', '::1', '']) expect(isLoopbackHost(h), h).toBe(false);
  });

  it('reads a host and port that is not a scheme', () => {
    expect(hostPortPrefix('localhost:3000/x')).toBe('localhost:3000');
    expect(hostPortPrefix('[::1]:8080')).toBe('[::1]:8080');
    expect(hostPortPrefix('app.example.com:8443?q=1')).toBe('app.example.com:8443');
    expect(hostPortPrefix('javascript:alert(1)')).toBeUndefined();
    expect(hostPortPrefix('https://example.com:8443')).toBeUndefined();
    expect(hostPortPrefix('localhost:3000abc')).toBeUndefined();
  });
});

describe('surface sizes (D3)', () => {
  const size = (width: number, height: number, zoom = 1, dpr = 2): BrowserSurfaceSize => ({ width, height, zoom, dpr });

  it('lays the page out at the surface at 100 % zoom, at least 800 wide keeping the aspect, at most 3840 × 2400', () => {
    expect(clampViewport(size(1200, 800))).toEqual({ width: 1200, height: 800 });
    expect(clampViewport(size(1200, 800, 1.25))).toEqual({ width: 1500, height: 1000 });
    expect(clampViewport(size(400, 300))).toEqual({ width: 800, height: 600 });
    expect(clampViewport(size(600, 150))).toEqual({ width: 800, height: 400 });   // at least 400 high
    expect(clampViewport(size(5000, 4000))).toEqual(BROWSER_VIEWPORT_MAX);
    expect(clampViewport(size(Number.NaN, 800))).toEqual(BROWSER_VIEWPORT_MIN);
    expect(clampViewport({} as BrowserSurfaceSize)).toEqual({ width: 800, height: 400 });
  });

  it('boxes frames at the surface\'s device pixels', () => {
    expect(frameBox(size(1000, 700))).toEqual({ width: 2000, height: 1400 });
    expect(frameBox(size(333.4, 100.1, 1, 3))).toEqual({ width: 1001, height: 301 });
    expect(frameBox(size(0.1, 0.1, 1, 1))).toEqual({ width: 1, height: 1 });
    expect(frameBox(size(0.1, 0.3, 1, 3))).toEqual({ width: 1, height: 1 });   // float noise never adds a pixel
  });

  it('lets the largest surface decide, the later on a tie', () => {
    const tab = size(1200, 800);
    const dock = size(360, 300);
    const twin = size(800, 1200);
    expect(pickSurface([])).toBeUndefined();
    expect(pickSurface([dock, tab])).toBe(tab);
    expect(pickSurface([tab, dock])).toBe(tab);
    expect(pickSurface([tab, twin])).toBe(twin);
    expect(pickSurface([twin, tab])).toBe(tab);
  });

  it('guards a surface size with explicit bounds', () => {
    expect(isBrowserSurfaceSize(size(1200, 800, 1, 2))).toBe(true);
    expect(isBrowserSurfaceSize({ width: 20_000, height: 1, zoom: 0.5, dpr: 8 })).toBe(true);
    for (const bad of [null, [], 'x', { width: 0, height: 800, zoom: 1, dpr: 2 }, { width: 20_001, height: 800, zoom: 1, dpr: 2 },
      { width: 800, height: 800, zoom: 0.4, dpr: 2 }, { width: 800, height: 800, zoom: 3.1, dpr: 2 }, { width: 800, height: 800, zoom: 1, dpr: 0 },
      { width: 800, height: 800, zoom: 1, dpr: 9 }, { width: Infinity, height: 800, zoom: 1, dpr: 2 }, { width: '800', height: 800, zoom: 1, dpr: 2 }]) {
      expect(isBrowserSurfaceSize(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('the view, prompts and B9 activity', () => {
  it('finds the viewed tab', () => {
    const tab = { id: 't2', index: 1, url: 'https://harbor.example.com/', title: 'Harbor', loading: false, canGoBack: false, canGoForward: false, openedBy: 'user' as const };
    const view: BrowserView = { conversationId: 'c', chrome: 'running', tabs: [{ ...tab, id: 't1', index: 0 }, tab], viewedTabId: 't2', agentActive: false, follow: false, streaming: true };
    expect(viewedTab(view)).toBe(tab);
    expect(viewedTab({ ...view, viewedTabId: 'gone' })).toBeUndefined();
    expect(viewedTab({ ...view, viewedTabId: undefined })).toBeUndefined();
    expect(viewedTab(undefined)).toBeUndefined();
  });

  it('guards prompt answers', () => {
    for (const ok of [{ kind: 'dialog', accept: true }, { kind: 'dialog', accept: false, promptText: 'Kestrel' }, { kind: 'dialog', accept: true, promptText: 'x'.repeat(10_000) },
      { kind: 'files', pick: true }, { kind: 'select', index: 0 }, { kind: 'select', index: 499 }, { kind: 'select', index: null }]) {
      expect(isBrowserPromptAnswer(ok), JSON.stringify(ok).slice(0, 60)).toBe(true);
    }
    for (const bad of [null, { kind: 'dialog' }, { kind: 'dialog', accept: 'yes' }, { kind: 'dialog', accept: true, promptText: 'x'.repeat(10_001) },
      { kind: 'files' }, { kind: 'select', index: -1 }, { kind: 'select', index: 500 }, { kind: 'select', index: 1.5 }, { kind: 'select' }, { kind: 'other' }]) {
      expect(isBrowserPromptAnswer(bad), JSON.stringify(bad)?.slice(0, 60)).toBe(false);
    }
  });

  it('starts every session idle', () => {
    expect(idleActivity('conv-1')).toEqual({ conversationId: 'conv-1', tabs: 0, agentActive: false, waiting: false });
  });
});

describe('isBrowserInputEvent (the owner\'s input over IPC, C23)', () => {
  const mouse = { kind: 'mouse', type: 'down', x: 10.5, y: 20, button: 'left', buttons: 1, clickCount: 2, modifiers: 4 };
  const key = { kind: 'key', type: 'down', key: 'a', code: 'KeyA', keyCode: 65, text: 'a', location: 0, repeat: false, modifiers: 0 };

  it('accepts every shape within its bounds', () => {
    for (const ev of [
      mouse, { ...mouse, type: 'move', button: 'none', buttons: 1, clickCount: 0 }, { ...mouse, x: -100_000, y: 100_000, buttons: 31, modifiers: 15, clickCount: 4 },
      { kind: 'wheel', x: 1, y: 2, deltaX: 0, deltaY: -120.5, modifiers: 2 },
      key, { ...key, type: 'up', text: undefined }, { ...key, key: 'Dead', code: '', text: undefined, location: 3, repeat: true },
      { ...key, text: '👍🏽👍🏽👍🏽👍🏽' },
      { kind: 'ime', type: 'update', text: 'にほ', selectionStart: 2, selectionEnd: 2 }, { kind: 'ime', type: 'commit', text: '日本' }, { kind: 'ime', type: 'cancel' },
    ]) {
      expect(isBrowserInputEvent(ev), JSON.stringify(ev)).toBe(true);
    }
  });

  it('refuses anything outside them', () => {
    for (const ev of [
      null, 'click', { kind: 'mouse' }, { ...mouse, type: 'click' }, { ...mouse, x: 100_001 }, { ...mouse, y: Number.NaN }, { ...mouse, button: 'fourth' },
      { ...mouse, buttons: 32 }, { ...mouse, clickCount: 5 }, { ...mouse, modifiers: 16 }, { ...mouse, modifiers: 1.5 },
      { kind: 'wheel', x: 1, y: 2, deltaX: 0, deltaY: Infinity, modifiers: 0 },
      { ...key, key: '' }, { ...key, key: 'k'.repeat(33) }, { ...key, code: 'c'.repeat(33) }, { ...key, text: 'abcdefghi' }, { ...key, location: 4 },
      { ...key, repeat: 'no' }, { ...key, keyCode: -1 },
      { kind: 'ime', type: 'update', text: 'に', selectionStart: 2, selectionEnd: 0 }, { kind: 'ime', type: 'commit', text: 'x'.repeat(10_001) },
      { kind: 'ime', type: 'other' }, { kind: 'touch' },
    ]) {
      expect(isBrowserInputEvent(ev), JSON.stringify(ev)?.slice(0, 80)).toBe(false);
    }
  });

  it('guards the toolbar\'s navigation', () => {
    for (const ok of [{ kind: 'url', input: 'harbor.example.com' }, { kind: 'url', input: 'x'.repeat(8_192) }, { kind: 'back' }, { kind: 'forward' },
      { kind: 'reload' }, { kind: 'reload', hard: true }, { kind: 'stop' }]) {
      expect(isBrowserNavAction(ok)).toBe(true);
    }
    for (const bad of [null, { kind: 'url' }, { kind: 'url', input: 'x'.repeat(8_193) }, { kind: 'reload', hard: 'yes' }, { kind: 'home' }]) {
      expect(isBrowserNavAction(bad), JSON.stringify(bad)?.slice(0, 60)).toBe(false);
    }
  });
});
