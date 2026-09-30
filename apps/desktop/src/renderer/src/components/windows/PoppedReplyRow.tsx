// Mission Control's Inbox for a session that is out in a window of its own (DESIGN §6.8, §6.20; sample png/b-5): its reply box is in
// that window, so the Inbox shows this row instead of a second composer bound to the same draft — one composer and one draft per
// session. Approvals, questions, plan feedback and a deny with a note still answer here (they answer a request and hold no draft).

import { AppWindow } from 'lucide-react';
import type { InboxKind } from '@shared/inbox/model';
import { showSessionWindow } from '../../lib/sessionWindows';
import { Button } from '../ui/Button';

/** The row's second line: where the reply box is, and what still answers here. */
export function poppedReplyLine(kind: InboxKind): string {
  const where = 'Its reply box is in its own window.';
  switch (kind) {
    case 'permission': return `${where} Allow and Deny above still work here.`;
    case 'plan': return `${where} Approve and Keep planning above still work here.`;
    case 'question': return `${where} The answers above still work here.`;
    default: return where;
  }
}

export function PoppedReplyRow({ conversationId, kind }: { conversationId: string; kind: InboxKind }) {
  return (
    <div
      className="mt-4 flex items-center gap-3 rounded-modal border border-[color-mix(in_srgb,var(--mux-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--mux-primary)_4%,transparent)] py-[11px] pr-2.5 pl-3"
      data-testid="inbox-popped-reply"
    >
      <span aria-hidden className="flex size-[30px] shrink-0 items-center justify-center rounded-control bg-primary-soft text-primary-text">
        <AppWindow size={15} strokeWidth={2} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-[13px] font-semibold text-text">Reply in its window</span>
        <span className="mt-px text-[12px] text-text-3">{poppedReplyLine(kind)}</span>
      </span>
      <Button variant="primary" size="sm" onClick={() => void showSessionWindow(conversationId)} data-testid="inbox-popped-show-window">
        Show window
      </Button>
    </div>
  );
}
