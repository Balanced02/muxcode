// What an answer to a permission request may legally be, and which of the three cards asks for it (TF 5.5, docs/REMOTE.md §3.3).
//
// The Mac validates every answer against the request the CLI actually made — `matchingPermissionSuggestions` for an ordinary
// card, `matchingExitPlanModeSuggestions` for a plan, `sanitizeAnswers` for a question — and refuses anything it did not offer
// (SessionManager.respondPermission). So this module builds each answer by running **those same functions here**, rather than by
// restating their rules: a shape that would be refused over the wire fails at the call site instead, where there is still a card
// to say so on. Nothing below decides what is allowed; it only decides what to send.
//
// Pure TypeScript: no React and no React Native, so every shape is unit-testable without a device.

import { ASK_USER_QUESTION, askQuestions, type AskQuestion, sanitizeAnswers } from '@shared/askUserQuestion';
import type { MuxApi } from '@shared/ipc';
import type { PermissionRequest } from '@shared/models';
import {
  EXIT_PLAN_MODE_ANSWERS,
  canonicalJson,
  matchingExitPlanModeSuggestions,
  matchingPermissionSuggestions,
  suggestionsLabel,
} from '@shared/permissions';
import { capMessage } from '@protocol/policy';

import type { ControlState } from '../session/controls';

/** The desktop's own decision type, taken from the IPC contract rather than described again (renderer sessionStore does the same). */
export type PermissionDecision = Parameters<MuxApi['conversations']['respondPermission']>[2];

/** Answered with a plan card, not the generic prompt (PERMISSION_SPEC §C). */
export const EXIT_PLAN_MODE = 'ExitPlanMode';

export type ApprovalKind = 'tool' | 'plan' | 'question';

/**
 * Which card a request gets. AskUserQuestion falls back to the ordinary card when its input carries no parseable question, exactly
 * as PermissionPrompt does — an unreadable question is still a tool call waiting for an answer.
 */
export function approvalKind(request: PermissionRequest): ApprovalKind {
  if (request.toolName === EXIT_PLAN_MODE) return 'plan';
  if (request.toolName === ASK_USER_QUESTION && askQuestions(request.input)) return 'question';
  return 'tool';
}

/** The questions of an AskUserQuestion request, or undefined when it has none this build can read. */
export function approvalQuestions(request: PermissionRequest): AskQuestion[] | undefined {
  return request.toolName === ASK_USER_QUESTION ? askQuestions(request.input) : undefined;
}

/** What Claude is told when the owner denies. The renderer's own words, so a deny reads the same from either client. */
export const DENY_MESSAGE = 'The user denied this tool use.';
/** The deny that means "not yet": the plan card's third button, when the owner typed no feedback of their own. */
export const KEEP_PLANNING_MESSAGE = 'Keep planning — refine the plan first.';

export function allowDecision(): PermissionDecision {
  return { behavior: 'allow' };
}

export function denyDecision(message?: string): PermissionDecision {
  const text = message?.trim();
  return { behavior: 'deny', message: text ? text : DENY_MESSAGE };
}

/**
 * The suggestions to echo back for "Always allow", or undefined when the CLI offered none — which is also exactly when the
 * desktop hides the button. The identity check is not a formality: `matchingPermissionSuggestions` is the Mac's own test, so a
 * request whose suggestions this build cannot round-trip loses the button here rather than failing over the wire.
 */
export function alwaysAllowUpdates(request: PermissionRequest): unknown[] | undefined {
  const suggestions = request.suggestions;
  if (!Array.isArray(suggestions) || suggestions.length === 0) return undefined;
  try {
    return matchingPermissionSuggestions(suggestions, suggestions);
  } catch {
    return undefined;
  }
}

/** "Always allow" / "Allow for this session" — the request's own suggestions, written back as the CLI offered them. */
export function alwaysAllowDecision(request: PermissionRequest): PermissionDecision {
  const updates = alwaysAllowUpdates(request);
  if (!updates) throw new Error('This request offered no rule to remember.');
  return { behavior: 'allow', updatedPermissions: updates };
}

/** Approve the plan and stop asking before edits (`auto`), or approve it and keep asking (`ask`). */
export type PlanChoice = 'auto' | 'ask';

/**
 * The two documented ExitPlanMode answers, read back out of the shared set instead of written out again. `EXIT_PLAN_MODE_ANSWERS`
 * is what both the Mac's guard and its handler accept, so parsing it here is what keeps the phone's two buttons and the Mac's
 * allowance from ever drifting apart.
 */
