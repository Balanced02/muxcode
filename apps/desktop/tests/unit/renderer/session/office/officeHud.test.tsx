// @vitest-environment jsdom
// The Night shift HUD and close-up chrome (DESIGN §6.1 "Agents view styles"), the Office view's accessible surface over an
// aria-hidden canvas. The HUD is DOM-only and positioned from props (the scene's projected anchors), so it is tested here without
// WebGL: tags are real buttons in seat order with full labels, arrow keys rove between them, Enter opens the close-up, hovering one
// never moves the others, a narrow stage shows monograms, agents without a desk are listed behind "+N more" with "Open in Graph",
// the phase strip reports "so far" progress, and one sentence stands in for the picture. The close-up shows only what the model
// has: no steps, context meter, "Follow edits" or hand-off. Placeholder data only (Harbor).
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentActivity } from '@shared/transcript/agentActivity';
import type { BackgroundTask } from '@shared/transcript/background';
import { AgentsHeaderBar } from '../../../../../src/renderer/src/components/session/agents/AgentsHeaderBar';
import { buildAgentsView, resolveAgentsView, type AgentsScope } from '../../../../../src/renderer/src/components/session/agents/agentsViewModel';
import type { DeskAnchor } from '../../../../../src/renderer/src/components/session/agents/office/hud/hudStore';
import { OfficeCloseup } from '../../../../../src/renderer/src/components/session/agents/office/hud/OfficeCloseup';
import { OfficeHud, type OfficeHudProps } from '../../../../../src/renderer/src/components/session/agents/office/hud/OfficeHud';
import { assignSeats, type SeatAssignment } from '../../../../../src/renderer/src/components/session/agents/office/officeSeats';
import { installDomShims } from '../fixtures';
import { NOW, SIX, scopeOf } from './fixtures';

