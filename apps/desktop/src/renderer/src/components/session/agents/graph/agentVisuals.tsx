// Small shared pieces of the Agents views' look (DESIGN §6.1 "Agents view styles"): the state pill, the state dot, the activity line,
// the agent monogram. Live work is `primary`, as in the List and DESIGN §6.1; an agent's identity colour arrives as the
// `--agent-c` custom property on its card, so nothing here hard-codes a hex.

import {
  Ban, Bot, Brain, CircleCheck, CircleDashed, CirclePause, CircleX, FileText, Globe, PenLine, Search, SquareTerminal, Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { CSSProperties } from 'react';
import { cn } from '../../../../lib/cn';
import { AccountMonogram, type MonogramSize } from '../../../ui/Account';
import {
  formatAgentTokens, shownAgentType, stateCountItems, type ActivityLine, type AgentNode, type LineIcon, type NodeState, type NodeTone,
  type StateCountItem, type StateCounts,
} from '@shared/agents/viewModel';

export const LINE_ICON: Record<LineIcon, LucideIcon> = {
  edit: PenLine,
  bash: SquareTerminal,
  read: FileText,
  search: Search,
  web: Globe,
  agent: Bot,
  other: Wrench,
  think: Brain,
  queued: CircleDashed,
  done: CircleCheck,
  fail: CircleX,
  halt: Ban,
  quiet: CirclePause,
};

/** The pill for each tone: active is primary with a pulsing dot, queued is dashed, muted is surface-3. */
const PILL: Record<NodeTone, string> = {
  active: 'bg-primary-soft text-primary-text',
  warning: 'bg-warning-soft text-warning-text',
  queued: 'border border-dashed border-border-strong text-text-3',
  success: 'bg-success-soft text-success-text',
  error: 'bg-error-soft text-error-text',
  muted: 'bg-surface-3 text-text-3',
};

const DOT: Record<NodeTone, string> = {
  active: 'bg-primary',
  warning: 'bg-warning',
  queued: 'border border-dashed border-text-3 bg-transparent',
  success: 'bg-success',
  error: 'bg-error',
  muted: 'bg-text-4',
};

export function StatePill({ state, tone, label, className }: { state: NodeState; tone: NodeTone; label: string; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-5 shrink-0 items-center gap-1.5 rounded-chip px-1.5 text-[10.5px] font-semibold whitespace-nowrap',
        state === 'cached' ? 'bg-surface-3 text-success-text' : PILL[tone],
        className,
      )}
      data-state={state}
    >
      {tone === 'active' && <span aria-hidden className="mux-live-pulse size-1.5 rounded-full bg-primary" />}
      {label}
    </span>
  );
}

/** A glyph or a count in its tone's text colour. */
const TONE_TEXT: Record<NodeTone, string> = {
  active: 'text-primary-text',
  warning: 'text-warning-text',
  queued: 'text-text-3',
  success: 'text-success-text',
  error: 'text-error-text',
  muted: 'text-text-3',
};

/**
 * A scope's state counts ("● 2 working  ✓ 3 done  ✗ 1 failed"), from stateCountItems: the Agents header bar and the Office phase
 * strip both draw them with this, so they always say the same thing. `keep` narrows them (the header under 880 px).
 */
export function StateCountList({ counts, keep }: { counts: StateCounts; keep?: (item: StateCountItem) => boolean }) {
  return (
    <>
      {stateCountItems(counts)
        .filter((i) => !keep || keep(i))
        .map((i) => (
          <span key={i.key} className="inline-flex items-center gap-1" data-count={i.key}>
            <span aria-hidden className={TONE_TEXT[i.tone]}>{i.glyph}</span>
            {i.n} {i.label}
          </span>
        ))}
    </>
  );
}

export function StateDot({ tone, className, pulse }: { tone: NodeTone; className?: string; pulse?: boolean }) {
  return <span aria-hidden className={cn('inline-block size-[7px] shrink-0 rounded-full', DOT[tone], pulse && tone === 'active' && 'mux-live-pulse', className)} />;
}

