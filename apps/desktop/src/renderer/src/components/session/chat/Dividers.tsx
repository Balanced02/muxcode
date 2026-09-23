import { ArrowLeftRight, Eraser, FoldVertical } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ChatItem } from '@shared/chat';
import { NEUTRAL_ACCOUNT_COLOR, accountText } from '../../../lib/accountColor';
import { formatTokens, timeAgo } from '../../../lib/format';
import { useAccount } from '../../../state/accountsStore';
import { useNow } from './SessionContext';

function DividerPill({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div className="flex items-center gap-3" role="separator" aria-orientation="horizontal" data-testid={testId}>
      <span aria-hidden className="h-px flex-1 bg-border" />
      <span className="inline-flex max-w-[80%] min-w-0 items-center gap-[7px] rounded-full border border-border bg-surface px-2.5 py-1 text-[11px] leading-4 whitespace-nowrap">
        {children}
      </span>
      <span aria-hidden className="h-px flex-1 bg-border" />
    </div>
  );
}

const MODE_NOTE = { summary: 'from a summary', clean: 'clean start' } as const;

/** Continuation divider (DESIGN §4): "⇄ Continued with `claude-work` · 18 min ago", alias mono in the account colour. */
export function ContinuationDivider({ item }: { item: Extract<ChatItem, { kind: 'account_switch' }> }) {
  // A clear is the same seam on the same account, so it reuses this item — but naming the account would describe a switch that did
  // not happen. `cleared` is read rather than `from === to` inferred, so the wording never depends on that coincidence (§5.8d).
  if (item.cleared) return <ClearedDivider item={item} />;
  return <SwitchedDivider item={item} />;
}

/** The seam `/clear` leaves: everything above it stays, and Claude's context below it is empty. */
function ClearedDivider({ item }: { item: Extract<ChatItem, { kind: 'account_switch' }> }) {
  const now = useNow();
  return (
    <DividerPill testId="cleared-divider">
      <Eraser size={11} strokeWidth={2.2} aria-hidden className="shrink-0 text-text-3" />
      <span className="text-text-2">Context cleared</span>
      <span className="text-text-4">· {timeAgo(item.ts, now, 'long')}</span>
    </DividerPill>
  );
}

function SwitchedDivider({ item }: { item: Extract<ChatItem, { kind: 'account_switch' }> }) {
  const account = useAccount(item.toAccountId);
  const now = useNow();
  const color = account?.color ?? NEUTRAL_ACCOUNT_COLOR;
  const mode = item.handoffMode === 'summary' || item.handoffMode === 'clean' ? MODE_NOTE[item.handoffMode] : undefined;
  return (
    <DividerPill testId="continuation-divider">
      <ArrowLeftRight size={11} strokeWidth={2.2} aria-hidden className="shrink-0" style={{ color }} />
      <span className="text-[color-mix(in_srgb,var(--mux-text-2)_85%,var(--mux-text-3))]">Continued with</span>
      <span className="truncate font-mono font-medium" style={{ color: accountText(color) }}>
        {account?.alias ?? 'another account'}
      </span>
      <span className="text-text-4">
        · {timeAgo(item.ts, now, 'long')}
        {mode && ` · ${mode}`}
      </span>
    </DividerPill>
  );
}

/** Compact boundary: the CLI summarised earlier context ("Conversation compacted · 142k tokens"). */
export function CompactDivider({ item }: { item: Extract<ChatItem, { kind: 'compact_boundary' }> }) {
  return (
    <DividerPill testId="compact-divider">
      <FoldVertical size={11} strokeWidth={2.2} aria-hidden className="shrink-0 text-text-3" />
      <span className="text-text-2">Conversation compacted</span>
      {item.preTokens !== undefined && <span className="text-text-4">· {formatTokens(item.preTokens)} tokens summarised</span>}
    </DividerPill>
  );
}
