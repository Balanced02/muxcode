// Composer slash commands (ARCHITECTURE §6 · DESIGN §4): matching for the "/" menu over the session's CLI command list
// (initialize.commands, TF 5.6), and the few commands MuxCode runs itself because they change what it tracks (model, effort, title) or
// would break its session bookkeeping (clear, exit). Pure TS: no node/electron imports.
//
// Extracted out of the renderer so the phone's composer ranks and refuses exactly what the desktop's does (docs/REMOTE.md §7).
// The one thing that cannot be shared is *where to go instead*: a Mac has ⌘⇧N and an esc key, a phone has neither. That is a
// `NativeSlashHints` parameter rather than a second copy of the function, and the default is the desktop's own wording.

import type { EffortLevel, SlashCommandInfo } from './models';
import { isEffortLevel } from './effort';

/** The "/command" being typed: the draft starts with "/" and the caret is still in that first word. `end` is where the word ends. */
export function activeSlash(text: string, caret: number): { query: string; end: number } | null {
  const m = /^\/([^\s/]*)$/.exec(text.slice(0, caret));
  if (!m) return null;
  const space = text.search(/\s/);
  return { query: m[1]!, end: space < 0 ? text.length : space };
}

/**
 * Never offered: /clear (aliases reset, new) starts a new CLI session inside the running process, which MuxCode's session record does not
 * follow, and /exit ends the process. Typed anyway, nativeSlashAction refuses them with a hint.
 */
const HIDDEN = new Set(['clear', 'reset', 'new', 'exit', 'quit']);

const isHidden = (c: SlashCommandInfo) => HIDDEN.has(c.name) || !!c.aliases?.some((a) => HIDDEN.has(a));

/**
 * The menu entries for `query`, case-insensitive: a name starting with it first, then an alias starting with it, a name containing it, a
 * description containing it; alphabetical within each. An empty query lists every command alphabetically. Hidden commands are left out.
 */
export function rankSlashCommands(commands: readonly SlashCommandInfo[], query: string): SlashCommandInfo[] {
  const q = query.toLowerCase();
  const scored: { command: SlashCommandInfo; score: number }[] = [];
  for (const command of commands) {
    if (isHidden(command)) continue;
    const name = command.name.toLowerCase();
    let score: number;
    if (name.startsWith(q)) score = 0;
    else if (command.aliases?.some((a) => a.toLowerCase().startsWith(q))) score = 1;
    else if (name.includes(q)) score = 2;
    else if (command.description?.toLowerCase().includes(q)) score = 3;
    else continue;
    scored.push({ command, score });
  }
  return scored.sort((a, b) => a.score - b.score || a.command.name.localeCompare(b.command.name)).map((s) => s.command);
}

/** The command's name or an alias starts with `query` (case-insensitive): what ↵ completes without arrowing to it. */
export function startsCommand(command: SlashCommandInfo, query: string): boolean {
  const q = query.toLowerCase();
  return command.name.toLowerCase().startsWith(q) || !!command.aliases?.some((a) => a.toLowerCase().startsWith(q));
}

/** `query` names this command exactly (its name or an alias), so ↵ can send it instead of completing it. */
export function namesCommand(command: SlashCommandInfo, query: string): boolean {
  const q = query.toLowerCase();
  return command.name.toLowerCase() === q || !!command.aliases?.some((a) => a.toLowerCase() === q);
}

export type NativeSlash =
  | { kind: 'model'; model: string }
  | { kind: 'effort'; effort: EffortLevel | null }
  | { kind: 'rename'; title: string }
  | { kind: 'refuse'; message: string };

/**
 * Where a client sends someone whose command MuxCode refuses. Each client names its own affordance: a keyboard shortcut on the
 * Mac, a button on a phone. Defaults to the desktop's, so the renderer's call site and its wording are unchanged.
 */
export interface NativeSlashHints {
  /** How to start a fresh conversation instead of /clear. */
  newSession?: string;
  /** How to stop the running turn instead of /exit. */
  stopTurn?: string;
}

const DESKTOP_HINTS = {
  newSession: 'Start a new session instead (⌘⇧N).',
  stopTurn: 'Press esc to stop the turn, or archive the session.',
} as const satisfies Required<NativeSlashHints>;

/**
 * What MuxCode does itself instead of sending a typed command to the CLI (`undefined`: send it as typed). `/model <id>`, `/effort <level>`
 * (`default` or `auto` = the model's default) and `/rename <title>` go through MuxCode's own controls, so the header, the stored session and
 * the next spawn agree with the CLI. `/clear` and `/exit` are refused with a hint. Without an argument /model, /effort and /rename are sent
 * as typed.
 */
export function nativeSlashAction(text: string, hints: NativeSlashHints = {}): NativeSlash | undefined {
  const m = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return undefined;
  const name = m[1]!.toLowerCase();
  const arg = (m[2] ?? '').trim();
  switch (name) {
    case 'model':
      return arg ? { kind: 'model', model: arg } : undefined;
    case 'effort': {
      if (!arg) return undefined;
      const level = arg.toLowerCase();
      if (level === 'default' || level === 'auto') return { kind: 'effort', effort: null };
      return isEffortLevel(level)
        ? { kind: 'effort', effort: level }
        : { kind: 'refuse', message: `Unknown effort level “${arg}”. Use low, medium, high, xhigh, max or default.` };
    }
    case 'rename':
      return arg ? { kind: 'rename', title: arg } : undefined;
    case 'clear':
    case 'reset':
    case 'new':
      return { kind: 'refuse', message: `/${name} would start a fresh conversation MuxCode can't follow. ${hints.newSession ?? DESKTOP_HINTS.newSession}` };
    case 'exit':
    case 'quit':
      return { kind: 'refuse', message: `/${name} isn't available in MuxCode. ${hints.stopTurn ?? DESKTOP_HINTS.stopTurn}` };
    default:
      return undefined;
  }
}
