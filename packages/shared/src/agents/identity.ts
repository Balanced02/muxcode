// Identity colours for the Agents views (Graph cards, timeline lanes, Office collars and desk glow, and the phone's wall of monitors). Pure:
// no React, no three.
//
// The palette is the browser-profile swatch set without the brand primary (#D97757): the views draw live work in `primary`
// (DESIGN §6.1 Agents tab), so an agent coloured primary would read as the selected or running one when it is neither.
// A workflow agent's colour follows its SLOT (the CLI's own `type:index` key, TF 5.8), not its agentId, so a retry keeps the same
// card colour, timeline lane and desk collar.

import { BROWSER_PROFILE_COLORS } from '../browser';

const PRIMARY = '#D97757';

/** Six identity colours, in swatch order. */
export const AGENT_COLORS: readonly string[] = BROWSER_PROFILE_COLORS.filter((c) => c.toUpperCase() !== PRIMARY);

/** The colour for an identity index (wraps). */
export function agentColor(index: number): string {
  const n = AGENT_COLORS.length;
  return AGENT_COLORS[((Math.trunc(index) % n) + n) % n]!;
}

/** A workflow agent's colour index: its slot, mod the palette. */
export function slotColorIndex(slot: number): number {
  const n = AGENT_COLORS.length;
  return ((Math.trunc(slot) % n) + n) % n;
}

/**
 * Standalone agents have no slot: their index is their rank by start time (then id, so two agents started in the same millisecond
 * still get a stable order), mod the palette. An agent with no start time sorts last.
 */
export function standaloneColorIndexes(tasks: readonly { id: string; startedAt?: number }[]): Map<string, number> {
  const ranked = [...tasks].sort((a, b) => {
    const sa = a.startedAt ?? Number.POSITIVE_INFINITY;
    const sb = b.startedAt ?? Number.POSITIVE_INFINITY;
    if (sa !== sb) return sa < sb ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const out = new Map<string, number>();
  ranked.forEach((t, i) => out.set(t.id, i % AGENT_COLORS.length));
  return out;
}

/** `#rrggbb` mixed 35 % toward white: the Office desk glow tint (manifest `desk.glow.color`). Invalid input comes back unchanged. */
export function glowColor(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const v = parseInt(m[1]!, 16);
  const mix = (c: number) => Math.round(c + (255 - c) * 0.35);
  const r = mix((v >> 16) & 0xff);
  const g = mix((v >> 8) & 0xff);
  const b = mix(v & 0xff);
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}
