// Which answers need more than a tap (docs/REMOTE.md §3.4: "hold-to-allow on a dangerous call with the full, never-truncated
// command visible", and on a request Claude Code asks to have confirmed deliberately).
//
// A phone is answered one-handed, often on a lock screen glance, and the same thumb that scrolls a transcript is the one that
// would allow `rm -rf`. So a call that writes, deletes or runs a command is held rather than tapped. Deny is never held: the safe
// direction must always be the cheap one.
//
// The vocabulary is the transcript's own — `FILE_EDITING_TOOLS` is main's list of calls that change files in the session folder,
// Bash included, and reusing it means the phone and the Mac agree about what "touches the project" means. What is added on top is
// only the two cases that list cannot cover: an MCP tool, which this build knows nothing about beyond its name, and the two
// actions that are not tool calls at all (auto-accepting edits, and bypass mode).
//
// Pure TypeScript: no React and no React Native.

import { isAgentBrowserTool } from '@shared/browser';
import { isChromeTool } from '@shared/chrome';
import type { PermissionRequest } from '@shared/models';
import { oneKeyApprove } from '@shared/permissionRequest';
import { FILE_EDITING_TOOLS } from '@shared/transcript/mission';
import { TASK_TOOLS, parseMcpName } from '@shared/transcript/tools';

export type DangerKind =
  /** A shell command runs on the Mac. */
  | 'command'
  /** Something is removed. */
  | 'delete'
  /** A file in the project changes. */
  | 'write'
  /** Approving a plan with "auto-accept edits": the session stops asking before it edits. */
  | 'auto-accept'
  /** Entering bypass mode: the session stops asking, full stop. */
  | 'bypass'
  /** Claude Code marked the request default_to_no (TF 5.5): its own dialog puts No first and takes the shortcut keys away. */
  | 'deliberate';

/** Tools whose call is a command. Anything carrying a `command` string counts too, whatever it is called. */
const COMMAND_TOOLS: ReadonlySet<string> = new Set(['Bash']);

// An MCP server's tools are named by whoever wrote the server, and this build has no idea what any of them do. Judging one by its
// own name is a guess — so it is only ever made in the direction of asking for more, and never for the CLI's own tools, where
// "TodoWrite" would otherwise read as a file write.
const DESTRUCTIVE_METHOD = /(?:^|[^a-z])(?:delete|destroy|remove|drop|unlink|purge|rm)(?:[^a-z]|$)/i;
const MUTATING_METHOD = /(?:^|[^a-z])(?:write|create|update|edit|set|put|post|patch|upload|commit|push|merge|rename|move|install|publish)(?:[^a-z]|$)/i;

function commandOf(request: PermissionRequest): string {
  const input = request.input;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return '';
  const command = (input as Record<string, unknown>).command;
  return typeof command === 'string' ? command : '';
}

/**
 * How dangerous a request is, or undefined for one that only reads.
 *
 * Deliberately **not** here: Claude in Chrome and the agent browser's tools, which are MCP tools and would otherwise be judged by
 * their names. Clicking and typing on a site the owner is signed in to is a real risk, but it is not a write, a delete or a
 * command **on the Mac**, which is what every sentence below says — and the card for it already names the site it acts on.
 */
export function dangerOf(request: PermissionRequest): DangerKind | undefined {
  const name = request.toolName;
  if (isChromeTool(name) || isAgentBrowserTool(name)) return undefined;
  if (COMMAND_TOOLS.has(name) || commandOf(request).trim() !== '') return 'command';
  const mcp = parseMcpName(name);
  if (mcp) {
    if (DESTRUCTIVE_METHOD.test(mcp.tool)) return 'delete';
    return MUTATING_METHOD.test(mcp.tool) ? 'write' : undefined;
  }
  if (TASK_TOOLS.has(name)) return undefined;          // a todo list is not the project
  return FILE_EDITING_TOOLS.has(name) ? 'write' : undefined;
}

/**
 * Whether Allow is held rather than tapped, and why: the call's own danger, else `deliberate` for a request Claude Code marked
 * default_to_no (`oneKeyApprove`, TF 5.5) — the phone's form of the desktop taking ↵ and `a` away from Allow. Not a reason to ring the
 * card red: that stays `dangerOf`'s.
 */
export function holdReason(request: PermissionRequest): DangerKind | undefined {
  return dangerOf(request) ?? (oneKeyApprove(request) ? undefined : 'deliberate');
}

/** The line under the buttons: what holding is for. One sentence, in the second person, never a warning triangle. */
export const DANGER_NOTE: Readonly<Record<DangerKind, string>> = Object.freeze({
  command: 'This runs a command on your Mac.',
  delete: 'This removes something on your Mac.',
  write: 'This changes files on your Mac.',
  'auto-accept': 'After this, the session edits files without asking again.',
  bypass: 'Bypass mode lets the session skip every permission prompt.',
  deliberate: 'Claude Code asks you to confirm this one deliberately.',
});

/** The button's own label while it is waiting to be held. */
export const HOLD_LABEL: Readonly<Record<DangerKind, string>> = Object.freeze({
  command: 'Hold to run it',
  delete: 'Hold to allow',
  write: 'Hold to allow',
  'auto-accept': 'Hold to approve',
  bypass: 'Hold to turn on',
  deliberate: 'Hold to allow',
});

/**
 * What the phone's own authentication sheet says it is for. Named rather than generic: a sheet that only ever says
 * "Authenticate" teaches the owner to approve sheets, which is the habit this gate exists to interrupt.
 *
 * `what` is what the answer outlives the card for — the tool for an ordinary card, "this session" for a plan.
 */
export function gatePrompt(kind: DangerKind | undefined, what: string): string {
  if (kind !== undefined) return `${DANGER_NOTE[kind]} Confirm it is you.`;
  return `This answer changes what ${what} may do from now on. Confirm it is you.`;
}
