// @vitest-environment jsdom
// The Night shift at its edges (DESIGN §6.1 "Agents view styles"): every kind of screen a desk can show is painted without a crash and
// without a made-up value ("undefined", "NaN"), a desk's texture is repainted only when what it shows changes, and the room, its
// seats and its HUD hold up with no agents, one, a workflow with no phases, forty agents, and activity for an agent the task list
// does not know. The desk screens are canvas 2D, which jsdom does not have: they paint onto a recording context here, and what they
// would draw is read back as text. Placeholder data only (Harbor).
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AgentActivity } from '@shared/transcript/agentActivity';
import type { BackgroundTask, WorkflowAgentView } from '@shared/transcript/background';
import { buildAgentsView, type AgentNode, type AgentsScope, type ScreenModel } from '../../../../../src/renderer/src/components/session/agents/agentsViewModel';
import {
  SCREEN_BAR_H, SCREEN_FOOT_H, SCREEN_H, SCREEN_ROW_H, SCREEN_ROWS, SCREEN_ROWS_GAP,
} from '../../../../../src/renderer/src/components/session/agents/monitor/screenGeometry';
import { screenLines } from '../../../../../src/renderer/src/components/session/agents/monitor/screenLines';
import { OfficeCloseup } from '../../../../../src/renderer/src/components/session/agents/office/hud/OfficeCloseup';
import { OfficeHud } from '../../../../../src/renderer/src/components/session/agents/office/hud/OfficeHud';
import type { DeskAnchor } from '../../../../../src/renderer/src/components/session/agents/office/hud/hudStore';
import { deskLayout } from '../../../../../src/renderer/src/components/session/agents/office/officeLayout';
import { officeSummary } from '../../../../../src/renderer/src/components/session/agents/office/officeModel';
import { assignSeats, deskCapacity, OFFICE_MAX_DESKS } from '../../../../../src/renderer/src/components/session/agents/office/officeSeats';
import { drawScreen, FALLBACK_PALETTE, screenSignature } from '../../../../../src/renderer/src/components/session/agents/office/screens/drawScreen';
import { installDomShims } from '../fixtures';
import { NOW, RUN, manyAgents, workflowTask } from './fixtures';

beforeAll(installDomShims);
afterEach(cleanup);

/** A 2D context that records the text it is asked to draw (11 px per character, for the fitting). */
class RecordingContext {
  texts: string[] = [];
  font = '';
  fillStyle: string | CanvasGradient = '';
  strokeStyle = '';
  lineWidth = 1;
  lineCap = 'butt';
  lineJoin = 'miter';
  textAlign = 'left';
  textBaseline = 'alphabetic';
  measureText(t: string) {
    return { width: t.length * 11 };
  }
  fillText(t: string) {
    this.texts.push(t);
  }
  fillRect() {}
  beginPath() {}
  arc() {}
  fill() {}
  stroke() {}
  moveTo() {}
  lineTo() {}
  setLineDash() {}
  save() {}
  restore() {}
}

function paint(node: AgentNode, now = NOW): string[] {
  const ctx = new RecordingContext();
  drawScreen(ctx as unknown as CanvasRenderingContext2D, node, now, FALLBACK_PALETTE);
  return ctx.texts;
}

const tool = (agentId: string, t: Partial<AgentActivity> & Pick<AgentActivity, 'state'>): AgentActivity => ({
  agentId, runId: RUN, updatedAt: NOW - 2_000, recent: [], ...t,
});

