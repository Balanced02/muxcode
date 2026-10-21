// What the composer's one button does, and what happens to the queue (ARCHITECTURE §5.8 message queue, DESIGN §4).
//
// The desktop encodes this in keystrokes: ↵ queues while a turn runs, ⌘↵ sends now, ↑ on an empty composer takes the queue back. A
// phone has no modifier and no arrow key, so the same three intents have to be visible — which is why they are decided here, as values
// a component renders, rather than inside a key handler. Neither Send now nor Stop ever stops background agents (TF 5.8): Send now
// delivers the message into the running turn, Stop stops the turn alone.
//
// Pure TypeScript: no React, no React Native. Every string here is what the owner reads, and the tests assert them.

import type { PromptAttachment, QueuedMessage, SessionPhase } from '@shared/models';
import { ARCHIVED_MESSAGE } from '@shared/models';
import { plural } from '@shared/format';

// The Mac's own refusal, from the package both surfaces share, so the phone cannot drift from it. The point of saying it here at all
// is that the composer refuses BEFORE the round trip rather than after (REMOTE.md §3.3).
export { ARCHIVED_MESSAGE };


/** Everything the decisions below depend on. A snapshot, so the same inputs always give the same button. */
export interface ComposerConditions {
  /** The phone has a live connection. Nothing is sent without one: a queued call would fail on a socket that is gone. */
  connected: boolean;
  /** `LiveSessionState.phase`, or undefined when the session has no process (a cold session sends and starts one). */
  phase?: SessionPhase;
  /** `Conversation.archived`. An archived session is read-only on the Mac, not merely hidden from its lists (REMOTE.md §3.3). */
  archived?: boolean;
  /** A permission request is waiting. The card answers it; the composer must not look like the way to. */
  awaitingPermission?: boolean;
  /** A call this composer made is still in flight. */
  busy?: boolean;
  draft: string;
  attachments?: readonly PromptAttachment[];
  queued?: readonly QueuedMessage[];
  /** Who the session runs on, for the copy ("Grok is working…", ARCHITECTURE §2e). Default "Claude". */
  agent?: string;
}

/** A turn is running, so a message joins the queue instead of starting one. */
export function isRunning(c: ComposerConditions): boolean {
  return c.phase === 'running';
}

/** There is something to send: text, or at least one file chip. */
export function hasContent(c: ComposerConditions): boolean {
  return c.draft.trim() !== '' || (c.attachments?.length ?? 0) > 0;
}

/**
 * Why the composer cannot send at all, in the owner's words, or undefined when it can.
 *
 * Order matters: the connection first, because everything else is a fact about a Mac this phone cannot currently reach; then the
 * archive, because a session that is put away is not in any of the states the phase describes; and a limit before a switch,
 * because a limited session is why a switch is happening.
 */
export function sendBlocker(c: ComposerConditions): string | undefined {
  if (!c.connected) return 'Not connected to your Mac.';
  // Before the phase, not after it: an archived session that is also `limited` must not be told to continue on another account,
  // because `continueOn` refuses an archived session with this very sentence — a second dead end one round trip further on.
  if (c.archived === true) return ARCHIVED_MESSAGE;
  switch (c.phase) {
    case 'limited':
      return 'This account has hit its limit. Continue on another account to carry on.';
    case 'switching':
      return 'Moving this session to another account…';
    case 'starting':
      return 'The session is starting…';
    default:
      return undefined;
  }
}

/** What the primary button means right now. `queue` and `send` both send; only the wording and the wait differ. */
export type SendAction = 'send' | 'queue';

export function sendAction(c: ComposerConditions): SendAction {
  return isRunning(c) ? 'queue' : 'send';
}

/** The button may be pressed: something to send, nothing blocking it, and no call already in flight. */
export function canSend(c: ComposerConditions): boolean {
  return hasContent(c) && sendBlocker(c) === undefined && !c.busy;
}

/** A slash command: the CLI never sends one now (TF 5.4), so it only ever queues like Send. */
export function isSlashCommand(text: string): boolean {
  return text.trimStart().startsWith('/');
}

/**
 * "Send now" — the desktop's ⌘↵ — is offered only while a turn is actually running and there is something to send with it, and never
 * for a slash command. Offering it on an idle session would be a second Send. It never stops background agents (TF 5.8).
 */
export function canSendNow(c: ComposerConditions): boolean {
  return isRunning(c) && canSend(c) && !isSlashCommand(c.draft);
}

/** Stop the turn without sending anything. Independent of the draft: the owner may just want it to stop. It stops the turn alone. */
export function canInterrupt(c: ComposerConditions): boolean {
  return showsStop(c) && !c.busy;
}

/** Stop is on the row whenever a turn runs — kept, and dimmed, while a call is in flight, so nothing slides into its place under a thumb. */
export function showsStop(c: ComposerConditions): boolean {
  return c.connected && isRunning(c);
}

/**
 * The turn controls left of Send, left to right (Send itself never leaves the row). Stop sits next to Send and stays while a call is
 * in flight; Send now sits left of Stop and is the one that comes and goes with the draft — so Stop is never where Send now or Send just
 * was, and a second tap never lands on it.
 */
export function turnControls(c: ComposerConditions): ('sendNow' | 'stop')[] {
  return [...(canSendNow(c) ? (['sendNow'] as const) : []), ...(showsStop(c) ? (['stop'] as const) : [])];
}

/** The placeholder, which is the only place a blocked composer explains itself (docs/REMOTE.md §9: never a dead control). */
export function composerPlaceholder(c: ComposerConditions): string {
  const blocked = sendBlocker(c);
  if (blocked) return blocked;
  if (c.awaitingPermission) return 'Answer the request above, or send a message anyway…';
  const agent = c.agent ?? 'Claude';
  if (isRunning(c)) return `${agent} is working — your message is queued…`;
  return `Ask ${agent} to change something…`;
}

/** "Queued", or "Next" for the message an older CLI's send now is already sending ahead of the rest (QueuedMessage.interrupt). */
export function queuedLabel(m: Pick<QueuedMessage, 'interrupt'>): string {
  return m.interrupt ? 'Next' : 'Queued';
}

/** "2 messages waiting for this turn", or undefined when the queue is empty. */
export function queueLine(queued: readonly QueuedMessage[] | undefined): string | undefined {
  const n = queued?.length ?? 0;
  return n === 0 ? undefined : `${plural(n, 'message')} waiting for this turn`;
}

/**
 * The draft after taking queued messages back for editing: what is already typed first, then each recovered message, separated
 * by a blank line. Blank entries are dropped, so taking back a queue of one empty message does not leave a draft of newlines.
 *
 * `conversations.dequeue` returns the texts oldest first and has already removed them at the Mac, so this is the whole of the
 * take-back: there is nothing to put back if the owner changes their mind, exactly as on the desktop.
 */
export function takeBackDraft(current: string, texts: readonly string[]): string {
  return [current, ...texts].map((t) => t.trim()).filter((t) => t !== '').join('\n\n');
}

/**
 * Whether a queued message may be sent now. It goes into the running turn, so it is meaningless once the turn has ended — the message
 * that is already going out ahead of the rest cannot be sent ahead of itself, and a slash command waits for the turn like any queued one.
 */
export function canSendQueuedNow(c: ComposerConditions, m: Pick<QueuedMessage, 'interrupt' | 'text'>): boolean {
  return isRunning(c) && !c.busy && c.connected && !m.interrupt && !isSlashCommand(m.text);
}
