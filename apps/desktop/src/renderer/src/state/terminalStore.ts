// Terminals per conversation (right-panel dock + Terminal tab): pty lifecycle over terminal.open/write/resize/close, the
// terminal.data / terminal.exit / terminal.limit events, tabs + split per conversation, and which mounted view shows them.
//
// A session outlives the view that shows it: hiding the dock (⌘J) or switching tabs keeps the shell running. Output goes to a
// TerminalScreen (the xterm instance from components/terminal/xtermScreens.ts, a fake in tests); output that arrives before a
// screen is attached is buffered. Events for a terminal id the store does not know yet (the open reply still in flight) are held
// briefly and replayed once the id is known. ARCHITECTURE §5.9 (TerminalManager), §4 (terminal.* IPC).
// Shells are not kept forever: a shell of a session that no view shows and nobody used (no input, no output) for
// IDLE_TERMINAL_CLOSE_MS is closed by sweepIdleTerminals (every minute), so browsing sessions does not pile up login shells.

import { create } from 'zustand';
import type { MuxEvent } from '@shared/ipc';
import type { LimitBlock, TerminalKind } from '@shared/models';
import { IDLE_TERMINAL_CLOSE_MS } from '@shared/sessionWindows';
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
  status: TerminalStatus;
  /** terminal.exit code; null when the process died from a signal. */
  exitCode?: number | null;
  error?: string;
  /** terminal.limit (claude kind): the account hit a usage limit inside the TUI. Cleared by dismissLimit / reopen. */
  limit?: LimitBlock;
  openedAt: number;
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
  write(data: string): void;
  dispose(): void;
}

export interface TerminalOpenRequest {
  cols?: number;
  rows?: number;
  /** Make the new session the active tab (default true). */
  activate?: boolean;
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
  /** terminal.data / terminal.exit / terminal.limit. Other events are ignored. */
  applyEvent(e: MuxEvent): void;

  registerHost(conversationId: string, variant: TerminalVariant): string;
  unregisterHost(conversationId: string, hostId: string): void;
  /** "Show here": this view takes the terminals from another mounted view. */
  claimHost(conversationId: string, hostId: string): void;
}

export const DEFAULT_TERMINAL_SIZE = { cols: 80, rows: 24 } as const;
/** Output kept for a session whose screen is not attached yet (bytes, oldest chunks dropped first). */
export const PENDING_OUTPUT_LIMIT = 2 * 1024 * 1024;
/** A shell of a session nobody looks at or uses for this long is closed (sweepIdleTerminals); main's parked-shell sweep uses the same. */
export { IDLE_TERMINAL_CLOSE_MS };
/** How often the idle sweep runs. */
export const IDLE_SWEEP_INTERVAL_MS = 60_000;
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

