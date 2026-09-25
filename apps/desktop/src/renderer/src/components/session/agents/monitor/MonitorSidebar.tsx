// The side column of the big monitor panel (DESIGN §6.1 "Agents view styles"; graph-2d closeup.png): NOW, ACTIVITY, TESTS, DETAILS.
// Only what MuxCode knows: the call on screen (or the CLI's prose and its age), the agent's recent calls from its own transcript, a
// test run only when the agent's output carried a runner's summary, and the task's own facts. The sample's Steps, Files, "Next:
// Review" card and context meter are not here — there is no data for them.

import { CircleCheck, CircleX, Ban } from 'lucide-react';
import type { ReactNode } from 'react';
import { formatClock, formatElapsed } from '@shared/format';
import type { AgentToolStatus } from '@shared/transcript/agentActivity';
import { cn } from '../../../../lib/cn';
import { Chip } from '../../../ui/Chip';
import { Spinner } from '../../../ui/Spinner';
import { agoText, formatAgentTokens, shownAgentType, testText, type AgentNode } from '@shared/agents/viewModel';

export interface MonitorSidebarProps {
  node: AgentNode;
  now: number;
  /** Stacked under the monitor (a narrow panel) instead of a 290 px side column. */
  stacked?: boolean;
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <h3 className="flex items-center justify-between text-[10.5px] font-semibold tracking-[0.06em] text-text-3 uppercase">
        {title}
        {aside && <span className="font-mono text-[10.5px] font-normal tracking-normal normal-case text-text-4">{aside}</span>}
      </h3>
      {children}
    </section>
  );
}

function StatusIcon({ status }: { status: AgentToolStatus }) {
  if (status === 'running') return <Spinner size={12} className="text-primary" />;
  if (status === 'ok') return <CircleCheck size={12} aria-label="done" className="text-success" />;
  if (status === 'denied') return <Ban size={12} aria-label="denied" className="text-warning" />;
  return <CircleX size={12} aria-label="failed" className="text-error" />;
}

export function MonitorSidebar({ node, now, stacked }: MonitorSidebarProps) {
  const act = node.activity;
  const current = act?.current;
  const recent = [...(act?.recent ?? [])].reverse();
  const test = node.test;
  const details: [string, ReactNode][] = [];
  const type = shownAgentType(node.agentType);
  if (type) details.push(['Type', type]);
  if (node.model) details.push(['Model', node.model]);
  if (node.phaseTitle) details.push(['Phase', node.phaseTitle]);
  if (node.attempt != null && node.attempt > 1) details.push(['Attempt', String(node.attempt)]);
  if (node.branch) details.push(['Worktree', <Chip key="b" kind="branch" shape="rounded">{node.branch}</Chip>]);
  if (node.timing.startedAt != null) details.push(['Started', formatClock(node.timing.startedAt)]);
  if (node.counters.elapsedMs != null) details.push(['Elapsed', formatElapsed(node.counters.elapsedMs)]);
  if (node.counters.tokens != null) details.push(['Tokens', formatAgentTokens(node.counters.tokens)]);

  return (
    <aside
      className={cn('flex min-h-0 flex-col gap-5 overflow-y-auto p-4', stacked ? 'border-t border-border' : 'w-[290px] shrink-0 border-l border-border')}
      aria-label="Agent activity"
      data-testid="monitor-sidebar"
    >
      <Section title="Now">
        <div className="rounded-card border border-border-soft bg-surface p-3 text-[12px] light:border-border">
          {current && node.live ? (
            <div className="flex items-start gap-2">
              <span className="mt-0.5 shrink-0"><StatusIcon status={current.status} /></span>
              <span className="min-w-0 font-mono text-[11.5px] break-words text-text-2">{current.text}</span>
            </div>
          ) : node.screen.kind === 'prose' ? (
            <div className="flex flex-col gap-1">
              <span className="text-text-2">{node.screen.text}</span>
              {node.screen.updatedAt != null && <span className="text-[11px] text-text-4">{agoText(node.screen.updatedAt, now)}</span>}
            </div>
          ) : (
            <span className="text-text-2">{node.stateLabel}</span>
          )}
        </div>
      </Section>

      <Section title="Activity" aside={node.counters.toolCalls != null ? `${node.counters.toolCalls} tool ${node.counters.toolCalls === 1 ? 'call' : 'calls'}` : undefined}>
        {recent.length === 0 ? (
          <p className="text-[11.5px] text-text-4">{act ? 'No tool calls yet.' : 'No transcript seen for this agent yet.'}</p>
        ) : (
          <ul className="flex flex-col gap-1.5" data-testid="monitor-recent">
            {recent.map((c) => (
              <li key={c.toolUseId} className="flex min-w-0 items-center gap-2 text-[11.5px]">
                <span className="shrink-0"><StatusIcon status={c.status} /></span>
                <span className="shrink-0 font-medium text-text-2">{c.tool}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-text-3" title={c.target}>{c.target}</span>
                <span className="shrink-0 font-mono text-[10px] text-text-4 tabular">{agoText(c.endedAt ?? c.at, now)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {test && (
        <Section title="Tests" aside={agoText(test.at, now)}>
          <div className="flex flex-col gap-1.5" data-testid="monitor-tests">
            <span className="text-[12px] text-text-2">
              <span className="font-mono text-[11px] text-text-3">{test.framework}</span> · {testText(test)}
            </span>
            <span aria-hidden className="flex h-1 overflow-hidden rounded-full bg-surface-3">
              {(['passed', 'failed', 'skipped'] as const).map((k) => {
                const n = test[k] ?? 0;
                const total = test.passed + test.failed + (test.skipped ?? 0);
                if (!n || !total) return null;
                return <span key={k} className={k === 'passed' ? 'bg-success' : k === 'failed' ? 'bg-error' : 'bg-text-4'} style={{ width: `${(n / total) * 100}%` }} />;
              })}
            </span>
          </div>
        </Section>
      )}

      {details.length > 0 && (
        <Section title="Details">
          <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-1.5 text-[11.5px]">
            {details.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-text-3">{k}</dt>
                <dd className="min-w-0 truncate text-right font-mono text-[11px] text-text-2">{v}</dd>
              </div>
            ))}
          </dl>
        </Section>
      )}
    </aside>
  );
}
