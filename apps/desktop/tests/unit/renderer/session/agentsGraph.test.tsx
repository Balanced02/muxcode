// @vitest-environment jsdom
// The Agents tab's Graph view (DESIGN §6.1 "Agents view styles", Live graph; ARCHITECTURE §5.8e): the lead, one list per phase and
// its cards with their accessible labels, queued agents as ghosts, the "✓ N done" stack, arrow-key roving, the big monitor panel
// (a live diff from the seeded activity, the Transcript tab's agentTranscript call, Esc captured before the session sees it), the
// per-agent Stop that only a standalone live chat agent gets, test counts only from a testSummary, no step or slot wording, and the
// density the measured size picks (full, standard, compact, rail). The tab's size comes from a stubbed ResizeObserver. Placeholder data only (Harbor).
// Zoom and pan (DESIGN §6.1 Zoom, the owner's Z1–Z7): real WheelEvents (⌘, Ctrl, Shift; deltaMode 0 and 1; Chromium's notch and trackpad
// deltas, wheelDelta set on the event as Chromium would), one frame's events applied together, the zoom keys and the live region, a
// double-click, left and middle drags, the 25–200 % range, the readout's reset, auto-Fit, reduced motion and Settings › Mouse wheel.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountModel, AppSettings } from '@shared/models';
import type { AgentActivity } from '@shared/transcript/agentActivity';
import type { BackgroundTask } from '@shared/transcript/background';
import { AgentsTab } from '../../../../src/renderer/src/components/session/agents/AgentsTab';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAgentsViewStore } from '../../../../src/renderer/src/state/agentsViewStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useBackgroundStore } from '../../../../src/renderer/src/state/backgroundStore';
import { zoomKey } from '../../../../src/renderer/src/components/session/agents/graph/useGraphKeyboard';
import { ZOOM_HINT } from '../../../../src/renderer/src/components/session/agents/graph/ZoomControls';
import { installDomShims } from './fixtures';

const CONV = 'conv-agents-graph';
const NOW = Date.now();
const RUN = 'run-berth';

/** The size every measured element reports (the Graph root and the header bar). */
let size = { width: 1352, height: 800 };

const workflow = (p: Partial<BackgroundTask> = {}): BackgroundTask => ({
  id: 'wf-berth', kind: 'workflow', status: 'running', background: true, source: 'live',
  title: 'Berth allocator overhaul', name: 'Berth allocator overhaul', startedAt: NOW - 360_000,
  summary: 'Rework berth allocation and verify it.',
  workflow: {
    runId: RUN,
    phases: [{ index: 0, title: 'Implement' }, { index: 1, title: 'Review' }, { index: 2, title: 'Verify' }],
    agents: [
      { index: 0, label: 'Berth types', phaseIndex: 0, phaseTitle: 'Implement', agentId: 'agent-bt', state: 'done', startedAt: NOW - 350_000, durationMs: 112_000, toolCalls: 7, tokens: 9_100 },
      { index: 1, label: 'Schedule writer', phaseIndex: 0, phaseTitle: 'Implement', agentId: 'agent-sw', state: 'running', model: 'sonnet', startedAt: NOW - 134_000, toolCalls: 12, tokens: 18_400 },
      { index: 2, label: 'Harbour dues', phaseIndex: 0, phaseTitle: 'Implement', agentId: 'agent-hd', state: 'done', startedAt: NOW - 340_000, durationMs: 60_000, toolCalls: 4, tokens: 5_000 },
      { index: 3, label: 'Code reviewer', phaseIndex: 1, phaseTitle: 'Review', agentId: 'agent-cr', state: 'running', agentType: 'code-reviewer', model: 'opus', startedAt: NOW - 90_000, toolCalls: 3 },
      { index: 4, label: 'Test runner', phaseIndex: 2, phaseTitle: 'Verify', agentId: 'agent-tr', state: 'running', startedAt: NOW - 150_000, toolCalls: 15 },
      { index: 5, label: 'Type checker', phaseIndex: 2, phaseTitle: 'Verify', state: 'queued', queuedAt: NOW - 42_000 },
    ],
  },
  ...p,
});

/** A standalone sub-agent in a live chat session: the only kind with its own Stop. */
const subAgent: BackgroundTask = {
  id: 'agent-tide', kind: 'agent', status: 'running', background: true, source: 'live', title: 'Tide table import',
  agentType: 'Explore', model: 'haiku', startedAt: NOW - 30_000,
};

const ACTIVITY: AgentActivity[] = [
  {
    agentId: 'agent-sw', runId: RUN, state: 'tool', updatedAt: NOW - 1_000, recent: [],
    current: {
      toolUseId: 'toolu_sw_edit', tool: 'Edit', target: 'src/berths/schedule.ts', status: 'running', at: NOW - 1_000, text: 'edit src/berths/schedule.ts',
      preview: {
        kind: 'edit', path: 'src/berths/schedule.ts', additions: 2, deletions: 1,
        hunks: [{ oldStart: 31, oldLines: 2, newStart: 31, newLines: 3, lines: [' const free = berths', '-  .filter((b) => b.length >= vessel.length);', '+  .filter((b) => b.length >= vessel.loa)', '+  .filter((b) => b.draft >= vessel.draft);'] }],
      },
    },
  },
  {
    agentId: 'agent-cr', runId: RUN, state: 'tool', updatedAt: NOW - 2_000, recent: [],
    current: { toolUseId: 'toolu_cr_lint', tool: 'Bash', target: 'npm run lint', status: 'running', at: NOW - 2_000, text: 'bash npm run lint', preview: { kind: 'bash', command: 'npm run lint' } },
  },
  {
    // The run on screen finished (endedAt === testSummary.at) and the agent is reading its output.
    agentId: 'agent-tr', runId: RUN, state: 'thinking', updatedAt: NOW - 3_000,
    recent: [{ toolUseId: 'toolu_tr_test', tool: 'Bash', target: 'npm test -- berths', status: 'ok', at: NOW - 20_000, endedAt: NOW - 3_000 }],
    current: {
      toolUseId: 'toolu_tr_test', tool: 'Bash', target: 'npm test -- berths', status: 'ok', at: NOW - 20_000, endedAt: NOW - 3_000, text: 'bash npm test -- berths',
      preview: { kind: 'bash', command: 'npm test -- berths', output: 'Tests  1 failed | 14 passed (15)', outputLines: 1, test: { framework: 'vitest', passed: 14, failed: 1 } },
    },
    testSummary: { framework: 'vitest', passed: 14, failed: 1, at: NOW - 3_000 },
  },
];

