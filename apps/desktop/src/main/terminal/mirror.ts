// A terminal's screen, kept in main too (docs/ARCHITECTURE.md §5.9, "The mirror"). TerminalManager feeds every chunk of a pty's output
// into a headless xterm of the pty's size, the same parser the renderer's xterm runs, so a window that takes a terminal over is handed
// the screen as it is now — its scrollback, the alternate screen, the cursor and the modes a program turned on long ago (bracketed paste,
// application cursor keys, mouse tracking, focus reports) — and not raw bytes it would have to replay. A replay would lose every mode set
// before its first byte, and the DA / DSR / colour queries in it would make the new window's xterm answer into a live pty.
//
// The mirror never answers anything: its own replies to those queries (xterm's onData) are never listened to, so only the window that
// owns the terminal ever writes to the pty.
//
// Main's event loop serves every window and every phone, so the mirror parses at its own pace: slices of MIRROR_SLICE_CHARS, for at
// most MIRROR_TURN_MS per turn of the loop, the rest waiting in its own queue for the next turn. Left to itself, xterm parses whatever is
// queued in 12 ms slices back to back behind a timer, which a burst of output (a `cat` of a big log) turns into main being busy 12 ms of
// every 13. A slice is parsed at once, the way xterm parses right after a keystroke (its write buffer's handleUserInput), and a snapshot
// waits in the same queue, behind exactly the output fed before it.

import { createRequire } from 'node:module';
import type { Terminal as HeadlessTerminal } from '@xterm/headless';
import type { SerializeAddon as SerializeAddonClass } from '@xterm/addon-serialize';

/** Lines of scrollback a mirror keeps and a snapshot carries (the renderer's xterm keeps 5000; a moved terminal keeps these). */
export const TERMINAL_MIRROR_SCROLLBACK = 1500;
/** Output handed to xterm at once (UTF-16 units). */
export const MIRROR_SLICE_CHARS = 16 * 1024;
/** Parsing time the mirror takes in one turn of main's event loop before it lets the rest of main run. */
export const MIRROR_TURN_MS = 4;
/** Output waiting to be parsed, at most; past it, a chunk is left out of the mirror (xterm itself drops past 50 MB). */
export const MIRROR_BACKLOG_MAX_CHARS = 32 * 1024 * 1024;

/** The screen up to `offset` (UTF-16 units of output fed to the mirror), as a string a fresh xterm of `cols`×`rows` writes to restore it. */
export interface TerminalSnapshot {
  snapshot: string;
  offset: number;
  cols: number;
  rows: number;
}

interface XtermModules {
  Terminal: typeof HeadlessTerminal;
  SerializeAddon: typeof SerializeAddonClass;
}

let loaded: XtermModules | undefined;

function xterm(): XtermModules {
  if (!loaded) {
    // `require` exists in the CommonJS main bundle; createRequire covers ESM runners (vitest, the tools/ scripts).
    const req = typeof require === 'function' ? require : createRequire(import.meta.url);
    const { Terminal } = req('@xterm/headless') as { Terminal: typeof HeadlessTerminal };
    const { SerializeAddon } = req('@xterm/addon-serialize') as { SerializeAddon: typeof SerializeAddonClass };
    loaded = { Terminal, SerializeAddon };
  }
  return loaded;
}

/**
 * The state `@xterm/addon-serialize` 0.14 leaves out, read from xterm's own services (the same fields xterm's DECRQM answer reads, and
 * the addon itself reads `_core` for the attributes at the cursor). `terminalMirror.test.ts` pins every one against a real xterm, so an
 * upgrade that moves them fails there, not silently in a moved terminal.
 */
interface XtermInternals {
  _core?: {
    _writeBuffer?: { handleUserInput?: () => void };
    coreService?: { isCursorHidden?: boolean; decPrivateModes?: { cursorStyle?: 'block' | 'underline' | 'bar'; cursorBlink?: boolean } };
    coreMouseService?: { activeEncoding?: string };
    optionsService?: { options?: { cursorBlink?: boolean } };
    _bufferService?: { buffer?: { scrollTop?: number; scrollBottom?: number } };
  };
}

