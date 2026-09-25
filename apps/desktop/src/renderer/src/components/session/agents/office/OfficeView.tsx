// The Agents tab's Office view — "Night shift" (DESIGN §6.1 "Agents view styles"; night-shift overview.png and closeup.png). The
// default export of a LAZY chunk (OfficeSlot): three.js, @react-three/fiber and the office assets load only when someone opens it.
//
// A real-time three.js room built from the prebuilt assets (office/assets/manifest.json is the contract): one desk per agent, as
// many as the stage has room for (8 in a wide main column, 6 at 990 px; officeSeats.deskCapacity) — the rest are listed behind
// "+N more agents", never shown at fake or unreadably small desks — each desk's monitor a live canvas painted from the shared view
// model, each mannequin posed from its agent's state, its collar and its desk's glow in the agent's identity colour. The agent whose
// close-up is open keeps its desk even when it finishes. The DOM HUD over the canvas is the accessible surface (the canvas is
// aria-hidden): real focusable tags anchored to the monitors, the phase strip, and a one-line summary. Clicking a monitor or a tag
// moves the camera to the close-up and lays a crisp DOM monitor over the screen.
//
// Honest data only: everything drawn comes from the nodes the tab passes in (agentsViewModel). Motion stays inside a budget
// (useMotionBudget): the Canvas renders on demand, at most 30 fps and only while something moves, and it re-renders only when what
// it shows changes (OfficeCanvas), so a room of finished work renders nothing between updates; reduced motion cuts the camera and
// holds every clip; a hidden window stops the clocks and the screen repaints. A lost graphics context turns into an Office issue
// (the tab falls back to Graph), and loading shows progress on the dark stage — never a blank canvas. The stage is `.mux-stage`:
// dark in either theme.

import { Canvas, type RootState } from '@react-three/fiber';
import {
  memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MutableRefObject,
  type RefObject,
} from 'react';
import { useAgentsViewStore } from '../../../../state/agentsViewStore';
import type { AgentNode, AgentsScope } from '@shared/agents/viewModel';
import { useElementSize } from '../useElementSize';
import { useEscapeToClose } from '../useEscapeToClose';
import { createHudStore, type HudStore } from './hud/hudStore';
import { OfficeCloseup } from './hud/OfficeCloseup';
import { OfficeHud, STRIP_BAND } from './hud/OfficeHud';
import { deskLayout } from './officeLayout';
import { assignSeats, deskCapacity, type SeatAssignment } from './officeSeats';
import type { OfficeViewProps } from './officeTypes';
import { loadOfficeAssets, manifest, OFFICE_ASSET_COUNT, type OfficeAssets } from './scene/loadOfficeAssets';
import { OfficeRuntime } from './scene/officeRuntime';
import { OfficeScene, type OfficeSceneProps } from './scene/OfficeScene';
import { FALLBACK_PALETTE, readScreenPalette, type ScreenPalette } from './screens/drawScreen';
import { StageLoading } from './StageLoading';

/** Under this stage width the close-up's toolbar drops the scope and phase and turns its actions into icon buttons. */
const CLOSEUP_COMPACT = 820;

/** Head room above the farthest monitors for the tags, the phase strip's band, and a side margin — for the camera's framing. */
const INSETS = { top: 64, bottom: STRIP_BAND, side: 24 };

