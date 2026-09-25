// What a permission request says and what answering it sends (DESIGN §6.1 permission card, §6.8 Inbox; PERMISSION_SPEC §C plan answers;
// TF 5.5 AskUserQuestion). Pure: the session's PermissionPrompt and Mission Control's inbox both build their decisions here, so the two
// surfaces can never answer the same request in two different ways.

import { ASK_USER_QUESTION, askQuestions, type AskQuestion } from '@shared/askUserQuestion';
import { isAgentBrowserTool } from '@shared/browser';
import type { ChatItem } from '@shared/chat';
import { isChromeTool } from '@shared/chrome';
import type { PermissionRequest } from '@shared/models';
import { suggestionsLabel } from '@shared/permissions';
import { plural } from '@shared/format';
import type { PermissionDecision } from '../../state/sessionStore';
import { relativePath, toolTarget, toolVerb, type ToolItem } from './chat/toolInfo';

/** A pending request as a tool item, so the transcript helpers (target, diff hunks) apply to it. */
export function asToolItem(r: PermissionRequest): ToolItem {
  return { kind: 'tool_use', id: r.requestId, toolUseId: r.toolUseId, name: r.toolName, input: r.input, status: 'running', ts: 0, segmentIndex: 0 };
}

export const DENY_MESSAGE = 'The user denied this tool use.';
/** ExitPlanMode is answered with a plan CARD (host answers, PERMISSION_SPEC §C), not the generic tool prompt. */
export const EXIT_PLAN_MODE = 'ExitPlanMode';
/** Approve the plan and auto-accept edits from here (allow + setMode acceptEdits, TF plan answers). */
export const APPROVE_AUTO_ACCEPT: PermissionDecision = { behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] };
/** Approve the plan but keep asking before edits (allow + setMode default). */
export const APPROVE_ASK: PermissionDecision = { behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'default', destination: 'session' }] };
/** "Keep planning" with nothing typed: Claude is told to refine the plan first. */
export const KEEP_PLANNING_MESSAGE = 'Keep planning — refine the plan first.';

/**
 * The plan Claude wrote right before ExitPlanMode: the most recent non-empty assistant text in the transcript (TF: the tool input
 * carries no plan). `topLevelOnly` skips subagent output (items with a parentToolUseId): Mission Control shows "the last thing Claude
 * said" in the session, not what one of its agents said.
 */
export function latestAssistantText(items: readonly ChatItem[] | undefined, o: { topLevelOnly?: boolean } = {}): string {
  if (!items) return '';
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.kind !== 'assistant_text' || !it.text.trim()) continue;
    if (o.topLevelOnly && it.parentToolUseId) continue;
    return it.text;
  }
  return '';
}

/** How a request is answered: a question card (parseable AskUserQuestion), a plan card (ExitPlanMode), or the generic tool card. */
export function promptKind(r: PermissionRequest): 'question' | 'plan' | 'tool' {
  if (r.toolName === EXIT_PLAN_MODE) return 'plan';
  if (r.toolName === ASK_USER_QUESTION && askQuestions(r.input)) return 'question';
  return 'tool';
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
  return isChromeTool(r.toolName) ? 'Chrome' : isAgentBrowserTool(r.toolName) ? 'Browser' : (r.displayName ?? toolVerb(asToolItem(r)));
}

export function requestTitle(r: PermissionRequest): string {
  return r.title?.trim() || `Allow Claude to use ${requestVerb(r)}?`;
}

/** The CLI's description of the call, its decision reason, or the tool input's own description (Bash). '' when none. */
export function requestDetail(r: PermissionRequest): string {
  const input = r.input && typeof r.input === 'object' ? (r.input as Record<string, unknown>) : {};
  return r.description?.trim() || r.decisionReason?.trim() || (typeof input.description === 'string' ? input.description.trim() : '');
}

/** The mono target: "2 files" for a call naming files, a blocked path relative to the session, else the tool's target. */
export function requestTarget(r: PermissionRequest, cwd?: string): string {
  if (r.paths?.length) return plural(r.paths.length, 'file');
  if (r.blockedPath) return relativePath(r.blockedPath, cwd);
  return toolTarget(asToolItem(r), cwd);
}

export function allowDecision(): PermissionDecision {
  return { behavior: 'allow' };
}

/** Allow and send the request's own suggestions back (exactly what the card's second button sends); undefined when it has none. */
export function alwaysAllowDecision(r: PermissionRequest): PermissionDecision | undefined {
  return r.suggestions && r.suggestions.length > 0 ? { behavior: 'allow', updatedPermissions: r.suggestions } : undefined;
}

/** "Always allow", "Allow for this session", "Always allow on example.com" (suggestionsLabel); undefined when there are no suggestions. */
export function alwaysAllowLabel(r: PermissionRequest): string | undefined {
  return r.suggestions && r.suggestions.length > 0 ? suggestionsLabel(r.suggestions) : undefined;
}

/** Deny; a typed note replaces the fixed message so Claude reads what to do instead. */
export function denyDecision(message?: string): PermissionDecision {
  return { behavior: 'deny', message: message?.trim() || DENY_MESSAGE };
}

/** AskUserQuestion answered: the allow carries the answers (TF 5.5). */
export function answersDecision(answers: Record<string, string>): PermissionDecision {
  return { behavior: 'allow', answers };
}

/** Skip: Claude is told the user did not answer. */
export function skipQuestionsDecision(): PermissionDecision {
  return { behavior: 'allow', answers: {} };
}

/** Keep planning: a deny whose message is the owner's feedback, or the default nudge. */
export function keepPlanningDecision(feedback?: string): PermissionDecision {
  return { behavior: 'deny', message: feedback?.trim() || KEEP_PLANNING_MESSAGE };
}
