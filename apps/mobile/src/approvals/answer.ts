// Sending one answer: the two gates, the call, and what to say when any of it fails (docs/REMOTE.md §3.3, §3.4).
//
// The order is the point. The Mac's own guard runs **first**, here, against the capabilities `welcome` reported — so an answer the
// Mac would refuse costs a sentence rather than a face and a round trip. Then the phone's gate, then the call. Nothing below
// decides what is allowed: `applyGuard` is the Mac's function, run early, and the Mac runs it again on arrival regardless.
//
// Pure TypeScript over injected dependencies: no React and no React Native, so every branch is unit-testable.

import { applyGuard } from '@protocol/guards';
import type { RemoteCapHolder } from '@protocol/policy';

import type { BiometricGate } from '../auth/gate';
import type { PermissionDecision } from './decisions';
import { isSensitive } from './decisions';
import { answerProblem, gateProblem, notConnectedProblem, type AnswerProblem } from './errors';

/** The slice of the remote `MuxApi` an answer needs. The real `MuxHandlers` satisfies it. */
export interface AnswerApi {
  conversations: {
    respondPermission(conversationId: string, requestId: string, decision: PermissionDecision): Promise<void>;
  };
}

export interface AnswerDeps {
  /** The live API, or null while nothing is connected. Read per call: a socket can go between two taps. */
  api(): AnswerApi | null;
  gate: BiometricGate;
  now?(): number;
}

export interface AnswerInput {
  conversationId: string;
  requestId: string;
  decision: PermissionDecision;
  /** What the Mac said this device may do, from `welcome`. The pre-flight is run against it. */
  device: RemoteCapHolder;
  /** What the phone's authentication sheet should say. Absent means this answer needs no gate. */
  prompt?: string;
}

export type AnswerOutcome =
  | { ok: true; note?: string }
  | { ok: false; problem: AnswerProblem };

export async function sendAnswer(deps: AnswerDeps, input: AnswerInput): Promise<AnswerOutcome> {
  const now = deps.now?.() ?? Date.now();
  try {
    // The Mac's own guard, run here: a `rules` bit that lapsed while the card sat open is caught before anything is asked of the
    // owner, and the sentence it throws is the Mac's own (`capMessage`), so both paths read identically.
    applyGuard('permissionAnswer', 'conversations:respondPermission', [input.conversationId, input.requestId, input.decision], input.device, { now });
  } catch (e) {
    return { ok: false, problem: answerProblem(e, { sensitive: isSensitive(input.decision) }) };
  }

  let note: string | undefined;
  if (input.prompt !== undefined) {
    const verdict = await deps.gate.require(input.prompt);
    if (!verdict.ok) return { ok: false, problem: gateProblem(verdict) };
    note = verdict.note;
  }

  // Read after the gate, never before: the sheet can be open for a while, and the connection this answer goes down must be the one
  // that is live now.
  const api = deps.api();
  if (!api) return { ok: false, problem: notConnectedProblem() };

  try {
    await api.conversations.respondPermission(input.conversationId, input.requestId, input.decision);
  } catch (e) {
    return { ok: false, problem: answerProblem(e, { sensitive: isSensitive(input.decision) }) };
  }
  return note === undefined ? { ok: true } : { ok: true, note };
}
