// The Agents tab's Graph view — the default (DESIGN §6.1 "Agents view styles", Live graph; graph-2d overview.png and closeup.png).
// DOM + SVG over the shared view model: the lead, one column per workflow phase (standalone sub-agents: one "Agents" column), cards
// with live mini monitors, lead → agent and phase → phase connectors, a timeline strip, zoom / Fit, and the big monitor panel with
// the rail of cards beside it when a card is opened.
//
// Layout is pure (graphLayout) from the measured size: a rail under 640 px, else full, standard or compact by the Fit scale. Pan and zoom are
// a transform on one world div; Fit re-applies on first layout, resize and density change until the user pans or zooms. Under
// reduced motion nothing eases (useMotionBudget). No hard-coded colours: every tint is a --mux-* token or the agent's --agent-c.

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { cn } from '../../../../lib/cn';
import type { AgentsScope, NodeTone } from '../agentsViewModel';
import { AgentMonitorPanel } from '../monitor/AgentMonitorPanel';
import { useElementSize } from '../useElementSize';
import { useEscapeToClose } from '../useEscapeToClose';
import type { MotionBudget } from '../useMotionBudget';
import { StateDot } from './agentVisuals';
import { AgentsTimeline, timelineHeight } from './AgentsTimeline';
import { GraphEdges } from './GraphEdges';
import { GraphRail } from './GraphRail';
import { clampZoom, fitZoom, itemId, layoutGraph, navItems, RAIL_BELOW, ZOOM_MAX, ZOOM_MIN, type GraphLayout, type NavItem } from './graphLayout';
import { LeadNode } from './LeadNode';
import { PhaseColumn } from './PhaseColumn';
import { useGraphKeyboard, type GraphKeyboard } from './useGraphKeyboard';
import { ZoomControls } from './ZoomControls';

export interface AgentsGraphProps {
  conversationId: string;
  scope: AgentsScope;
  now: number;
  motion: MotionBudget;
  openKey?: string;
  onOpen(key: string | undefined): void;
  onStopAgent(taskId: string): Promise<void>;
  accountAlias?: string;
  model?: string;
}

/** Before the first measurement (and in jsdom without a ResizeObserver stub) the graph lays out for a mid-size main column. */
const FALLBACK = { width: 1024, height: 720 };
/** Beside the monitor panel the rail is 256 px wide, and hidden under this tab width. */
const PANEL_RAIL_MIN = 900;
const PANEL_RAIL_W = 256;
const ZOOM_STEP = 1.2;

