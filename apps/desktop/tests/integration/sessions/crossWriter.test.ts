// SessionManager when something else writes or changes the session (a Claude terminal, another window, an archive or a project removal)
// and the state it keeps across processes: permission mode, context size (ARCHITECTURE §5.8, §5.9; TF 3.5, 5.5). Fake CLI, temp HOME.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { MuxEvent } from '@shared/ipc';
import { ClaudeProcess } from '../../../src/main/claude/ClaudeProcess';
import { SWITCH_CANCELLED_MESSAGE } from '../../../src/main/sessions/SessionManager';
import { projectSlug, readJsonl, setScenario, writeTranscript } from '../../fixtures/home.mjs';
import { alive, makeHarness, type Harness } from './harness';

let H: Harness;
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

beforeEach(async () => {
  unhandled.length = 0;
  process.on('unhandledRejection', onUnhandled);
  H = await makeHarness();
});

afterEach(async () => {
  vi.restoreAllMocks();
  const pids = H.log().map((l) => l.pid);
  await H.cleanup();
  process.off('unhandledRejection', onUnhandled);
  expect(pids.filter(alive)).toEqual([]);                             // no leaked CLI processes
  expect(unhandled).toEqual([]);
});

type Kind<K extends ChatItem['kind']> = Extract<ChatItem, { kind: K }>;
const ofKind = <K extends ChatItem['kind']>(items: ChatItem[], kind: K) => items.filter((i): i is Kind<K> => i.kind === kind);
const texts = (items: ChatItem[], kind: 'user' | 'assistant_text') => ofKind(items, kind).map((i) => i.text);
const argAfter = (argv: string[], flag: string) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
const resets = (from: number, id: string) => H.events.slice(from)
  .filter((e): e is Extract<MuxEvent, { type: 'session.items' }> => e.type === 'session.items' && e.conversationId === id && e.reset === true);

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** Appends one turn the way the Claude TUI writes it into the session's transcript (same session id, chained uuids). */
function appendTerminalTurn(transcriptPath: string, o: { prompt: string; reply: string; todos?: { content: string; status: string }[]; usage?: Record<string, number> }): void {
  const records = readJsonl(transcriptPath).filter((r) => typeof r.uuid === 'string');
  const last = records[records.length - 1];
  let parent: string | null = last?.uuid ?? null;
  let t = Date.now();
  const rec = (type: string, fields: object) => {
    const r = {
      parentUuid: parent, isSidechain: false, userType: 'external', cwd: H.repo, sessionId: last?.sessionId, version: '2.1.273', entrypoint: 'cli', type,
      uuid: randomUUID(), timestamp: new Date((t += 1000)).toISOString(), ...fields,
    };
    parent = r.uuid;
    return r;
  };
  const usage = o.usage ?? { input_tokens: 4, cache_creation_input_tokens: 50, cache_read_input_tokens: 20_000, output_tokens: 9 };
  const out = [rec('user', { message: { role: 'user', content: o.prompt } })];
  if (o.todos) {
    const toolUseId = `toolu_${randomUUID().slice(0, 8)}`;
    out.push(
      rec('assistant', { message: { id: `msg_${randomUUID().slice(0, 8)}`, role: 'assistant', model: 'claude-sonnet-4-6', content: [{ type: 'tool_use', id: toolUseId, name: 'TodoWrite', input: { todos: o.todos } }], usage } }),
      rec('user', { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'Todos updated' }] }, toolUseResult: { oldTodos: [], newTodos: o.todos } }),
    );
  }
  out.push(rec('assistant', { message: { id: `msg_${randomUUID().slice(0, 8)}`, role: 'assistant', model: 'claude-sonnet-4-6', content: [{ type: 'text', text: o.reply }], usage } }));
  fs.appendFileSync(transcriptPath, `${out.map((r) => JSON.stringify(r)).join('\n')}\n`);
}