/** Pills measure 160 × 28 (jsdom has no layout). */
const sizes = {
  offsetWidth: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth'),
  offsetHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight'),
};
beforeAll(() => {
  installDomShims();
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 160 });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 28 });
});
afterAll(() => {
  if (sizes.offsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', sizes.offsetWidth);
  if (sizes.offsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', sizes.offsetHeight);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Each seat's monitor projected across the stage, left to right, nearer toward the edges. */
function anchorsFor(seats: SeatAssignment, width: number): Record<string, DeskAnchor> {
  const out: Record<string, DeskAnchor> = {};
  const step = width / (seats.order.length + 1);
  seats.order.forEach((k, i) => {
    const x = step * (i + 1);
    out[k] = { x, y: 420, depth: 5 + Math.abs(i - seats.order.length / 2), visible: true, quad: [[x - 40, 430], [x + 40, 430], [x + 40, 480], [x - 40, 480]] };
  });
  return out;
}

function setup(o: { scope?: AgentsScope; capacity?: number; width?: number; hoverKey?: string; moving?: boolean } = {}) {
  const scope = o.scope ?? scopeOf();
  const width = o.width ?? 1200;
  const seats = assignSeats(scope.nodes, undefined, o.capacity ?? 8);
  const onOpen = vi.fn();
  const onOpenInGraph = vi.fn();
  const onHover = vi.fn();
  const props: OfficeHudProps = {
    scope, seats, anchors: anchorsFor(seats, width), width, height: 800, now: NOW, moving: o.moving ?? false, hoverKey: o.hoverKey,
    onHover, onOpen, onOpenInGraph,
  };
  const r = render(<div className="mux-stage relative"><OfficeHud {...props} /></div>);
  return { ...r, scope, seats, props, onOpen, onOpenInGraph, onHover };
}

const tagList = () => screen.getByRole('list', { name: 'Agents at their desks' });
const tags = () => within(tagList()).getAllByRole('button');

describe('OfficeHud tags', () => {
  it('lists one real button per desk, in seat order, labelled with the whole sentence; one of them is in the tab order', () => {
    const { seats } = setup();
    const buttons = tags();
    expect(buttons).toHaveLength(seats.deskCount);
    expect(buttons.map((b) => b.closest('[data-key]')!.getAttribute('data-key'))).toEqual(seats.order);
    expect(screen.getByRole('button', { name: 'Schedule writer, Writing, 2m 14s so far. Open its monitor.' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Test runner, Thinking, 8 tests passed, 1 failed. Open its monitor.' })).toBeTruthy();
    expect(buttons.filter((b) => b.tabIndex === 0)).toHaveLength(1);
  });

  it('roves with the arrow keys, Home and End, and opens the close-up with Enter or a click', () => {
    const { seats, onOpen } = setup();
    const buttons = tags();
    act(() => buttons[0]!.focus());
    fireEvent.keyDown(buttons[0]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(buttons[1]);
    fireEvent.keyDown(buttons[1]!, { key: 'End' });
    expect(document.activeElement).toBe(buttons.at(-1));
    fireEvent.keyDown(buttons.at(-1)!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(buttons.at(-2));
    fireEvent.keyDown(buttons.at(-2)!, { key: 'Home' });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(buttons[0]!, { key: 'Enter' });
    expect(onOpen).toHaveBeenLastCalledWith(seats.order[0]);
    fireEvent.click(buttons[2]!);
    expect(onOpen).toHaveBeenLastCalledWith(seats.order[2]);
  });

  it('never moves a tag when another is hovered: the hint floats over its neighbours', () => {
    const { rerender, props, seats } = setup({ width: 700 });
    const place = () => Object.fromEntries(seats.order.map((k) => {
      const li = tagList().querySelector<HTMLElement>(`[data-key="${k}"]`)!;
      return [k, `${li.style.left}/${li.style.top}`];
    }));
    const before = place();
    // The nearest desk (placed first, lowest): its neighbours' tags climb over it, so reserving room for its hint would lift them.
    const hovered = seats.order[3]!;
    rerender(<div className="mux-stage relative"><OfficeHud {...props} hoverKey={hovered} /></div>);
    expect(place()).toEqual(before);
    expect(within(tagList().querySelector(`[data-key="${hovered}"]`)!).getByText(/Click to watch/)).toBeTruthy();
    expect(screen.getByTestId('office-ring')).toBeTruthy();
  });

  it('shows monograms only on a narrow stage, and the hovered tag\'s label as a card over it that nothing moves for', () => {
    const { rerender, props, seats } = setup({ width: 560 });
    expect(within(tagList()).queryByText('Schedule writer')).toBeNull();
    const key = seats.order.find((k) => props.scope.byKey[k]!.name === 'Schedule writer')!;
    const top = tagList().querySelector<HTMLElement>(`[data-key="${seats.order[0]}"]`)!.style.top;
    rerender(<div className="mux-stage relative"><OfficeHud {...props} hoverKey={key} /></div>);
    expect(within(tagList()).getByText('Schedule writer')).toBeTruthy();
    expect(tagList().querySelector<HTMLElement>(`[data-key="${seats.order[0]}"]`)!.style.top).toBe(top);
    // The opened label is a decorative card that never takes a neighbour's click.
    const card = screen.getByTestId('office-tag-card');
    expect(card.getAttribute('aria-hidden')).toBe('true');
    expect(card.className).toContain('pointer-events-none');
    // Still one accessible name per tag, whatever is drawn.
    expect(within(tagList()).getByRole('button', { name: /^Berth types, Done/ })).toBeTruthy();
  });

  it('hides the tags while the camera moves', () => {
    setup({ moving: true, hoverKey: undefined });
    expect(tagList().className).toContain('opacity-0');
    expect(screen.queryByTestId('office-ring')).toBeNull();
  });
});

describe('OfficeHud: agents without a desk', () => {
  it('lists them behind "+N more agents" with "Open in Graph" — never at a fake desk', async () => {
    const { onOpenInGraph, seats } = setup({ capacity: 4 });
    expect(tags()).toHaveLength(4);
    expect(seats.hidden).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '+2 more agents' }));
    const dialog = await screen.findByRole('dialog', { name: 'Agents without a desk' });
    expect(within(dialog).getByText(/The office has 4 desks/)).toBeTruthy();
    const hidden = seats.hidden[0]!;
    fireEvent.click(within(dialog).getByRole('button', { name: `Open ${hidden.name} in Graph` }));
    expect(onOpenInGraph).toHaveBeenCalledWith(hidden.key);
  });

  it('shows no "+N more" when everyone has a desk', () => {
    setup();
    expect(screen.queryByTestId('office-more')).toBeNull();
  });
});

describe('OfficeHud phase strip and summary', () => {
  it('reports each phase\'s progress "so far" while the run is live, and focuses an agent\'s tag from its badge', () => {
    const { scope } = setup();
    const strip = screen.getByRole('navigation', { name: 'Workflow phases' });
    expect(within(strip).getByRole('region', { name: 'Phase 1 Implement, 2 of 3 done so far' })).toBeTruthy();
    expect(within(strip).getByRole('region', { name: 'Phase 3 Verify, 0 of 2 done so far' })).toBeTruthy();
    const writer = scope.nodes.find((n) => n.name === 'Schedule writer')!;
    fireEvent.click(within(strip).getByRole('button', { name: 'Schedule writer, Writing' }));
    expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^Schedule writer, Writing/);
    expect(writer.key).toBeTruthy();
  });

  it('opens "+N more" from the badge of an agent without a desk', async () => {
    const { seats } = setup({ capacity: 4 });
    const hidden = seats.hidden[0]!;
    fireEvent.click(screen.getByRole('button', { name: `${hidden.name}, ${hidden.stateLabel}, no desk` }));
    expect(await screen.findByRole('dialog', { name: 'Agents without a desk' })).toBeTruthy();
  });

  it('says what the canvas shows in one sentence', () => {
    setup({ capacity: 4 });
    expect(screen.getByTestId('office-summary').textContent).toBe(
      'Office view of Berth allocator overhaul: 3 working, 1 queued, 2 done. 2 agents without a desk are listed under "more agents". Use the agent tags to open a monitor.',
    );
  });

  it('shows the standalone agents as one "Agents" segment', () => {
    const scope = scopeOf(SIX.slice(0, 2));
    // The same nodes presented as the Sub-agents scope.
    setup({ scope: { ...scope, kind: 'agents', title: 'Sub-agents' } });
    const strip = screen.getByRole('navigation', { name: 'Agents' });
    expect(within(strip).getByTestId('office-strip-counts').textContent).toBe('●1 working✓1 done');
  });

  it('heads the Agents segment with the same state counts as the header bar, failed and no activity included (D3)', () => {
    const agent = (id: string, p: Partial<BackgroundTask> = {}): BackgroundTask => ({
      id, kind: 'agent', status: 'running', background: true, title: id, source: 'live', startedAt: NOW - 60_000, ...p,
    });
    const tasks = [
      agent('ag-edit'),
      agent('ag-quiet'),
      agent('ag-next', { status: 'queued' }),
      agent('ag-done', { status: 'completed', endedAt: NOW - 1_000 }),
      agent('ag-lint', { status: 'failed', endedAt: NOW - 2_000, error: 'lint failed' }),
    ];
    const activity: AgentActivity[] = [
      { agentId: 'ag-edit', state: 'tool', updatedAt: NOW - 1_000, recent: [], current: { toolUseId: 't1', tool: 'Edit', target: 'src/a.ts', status: 'running', at: NOW - 1_000, text: 'edit src/a.ts' } },
      { agentId: 'ag-quiet', state: 'idle', updatedAt: NOW - 90_000, recent: [] },
    ];
    const model = buildAgentsView({ tasks, activity, now: NOW });
    const scope = model.scope!;
    expect(scope.kind).toBe('agents');

    render(
      <AgentsHeaderBar
        model={model}
        tasks={tasks}
        resolved={resolveAgentsView({ drawable: true, office: { ok: true }, view: 'office' })}
        onViewChange={() => {}}
        onScopeChange={() => {}}
        onStopWorkflow={async () => {}}
      />,
    );
    const header = [...screen.getByTestId('agents-header-stats').querySelectorAll('[data-count]')].map((e) => e.textContent);
    cleanup();
    setup({ scope });
    const strip = [...screen.getByTestId('office-strip-counts').querySelectorAll('[data-count]')].map((e) => e.textContent);

    expect(header).toEqual(['●1 working', '◌1 queued', '✓1 done', '✗1 failed', '⏸1 no activity']);
    expect(strip).toEqual(header);
  });
});

describe('OfficeCloseup', () => {
  const scope = scopeOf();
  const writer = scope.nodes.find((n) => n.name === 'Schedule writer')!;
  const runner = scope.nodes.find((n) => n.name === 'Test runner')!;
  const quad: DeskAnchor['quad'] = [[300, 120], [890, 170], [860, 560], [310, 470]];

  function renderCloseup(node = writer, o: { settled?: boolean; quad?: DeskAnchor['quad'] } = {}) {
    const onBack = vi.fn();
    const onOpenTranscript = vi.fn();
    const onStop = vi.fn(async () => undefined);
    render(
      <div className="mux-stage relative">
        <OfficeCloseup
          node={node} scope={scope} quad={o.quad ?? quad} settled={o.settled ?? true} now={NOW}
          onBack={onBack} onOpenTranscript={onOpenTranscript} onStop={onStop}
        />
      </div>,
    );
    return { onBack, onOpenTranscript, onStop };
  }

  it('lays the crisp monitor over the projected screen once the camera has settled, and not before', () => {
    renderCloseup(writer, { settled: false });
    expect(screen.queryByTestId('office-closeup-monitor')).toBeNull();
    cleanup();
    renderCloseup();
    const monitor = screen.getByTestId('office-closeup-monitor');
    expect(monitor.style.transform).toMatch(/^matrix3d\(/);
    expect(monitor.getAttribute('aria-hidden')).toBe('true');
    expect(monitor.querySelector('[data-screen="edit"]')).toBeTruthy();
  });

  it('has the toolbar: back to the Office, the breadcrumb, Open transcript, and no Stop inside a workflow', () => {
    const { onBack, onOpenTranscript } = renderCloseup();
    // A labelled group, not an ARIA toolbar: its controls are separate Tab stops and Left/Right step desks (D2).
    const bar = screen.getByRole('group', { name: 'Close-up: Schedule writer' });
    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(within(bar).getByRole('navigation', { name: 'Breadcrumb' }).textContent).toContain('Berth allocator overhaul/Phase 1 · Implement/');
    fireEvent.click(within(bar).getByRole('button', { name: /Office/ }));
    expect(onBack).toHaveBeenCalled();
    fireEvent.click(within(bar).getByRole('button', { name: /Open transcript/ }));
    expect(onOpenTranscript).toHaveBeenCalled();
    expect(within(bar).queryByRole('button', { name: /Stop agent/ })).toBeNull();
  });

  it('shows test counts only from the agent\'s own test summary, and nothing the model has no data for', () => {
    renderCloseup(runner);
    const activity = screen.getByRole('region', { name: 'Activity' });
    expect(activity.textContent).toContain('vitest · 8 passed, 1 failed');
    expect(activity.textContent).toContain('15 tool calls');
    cleanup();
    renderCloseup(writer);
    const text = document.body.textContent ?? '';
    expect(screen.getByRole('region', { name: 'Activity' }).textContent).not.toMatch(/passed|failed/);
    expect(text).not.toMatch(/follow edits|ctx|context|hand off|steps|slot/i);
  });
});
