// Session windows (docs/ARCHITECTURE.md §2, §4 `windows`): a session taken out of the main window into a macOS window of its own — or a
// whole project, its sessions with it (project windows, §2d). Pure TS, shared by main and the renderer (and so free of node and
// electron). Three things live here:
//   - the routes a session window may show (`sessionRouteHash`): one session's tabs and its handoff route, and nothing else; and the
//     route a project window opens on (`projectRouteHash`);
//   - the carry: what goes with a session from one window to the next (its draft, its attachment chips, its commit message, a handoff
//     in progress, its terminal tabs and docks, its open files), held in main's memory only and never written to disk;
//   - `AdoptedTerminal`: what a window gets when it takes over a terminal another window left (terminal.adopt).
// `parseSessionCarry` is the one guard for the carry: main runs it on everything a window stashes or hands over, so a renderer cannot
// park an unbounded blob in main's memory.

import type {
  ContextItemKey, HandoffMode, HandoffPackage, HandoffPreview, HandoffSections, LimitBlock, PromptAttachment, TerminalKind,
} from './models';

/** A session's tabs, in toolbar order (DESIGN §5). The renderer's router takes them from here, so main and the router agree on them. */
export const SESSION_TABS = ['chat', 'files', 'git', 'tasks', 'agents', 'terminal', 'browser'] as const;
export type SessionTab = (typeof SESSION_TABS)[number];

/** Longest route hash main accepts from a window (a session id and an account id are short; this is generous). */
export const ROUTE_HASH_MAX_CHARS = 2_048;

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * The session's own route that `hash` names, as the canonical hash the renderer's router writes: `#/s/<id>` (chat), `#/s/<id>/<tab>`,
 * or `#/s/<id>/handoff/<toAccountId>`. undefined when `hash` is anything else: another session, an app page, a query, junk.
 * The query part of a hash is ignored (a session window keeps its sticky `mock` and `theme` keys in `location.search`).
 */
export function sessionRoute(conversationId: string, hash: unknown): string | undefined {
  if (typeof hash !== 'string' || hash.length > ROUTE_HASH_MAX_CHARS || !conversationId) return undefined;
  let h = hash.startsWith('#') ? hash.slice(1) : hash;
  const q = h.indexOf('?');
  if (q >= 0) h = h.slice(0, q);
  const parts = h.split('/').filter(Boolean).map(decodeSegment);
  if (parts[0] !== 's' || parts[1] !== conversationId) return undefined;
  const e = encodeURIComponent;
  const base = `#/s/${e(conversationId)}`;
  if (parts.length === 2) return base;
  const tab = parts[2];
  if (parts.length === 3 && (SESSION_TABS as readonly string[]).includes(tab ?? '')) return tab === 'chat' ? base : `${base}/${tab}`;
  if (parts.length === 4 && tab === 'handoff' && parts[3]) return `${base}/handoff/${e(parts[3])}`;
  return undefined;
}

/** `sessionRoute`, falling back to the session's chat: what main opens a session window on, or points one at. */
export function sessionRouteHash(conversationId: string, hash?: unknown): string {
  return sessionRoute(conversationId, hash) ?? `#/s/${encodeURIComponent(conversationId)}`;
}

/** The session a route hash names (`#/s/<id>…`), whatever its tab; undefined for anything else. The query part is ignored. */
export function routeSessionId(hash: unknown): string | undefined {
  if (typeof hash !== 'string' || hash.length > ROUTE_HASH_MAX_CHARS) return undefined;
  let h = hash.startsWith('#') ? hash.slice(1) : hash;
  const q = h.indexOf('?');
  if (q >= 0) h = h.slice(0, q);
  const parts = h.split('/').filter(Boolean).map(decodeSegment);
  return parts[0] === 's' && parts[1] ? parts[1] : undefined;
}

/**
 * The route a project window opens on, or is pointed at: a route of one of the project's own sessions (`inProject` says which are), as
 * `sessionRoute` writes it, else the project's own page (`#/w/<projectId>`). Another project's session, an app page or junk opens the
 * project's page instead.
 */