export default function OfficeView(props: OfficeViewProps) {
  const { scope, now, motion, openKey, onOpen, onOpenInGraph, onOpenTranscript, onStopAgent, onReady } = props;
  const report = useAgentsViewStore((s) => s.reportOfficeIssue);
  const [measure, size] = useElementSize<HTMLDivElement>();
  const stageEl = useRef<HTMLDivElement | null>(null);
  const setStage = useCallback((el: HTMLDivElement | null) => {
    stageEl.current = el;
    measure(el);
  }, [measure]);

  // ---- assets (loaded once per run; progress on the dark stage) ----
  const [load, setLoad] = useState<{ assets?: OfficeAssets; error?: Error; done: number }>({ done: 0 });
  useEffect(() => {
    let alive = true;
    const h = loadOfficeAssets((done) => alive && setLoad((l) => (l.assets || l.done === done ? l : { ...l, done })));
    h.promise.then(
      (assets) => alive && setLoad((l) => ({ ...l, assets })),
      (error: unknown) => alive && setLoad((l) => ({ ...l, error: error instanceof Error ? error : new Error('The office could not load.') })),
    );
    return () => {
      alive = false;
      h.stop();
    };
  }, []);
  const runtime = useMemo(() => new OfficeRuntime(), []);
  const hud = useMemo(() => createHudStore(), []);
  const [palette, setPalette] = useState<ScreenPalette>(FALLBACK_PALETTE);
  useLayoutEffect(() => setPalette(readScreenPalette(stageEl.current)), []);

  // ---- who sits where (a kept agent keeps its seat; seats reset with the scope) ----
  const prevSeats = useRef<{ scope: string; seats: ReadonlyMap<string, number> } | undefined>(undefined);
  const capacity = deskCapacity(size.width);
  const seats = useMemo(
    () => assignSeats(scope.nodes, prevSeats.current?.scope === scope.key ? prevSeats.current.seats : undefined, capacity, openKey),
    [scope.nodes, scope.key, capacity, openKey],
  );
  useEffect(() => {
    prevSeats.current = { scope: scope.key, seats: seats.seats };
  }, [seats, scope.key]);
  const desks = useMemo(() => deskLayout(seats.deskCount), [seats.deskCount]);
  const seated = useMemo(
    () => seats.order.flatMap((k, i) => (scope.byKey[k] && desks[i] ? [{ node: scope.byKey[k]!, placement: desks[i]! }] : [])),
    [seats, scope.byKey, desks],
  );

  // ---- the close-up (openKey is shared with the Graph's monitor panel; an agent without a desk has no close-up here) ----
  const closeKey = openKey && seats.seats.has(openKey) ? openKey : undefined;
  const closeSeat = closeKey ? seats.seats.get(closeKey) : undefined;
  const closeup = useMemo(
    () => (closeKey && closeSeat != null && desks[closeSeat] ? { key: closeKey, placement: desks[closeSeat]! } : undefined),
    [closeKey, closeSeat, desks],
  );
  const closeNode = closeKey ? scope.byKey[closeKey] : undefined;
  const close = useCallback(() => onOpen(undefined), [onOpen]);
  useEscapeToClose(!!closeKey, close);

  // Focus: into the close-up's toolbar when it opens, back to the agent's tag when it closes. Stepping between desks leaves focus
  // where it was — on "Next desk", a second press steps again instead of landing on "← Office" and leaving — unless the control
  // it was on is gone or disabled for the new agent (Stop agent, the last desk's Next), when it goes to "← Office".
  const backRef = useRef<HTMLButtonElement>(null);
  const tagRefs = useRef(new Map<string, HTMLButtonElement>());
  const lastClose = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (closeKey) {
      const opening = lastClose.current === undefined;
      lastClose.current = closeKey;
      const at = document.activeElement;
      const lost = !(at instanceof HTMLElement) || !stageEl.current?.contains(at) || (at as HTMLButtonElement).disabled;
      if (opening || lost) backRef.current?.focus({ preventScroll: true });
      return;
    }
    const k = lastClose.current;
    lastClose.current = undefined;
    // Back to the agent's own tag; if its desk has gone (it left the scope), to the first tag rather than to nowhere.
    if (k) (tagRefs.current.get(k) ?? tagRefs.current.values().next().value)?.focus({ preventScroll: true });
  }, [closeKey]);

  const step = useCallback(
    (d: 1 | -1) => {
      if (!closeKey) return undefined;
      const i = seats.order.indexOf(closeKey);
      return seats.order[i + d];
    },
    [closeKey, seats],
  );
  const prevKey = step(-1);
  const nextKey = step(1);
  const onStageKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!closeKey || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    // React bubbles key events through portals, so an arrow pressed inside the close-up's "Stop agent?" confirmation (a portaled
    // dialog) would arrive here and switch desks under it — and its Stop would then stop the NEXT agent. Only keys from the
    // stage's own DOM step between desks.
    if (!(e.target instanceof Node) || !e.currentTarget.contains(e.target)) return;
    const to = e.key === 'ArrowLeft' ? prevKey : e.key === 'ArrowRight' ? nextKey : undefined;
    if (!to) return;
    e.preventDefault();
    onOpen(to);
  };

  const [hoverKey, setHoverKey] = useState<string>();
  const onHover = useCallback((k: string | undefined) => setHoverKey(k), []);
  const openDesk = useCallback((k: string) => onOpen(k), [onOpen]);

  // ---- the graphics context: a loss after mount stops the Office (never R3F's own forced loss on unmount) ----
  const unmounting = useRef(false);
  useLayoutEffect(() => {
    unmounting.current = false;
    return () => {
      unmounting.current = true;
    };
  }, []);
  const onCreated = useCallback(
    ({ gl }: RootState) => {
      const canvas = gl.domElement;
      canvas.addEventListener('webglcontextlost', (e) => {
        if (unmounting.current || !canvas.isConnected) return;
        e.preventDefault();
        report('The graphics context was lost.', { retryable: true, contextLost: true });
      });
    },
    [report],
  );

  const [ready, setReady] = useState(false);
  const readyRef = useRef(false);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onFrame = useCallback(() => {
    if (readyRef.current) return;
    readyRef.current = true;
    setReady(true);
    onReadyRef.current?.();
  }, []);

  // The boundary in OfficeSlot turns this into an Office issue: the tab falls back to Graph with "Try again".
  if (load.error) throw load.error;
  const assets = load.assets;
  return (
    <div
      ref={setStage}
      className="mux-stage relative flex min-h-0 flex-1 overflow-hidden"
      style={{ background: manifest.look.background }}
      data-testid="office-view"
      data-office-ready={ready ? '' : undefined}
      onKeyDown={onStageKey}
    >
      {!assets ? (
        <StageLoading label={load.done > 0 ? `Loading the office… ${load.done} of ${OFFICE_ASSET_COUNT}` : 'Loading the office…'} />
      ) : (
        <>
          <div aria-hidden className="absolute inset-0">
            <OfficeCanvas
              assets={assets}
              runtime={runtime}
              hud={hud}
              seated={seated}
              desks={desks}
              closeup={closeup}
              motion={motion}
              palette={palette}
              now={now}
              insets={INSETS}
              onOpen={openDesk}
              onHover={onHover}
              onFrame={onFrame}
              onCreated={onCreated}
            />
          </div>
          {closeNode ? (
            <ConnectedCloseup
              key="closeup"
              hud={hud}
              node={closeNode}
              scope={scope}
              now={now}
              backRef={backRef}
              onBack={close}
              onPrev={prevKey ? () => onOpen(prevKey) : undefined}
              onNext={nextKey ? () => onOpen(nextKey) : undefined}
              onOpenTranscript={() =>
                onOpenTranscript({
                  title: closeNode.name,
                  subtitle: [scope.title, closeNode.phaseTitle].filter(Boolean).join(' · '),
                  kind: 'agent',
                  taskId: closeNode.taskId,
                  agentId: closeNode.agentId,
                  runId: closeNode.runId,
                })
              }
              onStop={onStopAgent}
              compact={size.width > 0 && size.width < CLOSEUP_COMPACT}
            />
          ) : (
            <ConnectedHud
              hud={hud}
              scope={scope}
              seats={seats}
              width={size.width}
              height={size.height}
              now={now}
              hoverKey={hoverKey}
              onHover={onHover}
              onOpen={openDesk}
              onOpenInGraph={onOpenInGraph}
              tagRefs={tagRefs}
            />
          )}
        </>
      )}
    </div>
  );
}

