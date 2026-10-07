// Sending while Claude works never stops background work (ARCHITECTURE §5.8 message queue, turn binding, respawns; TF 5.4, 5.8):
// perTaskStopAffordance in every initialize, send now as 2.1.292's `priority: "now"`, the older CLI's interrupt fallback, the phase of a
// background agent's ask and of a turn the CLI starts by itself, and the respawns and /clear that would end background work: bypass
// switched off in Settings leaves bypass live while its restart waits, a Stop ends a waiting restart, and a limit keeps an agent's card.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { backgroundCounts } from '@shared/transcript/background';
import { ClaudeProcess } from '../../../src/main/claude/ClaudeProcess';
import {
  BYPASS_OFF_PENDING_BACKGROUND_NOTE, BYPASS_PENDING_BACKGROUND_NOTE, BYPASS_RESTART_NOTE, CLEAR_BACKGROUND_MESSAGE,
} from '../../../src/main/sessions/SessionManager';
import { setScenario } from '../../fixtures/home.mjs';
import { makeHarness, type Harness } from './harness';

let H: Harness;

beforeEach(async () => {
  H = await makeHarness();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await H.cleanup();
});

type Kind<K extends ChatItem['kind']> = Extract<ChatItem, { kind: K }>;
const ofKind = <K extends ChatItem['kind']>(items: ChatItem[], kind: K) => items.filter((i): i is Kind<K> => i.kind === kind);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Spy = { mock: { calls: unknown[][] } };
const userFrames = (spy: Spy) => spy.mock.calls.map((c) => c[0] as Record<string, any>).filter((f) => f?.type === 'user');
const requests = (spy: Spy, subtype: string) => spy.mock.calls.filter((c) => c[0] === subtype);
const running = async (id: string) => backgroundCounts(await H.sm.backgroundTasks(id)).running;
const stopped = async (id: string) => (await H.sm.backgroundTasks(id)).filter((t) => t.status === 'stopped').length;

/** The `agents` scenario's two background tasks (a sub-agent and a workflow) run, the turn that launched them over. */
async function withBackground(): Promise<string> {
  setScenario(H.defaultProfile.dir, 'agents');
  const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
  await H.sendAndWait(conv.id, 'run the checks');
  await H.waitFor(async () => (await running(conv.id)) === 2, 'two background tasks');
  setScenario(H.defaultProfile.dir, null);
  return conv.id;
}

/** A slow turn that has said its system/init (so the session knows the CLI's capabilities), streaming its reply. */
async function slowTurn(id: string, ms = '20000'): Promise<void> {
  H.extraEnv.FAKE_CLAUDE_SLOW_MS = ms;
  setScenario(H.defaultProfile.dir, 'slow');
  await H.sm.send(id, 'Take your time');
  await H.waitFor(() => ofKind(H.items(id), 'assistant_text').some((i) => i.streaming && i.text.startsWith('Slow reply to: Take your time')), 'the slow reply streaming');
  setScenario(H.defaultProfile.dir, null);
}

describe('initialize (TF 5.8)', () => {
  it('declares perTaskStopAffordance in every initialize, with no SDK server too, and never rapidFollowupPreempt', async () => {
    const request = vi.spyOn(ClaudeProcess.prototype, 'request');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    const init = requests(request, 'initialize');
    expect(init).toHaveLength(1);
    expect(init[0]![1]).toEqual({ perTaskStopAffordance: true });
    expect(init[0]![1]).not.toHaveProperty('rapidFollowupPreempt');
    expect(init[0]![1]).not.toHaveProperty('systemPrompt');
  });
});

