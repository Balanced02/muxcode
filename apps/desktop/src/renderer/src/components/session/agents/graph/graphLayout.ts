// Where everything in the Agents Graph goes (DESIGN §6.1 "Agents view styles", Live graph). Pure: the scope and the viewport size in,
// rectangles and edge paths out. Every item has a fixed height, so the layout never measures the DOM, and the same input always
// gives the same picture (the tests pin the breakpoints below).
//
// Density: under 640 px the graph is a single scrolling rail (no zoom). Otherwise it is FULL (280 × 236 cards with live monitors)
// when that fits at 85 % or more; else STANDARD when that fits at 80 % or more — the agents at work keep a shorter live monitor
// (248 × 168) and the waiting, finished and stopped ones become 52 px rows, so the live work stays the loudest thing on the canvas
// (graph-2d overview.png) at ordinary window sizes instead of only on a very tall one; else COMPACT (220 × 64 rows). A compact
// graph that would still need less than 75 % holds 75 % and pans sideways instead of shrinking into unreadable text.
//
// A scope with one column (standalone sub-agents, a one-phase workflow) wraps that column into up to four lanes when that shows it
// bigger: one tall strip in the middle of a wide canvas wastes the room the cards need. Lanes fill top to bottom, then the next
// lane, so the order still reads down the column.

import { isNodeDone, type AgentNode, type AgentsScope, type ConnectorState, type PhaseColumn } from '@shared/agents/viewModel';

export type GraphDensity = 'full' | 'standard' | 'compact' | 'rail';
/** How one card draws: the full card, the standard card's shorter monitor, or a one-line row. */
export type CardForm = 'full' | 'monitor' | 'row';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DensityMetrics {
  cardW: number;
  /** The card height (full density: every card; standard: a card with a monitor). */
  cardH: number;
  /** A row's height (standard: waiting, finished and stopped agents; compact: every card). */
  rowH: number;
  colW: number;
  colGap: number;
  leadW: number;
  leadH: number;
  leadGap: number;
  pad: number;
  headerH: number;
  itemGap: number;
  stackH: number;
  bodyPad: number;
  /** The gap between the lanes of a wrapped column. */
  laneGap: number;
}

export const FULL: DensityMetrics = {
  cardW: 280, cardH: 236, rowH: 236, colW: 304, colGap: 40, leadW: 176, leadH: 212, leadGap: 64, pad: 24, headerH: 46, itemGap: 12, stackH: 32, bodyPad: 12, laneGap: 16,
};
export const STANDARD: DensityMetrics = {
  cardW: 248, cardH: 168, rowH: 52, colW: 268, colGap: 32, leadW: 164, leadH: 168, leadGap: 44, pad: 20, headerH: 42, itemGap: 10, stackH: 30, bodyPad: 10, laneGap: 12,
};
export const COMPACT: DensityMetrics = {
  cardW: 220, cardH: 64, rowH: 64, colW: 244, colGap: 32, leadW: 148, leadH: 144, leadGap: 48, pad: 24, headerH: 40, itemGap: 8, stackH: 28, bodyPad: 10, laneGap: 12,
};
/** The single-column rail (narrow widths, and beside the monitor panel). */
export const RAIL = { nodeH: 52, phaseH: 30, stackH: 32, gutter: 22, leadH: 52 } as const;

/** Under this width the graph is a rail. */
export const RAIL_BELOW = 640;
/** Full density needs at least this Fit scale. */
export const FULL_MIN_SCALE = 0.85;
/** Standard density needs at least this Fit scale. */
export const STANDARD_MIN_SCALE = 0.8;
/** A one-column scope wraps into at most this many lanes. */
export const MAX_LANES = 4;
/** Fit never goes below this: the view pans instead. */
export const MIN_FIT_SCALE = 0.75;
/**
 * The user's zoom range (the wheel, a pinch, the keys, the buttons): 25 % shows a crowded workflow whole, 200 % makes a mini monitor
 * readable. Deliberately apart from the density thresholds above: Fit picks full, standard, compact or rail from those alone, so
 * widening this range never changes what Fit shows.
 */
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 2;
/** Queued ghosts shown in a column before the rest fold into "+N queued". */
export const QUEUED_SHOWN = 3;
/** A column's done nodes fold by default when there are this many and the column (or scope) is busy. */
export const DONE_FOLD_MIN = 2;
/** A scope with this many nodes folds done stacks even in columns that are all done. */
export const BIG_SCOPE = 8;
/** Spawn edges go to each card while the first column shows at most this many; beyond that, one edge to its header. */
export const SPAWN_EDGES_MAX = 4;