/** Attach the output sink of a session; buffered output is written first. Returns a detach function. */
export function attachScreen(key: string, screen: TerminalScreen): () => void {
  screens.set(key, screen);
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

function ensureEvents(): void {
  if (detachEvents) return;
  const off = onMuxEvent((e) => useTerminalStore.getState().applyEvent(e));
  // A reload or a closed window drops this store, but the ptys live in main: close them, or a claude terminal would keep the
  // session's single-writer lock (ARCHITECTURE §0 rule 6) with no view left to close it. Best effort (the IPC is not awaited).
  const onPageHide = () => {
    for (const s of Object.values(useTerminalStore.getState().sessions)) {
      if (s.terminalId) api.terminal.close(s.terminalId).catch(() => undefined);
    }
  };
  const win = typeof window !== 'undefined' ? window : undefined;
  win?.addEventListener('pagehide', onPageHide);
  const sweep = setInterval(() => void sweepIdleTerminals(), IDLE_SWEEP_INTERVAL_MS);
  detachEvents = () => {
    off();
    clearInterval(sweep);
    win?.removeEventListener('pagehide', onPageHide);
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

  const start = async (key: string) => {
    const s = get().sessions[key];
    if (!s) return;
    ensureEvents();
    const seq = (startSeq.get(key) ?? 0) + 1;
    startSeq.set(key, seq);
    const size = terminalSize(key);
    patchSession(key, { status: 'opening', terminalId: undefined, exitCode: undefined, error: undefined, limit: undefined });
    try {
      const { terminalId } = await api.terminal.open(s.conversationId, { cols: size.cols, rows: size.rows, kind: s.kind });
      if (!get().sessions[key] || startSeq.get(key) !== seq) {
        // Closed (or restarted) while the open was in flight: the new pty has no view.
        rememberClosed(terminalId);
        api.terminal.close(terminalId).catch(() => undefined);
        return;
      }
      byTerminalId.set(terminalId, key);
      patchSession(key, { terminalId, status: 'running' });
      const now = terminalSize(key);
      if (now.cols !== size.cols || now.rows !== size.rows) api.terminal.resize(terminalId, now.cols, now.rows).catch(() => undefined);
      const held = orphans.get(terminalId);
      orphans.delete(terminalId);
      for (const e of held ?? []) get().applyEvent(e);
    } catch (err) {
      if (get().sessions[key] && startSeq.get(key) === seq) patchSession(key, { status: 'error', error: errorMessage(err) });
    }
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
      const session: TerminalSession = {
        key, conversationId, kind, label: sameKind ? `${terminalKindLabel(kind)} ${sameKind + 1}` : terminalKindLabel(kind),
        status: 'opening', openedAt: Date.now(),
      };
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
      output(key, '\x1b[?25h\r\n');
      await start(key);
    },

    async close(key) {
      const s = get().sessions[key];
      if (!s) return;
      startSeq.set(key, (startSeq.get(key) ?? 0) + 1);   // an open still in flight closes its pty when it lands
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
      const screen = screens.get(key);
      screens.delete(key);
      pending.delete(key);
      sizes.delete(key);
      startSeq.delete(key);
      lastActivity.delete(key);
      try {
        screen?.dispose();
      } catch (err) {
        console.warn('[terminal] screen dispose failed', err);
      }
      if (s.terminalId) {
        byTerminalId.delete(s.terminalId);
        rememberClosed(s.terminalId);
        await api.terminal.close(s.terminalId).catch((err) => console.warn('[terminal] close failed', errorMessage(err)));
      }
    },

    async closeAll(conversationId) {
      const keys = [...(get().groups[conversationId]?.tabs ?? [])];
      await Promise.all(keys.map((k) => get().close(k)));
    },

    write(key, data) {
      const s = get().sessions[key];
      if (!s || s.status !== 'running' || !s.terminalId || !data) return;
      touch(key);
      api.terminal.write(s.terminalId, data).catch(() => undefined);
    },

    resize(key, cols, rows) {
      const next = { cols: clampDim(cols), rows: clampDim(rows) };
      const prev = sizes.get(key);
      if (prev && prev.cols === next.cols && prev.rows === next.rows) return;
      if (!get().sessions[key]) return;
      sizes.set(key, next);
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
      if (get().sessions[key]?.limit) patchSession(key, { limit: undefined });
    },

    applyEvent(e) {
      if (e.type !== 'terminal.data' && e.type !== 'terminal.exit' && e.type !== 'terminal.limit') return;
      const key = byTerminalId.get(e.terminalId);
      if (!key || !get().sessions[key]) {
        holdOrphan(e.terminalId, e);
        return;
      }
      switch (e.type) {
        case 'terminal.data':
          output(key, e.data);
          return;
        case 'terminal.exit':
          byTerminalId.delete(e.terminalId);
          rememberClosed(e.terminalId);
          patchSession(key, { status: 'exited', exitCode: e.exitCode, terminalId: undefined });
          output(key, exitLine(e.exitCode));
          return;
        case 'terminal.limit':
          patchSession(key, { limit: e.block });
          return;
      }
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
  detachEvents?.();
  detachEvents = null;
  useTerminalStore.setState({ sessions: {}, groups: {}, hosts: {} });
}