const GL = { antialias: true, alpha: false, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: true } as const;
const DPR: [number, number] = [1, 2];
const CAMERA = {
  fov: manifest.cameras.overview.fov, near: 0.1, far: 80, position: manifest.cameras.overview.position as [number, number, number],
};

type OfficeCanvasProps = OfficeSceneProps & { onCreated(state: RootState): void };

/**
 * The Canvas and its scene. Every render of an R3F Canvas re-configures its root, which re-sets its size and asks for a frame, so
 * the Canvas re-renders only when what the scene shows changes: a seated agent's `rev`, colour or desk, the close-up, the motion
 * budget, or — only while some desk shows a clock (a live or queued agent) — the tab's once-a-second `now`. A room of finished work
 * therefore renders nothing between data changes (DESIGN §7 motion budget).
 */
const OfficeCanvas = memo(
  function OfficeCanvas({ onCreated, ...scene }: OfficeCanvasProps) {
    return (
      <Canvas gl={GL} dpr={DPR} frameloop="demand" camera={CAMERA} onCreated={onCreated}>
        <OfficeScene {...scene} />
      </Canvas>
    );
  },
  (a, b) => {
    const { seated: sa, now: na, ...ra } = a;
    const { seated: sb, now: nb, ...rb } = b;
    for (const k of Object.keys(rb) as (keyof typeof rb)[]) if (ra[k] !== rb[k]) return false;
    if (sa.length !== sb.length) return false;
    let ticking = false;
    for (let i = 0; i < sb.length; i++) {
      const x = sa[i]!;
      const y = sb[i]!;
      if (x.placement !== y.placement || x.node.key !== y.node.key || x.node.rev !== y.node.rev || x.node.color !== y.node.color) return false;
      if (y.node.live || y.node.state === 'queued') ticking = true;
    }
    return !ticking || na === nb;
  },
);

