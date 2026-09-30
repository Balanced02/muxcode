// xterm.js instances for terminal sessions (terminalStore keys). An instance lives as long as its session, not as long as a view:
// its wrapper element moves between the dock and the Terminal tab, so scrollback and TUI state survive ⌘J and tab switches.
// DESIGN §4 Terminal dock: Geist Mono 11.5, terminal-bg, ANSI colours tuned to the §2 tokens.

import { FitAddon } from '@xterm/addon-fit';
import { Terminal, type ITheme } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useAppStore, type ResolvedTheme } from '../../state/appStore';
import { attachScreen, terminalSize, useTerminalStore } from '../../state/terminalStore';

export const TERMINAL_FONT_FAMILY = '"Geist Mono Variable", ui-monospace, "SF Mono", Menlo, Monaco, monospace';
export const TERMINAL_FONT_SIZE = 11.5;
export const TERMINAL_LINE_HEIGHT = 1.2;

/**
 * ANSI palettes. Dark follows the A SrMh4 terminal (PASS #7FC79B, ✕ #D99A9A, dim #7E8288, text #D2D3D4). Light is tuned for the
 * #FBFBFA terminal-bg: the normal colours are the light status tokens (success, warning, error, purple, blue) and every colour is
 * ≥ 4.8:1 on the background, so xterm's 4.5 minimumContrastRatio never has to shift a hue; bright variants are the deeper `-text`
 * tones; white / brightBlack are text-2 / text-3 greys (dim output and shell autosuggestions stay readable).
 */
export const TERMINAL_ANSI: Record<ResolvedTheme, Required<Pick<ITheme,
  'black' | 'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan' | 'white' |
  'brightBlack' | 'brightRed' | 'brightGreen' | 'brightYellow' | 'brightBlue' | 'brightMagenta' | 'brightCyan' | 'brightWhite'>>> = {
  dark: {
    black: '#4F5156', red: '#D99A9A', green: '#7FC79B', yellow: '#D8B26A', blue: '#7EA4F0', magenta: '#B6ADF0', cyan: '#7CC3CC', white: '#A6A9AE',
    brightBlack: '#7E8288', brightRed: '#E38C8C', brightGreen: '#9AD8B1', brightYellow: '#E5C88F', brightBlue: '#A3BFF5', brightMagenta: '#CEC8F6',
    brightCyan: '#A2D6DC', brightWhite: '#E3E3E2',
  },
  light: {
    black: '#1B1B19', red: '#C23B3B', green: '#1F7A4A', yellow: '#8F6614', blue: '#2F6BD6', magenta: '#6A55D0', cyan: '#1C7A88', white: '#56575C',
    brightBlack: '#6C6D72', brightRed: '#A53131', brightGreen: '#1C6A41', brightYellow: '#7A5810', brightBlue: '#2558B8', brightMagenta: '#5540BD',
    brightCyan: '#156471', brightWhite: '#1B1B19',
  },
};

const FALLBACK = {
  dark: { bg: '#101216', fg: '#D2D3D4', cursor: '#9A9DA3', selection: 'rgba(217, 119, 87, 0.3)' },
  light: { bg: '#FBFBFA', fg: '#27272A', cursor: '#56575C', selection: 'rgba(200, 100, 63, 0.22)' },
} as const;

type CssVar = (name: string) => string;

const readCssVar: CssVar = (name) => {
  if (typeof document === 'undefined' || typeof getComputedStyle === 'undefined') return '';
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
};

/** Token reader for `theme`, or none while <html data-theme> still shows the other theme (the constants are used then). */
const cssFor = (theme: ResolvedTheme): CssVar => {
  if (typeof document === 'undefined') return () => '';
  const applied = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  return applied === theme ? readCssVar : () => '';
};

/** "#d97757" -> "rgba(217, 119, 87, 0.3)"; undefined for anything but a 6-digit hex (xterm parses plain colours only). */
export function withAlpha(hex: string, alpha: number): string | undefined {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return undefined;
  return `rgba(${parseInt(m[1]!, 16)}, ${parseInt(m[2]!, 16)}, ${parseInt(m[3]!, 16)}, ${alpha})`;
}

