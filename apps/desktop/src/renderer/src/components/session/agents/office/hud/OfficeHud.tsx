// The Night shift HUD (DESIGN §6.1 "Agents view styles"; night-shift overview.png), in the DOM over the canvas. The canvas is
// aria-hidden; this is the accessible, focusable surface of the Office view:
// - one tag per desk, a real <button> hanging over its monitor on a stem: monogram, name, state and a short honest meta (elapsed
//   while live, test counts only from the agent's own test summary, the duration once done). Arrow keys move between tags (roving
//   tabindex, seat order), Enter or Space opens the close-up; hovering or focusing one shows "Click to watch" and rings its screen;
// - "+N more agents" when a scope has more agents than desks: a popover listing them, each with "Open in Graph" — never a fake desk;
// - the phase strip: each phase's progress ("1 of 3 done so far"), its agents as badges (queued ones faded) and a done / known bar;
// - one sr-only sentence standing in for the picture.
// DOM only and positioned from props (hudStore's anchors), so it is tested in jsdom; tags are placed by tagPlacement.

import { ArrowRight, Users } from 'lucide-react';
import { Fragment, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MutableRefObject, type ReactNode } from 'react';
import { cn } from '../../../../../lib/cn';
import { Button } from '../../../../ui/Button';
import { Kbd } from '../../../../ui/Kbd';
import { Popover, PopoverContent, PopoverTrigger } from '../../../../ui/Popover';
import type { AgentNode, AgentsScope, PhaseColumn } from '@shared/agents/viewModel';
import { NodeMonogram, StateCountList, StateDot, agentStyle } from '../../graph/agentVisuals';
import { officeSummary, tagLabel, tagMeta } from '../officeModel';
import type { SeatAssignment } from '../officeSeats';
import { placeTags } from '../tagPlacement';
import type { DeskAnchor } from './hudStore';

/** Frosted glass over the dark stage: the HUD's one surface style. */
export const GLASS =
  'border border-[color-mix(in_srgb,var(--mux-text)_13%,transparent)] bg-[color-mix(in_srgb,var(--mux-bg)_72%,transparent)] shadow-popover backdrop-blur-md';

/** Under this stage width tags show only their monogram; the hovered or focused one opens up. */
export const NARROW_STAGE = 640;
/** The phase strip's band, for the camera's framing. */
export const STRIP_BAND = 96;
/** Badges shown per phase before "+N". */
const MAX_BADGES = 8;
const TAG_NAME_MAX = 22;

const TONE_TEXT: Record<AgentNode['tone'], string> = {
  active: 'text-primary-text',
  warning: 'text-warning-text',
  queued: 'text-text-3',
  success: 'text-success-text',
  error: 'text-error-text',
  muted: 'text-text-3',
};

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export interface OfficeHudProps {
  scope: AgentsScope;
  seats: SeatAssignment;
  anchors: Readonly<Record<string, DeskAnchor>>;
  width: number;
  height: number;
  now: number;
  /** The camera is moving: the tags fade out rather than trail their desks. */
  moving: boolean;
  hoverKey?: string;
  onHover(key: string | undefined): void;
  onOpen(key: string): void;
  onOpenInGraph(key: string): void;
  /** Tag buttons by node key: the close-up returns focus to the tag it was opened from. */
  tagRefs?: MutableRefObject<Map<string, HTMLButtonElement>>;
}

