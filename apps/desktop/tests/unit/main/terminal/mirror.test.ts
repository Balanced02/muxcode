// The terminal mirror (ARCHITECTURE §5.9 "The mirror"): a headless xterm in main fed a pty's output, whose snapshot restores the screen,
// the scrollback and every mode the renderer's xterm honours into a fresh xterm, exactly up to an output offset.
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import type { Terminal as HeadlessTerminal } from '@xterm/headless';
import {
  createTerminalMirror, MIRROR_BACKLOG_MAX_CHARS, MIRROR_TURN_MS, modesBeyondSerialize, TERMINAL_MIRROR_SCROLLBACK,
} from '../../../../src/main/terminal/mirror';

const req = createRequire(import.meta.url);
const { Terminal } = req('@xterm/headless') as { Terminal: typeof HeadlessTerminal };

/** A fresh xterm like the renderer's: a blinking block cursor. */
const fresh = (cols = 80, rows = 24) => new Terminal({ cols, rows, scrollback: 5000, cursorBlink: true, allowProposedApi: true, logLevel: 'off' });
const write = (t: HeadlessTerminal, data: string) => new Promise<void>((resolve) => t.write(data, resolve));

interface Core {
  coreService: { isCursorHidden: boolean; decPrivateModes: { cursorStyle?: string; cursorBlink?: boolean } };
  coreMouseService: { activeEncoding: string; activeProtocol: string };
  optionsService: { options: { cursorBlink: boolean } };
  _bufferService: { buffer: { scrollTop: number; scrollBottom: number } };
}

/** Everything a mode test compares. Throws when xterm's internals moved (an upgrade), so a missing field can never compare equal. */
function state(t: HeadlessTerminal) {
  const core = (t as unknown as { _core: Core })._core;
  const internals = [core?.coreService?.isCursorHidden, core?.coreMouseService?.activeEncoding, core?.optionsService?.options?.cursorBlink,
    core?._bufferService?.buffer?.scrollTop, core?._bufferService?.buffer?.scrollBottom];
  if (internals.some((v) => v === undefined) || !core.coreService.decPrivateModes) throw new Error('xterm internals the mirror reads have moved');
  const b = t.buffer.active;
  return {
    modes: { ...t.modes },
    cursorHidden: core.coreService.isCursorHidden,
    mouseEncoding: core.coreMouseService.activeEncoding,
    mouseProtocol: core.coreMouseService.activeProtocol,
    cursorStyle: core.coreService.decPrivateModes.cursorStyle,
    cursorStyleBlink: core.coreService.decPrivateModes.cursorBlink,
    blinkOption: core.optionsService.options.cursorBlink,
    scrollRegion: [core._bufferService.buffer.scrollTop, core._bufferService.buffer.scrollBottom],
    buffer: b.type,
    cursor: [b.cursorX, b.cursorY],
  };
}

const text = (t: HeadlessTerminal, which: 'active' | 'normal' | 'alternate' = 'active') => {
  const b = t.buffer[which];
  const lines: string[] = [];
  for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)!.translateToString(true));
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n');
};

/** The mirror fed `data`, its snapshot written into a fresh xterm: both, to compare. */
async function roundTrip(data: string, cols = 80, rows = 24) {
  const mirror = createTerminalMirror(cols, rows);
  const source = fresh(cols, rows);   // the renderer's own xterm, fed the same bytes
  mirror.write(data);
  await write(source, data);
  const snap = await mirror.snapshot();
  const restored = fresh(snap.cols, snap.rows);
  await write(restored, snap.snapshot);
  mirror.dispose();
  return { source, restored, snap };
}