/** xterm theme from the tokens (terminal-bg, transcript text, primary selection) plus the ANSI palette for the theme. */
export function terminalTheme(theme: ResolvedTheme, css: CssVar = readCssVar): ITheme {
  const f = FALLBACK[theme];
  const hex = (v: string, fallback: string) => (/^#[0-9a-f]{6}$/i.test(v) ? v : fallback);
  const bg = hex(css('--mux-terminal'), f.bg);
  const fg = hex(css('--mux-transcript'), f.fg);
  const primary = css('--mux-primary');
  return {
    background: bg,
    foreground: fg,
    cursor: f.cursor,
    cursorAccent: bg,
    selectionBackground: withAlpha(primary, theme === 'dark' ? 0.3 : 0.22) ?? f.selection,
    selectionInactiveBackground: theme === 'dark' ? 'rgba(150, 152, 157, 0.18)' : 'rgba(95, 97, 104, 0.14)',
    scrollbarSliderBackground: theme === 'dark' ? 'rgba(107, 110, 116, 0.3)' : 'rgba(138, 140, 146, 0.3)',
    scrollbarSliderHoverBackground: theme === 'dark' ? 'rgba(107, 110, 116, 0.55)' : 'rgba(138, 140, 146, 0.55)',
    scrollbarSliderActiveBackground: theme === 'dark' ? 'rgba(107, 110, 116, 0.7)' : 'rgba(138, 140, 146, 0.7)',
    ...TERMINAL_ANSI[theme],
  };
}

interface Entry {
  term: Terminal;
  fit: FitAddon;
  wrapper: HTMLDivElement;
  opened: boolean;
}

const entries = new Map<string, Entry>();
const focusRequests = new Set<string>();
let currentTheme: ResolvedTheme | null = null;
let unsubscribeTheme: (() => void) | null = null;
let fontReady: Promise<void> | null = null;

/** Follow appStore's resolved theme (subscribed on first use). */
function themeNow(): ResolvedTheme {
  if (!unsubscribeTheme) {
    currentTheme = useAppStore.getState().theme;
    unsubscribeTheme = useAppStore.subscribe((st) => {
      if (st.theme !== currentTheme) setTerminalsTheme(st.theme);
    });
  }
  return currentTheme ?? 'dark';
}

/** Resolves when Geist Mono is loaded (or after 1.5 s), so xterm measures the right cell size. */
export function whenTerminalFontReady(): Promise<void> {
  if (fontReady) return fontReady;
  const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
  if (!fonts?.load) return (fontReady = Promise.resolve());
  fontReady = Promise.race([
    Promise.all([fonts.load(`${TERMINAL_FONT_SIZE}px "Geist Mono Variable"`), fonts.load(`bold ${TERMINAL_FONT_SIZE}px "Geist Mono Variable"`)]).then(
      () => undefined,
      () => undefined,
    ),
    new Promise<void>((r) => setTimeout(r, 1500)),
  ]);
  return fontReady;
}

function createEntry(key: string): Entry {
  const theme = themeNow();
  // The size the session last had (an adopted terminal's, whose snapshot was laid out at it), until the first fit.
  const { cols, rows } = terminalSize(key);
  const term = new Terminal({
    cols,
    rows,
    fontFamily: TERMINAL_FONT_FAMILY,
    fontSize: TERMINAL_FONT_SIZE,
    lineHeight: TERMINAL_LINE_HEIGHT,
    fontWeight: 400,
    fontWeightBold: 600,
    cursorBlink: true,
    cursorStyle: 'block',
    cursorInactiveStyle: 'outline',
    scrollback: 5000,
    drawBoldTextInBrightColors: false,
    minimumContrastRatio: theme === 'light' ? 4.5 : 1,
    theme: terminalTheme(theme, cssFor(theme)),
    allowProposedApi: false,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const wrapper = document.createElement('div');
  wrapper.className = 'mux-xterm';
  wrapper.style.position = 'absolute';
  wrapper.style.inset = '0';
  term.onData((data) => useTerminalStore.getState().write(key, data));
  const entry: Entry = { term, fit, wrapper, opened: false };
  entries.set(key, entry);
  const detach = attachScreen(key, {
    write: (data, parsed) => term.write(data, parsed),
    dispose: () => {
      detach();
      entries.delete(key);
      focusRequests.delete(key);
      wrapper.remove();
      term.dispose();
    },
  });
  return entry;
}

export interface MountedTerminal {
  /** Fit to the host and report the size to the store. */
  fit(): void;
  focus(): void;
  /** Take the wrapper out of this host (the instance stays alive for the next host). */
  detach(): void;
}

const NOOP_MOUNT: MountedTerminal = { fit() {}, focus() {}, detach() {} };

/** Show a session's terminal inside `host` (an empty, positioned element), creating the xterm instance on first use. */
export function mountTerminal(key: string, host: HTMLElement): MountedTerminal {
  if (!entries.has(key) && !useTerminalStore.getState().sessions[key]) {
    // Closed before the view got here (e.g. while the font was loading): an xterm now would never be disposed.
    focusRequests.delete(key);
    return NOOP_MOUNT;
  }
  const entry = entries.get(key) ?? createEntry(key);
  if (entry.wrapper.parentElement !== host) host.appendChild(entry.wrapper);
  if (!entry.opened) {
    entry.term.open(entry.wrapper);
    entry.opened = true;
  }
  if (focusRequests.delete(key)) requestAnimationFrame(() => entry.term.focus());
  const fit = () => {
    // Hidden or collapsed to 0 (a fit there would shrink the pty to 1 row), or already moved to another view.
    if (!entry.wrapper.isConnected || entry.wrapper.parentElement !== host || host.clientWidth === 0 || host.clientHeight === 0) return;
    try {
      entry.fit.fit();
    } catch {
      return;   // not measurable yet (hidden)
    }
    useTerminalStore.getState().resize(key, entry.term.cols, entry.term.rows);
  };
  return {
    fit,
    focus: () => entry.term.focus(),
    detach: () => {
      if (entry.wrapper.parentElement === host) host.removeChild(entry.wrapper);
    },
  };
}

/** Focus a session's terminal now, or as soon as a view mounts it. */
export function focusTerminal(key: string): void {
  const entry = entries.get(key);
  if (entry?.opened && entry.wrapper.isConnected) entry.term.focus();
  else focusRequests.add(key);
}

/** Apply the resolved theme to every terminal (and to the ones created later). */
export function setTerminalsTheme(theme: ResolvedTheme): void {
  currentTheme = theme;
  for (const { term } of entries.values()) {
    term.options.theme = terminalTheme(theme, cssFor(theme));
    term.options.minimumContrastRatio = theme === 'light' ? 4.5 : 1;
  }
}

/** Rough size before the first fit (terminal.open needs one): Geist Mono is ~0.6 em wide. */
export function estimateTerminalSize(width: number, height: number): { cols: number; rows: number } {
  const cell = { w: TERMINAL_FONT_SIZE * 0.6, h: Math.round(TERMINAL_FONT_SIZE * 1.2) * TERMINAL_LINE_HEIGHT };
  return { cols: Math.max(20, Math.floor(width / cell.w)), rows: Math.max(4, Math.floor(height / cell.h)) };
}
