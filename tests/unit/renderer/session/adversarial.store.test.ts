// @vitest-environment jsdom
// Adversarial review of the session store and the pure transcript helpers: upsert/reset fuzzing against a reference model,
// streaming throughput (5k deltas over 3k items), permission answers that race stale session.state, ANSI and huge outputs,
// malformed tool inputs and patches. Placeholder data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { LiveSessionState, PermissionRequest } from '@shared/models';
import { buildTranscript } from '../../../../src/renderer/src/components/session/chat/blocks';
import { composePrompt, findMentions, parsePrompt } from '../../../../src/renderer/src/components/session/chat/mentions';
import { bashOutput, editHunks, hunksToPatch, patchStats, stripAnsi, toolMeta, toolTarget } from '../../../../src/renderer/src/components/session/chat/toolInfo';
import { parseUnifiedPatch } from '../../../../src/renderer/src/lib/diff';
import { api } from '../../../../src/renderer/src/lib/api';
import { emitLocalMuxEvent } from '../../../../src/renderer/src/lib/events';
import { ensureSessionEvents, upsertItems, useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { resetSessionStore, text, tool, user } from './fixtures';

beforeEach(() => resetSessionStore());
afterEach(() => vi.restoreAllMocks());

const CONV = 'conv-adv';
const live = (patch: Partial<LiveSessionState> = {}): LiveSessionState => ({
  conversationId: CONV, phase: 'idle', mode: 'chat', accountId: 'acc-claude', permissionMode: 'default', pendingPermissions: [], ...patch,
});
const ids = (items: ChatItem[]) => items.map((i) => i.id);

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
}

