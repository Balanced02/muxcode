// The Agents tab's Graph view — the default (DESIGN §6.1 "Agents view styles", Live graph; graph-2d overview.png and closeup.png).
// DOM + SVG over the shared view model: the lead, one column per workflow phase (standalone sub-agents: one "Agents" column), cards
// with live mini monitors, lead → agent and phase → phase connectors, a timeline strip, zoom / Fit, and the big monitor panel with
// the rail of cards beside it when a card is opened.
//
// Layout is pure (graphLayout) from the measured size: a rail under 640 px, else full, standard or compact by the Fit scale. Pan and zoom are
// a transform on one world div; Fit re-applies on first layout, resize and density change until the user pans or zooms. Under
// reduced motion nothing eases (useMotionBudget). No hard-coded colours: every tint is a --mux-* token or the agent's --agent-c.
//
// Gestures (DESIGN §6.1 Zoom; the owner's Z1–Z7): ⌘ / Ctrl + wheel and a pinch zoom about the pointer; a plain mouse-wheel notch zooms
// too (Settings › Mouse wheel, AppSettings.graphMouseWheel) while a trackpad's scroll pans; Shift + wheel pans sideways (wheelZoom.ts
// decides, one animation frame at a time). Left-drag on empty canvas and middle-drag anywhere pan; a double-click on empty canvas zooms
// in a step about the point (⌥ out). + / = / - / 0 zoom and fit while focus is inside the graph (a press on the canvas puts it there).
// 25–200 %.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import type { GraphMouseWheel } from '@shared/models';
import { cn } from '../../../../lib/cn';
import { useAppStore } from '../../../../state/appStore';
import type { AgentsScope, NodeTone } from '@shared/agents/viewModel';
import { AgentMonitorPanel } from '../monitor/AgentMonitorPanel';
import { useElementSize } from '../useElementSize';
import { useEscapeToClose } from '../useEscapeToClose';
import type { MotionBudget } from '../useMotionBudget';
import { StateDot } from './agentVisuals';
import { AgentsTimeline, timelineHeight } from './AgentsTimeline';
import { GraphEdges } from './GraphEdges';
import { GraphRail } from './GraphRail';
import { fitZoom, itemId, layoutGraph, navItems, RAIL_BELOW, ZOOM_MAX, ZOOM_MIN, type GraphLayout, type NavItem } from './graphLayout';
import { LeadNode } from './LeadNode';
import { PhaseColumn } from './PhaseColumn';
import { useGraphKeyboard, zoomKey, type GraphKeyboard } from './useGraphKeyboard';
import {
  addToFrame,
  applyWheelFrame,
  emptyWheelFrame,
  emptyWheelMemory,
  trackWheel,
  wheelAction,
  zoomAbout,
  zoomSteps,
  type ViewState,
  type WheelFrame,
} from './wheelZoom';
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
  /** Says something in the tab's polite live region (the zoom level after a zoom key). */
  onAnnounce?(text: string): void;
}

/** Before the first measurement (and in jsdom without a ResizeObserver stub) the graph lays out for a mid-size main column. */
const FALLBACK = { width: 1024, height: 720 };
/** Beside the monitor panel the rail is 256 px wide, and hidden under this tab width. */
const PANEL_RAIL_MIN = 900;
const PANEL_RAIL_W = 256;

export function AgentsGraph({ conversationId, scope, now, motion, openKey, onOpen, onStopAgent, accountAlias, model, onAnnounce }: AgentsGraphProps) {
  const [rootRef, measured] = useElementSize<HTMLDivElement>();
  const width = measured.width || FALLBACK.width;
  const height = measured.height || FALLBACK.height;
  const [doneOpen, setDoneOpen] = useState<Record<string, boolean>>({});
  const [queuedOpen, setQueuedOpen] = useState<string[]>([]);
  const [timelineOpen, setTimelineOpen] = useState<boolean>();
  const mouseWheel = useAppStore((s) => s.settings?.graphMouseWheel) ?? 'zoom';
  const pageZoom = useAppStore((s) => s.settings?.uiScale) ?? 1;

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
          mouseWheel={mouseWheel}
          pageZoom={pageZoom}
          onAnnounce={onAnnounce}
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

function fitView(layout: GraphLayout, width: number): ViewState {
  const z = fitZoom(layout);
  const w = layout.world.w * z;
  return { x: w <= width ? Math.round((width - w) / 2) : 16, y: 16, z };
}

/** Not the canvas: a drag or a double-click starting on these is theirs (a card, a stack, the lead, the zoom bar, the legend). */
const NOT_CANVAS = 'button, a, input, textarea, select, [data-nav-id], [data-testid="zoom-controls"], [data-testid="graph-legend"]';
const onCanvas = (target: EventTarget) => !(target as Element).closest?.(NOT_CANVAS);
const percent = (z: number) => `${Math.round(z * 100)}%`;
/** A float's worth of slack at the ends of the range, so 25 % and 200 % disable their buttons. */
const EDGE = 1e-6;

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
  mouseWheel: GraphMouseWheel;
  pageZoom: number;
  onAnnounce?(text: string): void;
  children: ReactNode;
}

