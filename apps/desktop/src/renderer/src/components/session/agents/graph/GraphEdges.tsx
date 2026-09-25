// The Graph's connectors (DESIGN §6.1 "Agents view styles"): lead → agent spawn edges and phase → phase sequence edges, as SVG
// Béziers under the cards. Decorative (aria-hidden): the columns' labels already say what depends on what. Colours come from the
// state — active primary 1.5 px, done success, waiting dashed text-4, failed error — and nothing moves along them.

import type { ConnectorState } from '@shared/agents/viewModel';
import type { EdgeLayout } from './graphLayout';

const STROKE: Record<ConnectorState, { color: string; width: number; dash?: string }> = {
  active: { color: 'var(--mux-primary)', width: 1.5 },
  done: { color: 'var(--mux-success)', width: 1 },
  waiting: { color: 'var(--mux-text-4)', width: 1, dash: '3 3' },
  failed: { color: 'var(--mux-error)', width: 1 },
};

export function GraphEdges({ edges, width, height }: { edges: readonly EdgeLayout[]; width: number; height: number }) {
  return (
    <svg aria-hidden className="pointer-events-none absolute top-0 left-0 overflow-visible" width={width} height={height} data-testid="graph-edges">
      {edges.map((e) => {
        const s = STROKE[e.state];
        return (
          <g key={e.key} data-edge={e.kind} data-state={e.state}>
            <path d={e.d} fill="none" stroke={s.color} strokeWidth={s.width} strokeDasharray={s.dash} strokeLinecap="round" opacity={e.state === 'waiting' ? 0.8 : 0.9} />
            <circle cx={e.to.x} cy={e.to.y} r={2.5} fill={s.color} />
            {e.mid && <SequenceBadge x={e.mid.x} y={e.mid.y} state={e.state} />}
          </g>
        );
      })}
    </svg>
  );
}

/** The badge at the middle of a phase → phase edge: a check once the earlier phase is done, a dot while the next one runs. */
function SequenceBadge({ x, y, state }: { x: number; y: number; state: ConnectorState }) {
  const s = STROKE[state];
  return (
    <g transform={`translate(${x} ${y})`}>
      <circle r={8} fill="var(--mux-bg)" stroke={s.color} strokeWidth={1} strokeDasharray={state === 'waiting' ? '2 2' : undefined} />
      {state === 'done' && <path d="M -3.2 0.2 L -0.9 2.5 L 3.4 -2.4" fill="none" stroke={s.color} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />}
      {state === 'active' && <circle r={2.6} fill={s.color} />}
      {state === 'failed' && <path d="M -2.6 -2.6 L 2.6 2.6 M 2.6 -2.6 L -2.6 2.6" stroke={s.color} strokeWidth={1.5} strokeLinecap="round" />}
    </g>
  );
}
