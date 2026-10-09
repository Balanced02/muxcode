// Terminals per conversation (right-panel dock + Terminal tab): pty lifecycle over terminal.open/write/resize/close, the
// terminal.data / terminal.exit / terminal.limit / terminal.typedIn events, tabs + split per conversation, and which mounted view shows
// them.
//
// A session outlives the view that shows it: hiding the dock (⌘J) or switching tabs keeps the shell running. Output goes to a
// TerminalScreen (the xterm instance from components/terminal/xtermScreens.ts, a fake in tests); output that arrives before a
// screen is attached is buffered. Events for a terminal id the store does not know yet (the open reply still in flight) are held
// briefly and replayed once the id is known. ARCHITECTURE §5.9 (TerminalManager), §4 (terminal.* IPC).
// Shells are not kept forever: a shell of a session that no view shows and nobody used (no input, no output) for
// IDLE_TERMINAL_CLOSE_MS is closed by sweepIdleTerminals (every minute), so browsing sessions does not pile up login shells.
//
// Session windows (§5.10, §6.2): a session's terminals follow it between windows. The window it leaves forgets them (forget: nothing is
// closed; main has parked them), and the window that holds it next takes them over (adopt, pulled and idempotent): each comes with its
// screen as main's mirror serialised it and the offset of the output that screen holds, so a terminal.data at or below that offset is
// already on screen and is dropped (or cut where it straddles it). While the snapshot is being parsed the new xterm's own replies (to a
// DA, DSR or colour query the snapshot replays) are dropped, never written into the pty (`replaying`). Exited tabs come back as exited,
// with their last screen and exit line; a TUI's usage-limit banner comes back unless the owner had dismissed it. A tab's pty is named by
// `lastTerminalId` after it exits, so closing an exited tab drops main's tombstone of it (and it does not come back on the next move).
//
// A command typed in for the owner (DESIGN §6.1 background time limit: "Run it in a terminal", "Move it to a terminal"): `open` with
// `typed` labels the tab with the command, asks main to type it in once the shell's line editor is ready (terminal.open `initialInput`,
// never a newline: nothing runs until the owner presses ↵), and shows an info line over the pane until that first ↵. The first ↵ counts
// only once main says the command is on the prompt (terminal.typedIn): a ↵ before that is held until it is, at most TYPING_HOLD_MS, and
// then goes to the shell as it is (an rc file may be reading a line); a shell that never got ready gets nothing typed, and the line
// offers the command to copy. The tab's first ↵ may first run a hook (`beforeRun`: stop the background copy so its port is free); the ↵,
// and whatever is typed after it, wait for the hook — at most FIRST_RUN_HOLD_MS — in order. A ↵ inside a bracketed paste runs nothing,
// so it is not that ↵. Only that tab, only its first run. A tab another window takes over keeps neither the info line nor the hook (the
// carry names tabs, not intentions).

import { create } from 'zustand';
import type { MuxEvent } from '@shared/ipc';
import type { LimitBlock, TerminalKind } from '@shared/models';
import { IDLE_TERMINAL_CLOSE_MS, type AdoptedTerminal, type SessionCarry } from '@shared/sessionWindows';
import { api, errorMessage } from '../lib/api';
import { onMuxEvent } from '../lib/events';
import { routeConversationId } from '../lib/router';
import { useUiStore } from './uiStore';

export type TerminalStatus = 'opening' | 'running' | 'exited' | 'error';
export type TerminalVariant = 'dock' | 'tab';

export interface TerminalSession {
  /** Local id, stable across Reopen (the pty's terminalId changes). */
  key: string;
  conversationId: string;
  kind: TerminalKind;
  /** Tab label: "zsh", "zsh 2", "claude". */
  label: string;
  /** The live pty; undefined while opening, after exit or after a failed open. */
  terminalId?: string;
  /** The pty this tab last had, kept after it exits: the exited tab's tombstone in main (closing the tab drops it; the carry names it). */
  lastTerminalId?: string;
  status: TerminalStatus;
  /** terminal.exit code; null when the process died from a signal. */
  exitCode?: number | null;
  error?: string;
  /** terminal.limit (claude kind): the account hit a usage limit inside the TUI. Cleared by dismissLimit / reopen. */
  limit?: LimitBlock;
  /** The owner dismissed the limit banner: it stays dismissed when the tab moves to another window (the carry says so). */
  limitDismissed?: boolean;
  /** An info line over the pane: a command typed in for the owner to run (TypedCommand.note), until its first ↵ has gone through. */
  note?: string;
  /** The first ↵ is being held while the tab's beforeRun runs (the note says what it waits for). */
  holding?: boolean;
  /** Main has not typed the command in yet (it waits for the shell's line editor; terminal.typedIn ends it). */
  typing?: boolean;
  /** A typed-in command waits for its first ↵ (TypedCommand): the next ↵ or ⌃J typed here runs beforeRun first. */
  awaitingRun?: boolean;
  /** The shell never got ready, so nothing was typed in: the info line (TypedCommand.failNote) offers this command to copy. */
  copy?: string;
  openedAt: number;
}