describe('a Claude terminal wrote the session (history freshness)', () => {
  it('send, handoffPreview, tasks and regenerate see the terminal turns; open windows get a reset; an unchanged session is not re-read', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    const before = await H.sm.open(conv.id);
    await H.sm.releaseForTerminal(conv.id);                             // TerminalManager opens the TUI: the chat process stops
    const mark = H.events.length;
    const unchanged = await H.sm.open(conv.id);
    expect(unchanged.items[0]).toBe(before.items[0]);                  // what the chat process wrote itself is not parsed again
    expect(ofKind(unchanged.items, 'turn_result')).toHaveLength(1);    // live-only items stay
    expect(resets(mark, conv.id)).toEqual([]);
    const transcript = H.store.latestSegment(conv.id)!.transcriptPath;

    // tasks
    appendTerminalTurn(transcript, { prompt: 'Track the berth work', reply: 'Tracked.', todos: [{ content: 'Map the berth schedule', status: 'in_progress' }] });
    expect((await H.sm.tasks(conv.id)).map((t) => t.content)).toEqual(['Map the berth schedule']);
    const reset = resets(mark, conv.id);
    expect(reset).toHaveLength(1);
    expect(texts(reset[0]!.items, 'user')).toEqual(['Remember the codeword PAPAYA-42', 'Track the berth work']);
    expect(reset[0]!.earlier).toBeUndefined();

    // handoffPreview: the terminal's latest prompt and the transcript tail's context size (not the last chat turn's)
    appendTerminalTurn(transcript, { prompt: 'Now the availability sync', reply: 'Synced.', usage: { input_tokens: 4, cache_creation_input_tokens: 60, cache_read_input_tokens: 30_000, output_tokens: 11 } });
    const preview = await H.sm.handoffPreview(conv.id, H.work.id);
    expect(preview.package.sections.objective).toContain('Latest request: Now the availability sync');
    expect(preview.contextTokens).toBe(4 + 60 + 30_000 + 11);

    // regenerateHandoffSummary: the excerpt sent to the target
    appendTerminalTurn(transcript, { prompt: 'Check the harbor map', reply: 'The harbor map is fine.' });
    let excerpt = '';
    H.regenerate = async (o) => {
      excerpt = o.excerpt;
      return o.package;
    };
    await H.sm.regenerateHandoffSummary(conv.id, H.work.id, { acknowledgeCrossOrg: true });
    expect(excerpt).toContain('Assistant: The harbor map is fine.');

    // send: the chat resumes after the terminal's turns, in order, in every window
    appendTerminalTurn(transcript, { prompt: 'Last terminal prompt', reply: 'Last terminal reply.' });
    await H.sendAndWait(conv.id, 'Back in the chat');
    const users = texts(H.items(conv.id), 'user');
    expect(users).toEqual(['Remember the codeword PAPAYA-42', 'Track the berth work', 'Now the availability sync', 'Check the harbor map', 'Last terminal prompt', 'Back in the chat']);
    expect(texts((await H.sm.open(conv.id)).items, 'user')).toEqual(users);
    expect(argAfter(H.log()[1]!.argv, '--resume')).toBe(H.store.latestSegment(conv.id)!.claudeSessionId);
  });

  it('a Claude terminal exit (refreshHistory) pushes the new history to an open view; a session never loaded or running is left alone', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.refreshHistory(conv.id);                                 // running: nothing to do
    await H.sm.refreshHistory('not-a-conversation');
    await H.sm.releaseForTerminal(conv.id);
    const mark = H.events.length;
    appendTerminalTurn(H.store.latestSegment(conv.id)!.transcriptPath, { prompt: 'Typed in the terminal', reply: 'Done in the terminal.' });
    await H.sm.refreshHistory(conv.id);
    const reset = resets(mark, conv.id);
    expect(reset).toHaveLength(1);
    expect(texts(reset[0]!.items, 'assistant_text')).toEqual(['Echo: Hello', 'Done in the terminal.']);
    await H.sm.refreshHistory(conv.id);                                 // unchanged since: no second reset
    expect(resets(mark, conv.id)).toHaveLength(1);
  });

  it('a long history is re-sent as its newest page plus earlier', async () => {
    const src = writeTranscript(H.defaultProfile.dir, { cwd: H.repo, turns: Array.from({ length: 200 }, (_, i) => ({ user: `Question ${i}`, assistant: `Answer ${i}` })) });
    const [found] = await H.index.scanProject(H.repo);
    const conv = await H.sm.importDiscovered(H.project.id, found!);
    const first = await H.sm.open(conv.id, { limit: 300 });
    expect(first.earlier!.count).toBe(100);
    const mark = H.events.length;
    appendTerminalTurn(src.path, { prompt: 'Question 200', reply: 'Answer 200' });
    await H.sm.refreshHistory(conv.id);
    const [reset] = resets(mark, conv.id);
    expect(reset!.items.at(-1)).toMatchObject({ kind: 'assistant_text', text: 'Answer 200' });
    expect(reset!.items.length + reset!.earlier!.count).toBe(402);
  });
});