function GraphViewport({ layout, width, height, motion, scopeKey, label, keyboard, controls, legend, mouseWheel, pageZoom, onAnnounce, children }: GraphViewportProps) {
  const [view, setView] = useState<ViewState>(() => fitView(layout, width));
  const [easing, setEasing] = useState(false);
  const [grabbing, setGrabbing] = useState(false);
  const moved = useRef(false);
  const el = useRef<HTMLDivElement | null>(null);
  const worldEl = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; vx: number; vy: number } | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  // The wheel listener is attached once; it reads these through refs.
  const wheelPrefs = useRef({ mouseWheel, pageZoom, width, height });
  wheelPrefs.current = { mouseWheel, pageZoom, width, height };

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

  /** Every pan and zoom goes through here; a user one stops auto-Fit until Fit is pressed (Z7). */
  const apply = useCallback((next: ViewState, ease: boolean, user = true) => {
    if (user) moved.current = true;
    viewRef.current = next;
    setEasing(ease);
    setView(next);
  }, []);

  /** `n` steps about a viewport point, eased (the buttons, the keys, a double-click). Returns the zoom it lands on. */
  const step = useCallback((n: number, px: number, py: number): number => {
    const next = zoomSteps(viewRef.current, n, px, py);
    if (next !== viewRef.current) apply(next, true);
    return next.z;
  }, [apply]);

  const fit = (): number => {
    moved.current = false;
    const next = fitView(layout, width);
    apply(next, true, false);
    return next.z;
  };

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

  // The wheel (wheelZoom.ts): each event is classified and turned into a zoom or a pan at once, and a frame's worth is applied in one
  // go on the next animation frame, so a 120 Hz trackpad or a fast spin costs one render a frame. Not passive: the page must not
  // scroll (or Chromium zoom) under the graph.
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    let frame: WheelFrame | null = null;
    let raf: number | null = null;
    let memory = emptyWheelMemory();
    const flush = () => {
      raf = null;
      const f = frame;
      frame = null;
      if (!f) return;
      const next = applyWheelFrame(viewRef.current, f);
      if (next !== viewRef.current) apply(next, false);
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const prefs = wheelPrefs.current;
      const legacy = e as WheelEvent & { wheelDeltaX?: number; wheelDeltaY?: number };
      const sample = {
        deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey,
        wheelDeltaX: legacy.wheelDeltaX, wheelDeltaY: legacy.wheelDeltaY,
      };
      const tracked = trackWheel(sample, e.timeStamp, memory, prefs.pageZoom);
      memory = tracked.memory;
      const device = tracked.device;
      const action = wheelAction(sample, device, { mouseWheel: prefs.mouseWheel, page: { w: prefs.width, h: prefs.height }, pageZoom: prefs.pageZoom });
      if (action.kind === 'none') return;
      const r = node.getBoundingClientRect();
      frame = addToFrame(frame ?? emptyWheelFrame(), action, { x: e.clientX - r.left, y: e.clientY - r.top });
      raf ??= requestAnimationFrame(flush);
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      node.removeEventListener('wheel', onWheel);
      if (raf !== null) cancelAnimationFrame(raf);
    };
  }, [apply]);

  // Left-drag on empty canvas pans; middle-drag pans from anywhere, cards included. The default is prevented so a drag never starts a
  // text selection (select-none covers the canvas, this covers anything selectable a drag passes over) or a middle-click autoscroll.
  // That also cancels Chromium's focus change (measured in Electron 44.4.1): a text field focused elsewhere, the terminal dock say, would
  // keep the focus and take a + / − / 0 meant for the graph. So the press moves the focus into the graph itself, onto the world group,
  // unless it is already inside (a focused card keeps it, and the arrows rove on from there).
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const middle = e.button === 1;
    if (!middle && (e.button !== 0 || !onCanvas(e.target))) return;
    e.preventDefault();
    if (!e.currentTarget.contains(document.activeElement)) worldEl.current?.focus({ preventScroll: true });
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    setGrabbing(true);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    apply({ ...viewRef.current, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y }, false);
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    setGrabbing(false);
  };

  // A double-click on empty canvas zooms in a step about the point (⌥: out). On a card it stays the card's (its click opens it).
  const onDoubleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!onCanvas(e.target)) return;
    const r = e.currentTarget.getBoundingClientRect();
    step(e.altKey ? -1 : 1, e.clientX - r.left, e.clientY - r.top);
  };

  // + / = / - / 0 while focus is anywhere inside the viewport (the cards, the lead, the zoom bar); the level goes to the live region.
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const key = zoomKey(e);
    if (!key) return;
    e.preventDefault();
    if (key === 'fit') onAnnounce?.(`Zoom to fit, ${percent(fit())}`);
    else onAnnounce?.(`Zoom ${percent(step(key === 'in' ? 1 : -1, width / 2, height / 2))}`);
  };

  // The dots keep at least 10 px apart when zoomed far out, so 25 % is a calm grid rather than a grey wash.
  const pitch = 20 * view.z;
  const grid = pitch < 10 ? pitch * 2 : pitch;
  return (
    <div
      ref={el}
      className={cn('relative min-h-0 flex-1 touch-none overflow-hidden select-none', grabbing ? 'cursor-grabbing' : 'cursor-grab')}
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
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
      data-testid="graph-viewport"
    >
      <div
        ref={(node) => {
          worldEl.current = node;
          keyboard.containerRef(node);
        }}
        role="group"
        aria-label={label}
        // Focusable by a press on the canvas only (onPointerDown), never by Tab: Tab goes on to the roving card inside it.
        tabIndex={-1}
        onKeyDown={keyboard.onKeyDown}
        onFocus={keyboard.onFocus}
        className="absolute top-0 left-0 cursor-auto outline-none"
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
            canZoomOut={view.z > ZOOM_MIN + EDGE}
            canZoomIn={view.z < ZOOM_MAX - EDGE}
            onZoomOut={() => step(-1, width / 2, height / 2)}
            onZoomIn={() => step(1, width / 2, height / 2)}
            onReset={() => {
              const next = zoomAbout(viewRef.current, 1 / viewRef.current.z, width / 2, height / 2);
              if (next !== viewRef.current) apply(next, true);
            }}
            onFit={fit}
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
