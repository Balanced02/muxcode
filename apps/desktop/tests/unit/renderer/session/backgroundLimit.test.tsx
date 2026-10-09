// @vitest-environment jsdom
// The background time limit in the session (DESIGN §6.1 "Background time limit"; @shared/agents/backgroundLimit; TF 5.8): the Agents
// List's shell row (the command, the time bar and its estimate tooltip, Restart ▾ once the CLI stopped it), the route that reaches a row
// (Finished opens, the ring, the Restart menu), the notice above the composer state by state with its actions, the Bash card's
// "In background ›" link, and the SplitButton. Placeholder data only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { BackgroundTask } from '@shared/transcript/background';
import { formatClock } from '@shared/format';
import { BackgroundLimitNotice } from '../../../../src/renderer/src/components/session/BackgroundLimitNotice';
import { AgentsList } from '../../../../src/renderer/src/components/session/agents/AgentsList';
import { SessionChatProvider } from '../../../../src/renderer/src/components/session/chat/SessionContext';
import { BashOutputCard } from '../../../../src/renderer/src/components/session/chat/ToolBlocks';
import { DropdownMenuItem } from '../../../../src/renderer/src/components/ui/DropdownMenu';
import { SplitButton } from '../../../../src/renderer/src/components/ui/SplitButton';
import { api } from '../../../../src/renderer/src/lib/api';
import { emitLocalMuxEvent } from '../../../../src/renderer/src/lib/events';
import { useAgentsViewStore } from '../../../../src/renderer/src/state/agentsViewStore';
import { useBackgroundLimitStore } from '../../../../src/renderer/src/state/backgroundLimitStore';
import { useBackgroundStore } from '../../../../src/renderer/src/state/backgroundStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { resetTerminalStoreForTests, useTerminalStore } from '../../../../src/renderer/src/state/terminalStore';
import { AGENTS_FOCUS_RING_MS, useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { HARBOR, installDomShims, resetSessionStore, tool } from './fixtures';

const CONV = 'conv-limit';
const MIN = 60_000;
let NOW = Date.now();

const DEV_MESSAGE = 'Start the dev server again: run `npm run dev` in the background with a 2-hour timeout (7200000 ms), the most Claude Code allows.';
const PREVIEW_MESSAGE = 'Start the preview build again: run `npm run preview` in the background with a 2-hour timeout (7200000 ms), the most Claude Code allows.';

const shell = (o: Partial<BackgroundTask> = {}): BackgroundTask => ({
  id: 'bdevsrv01', kind: 'shell', wireType: 'local_bash', status: 'running', background: true, title: 'Start the dev server', source: 'live',
  toolUseId: 'toolu_dev', startedAt: NOW - 25 * MIN, ...o,
});
const preview = (o: Partial<BackgroundTask> = {}): BackgroundTask => shell({
  id: 'bpreview1', toolUseId: 'toolu_prev', title: 'Serve the preview build', status: 'stopped', stopReason: 'time_limit',
  startedAt: NOW - 60 * MIN, endedAt: NOW - 30 * MIN,
  summary: 'Background command "Serve the preview build" was stopped after reaching its background time limit', ...o,
});
const launch = (id: string) =>
  `Command running in background with ID: ${id}. Output is being written to: /private/tmp/claude-501/-Users-alex-Projects-harbor/s/tasks/${id}.output.`;
const bgBash = (toolUseId: string, taskId: string, input: Record<string, unknown>): Extract<ChatItem, { kind: 'tool_use' }> =>
  ({ ...tool(toolUseId, 'Bash', { run_in_background: true, ...input }, 'done', {
    toolUseId, result: { text: launch(taskId), isError: false, structured: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: taskId } },
  }) });
const DEV_CALL = bgBash('toolu_dev', 'bdevsrv01', { command: 'npm run dev', description: 'Start the dev server' });
const PREVIEW_CALL = bgBash('toolu_prev', 'bpreview1', { command: 'npm run preview', description: 'Serve the preview build' });

