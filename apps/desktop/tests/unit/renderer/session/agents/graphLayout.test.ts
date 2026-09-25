// The Graph's pure layout (DESIGN §6.1 "Agents view styles", Live graph): density by width and Fit scale (full, standard with
// shorter monitors for the agents at work, compact), a one-column scope wrapping into lanes, folding defaults for done and queued
// agents, and edges that start and end on ports. The breakpoints are the ones the design measured for main-column widths of 520,
// 832 and 1352 px, plus the 990 px main column of a 1600 px window with the right panel open.
import { describe, expect, it } from 'vitest';
import type { BackgroundTask, WorkflowAgentView } from '@shared/transcript/background';
import { buildAgentsView, type AgentsScope } from '../../../../../src/renderer/src/components/session/agents/agentsViewModel';
import {
  COMPACT, FULL, fitZoom, layoutGraph, MIN_FIT_SCALE, navItems, splitLanes, STANDARD, STANDARD_MAX_CARD_W, type GraphItem,
} from '../../../../../src/renderer/src/components/session/agents/graph/graphLayout';
import { nextNavItem } from '../../../../../src/renderer/src/components/session/agents/graph/useGraphKeyboard';

const NOW = 1_800_000_000_000;

const slot = (index: number, phaseIndex: number, state: WorkflowAgentView['state'] = 'running', p: Partial<WorkflowAgentView> = {}): WorkflowAgentView => ({
  index, label: `Agent ${index}`, phaseIndex, state, agentId: `a-${index}`, ...p,
});

function scope(agents: WorkflowAgentView[], phases = 3): AgentsScope {
  const t: BackgroundTask = {
    id: 'wf', kind: 'workflow', status: 'running', background: true, title: 'Verify', name: 'Verify', source: 'live', startedAt: NOW - 60_000,
    workflow: { runId: 'run', phases: Array.from({ length: phases }, (_, i) => ({ index: i, title: `Phase ${i + 1}` })), agents },
  };
  return buildAgentsView({ tasks: [t], now: NOW }).scope!;
}

const twoPerPhase = (phases: number) => scope(Array.from({ length: phases * 2 }, (_, i) => slot(i, Math.floor(i / 2))), phases);
const cards = (items: GraphItem[]) => items.filter((i) => i.kind === 'card');

describe('density and Fit', () => {
  it('520 px: the rail', () => {
    const l = layoutGraph({ scope: twoPerPhase(3), width: 520, height: 700 });
    expect(l.density).toBe('rail');
    expect(l.fitScale).toBe(1);
    expect(l.columns.map((c) => c.header.h)).toEqual([30, 30, 30]);
    expect(cards(l.columns[0]!.items).map((i) => i.rect.h)).toEqual([52, 52]);
  });

  it('832 px: lead + 2 phases stay full at ≈85 %; lead + 3 phases go compact at ≈77 %', () => {
    const two = layoutGraph({ scope: twoPerPhase(2), width: 832, height: 800 });
    expect(two.density).toBe('full');
    expect(two.world.w).toBe(936);
    expect(two.fitScale).toBeCloseTo(0.855, 2);
    expect(fitZoom(two)).toBeCloseTo(0.855, 2);
    const three = layoutGraph({ scope: twoPerPhase(3), width: 832, height: 800 });
    expect(three.density).toBe('compact');
    expect(three.world.w).toBe(1040);
    expect(three.fitScale).toBeCloseTo(0.77, 2);
  });

  it('1352 px: lead + 3 phases full at 100 %', () => {
    const l = layoutGraph({ scope: twoPerPhase(3), width: 1352, height: 700 });
    expect(l.density).toBe('full');
    expect(l.world.w).toBe(1280);
    expect(l.fitScale).toBe(1);
    expect(cards(l.columns[0]!.items)[0]!.rect).toMatchObject({ w: FULL.cardW, h: FULL.cardH });
  });

  it('tall columns push toward compact, and Fit never goes below 75 %', () => {
    // Two phases of six agents each: no lanes (a workflow's phases read left to right), too tall for full or standard.
    const tall = scope(Array.from({ length: 12 }, (_, i) => slot(i, Math.floor(i / 6), 'running', { lastToolSummary: 'Editing a.ts' })), 2);
    const l = layoutGraph({ scope: tall, width: 1352, height: 700 });
    expect(l.density).toBe('compact');
    expect(l.columns.map((c) => c.lanes)).toEqual([1, 1]);
    expect(cards(l.columns[0]!.items)[0]!.rect).toMatchObject({ w: COMPACT.cardW, h: COMPACT.cardH });
    const wide = layoutGraph({ scope: twoPerPhase(6), width: 900, height: 800 });
    expect(wide.density).toBe('compact');
    expect(wide.fitScale).toBeLessThan(MIN_FIT_SCALE);
    expect(fitZoom(wide)).toBe(MIN_FIT_SCALE);
  });
});

