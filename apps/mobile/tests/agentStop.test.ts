// Stopping background work from the phone (src/agents/stop.ts; docs/REMOTE.md §7.1, DESIGN §6.17). The composer's Stop stops the turn
// alone (TF 5.8), so the wall is where background work is stopped: a standalone agent from its monitor or its tile, a workflow as a
// whole from its lead or the wall's sheet, and Stop all by the Mac header's own rule. Every stop is held, gated by the Mac's policy,
// and a refusal is said — never swallowed. Placeholder data only.

import { describe, expect, it } from 'vitest';

import { buildPolicyView, capMessage, noCaps, type PolicyView } from '@protocol/policy';
import { RemoteError } from '@protocol/frames';
import { stopAllTasks } from '@shared/agents/tasks';
import { buildAgentsView } from '@shared/agents/viewModel';
import type { BackgroundTask } from '@shared/transcript/background';

import { asTasks } from '@mobile/agents/decode';
import { leadPage, monitorPage } from '@mobile/agents/monitor';
import {
  READ_ONLY_STOP_HINT, STOP_NOT_CONNECTED, STOP_SETTLE_MS, createSheetStops, createStopFlow, endedLine, isStopping, nodeStopTarget,
  runStopAll, scopeStopTarget, sheetStopsView, stillStoppable, stopAllModel, stopAllProblem, stopChipLabel, stopChipState, stopConfirm,
  stopControl, stopProblem, type SheetStopsState, type StopChipState, type StopFlowState, type StopTarget,
} from '@mobile/agents/stop';
import { wallModel } from '@mobile/agents/wall';
import type { ControlContext } from '@mobile/session/controls';

import { ACCOUNTS, NOW, PROJECTS, SEC, TASKS, WORKFLOW } from './story';

const agent = (id: string, o: Partial<BackgroundTask> = {}): BackgroundTask => ({
  id, kind: 'agent', status: 'running', background: true, source: 'live', title: `Survey the berths ${id}`, startedAt: NOW - 30 * SEC, ...o,
});
const shell = (id: string, o: Partial<BackgroundTask> = {}): BackgroundTask => ({
  id, kind: 'shell', status: 'running', background: true, source: 'live', title: 'npm run dev', wireType: 'local_bash', ...o,
});
const ctx = (o: Partial<ControlContext> = {}): ControlContext => ({ connected: true, caps: noCaps(), now: NOW, ...o });

describe('gating: the Mac\'s policy, read through the one control', () => {
  it('a freshly paired phone may stop background work: the channel is `allow`, like an interrupt', () => {
    expect(stopControl(ctx())).toEqual({ enabled: true });
  });

  it('says so when it is not connected, rather than sending into a socket that is gone', () => {
    expect(stopControl(ctx({ connected: false }))).toEqual({ enabled: false, reason: 'Not connected to your Mac.' });
  });

  it('follows a newer Mac that moved it behind a capability or out of reach, with the Mac\'s own sentence', () => {
    const base = buildPolicyView(1);
    const capped: PolicyView = { ...base, caps: { ...base.caps, 'conversations:stopBackgroundTask': 'write' } };
    expect(stopControl(ctx({ policy: capped }))).toEqual({ enabled: false, reason: capMessage('write'), cap: 'write' });
    const never: PolicyView = { ...base, never: { ...base.never, 'conversations:stopBackgroundTask': 'Background work is stopped at your Mac.' } };
    expect(stopControl(ctx({ policy: never }))).toEqual({ enabled: false, reason: 'Background work is stopped at your Mac.' });
  });
});

