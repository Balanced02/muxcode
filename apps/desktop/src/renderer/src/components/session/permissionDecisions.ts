// What a permission request says and what answering it sends (DESIGN §6.1 permission card, §6.8 Inbox; PERMISSION_SPEC §C plan answers;
// TF 5.5 AskUserQuestion). Pure: the session's PermissionPrompt and Mission Control's inbox both build their decisions here, so the two
// surfaces can never answer the same request in two different ways.
//
// What a request IS — which card answers it, the tool it names, its target — is `@shared/permissionRequest`, and the latest thing
// Claude said is `@shared/inbox/digest`: the phone classifies and reads a request with the same functions (docs/REMOTE.md §7).

import type { PermissionRequest } from '@shared/models';
import { suggestionsLabel } from '@shared/permissions';
import { requestVerb } from '@shared/permissionRequest';
import type { PermissionDecision } from '../../state/sessionStore';

export const DENY_MESSAGE = 'The user denied this tool use.';
/** Approve the plan and auto-accept edits from here (allow + setMode acceptEdits, TF plan answers). */
export const APPROVE_AUTO_ACCEPT: PermissionDecision = { behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] };
/** Approve the plan but keep asking before edits (allow + setMode default). */
export const APPROVE_ASK: PermissionDecision = { behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'default', destination: 'session' }] };
/** "Keep planning" with nothing typed: Claude is told to refine the plan first. */
export const KEEP_PLANNING_MESSAGE = 'Keep planning — refine the plan first.';

export function requestTitle(r: PermissionRequest): string {
  return r.title?.trim() || `Allow Claude to use ${requestVerb(r)}?`;
}

/** The CLI's description of the call, its decision reason, or the tool input's own description (Bash). '' when none. */
export function requestDetail(r: PermissionRequest): string {
  const input = r.input && typeof r.input === 'object' ? (r.input as Record<string, unknown>) : {};
  return r.description?.trim() || r.decisionReason?.trim() || (typeof input.description === 'string' ? input.description.trim() : '');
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
