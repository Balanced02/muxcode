// Why an answer did not go through, in a sentence the owner can act on.
//
// Answering from a phone fails in ways answering at the keyboard does not: the card may have been answered at the Mac a second
// earlier, the socket may have dropped between the tap and the frame, and a capability may have lapsed while the card sat open.
// Each of those leaves the session in a different state, so each gets its own sentence — and every one of them says whether the
// answer was sent, because "did that go through?" is the only question the owner actually has (docs/REMOTE.md §9).
//
// Pure TypeScript: no React and no React Native. The strings are what the tests assert.

import type { PermissionRequest } from '@shared/models';
import { denyNoteRefusal } from '@shared/permissionRequest';
import { ALWAYS_ALLOW_SUPPRESSED_MESSAGE, PERMISSION_UPDATE_MISMATCH } from '@shared/permissions';
import { isRemoteError, type RemoteErrorCode } from '@protocol/frames';

import type { GateVerdict } from '../auth/gate';

export interface AnswerProblem {
  /** The line at the top of the card. */
  title: string;
  /** What happened, and what is still true afterwards. */
  detail: string;
  /** The request is no longer waiting at the Mac: the card has nothing left to do but close. */
  gone?: boolean;
  /** Pressing the same button again is worth a try. */
  retry?: boolean;
}

// The two handler errors worth naming. They are matched on the Mac's own text, which is only safe because both ends ship from
// this repo (SessionManager.respondPermission); anything that stops matching falls back to the generic handler sentence, which is
// the Mac's message shown as it is.
const ALREADY_ANSWERED = /^No pending permission request\b/;
const SESSION_GONE = /^The session is not running$/;

/** A permission answer that failed, as a card should say it. `sensitive` is an answer that carried `updatedPermissions`. */
export function answerProblem(error: unknown, o: { sensitive?: boolean } = {}): AnswerProblem {
  if (!isRemoteError(error)) {
    const message = error instanceof Error && error.message.trim() ? error.message.trim() : '';
    return {
      title: 'That did not go through',
      detail: message || 'Your Mac did not take the answer, and did not say why. The card is still waiting.',
      retry: true,
    };
  }
  const code: RemoteErrorCode = error.code;
  switch (code) {
    case 'HANDLER_ERROR':
      return handlerProblem(error.message);
    case 'NEEDS_CAP':
      return {
        title: 'Not allowed from this phone',
        // The Mac writes this sentence for the owner (`capMessage`), and it names the switch to turn on. Nothing was sent, so the
        // card is untouched — which is the part the owner needs to know before they walk to the Mac.
        detail: o.sensitive
          ? `${error.message} Nothing was sent — Deny, and a plain Allow, still work from here.`
          : `${error.message} Nothing was sent.`,
      };
    case 'REMOTE_DENIED':
      return { title: 'Only at your Mac', detail: `${error.message} Nothing was sent.` };
    case 'NOT_OWNER':
      return { title: 'That belongs to another device', detail: `${error.message} Nothing was sent.` };
    case 'TIMEOUT':
      return {
        title: 'Your Mac did not answer in time',
        // The one case where the phone genuinely does not know: the frame may have arrived and the reply been lost. Saying so is
        // better than a retry that answers the same card twice.
        detail: 'The answer may or may not have arrived. Open the session to see whether the card is still waiting.',
        retry: true,
      };
    case 'CANCELLED':
      return {
        title: 'The connection ended first',
        detail: 'The link to your Mac closed before the answer went out. Nothing was sent, and the card is still waiting.',
        retry: true,
      };
    case 'RATE_LIMITED':
      return { title: 'Too many at once', detail: 'Your Mac is limiting how fast this phone can call it. Nothing was sent; try again in a moment.', retry: true };
    case 'TOO_BUSY':
      return { title: 'Your Mac is busy', detail: 'Too many requests from this phone are already in flight. Nothing was sent; try again in a moment.', retry: true };
    case 'BAD_ARGS':
      return { title: 'Your Mac would not take that answer', detail: `${error.message} Nothing was sent.` };
    case 'UNKNOWN_CHANNEL':
      return {
        title: 'This Mac does not know that request',
        detail: 'The app on your Mac is older than this phone, and does not have the call this card needs. Update MuxCode on your Mac.',
      };
    case 'RESULT_TOO_LARGE':
    case 'UNKNOWN_BLOB':
    case 'BLOB_TOO_LARGE':
      return { title: 'That did not go through', detail: `${error.message} The card is still waiting.`, retry: true };
    default: {
      // A code this build does not know, from a newer Mac. Its message is already written for the owner (frames.ts), so it is
      // shown as it is rather than replaced with something vaguer.
      const never: never = code;
      void never;
      return { title: 'That did not go through', detail: error.message, retry: true };
    }
  }
}