export function projectRouteHash(projectId: string, hash: unknown, inProject: (conversationId: string) => boolean): string {
  const id = routeSessionId(hash);
  const session = id !== undefined && inProject(id) ? sessionRoute(id, hash) : undefined;
  return session ?? `#/w/${encodeURIComponent(projectId)}`;
}

/**
 * A handoff in progress (DESIGN §6.3), without what only means something while it runs in one window: `regenerating`, `submit` and
 * `submitError`. The renderer's `HandoffDraft` (state/handoffStore.ts) extends it. `preview` travels as the window built it, so the
 * window it lands in shows the same draft and asks for no new preview.
 */
export interface HandoffDraftCarry {
  toAccountId: string;
  status: 'idle' | 'loading' | 'ready' | 'error';
  error?: string;
  preview?: HandoffPreview;
  mode: HandoffMode;
  /** The owner picked a mode; a reloaded preview no longer moves the selection to its recommendation. */
  modeTouched: boolean;
  included: Record<ContextItemKey, boolean>;
  sections: HandoffSections;
  sectionsEdited: boolean;
  generatedBy: HandoffPackage['generatedBy'];
  generatedAt: number;
  regenerateError?: string;
  /** Sections before the last regenerate (Undo), with where they came from. */
  undoSections?: HandoffSections;
  undoGeneratedBy?: HandoffPackage['generatedBy'];
  undoGeneratedAt?: number;
  acknowledgeCrossOrg: boolean;
  contextOpen: boolean;
}

/**
 * One terminal tab, by reference: a pty main still holds (live, parked, or exited and kept as a tombstone) by its `terminalId`, or a
 * tab whose open failed (no pty ever existed) by what it showed. The window that takes the session over rebuilds its tab order from
 * these and drops a reference it cannot find.
 */
export interface CarriedTerminalTab {
  ref: { terminalId: string } | { local: { label: string; error?: string } };
  label?: string;
  /** The owner dismissed this tab's "Switch account" banner: it stays dismissed. */
  limitDismissed?: boolean;
}

/**
 * What goes with a session between windows (ARCHITECTURE §2). Built by the window that holds the session, held in main's memory
 * (never on disk), read once by the window that takes the session over. Terminal output is not in it: main keeps that itself.
 */
export interface SessionCarry {
  v: 1;
  /** The route the session was on (a session or handoff route of its own). */
  hash?: string;
  draft: string;
  attachments: PromptAttachment[];
  /** The Git tab's commit message. */
  commitMessage?: string;
  handoff?: HandoffDraftCarry;
  terminal?: {
    tabs: CarriedTerminalTab[];
    /** Indexes into `tabs`. */
    active?: number;
    split?: number;
    /** The right panel's terminal dock. */
    dockOpen?: boolean;
  };
  /** The right panel's browser dock. */
  browserDockOpen?: boolean;
  /** Files the Files tab had open without unsaved edits (paths relative to the session's folder), and the one shown. */
  editor?: { openPaths: string[]; active?: string };
}

/**
 * A terminal a window takes over (terminal.adopt): its screen as main's mirror of it serialises it (the modes, the alternate screen and
 * the scrollback included, never raw pty bytes) up to `offset`, the count of UTF-16 units of output the mirror had read. `terminal.data`
 * with a higher `offset` is output after the snapshot. `exited`: the process ended and this is its last screen. `limit`: the TUI's
 * account hit a usage limit (the "Switch account" banner).
 */
export interface AdoptedTerminal {
  terminalId: string;
  kind: TerminalKind;
  label?: string;
  cols: number;
  rows: number;
  snapshot: string;
  offset: number;
  exited?: { exitCode: number | null };
  limit?: LimitBlock;
}

/** windows.popOut options. `hash`: a route of that session (default its chat); `at: 'cursor'`: a tear-off, placed under the pointer. */
export interface PopOutOptions {
  hash?: string;
  at?: 'cursor';
  /**
   * A drag let go where nothing took it (`dragend` with `dropEffect 'none'`): main opens the window only when the pointer really is
   * outside the calling window, so a drag let go over the window's own sidebar does nothing. A drop on the in-window drop zone does not
   * set it.
   */
  outside?: true;
  /** Open beside the calling window (a new session started in a session window), not cascaded from main. */
  near?: 'self';
  carry?: SessionCarry;
}