/** A command typed into a new shell tab and not run (TerminalOpenRequest.typed). */
export interface TypedCommand {
  /** Typed in by main once the shell is ready (terminal.open `initialInput`): it must hold no control character (typeInRefusal). */
  input: string;
  /** The tab's info line once main typed it in, until its first ↵: what was typed in, and that ↵ runs it. */
  note: string;
  /** The info line until main has typed it in (default `note`). */
  waitNote?: string;
  /** The info line when the shell never got ready and nothing was typed in (it offers `input` to copy). */
  failNote?: string;
  /**
   * Runs at the tab's first ↵ (or ⌃J) before that keystroke reaches the shell; what is typed after it waits behind it, in order. Never
   * longer than FIRST_RUN_HOLD_MS: then the keystroke goes through anyway.
   */
  beforeRun?: () => void | Promise<void>;
  /** The info line while beforeRun runs. */
  holdNote?: string;
  /**
   * The session's background command this restarts (DESIGN §6.1 Run it / Move it to a terminal): sent with `input` as terminal.open
   * `limitTaskId`, so while this terminal lives main's session summary stops offering its time limit to a phone.
   */
  limitTaskId?: string;
}

export interface TerminalGroup {
  conversationId: string;
  /** Session keys in tab order. */
  tabs: string[];
  active?: string;
  /** Second session shown beside the active one (split). */
  split?: string;
}

/** A mounted TerminalView. Only the owner (selectHostOwner) renders the terminals; the others show where they are. */
export interface TerminalHost {
  id: string;
  variant: TerminalVariant;
  /** Mount order. */
  seq: number;
  /** Set by "Show here"; the most recent claim wins over variant priority. 0 = never claimed. */
  pinned: number;
}

/** Output sink for one session: the xterm instance (or a test fake). */
export interface TerminalScreen {
  /** `parsed` runs once the screen has parsed `data` (xterm's write callback), before anything written after it. */
  write(data: string, parsed?: () => void): void;
  dispose(): void;
}

export interface TerminalOpenRequest {
  cols?: number;
  rows?: number;
  /** Make the new session the active tab (default true). */
  activate?: boolean;
  /** The tab's label instead of "zsh 2" (a typed-in command's first line). */
  label?: string;
  /** kind 'shell': a command typed in but not run, with an info line until the first ↵ (DESIGN §6.1). */
  typed?: TypedCommand;
}

export interface TerminalState {
  sessions: Record<string, TerminalSession>;
  /** By conversationId. */
  groups: Record<string, TerminalGroup>;
  /** Mounted views by conversationId. */
  hosts: Record<string, TerminalHost[]>;

  /**
   * Open a terminal for the conversation and resolve with its key once terminal.open settles (the session shows `error` when it
   * rejects). At most one `claude` terminal per conversation (TerminalManager rule): asking again activates (and, after an exit,
   * reopens) the existing one.
   */
  open(conversationId: string, kind?: TerminalKind, o?: TerminalOpenRequest): Promise<string>;
  /** Start a new pty for an exited or failed session, keeping its tab and scrollback. */
  reopen(key: string): Promise<void>;
  /** Kill the pty (terminal.close) and drop the session, its tab and its screen. */
  close(key: string): Promise<void>;
  closeAll(conversationId: string): Promise<void>;
  /** Keyboard input from the screen -> terminal.write (ignored unless running). */
  write(key: string, data: string): void;
  /** Screen size -> terminal.resize (deduped; remembered for opens and reopens). */
  resize(key: string, cols: number, rows: number): void;
  setActive(conversationId: string, key: string): void;
  /** Show a second terminal beside the active one (opening a shell when there is no other tab), or stop splitting. */
  toggleSplit(conversationId: string): Promise<void>;
  dismissLimit(key: string): void;
  /** terminal.data / terminal.exit / terminal.limit / terminal.typedIn. Other events are ignored. */
  applyEvent(e: MuxEvent): void;
  /**
   * Takes over the session's terminals that wait for this window (terminal.adopt; §5.10 session windows): parked when the session left
   * another window, or exited there (tombstones). Idempotent, and one call at a time per session (a second caller shares the first's):
   * resolves the keys of the tabs it added, in the order main listed them. [] when nothing waits, or this window does not hold the
   * session. `layout` (the carry's terminal part) puts the tabs back in the order they had, with their labels, the failed tabs no pty
   * ever backed, the active and split tabs, and the banners the owner had dismissed.
   */
  adopt(conversationId: string, layout?: TerminalLayout): Promise<string[]>;
  /**
   * The session left this window (its terminals are parked in main for the window that holds it now): drops its tabs, screens and
   * buffers without closing a single pty.
   */
  forget(conversationId: string): void;
  /** The session's tabs as the carry names them (`CarriedTerminalTab`), with the active and split tab. */
  layoutOf(conversationId: string): TerminalLayout | undefined;

  registerHost(conversationId: string, variant: TerminalVariant): string;
  unregisterHost(conversationId: string, hostId: string): void;
  /** "Show here": this view takes the terminals from another mounted view. */
  claimHost(conversationId: string, hostId: string): void;
}

/** A session's terminal tabs between windows: the carry's `terminal` part (@shared/sessionWindows), without the dock state. */
export type TerminalLayout = Omit<NonNullable<SessionCarry['terminal']>, 'dockOpen'>;

export const DEFAULT_TERMINAL_SIZE = { cols: 80, rows: 24 } as const;
/** Output kept for a session whose screen is not attached yet (bytes, oldest chunks dropped first). */
export const PENDING_OUTPUT_LIMIT = 2 * 1024 * 1024;
/** A shell of a session nobody looks at or uses for this long is closed (sweepIdleTerminals); main's parked-shell sweep uses the same. */
export { IDLE_TERMINAL_CLOSE_MS };
/** How often the idle sweep runs. */
export const IDLE_SWEEP_INTERVAL_MS = 60_000;
/** The longest a tab's first ↵ waits for its beforeRun (a stop that must land before the command runs again). */
export const FIRST_RUN_HOLD_MS = 8_000;
/**
 * The longest a ↵ typed before main typed the command in waits for it (terminal.typedIn): long enough for the command already on its
 * way, short enough for an rc file that is reading a line. Then it goes to the shell as it is.
 */