describe('the mirror restores every mode the renderer honours', () => {
  const MODES: [string, string, (s: ReturnType<typeof state>) => unknown][] = [
    ['?1 application cursor keys', '\x1b[?1h', (s) => s.modes.applicationCursorKeysMode],
    ['?6 origin mode', '\x1b[3;20r\x1b[?6h\x1b[4;9H', (s) => [s.modes.originMode, s.cursor]],
    ['?7 no wraparound', '\x1b[?7l', (s) => s.modes.wraparoundMode],
    ['?25 hidden cursor', '\x1b[?25l', (s) => s.cursorHidden],
    ['?45 reverse wraparound', '\x1b[?45h', (s) => s.modes.reverseWraparoundMode],
    ['?66 application keypad', '\x1b[?66h', (s) => s.modes.applicationKeypadMode],
    ['?1000 mouse (vt200)', '\x1b[?1000h', (s) => s.mouseProtocol],
    ['?1002 mouse (drag)', '\x1b[?1002h', (s) => s.mouseProtocol],
    ['?1003 mouse (any)', '\x1b[?1003h', (s) => s.mouseProtocol],
    ['?1004 focus reports', '\x1b[?1004h', (s) => s.modes.sendFocusMode],
    ['?1006 SGR mouse encoding', '\x1b[?1000h\x1b[?1006h', (s) => [s.mouseProtocol, s.mouseEncoding]],
    ['?1016 SGR pixel mouse encoding', '\x1b[?1002h\x1b[?1016h', (s) => [s.mouseProtocol, s.mouseEncoding]],
    ['?1049 alternate screen', 'shell$ \x1b[?1049h\x1b[2J\x1b[5;7Hin vim', (s) => [s.buffer, s.cursor]],
    ['?2004 bracketed paste', '\x1b[?2004h', (s) => s.modes.bracketedPasteMode],
    ['?12 blink off', '\x1b[?12l', (s) => s.blinkOption],
    ['DECSCUSR steady bar', '\x1b[6 q', (s) => [s.cursorStyle, s.cursorStyleBlink]],
    ['DECSCUSR blinking underline', '\x1b[3 q', (s) => [s.cursorStyle, s.cursorStyleBlink]],
    ['DECSTBM scroll region', 'a\r\nb\r\n\x1b[2;10r\x1b[7;3H', (s) => [s.scrollRegion, s.cursor]],
  ];

  for (const [name, seq, pick] of MODES) {
    it(name, async () => {
      const before = pick(state(fresh()));
      const { source, restored } = await roundTrip(`hello\r\n${seq}`);
      const want = pick(state(source));
      expect(want, 'the sequence changes the mode from a fresh xterm').not.toEqual(before);
      expect(pick(state(restored))).toEqual(want);
    });
  }

  it('all of them at once, with output after: the whole state and the screen match', async () => {
    const all = '\x1b[?1h\x1b[?66h\x1b[?2004h\x1b[?1004h\x1b[?1002h\x1b[?1006h\x1b[?25l\x1b[4 q\x1b[?45h\x1b[3;18r\x1b[9;4H';
    const { source, restored } = await roundTrip(`top line\r\n${all}middle\x1b[1;31m red`);
    expect(state(restored)).toEqual(state(source));
    expect(text(restored)).toBe(text(source));
    // What comes next lands the same way in both: the cursor, the attributes and the scroll region carried over.
    await write(source, ' next\r\n\r\n\r\n');
    await write(restored, ' next\r\n\r\n\r\n');
    expect(text(restored)).toBe(text(source));
    expect(state(restored)).toEqual(state(source));
  });

  it('modesBeyondSerialize adds nothing for a terminal in its defaults', () => {
    expect(modesBeyondSerialize(fresh())).toBe('');
  });
});

describe('the screen', () => {
  it('a program in the alternate screen: the snapshot holds both buffers, and leaving it brings the shell back', async () => {
    const { source, restored } = await roundTrip('$ ls\r\nREADME.md\r\n$ vim\x1b[?1049h\x1b[2J\x1b[H~\r\n~\r\n\x1b[1;1H# notes');
    expect(restored.buffer.active.type).toBe('alternate');
    expect(text(restored)).toBe(text(source));
    await write(source, '\x1b[?1049l');
    await write(restored, '\x1b[?1049l');
    expect(restored.buffer.active.type).toBe('normal');
    expect(text(restored)).toBe(text(source));
    expect(text(restored)).toContain('README.md');
    expect(state(restored).cursor).toEqual(state(source).cursor);
  });

  it(`keeps ${TERMINAL_MIRROR_SCROLLBACK} lines of scrollback`, async () => {
    const lines = Array.from({ length: 3000 }, (_, i) => `line ${i}`).join('\r\n');
    const { restored } = await roundTrip(lines, 40, 10);
    const all = text(restored).split('\n');
    expect(all.at(-1)).toBe('line 2999');
    expect(all.length).toBe(TERMINAL_MIRROR_SCROLLBACK + 10);
    expect(all[0]).toBe(`line ${3000 - TERMINAL_MIRROR_SCROLLBACK - 10}`);
  });

  it('snapshots at the size it has, and follows a resize', async () => {
    const mirror = createTerminalMirror(80, 24);
    mirror.write('wide');
    mirror.resize(120, 40);
    const snap = await mirror.snapshot();
    expect([snap.cols, snap.rows]).toEqual([120, 40]);
    expect([mirror.cols, mirror.rows]).toEqual([120, 40]);
    mirror.dispose();
  });
});

