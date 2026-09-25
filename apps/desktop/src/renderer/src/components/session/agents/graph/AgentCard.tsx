// One agent in the Graph (DESIGN §6.1 "Agents view styles", Live graph; graph-2d overview.png). Full cards (280 × 236) carry a live
// mini monitor; standard cards (248 × 168) a shorter, four-row one; rows (compact 220 × 64, standard 248 × 52) the name and the
// activity line, plus a three-bar thumb while the agent is at work. Queued and starting agents are ghost cards (dashed, 55 %), a
// failed one is tinted error, stopped / ended / unfinished ones are muted. Each is one <button> in a list item: Enter or a click
// opens the big monitor panel. The monitor is decorative (aria-hidden); the button's label says the state and the activity line.

import { memo, useId } from 'react';
import { formatElapsed } from '@shared/format';
import { cn } from '../../../../lib/cn';
import { agoText, lineText, type AgentNode, type ScreenModel } from '@shared/agents/viewModel';
import { MonitorScreen } from '../monitor/MonitorScreen';
import { ActivityLineView, NodeMonogram, StateDot, StatePill, agentStyle, footerParts, nodeMetaParts } from './agentVisuals';

export interface AgentCardProps {
  node: AgentNode;
  now: number;
  navId: string;
  tabIndex: number;
  selected?: boolean;
  onOpen(key: string): void;
}

const ghost = (n: AgentNode) => n.state === 'queued' || n.state === 'starting';
const halted = (n: AgentNode) => n.state === 'unfinished' || n.state === 'stopped' || n.state === 'ended';

function frameClass(node: AgentNode, selected: boolean | undefined): string {
  return cn(
    'group/card relative flex h-full w-full flex-col rounded-[10px] border text-left outline-none transition-colors duration-150',
    'focus-visible:ring-2 focus-visible:ring-[var(--mux-focus)]',
    ghost(node)
      ? 'border-dashed border-[color-mix(in_srgb,var(--agent-c)_55%,transparent)] bg-[color-mix(in_srgb,var(--mux-surface)_70%,transparent)]'
      : node.state === 'failed'
        ? 'border-[color-mix(in_srgb,var(--mux-error)_45%,var(--mux-border-soft))] bg-surface'
        : node.tone === 'active'
          ? 'border-[color-mix(in_srgb,var(--mux-primary)_40%,var(--mux-border-soft))] bg-surface hover:border-[color-mix(in_srgb,var(--mux-primary)_60%,var(--mux-border-soft))]'
          : 'border-border-soft bg-surface hover:border-border light:border-border',
    selected && 'ring-2 ring-[color-mix(in_srgb,var(--mux-primary)_70%,transparent)]',
  );
}

/** The mini monitor's right-hand bar label: LIVE while a call or a thought is in progress; the prose's age when that is all we have. */
function barRight(node: AgentNode, now: number) {
  if (node.screen.kind === 'prose' && node.screen.updatedAt != null) {
    return <span className="shrink-0 text-[9.5px] text-text-4">updated {agoText(node.screen.updatedAt, now)}</span>;
  }
  if (node.live && (node.activity?.state === 'tool' || node.activity?.state === 'thinking')) {
    return (
      <span className="flex shrink-0 items-center gap-1 text-[9.5px] font-semibold tracking-[0.04em] text-primary-text">
        <span aria-hidden className="mux-live-pulse size-1.5 rounded-full bg-primary" />
        LIVE
      </span>
    );
  }
  return null;
}

function AgentCardFull({ node, now, navId, tabIndex, selected, onOpen }: AgentCardProps) {
  return <MonitorCard node={node} now={now} navId={navId} tabIndex={tabIndex} selected={selected} onOpen={onOpen} size="full" />;
}

function AgentCardStandard({ node, now, navId, tabIndex, selected, onOpen }: AgentCardProps) {
  return <MonitorCard node={node} now={now} navId={navId} tabIndex={tabIndex} selected={selected} onOpen={onOpen} size="standard" />;
}

/**
 * A card with a monitor. `standard` is the full card tightened for ordinary window sizes: a 28 px header, a four-row monitor
 * (82 px) and a 12 px footer, so three agents at work fit a column on a 1000 px tall window without zooming out past 85 %.
 */
