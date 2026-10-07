// Session mock (renderer-session slice of mockMux): the design transcript details, scripted streaming turns, permission requests,
// interrupts, send now and /clear as main does them (CLI 2.1.292), and auto-titles. Placeholder data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { MuxEvent } from '@shared/ipc';
import { ALWAYS_ALLOW_SUPPRESSED_MESSAGE } from '@shared/permissions';
import { CLEAR_BACKGROUND_MESSAGE, CLEAR_BUSY_MESSAGE, CLEAR_QUEUED_MESSAGE } from '@shared/slashCommands';
import { buildTranscript } from '../../../../src/renderer/src/components/session/chat/blocks';
import { createMockMux } from '../../../../src/renderer/src/mock/mockMux';

beforeEach(() => vi.useFakeTimers({ now: Date.UTC(2026, 8, 16, 12) }));
afterEach(() => vi.useRealTimers());

function collect(mux: ReturnType<typeof createMockMux>) {
  const events: MuxEvent[] = [];
  mux.onEvent((e) => events.push(e));
  return events;
}

describe('session mock', () => {
  it('serves the A SrMh4 transcript: continuation divider, file chips, Read / Grep / Edit with meta and a patch, limit item', async () => {
    const mux = createMockMux();
    const { items, live } = await mux.conversations.open('conv-carer-home');
    expect(live.phase).toBe('limited');
    const blocks = buildTranscript(items).blocks.map((b) => b.kind);
    expect(blocks).toContain('switch');
    expect(blocks.at(-1)).toBe('limit');
    const u2 = items.find((i) => i.id === 'u-2');
    expect(u2?.kind === 'user' && u2.text).toMatch(/\n\n@src\/screens\/CarerHome\.tsx @src\/components\/ShiftCard\.tsx$/);
    const edit = items.find((i): i is Extract<ChatItem, { kind: 'tool_use' }> => i.kind === 'tool_use' && i.name === 'Edit');
    expect((edit?.result?.structured as { structuredPatch: { oldStart: number }[] }).structuredPatch[0]!.oldStart).toBe(61);
    expect((await mux.conversations.tasks('conv-carer-home')).map((t) => t.status)).toEqual(['completed', 'completed', 'in_progress', 'pending']);
  });

  it('streams a scripted turn: user item, thinking, text deltas under one id, Read, Edit, turn result, idle', async () => {
    const mux = createMockMux();
    const events = collect(mux);
    await mux.conversations.send('conv-token-sweep', 'Tighten the header spacing');
    await vi.advanceTimersByTimeAsync(10_000);
    const { items, live } = await mux.conversations.open('conv-token-sweep');
    expect(live.phase).toBe('idle');
    const ids = items.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    const kinds = items.slice(-7).map((i) => (i.kind === 'tool_use' ? `${i.name}:${i.status}` : i.kind));
    expect(kinds).toEqual(['user', 'thinking', 'assistant_text', 'Read:done', 'Edit:done', 'assistant_text', 'turn_result']);
    const deltas = events.filter((e) => e.type === 'session.items').flatMap((e) => (e.type === 'session.items' ? e.items : [])).filter((i) => i.kind === 'assistant_text' && i.streaming);
    expect(deltas.length).toBeGreaterThan(3);
    expect(items.some((i) => (i.kind === 'assistant_text' || i.kind === 'thinking') && i.streaming)).toBe(false);
  });

  it('asks for permission before a command and finishes the turn once it is allowed', async () => {
    const mux = createMockMux();
    await mux.conversations.send('conv-token-sweep', 'Run the tests');
    await vi.advanceTimersByTimeAsync(10_000);
    let opened = await mux.conversations.open('conv-token-sweep');
    expect(opened.live.phase).toBe('requires_action');
    const request = opened.live.pendingPermissions[0]!;
    expect(request).toMatchObject({ toolName: 'Bash', title: 'Run npm test -- CarerHome?' });
    expect(request.suggestions?.length).toBe(1);
    await mux.conversations.respondPermission('conv-token-sweep', request.requestId, { behavior: 'allow' });
    await vi.advanceTimersByTimeAsync(10_000);
    opened = await mux.conversations.open('conv-token-sweep');
    expect(opened.live).toMatchObject({ phase: 'idle', pendingPermissions: [] });
    const bash = opened.items.find((i) => i.kind === 'tool_use' && i.toolUseId === request.toolUseId);
    expect(bash).toMatchObject({ status: 'done' });
    expect(opened.items.at(-1)?.kind).toBe('turn_result');
  });

  it('rejects Always allow with updatedPermissions that are not the request\'s suggestions, like main', async () => {
    const mux = createMockMux();
    await mux.conversations.send('conv-token-sweep', 'Run the tests');
    await vi.advanceTimersByTimeAsync(10_000);
    const request = (await mux.conversations.open('conv-token-sweep')).live.pendingPermissions[0]!;
    const forged = { type: 'addRules', behavior: 'allow', destination: 'userSettings', rules: [{ toolName: 'Bash' }] };
    await expect(mux.conversations.respondPermission('conv-token-sweep', request.requestId, { behavior: 'allow', updatedPermissions: [forged] }))
      .rejects.toThrow(/does not match the CLI suggestions/);
    expect((await mux.conversations.open('conv-token-sweep')).live.pendingPermissions.map((p) => p.requestId)).toEqual([request.requestId]);
    await mux.conversations.respondPermission('conv-token-sweep', request.requestId, { behavior: 'allow', updatedPermissions: request.suggestions });
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await mux.conversations.open('conv-token-sweep')).live).toMatchObject({ phase: 'idle', pendingPermissions: [] });
  });

  it('asks to clean the build the way the CLI marks it (TF 5.5), and refuses a lasting answer with main\'s own sentence', async () => {
    const mux = createMockMux();
    await mux.conversations.send('conv-token-sweep', 'Clean the build output');
    await vi.advanceTimersByTimeAsync(10_000);
    const request = (await mux.conversations.open('conv-token-sweep')).live.pendingPermissions[0]!;
    expect(request).toMatchObject({ toolName: 'Bash', input: { command: 'rm -rf dist' }, suppressAlwaysAllowRule: true, defaultToNo: true });
    expect(request.suggestions).toBeUndefined();
    const setMode = { type: 'setMode', mode: 'acceptEdits', destination: 'session' };
    await expect(mux.conversations.respondPermission('conv-token-sweep', request.requestId, { behavior: 'allow', updatedPermissions: [setMode] }))
      .rejects.toThrow(ALWAYS_ALLOW_SUPPRESSED_MESSAGE);
    expect((await mux.conversations.open('conv-token-sweep')).live.pendingPermissions.map((p) => p.requestId)).toEqual([request.requestId]);
    await mux.conversations.respondPermission('conv-token-sweep', request.requestId, { behavior: 'allow' });
    await vi.advanceTimersByTimeAsync(10_000);
    const opened = await mux.conversations.open('conv-token-sweep');
    expect(opened.live).toMatchObject({ phase: 'idle', pendingPermissions: [] });
    expect(opened.items.filter((i) => i.kind === 'assistant_text').at(-1)).toMatchObject({ text: 'Removed the build output.' });
  });

  it('marks a denied call and answers without running it', async () => {
    const mux = createMockMux();
    await mux.conversations.send('conv-token-sweep', 'npm run lint please');
    await vi.advanceTimersByTimeAsync(10_000);
    const request = (await mux.conversations.open('conv-token-sweep')).live.pendingPermissions[0]!;
    await mux.conversations.respondPermission('conv-token-sweep', request.requestId, { behavior: 'deny', message: 'no' });
    await vi.advanceTimersByTimeAsync(10_000);
    const { items, live } = await mux.conversations.open('conv-token-sweep');
    expect(items.find((i) => i.kind === 'tool_use' && i.toolUseId === request.toolUseId)).toMatchObject({ status: 'denied' });
    expect(live.phase).toBe('idle');
  });

  it('interrupts a streaming turn: no streaming or running items remain', async () => {
    const mux = createMockMux();
    await mux.conversations.send('conv-token-sweep', 'Tighten the header spacing');
    await vi.advanceTimersByTimeAsync(900);
    await mux.conversations.interrupt('conv-token-sweep');
    await vi.advanceTimersByTimeAsync(10_000);
    const { items, live } = await mux.conversations.open('conv-token-sweep');
    expect(live.phase).toBe('idle');
    expect(items.some((i) => ((i.kind === 'assistant_text' || i.kind === 'thinking') && i.streaming) || (i.kind === 'tool_use' && i.status === 'running'))).toBe(false);
    expect(items.at(-1)).toMatchObject({ kind: 'system_note', text: 'Interrupted by user' });
  });

  it("an interrupt sends what is queued when the turn ends, as main does; with holdQueue it stays queued until the owner's next send", async () => {
    const queuedTexts = async (mux: ReturnType<typeof createMockMux>) => (await mux.conversations.open('conv-token-sweep')).live.queuedMessages?.map((m) => m.text);
    const userTexts = async (mux: ReturnType<typeof createMockMux>) =>
      (await mux.conversations.open('conv-token-sweep')).items.flatMap((i) => (i.kind === 'user' ? [i.text] : []));

    const plain = createMockMux();
    await plain.conversations.send('conv-token-sweep', 'Tighten the header spacing');
    await vi.advanceTimersByTimeAsync(900);
    await plain.conversations.send('conv-token-sweep', 'Then deploy to staging');
    await plain.conversations.interrupt('conv-token-sweep');
    expect(await queuedTexts(plain)).toBeUndefined();
    expect((await userTexts(plain)).at(-1)).toBe('Then deploy to staging');
    await vi.advanceTimersByTimeAsync(20_000);

    const held = createMockMux();
    await held.conversations.send('conv-token-sweep', 'Tighten the header spacing');
    await vi.advanceTimersByTimeAsync(900);
    await held.conversations.send('conv-token-sweep', 'Then deploy to staging');
    await held.conversations.interrupt('conv-token-sweep', { holdQueue: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await queuedTexts(held)).toEqual(['Then deploy to staging']);
    expect(await userTexts(held)).not.toContain('Then deploy to staging');
    await held.conversations.send('conv-token-sweep', 'Now carry on');
    expect(await queuedTexts(held)).toBeUndefined();
    expect((await userTexts(held)).slice(-2)).toEqual(['Then deploy to staging', 'Now carry on']);
    await vi.advanceTimersByTimeAsync(20_000);
  });

  it('send now while a turn runs plays 2.1.292, the mock\'s CLI: nothing interrupted, the running tool moved to the background, the message answered at once, the queue after it', async () => {
    const mux = createMockMux();
    const id = 'conv-token-sweep';
    await mux.conversations.send(id, 'Tighten the header spacing');
    let running: ChatItem | undefined;
    for (let i = 0; i < 200 && !running; i++) {
      await vi.advanceTimersByTimeAsync(25);
      running = (await mux.conversations.open(id)).items.find((x) => x.kind === 'tool_use' && x.status === 'running');
    }
    expect(running).toBeDefined();
    await mux.conversations.send(id, 'Then update the README');
    await mux.conversations.send(id, 'Use the shared spacing scale instead', { interrupt: true });
    let opened = await mux.conversations.open(id);
    expect(opened.live.queuedMessages?.map((m) => [m.text, m.interrupt === true])).toEqual([['Then update the README', false]]);
    expect(opened.items.find((x) => x.id === running!.id)).toMatchObject({ status: 'done', result: { isError: false, movedToBackground: true } });
    expect(opened.items.at(-1)).toMatchObject({ kind: 'user', text: 'Use the shared spacing scale instead' });
    expect(opened.live.phase).toBe('running');
    await vi.advanceTimersByTimeAsync(30_000);
    opened = await mux.conversations.open(id);
    expect(opened.items.some((x) => x.kind === 'system_note' && x.text === 'Interrupted by user')).toBe(false);
    expect(opened.items.flatMap((x) => (x.kind === 'user' ? [x.text] : [])).slice(-2)).toEqual(['Use the shared spacing scale instead', 'Then update the README']);
    expect(opened.live.phase).toBe('idle');
  });

  it('an interrupt with no turn running does nothing, as main: the phase and the cards stay', async () => {
    const mux = createMockMux();
    const before = await mux.conversations.open('conv-carer-home');
    expect(before.live.phase).toBe('limited');
    await mux.conversations.interrupt('conv-carer-home');
    const after = await mux.conversations.open('conv-carer-home');
    expect(after.live.phase).toBe('limited');
    expect(after.items.at(-1)).toEqual(before.items.at(-1));
  });

  it("refuses /clear as main does — a turn, background work, queued messages — in main's own sentences (@shared/slashCommands)", async () => {
    const mux = createMockMux();
    // The main conversation's dev server, agents and workflow run (backgroundMock).
    await expect(mux.conversations.clearContext('conv-carer-home')).rejects.toThrow(CLEAR_BACKGROUND_MESSAGE);
    const id = 'conv-token-sweep';
    await mux.conversations.send(id, 'Tighten the header spacing');
    await expect(mux.conversations.clearContext(id)).rejects.toThrow(CLEAR_BUSY_MESSAGE);
    await mux.conversations.send(id, 'Then deploy to staging');
    await mux.conversations.interrupt(id, { holdQueue: true });
    await expect(mux.conversations.clearContext(id)).rejects.toThrow(CLEAR_QUEUED_MESSAGE);
    await mux.conversations.dequeue(id);
    await expect(mux.conversations.clearContext(id)).resolves.toBeUndefined();
  });

  it('refuses to send on a limited or disconnected session account', async () => {
    await expect(createMockMux().conversations.send('conv-carer-home', 'hi')).rejects.toThrow("claude-work isn't available for new requests");
    await expect(createMockMux({ scenario: 'disconnected' }).conversations.send('conv-carer-home', 'hi')).rejects.toThrow('claude-work needs to be connected again');
  });

  it('auto-titles a new session from its first prompt until the user renames it', async () => {
    const mux = createMockMux();
    const c = await mux.conversations.create('proj-harbor', { accountId: 'acc-claude' });
    await mux.conversations.send(c.id, `Fix the shift card overflow on small screens\nand more detail`);
    expect((await mux.conversations.open(c.id)).conversation.title).toBe('Fix the shift card overflow on small screens');
    await mux.conversations.rename(c.id, 'Shift card overflow');
    await mux.conversations.send(c.id, 'Another prompt');
    expect((await mux.conversations.open(c.id)).conversation).toMatchObject({ title: 'Shift card overflow', titleSource: 'user' });
    await vi.advanceTimersByTimeAsync(10_000);
  });

  it('serves the showcase transcript and the Availability sync fix permission queue', async () => {
    const mux = createMockMux();
    const showcase = (await mux.conversations.open('conv-routine-editor')).items;
    const kinds = new Set(showcase.map((i) => (i.kind === 'tool_use' ? i.name : i.kind)));
    for (const k of ['thinking', 'Task', 'WebFetch', 'WebSearch', 'mcp__linear__get_issue', 'Write', 'MultiEdit', 'Bash', 'TodoWrite', 'system_note', 'compact_boundary', 'account_switch'])
      expect(kinds.has(k), k).toBe(true);
    expect(showcase.some((i) => i.kind === 'user' && i.handoffSummary)).toBe(true);
    expect(showcase.at(-1)).toMatchObject({ kind: 'turn_result', isError: false });

    const availability = await mux.conversations.open('conv-availability');
    expect(availability.live.pendingPermissions.map((p) => p.toolName)).toEqual(['Bash', 'Edit']);
    for (const p of availability.live.pendingPermissions) expect(availability.items.some((i) => i.kind === 'tool_use' && i.toolUseId === p.toolUseId && i.status === 'running')).toBe(true);
  });

  it('previews files: binary, truncated and highlighted sources', async () => {
    const mux = createMockMux();
    const cwd = '/Users/alex/Projects/harbor';
    expect(await mux.files.read(cwd, 'assets/carer-avatar.png')).toMatchObject({ binary: true, content: '' });
    expect(await mux.files.read(cwd, 'src/data/shifts.fixture.json')).toMatchObject({ truncated: true, language: 'json' });
    expect((await mux.files.read(cwd, 'src/screens/CarerHome.tsx')).content).toContain('export function CarerHome');
    await expect(mux.files.read(cwd, '../secrets')).rejects.toThrow('outside');
  });
});