function seed(tasks: BackgroundTask[], items: ChatItem[] = [DEV_CALL, PREVIEW_CALL]) {
  act(() => {
    useBackgroundStore.setState({ byConv: { [CONV]: tasks }, requested: { [CONV]: true } });
    useSessionStore.setState({ sessions: { [CONV]: { status: 'ready', items, index: {} } } });
  });
}
const setTasks = (tasks: BackgroundTask[]) => act(() => useBackgroundStore.getState().apply(CONV, tasks));
/** Main typed the command into that pty (terminal.typedIn), or gave up (`typed` false). */
const typedIn = (terminalId: string, typed = true) => act(() => emitLocalMuxEvent({ type: 'terminal.typedIn', terminalId, typed }));

function inSession(node: React.ReactNode) {
  return <SessionChatProvider value={{ conversationId: CONV, cwd: HARBOR, userInitial: 'A', focusBanner: () => false }}>{node}</SessionChatProvider>;
}
const renderList = (tasks: readonly BackgroundTask[], sendBlock?: string) =>
  render(inSession(<AgentsList conversationId={CONV} tasks={tasks} now={NOW} sendBlock={sendBlock} onStop={async () => undefined} />));
const row = (id: string) => document.querySelector<HTMLElement>(`[data-testid="agent-row"][data-task-id="${id}"]`)!;

/** Radix menus open from the keyboard in jsdom. */
async function openMenu(trigger: HTMLElement) {
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'Enter' });
  return screen.findByRole('menu');
}
const tipOf = async (el: HTMLElement) => {
  fireEvent.focus(el);
  return (await screen.findByRole('tooltip')).textContent ?? '';
};

beforeAll(installDomShims);
beforeEach(() => {
  NOW = Date.now();
  resetSessionStore();
  resetTerminalStoreForTests();
  useBackgroundStore.setState({ byConv: {}, requested: {} });
  useBackgroundLimitStore.setState({ dismissed: {}, handoffs: {} });
  useAgentsViewStore.setState({ byConv: {}, office: { losses: 0 } });
  useUiStore.setState({ agentsFocusRequest: null, windowWidth: 1440, rightPanelOpen: true, rightPanelForced: false, terminalOpen: false });
  vi.spyOn(api, 'onEvent').mockReturnValue(() => {});
  vi.spyOn(api.conversations, 'send').mockResolvedValue(undefined);
  vi.spyOn(api.conversations, 'stopBackgroundTask').mockResolvedValue(undefined);
  vi.spyOn(api.conversations, 'taskOutput').mockResolvedValue({ ok: false, reason: 'not-live' });
  vi.spyOn(api.app, 'copyText').mockResolvedValue(undefined);
  let n = 0;
  vi.spyOn(api.terminal, 'open').mockImplementation(async () => ({ terminalId: `pty-${++n}` }));
  vi.spyOn(api.terminal, 'write').mockResolvedValue(undefined);
  vi.spyOn(api.terminal, 'resize').mockResolvedValue(undefined);
  vi.spyOn(api.terminal, 'close').mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetTerminalStoreForTests();
});