describe('what each surface offers to stop', () => {
  const wfView = buildAgentsView({ tasks: TASKS, now: NOW });
  const wfScope = wfView.scope!;

  it('a workflow stops as a whole: its lead and its sheet carry the one Stop, its agents none of their own', () => {
    expect(scopeStopTarget(wfScope)).toEqual({ taskId: 'wf-verify', kind: 'workflow', name: 'Verify the release' });
    for (const n of wfScope.nodes) expect(nodeStopTarget(n), n.name).toBeUndefined();
    expect(leadPage(wfScope, {}).stop).toEqual({ taskId: 'wf-verify', kind: 'workflow', name: 'Verify the release' });
    expect(monitorPage(wfScope.nodes[1]!, wfScope, NOW).stop).toBeUndefined();
    const wall = wallModel(wfView, { projects: PROJECTS, accounts: ACCOUNTS, now: NOW })!;
    expect(wall.tiles[0]).toMatchObject({ kind: 'lead', stop: { taskId: 'wf-verify', kind: 'workflow' } });
    expect(wall.tiles.slice(1).every((t) => t.stop === undefined)).toBe(true);
  });

  it('a standalone live agent of a chat session has its own Stop on its page and its tile', () => {
    const view = buildAgentsView({ tasks: [agent('ag-1'), agent('ag-2', { status: 'completed' })], now: NOW });
    const scope = view.scope!;
    const [live, done] = [scope.byKey['ag-1']!, scope.byKey['ag-2']!];
    expect(nodeStopTarget(live)).toEqual({ taskId: 'ag-1', kind: 'agent', name: 'Survey the berths ag-1' });
    expect(nodeStopTarget(done)).toBeUndefined();
    expect(monitorPage(live, scope, NOW)).toMatchObject({ stop: { taskId: 'ag-1', kind: 'agent' } });
    expect(monitorPage(done, scope, NOW).stop).toBeUndefined();
    expect(monitorPage(done, scope, NOW).stopHint).toBeUndefined();
    // The sub-agents' lead is the session itself, whose Stop is the composer's: none here.
    expect(scopeStopTarget(scope)).toBeUndefined();
    expect(leadPage(scope, {}).stop).toBeUndefined();
    const tiles = wallModel(view, { projects: PROJECTS, accounts: ACCOUNTS, now: NOW })!.tiles;
    expect(tiles.map((t) => t.stop?.taskId)).toEqual([undefined, 'ag-1', undefined]);
  });

  it('a terminal session\'s live work has no Stop here, and the page says where it is stopped instead', () => {
    const view = buildAgentsView({ tasks: [agent('ag-t', { source: 'disk' })], now: NOW });
    const page = monitorPage(view.scope!.nodes[0]!, view.scope!, NOW);
    expect(page.stop).toBeUndefined();
    expect(page.stopHint).toBe(READ_ONLY_STOP_HINT);
    const wf = buildAgentsView({ tasks: [{ ...WORKFLOW, source: 'transcript' }], now: NOW }).scope!;
    expect(leadPage(wf, {})).toMatchObject({ stopHint: READ_ONLY_STOP_HINT });
    expect(leadPage(wf, {}).stop).toBeUndefined();
  });

  it('labels and confirmations are the Mac\'s own words', () => {
    const a: StopTarget = { taskId: 'ag-1', kind: 'agent', name: 'Survey the berths' };
    const w: StopTarget = { taskId: 'wf-verify', kind: 'workflow', name: 'Verify the release' };
    expect([stopChipLabel(a), stopChipLabel(w)]).toEqual(['Stop', 'Stop workflow']);
    expect(stopConfirm(a)).toEqual({
      title: 'Stop agent?', body: 'Stopping Survey the berths ends it now. Work it has already finished is kept.', holdLabel: 'Hold to stop it',
    });
    expect(stopConfirm(w)).toEqual({
      title: 'Stop workflow?',
      body: 'Stopping Verify the release ends its running agents. Finished work is kept, and the workflow can be resumed later.',
      holdLabel: 'Hold to stop it',
    });
    expect(endedLine(a)).toBe('Survey the berths is no longer running, so there is nothing left to stop.');
  });
});