describe('standard density and lanes', () => {
  // Verify the release at a 990 × 640 canvas: 1 done + 3 at work + 1 queued in the middle phase, a failure in the last.
  const working = (i: number, phase: number) => slot(i, phase, 'running', { lastToolSummary: 'Editing repeat.ts' });
  const release = () => scope([
    slot(0, 0, 'done'),
    slot(1, 1, 'done'), working(2, 1), slot(3, 1, 'queued'), working(4, 1), working(5, 1),
    slot(6, 2, 'queued'), slot(7, 2, 'queued'), working(8, 2), slot(9, 2, 'error', { error: 'Typecheck failed' }),
  ]);

  it('agents at work (and a failure) keep a shorter monitor; waiting and finished agents are rows', () => {
    const l = layoutGraph({ scope: release(), width: 990, height: 640 });
    expect(l.density).toBe('standard');
    expect(l.fitScale).toBeGreaterThanOrEqual(0.8);
    const forms = l.columns.map((c) => c.items.map((i) => (i.kind === 'card' ? `${i.form}:${i.rect.h}` : i.kind)));
    expect(forms).toEqual([
      ['row:52'],
      ['row:52', 'monitor:168', 'row:52', 'monitor:168', 'monitor:168'],
      ['row:52', 'row:52', 'monitor:168', 'monitor:168'],
    ]);
    expect(l.lead).toMatchObject({ w: STANDARD.leadW, h: STANDARD.leadH });
  });

  it('a height-bound standard graph widens its cards into the spare width, up to 300 px, at the same scale', () => {
    const narrow = layoutGraph({ scope: release(), width: 990, height: 640 });
    const wide = layoutGraph({ scope: release(), width: 1600, height: 640 });
    expect(wide.density).toBe('standard');
    expect(wide.fitScale).toBeCloseTo(narrow.fitScale, 5);
    const w = cards(wide.columns[1]!.items)[0]!.rect.w;
    expect(w).toBeGreaterThan(STANDARD.cardW);
    expect(w).toBeLessThanOrEqual(STANDARD_MAX_CARD_W);
    expect((1600 - 32) / wide.world.w).toBeGreaterThanOrEqual(wide.fitScale - 1e-9);
  });

  it('one column wraps into lanes that read top to bottom; each lane is a keyboard column; the spawn edge goes to the header', () => {
    const s = scope(Array.from({ length: 7 }, (_, i) => working(i, 0)), 1);
    const l = layoutGraph({ scope: s, width: 990, height: 640 });
    const col = l.columns[0]!;
    expect(col.lanes).toBeGreaterThan(1);
    const lanes = col.items.map((i) => i.lane);
    expect(lanes).toEqual([...lanes].sort((a, b) => a - b));   // contiguous runs, in slot order
    expect(col.rect.w).toBeGreaterThan(l.metrics.colW);
    const nav = navItems(l);
    const lane1 = nav.find((n) => n.id === col.items.find((i) => i.lane === 1)!.id)!;
    expect(lane1.col).toBe(1);
    expect(nextNavItem(nav, nav[1]!.id, 'ArrowRight')?.col).toBe(1);
    const spawn = l.edges.filter((e) => e.kind === 'spawn');
    expect(spawn).toHaveLength(1);
    expect(spawn[0]!.to).toEqual({ x: col.header.x, y: col.header.y + col.header.h / 2 });
    // A workflow's phases never wrap.
    expect(layoutGraph({ scope: release(), width: 990, height: 640 }).columns.every((c) => c.lanes === 1)).toBe(true);
  });

  it('splitLanes cuts items into contiguous lanes with the shortest tallest lane', () => {
    expect(splitLanes([168, 168, 168, 52, 52, 52], 2, 10)).toEqual([0, 0, 1, 1, 1, 1]);
    expect(splitLanes([52, 52], 4, 10)).toEqual([0, 1]);
    expect(splitLanes([10, 10, 10], 1, 10)).toEqual([0, 0, 0]);
  });
});