export type GraphItem =
  | { kind: 'card'; id: string; nodeKey: string; rect: Rect; form: CardForm; lane: number }
  | { kind: 'done-stack'; id: string; columnKey: string; count: number; nodeKeys: string[]; rect: Rect; lane: number }
  | { kind: 'queued-stack'; id: string; columnKey: string; count: number; nodeKeys: string[]; rect: Rect; lane: number };

export interface ColumnLayout {
  key: string;
  rect: Rect;
  header: Rect;
  items: GraphItem[];
  /** The done nodes are folded into a stack row (so the header toggle reads "Show N done"). */
  doneFolded: boolean;
  /** How many lanes the column wraps into (1 unless the scope has a single column). */
  lanes: number;
}

export interface EdgeLayout {
  key: string;
  kind: 'spawn' | 'sequence';
  state: ConnectorState;
  /** An SVG cubic Bézier from the right-middle port to the left-middle port. */
  d: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
  /** The badge point on a sequence edge. */
  mid?: { x: number; y: number };
}

export interface GraphLayout {
  density: GraphDensity;
  metrics: DensityMetrics;
  world: { w: number; h: number };
  lead: Rect;
  columns: ColumnLayout[];
  edges: EdgeLayout[];
  /** min(1, (w − 32) / worldW, (h − 32) / worldH): the scale that shows the whole world. */
  fitScale: number;
}

export interface LayoutInput {
  scope: AgentsScope;
  width: number;
  height: number;
  /** Per column key: true = the user expanded its done nodes, false = folded them; absent = the default rule. */
  doneOpen?: Readonly<Record<string, boolean>>;
  /** Column keys whose "+N queued" the user expanded. */
  queuedOpen?: ReadonlySet<string> | readonly string[];
}

export const itemId = {
  lead: 'lead',
  node: (key: string) => `node:${key}`,
  done: (columnKey: string) => `done:${columnKey}`,
  queued: (columnKey: string) => `queued:${columnKey}`,
};

/**
 * Whether a card shows a monitor at standard density: an agent at work (thinking, in a call, quiet, paused, wrapping up) or one that
 * failed (its monitor carries the error). Queued and starting agents, finished ones and stopped ones are rows: their monitors would
 * only say "Queued", "Finished" or "Stopped", which the row already does.
 */
export function showsMonitor(node: AgentNode): boolean {
  return (node.live && node.state !== 'starting') || node.state === 'failed';
}

/** Whether a column's done nodes fold by default: two or more, and the column still has other work or the scope is big. */
export function doneFoldsByDefault(nodes: readonly AgentNode[], scopeSize: number): boolean {
  const done = nodes.filter((n) => isNodeDone(n.state)).length;
  return done >= DONE_FOLD_MIN && (nodes.some((n) => !isNodeDone(n.state)) || scopeSize >= BIG_SCOPE);
}

interface ItemSpec {
  kind: GraphItem['kind'];
  id: string;
  nodeKey?: string;
  nodeKeys?: string[];
  count?: number;
}

/** The items of a column, in order: the done stack, the other nodes in slot order, then "+N queued" past the first three ghosts. */
function columnItems(col: PhaseColumn, scope: AgentsScope, doneOpen: boolean | undefined, queuedOpen: boolean): { items: ItemSpec[]; doneFolded: boolean } {
  const nodes = col.nodeKeys.map((k) => scope.byKey[k]).filter((n): n is AgentNode => !!n);
  const done = nodes.filter((n) => isNodeDone(n.state));
  const folded = done.length > 0 && (doneOpen === undefined ? doneFoldsByDefault(nodes, scope.nodes.length) : !doneOpen);
  const items: ItemSpec[] = [];
  if (folded) items.push({ kind: 'done-stack', id: itemId.done(col.key), nodeKeys: done.map((n) => n.key), count: done.length });
  const rest = folded ? nodes.filter((n) => !isNodeDone(n.state)) : nodes;
  const queued = rest.filter((n) => n.state === 'queued');
  const fold = new Set(queuedOpen || queued.length <= QUEUED_SHOWN ? [] : queued.slice(QUEUED_SHOWN).map((n) => n.key));
  for (const n of rest) if (!fold.has(n.key)) items.push({ kind: 'card', id: itemId.node(n.key), nodeKey: n.key });
  if (fold.size > 0) items.push({ kind: 'queued-stack', id: itemId.queued(col.key), nodeKeys: [...fold], count: fold.size });
  return { items, doneFolded: folded };
}

