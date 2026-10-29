// "The last thing Claude said" (DESIGN §6.8 Inbox): the latest top-level assistant text of the session (a subagent's words are not
// Claude's reply to the owner), clamped to five lines with "Show more". Hidden when there is none; a skeleton while the transcript loads.
// A Grok session's words carry the Grok mark and are read out as Grok's (DESIGN §6.22).

import { Asterisk } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { PROVIDER_CAPS, type AgentProvider } from '@shared/providers';
import { cn } from '../../../lib/cn';
import { Markdown } from '../../ui/Markdown';
import { ProviderMark, Skeleton } from '../../ui/Surfaces';

export function ClaudeSaid({ text, loading, provider = 'claude' }: { text: string; loading: boolean; provider?: AgentProvider }) {
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    setExpanded(false);
  }, [text]);
  useLayoutEffect(() => {
    const el = bodyRef.current;
    setClamped(!!el && el.scrollHeight > el.clientHeight + 1);
  }, [text, expanded]);
  if (loading && !text) {
    return (
      <div className="mt-5 flex gap-3" aria-hidden>
        <Skeleton width={20} height={20} rounded="md" />
        <Skeleton lines={2} height={12} className="flex-1" />
      </div>
    );
  }
  if (!text) return null;
  return (
    <div className="mt-5 flex gap-3" data-testid="inbox-claude-said">
      {provider === 'grok' || provider === 'copilot' ? (
        <ProviderMark provider={provider} size={20} className="mt-px" />
      ) : (
        <span aria-hidden className="mt-px flex size-5 shrink-0 items-center justify-center rounded-[6px] bg-primary-soft text-primary">
          <Asterisk size={12} strokeWidth={2.4} />
        </span>
      )}
      <div className="min-w-0 max-w-[700px] flex-1">
        <span className="sr-only">{PROVIDER_CAPS[provider].name} said: </span>
        <div ref={bodyRef} className={cn('overflow-hidden', !expanded && 'line-clamp-5')}>
          <Markdown className="text-[13.5px] leading-[1.55] text-transcript">{text}</Markdown>
        </div>
        {(clamped || expanded) && (
          <button type="button" onClick={() => setExpanded((v) => !v)} className="mt-1 rounded-chip text-[12px] text-text-3 hover:text-text-2 hover:underline">
            {expanded ? 'Show less' : 'Show more'}
          </button>
        )}
      </div>
    </div>
  );
}