export function OfficeHud({ scope, seats, anchors, width, height, now, moving, hoverKey, onHover, onOpen, onOpenInGraph, tagRefs }: OfficeHudProps) {
  const ownRefs = useRef(new Map<string, HTMLButtonElement>());
  const refs = tagRefs ?? ownRefs;
  const [focusKey, setFocusKey] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const [moreOpen, setMoreOpen] = useState(false);
  const [sizes, setSizes] = useState<Record<string, { w: number; h: number }>>({});
  const narrow = width > 0 && width < NARROW_STAGE;
  const order = seats.order;
  const stop = focusKey && seats.seats.has(focusKey) ? focusKey : order[0];
  const lit = hoverKey ?? focused;

  // Pill sizes, measured after layout (a tag's width follows its text; its position does not change it).
  useLayoutEffect(() => {
    let changed = false;
    const next: Record<string, { w: number; h: number }> = {};
    for (const k of order) {
      const el = refs.current.get(k);
      if (!el) continue;
      const s = { w: el.offsetWidth, h: el.offsetHeight };
      next[k] = s;
      const was = sizes[k];
      if (!was || was.w !== s.w || was.h !== s.h) changed = true;
    }
    if (changed || Object.keys(sizes).length !== Object.keys(next).length) setSizes(next);
  });

  const placed = useMemo(
    () =>
      placeTags(
        order.flatMap((k) => {
          const a = anchors[k];
          if (!a?.visible) return [];
          const s = sizes[k] ?? { w: 120, h: 28 };
          return [{ key: k, x: a.x, y: a.y, depth: a.depth, width: s.w, height: s.h }];
        }),
        width || 1024,
      ),
    // Not the hovered tag: its "Click to watch" hint floats over its neighbours instead of re-placing them, so no tag ever moves
    // under the pointer on its way to another one.
    [order, anchors, sizes, width],
  );

  const focusTag = (k: string | undefined) => {
    if (!k) return;
    setFocusKey(k);
    refs.current.get(k)?.focus();
  };

  const onTagKey = (e: KeyboardEvent<HTMLButtonElement>, key: string) => {
    const i = order.indexOf(key);
    let to: string | undefined;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') to = order[Math.min(order.length - 1, i + 1)];
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') to = order[Math.max(0, i - 1)];
    else if (e.key === 'Home') to = order[0];
    else if (e.key === 'End') to = order.at(-1);
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpen(key);
      return;
    } else return;
    e.preventDefault();
    focusTag(to);
  };

  const ringQuad = lit ? anchors[lit] : undefined;
  const ringNode = lit ? scope.byKey[lit] : undefined;

  return (
    <>
      <p className="sr-only" data-testid="office-summary">{officeSummary(scope, seats.hidden.length)}</p>

      {ringQuad?.visible && ringNode && !moving && (
        <svg aria-hidden className="pointer-events-none absolute inset-0" width={width} height={height} data-testid="office-ring">
          <polygon
            points={ringQuad.quad.map(([x, y]) => `${x},${y}`).join(' ')}
            fill="none"
            stroke={ringNode.color}
            strokeWidth={2}
            strokeLinejoin="round"
            style={{ filter: `drop-shadow(0 0 6px ${ringNode.color}) drop-shadow(0 0 14px ${ringNode.color})` }}
          />
        </svg>
      )}

      <ul
        aria-label="Agents at their desks"
        className={cn('pointer-events-none absolute inset-0 m-0 list-none p-0 transition-opacity duration-150', moving && 'opacity-0')}
        data-testid="office-tags"
      >
        {order.map((key) => {
          const node = scope.byKey[key];
          if (!node) return null;
          const a = anchors[key];
          const p = placed.get(key);
          const meta = tagMeta(node, now);
          const hint = key === lit && !moving;
          // A narrow stage's tags are monograms. The hovered or focused one shows its label as a card drawn over it — decorative
          // (the button's aria-label already says it all) and transparent to the pointer, so it never takes a neighbour's click and
          // nothing is re-placed. It grows toward the middle, so a tag near the right edge is not cut off.
          const card = narrow && key === lit;
          const growLeft = card && !!a && a.x > width / 2;
          const label = (
            <>
              <span className="font-medium">{clip(node.name, TAG_NAME_MAX)}</span>
              <StateDot tone={node.tone} pulse />
              <span className={cn('text-[11.5px]', TONE_TEXT[node.tone])}>{node.stateLabel}</span>
              {meta.text && (
                <span className={cn('font-mono text-[10.5px] tabular', meta.failing ? 'text-error-text' : 'text-text-3')}>{meta.text}</span>
              )}
            </>
          );
          return (
            <li
              key={key}
              className={cn('absolute', key === lit && 'z-10')}
              // A tag without a projected anchor yet (the camera is on its way back from a close-up) stays in the focus order,
              // transparent, so focus can return to it; it shows once its desk is placed.
              style={{
                left: p?.left ?? 0,
                top: p?.top ?? 0,
                opacity: p && a ? undefined : 0,
              }}
              data-testid="office-tag"
              data-key={key}
            >
              {p && a && (
                <span aria-hidden className="pointer-events-none absolute" style={{ left: a.x - p.left, top: sizes[key]?.h ?? 28 }}>
                  <span className="absolute left-0 top-0 w-px -translate-x-1/2 bg-[color-mix(in_srgb,var(--mux-text)_28%,transparent)]" style={{ height: p.stem }} />
                  <span className="absolute size-[5px] -translate-x-1/2 -translate-y-1/2 rounded-full" style={{ top: p.stem, background: node.color }} />
                </span>
              )}
              {hint && (
                <span
                  aria-hidden
                  className={cn(
                    'pointer-events-none absolute bottom-full mb-1 flex items-center gap-1.5 rounded-[6px] bg-[color-mix(in_srgb,var(--mux-bg)_55%,transparent)] py-0.5 pr-1 pl-1.5 text-[11px] whitespace-nowrap text-text-2 backdrop-blur-sm',
                    growLeft ? 'right-0' : 'left-0',
                  )}
                >
                  Click to watch <Kbd className="h-4 min-w-4 px-1 text-[10px]">↵</Kbd>
                </span>
              )}
              <button
                ref={(el) => {
                  if (el) refs.current.set(key, el);
                  else refs.current.delete(key);
                }}
                type="button"
                tabIndex={key === stop ? 0 : -1}
                aria-label={tagLabel(node, now)}
                onClick={() => onOpen(key)}
                onKeyDown={(e) => onTagKey(e, key)}
                onFocus={() => {
                  setFocused(key);
                  setFocusKey(key);
                }}
                onBlur={() => setFocused((f) => (f === key ? undefined : f))}
                onMouseEnter={() => onHover(key)}
                onMouseLeave={() => onHover(undefined)}
                style={agentStyle(node.color)}
                className={cn(
                  GLASS,
                  p && a ? 'pointer-events-auto' : 'pointer-events-none',
                  'flex h-7 items-center gap-1.5 rounded-[8px] pl-1 text-[12px] whitespace-nowrap text-text outline-none',
                  narrow ? 'pr-1' : 'pr-2.5',
                  !moving && 'transition-colors',
                  key === lit && 'border-[var(--agent-c)]',
                  'focus-visible:ring-2 focus-visible:ring-[var(--mux-focus)]',
                  node.tone === 'queued' && 'border-dashed',
                )}
                data-state={node.state}
              >
                <NodeMonogram node={node} size={20} />
                {!narrow && label}
              </button>
              {card && (
                <span
                  aria-hidden
                  style={agentStyle(node.color)}
                  className={cn(
                    GLASS,
                    'pointer-events-none absolute top-0 flex h-7 items-center gap-1.5 rounded-[8px] border-[var(--agent-c)] pr-2.5 pl-1 text-[12px] whitespace-nowrap text-text',
                    growLeft ? 'right-0' : 'left-0',
                  )}
                  data-testid="office-tag-card"
                >
                  <NodeMonogram node={node} size={20} />
                  {label}
                </span>
              )}
            </li>
          );
        })}
      </ul>

      {seats.deskCount === 0 && (
        <div className={cn(GLASS, 'absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-[12px] px-4 py-3 text-[12.5px] text-text-2')} role="status">
          No agents have started in {scope.title} yet.
        </div>
      )}

      {seats.hidden.length > 0 && (
        <Popover open={moreOpen} onOpenChange={setMoreOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={cn(GLASS, 'absolute top-3 right-3 flex h-8 items-center gap-1.5 rounded-[8px] px-2.5 text-[12px] font-medium text-text-2 transition-colors hover:text-text', moving && 'opacity-0')}
              data-testid="office-more"
            >
              <Users size={13} aria-hidden />
              +{seats.hidden.length} more {seats.hidden.length === 1 ? 'agent' : 'agents'}
            </button>
          </PopoverTrigger>
          <PopoverContent width="md" align="end" className="mux-stage" aria-label="Agents without a desk">
            <div className="border-b border-border px-3.5 py-2.5 text-[11.5px] text-text-3">
              The office has {seats.deskCount} desks. These agents are shown in the Graph and the List.
            </div>
            <ul className="flex max-h-[320px] flex-col overflow-y-auto py-1" data-testid="office-more-list">
              {seats.hidden.map((n) => (
                <li key={n.key} className="flex items-center gap-2.5 px-3.5 py-1.5" style={agentStyle(n.color)}>
                  <NodeMonogram node={n} size={22} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] font-medium text-text">{n.name}</span>
                    <span className={cn('flex items-center gap-1.5 text-[11px]', TONE_TEXT[n.tone])}>
                      <StateDot tone={n.tone} />
                      {n.stateLabel}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setMoreOpen(false);
                      onOpenInGraph(n.key);
                    }}
                    aria-label={`Open ${n.name} in Graph`}
                  >
                    Open in Graph
                  </Button>
                </li>
              ))}
            </ul>
          </PopoverContent>
        </Popover>
      )}

      <PhaseStrip
        scope={scope}
        seats={seats}
        hidden={moving}
        onBadge={(n) => {
          if (seats.seats.has(n.key)) focusTag(n.key);
          else setMoreOpen(true);
        }}
      />
    </>
  );
}