describe('the Agents List shell row', () => {
  it('shows the command in its meta and a time bar toward the estimated stop: warning in the last 5 minutes', async () => {
    const tasks = [shell(), shell({ id: 'bwatch001', toolUseId: 'toolu_watch', title: 'Watch the build', startedAt: NOW - 10 * MIN })];
    seed(tasks, [DEV_CALL, bgBash('toolu_watch', 'bwatch001', { command: 'npm run build -- --watch', description: 'Watch the build', timeout: 7_200_000 })]);
    renderList(tasks);
    const dev = row('bdevsrv01');
    expect(dev.textContent).toContain('npm run dev · 25m');
    const bar = within(dev).getByTestId('agent-time-limit');
    expect(bar.dataset.phase).toBe('soon');
    expect(bar.textContent).toContain('≈ 5 min left');
    expect(bar.querySelector('.bg-warning')).toBeTruthy();
    expect(await tipOf(bar)).toBe(
      `An estimate: it started at ${formatClock(NOW - 25 * MIN)}, and Claude Code stops a background command after 30 minutes unless Claude set a longer timeout.`
      + "Claude Code doesn't report the deadline. MuxCode's terminals have no limit.",
    );
    // Its own 2-hour timeout: in the meta, and far from the stop (`primary`).
    const watch = within(row('bwatch001')).getByTestId('agent-time-limit');
    expect(row('bwatch001').textContent).toContain('npm run build -- --watch · timeout 2h · 10m');
    expect(watch.dataset.phase).toBe('counting');
    expect(watch.textContent).toContain('≈ 1 h 50 min left');
    expect(watch.querySelector('.bg-primary')).toBeTruthy();
    // Stop stays on a running shell.
    expect(within(dev).getByTestId('agent-stop')).toBeTruthy();
  });

  it("draws no bar for a monitor, a terminal session's task or a command that ended any other way", () => {
    const tasks = [
      shell({ id: 'bmon00001', kind: 'monitor', toolUseId: 'toolu_monitor', title: 'Watch the staging deploy' }),   // a Monitor tool's: no Bash call
      shell({ id: 'bdisk0001', source: 'disk' }),
      shell({ id: 'bdone0001', status: 'completed', endedAt: NOW }),
      shell({ id: 'bown00001', status: 'stopped', endedAt: NOW }),
    ];
    seed(tasks);
    renderList(tasks);
    fireEvent.click(screen.getByTestId('agents-finished-toggle'));
    expect(screen.queryAllByTestId('agent-time-limit')).toHaveLength(0);
    expect(screen.queryAllByTestId('agent-restart')).toHaveLength(0);
  });

  it("a background Bash the reducer calls a monitor ('Monitor …') gets the bar from its Bash call, and Restart ▾ after its time-limit stop", () => {
    const TAIL_CALL = bgBash('toolu_tail', 'bmonlog01', { command: 'tail -f logs/dev.log', description: 'Monitor the dev server log' });
    const running = shell({ id: 'bmonlog01', kind: 'monitor', toolUseId: 'toolu_tail', title: 'Monitor the dev server log' });
    seed([running], [TAIL_CALL]);
    const view = renderList([running]);
    expect(within(row('bmonlog01')).getByTestId('agent-time-limit').dataset.phase).toBe('soon');
    const stopped = { ...running, status: 'stopped' as const, stopReason: 'time_limit' as const, endedAt: NOW };
    view.rerender(inSession(<AgentsList conversationId={CONV} tasks={[stopped]} now={NOW} onStop={async () => undefined} />));
    fireEvent.click(screen.getByTestId('agents-finished-toggle'));
    expect(within(row('bmonlog01')).getByTestId('agent-stop-reason').textContent).toBe('Stopped at its background time limit');
    expect(within(row('bmonlog01')).getByTestId('agent-restart')).toBeTruthy();
  });

  it('a shell stopped at its time limit gets Restart ▾ where Stop was: run it in a terminal, typed in and not run', async () => {
    const tasks = [preview()];
    seed(tasks);
    renderList(tasks);
    fireEvent.click(screen.getByTestId('agents-finished-toggle'));
    const r = row('bpreview1');
    expect(within(r).getByTestId('agent-stop-reason').textContent).toBe('Stopped at its background time limit');
    expect(within(r).queryByTestId('agent-stop')).toBeNull();
    const menu = await openMenu(within(r).getByRole('button', { name: 'More ways to restart' }));
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual([
      expect.stringContaining('Run it in a terminal'), expect.stringContaining('Ask Claude to start it again'),
    ]);
    expect(items[0]!.textContent).toContain(`Opens a terminal tab in ${HARBOR} with npm run preview typed in. Terminals have no time limit.`);
    expect(items[1]!.textContent).toContain('Sends Claude a message to run it again in the background with a longer timeout. It stops again after 2 hours at most.');
    expect(menu.textContent).toContain('Restart on its own runs it in a terminal. Claude Code stops a background command after 30 minutes unless Claude sets a timeout, 2 hours at most.');
    await waitFor(() => expect(document.activeElement).toBe(items[0]));   // ↵ picks the default

    fireEvent.click(items[0]!);
    // The open names the task too, so main's summary — the phone's view of it — leaves the stop out (§5.8 summaries).
    await waitFor(() => expect(api.terminal.open).toHaveBeenCalledWith(CONV, expect.objectContaining({ kind: 'shell', initialInput: 'npm run preview', limitTaskId: 'bpreview1' })));
    const [tab] = Object.values(useTerminalStore.getState().sessions);
    expect(tab).toMatchObject({ label: 'npm run preview', typing: true, note: 'Typing in “Serve the preview build” once the shell is ready…' });
    await waitFor(() => expect(useTerminalStore.getState().sessions[tab!.key]?.status).toBe('running'));
    typedIn('pty-1');
    expect(useTerminalStore.getState().sessions[tab!.key]).toMatchObject({
      awaitingRun: true, note: 'Typed in for “Serve the preview build”. Press ↵ to run it; this terminal has no time limit.',
    });
    expect(api.terminal.write).not.toHaveBeenCalled();   // typed in by main, never run
    expect(useUiStore.getState().terminalOpen).toBe(true);   // the right panel is on screen: its dock shows the tab
  });

  it('Run it in a terminal from the Restart menu leaves focus with the new tab, never back on the chevron; Ask Claude hands it back', async () => {
    const tasks = [preview()];
    seed(tasks);
    renderList(tasks);
    fireEvent.click(screen.getByTestId('agents-finished-toggle'));
    const chevron = within(row('bpreview1')).getByRole('button', { name: 'More ways to restart' });
    const menu = await openMenu(chevron);
    const run = within(menu).getByRole('menuitem', { name: /Run it in a terminal/ });
    await waitFor(() => expect(document.activeElement).toBe(run));
    fireEvent.keyDown(run, { key: 'Enter' });
    await waitFor(() => expect(api.terminal.open).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await act(() => new Promise((r) => setTimeout(r, 50)));   // Radix gives focus back on a timer after the menu unmounts
    expect(document.activeElement).not.toBe(chevron);   // a ↵ there would open the menu again, and a second tab
    // Ask Claude moves nothing: the chevron has the focus again.
    const again = await openMenu(chevron);
    fireEvent.keyDown(within(again).getByRole('menuitem', { name: /Ask Claude to start it again/ }), { key: 'Enter' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(chevron));
  });

  it("Restart on its own runs it in a terminal; Ask Claude sends the restart message with the composer's ↵ (never send-now)", async () => {
    const tasks = [preview()];
    seed(tasks);
    renderList(tasks);
    fireEvent.click(screen.getByTestId('agents-finished-toggle'));
    fireEvent.click(within(row('bpreview1')).getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(api.terminal.open).toHaveBeenCalledTimes(1));
    const menu = await openMenu(within(row('bpreview1')).getByRole('button', { name: 'More ways to restart' }));
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Ask Claude to start it again/ }));
    await waitFor(() => expect(api.conversations.send).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.conversations.send).mock.calls[0]).toEqual([CONV, PREVIEW_MESSAGE]);
  });

  it("Ask Claude is disabled, naming the reason, when the session's account can't send", async () => {
    const tasks = [preview()];
    seed(tasks);
    renderList(tasks, "claude-work isn't available — switch account to continue");
    fireEvent.click(screen.getByTestId('agents-finished-toggle'));
    const menu = await openMenu(within(row('bpreview1')).getByRole('button', { name: 'More ways to restart' }));
    const ask = within(menu).getByRole('menuitem', { name: /Ask Claude to start it again/ });
    expect(ask.getAttribute('aria-disabled')).toBe('true');
    expect(ask.textContent).toContain("claude-work isn't available — switch account to continue");
    fireEvent.click(ask);
    expect(api.conversations.send).not.toHaveBeenCalled();
  });

  it('a command with a line break is never typed in: Copy the command, saying why', async () => {
    const tasks = [preview()];
    seed(tasks, [bgBash('toolu_prev', 'bpreview1', { command: 'cd web\nnpm run preview', description: 'Serve the preview build' })]);
    renderList(tasks);
    fireEvent.click(screen.getByTestId('agents-finished-toggle'));
    const menu = await openMenu(within(row('bpreview1')).getByRole('button', { name: 'More ways to restart' }));
    const copy = within(menu).getByRole('menuitem', { name: /Copy the command/ });
    expect(copy.textContent).toContain("It has a line break or another control character, so MuxCode won't type it into a terminal, where it could run by itself.");
    expect(menu.textContent).toContain('Restart on its own copies the command.');
    fireEvent.click(copy);
    await waitFor(() => expect(api.app.copyText).toHaveBeenCalledWith('cd web\nnpm run preview'));
    expect(api.terminal.open).not.toHaveBeenCalled();
    fireEvent.click(within(row('bpreview1')).getByRole('button', { name: 'Restart' }));
    expect(api.terminal.open).not.toHaveBeenCalled();
    expect(api.app.copyText).toHaveBeenCalledTimes(2);
  });
});

