// The card as the session screen mounts it, above the composer (DESIGN §6.1: an inline card, not a modal).
//
// The inbox hands `ApprovalCard` one request; a session hands it a queue, a transcript to read the plan out of, and the snapshot
// of capabilities its whole toolbar is already drawn from. This is that adaptation and nothing else — the head of the queue is
// the card, exactly as the desktop's PermissionPrompt answers `requests[0]` and counts the rest.

import type { ChatItem } from '@shared/chat';
import type { PermissionRequest } from '@shared/models';

import type { RemoteAccess } from '../session/remote';
import { ApprovalCard, type AnsweredEvent } from './ApprovalCard';
import { latestPlanText } from './present';

export interface SessionApprovalCardProps {
  conversationId: string;
  /** `LiveSessionState.pendingPermissions`, in the Mac's order. The first is answered; the rest are counted. */
  requests: readonly PermissionRequest[];
  cwd: string;
  /** The transcript, so an ExitPlanMode card can show the plan Claude wrote before asking. */
  items: readonly ChatItem[];
  access: RemoteAccess;
  connected: boolean;
  /** The composer's draft, which "Keep planning" sends as its feedback, and a Grok deny as its note — the same box the desktop uses. */
  draft?: string;
  /** Called once that draft has been sent, so the screen can clear it. */
  onDraftConsumed?(): void;
  onAnswered?(event: AnsweredEvent): void;
}

export function SessionApprovalCard({ conversationId, requests, cwd, items, access, connected, draft, onDraftConsumed, onAnswered }: SessionApprovalCardProps) {
  const request = requests[0];
  if (!request) return null;
  const isPlan = request.toolName === 'ExitPlanMode';
  // Grok's deny ends the turn and takes the composer's text as the note sent next (denyEndsTurn, grok design D26).
  const takesDraft = isPlan || request.denyEndsTurn === true;
  return (
    <ApprovalCard
      conversationId={conversationId}
      request={request}
      waiting={requests.length}
      cwd={cwd}
      access={access}
      connected={connected}
      // Only the plan card reads the transcript, so only it pays for the scan.
      {...(isPlan ? { planText: latestPlanText(items) } : {})}
      {...(takesDraft && draft !== undefined && onDraftConsumed ? { feedback: { text: draft, onConsumed: onDraftConsumed } } : {})}
      {...(onAnswered ? { onAnswered } : {})}
    />
  );
}