describe('pace: main keeps its event loop', () => {
  it('parses a chunk in the turn it is fed (xterm\'s write buffer still parses at once after handleUserInput)', () => {
    const mirror = createTerminalMirror(80, 24);
    mirror.write('typed at the prompt\r\n');
    expect(mirror.backlog).toBe(0);
    mirror.dispose();
  });

  it(`a burst is parsed ${MIRROR_TURN_MS} ms at a time: the rest waits for later turns, and other work runs in between`, async () => {
    const mirror = createTerminalMirror(120, 40);
    const line = (i: number) => `\x1b[3${i % 8}m${`row ${i} `.padEnd(100, '·')}\x1b[0m\r\n`;
    let burst = '';
    for (let i = 0; i < 60_000; i++) burst += line(i);   // about 7 MB, coloured
    const started = performance.now();
    mirror.write(burst);
    const firstTurn = performance.now() - started;
    expect(mirror.backlog).toBeGreaterThan(0);
    // Other work gets turns of the loop while the rest is parsed.
    let turns = 0;
    let counting = true;
    const count = () => {
      turns++;
      if (counting) setImmediate(count);
    };
    setImmediate(count);
    const snap = await mirror.snapshot();
    const whole = performance.now() - started;
    counting = false;
    // A slice past the budget, never the whole burst. Measured against the whole parse rather than the wall clock, so a loaded
    // machine (a CI runner building the renderer in the next worker) slows both sides alike.
    expect(firstTurn).toBeLessThan(whole / 4);
    expect(turns).toBeGreaterThan(3);
    expect(mirror.backlog).toBe(0);
    expect(snap.offset).toBe(burst.length);
    expect(snap.snapshot).toContain('row 59999');
    mirror.dispose();
  });

  it('a chunk past its backlog bound is left out of the mirror, and the offset still counts it', async () => {
    const mirror = createTerminalMirror(80, 24);
    mirror.write('kept ');
    expect(mirror.write('z'.repeat(MIRROR_BACKLOG_MAX_CHARS + 1))).toBe(5 + MIRROR_BACKLOG_MAX_CHARS + 1);
    expect(mirror.backlog).toBe(0);
    mirror.write('after');
    const snap = await mirror.snapshot();
    expect(snap.snapshot).toContain('kept after');
    expect(snap.snapshot).not.toContain('z');
    mirror.dispose();
  });
});

describe('offsets', () => {
  it('counts UTF-16 units, and a snapshot is exactly the output before it while more is still arriving', async () => {
    const mirror = createTerminalMirror(80, 24);
    expect(mirror.write('é🙂\r\n')).toBe('é🙂\r\n'.length);
    // Lots queued behind the snapshot: xterm is still parsing when it is asked, and later chunks keep coming.
    const before = Array.from({ length: 4000 }, (_, i) => `before ${i}\r\n`);
    for (const chunk of before) mirror.write(chunk);
    const offset = mirror.offset;
    const pending = mirror.snapshot();
    for (let i = 0; i < 2000; i++) mirror.write(`after ${i}\r\n`);
    const snap = await pending;
    expect(snap.offset).toBe(offset);
    expect(snap.snapshot).toContain('before 3999');
    expect(snap.snapshot).not.toContain('after 0');
    // The snapshot plus the output past its offset is the whole screen, nothing twice and nothing missing.
    const restored = fresh();
    await write(restored, snap.snapshot);
    for (let i = 0; i < 2000; i++) await write(restored, `after ${i}\r\n`);
    const reference = createTerminalMirror(80, 24);
    reference.write('é🙂\r\n');
    for (const chunk of before) reference.write(chunk);
    for (let i = 0; i < 2000; i++) reference.write(`after ${i}\r\n`);
    const whole = fresh();
    await write(whole, (await reference.snapshot()).snapshot);
    expect(text(restored).split('\n').slice(-1000)).toEqual(text(whole).split('\n').slice(-1000));
    mirror.dispose();
    reference.dispose();
  });

  it('never answers a query: DA, DSR and colour queries in the output make no reply anyone can hear', async () => {
    const mirror = createTerminalMirror(80, 24);
    const replies: string[] = [];
    // The only way a reply could leave the mirror is xterm's onData: prove the queries do make the parser reply, and that the mirror's
    // own terminal has no listener for it.
    const probe = fresh();
    probe.onData((d) => replies.push(d));
    const queries = '\x1b[c\x1b[>c\x1b[6n\x1b[5n\x1b]10;?\x07\x1b]11;?\x07';
    await write(probe, queries);
    expect(replies.length).toBeGreaterThan(0);
    mirror.write(queries);
    const snap = await mirror.snapshot();
    expect(snap.snapshot).not.toContain('\x1b[c');
    expect(snap.snapshot).not.toContain('\x1b[6n');
    mirror.dispose();
  });

  it('a snapshot still waiting when the mirror is disposed answers with the screen parsed so far; later writes only count', async () => {
    const mirror = createTerminalMirror(20, 5);
    mirror.write('kept');
    await mirror.snapshot();
    mirror.write(' queued');
    const pending = mirror.snapshot();
    mirror.dispose();
    const snap = await pending;
    expect(snap.snapshot).toContain('kept');
    expect(snap.offset).toBe(11);
    expect(mirror.write('x')).toBe(12);
    await expect(mirror.snapshot()).resolves.toMatchObject({ offset: 12 });
  });
});