describe('reaching a row (uiStore.showAgentsTask)', () => {
  it('opens Agents › List, opens Finished, rings the row for about 1.6 s and opens its Restart menu', async () => {
    const tasks = [shell({ startedAt: NOW - MIN }), preview()];
    seed(tasks);
    renderList(tasks);
    expect(row('bpreview1')).toBeNull();   // Finished is collapsed
    act(() => useUiStore.getState().showAgentsTask(CONV, 'bpreview1', { openRestart: true }));
    expect(useAgentsViewStore.getState().byConv[CONV]?.view).toBe('list');
    expect(window.location.hash).toContain(`/s/${CONV}/agents`);
    await waitFor(() => expect(row('bpreview1')?.dataset.ringed).toBe('true'));
    expect((await screen.findByRole('menu')).textContent).toContain('Run it in a terminal');
    await waitFor(() => expect(row('bpreview1').dataset.ringed).toBeUndefined(), { timeout: AGENTS_FOCUS_RING_MS + 2_000 });
  });

  it('under StrictMode too the ring goes after about 1.6 s: the request, set before the list mounts, is served once', async () => {
    const tasks = [shell()];
    seed(tasks);
    act(() => useUiStore.getState().showAgentsTask(CONV, 'bdevsrv01'));   // as the links do: the request first, then the tab mounts
    render(<StrictMode>{inSession(<AgentsList conversationId={CONV} tasks={tasks} now={NOW} onStop={async () => undefined} />)}</StrictMode>);
    await waitFor(() => expect(row('bdevsrv01')?.dataset.ringed).toBe('true'));
    await waitFor(() => expect(row('bdevsrv01').dataset.ringed).toBeUndefined(), { timeout: AGENTS_FOCUS_RING_MS + 2_000 });
  });

  it("the row it reaches takes the focus (the link that had it went with the Chat tab); with the Restart menu, its first item does", async () => {
    const tasks = [shell(), preview()];
    seed(tasks);
    act(() => useUiStore.getState().showAgentsTask(CONV, 'bdevsrv01'));
    const view = renderList(tasks);
    await waitFor(() => expect(document.activeElement).toBe(within(row('bdevsrv01')).getByTestId('agent-output-toggle')));
    view.unmount();
    act(() => useUiStore.getState().showAgentsTask(CONV, 'bpreview1', { openRestart: true }));
    renderList(tasks);
    const menu = await screen.findByRole('menu');
    await waitFor(() => expect(document.activeElement).toBe(within(menu).getByRole('menuitem', { name: /Run it in a terminal/ })));
  });

  it('a request for a task the list has not got yet waits for it, and is served once', async () => {
    seed([]);
    const view = renderList([]);
    act(() => useUiStore.getState().showAgentsTask(CONV, 'bdevsrv01'));
    const tasks = [shell()];
    view.rerender(inSession(<AgentsList conversationId={CONV} tasks={tasks} now={NOW} onStop={async () => undefined} />));
    await waitFor(() => expect(row('bdevsrv01').dataset.ringed).toBe('true'));
    expect(screen.queryByRole('menu')).toBeNull();   // no openRestart
  });
});