describe('a Claude terminal continued a limited chat session on another account', () => {
  it('the old account limit no longer blocks: the idle state follows the record at once, open shows the new account and send runs there', async () => {
    setScenario(H.workProfile.dir, 'limit_on_first_turn');
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    expect(await H.sendAndWait(conv.id, 'Refactor the header')).toMatchObject({ phase: 'limited', limit: { accountId: H.work.id } });
    await H.sm.releaseForTerminal(conv.id);
    expect(H.state(conv.id)!.phase).toBe('limited');
    await expect(H.sm.send(conv.id, 'Too early')).rejects.toThrow(/claude-work isn't available for new requests/);

    // TerminalManager.switchAccount: the source segment ends (its limit end stays) and a fork segment on the personal account follows.
    const source = H.store.latestSegment(conv.id)!;
    H.store.endSegment(conv.id, source.id, 'manual');
    const sid = randomUUID();
    H.store.appendSegment(conv.id, {
      accountId: H.personal.id, configDir: null, claudeSessionId: sid, transcriptPath: path.join(H.home, '.claude', 'projects', projectSlug(H.repo), `${sid}.jsonl`),
      startedAt: Date.now(), forkedFromSegmentId: source.id, handoffMode: 'full_history',
    });
    const followed = await H.waitFor(() => {
      const s = H.state(conv.id);
      return s?.accountId === H.personal.id && s.limit === undefined && s.phase === 'closed' ? s : undefined;
    }, 'the idle state on the new account');
    expect(followed.lastError).toBeUndefined();
    expect(H.usage.getAll().find((s) => s.accountId === H.work.id)?.block).toBeDefined();   // claude-work itself is still limited

    const opened = await H.sm.open(conv.id);
    expect(opened.live).toMatchObject({ accountId: H.personal.id, phase: 'closed' });
    expect(opened.live.limit).toBeUndefined();
    expect(ofKind(opened.items, 'account_switch')).toMatchObject([{ fromAccountId: H.work.id, toAccountId: H.personal.id }]);
    expect(await H.sendAndWait(conv.id, 'Carry on here')).toMatchObject({ phase: 'idle', accountId: H.personal.id });
    expect(H.log()).toHaveLength(2);
    expect(H.log()[1]!.CLAUDE_CONFIG_DIR).toBeNull();
    expect(argAfter(H.log()[1]!.argv, '--session-id')).toBe(sid);
  });
});

describe('permission mode set by an Always allow suggestion', () => {
  it('is stored: an idle open keeps it, a resume and a continueOn start in it', async () => {
    setScenario(H.defaultProfile.dir, 'permission');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Create the output file');
    const req = await H.waitFor(() => H.state(conv.id)?.pendingPermissions[0], 'a permission request');
    expect(req.suggestions).toEqual([{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]);
    await H.sm.respondPermission(conv.id, req.requestId, { behavior: 'allow', updatedPermissions: req.suggestions });
    expect(H.store.getConversation(conv.id)!.permissionMode).toBe('acceptEdits');
    expect(H.state(conv.id)!.permissionMode).toBe('acceptEdits');
    await H.waitFor(() => H.state(conv.id)?.phase === 'idle' && ofKind(H.items(conv.id), 'turn_result').length === 1, 'the allowed turn');
    setScenario(H.defaultProfile.dir, null);

    await H.sm.stop(conv.id);
    expect((await H.sm.open(conv.id)).live.permissionMode).toBe('acceptEdits');
    await H.sendAndWait(conv.id, 'Hello again');
    expect(argAfter(H.log()[1]!.argv, '--permission-mode')).toBe('acceptEdits');
    await H.sm.continueOn(conv.id, H.work.id, { mode: 'clean', acknowledgeCrossOrg: true });
    // A clean continuation sends nothing (§5.16): the target spawns and settles without a turn, and the mode is already in its argv.
    await H.waitFor(() => H.log().length === 3 && H.state(conv.id)?.phase === 'idle', 'the continuation');
    expect(argAfter(H.log()[2]!.argv, '--permission-mode')).toBe('acceptEdits');
  });
});

describe('context size', () => {
  it("is the last request's context, not the tool-loop turn's summed usage; the handoff preview after stop reports it", async () => {
    setScenario(H.defaultProfile.dir, 'todo');                          // two API requests in one turn (TodoWrite, then the reply)
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    const state = await H.sendAndWait(conv.id, 'Plan the berth work');
    const assistants = readJsonl(H.store.latestSegment(conv.id)!.transcriptPath).filter((r) => r.type === 'assistant' && r.message?.usage);
    const sum = (u: Record<string, number>) => u.input_tokens + u.cache_creation_input_tokens + u.cache_read_input_tokens + u.output_tokens;
    const perMessage = new Map(assistants.map((r) => [r.message.id, sum(r.message.usage)]));
    expect(perMessage.size).toBe(2);
    const last = sum(assistants.at(-1).message.usage);
    const turnTotal = [...perMessage.values()].reduce((a, b) => a + b, 0);
    expect(turnTotal).toBeGreaterThan(last);
    expect(state.contextTokens).toBe(last);

    await H.sm.stop(conv.id);
    const preview = await H.sm.handoffPreview(conv.id, H.work.id);
    expect(preview.contextTokens).toBe(last);
    expect(preview.recommendedMode).toBe('full_history');
  });
});

describe('archive or project removal while continueOn runs', () => {
  it('stop cancels the switch before the target starts, at either holder check: nothing runs on the target and the archive stands', async () => {
    for (const [call, archive] of [[1, false], [2, false], [1, true], [2, true]] as const) {
      const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
      await H.sendAndWait(conv.id, 'Hello');
      const spawnsBefore = H.log().length;
      const gate = deferred<{ configDir: string | null; pid: number }[]>();
      const reached = deferred();
      let n = 0;
      const original = H.index.findLiveHolders.bind(H.index);
      const spy = vi.spyOn(H.index, 'findLiveHolders').mockImplementation(async (sid) => {
        if (++n !== call) return original(sid);
        reached.resolve();
        return gate.promise;
      });
      const switching = H.sm.continueOn(conv.id, H.personal.id, { mode: 'clean', acknowledgeCrossOrg: true });
      switching.catch(() => undefined);
      await reached.promise;
      expect(H.state(conv.id)!.phase).toBe('switching');
      // conversations.stop, or conversations.archive: close terminals, stop, archive
      await H.sm.stop(conv.id);
      if (archive) H.store.archiveConversation(conv.id);
      gate.resolve([]);
      await expect(switching).rejects.toThrow(SWITCH_CANCELLED_MESSAGE);
      spy.mockRestore();
      expect(H.log()).toHaveLength(spawnsBefore);                      // the target never started
      const stored = H.store.getConversation(conv.id)!;
      expect(stored.archived).toBe(archive ? true : undefined);
      expect(stored.segments).toHaveLength(1);
      expect(H.state(conv.id)).toMatchObject({ phase: 'closed', accountId: H.work.id });
      expect(H.sm.lock.holder(stored.segments[0]!.claudeSessionId)).toBeUndefined();
      expect(H.activity.list().some((e) => e.kind === 'account_switched')).toBe(false);
    }
  });

  it('a session archived before the switch began refuses it', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.stop(conv.id);
    H.store.archiveConversation(conv.id);
    await expect(H.sm.continueOn(conv.id, H.personal.id, { mode: 'clean', acknowledgeCrossOrg: true })).rejects.toThrow(/archived/);
    expect(H.log()).toHaveLength(1);
  });

  it('a project removed while the target initializes: the started CLI is stopped, its lock released and its account no longer active', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Hello');
    const markActive = vi.spyOn(H.usage, 'markActive');
    const gate = deferred();
    const reached = deferred();
    const request = ClaudeProcess.prototype.request;
    vi.spyOn(ClaudeProcess.prototype, 'request').mockImplementation(async function (this: ClaudeProcess, ...args: Parameters<ClaudeProcess['request']>) {
      const r = await request.apply(this, args);
      if (args[0] === 'initialize') {
        reached.resolve();
        await gate.promise;
      }
      return r;
    } as ClaudeProcess['request']);
    const switching = H.sm.continueOn(conv.id, H.personal.id, { mode: 'clean', acknowledgeCrossOrg: true });
    switching.catch(() => undefined);
    await reached.promise;
    const target = H.log()[1]!;
    const sid = argAfter(target.argv, '--session-id')!;
    expect(H.sm.lock.holder(sid)).toBe(`chat:${conv.id}`);
    H.store.removeProject(H.project.id);                                 // no stop reached the manager (e.g. its IPC call failed)
    gate.resolve();
    await expect(switching).rejects.toThrow(/removed/);
    await H.waitFor(() => !alive(target.pid), 'the target CLI to exit');
    expect(H.sm.lock.holder(sid)).toBeUndefined();
    expect(markActive.mock.calls.at(-1)).toEqual([H.personal.id, false]);
  });

  it('a conversation removed while a first send initializes: the CLI is stopped and send rejects', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    const gate = deferred();
    const reached = deferred();
    const request = ClaudeProcess.prototype.request;
    vi.spyOn(ClaudeProcess.prototype, 'request').mockImplementation(async function (this: ClaudeProcess, ...args: Parameters<ClaudeProcess['request']>) {
      const r = await request.apply(this, args);
      if (args[0] === 'initialize') {
        reached.resolve();
        await gate.promise;
      }
      return r;
    } as ClaudeProcess['request']);
    const sending = H.sm.send(conv.id, 'Hello');
    sending.catch(() => undefined);
    await reached.promise;
    const line = H.log()[0]!;
    H.store.removeConversation(conv.id);
    gate.resolve();
    await expect(sending).rejects.toThrow(/Unknown conversation/);
    await H.waitFor(() => !alive(line.pid), 'the CLI to exit');
    expect(H.sm.lock.holder(argAfter(line.argv, '--session-id')!)).toBeUndefined();
  });
});