let tasks: BackgroundTask[] = [];

class SizedResizeObserver {
  constructor(private cb: ResizeObserverCallback) {}
  observe(el: Element) {
    this.cb([{ target: el, contentRect: { width: size.width, height: size.height } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  unobserve() {}
  disconnect() {}
}

beforeAll(installDomShims);

beforeEach(() => {
  size = { width: 1352, height: 800 };
  vi.stubGlobal('ResizeObserver', SizedResizeObserver);
  tasks = [workflow()];
  useBackgroundStore.setState({ byConv: {}, requested: {} });
  useAgentsViewStore.setState({ byConv: {}, office: { losses: 0 } });
  useAppStore.setState({ settings: { agentsView: 'graph' } as AppSettings });
  vi.spyOn(api, 'onEvent').mockReturnValue(() => {});
  vi.spyOn(api.conversations, 'backgroundTasks').mockImplementation(async () => tasks);
  vi.spyOn(api.conversations, 'stopBackgroundTask').mockResolvedValue(undefined);
  vi.spyOn(api.conversations, 'watchAgents').mockImplementation(async () => ACTIVITY);
  vi.spyOn(api.conversations, 'unwatchAgents').mockResolvedValue(undefined);
  vi.spyOn(api.conversations, 'agentTranscript').mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function renderGraph() {
  const r = render(<AgentsTab conversationId={CONV} account={{ alias: 'claude-work', color: '#8C7AE6' }} chosenModel="opus" />);
  await screen.findByTestId('agents-graph');
  // The seed has landed once the Schedule writer's card says it is writing.
  await screen.findByRole('button', { name: /^Schedule writer, Writing, Editing schedule\.ts/ });
  return r;
}
const card = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name},`) });
const panel = () => screen.getByTestId('monitor-panel');

describe('Agents Graph', () => {
  it('draws the lead, one list per phase and its cards, with their accessible labels', async () => {
    await renderGraph();
    expect(screen.getByTestId('agents-graph').getAttribute('data-density')).toBe('full');
    expect(screen.getByRole('group', { name: 'Agents graph: Berth allocator overhaul' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Lead session, Orchestrating: Orchestrating Berth allocator overhaul. Agents 6 so far.' })).toBeTruthy();
    const lead = screen.getByTestId('lead-node');
    expect(lead.textContent).toContain('claude-work');
    expect(lead.textContent).toContain('opus');
    expect(lead.textContent).toContain('6 so far');

    const implement = screen.getByRole('list', { name: 'Phase 1 Implement, 2 of 3 done so far' });
    expect(screen.getByRole('list', { name: 'Phase 2 Review, 0 of 1 done so far' })).toBeTruthy();
    const verify = screen.getByRole('list', { name: 'Phase 3 Verify, 0 of 2 done so far' });
    // Every item is a list item holding one button.
    for (const item of within(verify).getAllByRole('listitem')) expect(within(item).getAllByRole('button')).toHaveLength(1);

    const writer = within(implement).getByRole('button', { name: 'Schedule writer, Writing, Editing schedule.ts +2 −1' });
    expect(document.getElementById(writer.getAttribute('aria-describedby')!)?.textContent).toBe('sonnet');
    // The generic workflow agent type is hidden; a named one shows.
    expect(card('Code reviewer').textContent).toContain('code-reviewer · opus');
    // The card's mini monitor shows the live diff (decorative: the label above is the accessible text).
    expect(writer.querySelectorAll('[data-row="add"]')).toHaveLength(2);
    expect(writer.querySelectorAll('[data-row="del"]')).toHaveLength(1);
    expect(writer.textContent).toContain('12 tool calls');
    expect(writer.textContent).toContain('18.4k tok');
    expect(writer.textContent).toContain('LIVE');
  });

  it("names the lead's model as the header pill does: the chosen row's name, never the id it runs or a stored opus[1m]", async () => {
    // CLI 2.1.284's lineup: each row names the id it runs (TF 5.6).
    const models: AccountModel[] = [
      { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)' },
      { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus' },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet' },
    ];
    const account = { alias: 'claude-work', color: '#8C7AE6', models };
    const whoLines = () => [...screen.getByTestId('lead-node').querySelectorAll('span.font-mono')].map((e) => e.textContent);
    const r = render(<AgentsTab conversationId={CONV} account={account} chosenModel="sonnet" runningModel="claude-sonnet-5-5" />);
    await screen.findByTestId('lead-node');
    expect(whoLines()).toEqual(['claude-work', 'Sonnet']);
    r.rerender(<AgentsTab conversationId={CONV} account={account} chosenModel="opus[1m]" runningModel="claude-opus-5-5[1m]" />);
    expect(whoLines()).toEqual(['claude-work', 'Opus']);
    r.rerender(<AgentsTab conversationId={CONV} account={account} runningModel="claude-opus-5-5" />);
    expect(whoLines()).toEqual(['claude-work', 'Default']);
  });

  it('a queued agent is a ghost card; two done agents fold into a stack that opens and closes', async () => {
    await renderGraph();
    const ghost = card('Type checker');
    expect(ghost.getAttribute('data-state')).toBe('queued');
    expect(ghost.className).toContain('border-dashed');
    // Queued 42 s before the test's clock; a loaded machine may render a second or two later.
    // 0:42 when the fixture was built; a loaded full-suite run can take longer than that to get here, so any m:ss past 0:42.
    expect(ghost.getAttribute('aria-label')).toMatch(/^Type checker, Queued, Queued for (0:4[2-9]|0:5\d|[1-9]\d*:\d\d)$/);

    // Implement has two done agents beside a working one: they fold by default.
    expect(screen.queryByRole('button', { name: /^Berth types,/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '2 done, show them' }));
    expect(card('Berth types').getAttribute('data-state')).toBe('done');
    expect(card('Harbour dues')).toBeTruthy();
    expect(card('Berth types').textContent).toContain('Finished in 1m 52s');
    fireEvent.click(screen.getByRole('button', { name: 'Hide 2 done' }));
    expect(screen.queryByRole('button', { name: /^Berth types,/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show 2 done' })).toBeTruthy();
  });

  it('roves with the arrow keys, and the focused card opens its monitor panel', async () => {
    await renderGraph();
    const lead = screen.getByTestId('lead-node');
    // One tab stop for the whole graph: the lead first.
    expect(lead.tabIndex).toBe(0);
    expect(card('Schedule writer').tabIndex).toBe(-1);
    lead.focus();
    // Right: the item nearest in height in the next column (the working card, not the done stack above it).
    fireEvent.keyDown(lead, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(card('Schedule writer'));
    expect(card('Schedule writer').tabIndex).toBe(0);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '2 done, show them' }));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(card('Code reviewer'));
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement).toBe(card('Type checker'));
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement).toBe(lead);
    // No chords: ⌘ + arrow is not the graph's.
    fireEvent.keyDown(lead, { key: 'ArrowRight', metaKey: true });
    expect(document.activeElement).toBe(lead);

    fireEvent.keyDown(lead, { key: 'ArrowRight' });
    const focused = document.activeElement as HTMLElement;
    // A real <button>: Enter and Space activate it natively (a click).
    expect(focused.tagName).toBe('BUTTON');
    fireEvent.click(focused);
    expect(panel().getAttribute('aria-label')).toBe('Monitor: Schedule writer');
    expect(useAgentsViewStore.getState().byConv[CONV]?.openKey).toBe('wf-berth#1');
  });

  it('the Live monitor shows the diff from the seeded activity; the Transcript tab fetches by run, agent and task', async () => {
    await renderGraph();
    fireEvent.click(card('Schedule writer'));
    const large = within(panel()).getByTestId('monitor-large');
    expect(large.getAttribute('data-screen')).toBe('edit');
    expect(large.textContent).toContain('src/berths/schedule.ts');
    expect(large.querySelectorAll('[data-kind="add"]')).toHaveLength(2);
    expect(large.querySelectorAll('[data-kind="del"]')).toHaveLength(1);
    expect(within(panel()).getByText('Read-only · watching live')).toBeTruthy();
    // The rail beside the panel lists every agent, the open one selected.
    expect(within(screen.getByRole('listbox', { name: 'Agents' })).getByRole('option', { name: /^Schedule writer,/ }).getAttribute('aria-selected')).toBe('true');

    const tabs = within(panel()).getByRole('radiogroup', { name: 'Monitor' });
    fireEvent.click(within(tabs).getByRole('radio', { name: /Transcript/ }));
    await waitFor(() =>
      expect(api.conversations.agentTranscript).toHaveBeenCalledWith(CONV, expect.objectContaining({ runId: RUN, agentId: 'agent-sw', taskId: 'wf-berth' })),
    );
    expect(await within(panel()).findByText('No transcript yet')).toBeTruthy();
    // Refresh fetches again; nothing polls.
    fireEvent.click(within(panel()).getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(api.conversations.agentTranscript).toHaveBeenCalledTimes(2));
  });

  it('Esc closes the panel before the session sees it, and focus returns to the card', async () => {
    await renderGraph();
    fireEvent.click(card('Schedule writer'));
    expect(panel()).toBeTruthy();
    const bubbled = vi.fn();
    document.addEventListener('keydown', bubbled);
    try {
      const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      act(() => {
        document.body.dispatchEvent(esc);
      });
      expect(esc.defaultPrevented).toBe(true);
      expect(bubbled).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', bubbled);
    }
    expect(screen.queryByTestId('monitor-panel')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(card('Schedule writer')));
    // With the panel closed, Esc is left alone.
    const again = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => {
      document.body.dispatchEvent(again);
    });
    expect(again.defaultPrevented).toBe(false);
  });

  it('only a standalone live chat agent has its own Stop; Esc belongs to its confirmation while that is open', async () => {
    tasks = [workflow(), subAgent];
    await renderGraph();
    // A workflow agent: no per-agent Stop (the workflow has one, in the header).
    fireEvent.click(card('Schedule writer'));
    expect(within(panel()).queryByTestId('monitor-stop')).toBeNull();
    expect(screen.getByTestId('agents-stop-workflow')).toBeTruthy();
    fireEvent.click(within(panel()).getByTestId('monitor-close'));

    useAgentsViewStore.getState().setScope(CONV, 'agents');
    fireEvent.click(await screen.findByRole('button', { name: /^Tide table import,/ }));
    fireEvent.click(within(panel()).getByTestId('monitor-stop'));
    const dialog = await screen.findByRole('dialog', { name: 'Stop agent?' });
    // Esc goes to the dialog, not to the panel under it.
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stop agent?' })).toBeNull());
    expect(screen.getByTestId('monitor-panel')).toBeTruthy();

    fireEvent.click(within(panel()).getByTestId('monitor-stop'));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Stop agent?' })).getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(api.conversations.stopBackgroundTask).toHaveBeenCalledWith(CONV, 'agent-tide'));
  });

  it('test counts only from a testSummary, and never any step or slot wording', async () => {
    await renderGraph();
    expect(card('Test runner').getAttribute('aria-label')).toBe('Test runner, Thinking, Thinking 14 passed, 1 failed');
    // A command still running has no counts.
    expect(card('Code reviewer').getAttribute('aria-label')).toBe('Code reviewer, Running, Running npm run lint');
    expect(card('Code reviewer').textContent).not.toMatch(/passed|failed/);

    fireEvent.click(card('Test runner'));
    const tests = within(panel()).getByTestId('monitor-tests');
    expect(tests.textContent).toContain('vitest');
    expect(tests.textContent).toContain('14 passed, 1 failed');
    expect(document.body.textContent).not.toMatch(/steps|slot/i);
    fireEvent.click(within(panel()).getByRole('button', { name: 'Next agent' }));
    expect(panel().getAttribute('aria-label')).toBe('Monitor: Type checker');
    expect(within(panel()).queryByTestId('monitor-tests')).toBeNull();
    fireEvent.click(within(panel()).getByRole('button', { name: 'Previous agent' }));
    fireEvent.click(within(panel()).getByRole('button', { name: 'Previous agent' }));
    expect(panel().getAttribute('aria-label')).toBe('Monitor: Code reviewer');
    expect(within(panel()).queryByTestId('monitor-tests')).toBeNull();
    expect(document.body.textContent).not.toMatch(/steps|slot/i);
  });

  it('goes standard at 1100 px: agents at work keep a four-row monitor, a queued agent is a row', async () => {
    size = { width: 1100, height: 640 };
    await renderGraph();
    expect(screen.getByTestId('agents-graph').getAttribute('data-density')).toBe('standard');
    // The writer's diff and the test runner's thinking screen, in the shorter monitor.
    expect(card('Schedule writer').querySelector('[data-screen="edit"]')).toBeTruthy();
    expect(card('Schedule writer').querySelectorAll('[data-row]').length).toBeLessThanOrEqual(4);
    expect(card('Test runner').querySelector('[data-screen]')).toBeTruthy();
    // Waiting agents are rows: no monitor, just the name and how long it has waited (0:42 when the fixture was built).
    expect(card('Type checker').querySelector('[data-screen]')).toBeNull();
    expect(card('Type checker').textContent).toMatch(/Queued for (0:4[2-9]|0:5\d|[1-9]\d*:\d\d)/);
    // The lead puts the account and the model on two lines instead of cutting the model off.
    const lead = screen.getByTestId('lead-node');
    expect([...lead.querySelectorAll('.font-mono')].map((e) => e.textContent)).toEqual(expect.arrayContaining(['claude-work', 'opus']));
  });

  it('goes compact at 832 px with three phases, and becomes a rail at 520 px', async () => {
    size = { width: 832, height: 800 };
    await renderGraph();
    expect(screen.getByTestId('agents-graph').getAttribute('data-density')).toBe('compact');
    // Compact cards drop the mini monitor.
    expect(card('Schedule writer').querySelector('[data-screen]')).toBeNull();
    cleanup();

    size = { width: 520, height: 800 };
    await renderGraph();
    expect(screen.getByTestId('agents-graph').getAttribute('data-density')).toBe('rail');
    expect(screen.getByTestId('graph-rail').getAttribute('data-mode')).toBe('graph');
    expect(screen.queryByTestId('graph-viewport')).toBeNull();
    expect(screen.getByRole('list', { name: 'Phase 1 Implement, 2 of 3 done so far' })).toBeTruthy();
    // The rail opens the same panel.
    fireEvent.click(card('Code reviewer'));
    expect(panel().getAttribute('aria-label')).toBe('Monitor: Code reviewer');
    // Too narrow for the rail beside it.
    expect(screen.queryByRole('listbox', { name: 'Agents' })).toBeNull();
  });
});

// ---- zoom and pan -----------------------------------------------------------------------------------------------------------------

const viewport = () => screen.getByTestId('graph-viewport');
const world = () => screen.getByTestId('graph-world');
const readout = () => screen.getByTestId('zoom-readout');
/** The world's translate and scale, read back from its transform. */
function view(): { x: number; y: number; z: number } {
  const m = /translate\((-?[\d.e+-]+)px, (-?[\d.e+-]+)px\) scale\((-?[\d.e+-]+)\)/.exec(world().style.transform);
  if (!m) throw new Error(`no transform: ${world().style.transform}`);
  return { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) };
}
/** The world point under viewport point (px, py). */
const worldAt = (v: { x: number; y: number; z: number }, px: number, py: number) => ({ x: (px - v.x) / v.z, y: (py - v.y) / v.z });

type WheelInit = WheelEventInit & { wheelDeltaX?: number; wheelDeltaY?: number };
/** A real WheelEvent on the viewport. jsdom has no wheelDelta: set it as Chromium would (wheelZoom.ts's header). */
function wheelOn(init: WheelInit): WheelEvent {
  const { wheelDeltaX, wheelDeltaY, ...rest } = init;
  const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...rest });
  if (wheelDeltaX !== undefined) Object.defineProperty(e, 'wheelDeltaX', { value: wheelDeltaX });
  if (wheelDeltaY !== undefined) Object.defineProperty(e, 'wheelDeltaY', { value: wheelDeltaY });
  viewport().dispatchEvent(e);
  return e;
}
const nextFrame = () => act(async () => {
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
});
/** One wheel event, then the animation frame that applies it. */
async function wheel(init: WheelInit): Promise<WheelEvent> {
  const e = wheelOn(init);
  await nextFrame();
  return e;
}
/** A slow mouse-wheel notch on macOS Chromium: 0.1 line × 40 px of deltaY, one raw click (120) of wheelDeltaY. */
const NOTCH = 4.000244140625;
const notchIn = { deltaY: -NOTCH, wheelDeltaY: 120 };
const notchOut = { deltaY: NOTCH, wheelDeltaY: -120 };
const announcer = () => screen.getByTestId('agents-announcer');

describe('Agents Graph zoom and pan', () => {
  it('a plain mouse-wheel notch zooms one step about the pointer, and a notch back returns (Z3, Z2)', async () => {
    await renderGraph();
    const v0 = view();
    const e = await wheel({ ...notchIn, clientX: 300, clientY: 200 });
    // Not passive: the page never scrolls under the graph.
    expect(e.defaultPrevented).toBe(true);
    const v1 = view();
    expect(v1.z).toBeCloseTo(v0.z * 1.15, 5);
    // The world point under the pointer stays under it.
    expect(worldAt(v1, 300, 200).x).toBeCloseTo(worldAt(v0, 300, 200).x, 6);
    expect(worldAt(v1, 300, 200).y).toBeCloseTo(worldAt(v0, 300, 200).y, 6);
    expect(readout().textContent).toBe(`${Math.round(v1.z * 100)}%`);
    await wheel({ ...notchOut, clientX: 300, clientY: 200 });
    expect(view().z).toBeCloseTo(v0.z, 6);
    // A LINE-mode notch (deltaMode 1, as Firefox sends) is a step too.
    await wheel({ deltaMode: 1, deltaY: -3, clientX: 300, clientY: 200 });
    expect(view().z).toBeCloseTo(v0.z * 1.15, 5);
  });

  it('⌘ + wheel and Ctrl + wheel zoom for a mouse and a trackpad; a plain trackpad scroll pans (Z1)', async () => {
    await renderGraph();
    const v0 = view();
    await wheel({ ...notchIn, metaKey: true, clientX: 500, clientY: 300 });
    expect(view().z).toBeCloseTo(v0.z * 1.15, 5);
    await wheel({ ...notchIn, ctrlKey: true, clientX: 500, clientY: 300 });
    expect(view().z).toBeCloseTo(v0.z * 1.15 ** 2, 5);
    // ⌘ + a trackpad's scroll zooms exponentially: e^(−10 / 100).
    const v1 = view();
    await wheel({ metaKey: true, deltaY: 10, wheelDeltaY: -30, clientX: 500, clientY: 300 });
    expect(view().z).toBeCloseTo(v1.z * Math.exp(-0.1), 5);
    // A plain two-finger scroll pans, both axes, and never zooms.
    const v2 = view();
    await wheel({ deltaX: 5, deltaY: 12, wheelDeltaX: -15, wheelDeltaY: -36 });
    expect(view().z).toBe(v2.z);
    expect(view().x).toBeCloseTo(v2.x - 5, 6);
    expect(view().y).toBeCloseTo(v2.y - 12, 6);
  });

  it('a pinch (Ctrl, small fractional deltas) follows the fingers; one huge event is clamped (Z1, Z2)', async () => {
    await renderGraph();
    const v0 = view();
    await wheel({ ctrlKey: true, deltaY: -2.5, clientX: 400, clientY: 250 });
    expect(view().z).toBeCloseTo(v0.z * Math.exp(0.025), 5);
    const v1 = view();
    await wheel({ ctrlKey: true, deltaY: -400, clientX: 400, clientY: 250 });
    expect(view().z).toBeCloseTo(v1.z * Math.exp(0.3), 5);
    expect(worldAt(view(), 400, 250).x).toBeCloseTo(worldAt(v1, 400, 250).x, 6);
  });

  it('at a 110 % UI scale a notch (wheelDeltaY 109, as Electron 44 reports it) is still one step, and a pinch keeps pace', async () => {
    useAppStore.setState({ settings: { agentsView: 'graph', uiScale: 1.1 } as AppSettings });
    await renderGraph();
    const v0 = view();
    await wheel({ deltaY: -3.6365855035654957, wheelDeltaY: 109, clientX: 300, clientY: 200 });
    expect(view().z).toBeCloseTo(v0.z * 1.15, 5);
    // Blink divided the pinch's deltaY by 1.1; it is multiplied back.
    const v1 = view();
    await wheel({ ctrlKey: true, deltaY: -2.5 / 1.1, clientX: 300, clientY: 200 });
    expect(view().z).toBeCloseTo(v1.z * Math.exp(0.025), 5);
  });

  it('one animation frame applies all its wheel events at once', async () => {
    await renderGraph();
    const v0 = view();
    // Frames run when this test says so.
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => frames.push(cb));
    act(() => {
      for (let i = 0; i < 3; i++) wheelOn({ ...notchIn, metaKey: true, clientX: 400, clientY: 250 });
    });
    // Three events asked for one frame, and nothing moved before it (act has flushed any render they caused)...
    expect(raf).toHaveBeenCalledTimes(1);
    expect(view()).toEqual(v0);
    act(() => frames.splice(0).forEach((cb) => cb(performance.now())));
    // ...which applies all three steps in one go.
    expect(view().z).toBeCloseTo(v0.z * 1.15 ** 3, 5);
    // The next event asks for the next frame.
    act(() => {
      wheelOn({ ...notchOut, metaKey: true, clientX: 400, clientY: 250 });
    });
    expect(raf).toHaveBeenCalledTimes(2);
    act(() => frames.splice(0).forEach((cb) => cb(performance.now())));
    expect(view().z).toBeCloseTo(v0.z * 1.15 ** 2, 5);
  });

  it('a notch-shaped event straight after trackpad input is the trackpad\'s momentum: it pans', async () => {
    await renderGraph();
    const v0 = view();
    wheelOn({ deltaX: 1, deltaY: 6, wheelDeltaX: -3, wheelDeltaY: -18 });
    await wheel({ ...notchOut });
    expect(view().z).toBe(v0.z);
    expect(view().y).toBeCloseTo(v0.y - 6 - NOTCH, 6);
  });

  it('a spin keeps zooming through a notch macOS accelerated to whole lines, and one unsure event never turns the rest into a pan', async () => {
    await renderGraph();
    const v0 = view();
    // One tick at exactly 40 px (one line) is also a trackpad's 3 × relation: unsure. Mid-spin it is the wheel, and the spin goes on.
    const WHOLE_LINE_IN = { deltaY: -40, wheelDeltaY: 120 };
    for (const e of [notchIn, WHOLE_LINE_IN, notchIn, notchIn]) await wheel({ ...e, clientX: 300, clientY: 200 });
    expect(view().z).toBeCloseTo(v0.z * 1.15 ** 4, 5);
    expect(worldAt(view(), 300, 200).x).toBeCloseTo(worldAt(v0, 300, 200).x, 6);
    expect(worldAt(view(), 300, 200).y).toBeCloseTo(worldAt(v0, 300, 200).y, 6);
  });

  it('an unsure event on its own pans, but does not hold the next notch; Shift + a notch does not either', async () => {
    await renderGraph();
    const v0 = view();
    // No notch before it: the unsure 40 px event is taken for the trackpad and pans...
    await wheel({ deltaY: 40, wheelDeltaY: -120, clientX: 300, clientY: 200 });
    expect(view()).toEqual({ ...v0, y: v0.y - 40 });
    // ...but it is not trackpad evidence, so the notch straight after it still zooms.
    await wheel({ ...notchIn, clientX: 300, clientY: 200 });
    expect(view().z).toBeCloseTo(v0.z * 1.15, 5);
    // Shift + a notch (macOS moves it to deltaX, one sideways tick) pans sideways and is a notch too: the next plain notch zooms.
    const v1 = view();
    await wheel({ shiftKey: true, deltaX: NOTCH, wheelDeltaX: -120, wheelDeltaY: 0, clientX: 300, clientY: 200 });
    expect(view()).toEqual({ ...v1, x: v1.x - NOTCH });
    await wheel({ ...notchIn, clientX: 300, clientY: 200 });
    expect(view().z).toBeCloseTo(v1.z * 1.15, 5);
  });

  it('Shift + wheel pans sideways, whatever the setting (Z3)', async () => {
    await renderGraph();
    const v0 = view();
    // macOS turns Shift + a wheel into deltaX...
    await wheel({ shiftKey: true, deltaX: NOTCH, wheelDeltaX: -120 });
    expect(view()).toEqual({ ...v0, x: v0.x - NOTCH });
    // ...while a trackpad's vertical scroll keeps deltaY: still sideways, and never a zoom.
    await wheel({ shiftKey: true, deltaY: 6, wheelDeltaY: -18 });
    expect(view().y).toBe(v0.y);
    expect(view().x).toBeCloseTo(v0.x - NOTCH - 6, 6);
    // A LINE is 40 px.
    await wheel({ shiftKey: true, deltaMode: 1, deltaY: 3 });
    expect(view().x).toBeCloseTo(v0.x - NOTCH - 6 - 120, 6);
    expect(view().z).toBe(v0.z);
  });

  it('with Settings › Mouse wheel "Scrolls" a plain notch pans (lines in px), and ⌘ + wheel still zooms', async () => {
    useAppStore.setState({ settings: { agentsView: 'graph', graphMouseWheel: 'scroll' } as AppSettings });
    await renderGraph();
    const v0 = view();
    await wheel({ ...notchOut });
    expect(view().z).toBe(v0.z);
    expect(view().y).toBeCloseTo(v0.y - NOTCH, 6);
    await wheel({ deltaMode: 1, deltaY: 3 });
    expect(view().y).toBeCloseTo(v0.y - NOTCH - 120, 6);
    await wheel({ ...notchIn, metaKey: true, clientX: 400, clientY: 250 });
    expect(view().z).toBeCloseTo(v0.z * 1.15, 5);
  });

  it('+ = - zoom and 0 fits while focus is inside the graph, said in the live region; ⌘+ ⌘− ⌘0 stay the app\'s (Z4)', async () => {
    await renderGraph();
    const lead = screen.getByTestId('lead-node');
    lead.focus();
    const v0 = view();
    expect(fireEvent.keyDown(lead, { key: '+' })).toBe(false);
    expect(view().z).toBeCloseTo(v0.z * 1.15, 5);
    expect(announcer().textContent).toBe(`Zoom ${Math.round(v0.z * 1.15 * 100)}%`);
    fireEvent.keyDown(lead, { key: '=' });
    expect(view().z).toBeCloseTo(v0.z * 1.15 ** 2, 5);
    fireEvent.keyDown(lead, { key: '-' });
    expect(view().z).toBeCloseTo(v0.z * 1.15, 5);
    // The keys zoom about the centre, and focus stays where it was.
    expect(document.activeElement).toBe(lead);

    const before = view();
    for (const key of ['+', '=', '-', '0']) {
      expect(fireEvent.keyDown(lead, { key, metaKey: true })).toBe(true);
      expect(fireEvent.keyDown(lead, { key, ctrlKey: true })).toBe(true);
    }
    expect(view()).toEqual(before);

    fireEvent.keyDown(lead, { key: '0' });
    expect(view()).toEqual(v0);
    expect(announcer().textContent).toBe(`Zoom to fit, ${Math.round(v0.z * 100)}%`);
    // From the zoom bar too: it is inside the graph's viewport.
    fireEvent.keyDown(screen.getByRole('button', { name: 'Zoom in' }), { key: '-' });
    expect(view().z).toBeCloseTo(v0.z / 1.15, 5);
    // The arrows still rove.
    fireEvent.keyDown(lead, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(card('Schedule writer'));
  });

  it('never takes + or 0 from a text field', () => {
    const input = document.createElement('input');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    const box = document.createElement('span');
    box.setAttribute('role', 'textbox');
    for (const target of [input, editable, box]) {
      expect(zoomKey({ key: '+', metaKey: false, ctrlKey: false, altKey: false, target })).toBeUndefined();
      expect(zoomKey({ key: '0', metaKey: false, ctrlKey: false, altKey: false, target })).toBeUndefined();
    }
    expect(zoomKey({ key: '+', metaKey: false, ctrlKey: false, altKey: false, target: document.createElement('button') })).toBe('in');
  });

  it('a double-click on empty canvas zooms in a step about the point, ⌥ out; on a card or the zoom bar it does not (Z5)', async () => {
    await renderGraph();
    const v0 = view();
    fireEvent.doubleClick(viewport(), { clientX: 600, clientY: 300 });
    const v1 = view();
    expect(v1.z).toBeCloseTo(v0.z * 1.15, 5);
    expect(worldAt(v1, 600, 300).x).toBeCloseTo(worldAt(v0, 600, 300).x, 6);
    expect(worldAt(v1, 600, 300).y).toBeCloseTo(worldAt(v0, 600, 300).y, 6);
    // Empty space inside the world is canvas too.
    fireEvent.doubleClick(world(), { clientX: 600, clientY: 300 });
    expect(view().z).toBeCloseTo(v0.z * 1.15 ** 2, 5);
    fireEvent.doubleClick(viewport(), { clientX: 600, clientY: 300, altKey: true });
    expect(view().z).toBeCloseTo(v0.z * 1.15, 5);

    const at = view();
    fireEvent.doubleClick(card('Code reviewer'), { clientX: 600, clientY: 300 });
    fireEvent.doubleClick(screen.getByTestId('lead-node'), { clientX: 100, clientY: 300 });
    fireEvent.doubleClick(screen.getByTestId('zoom-controls'), { clientX: 1300, clientY: 700 });
    expect(view()).toEqual(at);
  });

  it('left-drag on empty canvas and middle-drag from anywhere pan; neither can start a text selection (Z5)', async () => {
    await renderGraph();
    const vp = viewport();
    const v0 = view();
    // The default is prevented: no text selection, no middle-click autoscroll.
    expect(fireEvent.pointerDown(vp, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })).toBe(false);
    fireEvent.pointerMove(vp, { pointerId: 1, clientX: 140, clientY: 90 });
    fireEvent.pointerUp(vp, { pointerId: 1 });
    expect(view()).toEqual({ ...v0, x: v0.x + 40, y: v0.y - 10 });

    // A left-drag from a card is the card's.
    const reviewer = card('Code reviewer');
    expect(fireEvent.pointerDown(reviewer, { button: 0, pointerId: 2, clientX: 300, clientY: 300 })).toBe(true);
    fireEvent.pointerMove(vp, { pointerId: 2, clientX: 360, clientY: 300 });
    fireEvent.pointerUp(vp, { pointerId: 2 });
    expect(view()).toEqual({ ...v0, x: v0.x + 40, y: v0.y - 10 });

    // A middle-drag pans even from a card.
    expect(fireEvent.pointerDown(reviewer, { button: 1, pointerId: 3, clientX: 300, clientY: 300 })).toBe(false);
    fireEvent.pointerMove(vp, { pointerId: 3, clientX: 330, clientY: 320 });
    fireEvent.pointerUp(vp, { pointerId: 3 });
    expect(view()).toEqual({ ...v0, x: v0.x + 70, y: v0.y + 10 });
    // The right button is not a drag.
    expect(fireEvent.pointerDown(vp, { button: 2, pointerId: 4, clientX: 300, clientY: 300 })).toBe(true);
    fireEvent.pointerMove(vp, { pointerId: 4, clientX: 400, clientY: 400 });
    expect(view()).toEqual({ ...v0, x: v0.x + 70, y: v0.y + 10 });
    expect(vp.className).toContain('select-none');
  });

  it('a press on empty canvas takes the focus into the graph: a text field elsewhere loses it, and + / − / 0 work at once (Z4)', async () => {
    await renderGraph();
    // Cancelling the pointerdown (no text selection) also cancels Chromium's own focus change (Electron 44), so a field focused
    // elsewhere — the terminal dock, say — would keep it, and a + meant for the graph would be typed there.
    const field = document.createElement('textarea');
    document.body.appendChild(field);
    try {
      field.focus();
      const v0 = view();
      expect(fireEvent.pointerDown(viewport(), { button: 0, pointerId: 1, clientX: 100, clientY: 100 })).toBe(false);
      fireEvent.pointerUp(viewport(), { pointerId: 1 });
      const graph = screen.getByRole('group', { name: /^Agents graph: / });
      expect(document.activeElement).toBe(graph);
      fireEvent.keyDown(graph, { key: '+' });
      expect(view().z).toBeCloseTo(v0.z * 1.15, 5);
      expect(announcer().textContent).toBe(`Zoom ${Math.round(v0.z * 1.15 * 100)}%`);
      // The same for a middle-drag from a card.
      field.focus();
      fireEvent.pointerDown(card('Code reviewer'), { button: 1, pointerId: 2, clientX: 300, clientY: 300 });
      fireEvent.pointerUp(viewport(), { pointerId: 2 });
      expect(document.activeElement).toBe(graph);
      // Focus already inside the graph stays where it is, so the arrows still rove from the focused card.
      const lead = screen.getByTestId('lead-node');
      lead.focus();
      fireEvent.pointerDown(viewport(), { button: 0, pointerId: 3, clientX: 100, clientY: 100 });
      fireEvent.pointerUp(viewport(), { pointerId: 3 });
      expect(document.activeElement).toBe(lead);
    } finally {
      field.remove();
    }
  });

  it('zooms from 25 % to 200 %; the readout goes back to 100 % about the centre and names the gestures (Z6)', async () => {
    await renderGraph();
    const lead = screen.getByTestId('lead-node');
    for (let i = 0; i < 20; i++) fireEvent.keyDown(lead, { key: '-' });
    expect(readout().textContent).toBe('25%');
    expect(screen.getByRole('button', { name: 'Zoom out' }).hasAttribute('disabled')).toBe(true);
    for (let i = 0; i < 20; i++) await wheel({ ...notchIn, metaKey: true, clientX: 400, clientY: 250 });
    expect(readout().textContent).toBe('200%');
    expect(screen.getByRole('button', { name: 'Zoom in' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Zoom out' }).hasAttribute('disabled')).toBe(false);

    const v1 = view();
    const cx = size.width / 2;
    const cy = parseFloat(viewport().style.height) / 2;
    fireEvent.click(screen.getByRole('button', { name: 'Zoom 200%, reset to 100%' }));
    const v2 = view();
    expect(v2.z).toBe(1);
    expect(worldAt(v2, cx, cy).x).toBeCloseTo(worldAt(v1, cx, cy).x, 6);
    expect(worldAt(v2, cx, cy).y).toBeCloseTo(worldAt(v1, cx, cy).y, 6);
    expect(readout().textContent).toBe('100%');
    expect(ZOOM_HINT).toContain('⌘ + scroll or pinch to zoom · drag to pan');
    fireEvent.focus(readout());
    expect((await screen.findByRole('tooltip')).textContent).toContain(ZOOM_HINT);
  });

  it('a user zoom stops auto-Fit; 0 (or Fit) brings it back (Z7)', async () => {
    await renderGraph();
    const lead = screen.getByTestId('lead-node');
    const fit0 = view();
    fireEvent.keyDown(lead, { key: '+' });
    const zoomed = view();
    // The world grows (the done stack opens): auto-Fit would re-fit it, but the user has zoomed.
    fireEvent.click(screen.getByRole('button', { name: '2 done, show them' }));
    expect(view()).toEqual(zoomed);
    fireEvent.keyDown(lead, { key: '0' });
    const refit = view();
    expect(refit).not.toEqual(zoomed);
    // Fit is auto-Fit again: folding the stack re-fits to the first picture.
    fireEvent.click(screen.getByRole('button', { name: 'Hide 2 done' }));
    expect(view()).toEqual(fit0);
    // A double-click and a wheel zoom stop it too.
    fireEvent.doubleClick(viewport(), { clientX: 600, clientY: 300 });
    const dbl = view();
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 done' }));
    expect(view()).toEqual(dbl);
  });

  it('eases a key or button zoom over 160 ms, never a wheel, and nothing under reduced motion (Z7)', async () => {
    await renderGraph();
    const lead = screen.getByTestId('lead-node');
    fireEvent.keyDown(lead, { key: '+' });
    expect(world().style.transition).toBe('transform 160ms ease-out');
    await wheel({ ...notchIn, clientX: 300, clientY: 200 });
    expect(world().style.transition).toBe('none');
    cleanup();

    const had = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} }),
    });
    try {
      await renderGraph();
      fireEvent.keyDown(screen.getByTestId('lead-node'), { key: '+' });
      expect(world().style.transition).toBe('none');
      fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
      fireEvent.doubleClick(viewport(), { clientX: 600, clientY: 300 });
      expect(world().style.transition).toBe('none');
    } finally {
      if (had) Object.defineProperty(window, 'matchMedia', had);
      else delete (window as { matchMedia?: unknown }).matchMedia;
    }
  });
});
