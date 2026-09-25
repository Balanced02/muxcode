// A background agent's read-only transcript (conversations.agentTranscript, rendered by the existing ChatItem renderers): the fetch,
// its skeleton, its error state and the capped Transcript. Extracted unchanged from AgentTranscriptDrawer so the Graph's monitor
// panel (its Transcript tab) and the drawer show the same thing.
//
// It fetches when the agent changes and when `reloadToken` changes — never on a timer: agentTranscript re-reads the whole agent JSONL
// (ARCHITECTURE §5.8), so the panel refreshes on its Refresh button and once when the agent stops being live.

import { CircleAlert, MessagesSquare } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatItem } from '@shared/chat';
import { api, errorMessage } from '../../../../lib/api';
import { Button } from '../../../ui/Button';
import { EmptyState, Skeleton } from '../../../ui/Surfaces';
import { Transcript } from '../../chat/Transcript';

/** Read-only transcript records fetched at once (paged/capped; a note shows when the cap is hit). */
export const TRANSCRIPT_LIMIT = 200;

export interface TranscriptRef {
  /** Any of these identify the transcript (agentId for an agent, runId for a workflow agent, taskId as a fallback). */
  taskId?: string;
  agentId?: string;
  runId?: string;
}

export interface AgentTranscriptBodyProps {
  conversationId: string;
  target: TranscriptRef;
  /** Bump to fetch again. */
  reloadToken?: number;
  /** Reports the load state (the panel's Refresh button spins while loading). */
  onStatus?(status: 'loading' | 'ready' | 'error'): void;
}

export function AgentTranscriptBody({ conversationId, target, reloadToken = 0, onStatus }: AgentTranscriptBodyProps) {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string>();
  const seq = useRef(0);
  const report = useRef(onStatus);
  report.current = onStatus;

  const key = `${target.agentId ?? ''}|${target.runId ?? ''}|${target.taskId ?? ''}`;

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setStatus('loading');
    report.current?.('loading');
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
      report.current?.('ready');
    } catch (err) {
      if (seq.current !== mine) return;
      setError(errorMessage(err));
      setStatus('error');
      report.current?.('error');
    }
  }, [conversationId, target.taskId, target.agentId, target.runId]);

  useEffect(() => {
    void load();
    // Re-fetch only when the identified agent changes or a reload is asked for (not on every parent render).
  }, [conversationId, key, reloadToken]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => {
    seq.current++;   // an answer that lands after unmount is dropped
  }, []);

  const capped = status === 'ready' && items.length >= TRANSCRIPT_LIMIT;

  if (status === 'loading') {
    return (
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
    );
  }
  if (status === 'error') {
    return (
      <EmptyState
        className="flex-1"
        icon={CircleAlert}
        tone="error"
        title="Couldn't load the transcript"
        action={<Button variant="secondary" onClick={() => void load()}>Try again</Button>}
      >
        <span className="selectable font-mono text-[11.5px]">{error}</span>
      </EmptyState>
    );
  }
  return (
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
  );
}