function PhaseStrip({ scope, seats, hidden, onBadge }: { scope: AgentsScope; seats: SeatAssignment; hidden: boolean; onBadge(n: AgentNode): void }) {
  const phases = scope.kind === 'workflow' ? scope.columns : [];
  return (
    <nav
      aria-label={scope.kind === 'workflow' ? 'Workflow phases' : 'Agents'}
      className={cn(
        GLASS,
        'absolute bottom-3 left-1/2 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-stretch gap-3 overflow-x-auto rounded-[12px] px-3.5 py-2.5 transition-opacity duration-150',
        hidden && 'opacity-0',
      )}
      data-testid="office-phase-strip"
    >
      {scope.kind === 'agents' ? (
        <StripSegment
          // The same counts as the header bar, from the same function (stateCountItems), so the two never disagree. The one
          // segment of the agents scope widens to fit them rather than cut them off.
          wide
          heading={
            <span className="inline-flex items-baseline gap-2.5">
              <span className="text-text-2">Agents</span>
              <span className="inline-flex items-center gap-2.5 text-text-3 tabular" data-testid="office-strip-counts">
                <StateCountList counts={scope.counts} />
              </span>
            </span>
          }
          nodes={scope.nodes}
          known={scope.nodes.length}
          done={scope.counts.done}
          seats={seats}
          onBadge={onBadge}
        />
      ) : (
        phases.map((c, i) => (
          <Fragment key={c.key}>
            {i > 0 && <ArrowRight size={14} aria-hidden className="shrink-0 self-center text-text-4" />}
            <PhaseSegment column={c} scope={scope} seats={seats} onBadge={onBadge} />
          </Fragment>
        ))
      )}
    </nav>
  );
}

