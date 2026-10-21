// What the three card bodies are handed. Types only, so nothing here pulls React Native into a unit test.
//
// The shell (`ApprovalCard.tsx`) owns the state that is the same for all three — the gate, the busy flag, the sentence a failure
// leaves behind — and a body owns only what its own kind asks for.

import type { PermissionRequest } from '@shared/models';

import type { ControlState } from '../session/controls';
import type { DangerKind } from './danger';
import type { PermissionDecision } from './decisions';

export interface CardBodyProps {
  request: PermissionRequest;
  /** The session's working directory, so a path reads relative as it does in the transcript. */
  cwd?: string;
  /** An answer is in flight: every control is disabled, and the one pressed shows the spinner. */
  busy: boolean;
  /** Whether this phone may write a lasting permission rule (`session/controls.ts`). */
  rules: ControlState;
  /** Sends an answer. `danger` asks for the hold's own authentication prompt; the shell handles the gate and the failure. */
  answer(decision: PermissionDecision, o?: { danger?: DangerKind }): void;
  /** The plan Claude wrote before asking (`latestPlanText`). Only the plan card reads it. */
  planText?: string;
  /**
   * Opens the session this request belongs to. The inbox passes it; the session screen is already there and does not. Only the
   * plan card reads it, for the canvas's "Read the full plan" link — the inbox has no transcript, so the whole plan is a
   * navigation away rather than a scroll.
   */
  onOpenSession?(): void;
  /**
   * A text box that already exists elsewhere on the screen, to use as "Keep planning" feedback instead of the card's own — and as the
   * note a Grok deny carries (denyEndsTurn). The session screen passes its composer draft, which is literally what the desktop does —
   * there, the two are the same box.
   * `onConsumed` fires only after the Mac has taken the answer, so text is never cleared into the void.
   */
  feedback?: { text: string; onConsumed(): void };
}