export const TYPING_HOLD_MS = 1_000;
const ORPHAN_IDS_LIMIT = 32;
const ORPHAN_EVENTS_LIMIT = 512;
const CLOSED_IDS_LIMIT = 256;

export function terminalKindLabel(kind: TerminalKind): string {
  return kind === 'claude' ? 'claude' : 'zsh';
}

/** Dim line written when the process ends (and the cursor hidden). */
export function exitLine(exitCode: number | null | undefined): string {
  const text = exitCode === null || exitCode === undefined ? 'Process terminated' : `Process exited with code ${exitCode}`;
  // The cursor is hidden until a reopen: nothing reads input any more.
  return `\r\n\x1b[2m[${text}]\x1b[0m\r\n\x1b[?25l`;
}

const VARIANT_PRIORITY: Record<TerminalVariant, number> = { dock: 0, tab: 1 };

/** The view that renders a conversation's terminals: the latest "Show here", else the Terminal tab over the dock, else the newest mount. */
export function selectHostOwner(hosts: readonly TerminalHost[] | undefined): TerminalHost | undefined {
  let best: TerminalHost | undefined;
  for (const h of hosts ?? []) {
    if (!best) best = h;
    else if (h.pinned !== best.pinned) best = h.pinned > best.pinned ? h : best;
    else if (h.variant !== best.variant) best = VARIANT_PRIORITY[h.variant] > VARIANT_PRIORITY[best.variant] ? h : best;
    else if (h.seq > best.seq) best = h;
  }
  return best;
}

// ---- module state (not rendered) -----------------------------------------------------------------------------------

let keySeq = 0;
let hostSeq = 0;
const screens = new Map<string, TerminalScreen>();
const pending = new Map<string, { chunks: string[]; bytes: number }>();
const sizes = new Map<string, { cols: number; rows: number }>();
const startSeq = new Map<string, number>();
const byTerminalId = new Map<string, string>();
const orphans = new Map<string, MuxEvent[]>();
const closedIds = new Set<string>();
/** Session key -> last input or output (ms). */
const lastActivity = new Map<string, number>();
/** conversationId -> when a view last showed its terminals (set on mount and unmount of a TerminalView). */
const lastSeen = new Map<string, number>();
/** Session key -> the adopted screen, written first when its screen attaches. */
const snapshots = new Map<string, string>();
/** Session keys whose screen is still parsing an adopted snapshot: its own replies are dropped, never sent to the pty. */
const replaying = new Set<string>();
/** Adopted terminal id -> the offset its snapshot holds output up to: terminal.data at or below it is already on screen. */
const replayedTo = new Map<string, number>();
/** Session keys whose next resize is sent even when the size is unchanged: the new owner's first resize repaints the program (§5.9). */
const forceResize = new Set<string>();
/** Adoptions in flight, by conversation. */
const adopting = new Map<string, Promise<string[]>>();
/** Session key -> the command main types in at its first start (TypedCommand.input, with its limitTaskId); dropped once a pty took it. */
const typedInputs = new Map<string, Pick<TypedCommand, 'input' | 'limitTaskId'>>();
/** Session key -> what its first ↵ runs first (TypedCommand.beforeRun), and the note while it does. */
const beforeRuns = new Map<string, { run?: TypedCommand['beforeRun']; holdNote?: string }>();
/** Session key -> its info lines and command until main says whether it typed it in (terminal.typedIn). */
const typedNotes = new Map<string, { note: string; failNote?: string; input: string }>();
/**
 * Session key -> input typed from its held first ↵ on, written once beforeRun has finished (or FIRST_RUN_HOLD_MS passed) — or, for a ↵
 * typed before main typed the command in, once it has (or TYPING_HOLD_MS passed: `typingHolds`).
 */
const heldInput = new Map<string, string[]>();
/** Session key -> the timer that lets a ↵ held for terminal.typedIn go as it is. */
const typingHolds = new Map<string, ReturnType<typeof setTimeout>>();
let detachEvents: (() => void) | null = null;

function touch(key: string, now = Date.now()): void {
  lastActivity.set(key, now);
}

function output(key: string, data: string): void {
  touch(key);
  const screen = screens.get(key);
  if (screen) {
    screen.write(data);
    return;
  }
  const buf = pending.get(key) ?? { chunks: [], bytes: 0 };
  buf.chunks.push(data);
  buf.bytes += data.length;
  while (buf.bytes > PENDING_OUTPUT_LIMIT && buf.chunks.length > 1) buf.bytes -= buf.chunks.shift()!.length;
  pending.set(key, buf);
}

/** Attach the output sink of a session; an adopted snapshot, then buffered output, are written first. Returns a detach function. */
export function attachScreen(key: string, screen: TerminalScreen): () => void {
  screens.set(key, screen);
  const snapshot = snapshots.get(key);
  snapshots.delete(key);
  // The snapshot replays the program's queries too: until the screen has parsed it, what the screen answers goes nowhere (`replaying`).
  if (snapshot !== undefined) screen.write(snapshot, () => void replaying.delete(key));
  const buf = pending.get(key);
  pending.delete(key);
  if (buf) for (const chunk of buf.chunks) screen.write(chunk);
  return () => {
    if (screens.get(key) === screen) screens.delete(key);
  };
}

export function hasScreen(key: string): boolean {
  return screens.has(key);
}

/** Last size reported for a session (the default until its screen has been fitted). */
export function terminalSize(key: string): { cols: number; rows: number } {
  return sizes.get(key) ?? DEFAULT_TERMINAL_SIZE;
}