/** One agent per kind of screen a live run can show. */
const LIVE: WorkflowAgentView[] = [
  { index: 0, label: 'Queued sweep', phaseIndex: 0, phaseTitle: 'Implement', state: 'queued', queuedAt: NOW - 42_000 },
  { index: 1, label: 'Starting sweep', phaseIndex: 0, phaseTitle: 'Implement', agentId: 'a-start', state: 'running', startedAt: NOW - 3_000 },
  { index: 2, label: 'Schedule writer', phaseIndex: 0, phaseTitle: 'Implement', agentId: 'a-edit', state: 'running', startedAt: NOW - 90_000 },
  { index: 3, label: 'Test runner', phaseIndex: 1, phaseTitle: 'Verify', agentId: 'a-bash', state: 'running', startedAt: NOW - 90_000 },
  { index: 4, label: 'Dues reader', phaseIndex: 1, phaseTitle: 'Verify', agentId: 'a-read', state: 'running', startedAt: NOW - 90_000 },
  { index: 5, label: 'Berth search', phaseIndex: 1, phaseTitle: 'Verify', agentId: 'a-grep', state: 'running', startedAt: NOW - 90_000 },
  { index: 6, label: 'Tracker sync', phaseIndex: 1, phaseTitle: 'Verify', agentId: 'a-mcp', state: 'running', startedAt: NOW - 90_000 },
  { index: 7, label: 'Tide notes', phaseIndex: 1, phaseTitle: 'Verify', agentId: 'a-prose', state: 'running', startedAt: NOW - 90_000, lastToolName: 'Read', lastToolSummary: 'Reading the tide tables', lastProgressAt: NOW - 8_000 },
  { index: 8, label: 'Planner', phaseIndex: 2, phaseTitle: 'Review', agentId: 'a-think', state: 'running', startedAt: NOW - 90_000 },
  { index: 9, label: 'Stalled check', phaseIndex: 2, phaseTitle: 'Review', agentId: 'a-idle', state: 'running', startedAt: NOW - 900_000 },
  { index: 10, label: 'Reporter', phaseIndex: 2, phaseTitle: 'Review', agentId: 'a-wrap', state: 'running', startedAt: NOW - 90_000 },
  { index: 11, label: 'Berth types', phaseIndex: 2, phaseTitle: 'Review', agentId: 'a-done', state: 'done', startedAt: NOW - 300_000, durationMs: 112_000, toolCalls: 7, tokens: 9_100 },
  { index: 12, label: 'Type checker', phaseIndex: 2, phaseTitle: 'Review', agentId: 'a-fail', state: 'error', error: 'Typecheck failed\nsrc/berths/schedule.ts(4,1): error TS2322' },
];

const LIVE_ACTIVITY: AgentActivity[] = [
  tool('a-edit', {
    state: 'tool',
    current: {
      toolUseId: 't-edit', tool: 'Edit', target: 'src/berths/schedule.ts', status: 'running', at: NOW - 1_000, text: 'edit src/berths/schedule.ts',
      preview: { kind: 'edit', path: 'src/berths/schedule.ts', additions: 1, deletions: 1, hunks: [{ oldStart: 3, oldLines: 1, newStart: 3, newLines: 1, lines: [' keep', '-old', '+new'] }] },
    },
  }),
  tool('a-bash', {
    state: 'tool',
    current: {
      toolUseId: 't-bash', tool: 'Bash', target: 'npm test', status: 'ok', at: NOW - 20_000, endedAt: NOW - 2_000, text: 'bash npm test',
      preview: { kind: 'bash', command: 'npm test', output: 'Tests  1 failed | 14 passed (15)', outputLines: 1, test: { framework: 'vitest', passed: 14, failed: 1 } },
    },
    testSummary: { framework: 'vitest', passed: 14, failed: 1, at: NOW - 2_000 },
  }),
  tool('a-read', {
    state: 'tool',
    current: { toolUseId: 't-read', tool: 'Read', target: 'src/berths/dues.ts', status: 'running', at: NOW - 1_000, text: 'read src/berths/dues.ts', preview: { kind: 'read', path: 'src/berths/dues.ts', startLine: 40, endLine: 70, totalLines: 212 } },
  }),
  tool('a-grep', {
    state: 'tool',
    current: { toolUseId: 't-grep', tool: 'Grep', target: 'draft', status: 'ok', at: NOW - 1_000, endedAt: NOW - 500, text: 'grep draft', preview: { kind: 'search', tool: 'Grep', pattern: 'draft', meta: '2 matches', lines: ['src/berths/a.ts', 'src/berths/b.ts'] } },
  }),
  tool('a-mcp', { state: 'tool', current: { toolUseId: 't-mcp', tool: 'mcp__tracker__get_issue', target: 'HAR-12', status: 'running', at: NOW - 1_000, text: 'tracker get_issue HAR-12' } }),
  tool('a-think', { state: 'thinking' }),
  tool('a-idle', { state: 'idle', updatedAt: NOW - 400_000 }),
  tool('a-wrap', { state: 'done' }),
  // An agent the task list does not know (a transcript from another run): it must not appear anywhere.
  tool('agent-unknown', { state: 'tool', current: { toolUseId: 't-x', tool: 'Bash', target: 'rm -rf build', status: 'running', at: NOW, text: 'bash rm -rf build' } }),
];