describe('the notice above the composer', () => {
  const notice = () => screen.getByTestId('limit-notice');

  it('soon: "The dev server stops in about 5 min", the estimate tooltip, Let it stop and no ✕', async () => {
    seed([shell()]);
    render(<BackgroundLimitNotice conversationId={CONV} />);
    expect(notice().dataset.state).toBe('soon');
    expect(notice().dataset.tone).toBe('warning');
    expect(notice().querySelector('[data-banner-title]')!.textContent).toBe('The dev server stops in about 5 min');
    expect(notice().querySelector('[data-banner-detail]')!.textContent).toBe(`npm run dev·started ${formatClock(NOW - 25 * MIN)}·≈ 30 min limit`);
    expect(await tipOf(screen.getByTestId('limit-why'))).toBe(
      `Stops at about ${formatClock(NOW + 5 * MIN)}. That's an estimate, not a deadline from Claude Code.`
      + "Claude Code stops a background command 30 min after it starts, or at the timeout Claude asked for (2 h at most), and doesn't say when. Terminals in MuxCode have no limit.",
    );
    expect(within(notice()).queryByRole('button', { name: 'Dismiss' })).toBeNull();
    fireEvent.click(screen.getByTestId('limit-let-stop'));
    expect(screen.queryByTestId('limit-notice')).toBeNull();
  });

  it('Move it to a terminal: typed in, the notice says it is ready there, and the first ↵ stops the background copy first', async () => {
    seed([shell()]);
    render(<BackgroundLimitNotice conversationId={CONV} />);
    fireEvent.click(screen.getByTestId('limit-terminal'));
    await waitFor(() => expect(api.terminal.open).toHaveBeenCalledWith(CONV, expect.objectContaining({ initialInput: 'npm run dev', limitTaskId: 'bdevsrv01' })));
    expect(notice().dataset.state).toBe('in-terminal');
    expect(notice().querySelector('[data-banner-title]')!.textContent).toBe('The dev server is ready in a terminal');
    expect(notice().textContent).toContain('press ↵ there: the background copy stops first');
    const key = Object.keys(useTerminalStore.getState().sessions)[0]!;
    await waitFor(() => expect(useTerminalStore.getState().sessions[key]?.status).toBe('running'));
    typedIn('pty-1');
    expect(notice().dataset.state).toBe('in-terminal');
    expect(useTerminalStore.getState().sessions[key]?.note).toBe(
      'Typed in for “Start the dev server”. Press ↵ to stop the background copy and run it here; this terminal has no time limit.',
    );
    expect(api.conversations.stopBackgroundTask).not.toHaveBeenCalled();   // it keeps running until ↵

    act(() => useTerminalStore.getState().write(key, '\r'));
    await waitFor(() => expect(api.conversations.stopBackgroundTask).toHaveBeenCalledWith(CONV, 'bdevsrv01'));
    expect(useTerminalStore.getState().sessions[key]?.note).toBe('Stopping the background copy so its port is free…');
    expect(api.terminal.write).not.toHaveBeenCalled();   // the ↵ waits for the stop to land
    setTasks([shell({ status: 'stopped', endedAt: Date.now(), summary: 'Background command "Start the dev server" was stopped' })]);
    await waitFor(() => expect(api.terminal.write).toHaveBeenCalledWith('pty-1', '\r'));
    expect(screen.queryByTestId('limit-notice')).toBeNull();   // done: it runs in the terminal now
  });

  it('stopped: neutral, Run it in a terminal, Ask Claude (its tooltip shows the exact message), Show in Agents and ✕', async () => {
    seed([preview()]);
    render(<BackgroundLimitNotice conversationId={CONV} />);
    expect(notice().dataset.state).toBe('stopped');
    expect(notice().dataset.tone).toBe('info');
    expect(notice().querySelector('[data-banner-title]')!.textContent).toBe('The preview build stopped at its time limit');
    expect(notice().querySelector('[data-banner-detail]')!.textContent).toBe('npm run preview');
    expect(await tipOf(screen.getByTestId('limit-ask'))).toBe(`Sends Claude this message:“${PREVIEW_MESSAGE}” It waits in the queue if a turn is running.`);
    fireEvent.click(screen.getByTestId('limit-show'));
    expect(useUiStore.getState().agentsFocusRequest).toMatchObject({ conversationId: CONV, taskId: 'bpreview1', openRestart: false });
    fireEvent.click(screen.getByTestId('limit-ask'));
    await waitFor(() => expect(api.conversations.send).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.conversations.send).mock.calls[0]).toEqual([CONV, PREVIEW_MESSAGE]);   // ↵ semantics: no send-now option
    await waitFor(() => expect(screen.queryByTestId('limit-notice')).toBeNull());
  });

  it('stopped: Ask Claude is disabled with the reason when the account cannot send; ✕ dismisses', async () => {
    seed([preview()]);
    render(<BackgroundLimitNotice conversationId={CONV} sendBlock="claude-work needs to be connected again" />);
    const ask = screen.getByTestId('limit-ask');
    expect(ask.getAttribute('aria-disabled')).toBe('true');
    expect(await tipOf(ask)).toBe('claude-work needs to be connected again');
    fireEvent.click(ask);
    expect(api.conversations.send).not.toHaveBeenCalled();
    fireEvent.click(within(notice()).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByTestId('limit-notice')).toBeNull();
    expect(useBackgroundLimitStore.getState().dismissed[CONV]).toEqual(['bpreview1']);
  });

  it('Run it in a terminal: in-terminal until ↵ runs it, then gone; ✕ on it hides it', async () => {
    seed([preview()]);
    render(<BackgroundLimitNotice conversationId={CONV} />);
    fireEvent.click(screen.getByTestId('limit-terminal'));
    await waitFor(() => expect(notice().dataset.state).toBe('in-terminal'));
    expect(notice().textContent).toContain('press ↵ there to start it·no time limit in a terminal');
    const key = Object.keys(useTerminalStore.getState().sessions)[0]!;
    await waitFor(() => expect(useTerminalStore.getState().sessions[key]?.status).toBe('running'));
    typedIn('pty-1');
    act(() => useTerminalStore.getState().write(key, '\r'));
    await waitFor(() => expect(api.terminal.write).toHaveBeenCalledWith('pty-1', '\r'));
    expect(api.conversations.stopBackgroundTask).not.toHaveBeenCalled();   // it had stopped already
    expect(screen.queryByTestId('limit-notice')).toBeNull();
  });

  it("a shell that never got ready to have it typed in brings the notice back, and the tab's line offers the command to copy", async () => {
    seed([preview()]);
    render(<BackgroundLimitNotice conversationId={CONV} />);
    fireEvent.click(screen.getByTestId('limit-terminal'));
    await waitFor(() => expect(notice().dataset.state).toBe('in-terminal'));   // while main waits for the shell
    const key = Object.keys(useTerminalStore.getState().sessions)[0]!;
    await waitFor(() => expect(useTerminalStore.getState().sessions[key]?.status).toBe('running'));
    typedIn('pty-1', false);
    expect(notice().dataset.state).toBe('stopped');
    expect(useTerminalStore.getState().sessions[key]).toMatchObject({
      copy: 'npm run preview', note: "This shell never said it was ready, so “Serve the preview build” wasn't typed in. Copy the command to run it here.",
    });
  });

  it('a tab closed before its ↵ brings the notice back', async () => {
    seed([preview()]);
    render(<BackgroundLimitNotice conversationId={CONV} />);
    fireEvent.click(screen.getByTestId('limit-terminal'));
    await waitFor(() => expect(notice().dataset.state).toBe('in-terminal'));
    const key = Object.keys(useTerminalStore.getState().sessions)[0]!;
    await act(() => useTerminalStore.getState().close(key));
    expect(notice().dataset.state).toBe('stopped');
  });

  it('cleared when Claude starts the same command again; the new one has its own estimate', () => {
    const again = shell({ id: 'bpreview2', toolUseId: 'toolu_prev2', title: 'Serve the preview build', startedAt: NOW - MIN });
    seed([again, preview()], [PREVIEW_CALL, bgBash('toolu_prev2', 'bpreview2', { command: 'npm run preview', description: 'Serve the preview build', timeout: 7_200_000 })]);
    render(<BackgroundLimitNotice conversationId={CONV} />);
    expect(screen.queryByTestId('limit-notice')).toBeNull();
  });

  it('several commands at once: one notice with Show in Agents', () => {
    seed([shell(), shell({ id: 'bwatch001', toolUseId: 'toolu_watch', title: 'Watch the build', startedAt: NOW - 26 * MIN })]);
    render(<BackgroundLimitNotice conversationId={CONV} />);
    expect(notice().dataset.state).toBe('several');
    expect(notice().querySelector('[data-banner-title]')!.textContent).toBe('2 background commands stop in about 4 min');
    fireEvent.click(within(notice()).getByRole('button', { name: 'Show in Agents' }));
    expect(useUiStore.getState().agentsFocusRequest).toMatchObject({ taskId: 'bwatch001' });
    fireEvent.click(within(notice()).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByTestId('limit-notice')).toBeNull();
    expect([...useBackgroundLimitStore.getState().dismissed[CONV]!].sort()).toEqual(['bdevsrv01', 'bwatch001']);
  });

  it('copies a command it will not type in, and says why', async () => {
    seed([preview()], [bgBash('toolu_prev', 'bpreview1', { command: 'npm run preview\u001b[A', description: 'Serve the preview build' })]);
    render(<BackgroundLimitNotice conversationId={CONV} />);
    const copy = screen.getByTestId('limit-copy');
    expect(await tipOf(copy)).toContain("won't type it into a terminal, where it could run by itself");
    fireEvent.click(copy);
    expect(api.app.copyText).toHaveBeenCalledWith('npm run preview\u001b[A');
    expect(api.terminal.open).not.toHaveBeenCalled();
  });

  it('says nothing for a command far from its limit, a monitor, or a terminal session', () => {
    seed([shell({ startedAt: NOW - 5 * MIN }), shell({ id: 'bmon00001', kind: 'monitor', toolUseId: 'toolu_monitor' }), shell({ id: 'bdisk0001', source: 'disk' })]);
    render(<BackgroundLimitNotice conversationId={CONV} />);
    expect(screen.queryByTestId('limit-notice')).toBeNull();
  });
});