describe('send now (§5.8 message queue, TF 5.4)', () => {
  it('2.1.292: writes priority "now" with origin human and no interrupt; the preempted result keeps the turn; background work runs on', async () => {
    const id = await withBackground();
    const sent = vi.spyOn(ClaudeProcess.prototype, 'trySend');
    const request = vi.spyOn(ClaudeProcess.prototype, 'request');
    H.notifications.length = 0;
    await slowTurn(id);
    await H.sm.send(id, 'Then update the README');                         // ↵: MuxCode's queue
    await H.sm.send(id, 'Stop, fix the build first', { interrupt: true });  // ⌘↵: straight to the CLI
    expect(requests(request, 'interrupt')).toEqual([]);
    const now = userFrames(sent).find((f) => f.message.content === 'Stop, fix the build first')!;
    expect(now).toMatchObject({ priority: 'now', origin: { kind: 'human' } });
    expect(H.state(id)?.queuedMessages?.map((m) => [m.text, m.interrupt === true])).toEqual([['Then update the README', false]]);

    await H.waitFor(() => ofKind(H.items(id), 'turn_result').length === 4 && H.state(id)?.phase === 'idle', 'the "now" turn and the queued one');
    expect(ofKind(H.items(id), 'turn_result').map((t) => t.isError)).toEqual([false, false, false, false]);
    expect(userFrames(sent).map((f) => f.message.content)).toEqual(['Take your time', 'Stop, fix the build first', 'Then update the README']);
    expect(userFrames(sent).every((f) => f.origin?.kind === 'human')).toBe(true);
    // The slow turn's result names only its own prompt (aborted_streaming): until the "now" turn's result the session never went idle,
    // and the queued message waited for it. One "finished" for the owner's work.
    const seen = new Set<string>();
    const phaseAfter: [number, string][] = [];
    for (const e of H.events) {
      if (e.type === 'session.items' && e.conversationId === id) for (const i of e.items) if (i.kind === 'turn_result') seen.add(i.id);
      if (e.type === 'session.state' && e.state.conversationId === id) phaseAfter.push([seen.size, e.state.phase]);
    }
    expect(phaseAfter.filter(([n]) => n === 2).map(([, p]) => p)).not.toContain('idle');
    expect(phaseAfter.filter(([n]) => n === 2).length).toBeGreaterThan(0);
    expect(H.notifications.filter((n) => n.kind === 'turn')).toHaveLength(1);
    // The background agent and workflow were never stopped (the fake's sweep would settle both as stopped).
    expect(await stopped(id)).toBe(0);
  });

  it('an older CLI (no interrupt_send_now_v1): queued first and the turn interrupted — the turn only, background work runs on', async () => {
    H.extraEnv.FAKE_CLAUDE_NO_SEND_NOW = '1';
    const id = await withBackground();
    const sent = vi.spyOn(ClaudeProcess.prototype, 'trySend');
    const request = vi.spyOn(ClaudeProcess.prototype, 'request');
    await slowTurn(id);
    await H.sm.send(id, 'Then update the README');
    await H.sm.send(id, 'Stop, fix the build first', { interrupt: true });
    const queued = H.events.flatMap((e) => (e.type === 'session.state' && e.state.conversationId === id && e.state.queuedMessages ? [e.state.queuedMessages] : []));
    expect(queued.find((q) => q.some((m) => m.interrupt))?.map((m) => [m.text, m.interrupt === true]))
      .toEqual([['Stop, fix the build first', true], ['Then update the README', false]]);
    expect(requests(request, 'interrupt')).toHaveLength(1);
    await H.waitFor(() => ofKind(H.items(id), 'turn_result').length === 4 && H.state(id)?.phase === 'idle', 'the interrupted turn and both queued turns');
    expect(ofKind(H.items(id), 'turn_result')[1]!.isError).toBe(true);   // the slow turn was interrupted
    expect(userFrames(sent).map((f) => f.message.content)).toEqual(['Take your time', 'Stop, fix the build first', 'Then update the README']);
    expect(userFrames(sent).every((f) => f.priority === 'later')).toBe(true);
    expect(await stopped(id)).toBe(0);   // the interrupt stopped the turn only (perTaskStopAffordance)
  });

  it('a slash command never goes now: ⌘↵ on "/compact" queues it like ↵, with no interrupt', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    const sent = vi.spyOn(ClaudeProcess.prototype, 'trySend');
    const request = vi.spyOn(ClaudeProcess.prototype, 'request');
    await slowTurn(conv.id, '1500');
    await H.sm.send(conv.id, '/compact', { interrupt: true });
    expect(requests(request, 'interrupt')).toEqual([]);
    expect(H.state(conv.id)?.queuedMessages?.map((m) => [m.text, m.interrupt === true])).toEqual([['/compact', false]]);
    await H.waitFor(() => H.state(conv.id)?.phase === 'idle' && !H.state(conv.id)?.queuedMessages && userFrames(sent).length === 2, 'the queued command sent', 20_000);
    expect(userFrames(sent)[1]).toMatchObject({ priority: 'later', message: { content: '/compact' } });
  });
});