function MonitorCard({ node, now, navId, tabIndex, selected, onOpen, size }: AgentCardProps & { size: 'full' | 'standard' }) {
  const metaId = useId();
  const meta = nodeMetaParts(node).join(' · ');
  const elapsed = node.counters.elapsedMs != null ? formatElapsed(node.counters.elapsedMs) : undefined;
  const foot = footerParts(node, elapsed);
  const std = size === 'standard';
  return (
    <button
      type="button"
      data-nav-id={navId}
      data-node-key={node.key}
      data-state={node.state}
      data-testid="agent-card"
      tabIndex={tabIndex}
      aria-label={`${node.name}, ${node.stateLabel}, ${lineText(node.line)}`}
      aria-describedby={meta ? metaId : undefined}
      onClick={() => onOpen(node.key)}
      className={frameClass(node, selected)}
      style={agentStyle(node.color)}
    >
      <span
        className={cn(
          'flex h-full w-full flex-col',
          std ? 'px-2.5 pt-2 pb-2' : 'gap-2 p-2.5',
          ghost(node) && 'opacity-[0.55]',
          halted(node) && 'opacity-70',
        )}
      >
        <span className={cn('flex shrink-0 items-center', std ? 'h-7 gap-2' : 'h-[30px] gap-2.5')}>
          <NodeMonogram node={node} size={std ? 24 : 28} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className={cn('truncate leading-tight font-semibold text-text', std ? 'text-[12.5px]' : 'text-[13px]')} title={node.name}>{node.name}</span>
            {meta && <span id={metaId} className={cn('truncate font-mono text-text-4', std ? 'text-[10px]' : 'text-[10.5px]')}>{meta}</span>}
          </span>
          <StatePill state={node.state} tone={node.tone} label={node.stateLabel} />
        </span>
        <span aria-hidden className={cn('block shrink-0 overflow-hidden rounded-[7px] border border-border-soft', std ? 'mt-1.5 h-[82px]' : 'h-[128px]')}>
          <MonitorScreen
            screen={node.screen}
            size="mini"
            rows={std ? 4 : undefined}
            now={now}
            barRight={barRight(node, now)}
            className={cn('h-full', ghost(node) && 'mux-ghost-breathe')}
          />
        </span>
        <ActivityLineView line={node.line} className={cn('shrink-0', std ? 'mt-1.5 h-4' : 'h-[18px]')} />
        <span className={cn('flex shrink-0 items-center justify-between gap-2 font-mono text-text-3 tabular', std ? 'mt-0.5 h-3 text-[10px]' : 'h-[14px] text-[10.5px]')}>
          <span className="truncate">{foot.left ?? ''}</span>
          <span className="shrink-0">{foot.right}</span>
        </span>
      </span>
    </button>
  );
}

/**
 * Three coloured bars that hint at the screen's kind (a diff, a command, a read…): the compact card's 34 × 24 thumb. A diff uses the
 * solid error / success tones: the diff row washes (bg-diff-*) are made to sit behind text and all but vanish as 3 px bars.
 */
function Thumb({ screen }: { screen: ScreenModel }) {
  const bars: string[] =
    screen.kind === 'edit' ? ['bg-error', 'bg-success', 'bg-success']
      : screen.kind === 'bash' ? ['bg-text-3', screen.test && screen.test.failed > 0 ? 'bg-error' : 'bg-text-4', screen.test ? (screen.test.failed > 0 ? 'bg-error' : 'bg-success') : 'bg-text-4']
        : screen.kind === 'failed' ? ['bg-error', 'bg-text-4', 'bg-text-4']
          : screen.kind === 'done' ? ['bg-success', 'bg-success', 'bg-text-4']
            : ['bg-text-4', 'bg-text-4', 'bg-text-4'];
  const widths = ['w-[70%]', 'w-[88%]', 'w-[54%]'];
  return (
    <span aria-hidden className="flex h-6 w-[34px] shrink-0 flex-col justify-center gap-[3px] rounded-[5px] border border-border-soft bg-terminal px-1">
      {bars.map((b, i) => (
        <span key={i} className={cn('h-[3px] rounded-full opacity-80', b, widths[i])} />
      ))}
    </span>
  );
}

function AgentCardCompact({ node, navId, tabIndex, selected, onOpen }: AgentCardProps) {
  const metaId = useId();
  const meta = nodeMetaParts(node).join(' · ');
  // The thumb hints at what a working agent's screen shows (a diff, a command); a waiting or finished row gives its room to the name.
  const thumb = node.live && node.state !== 'starting';
  return (
    <button
      type="button"
      data-nav-id={navId}
      data-node-key={node.key}
      data-state={node.state}
      data-testid="agent-card"
      tabIndex={tabIndex}
      aria-label={`${node.name}, ${node.stateLabel}, ${lineText(node.line)}`}
      aria-describedby={meta ? metaId : undefined}
      onClick={() => onOpen(node.key)}
      className={frameClass(node, selected)}
      style={agentStyle(node.color)}
    >
      <span className={cn('flex h-full w-full items-center gap-2.5 px-2.5', ghost(node) && 'opacity-[0.55]', halted(node) && 'opacity-70')}>
        <NodeMonogram node={node} size={24} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-[12.5px] leading-tight font-semibold text-text" title={node.name}>{node.name}</span>
          <span className="truncate text-[11px] text-text-3">{lineText(node.line)}</span>
          {meta && <span id={metaId} className="sr-only">{meta}</span>}
        </span>
        <StateDot tone={node.tone} pulse />
        {thumb && <Thumb screen={node.screen} />}
      </span>
    </button>
  );
}

const ticks = (n: AgentNode) => n.live || n.state === 'queued';

const sameCard = (a: AgentCardProps, b: AgentCardProps) =>
  a.node.rev === b.node.rev &&
  a.node.key === b.node.key &&
  Math.floor((a.node.counters.elapsedMs ?? 0) / 1000) === Math.floor((b.node.counters.elapsedMs ?? 0) / 1000) &&
  // The mini monitor's clocks ("for 0:42", "updated 8s ago", "running 0:12") tick with `now`, but only on a live or queued card.
  (!ticks(b.node) || Math.floor(a.now / 1000) === Math.floor(b.now / 1000)) &&
  a.navId === b.navId && a.tabIndex === b.tabIndex && a.selected === b.selected && a.onOpen === b.onOpen;

export const AgentCard = memo(AgentCardFull, sameCard);
export const StandardAgentCard = memo(AgentCardStandard, sameCard);
export const CompactAgentCard = memo(AgentCardCompact, sameCard);