describe("the Bash card's link to its task", () => {
  it('"In background ›" while it runs: the launch line shows, and the link opens Agents › List on the row', async () => {
    seed([shell()]);
    render(inSession(<BashOutputCard tool={DEV_CALL} />));
    expect(screen.getByTestId('bash-output').textContent).toContain('Command running in background with ID: bdevsrv01.');
    const link = screen.getByTestId('bash-bg-link');
    expect(link.textContent).toBe('In background');
    expect(await tipOf(link)).toBe('Running in the background · show it in Agents⌘6');
    fireEvent.click(link);
    expect(useUiStore.getState().agentsFocusRequest).toMatchObject({ conversationId: CONV, taskId: 'bdevsrv01', openRestart: false });
  });

  it('"Stopped ›" once the CLI stopped it at its limit: the row opens with its Restart menu', () => {
    seed([preview()]);
    render(inSession(<BashOutputCard tool={PREVIEW_CALL} />));
    const link = screen.getByTestId('bash-bg-link');
    expect(link.textContent).toBe('Stopped');
    fireEvent.click(link);
    expect(useUiStore.getState().agentsFocusRequest).toMatchObject({ taskId: 'bpreview1', openRestart: true });
  });

  it('no link for a command that ran in the foreground, or one no task is listed for', () => {
    const fg = tool('fg', 'Bash', { command: 'npm test' }, 'done', { toolUseId: 'toolu_fg', result: { text: 'ok', isError: false, structured: { stdout: 'ok', stderr: '' } } });
    seed([shell({ id: 'bfg000001', toolUseId: 'toolu_fg', background: false, status: 'completed' })]);
    render(inSession(<><BashOutputCard tool={fg} /><BashOutputCard tool={PREVIEW_CALL} /></>));
    expect(screen.queryAllByTestId('bash-bg-link')).toHaveLength(0);
  });
});