/** DECSCUSR: 1/2 block, 3/4 underline, 5/6 bar; the odd one blinks. */
const CURSOR_STYLE_CODE = { block: 1, underline: 3, bar: 5 } as const;

/**
 * What a snapshot appends after the addon's own output, so a fresh xterm ends in the same state:
 * - the scroll region (DECSTBM), and the cursor put back where it is: DECSTBM homes it, and so does the addon's own `?6h` (origin mode);
 * - a hidden cursor (`?25l`), the SGR mouse encodings (`?1006h`, `?1016h`), the cursor style (DECSCUSR) and a blink turned off (`?12l`).
 * The renderer's xterm starts with a blinking block cursor, and so does the mirror (`cursorBlink: true`), so only a change is written.
 */
export function modesBeyondSerialize(term: HeadlessTerminal): string {
  const core = (term as unknown as XtermInternals)._core;
  let out = '';
  const buffer = core?._bufferService?.buffer;
  const top = buffer?.scrollTop;
  const bottom = buffer?.scrollBottom;
  const region = typeof top === 'number' && typeof bottom === 'number' && (top !== 0 || bottom !== term.rows - 1);
  if (region) out += `\x1b[${top + 1};${bottom + 1}r`;
  const origin = term.modes.originMode;
  if (region || origin) {
    const active = term.buffer.active;
    const row = active.cursorY - (origin && typeof top === 'number' ? top : 0) + 1;
    out += `\x1b[${Math.max(1, row)};${Math.min(active.cursorX, term.cols - 1) + 1}H`;
  }
  if (core?.coreService?.isCursorHidden === true) out += '\x1b[?25l';
  const encoding = core?.coreMouseService?.activeEncoding;
  if (encoding === 'SGR') out += '\x1b[?1006h';
  else if (encoding === 'SGR_PIXELS') out += '\x1b[?1016h';
  const style = core?.coreService?.decPrivateModes?.cursorStyle;
  if (style && style in CURSOR_STYLE_CODE) {
    const blink = core?.coreService?.decPrivateModes?.cursorBlink !== false;
    out += `\x1b[${CURSOR_STYLE_CODE[style] + (blink ? 0 : 1)} q`;
  }
  if (core?.optionsService?.options?.cursorBlink === false) out += '\x1b[?12l';
  return out;
}

export interface TerminalMirror {
  /** Feeds one chunk of output. Returns the offset after it: the UTF-16 units fed so far. */
  write(data: string): number;
  /** Output fed so far (UTF-16 units). */
  readonly offset: number;
  readonly cols: number;
  readonly rows: number;
  /** Output fed but not parsed yet (UTF-16 units). */
  readonly backlog: number;
  resize(cols: number, rows: number): void;
  /**
   * The screen exactly up to the output fed before this call, however much of it is still waiting: the offset is taken now, and the
   * screen is serialised when the mirror's queue reaches this point. The size is the mirror's at that moment.
   */
  snapshot(): Promise<TerminalSnapshot>;
  /** Frees the parser and its buffers; a snapshot still waiting gets the screen parsed so far. Later writes only count. */
  dispose(): void;
}

type Queued = string | { at: number; resolve: (s: TerminalSnapshot) => void };

