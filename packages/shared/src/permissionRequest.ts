// What a pending permission request is, in the transcript's own words (DESIGN §6.1 permission card, §6.8 Inbox; TF 5.5
// AskUserQuestion, TF 5.13 Chrome, TF 5.14 the agent browser).
//
// Both clients classify and name a request the same way: which card answers it (a question, a plan or the generic tool card), the
// tool as the card names it, and the mono target beside it. The desktop's `session/permissionDecisions.ts` and the phone's
// `approvals/present.ts` / `approvals/decisions.ts` re-export these, and the inbox model (`inbox/model.ts`) classifies with them, so
// a request can never read one way in one app and another way in the other.
//
// Pure TS: no node, no electron, no React.

import { ASK_USER_QUESTION, askQuestions, type AskQuestion } from './askUserQuestion';
import { isAgentBrowserTool } from './browser';
import { isChromeTool } from './chrome';
import { plural } from './format';
import type { PermissionRequest } from './models';
import { grokSlashRefusal } from './providers';
import { relativePath, toolTarget, toolVerb, type ToolItem } from './transcript/tools';

/** ExitPlanMode is answered with a plan CARD (host answers, PERMISSION_SPEC §C), not the generic tool prompt. */
export const EXIT_PLAN_MODE = 'ExitPlanMode';

/**
 * How a request is answered: a question card (parseable AskUserQuestion), a plan card (ExitPlanMode), MuxCode's computer control card
 * (a request the muxcode-computer server raised itself, ARCHITECTURE §5.21), or the generic tool card.
 */
export type PromptKind = 'question' | 'plan' | 'computer' | 'tool';

/** A pending request as a tool item, so the transcript helpers (target, verb, diff hunks) apply to it unchanged. */
export function asToolItem(r: PermissionRequest): ToolItem {
  return { kind: 'tool_use', id: r.requestId, toolUseId: r.toolUseId, name: r.toolName, input: r.input, status: 'running', ts: 0, segmentIndex: 0 };
}

/**
 * Which card a request gets. AskUserQuestion falls back to the tool card when its input carries no parseable question: an unreadable
 * question is still a tool call waiting for an answer.
 */
export function promptKind(r: PermissionRequest): PromptKind {
  if (r.computer) return 'computer';
  if (r.toolName === EXIT_PLAN_MODE) return 'plan';
  if (r.toolName === ASK_USER_QUESTION && askQuestions(r.input)) return 'question';
  return 'tool';
}

/**
 * Whether one key or one tap may approve the request. Not when the CLI marked it `default_to_no` (TF 5.5): its own dialog then puts No
 * first, focuses it and hides the digit keys, so MuxCode draws Deny first and the default, takes ↵ / `a` away from Allow, and the phone
 * holds Allow. Main cannot tell a key from a click, so this is the clients' rule.
 */
export function oneKeyApprove(r: Pick<PermissionRequest, 'defaultToNo'>): boolean {
  return r.defaultToNo !== true;
}

/** The questions of an AskUserQuestion request (undefined for anything else, or input that does not parse). */
export function questionsOf(r: PermissionRequest): AskQuestion[] | undefined {
  return r.toolName === ASK_USER_QUESTION ? askQuestions(r.input) : undefined;
}

/**
 * The tool the card names. Claude in Chrome sends bare tool names ("navigate", TF 5.13): the card names Chrome. The agent browser's
 * tools (TF 5.14) read "Browser", as their rows do.
 */
export function requestVerb(r: PermissionRequest): string {
  if (r.computer) return 'Computer';
  return isChromeTool(r.toolName) ? 'Chrome' : isAgentBrowserTool(r.toolName) ? 'Browser' : (r.displayName ?? toolVerb(asToolItem(r)));
}

/** The mono target: "2 files" for a call naming files, a blocked path relative to the session, else the tool's target. */
export function requestTarget(r: PermissionRequest, cwd?: string): string {
  if (r.computer) return `${r.computer.app.name} · ${r.computer.asked}`;
  if (r.paths?.length) return plural(r.paths.length, 'file');
  if (r.blockedPath) return relativePath(r.blockedPath, cwd);
  return toolTarget(asToolItem(r), cwd);
}

/** Who asks, as a card names it: the agent ("Grok"), or one of its subagents ("Grok's subagent", PermissionRequest.fromSubagent). */
export function requestAsker(r: Pick<PermissionRequest, 'fromSubagent'>, agent: string): string {
  return r.fromSubagent === true ? `${agent}'s subagent` : agent;
}

/**
 * The line under a card whose deny ends the agent's whole turn (PermissionRequest.denyEndsTurn: Grok's reject, TF 10.5; grok design
 * D26). ACP's answer has no room for a note, so the one the owner typed goes as the next message. `note`: `typed` when the card's note
 * field has text, `empty` when it has none yet, `none` when the card has no note field of its own (the inbox's reply box says it there).
 */
export function denyEndsTurnLine(o: { agent?: string; note?: 'typed' | 'empty' | 'none' } = {}): string {
  const agent = o.agent ?? 'Grok';
  if (o.note === 'typed') return DENY_ENDS_TURN_NOTED;
  if (o.note === 'empty') return `Deny ends ${agent}'s turn. Type a note below first to tell ${agent} what to do instead; it is sent as your next message.`;
  return `Deny ends ${agent}'s turn.`;
}

/** denyEndsTurnLine with a note typed. */
export const DENY_ENDS_TURN_NOTED = 'Ends this turn — your note is sent next';

/**
 * What a plain Deny says, from either client (their `denyDecision` with no note). On a request whose deny ends the turn
 * (denyEndsTurn) it is no note: main queues nothing after it (grok design D26).
 */
export const PLAIN_DENY_MESSAGE = 'The user denied this tool use.';

/**
 * The note a deny of a denyEndsTurn request carries, which main sends as the next message (grok design D26): the deny's message,
 * trimmed; undefined when it is empty or the plain deny's own (PLAIN_DENY_MESSAGE).
 */
export function denyEndsTurnNote(message: unknown): string | undefined {
  const text = typeof message === 'string' ? message.trim() : '';
  return text !== '' && text !== PLAIN_DENY_MESSAGE ? text : undefined;
}

/**
 * Why that note can't be sent: it opens with a command MuxCode refuses on Grok (grokSlashRefusal's sentence, D12), else undefined. The
 * note goes out as a message, so both clients check it before they answer, as their composers check a send, and the card stays.
 */
export function denyNoteRefusal(message: unknown): string | undefined {
  const note = denyEndsTurnNote(message);
  return note === undefined ? undefined : grokSlashRefusal(note);
}
