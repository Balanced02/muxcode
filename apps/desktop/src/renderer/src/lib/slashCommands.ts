// Composer slash commands (ARCHITECTURE §6 · DESIGN §4): matching for the "/" menu over the session's CLI command list
// (initialize.commands, TF 5.6), and the few commands MuxCode runs itself because they change what it tracks (model, effort, title) or
// would break its session bookkeeping (clear, exit). Pure helpers.

import type { EffortLevel, SlashCommandInfo } from '@shared/models';
import { isEffortLevel } from '@shared/effort';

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
 * What MuxCode does itself instead of sending a typed command to the CLI (`undefined`: send it as typed). `/model <id>`, `/effort <level>`
 * (`default` or `auto` = the model's default) and `/rename <title>` go through MuxCode's own controls, so the header, the stored session and
 * the next spawn agree with the CLI. `/clear` and `/exit` are refused with a hint. Without an argument /model, /effort and /rename are sent
 * as typed.
 */
export function nativeSlashAction(text: string): NativeSlash | undefined {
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
      return { kind: 'refuse', message: `/${name} would start a fresh conversation MuxCode can't follow. Start a new session instead (⌘⇧N).` };
    case 'exit':
    case 'quit':
      return { kind: 'refuse', message: `/${name} isn't available in MuxCode. Press esc to stop the turn, or archive the session.` };
    default:
      return undefined;
  }
}