describe('the confirm: open, hold, one stop', () => {
  const target: StopTarget = { taskId: 'ag-1', kind: 'agent', name: 'Survey the berths' };

  function harness(send: (taskId: string) => Promise<unknown> | null) {
    const sent: string[] = [];
    const states: StopFlowState[] = [];
    const flow = createStopFlow({
      send: (taskId) => {
        sent.push(taskId);
        return send(taskId);
      },
      onChange: (s) => states.push(s),
      now: () => NOW,
    });
    return { flow, sent, states };
  }

  it('sends nothing until the hold completes, then exactly one stop, and closes on the Mac\'s yes', async () => {
    let settle!: () => void;
    const { flow, sent } = harness(() => new Promise<void>((resolve) => (settle = resolve)));
    void flow.confirm();                                   // nothing open: nothing to confirm
    expect(sent).toEqual([]);
    flow.open(target);
    expect(flow.state()).toEqual({ target, busy: false, sentAt: {} });
    expect(sent).toEqual([]);

    const done = flow.confirm();
    void flow.confirm();                                   // a second hold while the first is in flight sends nothing
    expect(sent).toEqual(['ag-1']);
    expect(flow.state()).toMatchObject({ target, busy: true });
    flow.close();                                          // and the sheet cannot be pulled away under it
    flow.open({ ...target, taskId: 'ag-2' });
    expect(flow.state().target).toEqual(target);

    settle();
    await done;
    // Not optimistic: the sheet closes and the Stop reads "Stopping…", but the tile changes only when the stream says so.
    expect(flow.state()).toEqual({ busy: false, sentAt: { 'ag-1': NOW } });
  });

  it('a refusal stays on the open sheet with its sentence, and the next hold tries again', async () => {
    let calls = 0;
    const { flow, sent } = harness(() => (++calls === 1
      ? Promise.reject(new RemoteError('HANDLER_ERROR', 'Only a running chat session can stop a background task'))
      : Promise.resolve()));
    flow.open(target);
    await flow.confirm();
    expect(flow.state()).toEqual({
      target, busy: false, sentAt: {},
      problem: "This session's Claude process is no longer running on your Mac, so there is nothing it can stop from here.",
    });
    await flow.confirm();
    expect(sent).toEqual(['ag-1', 'ag-1']);
    expect(flow.state()).toEqual({ busy: false, sentAt: { 'ag-1': NOW } });
  });

  it('with no connection nothing is sent, and the sheet says so', async () => {
    const { flow } = harness(() => null);
    flow.open(target);
    await flow.confirm();
    expect(flow.state()).toEqual({ target, busy: false, sentAt: {}, problem: STOP_NOT_CONNECTED });
    flow.close();
    expect(flow.state()).toEqual({ busy: false, sentAt: {} });
  });

  it('a dimmed Stop is announced dimmed, and stays pressable so its sheet can say why', () => {
    // React Native 0.86's Pressable: a non-null `disabled` prop overwrites accessibilityState.disabled (Pressable.js).
    const heard = (c: StopChipState) => (c.disabled != null ? { ...c.accessibilityState, disabled: c.disabled } : c.accessibilityState);
    const off = stopChipState(false, { enabled: false, reason: 'Not connected to your Mac.' });
    expect(off).toMatchObject({ dimmed: true });
    expect(heard(off)).toEqual({ disabled: true, busy: false });
    expect(off.disabled).toBeUndefined();
    const stopping = stopChipState(true, { enabled: true });
    expect(stopping).toMatchObject({ dimmed: true, disabled: true });
    expect(heard(stopping)).toEqual({ disabled: true, busy: true });
    const on = stopChipState(false, { enabled: true });
    expect(on).toEqual({ dimmed: false, accessibilityState: { disabled: false, busy: false } });
  });

  it('"Stopping…" lasts until the stream says Stopped, or STOP_SETTLE_MS at most', () => {
    expect(isStopping(undefined, NOW)).toBe(false);
    expect(isStopping(NOW, NOW + STOP_SETTLE_MS - 1)).toBe(true);
    expect(isStopping(NOW, NOW + STOP_SETTLE_MS)).toBe(false);
  });

  it('a confirmation knows when its task ended by itself', () => {
    const tasks = [agent('ag-1'), agent('ag-2', { status: 'stopped' }), agent('ag-3', { source: 'disk' })];
    expect(stillStoppable(tasks, 'ag-1')).toBe(true);
    expect(stillStoppable(tasks, 'ag-2')).toBe(false);
    expect(stillStoppable(tasks, 'ag-3')).toBe(false);
    expect(stillStoppable(tasks, 'gone')).toBe(false);
    expect(stillStoppable(undefined, 'ag-1')).toBe(false);
  });
});