/**
 * A shell nobody uses for this long is closed: by the window that shows its session (the renderer's idle sweep, for a session that is
 * not on screen), and by main while no window holds it (the parked-shell sweep, ARCHITECTURE §5.10). A Claude TUI is never closed for
 * being idle: it holds its session, and closing it would end a conversation the owner may come back to.
 */
export const IDLE_TERMINAL_CLOSE_MS = 15 * 60_000;

/**
 * windows.popOutProject options (project windows, §2d): the project's sessions leave the calling (main) window together. `hash`: the
 * route the window opens on (a route of one of its sessions, else the project's page); `at: 'cursor'` and `outside` as for a session's
 * tear-off. `carries`: what goes with each of its sessions that has something to carry, by session id (at most PROJECT_CARRIES_MAX).
 */
export interface ProjectPopOutOptions {
  hash?: string;
  at?: 'cursor';
  outside?: true;
  carries?: Record<string, SessionCarry>;
}

/**
 * windows.list: the sessions in windows of their own, the projects in windows of their own, and the sessions whose terminals or carry wait
 * for a window to take them.
 */
export interface WindowsList {
  popped: string[];
  handover: string[];
  /** Projects out in windows of their own (§2d project windows). A session of one is held by that window unless it is popped itself. */
  projects: string[];
}

// ---- the carry's bounds, and its guard --------------------------------------------------------------------------------------------