describe('folding', () => {
  it('done agents fold into "✓ N done" when the column still has work (or the scope is big); failed agents never fold', () => {
    const s = scope([slot(0, 0, 'done'), slot(1, 0, 'done'), slot(2, 0, 'done'), slot(3, 0, 'running'), slot(4, 0, 'error', { error: 'boom' })], 1);
    const l = layoutGraph({ scope: s, width: 1352, height: 900 });
    const items = l.columns[0]!.items;
    expect(items.map((i) => i.kind)).toEqual(['done-stack', 'card', 'card']);
    expect(items[0]).toMatchObject({ kind: 'done-stack', count: 3 });
    expect(l.columns[0]!.doneFolded).toBe(true);
    // The user can open the stack.
    const open = layoutGraph({ scope: s, width: 1352, height: 900, doneOpen: { [s.columns[0]!.key]: true } });
    expect(open.columns[0]!.items.map((i) => i.kind)).toEqual(['card', 'card', 'card', 'card', 'card']);
    // A small scope whose column is all done keeps its cards; one done agent never folds by default.
    const small = scope([slot(0, 0, 'done'), slot(1, 0, 'done'), slot(2, 1, 'running')], 2);
    expect(layoutGraph({ scope: small, width: 1352, height: 900 }).columns[0]!.items.map((i) => i.kind)).toEqual(['card', 'card']);
  });

  it('queued ghosts past the first three fold into "+N queued"', () => {
    const s = scope(Array.from({ length: 7 }, (_, i) => slot(i, 0, 'queued')), 1);
    const l = layoutGraph({ scope: s, width: 1352, height: 900 });
    expect(l.columns[0]!.items.map((i) => i.kind)).toEqual(['card', 'card', 'card', 'queued-stack']);
    expect(l.columns[0]!.items[3]).toMatchObject({ count: 4 });
    const open = layoutGraph({ scope: s, width: 1352, height: 900, queuedOpen: [s.columns[0]!.key] });
    expect(cards(open.columns[0]!.items)).toHaveLength(7);
  });

  it('30 agents (3 × 10): at most 9 cards on screen, compact at 832 and at 1352 when the height demands it', () => {
    const agents: WorkflowAgentView[] = [];
    for (let i = 0; i < 10; i++) agents.push(slot(i, 0, 'done', { cached: i < 2 }));
    for (let i = 10; i < 20; i++) agents.push(slot(i, 1, i < 14 ? 'done' : i < 18 ? 'running' : i === 18 ? 'error' : 'queued', i === 18 ? { error: 'x' } : {}));
    for (let i = 20; i < 30; i++) agents.push(slot(i, 2, 'queued'));
    const s = scope(agents, 3);
    // Running slots with no activity yet are "starting": standard density draws them as rows, so at 1352 the picture fits standard.
    for (const [width, density] of [[832, 'compact'], [1352, 'standard']] as const) {
      const l = layoutGraph({ scope: s, width, height: 700 });
      expect(l.density).toBe(density);
      expect(l.columns.map((c) => c.items.map((i) => (i.kind === 'card' ? 'card' : `${i.kind}:${i.count}`)))).toEqual([
        ['done-stack:10'],
        ['done-stack:4', 'card', 'card', 'card', 'card', 'card', 'card'],
        ['card', 'card', 'card', 'queued-stack:7'],
      ]);
      expect(l.columns.flatMap((c) => cards(c.items))).toHaveLength(9);
    }
  });
});

