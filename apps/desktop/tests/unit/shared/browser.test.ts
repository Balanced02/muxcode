// The agent browser's shared rules (ARCHITECTURE §5.19, DESIGN §6.14, TF 5.14): profile names (control characters and whitespace runs become
// one space, trimmed, capped), the site a permission is asked for (http/https hosts only, without "www.", lowercase), the action named on the
// permission card for every muxcode-browser tool, and the tool-name and suggestion constants.
import { describe, expect, it } from 'vitest';
import {
  BROWSER_MCP_SERVER, BROWSER_PROFILE_COLORS, BROWSER_PROFILE_NAME_MAX, BROWSER_SITE_SUGGESTION, BROWSER_TOOL_PREFIX, browserActionLabel,
  cleanProfileName, isAgentBrowserTool, MIN_CHROME_MAJOR, siteOf,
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