describe('importDiscovered', () => {
  it('concurrent imports of one session create one conversation, also through a copied transcript with the same session id', async () => {
    const src = writeTranscript(H.defaultProfile.dir, { cwd: H.repo, turns: [{ user: 'Tidy the routine editor', assistant: 'Tidied.' }] });
    const [found] = await H.index.scanProject(H.repo);
    const results = await Promise.all([
      H.sm.importDiscovered(H.project.id, found!), H.sm.importDiscovered(H.project.id, { ...found! }), H.sm.importDiscovered(H.project.id, found!),
    ]);
    expect(new Set(results.map((c) => c.id)).size).toBe(1);
    const linked = () => H.store.listConversations(H.project.id).filter((c) => c.segments.some((s) => s.claudeSessionId === src.sessionId));
    expect(linked()).toHaveLength(1);

    // A second file with the same session id (a copied transcript in another profile): a different key, the same Claude session.
    const other = writeTranscript(H.defaultProfile.dir, { cwd: H.repo, turns: [{ user: 'Plan the harbor map', assistant: 'Planned.' }] });
    const copyDir = path.join(H.workProfile.dir, 'projects', projectSlug(H.repo));
    fs.mkdirSync(copyDir, { recursive: true });
    const copy = path.join(copyDir, `${other.sessionId}.jsonl`);
    fs.copyFileSync(other.path, copy);
    const rows = (await H.index.scanProject(H.repo)).filter((d) => d.sessionId === other.sessionId);
    expect(rows.map((r) => r.transcriptPath).sort()).toEqual([other.path, copy].sort());
    const both = await Promise.all(rows.map((r) => H.sm.importDiscovered(H.project.id, r)));
    expect(both[0]!.id).toBe(both[1]!.id);
    expect(H.store.listConversations(H.project.id).filter((c) => c.segments.some((s) => s.claudeSessionId === other.sessionId))).toHaveLength(1);
  });
});