function handlerProblem(message: string): AnswerProblem {
  if (ALREADY_ANSWERED.test(message)) {
    return {
      title: 'Already answered at your Mac',
      detail: 'This request had already been answered — at the keyboard, or by the session moving on. Nothing was sent twice.',
      gone: true,
    };
  }
  if (SESSION_GONE.test(message)) {
    return {
      title: 'The session is no longer running',
      detail: 'It stopped before the answer arrived, so there is nothing left to answer. Start it again on your Mac to carry on.',
      gone: true,
    };
  }
  if (message.startsWith(PERMISSION_UPDATE_MISMATCH)) {
    return {
      title: 'Your Mac would not take that answer',
      detail: 'It only accepts the choices Claude itself offered for this request. Allow and Deny still work.',
      retry: false,
    };
  }
  // A request Claude Code marked suppress_always_allow_rule (TF 5.5): the Mac's own sentence already says what is left.
  if (message.startsWith(ALWAYS_ALLOW_SUPPRESSED_MESSAGE)) {
    return {
      title: 'Your Mac would not take that answer',
      detail: `${ALWAYS_ALLOW_SUPPRESSED_MESSAGE} Allow and Deny still work.`,
      retry: false,
    };
  }
  return { title: 'That did not go through', detail: message.trim() || 'Your Mac refused the answer without saying why.', retry: true };
}

/**
 * A Grok deny whose note opens with a command MuxCode refuses (D12): the note goes out as the next message (D26), so it is refused here,
 * before the round trip, in the Mac's words — the composer refuses the same text — and the card and the note stay. Undefined otherwise.
 */
export function refusedNoteProblem(request: Pick<PermissionRequest, 'denyEndsTurn'>, decision: { behavior: string; message?: string }): AnswerProblem | undefined {
  const refused = request.denyEndsTurn === true && decision.behavior === 'deny' ? denyNoteRefusal(decision.message) : undefined;
  return refused ? { title: 'That note was not sent', detail: `${refused} Nothing was sent; the card is still waiting.` } : undefined;
}

/** Nothing to answer through: the socket is not up. */
export function notConnectedProblem(): AnswerProblem {
  return {
    title: 'Not connected to your Mac',
    detail: 'Nothing was sent. This phone answers only while it can reach your Mac, on the same Wi-Fi or over Tailscale, and the app is open there.',
    retry: true,
  };
}

/** A phone-side authentication that did not pass. Nothing has left the phone at this point. */
export function gateProblem(verdict: Extract<GateVerdict, { ok: false }>): AnswerProblem {
  switch (verdict.how) {
    case 'cancelled':
      return { title: 'Cancelled', detail: 'Nothing was sent. The card is still waiting whenever you are ready.', retry: true };
    case 'locked-out':
      return {
        title: 'This phone is locked out',
        detail: 'Too many failed attempts. Unlock the phone with its passcode, then try again — nothing was sent.',
        retry: true,
      };
    case 'failed':
      return { title: 'That was not recognised', detail: 'Nothing was sent. Try again, or use the passcode instead.', retry: true };
    default: {
      const never: never = verdict.how;
      void never;
      return { title: 'Cancelled', detail: 'Nothing was sent.', retry: true };
    }
  }
}