export function AgentsGraph({ conversationId, scope, now, motion, openKey, onOpen, onStopAgent, accountAlias, model }: AgentsGraphProps) {
  const [rootRef, measured] = useElementSize<HTMLDivElement>();
  const width = measured.width || FALLBACK.width;
  const height = measured.height || FALLBACK.height;
  const [doneOpen, setDoneOpen] = useState<Record<string, boolean>>({});
  const [queuedOpen, setQueuedOpen] = useState<string[]>([]);
  const [timelineOpen, setTimelineOpen] = useState<boolean>();

  // Folding choices belong to one scope.
  useEffect(() => {
    setDoneOpen({});
    setQueuedOpen([]);
  }, [scope.key]);

  const rail = width < RAIL_BELOW;
  const timelineCollapsed = timelineOpen === undefined ? rail || height < 560 : !timelineOpen;
  const timelineH = timelineCollapsed ? 28 : timelineHeight(scope.timeline.lanes.length, width >= 1100);
  const canvasH = Math.max(120, height - timelineH);

  const layout = useMemo(
    () => layoutGraph({ scope, width, height: canvasH, doneOpen, queuedOpen }),
    [scope, width, canvasH, doneOpen, queuedOpen],
  );
  const nav = useMemo(() => navItems(layout), [layout]);

  const open = openKey ? scope.byKey[openKey] : undefined;
  const returnTo = useRef<string | undefined>(undefined);
  const close = useCallback(() => {
    returnTo.current = openKey;
    onOpen(undefined);
  }, [openKey, onOpen]);
  useEscapeToClose(!!open, close);

  const toggleDone = useCallback((key: string) => {
    setDoneOpen((m) => {
      const col = layout.columns.find((c) => c.key === key);
      return { ...m, [key]: !!col?.doneFolded };
    });
  }, [layout]);
  const toggleQueued = useCallback((key: string) => setQueuedOpen((l) => (l.includes(key) ? l.filter((k) => k !== key) : [...l, key])), []);

  const viewportControls = useRef<{ reveal(item: NavItem): void } | null>(null);
  const keyboard = useGraphKeyboard(nav, (item) => viewportControls.current?.reveal(item));

  // Focus returns to the card that opened the panel.
  const { focusItem } = keyboard;
  useEffect(() => {
    if (open || !returnTo.current) return;
    const key = returnTo.current;
    returnTo.current = undefined;
    focusItem(itemId.node(key));
  }, [open, focusItem]);

  const toggleTimeline = () => setTimelineOpen(timelineCollapsed);

  let body: ReactNode;
  if (open) {
    const i = scope.nodes.findIndex((n) => n.key === open.key);
    const prev = scope.nodes[i - 1];
    const next = scope.nodes[i + 1];
    const showRail = width >= PANEL_RAIL_MIN;
    const panelLayout = showRail ? layoutGraph({ scope, width: PANEL_RAIL_W, height, forceRail: true }) : layout;
    body = (
      <div className="flex min-h-0 flex-1 gap-3 p-3" data-testid="graph-panel-layout">
        {showRail && (
          <GraphRail scope={scope} layout={panelLayout} mode="panel" openKey={open.key} onOpen={onOpen} accountAlias={accountAlias} className="w-[256px] shrink-0" />
        )}
        <AgentMonitorPanel
          conversationId={conversationId}
          node={open}
          now={now}
          width={width - (showRail ? PANEL_RAIL_W + 36 : 24)}
          onClose={close}
          onPrev={prev ? () => onOpen(prev.key) : undefined}
          onNext={next ? () => onOpen(next.key) : undefined}
          onStop={onStopAgent}
        />
      </div>
    );
  } else if (layout.density === 'rail') {
    body = (
      <>
        <GraphRail scope={scope} layout={layout} mode="graph" keyboard={keyboard} onOpen={onOpen} onToggleDone={toggleDone} onToggleQueued={toggleQueued} accountAlias={accountAlias} />
        <AgentsTimeline scope={scope} height={timelineH} collapsed={timelineCollapsed} onToggle={toggleTimeline} />
      </>
    );
  } else {
    body = (
      <>
        <GraphViewport
          layout={layout}
          width={width}
          height={canvasH}
          motion={motion}
          scopeKey={scope.key}
          label={`Agents graph: ${scope.title}`}
          keyboard={keyboard}
          controls={viewportControls}
          legend={<GraphLegend scope={scope} />}
        >
          <GraphEdges edges={layout.edges} width={layout.world.w} height={layout.world.h} />
          <div className="absolute" style={{ left: layout.lead.x, top: layout.lead.y, width: layout.lead.w, height: layout.lead.h }}>
            <LeadNode scope={scope} density={layout.density} accountAlias={accountAlias} model={model} navId={itemId.lead} tabIndex={keyboard.tabIndexFor(itemId.lead)} />
          </div>
          {layout.columns.map((cl) => {
            const col = scope.columns.find((c) => c.key === cl.key);
            if (!col) return null;
            return (
              <PhaseColumn
                key={cl.key}
                column={col}
                layout={cl}
                scope={scope}
                density={layout.density === 'rail' ? 'compact' : layout.density}
                now={now}
                openKey={openKey}
                tabIndexFor={keyboard.tabIndexFor}
                onOpen={onOpen}
                onToggleDone={toggleDone}
                onToggleQueued={toggleQueued}
              />
            );
          })}
        </GraphViewport>
        <AgentsTimeline scope={scope} height={timelineH} collapsed={timelineCollapsed} onToggle={toggleTimeline} />
      </>
    );
  }

  return (
    <div ref={rootRef} className="flex min-h-0 flex-1 flex-col" data-testid="agents-graph" data-density={open ? 'panel' : layout.density}>
      {body}
    </div>
  );
}

// ---- viewport ---------------------------------------------------------------------------------------------------------------------

interface ViewState {
  x: number;
  y: number;
  z: number;
}

function fitView(layout: GraphLayout, width: number): ViewState {
  const z = fitZoom(layout);
  const w = layout.world.w * z;
  return { x: w <= width ? Math.round((width - w) / 2) : 16, y: 16, z };
}

interface GraphViewportProps {
  layout: GraphLayout;
  width: number;
  height: number;
  motion: MotionBudget;
  scopeKey: string;
  label: string;
  keyboard: GraphKeyboard;
  controls: { current: { reveal(item: NavItem): void } | null };
  legend: ReactNode;
  children: ReactNode;
}

