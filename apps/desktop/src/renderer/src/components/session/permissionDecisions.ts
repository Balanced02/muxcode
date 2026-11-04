// What a permission request says and what answering it sends (DESIGN §6.1 permission card, §6.8 Inbox; PERMISSION_SPEC §C plan answers;
// TF 5.5 AskUserQuestion). Pure: the session's PermissionPrompt and Mission Control's inbox both build their decisions here, so the two
// surfaces can never answer the same request in two different ways.
//
// What a request IS — which card answers it, the tool it names, its target — is `@shared/permissionRequest`, and the latest thing
// Claude said is `@shared/inbox/digest`: the phone classifies and reads a request with the same functions (docs/REMOTE.md §7).

import type { ComputerLevel } from '@shared/computer';
import type { PermissionRequest } from '@shared/models';
import { computerCardModel, grantSuggestionFor } from '../../lib/computer';
import { offersLastingRule, suggestionsHint, suggestionsLabel } from '@shared/permissions';
import { PLAIN_DENY_MESSAGE, requestAsker, requestVerb } from '@shared/permissionRequest';
import { PROVIDER_CAPS, type AgentProvider } from '@shared/providers';
import type { PermissionDecision } from '../../state/sessionStore';
import { runsOnDriver } from '@shared/providers';

/** A plain deny's message (@shared's, the phone's too): on a Grok request it is no note, so nothing is sent next. */
export const DENY_MESSAGE = PLAIN_DENY_MESSAGE;
/** Approve the plan and auto-accept edits from here (allow + setMode acceptEdits, TF plan answers). */
export const APPROVE_AUTO_ACCEPT: PermissionDecision = { behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] };
/** Approve the plan but keep asking before edits (allow + setMode default). */
export const APPROVE_ASK: PermissionDecision = { behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'default', destination: 'session' }] };
/** "Keep planning" with nothing typed: Claude is told to refine the plan first. */
export const KEEP_PLANNING_MESSAGE = 'Keep planning — refine the plan first.';

/**
 * The card's question. A Grok request always asks "Allow Grok to use Write?" ("Allow Grok's subagent to use …" for a subagent's,
 * PermissionRequest.fromSubagent): its own title is the tool call's ("Execute `npm test`"), which the target row already says.
 */
export function requestTitle(r: PermissionRequest, provider: AgentProvider = 'claude'): string {
  if (runsOnDriver(provider)) return `Allow ${requestAsker(r, PROVIDER_CAPS[provider].name)} to use ${requestVerb(r)}?`;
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

/**
 * Allow and send the request's own suggestions back (exactly what the card's second button sends); undefined when it has none, or when
 * the CLI suppressed lasting answers (offersLastingRule, TF 5.5: main would refuse them). A computer card's suggestions are one grant
 * per level, answered one at a time (computerAllowDecision): never all of them at once.
 */
export function alwaysAllowDecision(r: PermissionRequest): PermissionDecision | undefined {
  return offersLastingRule(r) ? { behavior: 'allow', updatedPermissions: r.suggestions } : undefined;
}

/** "Always allow", "Allow for this session", "Always allow on example.com" (suggestionsLabel); undefined exactly when alwaysAllowDecision is. */
export function alwaysAllowLabel(r: PermissionRequest): string | undefined {
  return offersLastingRule(r) ? suggestionsLabel(r.suggestions) : undefined;
}

/** What that button allows in the agent's own words, for its tooltip: a Grok option's name ("Yes, allow all edits during this session"). */
export function alwaysAllowHint(r: PermissionRequest): string | undefined {
  return offersLastingRule(r) ? suggestionsHint(r.suggestions) : undefined;
}

/**
 * A computer card's allow (plan §5.1): exactly one of the request's own grant suggestions, for the chosen level. Main rejects a plain
 * allow ("Pick what Claude may do in <App>"), so a computer request is never answered with allowDecision().
 */
export function computerAllowDecision(r: PermissionRequest, level: ComputerLevel): PermissionDecision {
  return { behavior: 'allow', updatedPermissions: [grantSuggestionFor(r.suggestions, r.computer!, level)] };
}

/** The level a computer card opens on (what Claude asked for, else the most it can give below it); undefined for other requests. */
export function computerInitialLevel(r: PermissionRequest | undefined): ComputerLevel | undefined {
  return r?.computer ? computerCardModel(r.computer).initial : undefined;
}

/**
 * Deny; a typed note replaces the fixed message so Claude reads what to do instead. On a request whose deny ends the turn
 * (denyEndsTurn, Grok) main sends the note as the next message instead (grok design D26; `denyEndsTurnNote`), so a note that is a
 * command MuxCode refuses is refused before it is sent (`denyNoteRefusal`).
 */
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
