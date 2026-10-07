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
