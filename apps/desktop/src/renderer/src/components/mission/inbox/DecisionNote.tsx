// The reply box of a permission or a plan (DESIGN §6.8 Inbox): a note that denies the command and tells Claude what to do instead
// (respondPermission deny + message), or plan feedback (keep planning + message). Plain text: attachments, mode and account do not
// apply to a deny message. ↵ sends, ⇧↵ adds a line, esc goes back to the queue. When the request was answered elsewhere the note is
// kept and can still go to Claude as an ordinary message — also when the session has asked again since: a note never answers a request
// it was not written for. A Grok request's deny ends Grok's turn (denyEndsTurn, TF 10.5), so its note is sent as the next message
// instead (grok design D26), and the box says that.

import { CornerDownLeft, Send } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { Button } from '../../ui/Button';
import { ButtonKey } from '../../ui/Kbd';

const MAX_NOTE_PX = 160;

export interface DecisionNoteProps {
  mode: 'denyNote' | 'planFeedback';
  value: string;
  onChange(v: string): void;
  onSubmit(): void;
  onEscape(): void;
  /** The request is gone: the note can only be sent as a message. */
  stale: boolean;
  /** Stale because the session asked again: the note was written for the previous request, not the one on screen. */
  replaced?: boolean;
  onSendAsMessage(): void;
  busy?: boolean;
  /** Who reads the note ("Claude", "Grok"). Default Claude. */
  agent?: string;
  /** The request's deny ends the agent's turn (PermissionRequest.denyEndsTurn): the note goes as the next message. */
  endsTurn?: boolean;
}

export function DecisionNote({ mode, value, onChange, onSubmit, onEscape, stale, replaced, onSendAsMessage, busy, agent = 'Claude', endsTurn }: DecisionNoteProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 36), MAX_NOTE_PX)}px`;
  }, [value]);
  const plan = mode === 'planFeedback';
  const empty = !value.trim();
  return (
    <div className="mt-4" data-testid="inbox-reply">
      <div className="flex items-center gap-2 text-[12px] font-semibold text-text-2">
        {plan ? 'Feedback' : 'Reply'}
        <ButtonKey>r</ButtonKey>
        <span className="text-[11.5px] font-normal text-text-3">
          {replaced
            ? 'Written for the previous request — send it as a message, or edit it to use it here'
            : stale ? 'The request is no longer waiting — send your note as a message instead' : plan ? 'Keeps planning and sends your note to Claude'
              : endsTurn ? `Denies the command, which ends ${agent}'s turn — your note is sent next` : `Denies the command and sends your note to ${agent} instead`}
        </span>
      </div>
      <div className="mt-2 flex flex-col gap-2 rounded-modal border border-border bg-surface px-3.5 pt-[11px] pb-[9px] transition-colors duration-150 focus-within:border-[color-mix(in_srgb,var(--mux-primary)_45%,var(--mux-border-strong))] light:shadow-[0_1px_2px_rgb(20_20_18/0.04)]">
        <textarea
          ref={ref}
          value={value}
          rows={1}
          data-inbox-reply=""
          aria-label={plan ? 'Plan feedback' : `Note to ${agent}`}
          placeholder={plan ? 'What should Claude change in the plan?' : endsTurn ? `Tell ${agent} what to do instead; sent as your next message` : `Tell ${agent} what to do instead — e.g. run it against the test database first…`}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              onEscape();
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
              e.preventDefault();
              if (empty || busy) return;
              if (stale) onSendAsMessage();
              else onSubmit();
            }
          }}
          className="selectable block w-full resize-none bg-transparent text-[13.5px] leading-[20px] text-text outline-none placeholder:text-text-4"
          style={{ maxHeight: MAX_NOTE_PX }}
        />
        <div className="flex items-center justify-end gap-2">
          {/* Keyed apart: when the request goes mid-click, the press that began on "Deny with this note" must not complete as a send on
              the same DOM button with a new label. */}
          {stale ? (
            <Button key="send" variant="secondary" size="sm" icon={Send} disabled={empty || busy} onClick={onSendAsMessage} data-testid="inbox-note-send-message">
              Send as a message
            </Button>
          ) : (
            <Button key="submit" variant="secondary" size="sm" icon={CornerDownLeft} disabled={empty || busy} onClick={onSubmit} data-testid="inbox-note-submit">
              {plan ? 'Keep planning with this note' : 'Deny with this note'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
