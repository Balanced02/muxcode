// Composer slash commands (ARCHITECTURE §6 · DESIGN §4): matching for the "/" menu over the session's CLI command list
// (initialize.commands, TF 5.6), and the few commands MuxCode runs itself because they change what it tracks (model, effort, title) or
// would break its session bookkeeping (clear, exit) or its transcript (focus). Pure TS: no node/electron imports.
//
// Extracted out of the renderer so the phone's composer ranks and refuses exactly what the desktop's does (docs/REMOTE.md §7).
// The one thing that cannot be shared is *where to go instead*: a Mac has ⌘⇧N and an esc key, a phone has neither. That is a
// `NativeSlashHints` parameter rather than a second copy of the function, and the default is the desktop's own wording.

import type { SlashCommandInfo } from './models';
import { isEffortLevel, isUltracodeChoice, ULTRACODE_CHOICE, type EffortChoice } from './effort';

/** The "/command" being typed: the draft starts with "/" and the caret is still in that first word. `end` is where the word ends. */
export function activeSlash(text: string, caret: number): { query: string; end: number } | null {
  const m = /^\/([^\s/]*)$/.exec(text.slice(0, caret));
  if (!m) return null;
  const space = text.search(/\s/);
  return { query: m[1]!, end: space < 0 ? text.length : space };
}

/**
 * Never offered: /exit ends the process, which MuxCode owns. /focus (new in CLI 2.1.284, TF 5.6) tells the model the user sees only each
 * turn's final message — a view MuxCode's transcript does not have, since it shows the whole turn — so answers would drop the working
 * the owner can in fact read. Typed anyway, nativeSlashAction refuses both with a hint.
 *
 * /clear (aliases reset, new) used to be here for a good reason — it starts a new CLI session inside the running process, which the
 * session record did not follow. MuxCode now implements it itself (§5.8d): the record follows, so it is offered like any other command.
 */
const HIDDEN = new Set(['exit', 'quit', 'focus']);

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
  /**
   * /effort <choice>: an effort *choice*, not a level — `ultracode` is one of the entries the CLI's own /effort lists, and the control
   * offers it beside the levels (DESIGN §6.1). A client runs it through the same ordered pick the control makes (effort + ultracode in
   * the order whose half-done state is the harmless one), so typing a level turns ultracode off exactly as picking one does.
   */
  | { kind: 'effort'; choice: EffortChoice }
  | { kind: 'rename'; title: string }
  /**
   * /clear, /reset, /new: a fresh Claude context in the same session (conversations.clearContext, §5.8d).
   *
   * `message` is whatever followed the command on the line. It is NOT an argument to /clear — it is the next message, and it survives
   * the clear rather than being swallowed by it, so "/clear now fix the header" is one keystroke instead of two. Attachments ride
   * along with it, which is why this is the one native command a composer does not gate on an empty chip list.
   */
  | { kind: 'clear'; message?: string }
  | { kind: 'refuse'; message: string };

/**
 * Where a client sends someone whose command MuxCode refuses. Each client names its own affordance: a keyboard shortcut on the
 * Mac, a button on a phone. Defaults to the desktop's, so the renderer's call site and its wording are unchanged.
 */
export interface NativeSlashHints {
  /** How to stop the running turn instead of /exit. */
  stopTurn?: string;
}

const DESKTOP_HINTS = {
  stopTurn: 'Press esc to stop the turn, or archive the session.',
} as const satisfies Required<NativeSlashHints>;

/** /focus refused (see HIDDEN): the same words on every client, since none of them has a focus view. */
export const FOCUS_REFUSAL = "/focus isn't available in MuxCode: it would tell Claude you only see its final message, and MuxCode shows the whole turn.";

/**
 * /clear refused by main (SessionManager.assertCanClearContext, ARCHITECTURE §5.8d), shared so the browser mock refuses in the same words.
 * While a turn runs: the clear would interrupt it, and the turn's own result would land in a context that no longer holds it.
 */
export const CLEAR_BUSY_MESSAGE = 'Wait for this turn to finish, or press esc to stop it, before clearing the context.';
/** /clear with messages waiting: they were written for what is on screen now, so they must land or be taken back first. */
export const CLEAR_QUEUED_MESSAGE = 'Send or take back the queued messages before clearing the context.';
/** /clear while background work runs: the clear ends the process, and every agent, workflow and background command with it (TF 5.8). */
export const CLEAR_BACKGROUND_MESSAGE = 'Wait for the background work to finish, or stop it, before clearing the context.';

/**
 * What MuxCode does itself instead of sending a typed command to the CLI (`undefined`: send it as typed). `/model <id>`, `/effort <choice>`
 * (a level, `ultracode`, or `default`/`auto` = the model's default) and `/rename <title>` go through MuxCode's own controls, so the header,
 * the stored session and the next spawn agree with the CLI. `/clear` (aliases `/reset`, `/new`) clears the session's Claude context in place
 * (§5.8d); `/exit` and `/focus` are refused with a hint. Without an argument /model, /effort and /rename are sent as typed.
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
      const typed = arg.toLowerCase();
      if (typed === 'default' || typed === 'auto') return { kind: 'effort', choice: null };
      if (isUltracodeChoice(typed)) return { kind: 'effort', choice: ULTRACODE_CHOICE };
      return isEffortLevel(typed)
        ? { kind: 'effort', choice: typed }
        : { kind: 'refuse', message: `Unknown effort level “${arg}”. Use low, medium, high, xhigh, max, ultracode or default.` };
    }
    case 'rename':
      return arg ? { kind: 'rename', title: arg } : undefined;
    case 'clear':
    case 'reset':
    case 'new':
      return arg ? { kind: 'clear', message: arg } : { kind: 'clear' };
    case 'exit':
    case 'quit':
      return { kind: 'refuse', message: `/${name} isn't available in MuxCode. ${hints.stopTurn ?? DESKTOP_HINTS.stopTurn}` };
    case 'focus':
      return { kind: 'refuse', message: FOCUS_REFUSAL };
    default:
      return undefined;
  }
}