const bezier = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  const dx = 0.5 * Math.abs(b.x - a.x);
  return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`;
};

/** Cut `heights` (in order) into `lanes` runs whose tallest total is as small as possible; returns each item's lane. */
export function splitLanes(heights: readonly number[], lanes: number, gap: number): number[] {
  const n = heights.length;
  const k = Math.max(1, Math.min(lanes, n));
  if (k === 1) return heights.map(() => 0);
  const prefix = [0];
  for (const h of heights) prefix.push(prefix[prefix.length - 1]! + h);
  const run = (i: number, j: number) => prefix[j]! - prefix[i]! + Math.max(0, j - i - 1) * gap;
  // best[l][j]: the smallest tallest-lane height for the first j items in l lanes; cut[l][j] where the last lane starts.
  const best: number[][] = Array.from({ length: k + 1 }, () => Array<number>(n + 1).fill(Infinity));
  const cut: number[][] = Array.from({ length: k + 1 }, () => Array<number>(n + 1).fill(0));
  best[0]![0] = 0;
  for (let l = 1; l <= k; l++) {
    for (let j = 1; j <= n; j++) {
      for (let i = l - 1; i < j; i++) {
        const v = Math.max(best[l - 1]![i]!, run(i, j));
        if (v < best[l]![j]!) {
          best[l]![j] = v;
          cut[l]![j] = i;
        }
      }
    }
  }
  const lane = Array<number>(n).fill(0);
  let j = n;
  for (let l = k; l >= 1; l--) {
    const i = cut[l]![j]!;
    for (let x = i; x < j; x++) lane[x] = l - 1;
    j = i;
  }
  return lane;
}

function place(input: LayoutInput, m: DensityMetrics, form: 'full' | 'standard' | 'compact', lanes = 1): Omit<GraphLayout, 'density' | 'fitScale'> {
  const { scope } = input;
  const queuedOpen = new Set(input.queuedOpen ?? []);
  const colX0 = m.pad + m.leadW + m.leadGap;
  const lead: Rect = { x: m.pad, y: m.pad + m.headerH + m.bodyPad, w: m.leadW, h: m.leadH };
  const laneStep = m.cardW + m.laneGap;
  let x = colX0;
  const columns: ColumnLayout[] = scope.columns.map((col) => {
    const { items: specs, doneFolded } = columnItems(col, scope, input.doneOpen?.[col.key], queuedOpen.has(col.key));
    const cardForm = (s: ItemSpec): CardForm => {
      if (form === 'full') return 'full';
      if (form === 'compact') return 'row';
      const node = scope.byKey[s.nodeKey!];
      return node && showsMonitor(node) ? 'monitor' : 'row';
    };
    const heightOf = (s: ItemSpec) => (s.kind !== 'card' ? m.stackH : cardForm(s) === 'row' ? m.rowH : m.cardH);
    const heights = specs.map(heightOf);
    const n = Math.max(1, Math.min(lanes, specs.length));
    const laneOf = splitLanes(heights, n, m.itemGap);
    const w = m.colW + (n - 1) * laneStep;
    const header: Rect = { x, y: m.pad, w, h: m.headerH };
    const top = m.pad + m.headerH + m.bodyPad;
    const laneY = Array<number>(n).fill(top);
    const items = specs.map((s, j): GraphItem => {
      const lane = laneOf[j] ?? 0;
      if (laneY[lane]! > top) laneY[lane] = laneY[lane]! + m.itemGap;
      const y = laneY[lane]!;
      const h = heights[j]!;
      const rect: Rect = { x: x + (m.colW - m.cardW) / 2 + lane * laneStep, y, w: m.cardW, h };
      laneY[lane] = y + h;
      if (s.kind === 'card') return { kind: 'card', id: s.id, nodeKey: s.nodeKey!, rect, form: cardForm(s), lane };
      return { kind: s.kind, id: s.id, columnKey: col.key, count: s.count!, nodeKeys: s.nodeKeys!, rect, lane };
    });
    // An empty column still shows its "No agents yet" slot.
    let bottom = Math.max(...laneY);
    if (items.length === 0) bottom += m.stackH;
    const h = bottom + m.bodyPad - m.pad;
    const out: ColumnLayout = { key: col.key, rect: { x, y: m.pad, w, h }, header, items, doneFolded, lanes: n };
    x += w + m.colGap;
    return out;
  });

  const edges: EdgeLayout[] = [];
  const leadPort = { x: lead.x + lead.w, y: lead.y + lead.h / 2 };
  const byColumn = new Map(columns.map((c) => [c.key, c]));
  const itemOf = new Map<string, { item: GraphItem; col: ColumnLayout }>();
  for (const c of columns) for (const it of c.items) {
    if (it.kind === 'card') itemOf.set(it.nodeKey, { item: it, col: c });
    else for (const k of it.nodeKeys) itemOf.set(k, { item: it, col: c });
  }

  // Spawn edges, grouped by the column they land in.
  const spawnByCol = new Map<string, { item: GraphItem; state: ConnectorState }[]>();
  for (const c of scope.connectors) {
    if (c.kind !== 'spawn' || !('node' in c.to)) continue;
    const hit = itemOf.get(c.to.node);
    if (!hit) continue;
    const list = spawnByCol.get(hit.col.key) ?? [];
    const state: ConnectorState = hit.item.kind === 'done-stack' ? 'done' : hit.item.kind === 'queued-stack' ? 'waiting' : c.state;
    if (!list.some((e) => e.item.id === hit.item.id)) list.push({ item: hit.item, state });
    spawnByCol.set(hit.col.key, list);
  }
  for (const [colKey, list] of spawnByCol) {
    const col = byColumn.get(colKey)!;
    const cards = col.items.filter((it) => it.kind === 'card').length;
    // Edges into a wrapped column would cross its first lane: one edge to the header instead.
    if (cards <= SPAWN_EDGES_MAX && col.lanes === 1) {
      for (const { item, state } of list) {
        const to = { x: item.rect.x, y: item.rect.y + item.rect.h / 2 };
        edges.push({ key: `spawn:${item.id}`, kind: 'spawn', state, d: bezier(leadPort, to), from: leadPort, to });
      }
    } else {
      const states = list.map((e) => e.state);
      const state: ConnectorState = states.includes('active') ? 'active' : states.every((s) => s === 'done') ? 'done' : states.includes('failed') ? 'failed' : 'waiting';
      const to = { x: col.header.x, y: col.header.y + col.header.h / 2 };
      edges.push({ key: `spawn:${colKey}`, kind: 'spawn', state, d: bezier(leadPort, to), from: leadPort, to });
    }
  }
  // Sequence edges: header to header, with a badge at the middle.
  for (const c of scope.connectors) {
    if (c.kind !== 'sequence' || c.from === 'lead' || !('column' in c.to)) continue;
    const a = byColumn.get(c.from.column);
    const b = byColumn.get(c.to.column);
    if (!a || !b) continue;
    const from = { x: a.header.x + a.header.w, y: a.header.y + a.header.h / 2 };
    const to = { x: b.header.x, y: b.header.y + b.header.h / 2 };
    edges.push({ key: `seq:${a.key}>${b.key}`, kind: 'sequence', state: c.state, d: bezier(from, to), from, to, mid: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 } });
  }

  const worldW = (columns.length ? x - m.colGap : colX0) + m.pad;
  const bottom = Math.max(lead.y + lead.h, ...columns.map((c) => c.rect.y + c.rect.h));
  return { metrics: m, world: { w: worldW, h: bottom + m.pad }, lead, columns, edges };
}

export function fitScaleFor(world: { w: number; h: number }, width: number, height: number): number {
  return Math.max(0.01, Math.min(1, (width - 32) / world.w, (height - 32) / world.h));
}

/** The rail: one column of fixed rows (lead, then each phase's header row and its items). */
function placeRail(input: LayoutInput): Omit<GraphLayout, 'density' | 'fitScale'> {
  const { scope } = input;
  const queuedOpen = new Set(input.queuedOpen ?? []);
  const w = Math.max(0, input.width);
  const lead: Rect = { x: 0, y: 0, w, h: RAIL.leadH };
  let y = RAIL.leadH;
  const columns: ColumnLayout[] = scope.columns.map((col) => {
    const { items: specs, doneFolded } = columnItems(col, scope, input.doneOpen?.[col.key], queuedOpen.has(col.key));
    const top = y;
    const header: Rect = { x: 0, y, w, h: RAIL.phaseH };
    y += RAIL.phaseH;
    const items = specs.map((s): GraphItem => {
      const h = s.kind === 'card' ? RAIL.nodeH : RAIL.stackH;
      const rect: Rect = { x: RAIL.gutter, y, w: Math.max(0, w - RAIL.gutter), h };
      y += h;
      if (s.kind === 'card') return { kind: 'card', id: s.id, nodeKey: s.nodeKey!, rect, form: 'row', lane: 0 };
      return { kind: s.kind, id: s.id, columnKey: col.key, count: s.count!, nodeKeys: s.nodeKeys!, rect, lane: 0 };
    });
    if (items.length === 0) y += RAIL.stackH;
    return { key: col.key, rect: { x: 0, y: top, w, h: y - top }, header, items, doneFolded, lanes: 1 };
  });
  return { metrics: COMPACT, world: { w, h: y }, lead, columns, edges: [] };
}

/** One density at its best lane count: one lane unless the scope has a single column, else the count that fits it biggest. */
function placeBest(input: LayoutInput, m: DensityMetrics, density: 'full' | 'standard' | 'compact'): GraphLayout {
  const maxLanes = input.scope.columns.length === 1 ? MAX_LANES : 1;
  let best: GraphLayout | undefined;
  for (let lanes = 1; lanes <= maxLanes; lanes++) {
    const placed = place(input, m, density, lanes);
    if (lanes > 1 && placed.columns[0]!.lanes < lanes) break;   // fewer items than lanes
    const fitScale = fitScaleFor(placed.world, input.width, input.height);
    // Another lane has to earn its place: fewer, taller lanes read better at the same size.
    if (!best || fitScale > best.fitScale + 0.02) best = { density, ...placed, fitScale };
  }
  return best!;
}

/** The widest a standard card grows into spare width (the full card's width plus a little). */
export const STANDARD_MAX_CARD_W = 300;

/**
 * A standard graph held back by its height leaves width unused at the Fit scale: its cards grow into it (up to 300 px), so a name
 * like "Add the repeat helper" is not cut beside its state pill while empty canvas sits either side. Heights, and so the scale,
 * do not change.
 */
function widenStandard(input: LayoutInput, placed: GraphLayout): GraphLayout {
  const lanes = placed.columns.reduce((n, c) => n + c.lanes, 0);
  if (lanes === 0) return placed;
  const spare = (input.width - 32) / placed.fitScale - placed.world.w;
  const grow = Math.min(STANDARD_MAX_CARD_W - STANDARD.cardW, Math.floor(spare / lanes));
  if (grow < 8) return placed;
  const m: DensityMetrics = { ...STANDARD, cardW: STANDARD.cardW + grow, colW: STANDARD.colW + grow };
  const wider = place(input, m, 'standard', placed.columns.length === 1 ? placed.columns[0]!.lanes : 1);
  return { density: 'standard', ...wider, fitScale: fitScaleFor(wider.world, input.width, input.height) };
}

export function layoutGraph(input: LayoutInput & { forceRail?: boolean }): GraphLayout {
  if (input.forceRail || input.width < RAIL_BELOW) return { density: 'rail', ...placeRail(input), fitScale: 1 };
  const full = placeBest(input, FULL, 'full');
  if (full.fitScale >= FULL_MIN_SCALE) return full;
  const standard = placeBest(input, STANDARD, 'standard');
  if (standard.fitScale >= STANDARD_MIN_SCALE) return widenStandard(input, standard);
  return placeBest(input, COMPACT, 'compact');
}

/** The scale Fit applies: the fit scale, but never below MIN_FIT_SCALE (the view pans instead). */
export function fitZoom(layout: GraphLayout): number {
  return layout.density === 'rail' ? 1 : Math.max(MIN_FIT_SCALE, Math.min(1, layout.fitScale));
}

/** The user zoom clamped to ZOOM_MIN–ZOOM_MAX. Fit does not go through it (fitZoom). */
export function clampZoom(z: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
}

/** Items in keyboard order: the lead (column −1), then each column's items top to bottom. */
export interface NavItem {
  id: string;
  col: number;
  rect: Rect;
}

export function navItems(layout: GraphLayout): NavItem[] {
  const out: NavItem[] = [{ id: itemId.lead, col: -1, rect: layout.lead }];
  // Each lane of a wrapped column is its own keyboard column, so Left / Right move across lanes as they do across phases.
  let base = 0;
  for (const c of layout.columns) {
    const lanes = Math.max(1, c.lanes);
    for (let lane = 0; lane < lanes; lane++) {
      for (const it of c.items) if (it.lane === lane) out.push({ id: it.id, col: base + lane, rect: it.rect });
    }
    base += lanes;
  }
  return out;
}