function rememberClosed(terminalId: string): void {
  closedIds.add(terminalId);
  if (closedIds.size > CLOSED_IDS_LIMIT) closedIds.delete(closedIds.values().next().value!);
  orphans.delete(terminalId);
}

function holdOrphan(terminalId: string, e: MuxEvent): void {
  if (closedIds.has(terminalId)) return;
  const list = orphans.get(terminalId) ?? [];
  if (list.length >= ORPHAN_EVENTS_LIMIT) return;
  list.push(e);
  orphans.set(terminalId, list);
  if (orphans.size > ORPHAN_IDS_LIMIT) orphans.delete(orphans.keys().next().value!);
}

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

/**
 * Where the first ↵ or ⌃J the shell acts on is in a chunk of input, or -1. Not one inside a bracketed paste (ESC[200~ … ESC[201~, which
 * xterm sends as one chunk while the shell asked for it): zsh inserts a pasted line break as text, and runs nothing.
 */
export function runKeyAt(data: string): number {
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    if (c === '\r' || c === '\n') return i;
    if (c === '\x1b' && data.startsWith(PASTE_START, i)) {
      const end = data.indexOf(PASTE_END, i + PASTE_START.length);
      if (end < 0) return -1;
      i = end + PASTE_END.length - 1;
    }
  }
  return -1;
}

function ensureEvents(): void {
  if (detachEvents) return;
  const off = onMuxEvent((e) => useTerminalStore.getState().applyEvent(e));
  // A reload or a closed window drops this store, but the ptys live in main, and main decides what becomes of them when the page goes
  // (ARCHITECTURE §5.10 Per window, Parking): it closes them, so a claude terminal never keeps the session's single-writer lock (§0
  // rule 6) with no view left to close it, or parks them — a session window's always, the main window's while a quit asks, which a
  // page cannot know and another window may yet call off. So the page closes nothing on its way out.
  const sweep = setInterval(() => void sweepIdleTerminals(), IDLE_SWEEP_INTERVAL_MS);
  detachEvents = () => {
    off();
    clearInterval(sweep);
  };
}

/**
 * Closes the shells of sessions that are not on screen and were idle for IDLE_TERMINAL_CLOSE_MS: no TerminalView of the session is
 * mounted, it is not the session the window shows, and neither input nor output happened since max(opened, last shown, last activity).
 * Claude TUI terminals stay (they may run a long turn and hold the session). Returns the keys it closed.
 */
export async function sweepIdleTerminals(now: number = Date.now()): Promise<string[]> {
  const st = useTerminalStore.getState();
  const viewed = routeConversationId(useUiStore.getState().route);
  const idle = Object.values(st.sessions).filter((s) => {
    if (s.kind !== 'shell' || s.conversationId === viewed || (st.hosts[s.conversationId]?.length ?? 0) > 0) return false;
    const since = Math.max(s.openedAt, lastSeen.get(s.conversationId) ?? 0, lastActivity.get(s.key) ?? 0);
    return now - since >= IDLE_TERMINAL_CLOSE_MS;
  });
  await Promise.all(idle.map((s) => st.close(s.key)));
  return idle.map((s) => s.key);
}

const clampDim = (n: number) => Math.max(1, Math.min(2000, Math.round(Number.isFinite(n) ? n : 1)));

/** The part of a terminal.data chunk that is not on screen yet, after an adopted snapshot (undefined: all of it is). */
function afterSnapshot(e: Extract<MuxEvent, { type: 'terminal.data' }>): string | undefined {
  const to = replayedTo.get(e.terminalId);
  if (to === undefined || e.offset === undefined) return e.data;
  if (e.offset <= to) return undefined;
  replayedTo.delete(e.terminalId);   // output arrives in order: everything from here on is new
  const start = e.offset - e.data.length;
  return start >= to ? e.data : e.data.slice(to - start);
}

/** Drops everything this store keeps for one session key, without touching its pty. */
function dropLocal(key: string): void {
  const screen = screens.get(key);
  screens.delete(key);
  pending.delete(key);
  sizes.delete(key);
  startSeq.delete(key);
  lastActivity.delete(key);
  snapshots.delete(key);
  replaying.delete(key);
  forceResize.delete(key);
  typedInputs.delete(key);
  beforeRuns.delete(key);
  typedNotes.delete(key);
  heldInput.delete(key);
  clearTimeout(typingHolds.get(key));
  typingHolds.delete(key);
  try {
    screen?.dispose();
  } catch (err) {
    console.warn('[terminal] screen dispose failed', err);
  }
}