describe('interrupt (TF 5.8)', () => {
  it('is a no-op with no turn running; the background work runs on', async () => {
    const id = await withBackground();
    const request = vi.spyOn(ClaudeProcess.prototype, 'request');
    await H.sm.interrupt(id);
    expect(requests(request, 'interrupt')).toEqual([]);
    await sleep(200);
    expect(await running(id)).toBe(2);
  });

  it('an idle interrupt reaching the CLI spares background work with the flag, and kills it without', async () => {
    const id = await withBackground();
    const live = (H.sm as unknown as { lives: Map<string, { proc: ClaudeProcess }> }).lives.get(id)!;
    await live.proc.request('interrupt', {});   // MuxCode itself never sends one at idle
    await sleep(300);
    expect(await running(id)).toBe(2);

    // The same idle interrupt from a process that was not told perTaskStopAffordance (as MuxCode was before) sweeps them all.
    const original = ClaudeProcess.prototype.request;
    vi.spyOn(ClaudeProcess.prototype, 'request').mockImplementation(function (this: ClaudeProcess, subtype: string, payload?: unknown, ...rest: unknown[]) {
      const p = subtype === 'initialize' && payload && typeof payload === 'object' ? Object.fromEntries(Object.entries(payload).filter(([k]) => k !== 'perTaskStopAffordance')) : payload;
      return (original as (...a: unknown[]) => Promise<unknown>).call(this, subtype, p, ...rest);
    } as never);
    const other = await withBackground();
    const proc = (H.sm as unknown as { lives: Map<string, { proc: ClaudeProcess }> }).lives.get(other)!.proc;
    await proc.request('interrupt', {});
    await H.waitFor(async () => (await running(other)) === 0, 'the sweep');
    expect(await stopped(other)).toBe(2);
  });
});

describe('phases: a background agent asks, and the CLI starts a turn by itself (TF 5.4)', () => {
  it("an ask after the turn's result (agent_id) shows a card but no turn: ↵ sends, answering returns to idle", async () => {
    setScenario(H.defaultProfile.dir, 'background');
    H.extraEnv.FAKE_CLAUDE_BG_MS = '400';
    const sent = vi.spyOn(ClaudeProcess.prototype, 'trySend');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'index the berths with permission');
    const card = await H.waitFor(() => H.state(conv.id)?.pendingPermissions[0], "the background agent's card");
    expect(card.toolName).toBe('Write');
    expect(H.state(conv.id)?.phase).toBe('idle');                   // not running, not requires_action: no turn runs
    expect(H.notifications.some((n) => n.kind === 'approval')).toBe(true);
    setScenario(H.defaultProfile.dir, null);
    await H.sm.send(conv.id, 'And what about the fees?');           // written at once, not queued behind a phantom turn
    expect(H.state(conv.id)?.queuedMessages).toBeUndefined();
    expect(userFrames(sent).map((f) => f.message.content)).toContain('And what about the fees?');
    await H.waitFor(() => H.state(conv.id)?.phase === 'idle' && ofKind(H.items(conv.id), 'turn_result').length === 2, 'the sent turn');
    expect(H.state(conv.id)?.pendingPermissions.map((p) => p.requestId)).toEqual([card.requestId]);   // its result kept the agent's card
    await H.sm.respondPermission(conv.id, card.requestId, { behavior: 'allow' });
    expect(H.state(conv.id)?.phase).toBe('idle');
    expect(H.state(conv.id)?.pendingPermissions).toEqual([]);
  });

  it('a wake turn shows running until its result, and rings nothing', async () => {
    setScenario(H.defaultProfile.dir, 'background');
    H.extraEnv.FAKE_CLAUDE_BG_MS = '300';
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'index the berths');
    const finished = H.notifications.filter((n) => n.kind === 'turn').length;
    const firstResult = H.events.findIndex((e) => e.type === 'session.items' && e.conversationId === conv.id && e.items.some((i) => i.kind === 'turn_result'));
    expect(firstResult).toBeGreaterThan(-1);
    await H.waitFor(() => H.events.slice(firstResult).some((e) => e.type === 'session.state' && e.state.conversationId === conv.id
      && e.state.phase === 'running'), 'the wake turn running');
    await H.waitFor(() => ofKind(H.items(conv.id), 'turn_result').length === 2 && H.state(conv.id)?.phase === 'idle', 'the wake turn ended');
    expect(ofKind(H.items(conv.id), 'assistant_text').at(-1)?.text).toBe('Noted: Index the berths finished');
    expect(H.notifications.filter((n) => n.kind === 'turn')).toHaveLength(finished);
  });
});