/** The whole carry, as JSON text (UTF-16 units). */
export const SESSION_CARRY_MAX_CHARS = 1_048_576;
/** The composer's draft. */
export const SESSION_CARRY_DRAFT_MAX_CHARS = 262_144;
/** A handoff draft, preview included, as JSON text. */
export const SESSION_CARRY_HANDOFF_MAX_CHARS = 524_288;
export const SESSION_CARRY_ATTACHMENTS_MAX = 32;
export const SESSION_CARRY_TABS_MAX = 16;
export const SESSION_CARRY_OPEN_PATHS_MAX = 32;
/** The sessions a project's pop-out carries something for (windows.popOutProject `carries`): the rest have nothing to carry. */
export const PROJECT_CARRIES_MAX = 32;
const PATH_MAX_CHARS = 4_096;
const LABEL_MAX_CHARS = 256;
const MESSAGE_MAX_CHARS = 65_536;
const ID_MAX_CHARS = 256;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const isId = (v: unknown): v is string => isStr(v, ID_MAX_CHARS) && v.length > 0;
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isIndex = (v: unknown, length: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < length;
const optional = <T>(v: unknown, ok: (v: unknown) => v is T): boolean => v === undefined || ok(v);

const CONTEXT_KEYS: readonly ContextItemKey[] = ['objective', 'conversation', 'files', 'working_tree', 'decisions', 'tasks'];
const SECTION_KEYS: readonly (keyof HandoffSections)[] = ['project', 'objective', 'decisions', 'next'];
const HANDOFF_MODES: readonly HandoffMode[] = ['full_history', 'summary', 'clean'];
const GENERATED_BY: readonly HandoffPackage['generatedBy'][] = ['local', 'claude'];
const LOAD_STATUS: readonly HandoffDraftCarry['status'][] = ['idle', 'loading', 'ready', 'error'];

function jsonLength(v: unknown): number | undefined {
  try {
    return JSON.stringify(v)?.length ?? 0;
  } catch {
    return undefined;   // a cycle or a BigInt: structured clone carries both, JSON does not, and neither is a carry
  }
}

function sections(v: unknown): HandoffSections | undefined {
  if (!isObj(v) || !SECTION_KEYS.every((k) => isStr(v[k], SESSION_CARRY_HANDOFF_MAX_CHARS))) return undefined;
  return { project: v.project as string, objective: v.objective as string, decisions: v.decisions as string, next: v.next as string };
}

function handoffDraft(v: unknown): HandoffDraftCarry | undefined {
  if (!isObj(v)) return undefined;
  const size = jsonLength(v);
  if (size === undefined || size > SESSION_CARRY_HANDOFF_MAX_CHARS) return undefined;
  const s = sections(v.sections);
  const included = v.included;
  if (!isId(v.toAccountId) || !LOAD_STATUS.includes(v.status as HandoffDraftCarry['status']) || !s
    || !HANDOFF_MODES.includes(v.mode as HandoffMode) || !GENERATED_BY.includes(v.generatedBy as HandoffPackage['generatedBy'])
    || !Number.isFinite(v.generatedAt) || !isBool(v.modeTouched) || !isBool(v.sectionsEdited)
    || !isBool(v.acknowledgeCrossOrg) || !isBool(v.contextOpen)
    || !isObj(included) || !CONTEXT_KEYS.every((k) => isBool(included[k]))
    || !optional(v.error, (x): x is string => isStr(x, MESSAGE_MAX_CHARS))
    || !optional(v.regenerateError, (x): x is string => isStr(x, MESSAGE_MAX_CHARS))
    || !optional(v.preview, isObj)
    || !optional(v.undoGeneratedBy, (x): x is string => GENERATED_BY.includes(x as HandoffPackage['generatedBy']))
    || !optional(v.undoGeneratedAt, (x): x is number => Number.isFinite(x))) {
    return undefined;
  }
  const undo = v.undoSections === undefined ? undefined : sections(v.undoSections);
  if (v.undoSections !== undefined && !undo) return undefined;
  const out: HandoffDraftCarry = {
    toAccountId: v.toAccountId, status: v.status as HandoffDraftCarry['status'], mode: v.mode as HandoffMode, modeTouched: v.modeTouched,
    included: Object.fromEntries(CONTEXT_KEYS.map((k) => [k, included[k] as boolean])) as Record<ContextItemKey, boolean>,
    sections: s, sectionsEdited: v.sectionsEdited, generatedBy: v.generatedBy as HandoffPackage['generatedBy'],
    generatedAt: v.generatedAt as number, acknowledgeCrossOrg: v.acknowledgeCrossOrg, contextOpen: v.contextOpen,
  };
  if (v.error !== undefined) out.error = v.error as string;
  if (v.preview !== undefined) out.preview = v.preview as unknown as HandoffPreview;
  if (v.regenerateError !== undefined) out.regenerateError = v.regenerateError as string;
  if (undo) out.undoSections = undo;
  if (v.undoGeneratedBy !== undefined) out.undoGeneratedBy = v.undoGeneratedBy as HandoffPackage['generatedBy'];
  if (v.undoGeneratedAt !== undefined) out.undoGeneratedAt = v.undoGeneratedAt as number;
  return out;
}

function terminalTab(v: unknown): CarriedTerminalTab | undefined {
  if (!isObj(v) || !isObj(v.ref)) return undefined;
  const { ref } = v;
  let out: CarriedTerminalTab;
  if (isId(ref.terminalId) && ref.local === undefined) {
    out = { ref: { terminalId: ref.terminalId } };
  } else if (ref.terminalId === undefined && isObj(ref.local) && isStr(ref.local.label, LABEL_MAX_CHARS)
    && optional(ref.local.error, (x): x is string => isStr(x, MESSAGE_MAX_CHARS))) {
    out = { ref: { local: { label: ref.local.label, ...(ref.local.error !== undefined ? { error: ref.local.error as string } : {}) } } };
  } else {
    return undefined;
  }
  if (!optional(v.label, (x): x is string => isStr(x, LABEL_MAX_CHARS)) || !optional(v.limitDismissed, isBool)) return undefined;
  if (v.label !== undefined) out.label = v.label as string;
  if (v.limitDismissed !== undefined) out.limitDismissed = v.limitDismissed as boolean;
  return out;
}

/**
 * The carry, checked and copied with only its known fields; null when it is not one or is over any of its bounds (the whole, the draft,
 * the attachment chips, the terminal tabs, the open files, a handoff draft). A field this build does not know is dropped, never fatal;
 * a known field of the wrong shape rejects the whole carry, since half a draft is worse than none.
 */
export function parseSessionCarry(v: unknown): SessionCarry | null {
  if (!isObj(v) || v.v !== 1) return null;
  const size = jsonLength(v);
  if (size === undefined || size > SESSION_CARRY_MAX_CHARS) return null;
  if (!isStr(v.draft, SESSION_CARRY_DRAFT_MAX_CHARS) || !Array.isArray(v.attachments) || v.attachments.length > SESSION_CARRY_ATTACHMENTS_MAX) return null;
  const attachments: PromptAttachment[] = [];
  for (const a of v.attachments as unknown[]) {
    if (!isObj(a) || !isStr(a.path, PATH_MAX_CHARS) || !a.path || (a.kind !== 'file' && a.kind !== 'image')) return null;
    attachments.push({ path: a.path, kind: a.kind });
  }
  const out: SessionCarry = { v: 1, draft: v.draft, attachments };

  if (v.hash !== undefined) {
    if (!isStr(v.hash, ROUTE_HASH_MAX_CHARS)) return null;
    out.hash = v.hash;
  }
  if (v.commitMessage !== undefined) {
    if (!isStr(v.commitMessage, MESSAGE_MAX_CHARS)) return null;
    out.commitMessage = v.commitMessage;
  }
  if (v.handoff !== undefined) {
    const handoff = handoffDraft(v.handoff);
    if (!handoff) return null;
    out.handoff = handoff;
  }
  if (v.terminal !== undefined) {
    const t = v.terminal;
    if (!isObj(t) || !Array.isArray(t.tabs) || t.tabs.length > SESSION_CARRY_TABS_MAX) return null;
    const tabs: CarriedTerminalTab[] = [];
    for (const raw of t.tabs as unknown[]) {
      const tab = terminalTab(raw);
      if (!tab) return null;
      tabs.push(tab);
    }
    if (!optional(t.active, (x): x is number => isIndex(x, tabs.length)) || !optional(t.split, (x): x is number => isIndex(x, tabs.length))
      || !optional(t.dockOpen, isBool)) {
      return null;
    }
    out.terminal = {
      tabs,
      ...(t.active !== undefined ? { active: t.active as number } : {}),
      ...(t.split !== undefined ? { split: t.split as number } : {}),
      ...(t.dockOpen !== undefined ? { dockOpen: t.dockOpen as boolean } : {}),
    };
  }
  if (v.browserDockOpen !== undefined) {
    if (!isBool(v.browserDockOpen)) return null;
    out.browserDockOpen = v.browserDockOpen;
  }
  if (v.editor !== undefined) {
    const e = v.editor;
    if (!isObj(e) || !Array.isArray(e.openPaths) || e.openPaths.length > SESSION_CARRY_OPEN_PATHS_MAX) return null;
    if (!(e.openPaths as unknown[]).every((p) => isStr(p, PATH_MAX_CHARS) && p.length > 0)) return null;
    if (!optional(e.active, (x): x is string => isStr(x, PATH_MAX_CHARS))) return null;
    out.editor = { openPaths: [...(e.openPaths as string[])], ...(e.active !== undefined ? { active: e.active as string } : {}) };
  }
  return out;
}

/**
 * A project pop-out's carries (windows.popOutProject): an object of at most PROJECT_CARRIES_MAX session ids, each with a carry
 * `parseSessionCarry` accepts. null when it is not one, or when any carry is refused: the whole hand-over is refused rather than half of
 * it, as for one carry. Which sessions may carry (the project's own, none out in a window of its own) is main's to check.
 */
export function parseProjectCarries(v: unknown): Record<string, SessionCarry> | null {
  if (!isObj(v)) return null;
  const entries = Object.entries(v);
  if (entries.length > PROJECT_CARRIES_MAX) return null;
  const size = jsonLength(v);
  if (size === undefined || size > SESSION_CARRY_MAX_CHARS * 4) return null;
  const out: Record<string, SessionCarry> = {};
  for (const [id, raw] of entries) {
    if (!isId(id)) return null;
    const carry = parseSessionCarry(raw);
    if (!carry) return null;
    out[id] = carry;
  }
  return out;
}