export const useTerminalStore = create<TerminalState>()((set, get) => {
  const patchSession = (key: string, p: Partial<TerminalSession>) => {
    const s = get().sessions[key];
    if (s) set({ sessions: { ...get().sessions, [key]: { ...s, ...p } } });
  };
  const patchGroup = (conversationId: string, g: TerminalGroup | undefined) => {
    const groups = { ...get().groups };
    if (g) groups[conversationId] = g;
    else delete groups[conversationId];
    set({ groups });
  };

  /** Takes a tab out of its group (the next one becomes active) and drops the session and its screen; never closes its pty. */
  const removeTab = (key: string) => {
    const s = get().sessions[key];
    if (!s) return;
    const sessions = { ...get().sessions };
    delete sessions[key];
    set({ sessions });
    const g = get().groups[s.conversationId];
    if (g) {
      const i = g.tabs.indexOf(key);
      const tabs = g.tabs.filter((k) => k !== key);
      let { active, split } = g;
      if (split === key) split = undefined;
      if (active === key) {
        active = split ?? tabs[Math.min(Math.max(i, 0), tabs.length - 1)];
        if (split === active) split = undefined;
      }
      patchGroup(s.conversationId, tabs.length ? { ...g, tabs, active, split } : undefined);
    }
    if (s.terminalId && byTerminalId.get(s.terminalId) === key) byTerminalId.delete(s.terminalId);
    dropLocal(key);
  };

  /** One terminal taken over (adopt): a new tab with its screen, running or exited. undefined when this window already shows it. */
  const adoptOne = (conversationId: string, t: AdoptedTerminal): string | undefined => {
    if (!t || typeof t.terminalId !== 'string' || typeof t.snapshot !== 'string') return undefined;
    const id = t.terminalId;
    const here = Object.values(get().sessions).some((x) => x.terminalId === id || x.lastTerminalId === id);
    if (here) return undefined;
    const key = `term-${++keySeq}`;
    const group = get().groups[conversationId];
    const kind = t.kind === 'claude' ? 'claude' : 'shell';
    const sameKind = (group?.tabs ?? []).filter((k) => get().sessions[k]?.kind === kind).length;
    const exited = t.exited !== undefined;
    const session: TerminalSession = {
      key, conversationId, kind, label: t.label ?? (sameKind ? `${terminalKindLabel(kind)} ${sameKind + 1}` : terminalKindLabel(kind)),
      lastTerminalId: id, status: exited ? 'exited' : 'running', openedAt: Date.now(),
      ...(exited ? { exitCode: t.exited!.exitCode } : { terminalId: id }),
      ...(t.limit ? { limit: t.limit } : {}),
    };
    sizes.set(key, { cols: clampDim(t.cols), rows: clampDim(t.rows) });
    closedIds.delete(id);
    const held = orphans.get(id);
    orphans.delete(id);
    if (exited) {
      snapshots.set(key, t.snapshot + exitLine(t.exited!.exitCode));
      rememberClosed(id);   // it has ended: a stray event for it is nothing to show
    } else {
      snapshots.set(key, t.snapshot);
      replaying.add(key);
      replayedTo.set(id, Number.isFinite(t.offset) ? t.offset : 0);
      forceResize.add(key);
      byTerminalId.set(id, key);
    }
    touch(key);
    set({ sessions: { ...get().sessions, [key]: session } });
    const g = get().groups[conversationId] ?? { conversationId, tabs: [] };
    patchGroup(conversationId, { ...g, tabs: [...g.tabs, key], active: g.active ?? key });
    // Output and an exit main sent after the handover but before this reply: at or below the snapshot's offset it is already on screen.
    if (!exited) for (const e of held ?? []) get().applyEvent(e);
    return key;
  };

  /**
   * Puts a session's tabs back as the carry names them: the order, the labels, the dismissed banners, the failed tabs no pty backed, the
   * active and split tab. A tab the carry names that did not come back is skipped; a tab it does not name stays, after the named ones.
   */
  const applyLayout = (conversationId: string, layout: TerminalLayout) => {
    if (!layout || !Array.isArray(layout.tabs)) return;
    const g = get().groups[conversationId] ?? { conversationId, tabs: [] };
    const here = g.tabs.map((k) => get().sessions[k]).filter((x): x is TerminalSession => !!x);
    const byId = new Map<string, TerminalSession>();
    for (const x of here) for (const id of [x.terminalId, x.lastTerminalId]) if (id) byId.set(id, x);
    const sessions = { ...get().sessions };
    const order: string[] = [];
    const at: (string | undefined)[] = [];
    for (const tab of layout.tabs) {
      if ('terminalId' in tab.ref) {
        const x = byId.get(tab.ref.terminalId);
        if (!x || order.includes(x.key)) {
          at.push(undefined);
          continue;
        }
        order.push(x.key);
        at.push(x.key);
        sessions[x.key] = {
          ...sessions[x.key]!,
          ...(tab.label ? { label: tab.label } : {}),
          ...(tab.limitDismissed ? { limit: undefined, limitDismissed: true } : {}),
        };
      } else {
        // A tab whose open failed in the other window: no pty ever backed it, so it comes back as it was, with its error and Reopen.
        const key = `term-${++keySeq}`;
        const label = tab.label ?? tab.ref.local.label;
        sessions[key] = {
          key, conversationId, kind: /^claude(\s|$)/.test(label) ? 'claude' : 'shell', label, status: 'error', openedAt: Date.now(),
          ...(tab.ref.local.error ? { error: tab.ref.local.error } : {}),
        };
        order.push(key);
        at.push(key);
      }
    }
    const tabs = [...order, ...g.tabs.filter((k) => !order.includes(k))];
    if (tabs.length === 0) return;
    const pick = (i: number | undefined) => (i !== undefined ? at[i] : undefined);
    const active = pick(layout.active) ?? (g.active && tabs.includes(g.active) ? g.active : tabs[0]);
    const split = pick(layout.split);
    set({ sessions });
    patchGroup(conversationId, { conversationId, tabs, active, ...(split && split !== active ? { split } : {}) });
  };

  const start = async (key: string) => {
    const s = get().sessions[key];
    if (!s) return;
    ensureEvents();
    const seq = (startSeq.get(key) ?? 0) + 1;
    startSeq.set(key, seq);
    const size = terminalSize(key);
    patchSession(key, { status: 'opening', terminalId: undefined, exitCode: undefined, error: undefined, limit: undefined });
    try {
      const typedIn = typedInputs.get(key);
      const { terminalId, moved } = await api.terminal.open(s.conversationId, {
        cols: size.cols, rows: size.rows, kind: s.kind,
        ...(typedIn?.input ? { initialInput: typedIn.input, ...(typedIn.limitTaskId ? { limitTaskId: typedIn.limitTaskId } : {}) } : {}),
      });
      typedInputs.delete(key);   // typed in once: a Reopen starts a plain shell
      if (moved) {
        // The session left this window while the pty (or the TUI) started: main parked it for the window that holds the session now,
        // which takes it over. This tab goes, and nothing is closed (§5.10 session windows).
        if (get().sessions[key] && startSeq.get(key) === seq) removeTab(key);
        return;
      }
      if (!get().sessions[key] || startSeq.get(key) !== seq) {
        // Closed (or restarted) while the open was in flight: the new pty has no view.
        rememberClosed(terminalId);
        api.terminal.close(terminalId).catch(() => undefined);
        return;
      }
      byTerminalId.set(terminalId, key);
      patchSession(key, { terminalId, lastTerminalId: terminalId, status: 'running' });
      const now = terminalSize(key);
      if (now.cols !== size.cols || now.rows !== size.rows) api.terminal.resize(terminalId, now.cols, now.rows).catch(() => undefined);
      const held = orphans.get(terminalId);
      orphans.delete(terminalId);
      for (const e of held ?? []) get().applyEvent(e);
    } catch (err) {
      if (get().sessions[key] && startSeq.get(key) === seq) patchSession(key, { status: 'error', error: errorMessage(err) });
    }
  };

  /** The typed-in command's first ↵ (`data` starts with it): run beforeRun, holding the keystroke and what follows until it settles. */
  const firstRun = (key: string, data: string) => {
    const s = get().sessions[key];
    if (!s?.terminalId) return;
    const hook = beforeRuns.get(key);
    beforeRuns.delete(key);
    if (!hook?.run) {
      patchSession(key, { awaitingRun: false, note: undefined });
      api.terminal.write(s.terminalId, data).catch(() => undefined);
      return;
    }
    heldInput.set(key, [data]);
    patchSession(key, { awaitingRun: false, holding: true, ...(hook.holdNote ? { note: hook.holdNote } : {}) });
    let ran: Promise<void>;
    try {
      ran = Promise.resolve(hook.run());   // at once: the ↵ is the moment it is for
    } catch (err) {
      ran = Promise.reject(err);
    }
    const bounded = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, FIRST_RUN_HOLD_MS);
      void ran
        .catch((err: unknown) => console.warn('[terminal] before the first run', errorMessage(err)))
        .finally(() => {
          clearTimeout(timer);
          resolve();
        });
    });
    void bounded.then(() => {
      const queued = heldInput.get(key);
      heldInput.delete(key);
      const cur = get().sessions[key];
      if (!cur) return;
      patchSession(key, { holding: undefined, note: undefined });
      if (queued?.length && cur.status === 'running' && cur.terminalId) api.terminal.write(cur.terminalId, queued.join('')).catch(() => undefined);
    });
  };

  /**
   * Lets go of a ↵ (and what followed it) held for terminal.typedIn: as the first run once the command is on the prompt (`asRun`), else
   * as it is — the shell never got ready, or TYPING_HOLD_MS passed (an rc file may be reading that line).
   */
  const releaseTypingHold = (key: string, asRun: boolean) => {
    if (!typingHolds.has(key)) return;
    clearTimeout(typingHolds.get(key));
    typingHolds.delete(key);
    const queued = heldInput.get(key);
    heldInput.delete(key);
    const cur = get().sessions[key];
    if (!queued?.length || !cur || cur.status !== 'running' || !cur.terminalId) return;
    if (asRun) firstRun(key, queued.join(''));
    else api.terminal.write(cur.terminalId, queued.join('')).catch(() => undefined);
  };

  return {
    sessions: {},
    groups: {},
    hosts: {},

    async open(conversationId, kind = 'shell', o = {}) {
      const group = get().groups[conversationId];
      const activate = o.activate !== false;
      if (kind === 'claude') {
        const existing = group?.tabs.map((k) => get().sessions[k]).find((s) => s?.kind === 'claude');
        if (existing) {
          if (activate) get().setActive(conversationId, existing.key);
          if (existing.status === 'exited' || existing.status === 'error') await get().reopen(existing.key);
          return existing.key;
        }
      }
      const key = `term-${++keySeq}`;
      const sameKind = (group?.tabs ?? []).filter((k) => get().sessions[k]?.kind === kind).length;
      const typed = kind === 'shell' ? o.typed : undefined;
      const session: TerminalSession = {
        key, conversationId, kind, label: o.label || (sameKind ? `${terminalKindLabel(kind)} ${sameKind + 1}` : terminalKindLabel(kind)),
        status: 'opening', openedAt: Date.now(), ...(typed ? { note: typed.waitNote ?? typed.note, typing: true } : {}),
      };
      if (typed) {
        typedInputs.set(key, { input: typed.input, ...(typed.limitTaskId ? { limitTaskId: typed.limitTaskId } : {}) });
        beforeRuns.set(key, { run: typed.beforeRun, holdNote: typed.holdNote });
        typedNotes.set(key, { note: typed.note, ...(typed.failNote ? { failNote: typed.failNote } : {}), input: typed.input });
      }
      sizes.set(key, { cols: clampDim(o.cols ?? DEFAULT_TERMINAL_SIZE.cols), rows: clampDim(o.rows ?? DEFAULT_TERMINAL_SIZE.rows) });
      const g = group ?? { conversationId, tabs: [] };
      set({ sessions: { ...get().sessions, [key]: session } });
      patchGroup(conversationId, { ...g, tabs: [...g.tabs, key], active: activate || !g.active ? key : g.active });
      await start(key);
      return key;
    },

    async reopen(key) {
      const s = get().sessions[key];
      if (!s || s.status === 'running' || s.status === 'opening') return;
      // The exited pty's tombstone in main goes: this tab has a new pty now, and the old one must not come back as a tab of its own.
      if (s.status === 'exited' && s.lastTerminalId) api.terminal.close(s.lastTerminalId).catch(() => undefined);
      output(key, '\x1b[?25h\r\n');
      await start(key);
    },

    async close(key) {
      const s = get().sessions[key];
      if (!s) return;
      startSeq.set(key, (startSeq.get(key) ?? 0) + 1);   // an open still in flight closes its pty when it lands
      const terminalId = s.terminalId;
      if (terminalId) byTerminalId.delete(terminalId);
      removeTab(key);   // the session is gone, so an open still in flight closes its pty when it lands
      if (terminalId) {
        rememberClosed(terminalId);
        await api.terminal.close(terminalId).catch((err) => console.warn('[terminal] close failed', errorMessage(err)));
      } else if (s.status === 'exited' && s.lastTerminalId) {
        // An exited tab: main keeps its last screen as a tombstone until the tab is closed (§5.9). Closing it drops it, so it never comes
        // back as a tab when the session moves to another window.
        rememberClosed(s.lastTerminalId);
        await api.terminal.close(s.lastTerminalId).catch(() => undefined);
      }
    },

    async closeAll(conversationId) {
      const keys = [...(get().groups[conversationId]?.tabs ?? [])];
      await Promise.all(keys.map((k) => get().close(k)));
    },

    write(key, data) {
      const s = get().sessions[key];
      if (!s || s.status !== 'running' || !s.terminalId || !data) return;
      if (replaying.has(key)) return;   // the screen answering a query in an adopted snapshot: the program asked that long ago
      touch(key);
      const held = heldInput.get(key);
      if (held) {
        held.push(data);   // the first ↵ waits for its beforeRun (or for the command to be typed in): what follows it waits behind it, in order
        return;
      }
      const at = s.awaitingRun || s.typing ? runKeyAt(data) : -1;
      if (at < 0) {
        api.terminal.write(s.terminalId, data).catch(() => undefined);
        return;
      }
      // The typed-in command's first run: ↵ (or ⌃J). What came before it in this chunk goes now; the keystroke waits — for main to type
      // the command in, when it has not yet (it would land on an empty prompt and the command after it), then for beforeRun.
      if (at > 0) api.terminal.write(s.terminalId, data.slice(0, at)).catch(() => undefined);
      if (s.typing) {
        heldInput.set(key, [data.slice(at)]);
        typingHolds.set(key, setTimeout(() => releaseTypingHold(key, false), TYPING_HOLD_MS));
        return;
      }
      firstRun(key, data.slice(at));
    },

    resize(key, cols, rows) {
      const next = { cols: clampDim(cols), rows: clampDim(rows) };
      const prev = sizes.get(key);
      if (prev && prev.cols === next.cols && prev.rows === next.rows && !forceResize.has(key)) return;
      if (!get().sessions[key]) return;
      sizes.set(key, next);
      forceResize.delete(key);
      const s = get().sessions[key]!;
      if (s.status === 'running' && s.terminalId) api.terminal.resize(s.terminalId, next.cols, next.rows).catch(() => undefined);
    },

    setActive(conversationId, key) {
      const g = get().groups[conversationId];
      if (!g || !g.tabs.includes(key) || g.active === key) return;
      // Picking the split partner swaps the two panes rather than showing one terminal twice.
      patchGroup(conversationId, { ...g, active: key, split: g.split === key ? g.active : g.split });
    },

    async toggleSplit(conversationId) {
      const g = get().groups[conversationId];
      if (!g?.active) return;
      if (g.split) {
        patchGroup(conversationId, { ...g, split: undefined });
        return;
      }
      const other = g.tabs.find((k) => k !== g.active);
      if (other) {
        patchGroup(conversationId, { ...g, split: other });
        return;
      }
      const opening = get().open(conversationId, 'shell', { activate: false });
      // The new tab exists synchronously; show it right away (its pty may still be starting).
      const cur = get().groups[conversationId];
      const added = cur?.tabs.find((k) => k !== cur.active);
      if (cur && added) patchGroup(conversationId, { ...cur, split: added });
      await opening;
    },

    dismissLimit(key) {
      if (get().sessions[key]?.limit) patchSession(key, { limit: undefined, limitDismissed: true });
    },

    applyEvent(e) {
      if (e.type !== 'terminal.data' && e.type !== 'terminal.exit' && e.type !== 'terminal.limit' && e.type !== 'terminal.typedIn') return;
      const key = byTerminalId.get(e.terminalId);
      if (!key || !get().sessions[key]) {
        holdOrphan(e.terminalId, e);
        return;
      }
      switch (e.type) {
        case 'terminal.data': {
          const data = afterSnapshot(e);
          if (data) output(key, data);
          return;
        }
        case 'terminal.exit':
          byTerminalId.delete(e.terminalId);
          rememberClosed(e.terminalId);
          replayedTo.delete(e.terminalId);
          beforeRuns.delete(key);   // a typed-in command that never ran: its shell is gone, and a Reopen starts a plain one
          typedNotes.delete(key);
          clearTimeout(typingHolds.get(key));
          typingHolds.delete(key);
          patchSession(key, {
            status: 'exited', exitCode: e.exitCode, terminalId: undefined, note: undefined, awaitingRun: undefined, typing: undefined, copy: undefined,
          });
          output(key, exitLine(e.exitCode));
          return;
        case 'terminal.limit':
          patchSession(key, { limit: e.block, limitDismissed: undefined });
          return;
        case 'terminal.typedIn': {
          // Main typed the command in (after the output that showed the prompt), or gave up: the first ↵ counts from now on, or never.
          const notes = typedNotes.get(key);
          typedNotes.delete(key);
          if (!notes || !get().sessions[key]?.typing) return;
          if (e.typed) {
            patchSession(key, { typing: undefined, awaitingRun: true, note: notes.note });
            releaseTypingHold(key, true);
          } else {
            beforeRuns.delete(key);
            patchSession(key, { typing: undefined, note: notes.failNote, copy: notes.failNote ? notes.input : undefined });
            releaseTypingHold(key, false);
          }
          return;
        }
      }
    },

    adopt(conversationId, layout) {
      const inFlight = adopting.get(conversationId);
      if (inFlight) return inFlight.then(async (keys) => {
        if (layout) applyLayout(conversationId, layout);
        return keys;
      });
      const run = (async () => {
        ensureEvents();
        let adopted: AdoptedTerminal[];
        try {
          adopted = await api.terminal.adopt(conversationId);
        } catch {
          adopted = [];   // another window holds the session, or an older main: nothing to take over
        }
        const keys: string[] = [];
        for (const t of Array.isArray(adopted) ? adopted : []) {
          const key = adoptOne(conversationId, t);
          if (key) keys.push(key);
        }
        if (layout) applyLayout(conversationId, layout);
        return keys;
      })();
      adopting.set(conversationId, run);
      return run.finally(() => {
        if (adopting.get(conversationId) === run) adopting.delete(conversationId);
      });
    },

    forget(conversationId) {
      const keys = Object.values(get().sessions).filter((s) => s.conversationId === conversationId).map((s) => s.key);
      if (keys.length === 0 && !get().groups[conversationId]) return;
      const sessions = { ...get().sessions };
      for (const key of keys) {
        const s = sessions[key]!;
        delete sessions[key];
        for (const id of [s.terminalId, s.lastTerminalId]) {
          if (id && byTerminalId.get(id) === key) byTerminalId.delete(id);
          if (id) {
            orphans.delete(id);
            replayedTo.delete(id);
          }
        }
        dropLocal(key);
      }
      const groups = { ...get().groups };
      delete groups[conversationId];
      set({ sessions, groups });
    },

    layoutOf(conversationId) {
      const g = get().groups[conversationId];
      if (!g) return undefined;
      const tabs: TerminalLayout['tabs'] = [];
      const index = new Map<string, number>();
      for (const key of g.tabs) {
        const s = get().sessions[key];
        if (!s) continue;
        const id = s.terminalId ?? s.lastTerminalId;
        const ref: TerminalLayout['tabs'][number]['ref'] | undefined = id
          ? { terminalId: id }
          : s.status === 'error' ? { local: { label: s.label, ...(s.error ? { error: s.error } : {}) } } : undefined;
        if (!ref) continue;   // still opening: its pty is not known yet (main parks it when it lands, and the host takes it over)
        index.set(key, tabs.length);
        tabs.push({ ref, label: s.label, ...(s.limitDismissed ? { limitDismissed: true } : {}) });
      }
      if (tabs.length === 0) return undefined;
      const active = g.active !== undefined ? index.get(g.active) : undefined;
      const split = g.split !== undefined ? index.get(g.split) : undefined;
      return { tabs, ...(active !== undefined ? { active } : {}), ...(split !== undefined ? { split } : {}) };
    },

    registerHost(conversationId, variant) {
      lastSeen.set(conversationId, Date.now());
      const id = `host-${++hostSeq}`;
      const list = get().hosts[conversationId] ?? [];
      set({ hosts: { ...get().hosts, [conversationId]: [...list, { id, variant, seq: hostSeq, pinned: 0 }] } });
      return id;
    },

    unregisterHost(conversationId, hostId) {
      lastSeen.set(conversationId, Date.now());
      const list = (get().hosts[conversationId] ?? []).filter((h) => h.id !== hostId);
      const hosts = { ...get().hosts };
      if (list.length) hosts[conversationId] = list;
      else delete hosts[conversationId];
      set({ hosts });
    },

    claimHost(conversationId, hostId) {
      const list = get().hosts[conversationId];
      if (!list?.some((h) => h.id === hostId)) return;
      const pinned = ++hostSeq;
      set({ hosts: { ...get().hosts, [conversationId]: list.map((h) => (h.id === hostId ? { ...h, pinned } : h)) } });
    },
  };
});

/** Sessions of a conversation in tab order. */
export function selectGroupSessions(s: Pick<TerminalState, 'groups' | 'sessions'>, conversationId: string): TerminalSession[] {
  return (s.groups[conversationId]?.tabs ?? []).map((k) => s.sessions[k]).filter((x): x is TerminalSession => !!x);
}

/** Test helper: forget every session, screen, buffer and the event subscription (does not call terminal.close). */
export function resetTerminalStoreForTests(): void {
  screens.clear();
  pending.clear();
  sizes.clear();
  startSeq.clear();
  byTerminalId.clear();
  orphans.clear();
  closedIds.clear();
  lastActivity.clear();
  lastSeen.clear();
  snapshots.clear();
  replaying.clear();
  replayedTo.clear();
  forceResize.clear();
  adopting.clear();
  typedInputs.clear();
  beforeRuns.clear();
  typedNotes.clear();
  heldInput.clear();
  for (const timer of typingHolds.values()) clearTimeout(timer);
  typingHolds.clear();
  detachEvents?.();
  detachEvents = null;
  useTerminalStore.setState({ sessions: {}, groups: {}, hosts: {} });
}