describe('Stop all: the Mac header\'s rule', () => {
  const tasks: BackgroundTask[] = [
    WORKFLOW,
    agent('ag-1'),
    agent('ag-fg', { background: false }),                // the running turn's own sub-agent: the turn's, which goes on (TF 5.8)
    shell('b00000001'),
    agent('ag-done', { status: 'completed' }),
    agent('ag-disk', { source: 'disk' }),                 // a terminal session's: stopped there, with /tasks
    agent('ag-amb', { ambient: true }),
    agent('ag-q', { status: 'queued' }),
  ];

  it('backgrounded tasks the app can stop, agents, workflows and commands alike — the one filter both clients run', () => {
    const model = stopAllModel(tasks);
    expect(model.taskIds).toEqual(['wf-verify', 'ag-1', 'b00000001', 'ag-q']);
    expect(model.taskIds).toEqual(stopAllTasks(tasks).map((t) => t.id));
    expect(model).toMatchObject({
      offered: true,
      what: '2 agents, 1 workflow and 1 command',
      body: 'Stopping ends the 2 agents, 1 workflow and 1 command running in the background in this session. Finished work is kept. A turn Claude is in goes on.',
      holdLabel: 'Hold to stop all 4',
    });
  });

  it('is offered for two or more, as on the Mac — or for a lone command, which the wall draws no Stop for', () => {
    expect(stopAllModel([agent('ag-1')])).toMatchObject({ offered: false, taskIds: ['ag-1'] });
    expect(stopAllModel([WORKFLOW])).toMatchObject({ offered: false });
    expect(stopAllModel([agent('ag-1'), agent('ag-2')])).toMatchObject({ offered: true, what: '2 agents', holdLabel: 'Hold to stop all 2' });
    expect(stopAllModel([shell('b00000001')])).toMatchObject({
      offered: true, what: '1 command', holdLabel: 'Hold to stop it',
      body: 'Stopping ends the 1 command running in the background in this session. Finished work is kept. A turn Claude is in goes on.',
    });
    // The running turn's own work alone is nothing to stop here: the composer's Stop is for the turn.
    expect(stopAllModel([agent('ag-fg', { background: false }), shell('b00000002', { background: false })]))
      .toEqual({ taskIds: [], offered: false, what: '', body: '', holdLabel: 'Hold to stop all 0' });
  });

  it('reads the list as the Mac streams it: a task decoded leniently is judged the same', () => {
    const decoded = asTasks([{ id: 'b00000003', kind: 'shell', status: 'running', source: 'live', title: 'Watch the build', futureField: 1 }]);
    expect(stopAllModel(decoded)).toMatchObject({ offered: true, taskIds: ['b00000003'] });
  });

  it('sends every stop at once, as the Mac does, and tries every task whatever one refuses', async () => {
    let inFlight = 0;
    let most = 0;
    const order: string[] = [];
    const outcome = await runStopAll(['wf-verify', 'ag-1', 'b00000001'], async (taskId) => {
      order.push(taskId);
      most = Math.max(most, ++inFlight);
      // The first call answers last: the outcome still keeps the list's order.
      await new Promise((r) => setTimeout(r, taskId === 'wf-verify' ? 5 : 1));
      inFlight--;
      if (taskId === 'ag-1') throw new RemoteError('TIMEOUT', 'MuxCode took too long to answer.');
    });
    expect(order).toEqual(['wf-verify', 'ag-1', 'b00000001']);
    // All out together, so a Mac that stops answering holds the sheet for one deadline, not one per task.
    expect(most).toBe(3);
    expect(outcome.stopped).toEqual(['wf-verify', 'b00000001']);
    expect(outcome.failed.map((f) => f.taskId)).toEqual(['ag-1']);
    // A timeout may have stopped it: "not confirmed", never "did not stop" beside "may or may not have arrived".
    expect(stopAllProblem(outcome)).toBe(
      'Stopped 2 of 3; one was not confirmed. Your Mac did not answer in time, so the stop may or may not have arrived. If it still shows running, hold again.',
    );
  });

  it('says nothing when every stop went through, and only why when none did', async () => {
    expect(stopAllProblem(await runStopAll(['a', 'b'], async () => {}))).toBeUndefined();
    const none = await runStopAll(['a', 'b'], async () => {
      throw new RemoteError('CANCELLED', 'The connection closed.');
    });
    expect(stopAllProblem(none)).toBe(
      'The link to your Mac closed before it answered, so the stop may or may not have arrived. If it still shows running, hold again.',
    );
    const some = { stopped: ['a'], failed: [{ taskId: 'b', error: new Error('x') }, { taskId: 'c', error: new Error('y') }] };
    expect(stopAllProblem(some)).toBe('Stopped 1 of 3; 2 did not stop. x');
    // Mixed: each counted by what the phone knows, and the reason given is the definite refusal's.
    const mixed = {
      stopped: ['a'],
      failed: [
        { taskId: 'b', error: new RemoteError('TIMEOUT', 'x') },
        { taskId: 'c', error: new RemoteError('HANDLER_ERROR', 'Only a running chat session can stop a background task') },
        { taskId: 'd', error: new RemoteError('CANCELLED', 'x') },
      ],
    };
    expect(stopAllProblem(mixed)).toBe(
      "Stopped 1 of 4; one did not stop and 2 were not confirmed. This session's Claude process is no longer running on your Mac, so there is nothing it can stop from here.",
    );
  });
});