/** The node's monogram as a CIRCLE in its identity colour: an agent must never read as an account (accounts are square). */
export function NodeMonogram({ node, size, className }: { node: Pick<AgentNode, 'monogram' | 'color' | 'state'>; size: MonogramSize; className?: string }) {
  const done = node.state === 'done' || node.state === 'cached';
  return (
    <span className={cn('relative inline-flex shrink-0', className)}>
      <AccountMonogram monogram={node.monogram} color={node.color} size={size} shape="circle" variant="outline" decorative />
      {done && size >= 24 && (
        <span aria-hidden className="absolute -right-1 -bottom-1 flex size-3.5 items-center justify-center rounded-full bg-surface text-success">
          <CircleCheck size={12} strokeWidth={2.5} />
        </span>
      )}
    </span>
  );
}

/**
 * "Explore · sonnet · high effort · worktree · retry 2": the mono meta under a card's name (the generic workflow-subagent type is hidden;
 * an effort only when the Agent call asked for one).
 */
export function nodeMetaParts(node: AgentNode): string[] {
  const parts: string[] = [];
  const type = shownAgentType(node.agentType);
  if (type) parts.push(type);
  if (node.model) parts.push(node.model);
  if (node.effort) parts.push(`${node.effort} effort`);
  if (node.isolation === 'worktree') parts.push('worktree');
  if (node.attempt != null && node.attempt > 1) parts.push(`retry ${node.attempt}`);
  return parts;
}

/** The activity line: icon in the agent colour, verb, mono target, and on the right +a −d, test counts or a short text. */
export function ActivityLineView({ line, className, size = 'md' }: { line: ActivityLine; className?: string; size?: 'sm' | 'md' }) {
  const Icon = LINE_ICON[line.icon];
  const m = line.meta;
  return (
    <span className={cn('flex min-w-0 items-center gap-1.5', size === 'md' ? 'text-[12px]' : 'text-[11px]', className)}>
      <Icon size={size === 'md' ? 13 : 12} strokeWidth={2} aria-hidden className="shrink-0 text-[var(--agent-c,var(--mux-text-3))]" />
      <span className={cn('min-w-0 truncate', size === 'md' ? 'font-medium text-text-2' : 'text-text-3')}>
        {line.verb}
        {line.target && <span className="ml-1 font-mono text-[0.92em] font-normal text-text-3">{line.target}</span>}
      </span>
      {m && (
        <span className="ml-auto shrink-0 pl-1.5 font-mono text-[10.5px] text-text-3 tabular">
          {m.kind === 'diff' ? (
            <>
              <span className="text-success-text">+{m.add}</span> <span className="text-error-text">−{m.del}</span>
            </>
          ) : m.kind === 'test' ? (
            <>
              <span className="text-success-text">{m.passed} passed</span>
              {m.failed > 0 && <span className="text-error-text">, {m.failed} failed</span>}
              {m.skipped ? <span>, {m.skipped} skipped</span> : null}
            </>
          ) : (
            m.text
          )}
        </span>
      )}
    </span>
  );
}

/** "12 tool calls" / "2m 14s · 18.4k tok": the card footer pieces. */
export function footerParts(node: AgentNode, elapsed: string | undefined): { left?: string; right: string } {
  const c = node.counters;
  const left = c.toolCalls != null ? `${c.toolCalls} tool ${c.toolCalls === 1 ? 'call' : 'calls'}` : undefined;
  const right = [elapsed, c.tokens != null ? `${formatAgentTokens(c.tokens)} tok` : undefined].filter(Boolean).join(' · ');
  return { left, right };
}

/** The inline style that carries an agent's identity colour to its card (`--agent-c`). */
export function agentStyle(color: string, extra?: CSSProperties): CSSProperties {
  return { ['--agent-c' as string]: color, ...extra };
}