function scopeFor(agents: WorkflowAgentView[], activity: AgentActivity[] = [], p: Partial<BackgroundTask> = {}): AgentsScope {
  const scope = buildAgentsView({ tasks: [workflowTask(agents, p)], activity, now: NOW }).scope;
  if (!scope) throw new Error('no scope');
  return scope;
}

const ALL_KINDS: ScreenModel['kind'][] = [
  'queued', 'starting', 'edit', 'bash', 'read', 'search', 'tool', 'prose', 'thinking', 'quiet', 'wrapping', 'paused', 'done', 'failed', 'halted',
];

describe('desk screens', () => {
  const live = scopeFor(LIVE, LIVE_ACTIVITY);
  const paused = scopeFor(LIVE.slice(1, 3), [], { status: 'paused' });
  const stopped = scopeFor(LIVE.slice(1, 3), [], { status: 'stopped' });
  const nodes = [...live.nodes, ...paused.nodes, ...stopped.nodes];

  it('paints every kind of screen, with no made-up value', () => {
    expect(new Set(nodes.map((n) => n.screen.kind))).toEqual(new Set(ALL_KINDS));
    for (const n of nodes) {
      const texts = paint(n);
      expect(texts.length, n.screen.kind).toBeGreaterThan(0);
      expect(texts.filter((t) => /undefined|NaN|\[object/.test(t)), n.screen.kind).toEqual([]);
      expect(texts.join('\n'), n.screen.kind).toContain(n.name);
    }
  });

  it('shows a read as its path and range, the edit\'s own rows, and test counts only from the run on screen', () => {
    const byName = (name: string) => paint(nodes.find((n) => n.name === name)!).join('\n');
    expect(byName('Dues reader')).toContain('Lines 40–70 of 212');
    expect(byName('Schedule writer')).toMatch(/old[\s\S]*new/);
    expect(byName('Test runner')).toContain('14 passed, 1 failed');
    for (const name of ['Schedule writer', 'Dues reader', 'Berth search', 'Planner', 'Tracker sync']) expect(byName(name)).not.toMatch(/passed|failed/);
    expect(byName('Type checker')).toContain('Typecheck failed');
  });

  it('never paints an agent the task list does not know', () => {
    expect(nodes.flatMap((n) => paint(n)).join('\n')).not.toContain('rm -rf build');
  });

  it('the close-up\'s crisp monitor shows the rows the texture paints: a long output\'s same tail, and its test line (L1)', () => {
    // A command whose output is longer than any screen, with the run's test counts under it.
    const output = Array.from({ length: 40 }, (_, i) => `berths ${String(i + 1).padStart(2, '0')} ok`).join('\n');
    const long = scopeFor(
      [{ index: 0, label: 'Long runner', phaseIndex: 1, phaseTitle: 'Verify', agentId: 'a-long', state: 'running', startedAt: NOW - 90_000 }],
      [tool('a-long', {
        state: 'tool',
        current: {
          toolUseId: 't-long', tool: 'Bash', target: 'npm test', status: 'running', at: NOW - 5_000, text: 'bash npm test',
          preview: { kind: 'bash', command: 'npm test', output, outputLines: 40, test: { framework: 'vitest', passed: 14, failed: 1 } },
        },
      })],
    );
    const node = long.nodes[0]!;
    expect(node.screen.kind).toBe('bash');

    // One row count for both painters, and it fits the DOM body: 640 − 64 bar − 44 footer − 12 gap.
    expect(SCREEN_ROWS).toBe(18);
    expect(SCREEN_ROWS * SCREEN_ROW_H).toBeLessThanOrEqual(SCREEN_H - SCREEN_BAR_H - SCREEN_FOOT_H - SCREEN_ROWS_GAP);

    const expected = screenLines(node.screen, SCREEN_ROWS, NOW).rows.map((r) => r.text);
    expect(expected).toHaveLength(SCREEN_ROWS);
    expect(expected[0]).toBe('$ npm test');
    expect(expected.at(-1)).toMatch(/^✗ 14 passed, 1 failed/);

    // The texture paints exactly these rows (in order, the test line last).
    const painted = paint(node, NOW);
    const paintedRows = painted.filter((t) => expected.includes(t));
    expect(paintedRows).toEqual(expected);
    expect(painted).not.toContain('berths 24 ok');   // the line before the shared 16-line tail

    // The DOM overlay lays out the same rows: same count, same first output line, and the test line as its last row.
    render(
      <div className="mux-stage relative">
        <OfficeCloseup
          node={node} scope={long} quad={[[300, 120], [890, 170], [860, 560], [310, 470]]} settled now={NOW}
          onBack={() => undefined} onOpenTranscript={() => undefined} onStop={async () => undefined}
        />
      </div>,
    );
    const monitor = screen.getByTestId('office-closeup-monitor');
    const domRows = [...monitor.querySelectorAll('[data-row]')].map((e) => e.textContent);
    expect(domRows).toEqual(expected);
    expect(monitor.textContent).not.toContain('berths 24 ok');
  });

  it('asks for a repaint only when what the screen shows changes', () => {
    const at = (name: string, now: number) => screenSignature(nodes.find((n) => n.name === name)!, now);
    // A finished agent's screen is still: its texture is uploaded once.
    expect(at('Berth types', NOW)).toBe(at('Berth types', NOW + 5_000));
    expect(at('Type checker', NOW)).toBe(at('Type checker', NOW + 5_000));
    // A queued agent's wait and a live agent's clock move.
    expect(at('Queued sweep', NOW)).not.toBe(at('Queued sweep', NOW + 5_000));
    const writer = nodes.find((n) => n.name === 'Schedule writer')!;
    expect(screenSignature(writer, NOW)).toBe(screenSignature(writer, NOW));
  });
});

describe('the room at its edges', () => {
  const unknownOnly: AgentActivity[] = [tool('agent-unknown', { state: 'thinking' })];
  const cases: [string, AgentsScope][] = [
    ['a workflow with no agents yet', scopeFor([])],
    ['one agent with no activity yet', scopeFor([{ index: 0, label: 'Berth types', agentId: 'a-0', state: 'running', startedAt: NOW - 1_000 }], unknownOnly)],
    ['a workflow with no phases', scopeFor([], [], { workflow: { runId: RUN, phases: [], agents: manyAgents(3).map(({ phaseIndex: _p, phaseTitle: _t, ...a }) => a) } })],
    ['forty agents', scopeFor(manyAgents(40), unknownOnly)],
  ];

  it.each(cases)('%s: seats, desks and the summary hold together at every stage width', (_, scope) => {
    for (const width of [0, 520, 990, 1600]) {
      const cap = deskCapacity(width);
      const seats = assignSeats(scope.nodes, undefined, cap);
      expect(seats.deskCount).toBe(Math.min(cap, OFFICE_MAX_DESKS, scope.nodes.length));
      expect(seats.hidden.length).toBe(scope.nodes.length - seats.deskCount);
      expect(new Set(seats.order).size).toBe(seats.deskCount);
      expect([...seats.seats.values()].every((s) => s >= 0 && s < seats.deskCount)).toBe(true);
      expect(deskLayout(seats.deskCount)).toHaveLength(seats.deskCount);
      expect(officeSummary(scope, seats.hidden.length)).not.toMatch(/undefined|NaN/);
    }
  });

  it.each(cases)('%s: the HUD has a tag per desk, "+N more" only for the rest, and a phase strip', (_, scope) => {
    const seats = assignSeats(scope.nodes, undefined, 8);
    const anchors: Record<string, DeskAnchor> = {};
    seats.order.forEach((k, i) => {
      anchors[k] = { x: 100 + i * 150, y: 400, depth: 5, visible: true, quad: [[90, 410], [190, 410], [190, 470], [90, 470]] };
    });
    render(
      <div className="mux-stage relative">
        <OfficeHud scope={scope} seats={seats} anchors={anchors} width={1400} height={800} now={NOW} moving={false} onHover={() => undefined} onOpen={() => undefined} onOpenInGraph={() => undefined} />
      </div>,
    );
    expect(within(screen.getByRole('list', { name: 'Agents at their desks' })).queryAllByRole('button')).toHaveLength(seats.deskCount);
    if (seats.hidden.length > 0) expect(screen.getByTestId('office-more').textContent).toContain(`+${seats.hidden.length} more agents`);
    else expect(screen.queryByTestId('office-more')).toBeNull();
    if (scope.nodes.length === 0) expect(screen.getByRole('status').textContent).toMatch(/No agents have started/);
    const strip = screen.getByTestId('office-phase-strip');
    expect(within(strip).getAllByTestId('office-phase').length).toBeGreaterThan(0);
    expect(strip.textContent).not.toMatch(/undefined|NaN/);
    expect(document.body.textContent).not.toContain('agent-unknown');
  });
});