describe('background work holds what would end it (§5.8 respawns, §5.8d)', () => {
  it('/clear refuses while background work runs', async () => {
    const id = await withBackground();
    await expect(H.sm.clearContext(id)).rejects.toThrow(CLEAR_BACKGROUND_MESSAGE);
    expect(H.store.getConversation(id)!.segments).toHaveLength(1);
  });

  it('a respawn asked for while background work runs waits for it, says so, and runs once the work has ended', async () => {
    H.settings.allowBypassPermissions = true;
    const id = await withBackground();
    await H.sm.setPermissionMode(id, 'bypassPermissions');           // no turn runs, but a restart would end the agent and the workflow
    expect(H.state(id)).toMatchObject({ permissionModePending: true, phase: 'idle', permissionMode: 'bypassPermissions' });
    expect(ofKind(H.items(id), 'system_note').map((n) => n.text)).toContain(BYPASS_PENDING_BACKGROUND_NOTE);
    await sleep(300);
    expect(H.log()).toHaveLength(1);
    for (const t of await H.sm.backgroundTasks(id)) if (t.status === 'running') await H.sm.stopBackgroundTask(id, t.id);
    await H.waitFor(() => H.log().length === 2 && H.state(id)?.phase === 'idle', 'the respawn once the work ended', 10_000);
    expect(H.log()[1]!.argv).toContain('--allow-dangerously-skip-permissions');
    expect(ofKind(H.items(id), 'system_note').map((n) => n.text)).toContain(BYPASS_RESTART_NOTE);
    expect(H.state(id)?.permissionModePending).toBeUndefined();
  });

  it("a respawn deferred at the turn's end leaves neither the queue nor the notification behind", async () => {
    H.settings.allowBypassPermissions = true;
    // One turn launches the agent and the workflow and then waits on a card: the restart is asked for mid-turn, a message queued.
    setScenario(H.defaultProfile.dir, 'agents');
    const sent = vi.spyOn(ClaudeProcess.prototype, 'trySend');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'run the checks with permission');
    const card = await H.waitFor(() => H.state(conv.id)?.pendingPermissions[0], 'the card');
    setScenario(H.defaultProfile.dir, null);
    await H.sm.send(conv.id, 'Then update the README');
    await H.sm.setPermissionMode(conv.id, 'bypassPermissions');
    expect(H.state(conv.id)?.permissionModePending).toBe(true);
    await H.sm.respondPermission(conv.id, card.requestId, { behavior: 'allow' });
    // The turn's end: the restart waits for the background work, the queued message goes to the running process.
    await H.waitFor(() => ofKind(H.items(conv.id), 'turn_result').length >= 1, 'the turn');
    expect(userFrames(sent).map((f) => f.message.content)).toEqual(['run the checks with permission', 'Then update the README']);
    expect(H.log()).toHaveLength(1);
    expect(H.state(conv.id)?.permissionModePending).toBe(true);
    await H.waitFor(() => ofKind(H.items(conv.id), 'turn_result').length === 2 && H.state(conv.id)?.phase === 'idle', 'the queued turn');
    expect(H.notifications.filter((n) => n.kind === 'turn')).toHaveLength(1);   // "finished" once, after the queued message's turn
  });

  /** A computer host that only records the modes the session tells it of (computer control's guard follows them, §5.21). */
  function modeHost(): string[] {
    const modes: string[] = [];
    H.computer = {
      declared: () => false, tools: () => [], instructions: '', version: '0.0.0', call: async () => ({ content: [] }), release: async () => undefined,
      turnEnded: () => undefined, permissionModeChanged: (_id, mode) => void modes.push(mode),
    };
    return modes;
  }

  it('bypass turned off in Settings leaves bypass live while the restart waits for background work; later turns stay in Ask', async () => {
    H.settings.allowBypassPermissions = true;
    const modes = modeHost();
    setScenario(H.defaultProfile.dir, 'agents');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, permissionMode: 'bypassPermissions' });
    await H.sendAndWait(conv.id, 'run the checks');
    await H.waitFor(async () => (await running(conv.id)) === 2, 'two background tasks');
    setScenario(H.defaultProfile.dir, null);

    H.settings.allowBypassPermissions = false;
    H.sm.applySettingsChanged();
    expect(H.state(conv.id)).toMatchObject({ permissionMode: 'default', phase: 'idle' });
    expect(H.state(conv.id)?.permissionModePending).toBeFalsy();
    await H.sendAndWait(conv.id, 'Hello again');                    // a new turn in the old process: its system/init says Ask
    expect(H.log()).toHaveLength(1);                                // the restart without the flag still waits for the work
    expect(await running(conv.id)).toBe(2);
    expect(H.state(conv.id)?.permissionMode).toBe('default');
    expect(H.store.getConversation(conv.id)?.permissionMode).toBe('default');
    expect(modes).toEqual(['bypassPermissions', 'default']);       // computer control never saw bypass again
  });

  it("an init still in bypass after Settings turned it off (the live switch failed) never takes the session's mode back", async () => {
    H.settings.allowBypassPermissions = true;
    H.extraEnv.FAKE_CLAUDE_SET_MODE_ERROR = 'Cannot set permission mode: refused by the test';
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const modes = modeHost();
    setScenario(H.defaultProfile.dir, 'agents');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, permissionMode: 'bypassPermissions' });
    await H.sendAndWait(conv.id, 'run the checks');
    await H.waitFor(async () => (await running(conv.id)) === 2, 'two background tasks');
    setScenario(H.defaultProfile.dir, null);

    H.settings.allowBypassPermissions = false;
    H.sm.applySettingsChanged();
    await H.waitFor(() => H.state(conv.id)?.permissionModePending === true, 'the drop pending behind the background work');
    expect(ofKind(H.items(conv.id), 'system_note').map((n) => n.text)).toContain(BYPASS_OFF_PENDING_BACKGROUND_NOTE);
    await H.sendAndWait(conv.id, 'Hello again');                    // the CLI's init says bypassPermissions
    expect(H.state(conv.id)?.permissionMode).toBe('default');
    expect(modes).toEqual(['bypassPermissions', 'default']);
  });

  it('a Stop during a wake turn with a restart waiting on the background work starts no new process', async () => {
    H.settings.allowBypassPermissions = true;
    setScenario(H.defaultProfile.dir, 'background');
    H.extraEnv.FAKE_CLAUDE_BG_MS = '1200';
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'index the berths');
    await H.sm.setPermissionMode(conv.id, 'bypassPermissions');      // waits for the background agent
    expect(H.state(conv.id)?.permissionModePending).toBe(true);
    let stopping: Promise<void> | undefined;
    H.sm.on('event', (e) => {
      if (!stopping && e.type === 'session.state' && e.state.conversationId === conv.id && e.state.phase === 'running') stopping = H.sm.stop(conv.id);
    });
    await H.waitFor(() => !!stopping, 'the wake turn, and the Stop', 10_000);
    await stopping;
    await H.waitFor(() => H.state(conv.id)?.phase === 'closed', 'the session closed');
    await sleep(500);
    expect(H.log()).toHaveLength(1);
    expect(H.state(conv.id)?.pid).toBeUndefined();
    expect(ofKind(H.items(conv.id), 'system_note').map((n) => n.text)).not.toContain(BYPASS_RESTART_NOTE);
  });
});