function useHud(hud: HudStore) {
  return useSyncExternalStore(hud.subscribe, hud.get, hud.get);
}

function ConnectedHud(p: {
  hud: HudStore;
  scope: AgentsScope;
  seats: SeatAssignment;
  width: number;
  height: number;
  now: number;
  hoverKey?: string;
  onHover(key: string | undefined): void;
  onOpen(key: string): void;
  onOpenInGraph(key: string): void;
  tagRefs: MutableRefObject<Map<string, HTMLButtonElement>>;
}) {
  const snap = useHud(p.hud);
  return (
    <OfficeHud
      scope={p.scope}
      seats={p.seats}
      anchors={snap.anchors}
      width={p.width}
      height={p.height}
      now={p.now}
      moving={snap.moving}
      hoverKey={p.hoverKey}
      onHover={p.onHover}
      onOpen={p.onOpen}
      onOpenInGraph={p.onOpenInGraph}
      tagRefs={p.tagRefs}
    />
  );
}

function ConnectedCloseup(p: {
  hud: HudStore;
  node: AgentNode;
  scope: AgentsScope;
  now: number;
  backRef: RefObject<HTMLButtonElement | null>;
  onBack(): void;
  onPrev?(): void;
  onNext?(): void;
  onOpenTranscript(): void;
  onStop(taskId: string): Promise<void>;
  compact: boolean;
}) {
  const snap = useHud(p.hud);
  const settled = !snap.moving && snap.mode === 'closeup' && snap.closeupKey === p.node.key;
  return (
    <OfficeCloseup
      node={p.node}
      scope={p.scope}
      quad={snap.anchors[p.node.key]?.quad}
      settled={settled}
      now={p.now}
      onBack={p.onBack}
      onPrev={p.onPrev}
      onNext={p.onNext}
      onOpenTranscript={p.onOpenTranscript}
      onStop={p.onStop}
      backRef={p.backRef}
      compact={p.compact}
    />
  );
}