/** Tiny deterministic PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('upsertItems: fuzzed against a reference model', () => {
  it('never duplicates ids and matches Map semantics across random upserts and resets', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const r = rng(seed);
      let state = upsertItems([], {}, []);
      let model = new Map<string, ChatItem>();
      for (let step = 0; step < 120; step++) {
        const n = Math.floor(r() * 6);
        const batch = Array.from({ length: n }, (_, k) => text(`i${Math.floor(r() * 12)}`, `s${seed}-${step}-${k}`));
        const reset = r() < 0.08;
        state = upsertItems(state.items, state.index, batch, reset);
        if (reset) model = new Map();
        for (const it of batch) model.set(it.id, it);   // Map keeps the first insertion position, the last value wins
        expect(ids(state.items)).toEqual([...model.keys()]);
        expect(state.items).toEqual([...model.values()]);
        expect(new Set(ids(state.items)).size).toBe(state.items.length);
        for (const [id, at] of Object.entries(state.index)) expect(state.items[at]?.id).toBe(id);
        expect(Object.keys(state.index)).toHaveLength(state.items.length);
      }
    }
  });

  it('a reset buffered while open is in flight wins over the snapshot, and later upserts do not duplicate', async () => {
    const pending = deferred<Awaited<ReturnType<typeof api.conversations.open>>>();
    vi.spyOn(api.conversations, 'open').mockReturnValue(pending.promise);
    const opening = useSessionStore.getState().open(CONV);
    emitLocalMuxEvent({ type: 'session.items', conversationId: CONV, items: [user('u1', 'hi'), text('a1', 'old')], reset: true });
    emitLocalMuxEvent({ type: 'session.items', conversationId: CONV, items: [text('a1', 'new'), text('a2', 'more')] });
    pending.resolve({ conversation: undefined as never, items: [user('u0', 'stale snapshot'), text('a1', 'stale')], live: live() });
    await opening;
    const e = useSessionStore.getState().sessions[CONV]!;
    expect(ids(e.items)).toEqual(['u1', 'a1', 'a2']);
    expect(e.items[1]).toMatchObject({ text: 'new' });
    emitLocalMuxEvent({ type: 'session.items', conversationId: CONV, items: [user('u1', 'hi'), text('a2', 'more!')] });
    expect(ids(useSessionStore.getState().sessions[CONV]!.items)).toEqual(['u1', 'a1', 'a2']);
  });

  it('a forced reopen that races an older open keeps only the newest snapshot', async () => {
    const first = deferred<Awaited<ReturnType<typeof api.conversations.open>>>();
    const second = deferred<Awaited<ReturnType<typeof api.conversations.open>>>();
    vi.spyOn(api.conversations, 'open').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const a = useSessionStore.getState().open(CONV);
    const b = useSessionStore.getState().open(CONV, { force: true });
    second.resolve({ conversation: undefined as never, items: [user('u2', 'new')], live: live() });
    await b;
    first.resolve({ conversation: undefined as never, items: [user('u1', 'old')], live: live({ phase: 'running' }) });
    await a;
    const e = useSessionStore.getState().sessions[CONV]!;
    expect(ids(e.items)).toEqual(['u2']);
    expect(e.live?.phase).toBe('idle');
  });
});

describe('streaming throughput', () => {
  it('applies 5k deltas onto a 3k-item transcript quickly and without duplicates', async () => {
    const base: ChatItem[] = [];
    for (let i = 0; i < 1000; i++) {
      base.push(user(`u${i}`, `Prompt ${i}`), text(`a${i}`, `Answer ${i}`), tool(`t${i}`, 'Read', { file_path: `src/f${i}.ts` }));
    }
    vi.spyOn(api.conversations, 'open').mockResolvedValue({ conversation: undefined as never, items: base, live: live({ phase: 'running' }) });
    await useSessionStore.getState().open(CONV);
    ensureSessionEvents();
    let body = '';
    const started = performance.now();
    for (let i = 0; i < 5000; i++) {
      body += 'word ';
      emitLocalMuxEvent({ type: 'session.items', conversationId: CONV, items: [text('msg_stream:0', body, { streaming: true })] });
    }
    const storeMs = performance.now() - started;
    const items = useSessionStore.getState().sessions[CONV]!.items;
    expect(items).toHaveLength(3001);
    expect(new Set(ids(items)).size).toBe(3001);
    expect((items.at(-1) as Extract<ChatItem, { kind: 'assistant_text' }>).text).toBe(body);
    expect(storeMs).toBeLessThan(3_000);

    // The transcript model is rebuilt per render: keep it cheap for a 3k-item session.
    const t = performance.now();
    for (let i = 0; i < 50; i++) buildTranscript(items);
    expect((performance.now() - t) / 50).toBeLessThan(20);
  });
});

describe('respondPermission races', () => {
  const request: PermissionRequest = { requestId: 'p1', toolName: 'Bash', toolUseId: 'toolu_1', input: { command: 'npm test' } };

  it('a second answer for the same request is not sent while the first is in flight', async () => {
    useSessionStore.setState({ sessions: { [CONV]: { status: 'ready', items: [], index: {}, live: live({ phase: 'requires_action', pendingPermissions: [request] }) } } });
    const call = deferred<void>();
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockReturnValue(call.promise);
    const first = useSessionStore.getState().respondPermission(CONV, 'p1', { behavior: 'allow' });
    const second = useSessionStore.getState().respondPermission(CONV, 'p1', { behavior: 'deny', message: 'no' });
    expect(await second).toBe(false);
    call.resolve();
    expect(await first).toBe(true);
    expect(respond).toHaveBeenCalledOnce();
  });

  it('a stale session.state that still lists an answered request does not bring the prompt back', async () => {
    ensureSessionEvents();
    useSessionStore.setState({ sessions: { [CONV]: { status: 'ready', items: [], index: {}, live: live({ phase: 'requires_action', pendingPermissions: [request] }) } } });
    const call = deferred<void>();
    vi.spyOn(api.conversations, 'respondPermission').mockReturnValue(call.promise);
    const answering = useSessionStore.getState().respondPermission(CONV, 'p1', { behavior: 'allow' });
    // main emits a state update (e.g. context tokens) before it processed the answer
    emitLocalMuxEvent({ type: 'session.state', state: live({ phase: 'requires_action', contextTokens: 9_000, pendingPermissions: [request] }) });
    const e = useSessionStore.getState().sessions[CONV]!;
    expect(e.live?.contextTokens).toBe(9_000);
    expect(e.live?.pendingPermissions).toEqual([]);
    call.resolve();
    await answering;
    // Once answered, a later request with a new id shows normally.
    const next = { ...request, requestId: 'p2' };
    emitLocalMuxEvent({ type: 'session.state', state: live({ phase: 'requires_action', pendingPermissions: [next] }) });
    expect(useSessionStore.getState().sessions[CONV]!.live?.pendingPermissions).toEqual([next]);
  });

  it('a request withdrawn by the CLI (control_cancel_request) disappears from the store', () => {
    ensureSessionEvents();
    useSessionStore.setState({ sessions: { [CONV]: { status: 'ready', items: [], index: {}, live: live({ phase: 'requires_action', pendingPermissions: [request] }) } } });
    emitLocalMuxEvent({ type: 'session.state', state: live({ phase: 'running', pendingPermissions: [] }) });
    expect(useSessionStore.getState().sessions[CONV]!.live?.pendingPermissions).toEqual([]);
  });

  it('session.state for another conversation never touches this one', () => {
    ensureSessionEvents();
    useSessionStore.setState({ sessions: { [CONV]: { status: 'ready', items: [], index: {}, live: live() } } });
    emitLocalMuxEvent({ type: 'session.state', state: { ...live({ phase: 'requires_action', pendingPermissions: [request] }), conversationId: 'conv-other' } });
    expect(useSessionStore.getState().sessions[CONV]!.live?.pendingPermissions).toEqual([]);
    expect(useSessionStore.getState().sessions['conv-other']).toBeUndefined();
  });
});

describe('tool output hygiene', () => {
  it('strips ANSI escapes (SGR, cursor moves, OSC links) from Bash output', () => {
    const raw = '\x1b[1m\x1b[32mPASS\x1b[39m\x1b[22m src/a.test.ts\r\n\x1b[2K\x1b[1Gdone \x1b]8;;https://example.com\x07link\x1b]8;;\x07';
    const b = tool('b1', 'Bash', { command: 'npm test' }, 'done', { result: { text: raw, isError: false, structured: { stdout: raw, stderr: '\x1b[31merr\x1b[0m', interrupted: false } } });
    expect(bashOutput(b).text).toBe('PASS src/a.test.ts\ndone link\nerr');
    expect(stripAnsi('plain')).toBe('plain');
    const fromText = tool('b2', 'Bash', { command: 'ls' }, 'done', { result: { text: '\x1b[34mdir\x1b[0m', isError: false } });
    expect(bashOutput(fromText).text).toBe('dir');
  });

  it('does not crash on malformed tool inputs and results', () => {
    const weird: unknown[] = [null, 42, 'str', [], { file_path: 7 }, { edits: 'nope' }, { edits: [null, 3, { old_string: 1 }] }, { todos: {} }];
    for (const input of weird) {
      for (const name of ['Read', 'Edit', 'MultiEdit', 'Write', 'Bash', 'Grep', 'Glob', 'TodoWrite', 'TaskUpdate', 'Task', 'mcp__linear__get_issue', 'AskUserQuestion', 'WebFetch']) {
        const t = tool(`x-${name}`, name, input, 'done', { result: { text: '', isError: false, structured: { structuredPatch: [{ lines: 'bad' }], stdout: 5 } } });
        expect(() => toolTarget(t, '/Users/alex/Projects/harbor')).not.toThrow();
        expect(() => toolMeta(t)).not.toThrow();
        expect(() => editHunks(t)).not.toThrow();
        expect(() => bashOutput(t)).not.toThrow();
      }
    }
    expect(() => buildTranscript([tool('agent', 'Task', null), text('orphan', 'x', { parentToolUseId: 'toolu_missing' })])).not.toThrow();
  });

  it('recounts hunk line numbers so a patch with wrong declared counts still parses into the right rows', () => {
    const edit = tool('e1', 'Edit', { file_path: 'src/a.ts' }, 'done', {
      result: {
        text: '', isError: false,
        structured: {
          structuredPatch: [
            { oldStart: 10, oldLines: 9, newStart: 10, newLines: 9, lines: [' a', '-b', '+c'] },
            { oldStart: 40, oldLines: 0, newStart: 40, newLines: 0, lines: ['-d', '+e', '+f', ' g'] },
          ],
        },
      },
    });
    const rows = parseUnifiedPatch(hunksToPatch(editHunks(edit))).rows.map((r) => r.kind);
    expect(rows).toEqual(['hunk', 'context', 'del', 'add', 'hunk', 'del', 'add', 'add', 'context']);
    expect(patchStats(editHunks(edit))).toEqual({ additions: 3, deletions: 2 });
  });

  it('MultiEdit: skips malformed edits, keeps one hunk per real edit, and an unchanged edit adds nothing', () => {
    const multi = tool('m1', 'MultiEdit', {
      file_path: 'src/a.ts',
      edits: [{ old_string: 'x', new_string: 'y' }, null, { old_string: 'same', new_string: 'same' }, { old_string: 'p\nq', new_string: 'p\nr' }],
    });
    const hunks = editHunks(multi);
    expect(hunks).toHaveLength(2);
    expect(patchStats(hunks)).toEqual({ additions: 2, deletions: 2 });
  });

  it('a huge rewrite does not hang the renderer: the diff falls back to delete + add past the edit budget', () => {
    const n = 5_000;
    const original = `${Array.from({ length: n }, (_, i) => `const a${i} = ${i};`).join('\n')}\n`;
    const content = `${Array.from({ length: n }, (_, i) => `let b${i} = "${i * 7}";`).join('\n')}\n`;
    const write = tool('w1', 'Write', { file_path: 'src/big.ts', content }, 'done', { result: { text: '', isError: false, structured: { originalFile: original } } });
    const t = performance.now();
    const stats = patchStats(editHunks(write));
    expect(performance.now() - t).toBeLessThan(800);
    expect(stats).toEqual({ additions: n, deletions: n });
    // Cached per item: rendering the row again does not diff again.
    const t2 = performance.now();
    for (let i = 0; i < 20; i++) toolMeta(write);
    expect(performance.now() - t2).toBeLessThan(50);
  });
});

describe('mentions: adversarial paths', () => {
  it('round-trips paths with brackets, parentheses, @, + and quotes the ones with spaces', () => {
    const paths = ['app/(tabs)/index.tsx', 'app/[id]/page.tsx', 'src/@types/env.d.ts', 'docs/c++ notes.md', 'lib/a+b.ts'];
    const prompt = composePrompt('Look', paths);
    expect(parsePrompt(prompt)).toEqual({ text: 'Look', mentions: paths });
  });

  it('keeps emails, bare handles and punctuation out of the chips', () => {
    expect(findMentions('mail alex@example.com, ping @alex, see (@src/a.ts).')).toEqual(['src/a.ts']);
    expect(parsePrompt('Thanks @alex\n\n@alex')).toEqual({ text: 'Thanks @alex\n\n@alex', mentions: [] });
    expect(parsePrompt('')).toEqual({ text: '', mentions: [] });
  });
});