describe('the wall\'s "…" sheet: its two holds, and the refusal under the one that was asked', () => {
  const verify: StopTarget = { taskId: 'wf-verify', kind: 'workflow', name: 'Verify the release' };
  const docs: StopTarget = { taskId: 'wf-docs', kind: 'workflow', name: 'Build the docs' };
  const DOCS: BackgroundTask = { ...WORKFLOW, id: 'wf-docs', name: 'Build the docs', title: 'Build the docs', toolUseId: 'toolu_workflow_docs' };

  /** Every stop answers when the test says so: `calls[taskId].resolve()` or `.reject(error)`. */
  function harness(o: { connected?: boolean } = {}) {
    const sent: string[] = [];
    const calls: Record<string, { resolve(v?: unknown): void; reject(e: unknown): void }> = {};
    const stops = createSheetStops({
      stopper: () => (o.connected === false ? null : (taskId) => {
        sent.push(taskId);
        return new Promise((resolve, reject) => (calls[taskId] = { resolve, reject }));
      }),
      onChange: () => {},
    });
    const view = (tasks: BackgroundTask[], workflow?: StopTarget) =>
      sheetStopsView(stops.state(), { workflow, all: stopAllModel(tasks), tasks });
    return { stops, sent, calls, view };
  }

  it('a partial Stop all keeps its section and its sentence while the stream drops the tasks it stopped', async () => {
    const { stops, sent, calls, view } = harness();
    const before = [agent('ag-a'), agent('ag-b')];
    stops.open();
    expect(view(before).all).toEqual({ body: stopAllModel(before).body, label: 'Hold to stop all 2', busy: false, spent: false });

    const done = stops.stopAll(stopAllModel(before));
    expect(sent).toEqual(['ag-a', 'ag-b']);
    calls['ag-a']!.resolve({});
    // The stream marks A stopped within a second (TF 5.8). One agent left is not offered on its own — but the call is still out.
    const after = [agent('ag-a', { status: 'stopped' }), agent('ag-b')];
    expect(stopAllModel(after).offered).toBe(false);
    expect(view(after).all).toEqual({ body: stopAllModel(before).body, label: 'Stopping…', busy: true, spent: false });
    expect(stops.close()).toBe(false);

    calls['ag-b']!.reject(new RemoteError('TIMEOUT', 'MuxCode took too long to answer.'));
    await done;
    const problem =
      'Stopped 1 of 2; one was not confirmed. Your Mac did not answer in time, so the stop may or may not have arrived. If it still shows running, hold again.';
    expect(stops.state()).toEqual({ shown: true, problem: { kind: 'all', text: problem } });
    // Still on the sheet, and the hold is now for what is still running: B alone.
    expect(view(after).all).toEqual({ body: stopAllModel(after).body, label: 'Hold to stop it', busy: false, spent: false, problem });

    const again = stops.stopAll(stopAllModel(after));
    expect(sent).toEqual(['ag-a', 'ag-b', 'ag-b']);
    calls['ag-b']!.resolve({});
    await again;
    expect(stops.state()).toEqual({ shown: false });
    expect(view(after).all).toBeUndefined();
  });

  it('a refusal stays when nothing is left to stop, with the hold off, until the sheet closes', async () => {
    const { stops, calls, view } = harness();
    const before = [agent('ag-a'), agent('ag-b')];
    stops.open();
    const done = stops.stopAll(stopAllModel(before));
    calls['ag-a']!.resolve({});
    calls['ag-b']!.reject(new RemoteError('HANDLER_ERROR', 'Only a running chat session can stop a background task'));
    await done;
    // The process went away: both read stopped on the next stream.
    const gone = [agent('ag-a', { status: 'stopped' }), agent('ag-b', { status: 'stopped' })];
    expect(view(gone).all).toEqual({
      body: '', label: 'Nothing left to stop', busy: false, spent: true,
      problem: "Stopped 1 of 2; one did not stop. This session's Claude process is no longer running on your Mac, so there is nothing it can stop from here.",
    });
    expect(stops.close()).toBe(true);
    expect(view(gone).all).toBeUndefined();
  });

  it('cannot be closed, or switched to another scope, while a stop is out — and a refusal stays with the workflow it was for', async () => {
    const { stops, calls, view } = harness();
    const tasks = [WORKFLOW, DOCS];
    stops.open();
    const done = stops.stopWorkflow(verify);
    // The screen picks a scope row only once the sheet closed, and it does not close under the call.
    expect(stops.close()).toBe(false);
    expect(stops.state()).toEqual({ shown: true, busy: { kind: 'workflow', target: verify } });
    // Whatever scope is on screen, the hold drawn is the one in flight; the other hold waits for it.
    expect(view(tasks, docs).workflow).toMatchObject({ target: verify, label: 'Stopping…', busy: true, spent: false });
    expect(view(tasks, docs).all).toMatchObject({ busy: true });
    await stops.stopAll(stopAllModel(tasks));                  // a second hold while one is out sends nothing
    expect(Object.keys(calls)).toEqual(['wf-verify']);

    calls['wf-verify']!.reject(new RemoteError('HANDLER_ERROR', 'Only a running chat session can stop a background task'));
    await done;
    expect(view(tasks, docs).workflow).toMatchObject({
      target: verify, label: 'Hold to stop Verify the release', busy: false,
      problem: "This session's Claude process is no longer running on your Mac, so there is nothing it can stop from here.",
    });
    // Picking Build the docs closes the sheet and forgets the refusal: reopened, its hold carries none.
    expect(stops.close()).toBe(true);
    stops.open();
    expect(view(tasks, docs).workflow).toEqual({
      target: docs, label: 'Hold to stop Build the docs', holdingLabel: 'Keep holding to stop Build the docs…', busy: false, spent: false,
    });
  });

  it('the workflow\'s hold names what it stops while held, closes the sheet on the Mac\'s yes, and goes off once the run ended', async () => {
    const { stops, sent, calls, view } = harness();
    stops.open();
    expect(view([WORKFLOW], verify).workflow).toEqual({
      target: verify, label: 'Hold to stop Verify the release', holdingLabel: 'Keep holding to stop Verify the release…', busy: false, spent: false,
    });
    const done = stops.stopWorkflow(verify);
    expect(sent).toEqual(['wf-verify']);
    calls['wf-verify']!.resolve({});
    await done;
    expect(stops.state()).toEqual<SheetStopsState>({ shown: false });

    // A refusal for a run that then ended by itself: the sentence stays, the hold goes off and says why.
    stops.open();
    const refused = stops.stopWorkflow(verify);
    calls['wf-verify']!.reject(new RemoteError('TIMEOUT', 'x'));
    await refused;
    expect(view([{ ...WORKFLOW, status: 'completed' }], undefined).workflow).toMatchObject({
      target: verify, spent: true, ended: endedLine(verify), problem: expect.stringMatching(/may or may not have arrived/),
    });
  });

  it('with no connection nothing is sent, and the hold that was asked says so', async () => {
    const { stops, sent, view } = harness({ connected: false });
    stops.open();
    await stops.stopWorkflow(verify);
    expect(view([WORKFLOW], verify).workflow).toMatchObject({ problem: STOP_NOT_CONNECTED });
    expect(view([WORKFLOW], verify).all).toBeUndefined();
    await stops.stopAll(stopAllModel([agent('ag-a'), agent('ag-b')]));
    expect(view([agent('ag-a'), agent('ag-b')], undefined).all).toMatchObject({ problem: STOP_NOT_CONNECTED, label: 'Hold to stop all 2' });
    expect(sent).toEqual([]);
    expect(stops.state().shown).toBe(true);
  });
});

