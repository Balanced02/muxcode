// Command palette state (DESIGN §6.6): recently run commands (shown first, persisted per window in localStorage) and the pure
// ranking that orders commands into sections. The palette component builds the command list (components/palette/commands.ts).

import { create } from 'zustand';
import { fuzzyScoreFields } from '../components/palette/fuzzy';

export const PALETTE_RECENT_KEY = 'muxcode.palette.recent';
export const PALETTE_RECENT_MAX = 5;

/** `goto`: a session window's pages of the main window (DESIGN §6.6, §6.20: Settings, Mission Control, Accounts, Routines open there). */
export type PaletteSectionId = 'recent' | 'accounts' | 'session' | 'projects' | 'app' | 'goto';

export const PALETTE_SECTION_TITLES: Record<PaletteSectionId, string> = {
  recent: 'Recent',
  accounts: 'Accounts',
  session: 'Session',
  projects: 'Projects',
  app: 'App',
  goto: 'Go to',
};

/** The fields ranking needs; components/palette/commands.ts adds icons and actions. */
export interface RankableCommand {
  id: string;
  section: Exclude<PaletteSectionId, 'recent'>;
  label: string;
  /** Extra search terms (not shown). */
  keywords?: string[];
  /** Right-hand mono meta ("claude-work → claude", "~/Projects/tempo"); searchable at a lower weight. */
  meta?: string;
}

export interface RankedSection<C extends RankableCommand> {
  id: PaletteSectionId;
  title: string;
  commands: C[];
}

const SECTION_ORDER: Exclude<PaletteSectionId, 'recent'>[] = ['accounts', 'session', 'projects', 'app', 'goto'];

/**
 * Order commands for display.
 * - Empty query: a Recent section (most recent first, only commands that exist now), then the fixed sections in order with the
 *   recent ones removed.
 * - With a query: only matches; inside a section by score (recently run commands get a small boost), sections by their best score.
 */
export function rankCommands<C extends RankableCommand>(commands: readonly C[], query: string, recent: readonly string[] = []): RankedSection<C>[] {
  const q = query.trim();
  if (!q) {
    const byId = new Map(commands.map((c) => [c.id, c]));
    const recentCommands = recent.map((id) => byId.get(id)).filter((c): c is C => !!c).slice(0, PALETTE_RECENT_MAX);
    const recentIds = new Set(recentCommands.map((c) => c.id));
    const sections: RankedSection<C>[] = [];
    if (recentCommands.length) sections.push({ id: 'recent', title: PALETTE_SECTION_TITLES.recent, commands: recentCommands });
    for (const id of SECTION_ORDER) {
      const list = commands.filter((c) => c.section === id && !recentIds.has(c.id));
      if (list.length) sections.push({ id, title: PALETTE_SECTION_TITLES[id], commands: list });
    }
    return sections;
  }
  const scored = commands
    .map((c, order) => {
      const base = fuzzyScoreFields(q, [c.label, ...(c.keywords ?? []), c.meta]);
      const r = recent.indexOf(c.id);
      return { c, order, score: base > 0 ? base + (r >= 0 ? Math.max(0, 3 - r * 0.5) : 0) : 0 };
    })
    .filter((x) => x.score > 0);
  const sections = SECTION_ORDER.map((id) => {
    const items = scored.filter((x) => x.c.section === id).sort((a, b) => b.score - a.score || a.order - b.order);
    return { id, items, best: items[0]?.score ?? 0, firstOrder: SECTION_ORDER.indexOf(id) };
  })
    .filter((s) => s.items.length > 0)
    .sort((a, b) => b.best - a.best || a.firstOrder - b.firstOrder);
  return sections.map((s) => ({ id: s.id, title: PALETTE_SECTION_TITLES[s.id], commands: s.items.map((x) => x.c) }));
}

/** Flattened display order (keyboard navigation index space). */
export function flattenSections<C extends RankableCommand>(sections: readonly RankedSection<C>[]): C[] {
  return sections.flatMap((s) => s.commands);
}

function readRecent(): string[] {
  try {
    const raw = window.localStorage.getItem(PALETTE_RECENT_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').slice(0, PALETTE_RECENT_MAX) : [];
  } catch {
    return [];
  }
}

function writeRecent(ids: string[]): void {
  try {
    window.localStorage.setItem(PALETTE_RECENT_KEY, JSON.stringify(ids));
  } catch {
    /* storage unavailable: recents last for this run only */
  }
}

export interface PaletteState {
  /** Command ids, most recent first. */
  recent: string[];
  /** Move `id` to the front of the recent list (and persist). */
  recordRun(id: string): void;
  clearRecent(): void;
}

export const usePaletteStore = create<PaletteState>()((set, get) => ({
  recent: typeof window === 'undefined' ? [] : readRecent(),
  recordRun(id) {
    const recent = [id, ...get().recent.filter((x) => x !== id)].slice(0, PALETTE_RECENT_MAX);
    set({ recent });
    writeRecent(recent);
  },
  clearRecent() {
    set({ recent: [] });
    writeRecent([]);
  },
}));
