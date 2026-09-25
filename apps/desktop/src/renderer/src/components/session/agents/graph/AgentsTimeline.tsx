// The Graph's timeline strip (DESIGN §6.1 "Agents view styles"; graph-2d overview.png): one lane per agent, its queued wait dotted and
// its run as a bar in its identity colour, with spawn ◆, done ● and failure ▎ marks, and a primary "now" line while the scope runs.
// A test-failure mark comes only from the agent's own testSummary. There are no handoff marks: MuxCode has no handoff data.
// Positions are percentages of the scope's time span, so the strip never measures itself.

import { ChevronRight } from 'lucide-react';
import { formatElapsed, plural } from '@shared/format';
import { cn } from '../../../../lib/cn';
import { AccountMonogram } from '../../../ui/Account';
import { formatMSS, type AgentsScope, type TimelineLane } from '@shared/agents/viewModel';
import { agentStyle } from './agentVisuals';

export interface AgentsTimelineProps {
  scope: AgentsScope;
  /** timelineHeight() when open; the strip collapses to a 28 px "Timeline ▸" row in rail mode or on a short tab. */
  height: number;
  collapsed: boolean;
  onToggle(): void;
}

const LANE_H = 16;
/** The header row, the lanes' top + bottom padding and the time axis under them. */
const CHROME_H = 24 + 4 + 18;

/**
 * The open strip's height: whole lanes only (up to four on a wide tab, three on a narrower one; the rest scroll), so no lane is
 * ever half hidden under the axis, and a scope with two agents does not keep a four-lane strip. Every lane more is 16 px the
 * graph above loses, so the strip stays short.
 */
export function timelineHeight(lanes: number, wide: boolean): number {
  return CHROME_H + LANE_H * Math.max(1, Math.min(lanes, wide ? 4 : 3));
}

export function AgentsTimeline({ scope, height, collapsed, onToggle }: AgentsTimelineProps) {
  const t = scope.timeline;
  const span = Math.max(1, t.t1 - t.t0);
  const pct = (at: number) => `${Math.min(100, Math.max(0, ((at - t.t0) / span) * 100))}%`;
  const elapsed = formatElapsed(span);
  const summary = `${elapsed} elapsed · ${plural(scope.nodes.length, 'agent')}${scope.live ? ' so far' : ''}`;

  if (collapsed) {
    return (
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={false}
        className="flex h-7 w-full shrink-0 items-center gap-1.5 border-t border-border px-4 text-left text-[10.5px] font-semibold tracking-[0.06em] text-text-3 uppercase hover:text-text-2"
        data-testid="timeline-collapsed"
      >
        Timeline
        <ChevronRight size={12} aria-hidden />
        <span className="ml-auto font-mono text-[10.5px] font-normal tracking-normal normal-case text-text-4">{summary}</span>
      </button>
    );
  }

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => ({ f, label: f === 1 && t.live ? 'now' : formatMSS(span * f) }));

  return (
    <section aria-label="Timeline" className="flex shrink-0 flex-col border-t border-border bg-bg" style={{ height }} data-testid="agents-timeline">
      <header className="flex h-6 shrink-0 items-center gap-3 px-4 text-[10.5px]">
        <button type="button" onClick={onToggle} aria-expanded className="font-semibold tracking-[0.06em] text-text-3 uppercase hover:text-text-2">
          Timeline
        </button>
        <span aria-hidden className="flex items-center gap-2.5 text-text-4">
          <span className="flex items-center gap-1"><span className="size-1.5 rotate-45 bg-text-3" /> spawned</span>
          <span className="flex items-center gap-1"><span className="size-1.5 rounded-full bg-success" /> done</span>
          <span className="flex items-center gap-1"><span className="h-2.5 w-0.5 bg-error" /> failed</span>
          <span className="flex items-center gap-1 text-error-text"><span className="h-2.5 w-0.5 bg-error" /> test failure</span>
        </span>
        <span className="ml-auto font-mono text-text-3 tabular">{summary}</span>
      </header>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ul className="relative flex flex-col py-0.5" aria-label="Agents over time">
            {t.lanes.map((lane) => (
              <Lane key={lane.key} lane={lane} pct={pct} />
            ))}
          </ul>
        </div>
        <div aria-hidden className="flex h-[18px] shrink-0 items-center pr-4 pl-[176px] font-mono text-[9.5px] text-text-4 tabular">
          <span className="relative h-full flex-1">
            {ticks.map((tk) => (
              <span
                key={tk.f}
                // The first and last labels sit inside the axis instead of hanging half past its ends.
                className={cn('absolute top-0.5', tk.f === 0 ? '' : tk.f === 1 ? '-translate-x-full' : '-translate-x-1/2')}
                style={{ left: `${tk.f * 100}%` }}
              >
                {tk.label}
              </span>
            ))}
          </span>
        </div>
        {t.live && (
          <span aria-hidden className="pointer-events-none absolute top-0 bottom-[18px] w-px bg-primary" style={{ right: 16 }} data-testid="timeline-now" />
        )}
      </div>
    </section>
  );
}

function Lane({ lane, pct }: { lane: TimelineLane; pct(at: number): string }) {
  const between = (a: number, b: number) => ({ left: pct(a), width: `calc(${pct(b)} - ${pct(a)})` });
  const text = [lane.name, lane.attempt ? `retry ${lane.attempt}` : ''].filter(Boolean).join(', ');
  return (
    <li className="flex items-center pr-4 pl-4" style={{ height: LANE_H, ...agentStyle(lane.color) }} aria-label={text} data-testid="timeline-lane">
      <span className="flex w-[160px] shrink-0 items-center gap-1.5 pr-2">
        <AccountMonogram monogram={lane.monogram} color={lane.color} size={16} shape="circle" decorative />
        <span className="min-w-0 truncate text-[10.5px] text-text-2">{lane.name}</span>
        {lane.attempt && <span className="shrink-0 text-[9.5px] text-warning-text">retry {lane.attempt}</span>}
      </span>
      <span aria-hidden className="relative h-full flex-1">
        {lane.queued && (
          <span className="absolute top-1/2 h-0 -translate-y-1/2 border-t border-dotted border-[color-mix(in_srgb,var(--agent-c)_70%,transparent)]" style={between(lane.queued[0], lane.queued[1])} />
        )}
        {lane.run && (
          <span className="absolute top-1/2 h-1 -translate-y-1/2 rounded-full bg-[color-mix(in_srgb,var(--agent-c)_70%,transparent)]" style={between(lane.run[0], lane.run[1])} />
        )}
        {lane.marks.map((m, i) => (
          <span
            key={i}
            className={cn(
              'absolute top-1/2 -translate-x-1/2 -translate-y-1/2',
              m.kind === 'spawn' && 'size-1.5 rotate-45 bg-[var(--agent-c)]',
              m.kind === 'done' && 'size-2 rounded-full bg-success',
              (m.kind === 'fail' || m.kind === 'test-fail') && 'h-2.5 w-0.5 bg-error',
            )}
            style={{ left: pct(m.at) }}
            data-mark={m.kind}
          />
        ))}
      </span>
    </li>
  );
}
