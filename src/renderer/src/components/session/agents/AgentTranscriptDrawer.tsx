// Read-only transcript drawer for a background agent (contract C): conversations.agentTranscript(), rendered by the existing
// ChatItem renderers (Transcript). Right-anchored over a scrim; capped to `limit` items with a note when the cap is hit.

import * as RadixDialog from '@radix-ui/react-dialog';
import { CircleAlert, MessagesSquare, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatItem } from '@shared/chat';
import type { BgKind } from '@shared/transcript/background';
import { api, errorMessage } from '../../../lib/api';
import { Button } from '../../ui/Button';
import { IconButton } from '../../ui/IconButton';
import { EmptyState, Skeleton } from '../../ui/Surfaces';
import { Transcript } from '../chat/Transcript';
import { kindIcon } from './agentsModel';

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

/** Read-only transcript records fetched at once (paged/capped; a note shows when the cap is hit). */
export const TRANSCRIPT_LIMIT = 200;

export interface AgentTranscriptDrawerProps {
  conversationId: string;
  /** The agent whose transcript to show; null closes the drawer. */
  target: TranscriptTarget | null;
  onClose(): void;
}

export function AgentTranscriptDrawer({ conversationId, target, onClose }: AgentTranscriptDrawerProps) {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string>();
  const seq = useRef(0);

  const key = target ? target.agentId ?? target.runId ?? target.taskId ?? target.title : '';

  const load = useCallback(async () => {
    if (!target) return;
    const mine = ++seq.current;
    setStatus('loading');
    setError(undefined);
    setItems([]);
    try {
      const result = await api.conversations.agentTranscript(conversationId, {
        taskId: target.taskId,
        agentId: target.agentId,
        runId: target.runId,
        limit: TRANSCRIPT_LIMIT,
      });
      if (seq.current !== mine) return;
      setItems(result);
      setStatus('ready');
    } catch (err) {
      if (seq.current !== mine) return;
      setError(errorMessage(err));
      setStatus('error');
    }
  }, [conversationId, target]);

  useEffect(() => {
    if (target) void load();
    // Re-fetch only when the identified agent changes (not on every parent render).
  }, [conversationId, key]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const capped = status === 'ready' && items.length >= TRANSCRIPT_LIMIT;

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

          {status === 'loading' ? (
            <div className="flex flex-col gap-4 px-6 py-5" aria-busy="true" aria-label="Loading transcript">
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex gap-3">
                  <Skeleton width={22} height={22} rounded="md" />
                  <div className="flex flex-1 flex-col gap-2 pt-1">
                    <Skeleton lines={i === 1 ? 2 : 3} height={11} />
                  </div>
                </div>
              ))}
            </div>
          ) : status === 'error' ? (
            <EmptyState
              className="flex-1"
              icon={CircleAlert}
              tone="error"
              title="Couldn't load the transcript"
              action={<Button variant="secondary" onClick={() => void load()}>Try again</Button>}
            >
              <span className="selectable font-mono text-[11.5px]">{error}</span>
            </EmptyState>
          ) : (
            <>
              <Transcript
                items={items}
                empty={
                  <EmptyState icon={MessagesSquare} size="sm" title="No transcript yet" className="my-auto">
                    This agent has not written to its transcript yet.
                  </EmptyState>
                }
              />
              {capped && (
                <div className="shrink-0 border-t border-border px-4 py-2 text-[11px] text-text-3">
                  Showing the latest {TRANSCRIPT_LIMIT} records.
                </div>
              )}
            </>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