describe('a limit keeps the background agent card the CLI still waits on (§5.8 phases)', () => {
  it("a turn ending at a limit drops the turn's cards, not a background agent's: it can still be answered and the agent finishes", async () => {
    setScenario(H.defaultProfile.dir, 'background');
    H.extraEnv.FAKE_CLAUDE_BG_MS = '400';
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'index the berths with permission');
    const card = await H.waitFor(() => H.state(conv.id)?.pendingPermissions[0], "the background agent's card");
    expect(await running(conv.id)).toBe(1);
    setScenario(H.defaultProfile.dir, 'limit_on_first_turn');
    await H.sendAndWait(conv.id, 'And what about the fees?');
    await H.waitFor(() => H.state(conv.id)?.phase === 'limited', 'the limit');
    expect(H.state(conv.id)?.pendingPermissions.map((p) => p.requestId)).toEqual([card.requestId]);
    setScenario(H.defaultProfile.dir, null);
    await H.sm.respondPermission(conv.id, card.requestId, { behavior: 'allow' });
    expect(H.state(conv.id)?.pendingPermissions).toEqual([]);
    expect(H.state(conv.id)?.phase).toBe('limited');
    await H.waitFor(async () => (await running(conv.id)) === 0, 'the agent finishing', 10_000);
  });
});