describe('the error path: every refusal is said, and says whether anything was sent', () => {
  it('names the Mac\'s refusals in sentences the owner can act on', () => {
    expect(stopProblem(new RemoteError('HANDLER_ERROR', 'Only a running chat session can stop a background task')))
      .toBe("This session's Claude process is no longer running on your Mac, so there is nothing it can stop from here.");
    expect(stopProblem(new RemoteError('HANDLER_ERROR', 'stop_task requires a string task_id'))).toBe('stop_task requires a string task_id');
    expect(stopProblem(new RemoteError('NEEDS_CAP', capMessage('write')))).toBe(`${capMessage('write')} Nothing was sent.`);
    expect(stopProblem(new RemoteError('REMOTE_DENIED', 'Background work is stopped at your Mac.')))
      .toBe('Background work is stopped at your Mac. Nothing was sent.');
    expect(stopProblem(new RemoteError('TIMEOUT', 'x'))).toMatch(/may or may not have arrived/);
    // A closing connection fails calls already written to the socket too (the client's failAll), which the Mac still carries out.
    expect(stopProblem(new RemoteError('CANCELLED', 'x'))).toMatch(/may or may not have arrived/);
    expect(stopProblem(new RemoteError('CANCELLED', 'x'))).not.toMatch(/Nothing was sent/);
    expect(stopProblem(new RemoteError('RATE_LIMITED', 'x'))).toMatch(/Nothing was sent; try again in a moment\.$/);
    expect(stopProblem(new RemoteError('TOO_BUSY', 'x'))).toMatch(/Nothing was sent; try again in a moment\.$/);
    expect(stopProblem(new RemoteError('UNKNOWN_CHANNEL', 'x'))).toMatch(/Update MuxCode on your Mac\.$/);
    expect(stopProblem(new RemoteError('RESULT_TOO_LARGE', 'The reply was too large.'))).toBe('The reply was too large.');
  });

  it('never goes quiet: a plain error keeps its message, and one with none still says something', () => {
    expect(stopProblem(new Error('socket hang up'))).toBe('socket hang up');
    expect(stopProblem(new Error('  '))).toBe('Your Mac did not stop it, and did not say why.');
    expect(stopProblem('weird')).toBe('Your Mac did not stop it, and did not say why.');
  });
});