export function createTerminalMirror(cols: number, rows: number, o: { scrollback?: number } = {}): TerminalMirror {
  const { Terminal, SerializeAddon } = xterm();
  const scrollback = o.scrollback ?? TERMINAL_MIRROR_SCROLLBACK;
  const term = new Terminal({ cols, rows, scrollback, cursorBlink: true, allowProposedApi: true, logLevel: 'off' });
  const serializer = new SerializeAddon();
  term.loadAddon(serializer as unknown as Parameters<HeadlessTerminal['loadAddon']>[0]);
  let offset = 0;
  let disposed = false;
  let parsing = false;          // a slice is in xterm, its callback not run yet
  let backlog = 0;
  let dropped = false;
  const queue: Queued[] = [];

  const serialize = (at: number): TerminalSnapshot => {
    let snapshot = '';
    try {
      snapshot = serializer.serialize({ scrollback }) + modesBeyondSerialize(term);
    } catch (err) {
      console.error('[terminal] could not serialise a terminal screen:', err);
    }
    return { snapshot, offset: at, cols: term.cols, rows: term.rows };
  };

  /**
   * Makes xterm's next write parse at once instead of behind its timer (what xterm does after a keystroke). Should that ever go (an
   * upgrade; `mirror.test.ts` would fail first), xterm parses behind its timer and its callback carries on from there.
   */
  const writeBuffer = (term as unknown as XtermInternals)._core?._writeBuffer;
  const parseNow = (): void => writeBuffer?.handleUserInput?.();

  const takeSlice = (): string => {
    let slice = '';
    while (queue.length > 0 && typeof queue[0] === 'string' && slice.length < MIRROR_SLICE_CHARS) {
      const next = queue[0] as string;
      const room = MIRROR_SLICE_CHARS - slice.length;
      if (next.length <= room) {
        slice += next;
        queue.shift();
      } else {
        slice += next.slice(0, room);   // xterm keeps a surrogate pair split across two writes together
        queue[0] = next.slice(room);
      }
    }
    return slice;
  };

  /**
   * Answers the snapshots at the head of the queue and parses slices until the queue is empty or this turn's MIRROR_TURN_MS is spent;
   * the rest waits for a later turn (setImmediate). Should xterm ever parse behind its timer, its callback carries on from there.
   */
  const pump = (): void => {
    if (parsing || disposed) return;
    const started = performance.now();
    for (;;) {
      while (queue.length > 0 && typeof queue[0] !== 'string') {
        const marker = queue.shift() as Exclude<Queued, string>;
        marker.resolve(serialize(marker.at));
      }
      const slice = takeSlice();
      if (!slice) return;
      parsing = true;
      let inTurn = true;
      const parsed = () => {
        if (disposed) return;
        parsing = false;
        backlog -= slice.length;
      };
      try {
        parseNow();
        term.write(slice, () => {
          parsed();
          if (!inTurn) setImmediate(pump);
        });
      } catch (err) {
        parsed();
        console.error('[terminal] a terminal mirror could not parse output:', err);
      }
      inTurn = false;
      if (parsing) return;
      if (performance.now() - started >= MIRROR_TURN_MS) {
        if (queue.length > 0) setImmediate(pump);
        return;
      }
    }
  };

  return {
    write(data) {
      offset += data.length;
      if (disposed || data.length === 0) return offset;
      if (backlog + data.length > MIRROR_BACKLOG_MAX_CHARS) {
        // A program printing far faster than any xterm reads: this chunk stays out of the mirror only. The window's xterm still gets it,
        // and a full-screen program repaints when its terminal moves.
        if (!dropped) console.warn('[terminal] a terminal mirror fell behind; some output was left out of it');
        dropped = true;
        return offset;
      }
      queue.push(data);
      backlog += data.length;
      pump();
      return offset;
    },
    get offset() {
      return offset;
    },
    get cols() {
      return term.cols;
    },
    get rows() {
      return term.rows;
    },
    get backlog() {
      return backlog;
    },
    resize(c, r) {
      if (disposed || (c === term.cols && r === term.rows)) return;
      try {
        term.resize(c, r);
      } catch (err) {
        console.error('[terminal] could not resize a terminal mirror:', err);
      }
    },
    snapshot() {
      const at = offset;
      if (disposed) return Promise.resolve(serialize(at));
      return new Promise<TerminalSnapshot>((resolve) => {
        queue.push({ at, resolve });
        pump();
      });
    },
    dispose() {
      if (disposed) return;
      for (const item of queue.splice(0)) if (typeof item !== 'string') item.resolve(serialize(item.at));
      backlog = 0;
      parsing = false;
      disposed = true;
      try {
        term.dispose();
      } catch {
        /* already gone */
      }
    },
  };
}