describe('edges and ports', () => {
  it('spawn edges run from the lead\'s right-middle port to each card\'s left-middle port; sequence edges header to header', () => {
    const s = twoPerPhase(3);
    const l = layoutGraph({ scope: s, width: 1352, height: 700 });
    const leadPort = { x: l.lead.x + l.lead.w, y: l.lead.y + l.lead.h / 2 };
    const spawn = l.edges.filter((e) => e.kind === 'spawn');
    expect(spawn).toHaveLength(2);
    const first = cards(l.columns[0]!.items);
    spawn.forEach((e, i) => {
      expect(e.from).toEqual(leadPort);
      expect(e.to).toEqual({ x: first[i]!.rect.x, y: first[i]!.rect.y + first[i]!.rect.h / 2 });
      const dx = 0.5 * Math.abs(e.to.x - e.from.x);
      expect(e.d).toBe(`M ${e.from.x} ${e.from.y} C ${e.from.x + dx} ${e.from.y}, ${e.to.x - dx} ${e.to.y}, ${e.to.x} ${e.to.y}`);
    });
    const seq = l.edges.filter((e) => e.kind === 'sequence');
    expect(seq).toHaveLength(2);
    expect(seq[0]!.from).toEqual({ x: l.columns[0]!.header.x + l.columns[0]!.header.w, y: l.columns[0]!.header.y + l.columns[0]!.header.h / 2 });
    expect(seq[0]!.to).toEqual({ x: l.columns[1]!.header.x, y: l.columns[1]!.header.y + l.columns[1]!.header.h / 2 });
    expect(seq[0]!.mid).toEqual({ x: (seq[0]!.from.x + seq[0]!.to.x) / 2, y: seq[0]!.from.y });
  });

  it('a first column with more than four cards gets one edge, to its header', () => {
    const s = scope(Array.from({ length: 5 }, (_, i) => slot(i, 0)), 2);
    const l = layoutGraph({ scope: s, width: 1600, height: 1600 });
    const spawn = l.edges.filter((e) => e.kind === 'spawn');
    expect(spawn).toHaveLength(1);
    expect(spawn[0]!.to).toEqual({ x: l.columns[0]!.header.x, y: l.columns[0]!.header.y + l.columns[0]!.header.h / 2 });
    expect(spawn[0]!.state).toBe('active');
  });
});

describe('keyboard order', () => {
  it('the lead is column −1; arrows move within and across columns by the nearest height; Home and End', () => {
    const s = scope([slot(0, 0), slot(1, 0), slot(2, 1)], 2);
    const l = layoutGraph({ scope: s, width: 1352, height: 900 });
    const nav = navItems(l);
    expect(nav.map((n) => n.id)).toEqual(['lead', 'node:wf#0', 'node:wf#1', 'node:wf#2']);
    expect(nextNavItem(nav, 'lead', 'ArrowRight')?.id).toBe('node:wf#0');
    expect(nextNavItem(nav, 'node:wf#0', 'ArrowDown')?.id).toBe('node:wf#1');
    expect(nextNavItem(nav, 'node:wf#1', 'ArrowDown')).toBeUndefined();
    expect(nextNavItem(nav, 'node:wf#1', 'ArrowRight')?.id).toBe('node:wf#2');
    expect(nextNavItem(nav, 'node:wf#2', 'ArrowLeft')?.id).toBe('node:wf#0');
    expect(nextNavItem(nav, 'node:wf#0', 'ArrowLeft')?.id).toBe('lead');
    expect(nextNavItem(nav, 'node:wf#1', 'Home')?.id).toBe('lead');
    expect(nextNavItem(nav, 'lead', 'End')?.id).toBe('node:wf#2');
  });
});