describe('a scripted CLI: turn binding (TF 5.4 user_message_uuids) and cards', () => {
  const SCRIPTED_BIN = path.join(__dirname, 'scripted-claude.mjs');
  const init = { frame: { type: 'system', subtype: 'init', session_id: '$SID', model: 'claude-opus-4-5', permissionMode: 'default', mcp_servers: [] } };
  const text = (t: string) => ({ frame: { type: 'assistant', message: { id: '$UUID', role: 'assistant', model: 'claude-opus-4-5', content: [{ type: 'text', text: t }] }, parent_tool_use_id: null, session_id: '$SID', uuid: '$UUID' } });
  const result = (o: object) => ({ frame: { type: 'result', subtype: 'success', is_error: false, result: 'Done.', session_id: '$SID', usage: { input_tokens: 3, output_tokens: 2 }, ...o } });
  function script(turns: object[][]): void {
    const file = H.h.path('scripted-turns.json');
    fs.writeFileSync(file, JSON.stringify(turns));
    H.extraEnv.SCRIPT_TURNS = file;
    H.binary.path = SCRIPTED_BIN;
  }

  it('a result naming another prompt, or a wake turn, keeps the turn; the one naming it ends it; one without the list ends it', async () => {
    script([
      [init, text('Working.'), result({ user_message_uuids: ['$UUID'], terminal_reason: 'aborted_tools', queued_turn_count: 1 }), { waitMs: 300 },
        result({ origin: { kind: 'task-notification' } }), { waitMs: 300 }, text('Done.'), result({ user_message_uuids: ['$USER_UUID'], origin: { kind: 'human' } })],
      [init, text('Older CLI.'), result({})],
    ]);
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Hello');
    await H.waitFor(() => ofKind(H.items(conv.id), 'turn_result').length === 2, 'two results');
    expect(H.state(conv.id)?.phase).toBe('running');
    await H.waitFor(() => ofKind(H.items(conv.id), 'turn_result').length === 3 && H.state(conv.id)?.phase === 'idle', 'the result naming the prompt');
    await H.sm.send(conv.id, 'Again');
    await H.waitFor(() => ofKind(H.items(conv.id), 'turn_result').length === 4 && H.state(conv.id)?.phase === 'idle', 'the fallback');
  });

  it("a subagent's card shown during a turn waits on the owner like the turn's own: requires_action until both are answered", async () => {
    const ask = (id: string, agent?: string) => ({ frame: { type: 'control_request', request_id: id, request: {
      subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: `toolu_${id}`, ...(agent ? { agent_id: agent } : {}) } } });
    script([[init, ask('main'), ask('sub', 'a0123456789abcdef'), { waitMs: 1500 }, text('Done.'), result({ user_message_uuids: ['$USER_UUID'] })]]);
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Hello');
    await H.waitFor(() => H.state(conv.id)?.pendingPermissions.length === 2, 'both cards');
    expect(H.state(conv.id)?.phase).toBe('requires_action');
    await H.sm.respondPermission(conv.id, 'main', { behavior: 'allow' });
    expect(H.state(conv.id)?.phase).toBe('requires_action');   // the subagent's card still waits
    await H.sm.respondPermission(conv.id, 'sub', { behavior: 'allow' });
    expect(H.state(conv.id)?.phase).toBe('running');
    await H.waitFor(() => H.state(conv.id)?.phase === 'idle', 'the turn');
  });
});