describe('a stopped task, as the stream brings it', () => {
  it('reads Stopped on its tile and its page — with the CLI\'s reason when it gave one, and none for MuxCode\'s own stop', () => {
    const tasks = asTasks([
      { id: 'ag-own', kind: 'agent', status: 'stopped', background: true, source: 'live', title: 'Survey the berths', startedAt: NOW - 60 * SEC, endedAt: NOW },
      { id: 'ag-lim', kind: 'agent', status: 'stopped', background: true, source: 'live', title: 'Check the fees', stopReason: 'time_limit', startedAt: NOW - 90 * SEC, endedAt: NOW },
    ]);
    const view = buildAgentsView({ tasks, now: NOW });
    const scope = view.scope!;
    const own = monitorPage(scope.byKey['ag-own']!, scope, NOW);
    const lim = monitorPage(scope.byKey['ag-lim']!, scope, NOW);
    expect(own).toMatchObject({ pill: { label: 'Stopped', tone: 'muted' }, screen: { kind: 'text', tone: 'muted', title: 'Stopped' } });
    expect(lim).toMatchObject({ pill: { label: 'Stopped', tone: 'muted' }, screen: { kind: 'text', tone: 'muted', title: 'Stopped at its background time limit' } });
    expect(own.stop).toBeUndefined();
    // In start order: the one stopped at its limit started first.
    const tiles = wallModel(view, { projects: PROJECTS, accounts: ACCOUNTS, now: NOW })!.tiles.slice(1);
    expect(tiles.map((t) => [t.pill.label, t.screen.kind === 'text' ? t.screen.title : t.screen.kind, t.stop])).toEqual([
      ['Stopped', 'Stopped at its background time limit', undefined],
      ['Stopped', 'Stopped', undefined],
    ]);
    // And Stop all has nothing left to stop.
    expect(stopAllModel(tasks)).toMatchObject({ offered: false, taskIds: [] });
  });
});
