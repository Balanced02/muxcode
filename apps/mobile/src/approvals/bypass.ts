// Entering bypass mode from a phone (docs/REMOTE.md §3.2, §3.4).
//
// Bypass is the one mode that removes the question every other control depends on, so it passes both gates like a dangerous
// answer does: the Mac's `bypass` capability plus its own `allowBypassPermissions` opt-in (which `session/controls.ts` weighs
// before the row is even tappable), and then the phone's own prompt.
//
// The mode change itself is `conversations:setPermissionMode`, which belongs to the session screen. This is only the gate in
// front of it, and the sentence to show when it does not pass — so the two live beside the permission card's, and cannot drift
// from them.
//
// Pure TypeScript: the gate is a parameter, not the app's singleton, so this is unit-testable without expo.

import type { BiometricGate } from '../auth/gate';
import { DANGER_NOTE, HOLD_LABEL, gatePrompt } from './danger';
import { gateProblem, type AnswerProblem } from './errors';

/** The line to show beside the bypass row, and on its hold-to-confirm button. */
export const BYPASS_NOTE = DANGER_NOTE.bypass;
export const BYPASS_HOLD_LABEL = `${HOLD_LABEL.bypass} bypass mode`;

export type BypassConfirmation =
  /** Go ahead. `note` is set when the phone could not actually check — say it, do not swallow it. */
  | { ok: true; note?: string }
  | { ok: false; problem: AnswerProblem };

/** Asks for a face before the session stops asking for anything. Nothing is sent by this: the caller still makes the call. */
export async function confirmBypass(gate: BiometricGate): Promise<BypassConfirmation> {
  const verdict = await gate.require(gatePrompt('bypass', 'this session'));
  if (!verdict.ok) return { ok: false, problem: gateProblem(verdict) };
  return verdict.note === undefined ? { ok: true } : { ok: true, note: verdict.note };
}