describe('SplitButton', () => {
  it('runs the default from the main segment, and opens its menu from the chevron with the first choice focused', async () => {
    const main = vi.fn();
    const other = vi.fn();
    render(
      <SplitButton onClick={main} menuLabel="More ways to restart" menu={<><DropdownMenuItem onSelect={other}>First</DropdownMenuItem><DropdownMenuItem>Second</DropdownMenuItem></>}>
        Restart
      </SplitButton>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    expect(main).toHaveBeenCalledTimes(1);
    const menu = await openMenu(screen.getByRole('button', { name: 'More ways to restart' }));
    const first = within(menu).getByRole('menuitem', { name: 'First' });
    await waitFor(() => expect(document.activeElement).toBe(first));
    fireEvent.keyDown(first, { key: 'Enter' });
    await waitFor(() => expect(other).toHaveBeenCalledTimes(1));
    expect(main).toHaveBeenCalledTimes(1);
  });

  it('disabled: neither segment acts', () => {
    const main = vi.fn();
    render(<SplitButton disabled onClick={main} menuLabel="More" menu={<DropdownMenuItem>First</DropdownMenuItem>}>Restart</SplitButton>);
    expect(screen.getByRole('button', { name: 'Restart' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'More' }).hasAttribute('disabled')).toBe(true);
  });
});
