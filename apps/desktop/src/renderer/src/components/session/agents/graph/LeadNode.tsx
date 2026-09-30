// The lead session in the Graph (DESIGN §6.1 "Agents view styles"; graph-2d overview.png): the session that launched the scope's
// agents — its account and model, whether it is orchestrating, how many agents it has so far, the tokens and the elapsed time.
// A focusable stop in the graph's roving order (column −1), not a button: there is nothing to open.

import { formatElapsed } from '@shared/format';
import { cn } from '../../../../lib/cn';
import { ClaudeMark } from '../../../ui/Surfaces';
import { formatAgentTokens, type AgentsScope } from '@shared/agents/viewModel';
import { StatePill } from './agentVisuals';

export interface LeadNodeProps {
  scope: AgentsScope;
  /** full 176 × 212 (rows + summary), standard 164 × 168 (three rows), compact 148 × 144 (two rows). */
  density: 'full' | 'standard' | 'compact';
  /** The session's account alias and model, the model named as the header pill names it (AgentsTab: modelLabel). */
  accountAlias?: string;
  model?: string;
  navId: string;
  tabIndex: number;
}

export function LeadNode({ scope, density, accountAlias, model, navId, tabIndex }: LeadNodeProps) {
  const lead = scope.lead;
  const compact = density === 'compact';
  // The account and the model on two lines: an alias beside a model id typed as is ("claude-work · claude-sonnet-5") does not fit even
  // the full lead, and the model is the part a single truncated line would cut off.
  const who = [accountAlias, model];
  const rows: [string, string][] = [
    ['Agents', lead.agentsLabel],
    ...(compact ? [] : [[lead.tokensLabel, lead.tokens != null ? formatAgentTokens(lead.tokens) : '—'] as [string, string]]),
    ['Elapsed', lead.elapsedMs != null ? formatElapsed(lead.elapsedMs) : '—'],
  ];
  return (
    <div
      role="group"
      aria-label={`Lead session, ${lead.statusLabel}: ${lead.scopeLine}. Agents ${lead.agentsLabel}.`}
      data-nav-id={navId}
      data-testid="lead-node"
      tabIndex={tabIndex}
      className="flex h-full w-full flex-col gap-2 overflow-hidden rounded-[10px] border border-border-soft bg-surface p-3 outline-none focus-visible:ring-2 focus-visible:ring-[var(--mux-focus)] light:border-border"
    >
      <div className="flex items-start gap-2">
        <ClaudeMark size={24} className="mt-0.5" />
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-[12.5px] font-semibold text-text">Lead session</span>
          {who.map((w, i) => (w ? <span key={i} className="truncate font-mono text-[10.5px] leading-[14px] text-text-4">{w}</span> : null))}
        </div>
      </div>
      <StatePill state={lead.live ? 'working' : 'done'} tone={lead.tone} label={lead.statusLabel} className="self-start" />
      {/* Each row on its own, values never wrapping ("11 so / far"): only a label that truly has no room ("Agents' tokens") truncates. */}
      <dl className={cn('flex flex-col text-[11px]', compact ? 'gap-0.5' : 'gap-1')}>
        {rows.map(([k, v]) => (
          <div key={k} className="flex min-w-0 items-baseline justify-between gap-2">
            <dt className="min-w-0 truncate text-text-3" title={k}>{k}</dt>
            <dd className="shrink-0 font-mono whitespace-nowrap text-text-2 tabular">{v}</dd>
          </div>
        ))}
      </dl>
      {density === 'full' && lead.summary && <p className="line-clamp-3 text-[11px] leading-snug text-text-3" title={lead.summary}>{lead.summary}</p>}
    </div>
  );
}
