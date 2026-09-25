// Read-only transcript drawer for a background agent (contract C): conversations.agentTranscript(), rendered by the existing
// ChatItem renderers (Transcript). Right-anchored over a scrim; capped to `limit` items with a note when the cap is hit.

import * as RadixDialog from '@radix-ui/react-dialog';
import { MessagesSquare, X } from 'lucide-react';
import { useEffect } from 'react';
import type { BgKind } from '@shared/transcript/background';
import { IconButton } from '../../ui/IconButton';
import { kindIcon } from './agentsModel';
import { AgentTranscriptBody, TRANSCRIPT_LIMIT } from './monitor/AgentTranscriptBody';

export { TRANSCRIPT_LIMIT };

export interface TranscriptTarget {
  /** For the drawer header. */
  title: string;
  subtitle?: string;
  kind: BgKind;
  /** Any of these identify the transcript (agentId for an agent, runId for a workflow agent, taskId as a fallback). */
  taskId?: string;
  agentId?: string;
  runId?: string;
}

export interface AgentTranscriptDrawerProps {
  conversationId: string;
  /** The agent whose transcript to show; null closes the drawer. */
  target: TranscriptTarget | null;
  onClose(): void;
}

export function AgentTranscriptDrawer({ conversationId, target, onClose }: AgentTranscriptDrawerProps) {
  // First-class Escape-to-close (capture phase), independent of Radix layer ordering: the Agents-tab toolbar tooltip that is open
  // right when the user opens a row sits above this Dialog in Radix's DismissableLayer stack and would otherwise swallow the first
  // Escape, so the drawer needed two presses. Closing here on the first press keeps the panel's core interaction responsive.
  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [target, onClose]);

  const Icon = target ? kindIcon(target.kind) : MessagesSquare;

  return (
    <RadixDialog.Root open={!!target} onOpenChange={(o) => !o && onClose()}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="no-drag fixed inset-0 z-50 bg-scrim data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out" />
        <RadixDialog.Content
          aria-describedby={undefined}
          className="no-drag fixed inset-y-0 right-0 z-50 flex w-full max-w-[560px] flex-col border-l border-border-strong bg-bg text-text shadow-modal outline-none data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out"
          data-testid="agent-transcript-drawer"
        >
          <header className="flex h-[52px] shrink-0 items-center gap-2.5 border-b border-border px-4">
            <span aria-hidden className="flex size-[26px] shrink-0 items-center justify-center rounded-[7px] bg-surface-2 text-text-2">
              <Icon size={14} strokeWidth={2} />
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <RadixDialog.Title className="truncate text-[13px] font-semibold text-text">{target?.title ?? 'Transcript'}</RadixDialog.Title>
              <span className="truncate text-[11px] text-text-3">{target?.subtitle ?? 'Read-only'}</span>
            </div>
            <RadixDialog.Close asChild>
              <IconButton icon={X} label="Close" size="sm" />
            </RadixDialog.Close>
          </header>

          {target && <AgentTranscriptBody conversationId={conversationId} target={target} />}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