function PhaseSegment({ column, scope, seats, onBadge }: { column: PhaseColumn; scope: AgentsScope; seats: SeatAssignment; onBadge(n: AgentNode): void }) {
  const nodes = column.nodeKeys.map((k) => scope.byKey[k]!).filter(Boolean);
  const title = column.number ? `Phase ${Number(column.number)}` : 'Agents';
  return (
    <StripSegment
      label={`${title} ${column.title}, ${column.progressLabel}`}
      heading={
        <>
          {column.number && <span className="text-text-3">PHASE {Number(column.number)}&nbsp;&nbsp;</span>}
          <span className="font-semibold text-text">{column.title.toUpperCase()}</span>
        </>
      }
      aside={column.progressLabel}
      nodes={nodes}
      known={column.known}
      done={column.done}
      seats={seats}
      onBadge={onBadge}
    />
  );
}

function StripSegment({
  label, heading, aside, nodes, known, done, seats, onBadge, wide,
}: {
  label?: string;
  /** Grow past the phase width to fit the heading (the agents scope's one segment). */
  wide?: boolean;
  heading: ReactNode;
  aside?: string;
  nodes: readonly AgentNode[];
  known: number;
  done: number;
  seats: SeatAssignment;
  onBadge(n: AgentNode): void;
}) {
  const shown = nodes.slice(0, MAX_BADGES);
  const extra = nodes.length - shown.length;
  const pct = known > 0 ? (done / known) * 100 : 0;
  return (
    <section aria-label={label} className={cn('flex shrink-0 flex-col gap-1.5', wide ? 'w-max min-w-[244px]' : 'w-[244px]')} data-testid="office-phase">
      <div className="flex items-baseline justify-between gap-3 font-mono text-[10.5px] tracking-[0.04em] whitespace-nowrap">
        <span className="min-w-0 truncate">{heading}</span>
        {aside && <span className="shrink-0 font-sans text-[10.5px] tracking-normal text-text-3">{aside}</span>}
      </div>
      <div className="flex items-center gap-2.5">
        <span className="flex shrink-0 items-center gap-1">
          {shown.map((n) => (
            <button
              key={n.key}
              type="button"
              onClick={() => onBadge(n)}
              aria-label={`${n.name}, ${n.stateLabel}${seats.seats.has(n.key) ? '' : ', no desk'}`}
              className={cn('rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[var(--mux-focus)]', n.state === 'queued' && 'opacity-55')}
              data-testid="office-badge"
            >
              <NodeMonogram node={n} size={20} />
            </button>
          ))}
          {extra > 0 && <span className="pl-0.5 font-mono text-[10.5px] text-text-3">+{extra}</span>}
        </span>
        <span aria-hidden className="relative h-1 min-w-8 flex-1 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--mux-text)_12%,transparent)]">
          <span className="absolute inset-y-0 left-0 rounded-full bg-success" style={{ width: `${pct}%` }} />
        </span>
      </div>
    </section>
  );
}