const PLAN_ANSWERS: ReadonlyMap<PlanChoice, unknown> = new Map(
  [...EXIT_PLAN_MODE_ANSWERS].flatMap((json) => {
    const answer = JSON.parse(json) as { mode?: unknown };
    const choice: PlanChoice | undefined = answer.mode === 'acceptEdits' ? 'auto' : answer.mode === 'default' ? 'ask' : undefined;
    return choice ? ([[choice, answer]] as [PlanChoice, unknown][]) : [];
  }),
);

/**
 * Approve a plan. The answer goes through `matchingExitPlanModeSuggestions` — the very function the Mac runs — so the relaxation
 * that lets a plan be approved with a mode the request did not list is honoured here and nowhere else.
 */
export function planDecision(request: PermissionRequest, choice: PlanChoice): PermissionDecision {
  const answer = PLAN_ANSWERS.get(choice);
  if (answer === undefined) throw new Error('That is not a plan answer.');
  return { behavior: 'allow', updatedPermissions: matchingExitPlanModeSuggestions([answer], request.suggestions) };
}

/** "Keep planning": a deny carrying the owner's feedback, which is what sends Claude back to the plan rather than past it. */
export function keepPlanningDecision(feedback?: string): PermissionDecision {
  return denyDecision(feedback?.trim() || KEEP_PLANNING_MESSAGE);
}

/**
 * An AskUserQuestion answer. `sanitizeAnswers` drops anything the input did not ask and caps the rest, so what is sent is what
 * main would have kept anyway — and a card that answered a question that is no longer there sends nothing for it.
 */
export function answersDecision(request: PermissionRequest, answers: Record<string, string>): PermissionDecision {
  return { behavior: 'allow', answers: sanitizeAnswers(request.input, answers) };
}

/** Skip the questions: an allow with no answers, which tells Claude the user did not answer them (TF 5.5). */
export function skipDecision(): PermissionDecision {
  return { behavior: 'allow', answers: {} };
}

/** The updates an allow carries, or an empty list. */
function updatesOf(decision: PermissionDecision): readonly unknown[] {
  return decision.behavior === 'allow' && Array.isArray(decision.updatedPermissions) ? decision.updatedPermissions : [];
}

/**
 * True when the answer writes a lasting permission rule into an account's profile, and so needs the `rules` capability. The same
 * test `permissionAnswer` makes in guards.ts: a session-scoped ExitPlanMode `setMode` is free, everything else is not. It is made
 * here as well so a button can say what to arm rather than make a call that is going to be refused (REMOTE.md §3.3).
 */
export function carriesRules(decision: PermissionDecision): boolean {
  const updates = updatesOf(decision);
  return updates.length > 0 && !updates.every((u) => EXIT_PLAN_MODE_ANSWERS.has(canonicalJson(u)));
}

/**
 * True for an answer that changes how the session behaves after it, rather than only answering the call in front of it: anything
 * carrying `updatedPermissions`. This is what the phone asks for a face before (REMOTE.md §3.4, gate 2).
 */
export function isSensitive(decision: PermissionDecision): boolean {
  return updatesOf(decision).length > 0;
}

/** What the "Always allow" button is, on this request, on this phone, right now. */
export type AlwaysAllowState =
  /** The CLI offered a rule and `rules` is armed: send `updates`. */
  | { state: 'offer'; label: string; updates: unknown[] }
  /** The CLI offered a rule and this phone may not write one: the button says what to turn on at the Mac. */
  | { state: 'locked'; label: string; message: string }
  /** The CLI offered no rule; there is no button, exactly as on the desktop. */
  | { state: 'none' };

/**
 * The button's state. Whether this phone may write a rule is `session/controls.ts`'s answer, not a second opinion formed here:
 * it is the one place that weighs the capability, its expiry, the Mac's own policy table and the socket being up, and it hands
 * back the sentence the Mac itself would have refused with.
 */
export function alwaysAllow(request: PermissionRequest, control: ControlState): AlwaysAllowState {
  const updates = alwaysAllowUpdates(request);
  if (!updates) return { state: 'none' };
  const label = suggestionsLabel(request.suggestions);
  if (control.enabled) return { state: 'offer', label, updates };
  return { state: 'locked', label, message: control.reason ?? capMessage('rules') };
}