function GraphViewport({ layout, width, height, motion, scopeKey, label, keyboard, controls, legend, children }: GraphViewportProps) {
  const [view, setView] = useState<ViewState>(() => fitView(layout, width));
  const [easing, setEasing] = useState(false);
  const moved = useRef(false);
  const el = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; vx: number; vy: number } | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;

  // Fit on first layout, on resize, on a density change, on a new scope and when the world grows or shrinks (agents joining a column,
  // a stack opened) — until the user pans or zooms. Without the world size a live column could grow past the bottom at a stale zoom.
  const fitKey = `${scopeKey}|${Math.round(width)}|${Math.round(height)}|${layout.density}|${Math.round(layout.world.w)}x${Math.round(layout.world.h)}`;
  const lastScope = useRef(scopeKey);
  useEffect(() => {
    if (lastScope.current !== scopeKey) {
      lastScope.current = scopeKey;
      moved.current = false;
    }
    if (moved.current) return;
    setEasing(false);
    setView(fitView(layout, width));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);

  const apply = useCallback((next: ViewState, ease: boolean, user = true) => {
    if (user) moved.current = true;
    setEasing(ease);
    setView(next);
  }, []);

  const zoomAbout = useCallback((factor: number, px: number, py: number, ease: boolean) => {
    const v = viewRef.current;
    const z = clampZoom(v.z * factor);
    if (z === v.z) return;
    apply({ z, x: px - ((px - v.x) * z) / v.z, y: py - ((py - v.y) * z) / v.z }, ease);
  }, [apply]);

  // A focused card is panned into view.
  controls.current = {
    reveal(item) {
      const v = viewRef.current;
      const m = 24;
      const left = v.x + item.rect.x * v.z;
      const top = v.y + item.rect.y * v.z;
      const right = left + item.rect.w * v.z;
      const bottom = top + item.rect.h * v.z;
      let dx = 0;
      let dy = 0;
      if (left < m) dx = m - left;
      else if (right > width - m) dx = Math.max(m - left, width - m - right);
      if (top < m) dy = m - top;
      else if (bottom > height - m) dy = Math.max(m - top, height - m - bottom);
      if (dx || dy) apply({ ...v, x: v.x + dx, y: v.y + dy }, true);
    },
  };

  // Wheel pans; ctrl+wheel (a trackpad pinch) zooms about the pointer. Not passive: the page must not scroll under the graph.
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey) {
        const r = node.getBoundingClientRect();
        zoomAbout(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top, false);
      } else {
        const v = viewRef.current;
        apply({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }, false);
      }
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [apply, zoomAbout]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, [data-nav-id], [data-testid="zoom-controls"], a, input')) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    apply({ ...viewRef.current, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y }, false);
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === e.pointerId) drag.current = null;
  };

  const grid = 20 * view.z;
  return (
    <div
      ref={el}
      className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden select-none active:cursor-grabbing"
      style={{
        height,
        backgroundImage: 'radial-gradient(color-mix(in srgb, var(--mux-text) 7%, transparent) 1px, transparent 1px)',
        backgroundSize: `${grid}px ${grid}px`,
        backgroundPosition: `${view.x}px ${view.y}px`,
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      data-testid="graph-viewport"
    >
      <div
        ref={keyboard.containerRef}
        role="group"
        aria-label={label}
        onKeyDown={keyboard.onKeyDown}
        onFocus={keyboard.onFocus}
        className="absolute top-0 left-0 cursor-auto"
        style={{
          width: layout.world.w,
          height: layout.world.h,
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})`,
          transformOrigin: '0 0',
          transition: easing && motion === 'animate' ? 'transform 160ms ease-out' : 'none',
        }}
        data-testid="graph-world"
      >
        {children}
      </div>
      <div className="pointer-events-none absolute right-3 bottom-3 left-3 flex items-end justify-between gap-3">
        <div className="pointer-events-auto">{legend}</div>
        <div className="pointer-events-auto">
          <ZoomControls
            zoom={view.z}
            canZoomOut={view.z > ZOOM_MIN}
            canZoomIn={view.z < ZOOM_MAX}
            onZoomOut={() => zoomAbout(1 / ZOOM_STEP, width / 2, height / 2, true)}
            onZoomIn={() => zoomAbout(ZOOM_STEP, width / 2, height / 2, true)}
            onFit={() => {
              moved.current = false;
              apply(fitView(layout, width), true, false);
            }}
          />
        </div>
      </div>
    </div>
  );
}

// ---- legend -----------------------------------------------------------------------------------------------------------------------

const LEGEND: { key: keyof AgentsScope['counts']; tone: NodeTone; label: string }[] = [
  { key: 'working', tone: 'active', label: 'working' },
  { key: 'queued', tone: 'queued', label: 'queued' },
  { key: 'done', tone: 'success', label: 'done' },
  { key: 'failed', tone: 'error', label: 'failed' },
  { key: 'quiet', tone: 'warning', label: 'no activity' },
  { key: 'paused', tone: 'warning', label: 'paused' },
  { key: 'stopped', tone: 'muted', label: 'stopped' },
];

/** Only the states the scope actually has. */
function GraphLegend({ scope }: { scope: AgentsScope }) {
  const items = LEGEND.filter((l) => scope.counts[l.key] > 0);
  if (items.length === 0) return null;
  return (
    <div aria-hidden className="flex h-8 items-center gap-3 rounded-control border border-border bg-elevated px-3 text-[11px] text-text-3 shadow-popover" data-testid="graph-legend">
      {items.map((l) => (
        <span key={l.key} className={cn('flex items-center gap-1.5')}>
          <StateDot tone={l.tone} />
          {l.label}
        </span>
      ))}
    </div>
  );
}
