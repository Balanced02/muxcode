// SessionManager against the fake CLI (ARCHITECTURE §5.8, §5.16, §0 rules 5–7; TF 3.3–3.9, 4.2, 4.5, 5.2–5.6).
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { ClaudeProcess } from '../../../src/main/claude/ClaudeProcess';
import { CLEAR_BUSY_MESSAGE, CLEAR_QUEUED_MESSAGE, SUMMARIES_DEBOUNCE_MS } from '../../../src/main/sessions/SessionManager';
import { USAGE_SNAPSHOT_MAX_AGE_MS } from '../../../src/main/usage/UsageMonitor';
import { ALWAYS_ALLOW_SUPPRESSED_MESSAGE } from '@shared/permissions';
import {
  listTranscripts, projectSlug, readJsonl, setAuthFailure, setLoggedOut, setLoginExpiresAt, setScenario, writeLiveSession,
} from '../../fixtures/home.mjs';
import { alive, makeHarness, type Harness } from './harness';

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
const texts = (items: ChatItem[], kind: 'user' | 'assistant_text') => ofKind(items, kind).map((i) => i.text);
const argAfter = (argv: string[], flag: string) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);

describe('send', () => {
  it('starts a new session on the default profile with a clean env, --session-id and no system prompt', async () => {
    const requests = vi.spyOn(ClaudeProcess.prototype, 'request');
    H.extraEnv.FAKE_CLAUDE_DELAY_MS = '40';                            // deltas slower than the ~30 fps flush
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    expect(conv.initialAccountId).toBe(H.personal.id);
    expect(conv.segments).toEqual([]);
    expect(H.log()).toHaveLength(0);                                  // lazy: nothing runs before the first send

    const state = await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    expect(state.phase).toBe('idle');
    expect(state.accountId).toBe(H.personal.id);
    expect(state.model).toBe('claude-opus-5-5');   // system/init names the id the plan default runs (CLI 2.1.284: Opus 5.5, TF 5.6)
    expect(state.mcpServers?.map((s) => s.name)).toContain('linear');

    const items = H.items(conv.id);
    expect(texts(items, 'user')).toEqual(['Remember the codeword PAPAYA-42']);
    const replies = ofKind(items, 'assistant_text');
    expect(replies.map((r) => r.text)).toEqual(['Echo: Remember the codeword PAPAYA-42']);
    expect(replies.every((r) => !r.streaming)).toBe(true);
    expect(ofKind(items, 'turn_result')).toHaveLength(1);
    // streamed deltas arrive as streaming updates of one item before the committed block replaces it in place
    const streamed = H.events.filter((e) => e.type === 'session.items' && e.items.some((i) => i.kind === 'assistant_text' && i.streaming));
    expect(streamed.length).toBeGreaterThan(0);
    expect(streamed.every((e) => e.type === 'session.items' && e.items.every((i) => i.kind !== 'assistant_text' || i.id === replies[0]!.id))).toBe(true);

    const stored = H.store.getConversation(conv.id)!;
    expect(stored.segments).toHaveLength(1);
    const seg = stored.segments[0]!;
    expect(seg.accountId).toBe(H.personal.id);
    expect(seg.configDir).toBeNull();
    expect(seg.handoffMode).toBeUndefined();
    expect(seg.transcriptPath).toBe(path.join(H.home, '.claude', 'projects', projectSlug(H.repo), `${seg.claudeSessionId}.jsonl`));
    expect(fs.existsSync(seg.transcriptPath)).toBe(true);
    expect(listTranscripts(H.workProfile.dir)).toEqual([]);

    const log = H.log();
    expect(log).toHaveLength(1);
    const line = log[0]!;
    expect(line.leakedKeys).toEqual([]);
    expect(line.CLAUDE_CONFIG_DIR).toBeNull();
    expect(line.CLAUDE_CODE_ENTRYPOINT).toBe('sdk-ts');
    expect(line.hasUser && line.hasHome).toBe(true);
    expect(line.cwd).toBe(H.repo);
    expect(argAfter(line.argv, '--permission-mode')).toBe('default');
    expect(argAfter(line.argv, '--session-id')).toBe(seg.claudeSessionId);
    expect(argAfter(line.argv, '--permission-prompt-tool')).toBe('stdio');
    expect(argAfter(line.argv, '--output-format')).toBe('stream-json');
    expect(line.argv).toContain('--include-partial-messages');
    expect(line.argv).not.toContain('--resume');
    expect(line.argv.some((a) => /system-prompt/.test(a))).toBe(false);
    const inits = requests.mock.calls.filter((c) => c[0] === 'initialize');
    expect(inits).toHaveLength(1);
    expect(inits[0]![1] === undefined || !('systemPrompt' in (inits[0]![1] as object))).toBe(true);

    expect(stored.title).toBe('Remember the codeword PAPAYA-42');
    expect(H.activity.list().map((e) => e.kind)).toContain('session_created');
    expect(H.activity.list().find((e) => e.kind === 'session_created')!.text).toBe('Started New session in harbor');
  });

  it('reuses the live process, and after stop + restart resumes the same session with --resume and an explicit model', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    const first = await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    const second = await H.sendAndWait(conv.id, 'Second message');
    expect(second.pid).toBe(first.pid);
    expect(H.log()).toHaveLength(1);
    const sid = H.store.getConversation(conv.id)!.segments[0]!.claudeSessionId;

    await H.sm.stop(conv.id);
    expect(H.state(conv.id)!.phase).toBe('closed');
    expect(H.state(conv.id)!.pid).toBeUndefined();
    expect(alive(first.pid)).toBe(false);
    expect(H.sm.lock.holder(sid)).toBeUndefined();

    await H.restart();
    const opened = await H.sm.open(conv.id);
    expect(opened.live.phase).toBe('closed');
    expect(texts(opened.items, 'user')).toEqual(['Remember the codeword PAPAYA-42', 'Second message']);
    expect(texts(opened.items, 'assistant_text')).toEqual(['Echo: Remember the codeword PAPAYA-42', 'Echo: Second message']);

    await H.sendAndWait(conv.id, 'What was the codeword?');
    expect(texts(H.items(conv.id), 'assistant_text')).toContain('The codeword is PAPAYA-42.');
    const log = H.log();
    expect(log).toHaveLength(2);
    expect(argAfter(log[1]!.argv, '--resume')).toBe(sid);
    expect(log[1]!.argv).not.toContain('--session-id');
    expect(log[1]!.argv).not.toContain('--fork-session');
    expect(argAfter(log[1]!.argv, '--model')).toBe('claude-opus-5-5');
    const conversation = H.store.getConversation(conv.id)!;
    expect(conversation.segments).toHaveLength(1);
    const userRecords = readJsonl(conversation.segments[0]!.transcriptPath).filter((r) => r.type === 'user');
    expect(userRecords).toHaveLength(3);                                // appended in place
  });

  it('answers permission requests: allow runs the tool, deny marks it denied', async () => {
    setScenario(H.defaultProfile.dir, 'permission');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    const before = Date.now() + H.clock.offsetMs;
    await H.sm.send(conv.id, 'Create the output file');
    const waiting = await H.waitFor(() => {
      const s = H.state(conv.id);
      return s?.phase === 'requires_action' && s.pendingPermissions.length === 1 ? s : undefined;
    }, 'a permission request');
    const req = waiting.pendingPermissions[0]!;
    // Stamped when main received it, on the manager's clock (Mission Control's "waiting" and oldest-first order).
    expect(typeof req.createdAt).toBe('number');
    expect(req.createdAt!).toBeGreaterThanOrEqual(before);
    expect(req.createdAt!).toBeLessThanOrEqual(Date.now() + H.clock.offsetMs);
    expect(req.toolName).toBe('Write');
    expect(req.title).toBe('Claude wants to create fake-output.txt');
    expect(req.blockedPath).toBe(path.join(H.repo, 'fake-output.txt'));
    expect(req.suggestions).toEqual([{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]);
    await expect(H.sm.respondPermission(conv.id, 'no-such-request', { behavior: 'allow' })).rejects.toThrow(/No pending permission/);

    await H.sm.respondPermission(conv.id, req.requestId, { behavior: 'allow' });
    await H.waitFor(() => H.state(conv.id)?.phase === 'idle' && ofKind(H.items(conv.id), 'turn_result').length === 1, 'the allowed turn');
    const allowed = ofKind(H.items(conv.id), 'tool_use').find((t) => t.toolUseId === req.toolUseId)!;
    expect(allowed.status).toBe('done');
    expect(allowed.result?.text).toContain('File created successfully');

    await H.sm.send(conv.id, 'Create it again');
    const second = await H.waitFor(() => H.state(conv.id)?.pendingPermissions[0], 'a second permission request');
    expect(second.createdAt!).toBeGreaterThanOrEqual(req.createdAt!);
    await H.sm.respondPermission(conv.id, second.requestId, { behavior: 'deny', message: 'Not now' });
    const state = await H.waitFor(() => {
      const s = H.state(conv.id);
      return s?.phase === 'idle' && ofKind(H.items(conv.id), 'turn_result').length === 2 ? s : undefined;
    }, 'the denied turn');
    expect(state.pendingPermissions).toEqual([]);
    const denied = ofKind(H.items(conv.id), 'tool_use').find((t) => t.toolUseId === second.toolUseId)!;
    expect(denied.status).toBe('denied');
    expect(texts(H.items(conv.id), 'assistant_text')).toContain("Understood, I won't write the file.");
  });
});

describe('respondPermission: Always allow (updatedPermissions)', () => {
  it('forwards the CLI suggestions of the request; a forged rule or mode is rejected and nothing is answered (§0 rule 4)', async () => {
    setScenario(H.defaultProfile.dir, 'permission');
    const respond = vi.spyOn(ClaudeProcess.prototype, 'respond');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Create the output file');
    const req = await H.waitFor(() => H.state(conv.id)?.pendingPermissions[0], 'a permission request');
    expect(req.suggestions).toEqual([{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]);
    const modeBefore = H.state(conv.id)!.permissionMode;
    expect(modeBefore).not.toBe('bypassPermissions');

    const forgedRule = { type: 'addRules', behavior: 'allow', destination: 'userSettings', rules: [{ toolName: 'Bash' }] };
    const forgedMode = { type: 'setMode', mode: 'bypassPermissions', destination: 'userSettings' };
    const allow = (updatedPermissions: unknown[]) => H.sm.respondPermission(conv.id, req.requestId, { behavior: 'allow', updatedPermissions });
    await expect(allow([forgedRule])).rejects.toThrow(/does not match the CLI suggestions/);
    await expect(allow([forgedMode])).rejects.toThrow(/does not match the CLI suggestions/);
    await expect(allow([...req.suggestions!, forgedRule])).rejects.toThrow(/does not match the CLI suggestions/);   // one forged entry is enough
    await expect(allow([{ ...(req.suggestions![0] as object), destination: 'userSettings' }])).rejects.toThrow(/does not match/);
    expect(respond).not.toHaveBeenCalled();
    expect(H.state(conv.id)).toMatchObject({ permissionMode: modeBefore, phase: 'requires_action' });
    expect(H.state(conv.id)!.pendingPermissions.map((p) => p.requestId)).toEqual([req.requestId]);

    // The suggestion as the renderer sends it back (key order changed by the round trip does not matter).
    await allow([{ destination: 'session', mode: 'acceptEdits', type: 'setMode' }]);
    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond.mock.calls[0]![1]).toMatchObject({ behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] });
    expect(H.state(conv.id)!.permissionMode).toBe('acceptEdits');
    await H.waitFor(() => H.state(conv.id)?.phase === 'idle' && ofKind(H.items(conv.id), 'turn_result').length === 1, 'the allowed turn');
  });
});

describe('can_use_tool suppress_always_allow_rule and default_to_no (TF 5.5)', () => {
  it('keeps both flags and no suggestions; refuses every lasting answer, the CLI\'s own included, and a plain allow still runs', async () => {
    setScenario(H.defaultProfile.dir, 'permission');
    fs.writeFileSync(path.join(H.defaultProfile.dir, '.fake-permission-flags'), 'default_to_no');
    const log = path.join(H.home, 'permission-answers.jsonl');
    H.extraEnv.FAKE_CLAUDE_PERMISSIONS_LOG = log;
    const respond = vi.spyOn(ClaudeProcess.prototype, 'respond');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Create the output file');
    const req = await H.waitFor(() => H.state(conv.id)?.pendingPermissions[0], 'a permission request');
    // The fake keeps the CLI's setMode suggestion on the wire (the CLI never filters by the flag); main does not keep it.
    expect(req).toMatchObject({ toolName: 'Write', suppressAlwaysAllowRule: true, defaultToNo: true, requiresUserInteraction: true });
    expect(req.suggestions).toBeUndefined();
    const modeBefore = H.state(conv.id)!.permissionMode;

    const allow = (updatedPermissions: unknown[]) => H.sm.respondPermission(conv.id, req.requestId, { behavior: 'allow', updatedPermissions });
    await expect(allow([{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }])).rejects.toThrow(ALWAYS_ALLOW_SUPPRESSED_MESSAGE);
    await expect(allow([{ type: 'addRules', behavior: 'allow', destination: 'localSettings', rules: [{ toolName: 'Bash', ruleContent: 'echo probe:*' }] }]))
      .rejects.toThrow(ALWAYS_ALLOW_SUPPRESSED_MESSAGE);
    expect(respond).not.toHaveBeenCalled();
    expect(H.state(conv.id)).toMatchObject({ permissionMode: modeBefore, phase: 'requires_action' });
    expect(H.state(conv.id)!.pendingPermissions.map((p) => p.requestId)).toEqual([req.requestId]);

    await H.sm.respondPermission(conv.id, req.requestId, { behavior: 'allow' });
    await H.waitFor(() => H.state(conv.id)?.phase === 'idle' && ofKind(H.items(conv.id), 'turn_result').length === 1, 'the allowed turn');
    expect(ofKind(H.items(conv.id), 'tool_use').find((t) => t.toolUseId === req.toolUseId)?.status).toBe('done');
    const answers = readJsonl(log);
    expect(answers).toHaveLength(1);
    expect(answers[0].decision).toMatchObject({ behavior: 'allow' });
    expect(answers[0].decision.updatedPermissions).toBeUndefined();
    expect(H.state(conv.id)!.permissionMode).toBe(modeBefore);
  });

  it('a suppressed ExitPlanMode approval still takes its two session-scoped setMode answers', async () => {
    setScenario(H.defaultProfile.dir, 'plan');
    fs.writeFileSync(path.join(H.defaultProfile.dir, '.fake-permission-flags'), 'suppress');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, permissionMode: 'plan' });
    await H.sm.send(conv.id, 'Plan the header change');
    const req = await H.waitFor(() => H.state(conv.id)?.pendingPermissions[0], 'the plan request');
    expect(req).toMatchObject({ toolName: 'ExitPlanMode', suppressAlwaysAllowRule: true });
    expect(req.suggestions).toBeUndefined();
    expect(req.defaultToNo).toBeUndefined();
    await H.sm.respondPermission(conv.id, req.requestId, { behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'default', destination: 'session' }] });
    await H.waitFor(() => H.state(conv.id)?.phase === 'idle' && ofKind(H.items(conv.id), 'turn_result').length === 1, 'the approved plan');
    expect(H.state(conv.id)!.permissionMode).toBe('default');
  });
});

describe('turn control', () => {
  it('interrupt ends a running turn; setModel / setPermissionMode reach the live process and the next spawn', async () => {
    H.extraEnv.FAKE_CLAUDE_SLOW_MS = '20000';
    setScenario(H.defaultProfile.dir, 'slow');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Take your time');
    await H.waitFor(() => H.state(conv.id)?.phase === 'running', 'the slow turn');
    await H.sm.interrupt(conv.id);
    await H.waitFor(() => H.state(conv.id)?.phase === 'idle' && ofKind(H.items(conv.id), 'turn_result').some((t) => t.isError), 'the interrupted turn');
    expect(ofKind(H.items(conv.id), 'assistant_text').every((t) => !t.streaming)).toBe(true);
    setScenario(H.defaultProfile.dir, null);

    await H.sm.setModel(conv.id, 'opus');
    await H.sm.setPermissionMode(conv.id, 'acceptEdits');
    expect(H.state(conv.id)).toMatchObject({ model: 'opus', permissionMode: 'acceptEdits' });
    expect(H.store.getConversation(conv.id)).toMatchObject({ model: 'opus', permissionMode: 'acceptEdits' });
    const live = await H.sendAndWait(conv.id, 'Hello');
    // The next system/init names the id `opus` runs (claude-opus-5-5 on 2.1.284, TF 5.6); the conversation keeps the alias it chose.
    expect(live).toMatchObject({ model: 'claude-opus-5-5', permissionMode: 'acceptEdits' });
    expect(H.store.getConversation(conv.id)!.model).toBe('opus');
    await expect(H.sm.setPermissionMode(conv.id, 'yolo' as never)).rejects.toThrow(/Unknown permission mode/);

    await H.sm.stop(conv.id);
    await H.sendAndWait(conv.id, 'Hello again');
    const argv = H.log()[1]!.argv;
    expect(argAfter(argv, '--model')).toBe('opus');
    expect(argAfter(argv, '--permission-mode')).toBe('acceptEdits');
  });
});

describe('listModels + context window (EXTRAS_SPEC Features 1-2)', () => {
  it('listModels sends list_models on the live process and maps .models (incl. the list_models-only claude-opus-4-8); no live process falls back to Account.models', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    // No live process yet: the account's cached Account.models (from the harness) is returned, without the list_models-only model.
    expect((await H.sm.listModels(conv.id)).map((m) => m.value)).toEqual(['default', 'opus', 'sonnet', 'haiku']);

    await H.sendAndWait(conv.id, 'Hello');
    const models = await H.sm.listModels(conv.id);
    // The fake CLI's list_models advertises a synthetic model its initialize omits; SessionManager maps `.models` and returns it.
    expect(models.find((m) => m.value === 'claude-opus-4-8')).toMatchObject({ value: 'claude-opus-4-8', displayName: 'Opus 4.8' });
    expect(models.map((m) => m.value)).toEqual(expect.arrayContaining(['default', 'sonnet', 'haiku', 'claude-opus-4-8']));
  });

  it('listModels falls back to the cached Account.models when the live CLI refuses list_models (Feature 2)', async () => {
    H.extraEnv.FAKE_CLAUDE_FAIL = 'list_models';
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    expect((await H.sm.listModels(conv.id)).map((m) => m.value)).toEqual(['default', 'opus', 'sonnet', 'haiku']);
  });

  it('a normal turn captures contextWindow + autoCompactPct with a summary get_context_usage — no switch preview needed (Feature 1)', async () => {
    const requests = vi.spyOn(ClaudeProcess.prototype, 'request');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    // The fake follows the CLI's rule (TF 5.6): the plan default runs Opus 5.5 on 2.1.284, a 1M window, threshold
    // 1000000 - 20000 - 13000 = 967000 -> 97%.
    await H.waitFor(() => H.state(conv.id)?.contextWindow === 1_000_000, 'the window after the turn');
    expect(H.state(conv.id)).toMatchObject({ contextWindow: 1_000_000, autoCompactPct: 97 });
    expect(H.sm.liveState(conv.id)).toMatchObject({ contextWindow: 1_000_000, autoCompactPct: 97 });
    const usage = requests.mock.calls.filter((c) => c[0] === 'get_context_usage');
    expect(usage.length).toBeGreaterThan(0);
    expect(usage.every((c) => (c[1] as { detail?: string } | undefined)?.detail === 'summary')).toBe(true);   // local estimates, no token-count calls

    // A switch preview still asks for the full count (TF 3.5 step 2) and keeps the captured window.
    requests.mockClear();
    const { contextTokens } = await H.sm.previewSwitch(conv.id, H.work.id);
    expect(contextTokens).toBeGreaterThan(0);
    expect(requests.mock.calls.filter((c) => c[0] === 'get_context_usage').map((c) => c[1])).toEqual([{}]);
    expect(H.sm.liveState(conv.id)).toMatchObject({ contextWindow: 1_000_000, autoCompactPct: 97 });
  });

  it('setModel re-reads the window for the new model on a live process, and forgets it when no process runs (Feature 1)', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => H.state(conv.id)?.contextWindow === 1_000_000, 'the 1M window (Opus 5.5)');

    // Haiku 4.5 by id: the one model of the fake's catalog with a 200k window (Haiku 5.5 is 1M, TF 5.6).
    await H.sm.setModel(conv.id, 'claude-haiku-4-5-20251001');
    await H.waitFor(() => H.state(conv.id)?.contextWindow === 200_000, 'the 200k window after set_model');
    expect(H.state(conv.id)).toMatchObject({ model: 'claude-haiku-4-5-20251001', contextWindow: 200_000, autoCompactPct: 84 });   // 167000 / 200k

    await H.sm.stop(conv.id);
    await H.sm.setModel(conv.id, 'sonnet');
    expect(H.state(conv.id)?.model).toBe('sonnet');
    expect(H.state(conv.id)?.contextWindow).toBeUndefined();
    expect(H.state(conv.id)?.autoCompactPct).toBeUndefined();
  });

  it("a switch drops the source account's window until the target's first turn re-reads it (Feature 1)", async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    await H.waitFor(() => H.state(conv.id)?.contextWindow === 1_000_000, 'the source window');
    const mark = H.events.length;
    await H.sm.continueOn(conv.id, H.personal.id, { mode: 'clean', acknowledgeCrossOrg: true });
    // A clean continuation sends nothing (§5.16), so there is no turn on the target yet: the window stays unknown rather than keeping
    // the source account's answer.
    await H.waitFor(() => (H.state(conv.id)?.accountId === H.personal.id && H.state(conv.id)?.contextWindow === undefined ? true : undefined), 'the target without a window');
    await H.sendAndWait(conv.id, 'Fix the header overlap');
    await H.waitFor(() => H.state(conv.id)?.contextWindow === 1_000_000, "the target's window");
    const onTarget = H.events.slice(mark).flatMap((e) => (e.type === 'session.state' && e.state.conversationId === conv.id && e.state.accountId === H.personal.id ? [e.state] : []));
    expect(onTarget.some((s) => s.contextWindow === undefined && s.autoCompactPct === undefined)).toBe(true);
  });
});

describe('clearContext (/clear, §5.8d)', () => {
  it('starts a fresh CLI session in the same conversation on the same account, keeping every setting, and sends nothing', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, title: 'Berth planner' });
    await H.sm.rename(conv.id, 'Berth planner');                 // a user title: the new session has to be told it again
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    const before = H.store.getConversation(conv.id)!;
    expect(before.segments).toHaveLength(1);

    await H.sm.clearContext(conv.id);

    const after = H.store.getConversation(conv.id)!;
    // ONE conversation, TWO segments: the record follows the CLI, which is the whole reason /clear used to be refused.
    expect(after.id).toBe(before.id);
    expect(after.segments).toHaveLength(2);
    const [first, second] = after.segments;
    expect(second!.cleared).toBe(true);
    expect(second!.handoffMode).toBe('clean');
    expect(second!.accountId).toBe(first!.accountId);            // the same account — no handoff can produce that
    expect(second!.claudeSessionId).not.toBe(first!.claudeSessionId);
    expect(first!.endedAt).toBeGreaterThan(0);
    expect(first!.endReason).toBe('manual');
    // Everything the conversation owns is untouched: it is the same session by every name the user knows it by.
    expect(after.title).toBe('Berth planner');
    expect(after.cwd).toBe(before.cwd);
    expect(after.archived).toBeUndefined();

    // The new process runs with a NEW session id and no --resume, which is what makes the context actually empty.
    const spawn = H.log().at(-1)!;
    expect(argAfter(spawn.argv, '--session-id')).toBe(second!.claudeSessionId);
    expect(spawn.argv).not.toContain('--resume');
    expect(spawn.argv).toContain('--permission-mode');

    // No first message: the owner asked for an empty context, so nothing of MuxCode's is put in it.
    const items = H.items(conv.id);
    expect(texts(items, 'user')).toEqual(['Remember the codeword PAPAYA-42']);
    expect(H.state(conv.id)?.phase).toBe('idle');
    expect(H.state(conv.id)?.contextTokens).toBeUndefined();

    // The seam is in the transcript, flagged so no renderer has to infer it from both accounts being the same.
    const seam = ofKind(items, 'account_switch').at(-1)!;
    expect(seam).toMatchObject({ cleared: true, fromAccountId: H.personal.id, toAccountId: H.personal.id });
    // ...and everything above it stays, which is what makes a clear different from deleting the session.
    expect(texts(items, 'assistant_text').join(' ')).toContain('PAPAYA-42');
  });

  it('carries the rest of the line into the fresh context, and it is the owner\'s own message', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');

    // What someone typing "/clear now fix the header" means: clear, then do the thing — without losing what they had written.
    await H.sm.clearContext(conv.id, { message: 'Now fix the header' });
    await H.waitFor(() => (texts(H.items(conv.id), 'user').includes('Now fix the header') ? true : undefined), 'the carried message');

    const items = H.items(conv.id);
    // It lands AFTER the seam: it belongs to the fresh context, not to the one that was cleared.
    const seamAt = items.findIndex((i) => i.kind === 'account_switch' && i.cleared);
    const messageAt = items.findIndex((i) => i.kind === 'user' && i.text === 'Now fix the header');
    expect(seamAt).toBeGreaterThanOrEqual(0);
    expect(messageAt).toBeGreaterThan(seamAt);
    // ...on the new segment, and MuxCode invented none of it.
    const cleared = H.store.getConversation(conv.id)!.segments.at(-1)!;
    expect((items[messageAt] as { segmentIndex: number }).segmentIndex).toBe(cleared.index);
    expect(texts(items, 'user')).toEqual(['Remember the codeword PAPAYA-42', 'Now fix the header']);
  });

  it('a clear with nothing after it still sends nothing at all', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    await H.sm.clearContext(conv.id, { message: '   ' });   // whitespace is not a message
    expect(texts(H.items(conv.id), 'user')).toEqual(['Remember the codeword PAPAYA-42']);
    expect(H.state(conv.id)?.phase).toBe('idle');
  });

  it('survives a reload: the seam and the history above it come back from disk', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    await H.sm.clearContext(conv.id);
    await H.restart();

    const opened = await H.sm.open(conv.id);
    const seam = ofKind(opened.items, 'account_switch').at(-1);
    expect(seam?.cleared).toBe(true);
    expect(texts(opened.items, 'assistant_text').join(' ')).toContain('PAPAYA-42');
  });

  it('the next message runs on the new session, with no memory of what came before', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    await H.sm.clearContext(conv.id);
    const cleared = H.store.getConversation(conv.id)!.segments.at(-1)!;

    await H.sendAndWait(conv.id, 'What was the codeword?');
    // The turn went to the session the clear started, not the one that heard the codeword.
    const spawn = H.log().at(-1)!;
    expect(argAfter(spawn.argv, '--session-id')).toBe(cleared.claudeSessionId);
    expect(H.store.getConversation(conv.id)!.segments).toHaveLength(2);   // a send does not start a third
  });

  it('refuses while a turn runs, and while messages are queued behind one', async () => {
    H.extraEnv.FAKE_CLAUDE_SLOW_MS = '3000';
    setScenario(H.defaultProfile.dir, 'slow');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Take your time');
    await H.waitFor(() => H.state(conv.id)?.phase === 'running', 'the slow turn');

    // A clear would interrupt the turn; the turn's own result would then land in a context that no longer holds its question.
    await expect(H.sm.clearContext(conv.id)).rejects.toThrow(CLEAR_BUSY_MESSAGE);

    await H.sm.send(conv.id, 'And then the README');
    await H.waitFor(() => (H.state(conv.id)?.queuedMessages?.length ? true : undefined), 'the queued message');
    setScenario(H.defaultProfile.dir, null);
    await H.waitFor(() => (H.state(conv.id)?.phase === 'idle' ? true : undefined), 'the turn to end', 20_000);
    // Queued text was written for what is on screen now, so it has to land or be taken back before the context goes.
    if ((H.state(conv.id)?.queuedMessages?.length ?? 0) > 0) {
      await expect(H.sm.clearContext(conv.id)).rejects.toThrow(CLEAR_QUEUED_MESSAGE);
    }
    expect(H.store.getConversation(conv.id)!.segments).toHaveLength(1);   // nothing was cleared by either refusal
  });

  it('refuses on an archived session, like every other way of starting work', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    H.store.archiveConversation(conv.id);
    await expect(H.sm.clearContext(conv.id)).rejects.toThrow(/archived/i);
  });
});

describe('message queue (§5.8)', () => {
  const userFrames = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map((c) => c[0] as Record<string, any>).filter((f) => f?.type === 'user');

  async function slowTurn(ms: string): Promise<{ id: string; sent: { mock: { calls: unknown[][] } } }> {
    H.extraEnv.FAKE_CLAUDE_SLOW_MS = ms;
    setScenario(H.defaultProfile.dir, 'slow');
    const sent = vi.spyOn(ClaudeProcess.prototype, 'trySend');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Take your time');
    await H.waitFor(() => H.state(conv.id)?.phase === 'running', 'the slow turn');
    setScenario(H.defaultProfile.dir, null);   // what the queue sends later runs as a normal turn
    return { id: conv.id, sent };
  }

  it('holds a message sent while a turn runs and sends it when the turn ends (priority later, its queue id as the uuid)', async () => {
    const { id, sent } = await slowTurn('3000');
    await H.sm.send(id, 'Also update the README');
    const queued = H.state(id)?.queuedMessages;
    expect(queued?.map((m) => m.text)).toEqual(['Also update the README']);
    // Not written: with the CLI's default priority it would be folded into the running turn at the next tool result (TF 5.4).
    expect(userFrames(sent).map((f) => f.message.content)).toEqual(['Take your time']);
    expect(texts(H.items(id), 'user')).toEqual(['Take your time']);

    await H.waitFor(() => ofKind(H.items(id), 'turn_result').length === 2 && H.state(id)?.phase === 'idle', 'the queued turn');
    const frames = userFrames(sent);
    expect(frames.map((f) => f.message.content)).toEqual(['Take your time', 'Also update the README']);
    expect(frames.every((f) => f.priority === 'later')).toBe(true);
    expect(frames[1]!.uuid).toBe(queued![0]!.id);
    expect(H.state(id)?.queuedMessages).toBeUndefined();
    const items = H.items(id);
    expect(texts(items, 'user')).toEqual(['Take your time', 'Also update the README']);
    expect(items.findIndex((i) => i.kind === 'user' && i.text === 'Also update the README')).toBeGreaterThan(items.findIndex((i) => i.kind === 'turn_result'));
  });

  // A CLI with send now takes the message at once and never interrupts (tests/integration/sessions/sendNow.test.ts, TF 5.4).
  it('"interrupt and send" on an older CLI stops the running turn and sends that message first, alone; what was queued before follows', async () => {
    H.extraEnv.FAKE_CLAUDE_NO_SEND_NOW = '1';   // no interrupt_send_now_v1 in system/init
    const { id, sent } = await slowTurn('20000');
    await H.sm.send(id, 'Also update the README');
    await H.sm.send(id, 'Stop, fix the build first', { interrupt: true });
    // As it was queued (the state enqueue emitted, before the interrupt was even sent) it led the queue. Reading the current state here
    // would race the interrupted turn's end, which may already have sent it.
    const queuedStates = H.events.flatMap((e) => (e.type === 'session.state' && e.state.conversationId === id && e.state.queuedMessages ? [e.state.queuedMessages] : []));
    expect(queuedStates.find((q) => q.some((m) => m.interrupt))?.map((m) => [m.text, m.interrupt === true]))
      .toEqual([['Stop, fix the build first', true], ['Also update the README', false]]);
    await H.waitFor(() => ofKind(H.items(id), 'turn_result').length === 3 && H.state(id)?.phase === 'idle', 'the interrupted turn and both queued turns');
    expect(ofKind(H.items(id), 'turn_result')[0]!.isError).toBe(true);   // the slow turn was interrupted
    expect(userFrames(sent).map((f) => f.message.content)).toEqual(['Take your time', 'Stop, fix the build first', 'Also update the README']);
    expect(H.state(id)?.queuedMessages).toBeUndefined();
  });

  it('dequeue takes queued messages back so they are never sent: one by id, or all of them', async () => {
    const { id, sent } = await slowTurn('20000');
    for (const t of ['First follow-up', 'Second follow-up', 'Third follow-up']) await H.sm.send(id, t);
    const second = H.state(id)!.queuedMessages![1]!;
    expect(await H.sm.dequeue(id, second.id)).toEqual(['Second follow-up']);
    expect(await H.sm.dequeue(id, 'no-such-message')).toEqual([]);
    expect(H.state(id)?.queuedMessages?.map((m) => m.text)).toEqual(['First follow-up', 'Third follow-up']);
    expect(await H.sm.dequeue(id)).toEqual(['First follow-up', 'Third follow-up']);
    expect(H.state(id)?.queuedMessages).toBeUndefined();

    await H.sm.interrupt(id);
    await H.waitFor(() => H.state(id)?.phase === 'idle' && ofKind(H.items(id), 'turn_result').length === 1, 'the interrupted turn');
    await new Promise((r) => setTimeout(r, 150));
    expect(userFrames(sent).map((f) => f.message.content)).toEqual(['Take your time']);
  });

  // Computer control's Stop holds the queue instead (services.ts; tests/integration/computer/stopHoldsQueue.test.ts).
  it("a plain interrupt's turn end sends what was queued (the phone's composer Stop)", async () => {
    const { id, sent } = await slowTurn('20000');
    await H.sm.send(id, 'Then deploy to staging');
    await H.sm.interrupt(id);
    await H.waitFor(() => ofKind(H.items(id), 'turn_result').length === 2 && H.state(id)?.phase === 'idle', 'the queued turn');
    expect(userFrames(sent).map((f) => f.message.content)).toEqual(['Take your time', 'Then deploy to staging']);
  });

  it("with holdQueue an interrupt's turn end sends nothing queued; the owner's next send takes it along, in order", async () => {
    const { id, sent } = await slowTurn('20000');
    await H.sm.send(id, 'Then deploy to staging');
    await H.sm.interrupt(id, { holdQueue: true });
    await H.waitFor(() => H.state(id)?.phase === 'idle' && ofKind(H.items(id), 'turn_result').length === 1, 'the interrupted turn');
    await new Promise((r) => setTimeout(r, 300));
    expect(ofKind(H.items(id), 'turn_result')[0]!.isError).toBe(true);
    expect(userFrames(sent).map((f) => f.message.content)).toEqual(['Take your time']);   // no new turn: the agent stopped
    expect(H.state(id)?.queuedMessages?.map((m) => m.text)).toEqual(['Then deploy to staging']);

    await H.sm.send(id, 'Now carry on');
    await H.waitFor(() => H.state(id)?.phase === 'idle' && ofKind(H.items(id), 'turn_result').length === 3, 'the two sent turns');
    expect(userFrames(sent).map((f) => f.message.content)).toEqual(['Take your time', 'Then deploy to staging', 'Now carry on']);
    expect(H.state(id)?.queuedMessages).toBeUndefined();
  });

  it('an interrupt with holdQueue that the CLI refuses holds nothing: the queue goes when the turn ends', async () => {
    const { id, sent } = await slowTurn('1500');
    await H.sm.send(id, 'Then deploy to staging');
    const request = ClaudeProcess.prototype.request;
    vi.spyOn(ClaudeProcess.prototype, 'request').mockImplementation(function (this: ClaudeProcess, subtype: string, ...rest: unknown[]) {
      if (subtype === 'interrupt') return Promise.reject(new Error('no answer'));
      return (request as (...a: unknown[]) => Promise<unknown>).call(this, subtype, ...rest);
    } as never);
    await expect(H.sm.interrupt(id, { holdQueue: true })).rejects.toThrow('no answer');
    await H.waitFor(() => ofKind(H.items(id), 'turn_result').length === 2 && H.state(id)?.phase === 'idle', 'the queued turn');
    expect(userFrames(sent).map((f) => f.message.content)).toEqual(['Take your time', 'Then deploy to staging']);
  });

  it('a stop keeps the queue without sending it; the next send goes out after what was queued, in order', async () => {
    const { id, sent } = await slowTurn('20000');
    await H.sm.send(id, 'First follow-up');
    await H.sm.send(id, 'Second follow-up');
    await H.sm.stop(id);
    expect(H.state(id)?.phase).toBe('closed');
    expect(userFrames(sent).map((f) => f.message.content)).toEqual(['Take your time']);
    expect(H.state(id)?.queuedMessages?.map((m) => m.text)).toEqual(['First follow-up', 'Second follow-up']);

    await H.sm.send(id, 'Now carry on');
    await H.waitFor(() => H.state(id)?.phase === 'idle' && ofKind(H.items(id), 'turn_result').length === 4, 'the three sent turns');
    expect(userFrames(sent).map((f) => f.message.content)).toEqual(['Take your time', 'First follow-up', 'Second follow-up', 'Now carry on']);
    expect(H.state(id)?.queuedMessages).toBeUndefined();
  });
});

describe('slash commands', () => {
  const FAKE_COMMANDS = ['clear', 'code-review', 'compact', 'context', 'focus', 'init', 'security-review', 'usage'];   // focus: new in 2.1.284

  it("slashCommands: the account's probed list before a process exists, then the process's own initialize.commands (kept after it exits)", async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    expect(await H.sm.slashCommands(conv.id)).toEqual([]);                           // nothing probed, nothing live
    H.personal.slashCommands = [{ name: 'compact', description: 'Clear conversation history but keep a summary in context' }];
    expect((await H.sm.slashCommands(conv.id)).map((c) => c.name)).toEqual(['compact']);

    await H.sendAndWait(conv.id, 'Hello');
    const live = await H.sm.slashCommands(conv.id);
    expect(live.map((c) => c.name)).toEqual(FAKE_COMMANDS);
    expect(live.find((c) => c.name === 'usage')).toEqual({ name: 'usage', description: 'Show plan usage limits', aliases: ['cost', 'stats'] });
    expect(live.find((c) => c.name === 'context')).toEqual({ name: 'context', description: 'Visualize current context usage as a colored grid' });
    await H.sm.stop(conv.id);
    expect((await H.sm.slashCommands(conv.id)).map((c) => c.name)).toEqual(FAKE_COMMANDS);
  });

  it("without a running process: what a session in its folder would list (project commands), else the last process's list", async () => {
    const PROJECT = [{ name: 'berth-report', description: 'Berth report for a week (project)' }, { name: 'compact' }];
    const asked: [string | null, string][] = [];
    H.projectCommands = async (a, cwd) => {
      asked.push([a.configDir, cwd]);
      return PROJECT;
    };
    H.personal.slashCommands = [{ name: 'compact', description: 'Clear conversation history but keep a summary in context' }];
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    expect(await H.sm.slashCommands(conv.id)).toEqual(PROJECT);
    expect(asked).toEqual([[H.personal.configDir, H.repo]]);

    await H.sendAndWait(conv.id, 'Hello');
    expect((await H.sm.slashCommands(conv.id)).map((c) => c.name)).toEqual(FAKE_COMMANDS);   // the running process's own list
    expect(asked).toHaveLength(1);
    await H.sm.stop(conv.id);
    expect(await H.sm.slashCommands(conv.id)).toEqual(PROJECT);                              // what the next process will list
    H.projectCommands = async () => undefined;
    expect((await H.sm.slashCommands(conv.id)).map((c) => c.name)).toEqual(FAKE_COMMANDS);   // not known: the last process's list
    H.projectCommands = async () => {
      throw new Error('probe failed');
    };
    expect((await H.sm.slashCommands(conv.id)).map((c) => c.name)).toEqual(FAKE_COMMANDS);
    const other = await H.sm.create(H.project.id, { accountId: H.personal.id });
    expect(await H.sm.slashCommands(other.id)).toEqual(H.personal.slashCommands);             // nothing else: the account's probed list
  });

  it('a local command shows its output once, as a note and not as a reply (an alias too); an unknown one is a prompt; a reload agrees', async () => {
    // The output arrives as a <synthetic> assistant frame carrying local_command_source, then a num_turns 0 result with the same text
    // (TF 5.6, as 2.1.280 and 2.1.284 send it): one note, no assistant text. An unknown "/nosuch" is not a command at all — the CLI
    // sends it to the model as the prompt, so it is the owner's message and an ordinary reply.
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sendAndWait(conv.id, '/context');
    await H.sendAndWait(conv.id, '/cost');
    await H.sendAndWait(conv.id, '/nosuch');
    const notes = ofKind(H.items(conv.id), 'system_note').map((n) => n.text);
    expect(notes).toEqual([expect.stringContaining('## Context Usage'), expect.stringContaining('Total cost:')]);
    expect(texts(H.items(conv.id), 'assistant_text')).toEqual(['Echo: Hello', 'Echo: /nosuch']);
    expect(ofKind(H.items(conv.id), 'turn_result')).toHaveLength(4);
    // What the reload below reads, as 2.1.284 writes it over stream-json (TF 5.6, seen offline 2026-09-30): each typed line is two user
    // records, an isMeta <local-command-caveat> and the <command-name> wrapper; the output is a system/local_command record with commandRun.
    const records = fs.readFileSync(H.store.getConversation(conv.id)!.segments[0]!.transcriptPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const typedLines = records.filter((r) => r.type === 'user' && /^<(local-command-caveat|command-name)>/.test(String(r.message?.content)));
    expect(typedLines.map((r) => [r.isMeta === true, String(r.message.content).split('\n')[0]])).toEqual([
      [true, expect.stringContaining('<local-command-caveat>')], [false, '<command-name>/context</command-name>'],
      [true, expect.stringContaining('<local-command-caveat>')], [false, '<command-name>/usage</command-name>'],
    ]);
    expect(records.filter((r) => r.type === 'system' && r.subtype === 'local_command').map((r) => [r.commandRun, String(r.content).slice(0, 22)])).toEqual([
      [{ command: 'context', args: '' }, '<local-command-stdout>'], [{ command: 'usage', args: '' }, '<local-command-stdout>'],
    ]);

    await H.sm.stop(conv.id);
    await H.restart();
    const opened = await H.sm.open(conv.id);
    // The transcript names a command by its canonical name, as the CLI records it: /cost is written as /usage.
    expect(ofKind(opened.items, 'system_note').map((n) => n.text)).toEqual([
      '/context', expect.stringContaining('## Context Usage'), '/usage', expect.stringContaining('Total cost:'),
    ]);
    expect(texts(opened.items, 'assistant_text')).toEqual(['Echo: Hello', 'Echo: /nosuch']);
  });

  it("with 2.1.284's server kill switch on, an unknown /x is the CLI's own one-line reply: one note, no model turn; a reload agrees", async () => {
    // tengu_polished_quill_killswitch turns the fallback to the model off (TF 5.6): the CLI answers "Unknown command: /x. Did you mean
    // /y?" as a local command's output, marked local_command_outcome {kind:'unknown'}. Never seen signed out; the fake stands in for it,
    // writing what the binary's code path writes: the typed line and the output as system/local_command records, no user record.
    H.extraEnv.FAKE_CLAUDE_UNKNOWN_COMMAND = 'reply';
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, '/contxt');
    await H.sendAndWait(conv.id, '/nosuchcmd');
    await H.sendAndWait(conv.id, '/theme dark');   // terminal-only: the same records, seen on the pinned 2.1.284
    const said = ['Unknown command: /contxt. Did you mean /context?', 'Unknown command: /nosuchcmd', "/theme isn't available in this environment."];
    const typed = ['/contxt', '/nosuchcmd', '/theme dark'];
    expect(ofKind(H.items(conv.id), 'system_note').map((n) => [n.level, n.text])).toEqual(said.map((t) => ['info', t]));
    expect(texts(H.items(conv.id), 'user')).toEqual(typed);
    expect(texts(H.items(conv.id), 'assistant_text')).toEqual([]);
    expect(ofKind(H.items(conv.id), 'turn_result')).toHaveLength(3);
    const records = fs.readFileSync(H.store.getConversation(conv.id)!.segments[0]!.transcriptPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    expect(records.filter((r) => r.type === 'user')).toEqual([]);

    await H.sm.stop(conv.id);
    await H.restart();
    const opened = (await H.sm.open(conv.id)).items;
    expect(ofKind(opened, 'system_note').map((n) => n.text)).toEqual(said);
    expect(texts(opened, 'user')).toEqual(typed);   // what the owner typed, as it was drawn when sent
    expect(texts(opened, 'assistant_text')).toEqual([]);
  });
});

describe('AskUserQuestion (TF 5.5)', () => {
  const SIGN_IN = 'Which sign-in should the berth planner use?';
  const SCREENS = 'Which screens need the new header?';

  async function asked() {
    setScenario(H.defaultProfile.dir, 'question');
    const respond = vi.spyOn(ClaudeProcess.prototype, 'respond');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Plan the berth planner sign-in');
    const waiting = await H.waitFor(() => {
      const s = H.state(conv.id);
      return s?.phase === 'requires_action' && s.pendingPermissions.length === 1 ? s : undefined;
    }, 'the question');
    return { id: conv.id, request: waiting.pendingPermissions[0]!, respond };
  }
  const toolResult = (id: string) => ofKind(H.items(id), 'tool_use').find((t) => t.name === 'AskUserQuestion')?.result;

  it("answers go back as the allow's updatedInput.answers (only the asked questions' keys) and reach Claude as the tool result", async () => {
    const { id, request, respond } = await asked();
    expect(request).toMatchObject({ toolName: 'AskUserQuestion', requiresUserInteraction: true });
    expect((request.input as { questions: { question: string }[] }).questions.map((q) => q.question)).toEqual([SIGN_IN, SCREENS]);

    await H.sm.respondPermission(id, request.requestId, {
      behavior: 'allow', answers: { [SIGN_IN]: 'Harbour account', [SCREENS]: 'Home, Berths', 'Not asked': 'x' },
    });
    const sent = respond.mock.calls.at(-1)![1] as { behavior: string; updatedInput: { questions: unknown[]; answers: Record<string, string> } };
    expect(sent.behavior).toBe('allow');
    expect(sent.updatedInput.answers).toEqual({ [SIGN_IN]: 'Harbour account', [SCREENS]: 'Home, Berths' });
    expect(sent.updatedInput.questions).toHaveLength(2);
    expect(sent.updatedInput).not.toHaveProperty('annotations');   // every question answered: nothing to mark
    await H.waitFor(() => H.state(id)?.phase === 'idle' && ofKind(H.items(id), 'turn_result').length === 1, 'the answered turn');
    expect(toolResult(id)?.text).toBe(`Your questions have been answered: "${SIGN_IN}"="Harbour account", "${SCREENS}"="Home, Berths". You can now continue with these answers in mind.`);
    expect(toolResult(id)?.isError).toBe(false);
  });

  it('a skip (allow with no answers) tells Claude the user did not answer; a typed answer is passed through as written', async () => {
    const first = await asked();
    await H.sm.respondPermission(first.id, first.request.requestId, { behavior: 'allow', answers: {} });
    // The CLI advertises ask_user_question_unanswered_v1 (2.1.312): each question left out is marked skipped, which the model never sees.
    const skipped = first.respond.mock.calls.at(-1)![1] as { updatedInput: { answers: object; annotations?: object } };
    expect(skipped.updatedInput.answers).toEqual({});
    expect(skipped.updatedInput.annotations).toEqual({ [SIGN_IN]: { unanswered: 'skipped' }, [SCREENS]: { unanswered: 'skipped' } });
    await H.waitFor(() => H.state(first.id)?.phase === 'idle' && ofKind(H.items(first.id), 'turn_result').length === 1, 'the skipped turn');
    expect(toolResult(first.id)?.text).toBe('The user did not answer the questions.');

    await H.sm.send(first.id, 'Ask again');
    const again = await H.waitFor(() => H.state(first.id)?.pendingPermissions[0], 'the second question');
    await H.sm.respondPermission(first.id, again.requestId, { behavior: 'allow', answers: { [SIGN_IN]: 'Ask me after the demo' } });
    const partial = first.respond.mock.calls.at(-1)![1] as { updatedInput: { annotations?: object } };
    expect(partial.updatedInput.annotations).toEqual({ [SCREENS]: { unanswered: 'skipped' } });   // only the one left blank
    await H.waitFor(() => H.state(first.id)?.phase === 'idle' && ofKind(H.items(first.id), 'turn_result').length === 2, 'the typed answer turn');
    const results = ofKind(H.items(first.id), 'tool_use').filter((t) => t.name === 'AskUserQuestion').map((t) => t.result?.text);
    expect(results[1]).toMatch(/^The user answered: "Which sign-in should the berth planner use\?"="Ask me after the demo"\. Read the answers carefully/);
  });
});

describe('limits', () => {
  it('limit_on_first_turn on the Team profile: phase limited, one limit item, segment ended, usage block, activity, notification', async () => {
    setScenario(H.workProfile.dir, 'limit_on_first_turn');
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    const state = await H.sendAndWait(conv.id, 'Refactor the header');
    expect(state.phase).toBe('limited');
    expect(state.limit).toMatchObject({ accountId: H.work.id, kind: 'five_hour', scope: 'account' });
    expect(state.limit!.resetsAt).toBeGreaterThan(Date.now());

    const limits = ofKind(H.items(conv.id), 'limit');
    expect(limits).toHaveLength(1);
    expect(limits[0]!.block.kind).toBe('five_hour');
    const seg = H.store.getConversation(conv.id)!.segments[0]!;
    expect(seg.endReason).toBe('limit_5h');
    expect(seg.endedAt).toBeTypeOf('number');
    expect(H.log()[0]!.CLAUDE_CONFIG_DIR).toBe(H.work.configDir);
    expect(seg.transcriptPath.startsWith(path.join(H.workProfile.dir, 'projects'))).toBe(true);

    const usage = H.usage.getAll().find((s) => s.accountId === H.work.id)!;
    expect(usage.block).toMatchObject({ kind: 'five_hour', resetsAt: state.limit!.resetsAt });
    const hit = H.activity.list().find((e) => e.kind === 'limit_hit')!;
    expect(hit).toMatchObject({ accountId: H.work.id, conversationId: conv.id, text: 'claude-work reached its session limit in harbor' });
    // One notification, and it says where and what (§5.8b): the headline is the session, the line under it the account and the reset.
    // No "Claude finished this turn": the limit is what happened to this turn.
    expect(H.notifications).toHaveLength(1);
    expect(H.notifications[0]).toMatchObject({ kind: 'alert', conversationId: conv.id, title: 'harbor · Refactor the header', sound: 'Glass' });
    expect(H.notifications[0]!.body).toMatch(/^claude-work reached its session limit · resets in /);

    await expect(H.sm.send(conv.id, 'Try again')).rejects.toThrow(/claude-work isn't available for new requests/);
    const summaries = await H.sm.summaries();
    expect(summaries.find((s) => s.conversation.id === conv.id)).toMatchObject({ status: 'awaiting', activity: { kind: 'limited', text: 'session limit reached' } });

    await H.restart();
    const opened = await H.sm.open(conv.id);
    const reopened = ofKind(opened.items, 'limit');
    expect(reopened).toHaveLength(1);
    expect(reopened[0]!.id).toBe(limits[0]!.id);                   // same id live and from the transcript
    expect((await H.sm.summaries()).find((s) => s.conversation.id === conv.id)!.activity?.kind).toBe('limited');
  });
});

describe('continueOn', () => {
  async function limitedOnWork(): Promise<string> {
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    setScenario(H.workProfile.dir, 'limit_on_first_turn');
    const s = await H.sendAndWait(conv.id, 'Keep refactoring the header');
    expect(s.phase).toBe('limited');
    setScenario(H.workProfile.dir, null);
    return conv.id;
  }

  it('full_history: Team -> personal needs the cross-org acknowledgement, forks exactly per TF 3.5 and recalls the codeword', async () => {
    const id = await limitedOnWork();
    const source = H.store.latestSegment(id)!;
    const shaBefore = H.sha(source.transcriptPath);

    await expect(H.sm.continueOn(id, H.personal.id, { mode: 'full_history', message: 'What was the codeword?' }))
      .rejects.toThrow(/organization/);
    expect(H.state(id)!.phase).toBe('limited');                       // nothing was stopped
    expect(H.log()).toHaveLength(1);

    await H.sm.continueOn(id, H.personal.id, { mode: 'full_history', acknowledgeCrossOrg: true, message: 'What was the codeword?' });
    await H.waitFor(() => texts(H.items(id), 'assistant_text').includes('The codeword is PAPAYA-42.') && H.state(id)?.phase === 'idle', 'the recalled codeword');

    const conv = H.store.getConversation(id)!;
    expect(conv.segments).toHaveLength(2);
    const [seg0, seg1] = conv.segments;
    expect(seg0!.endReason).toBe('limit_5h');                          // the limit end stays
    expect(seg1).toMatchObject({ index: 1, accountId: H.personal.id, configDir: null, handoffMode: 'full_history', forkedFromSegmentId: seg0!.id });
    expect(seg1!.transcriptPath).toBe(path.join(H.home, '.claude', 'projects', projectSlug(H.repo), `${seg1!.claudeSessionId}.jsonl`));

    const log = H.log();
    expect(log).toHaveLength(2);
    const fork = log[1]!;
    expect(fork.CLAUDE_CONFIG_DIR).toBeNull();
    expect(fork.leakedKeys).toEqual([]);
    expect(fork.cwd).toBe(H.repo);
    expect(argAfter(fork.argv, '--resume')).toBe(source.transcriptPath);
    expect(path.isAbsolute(argAfter(fork.argv, '--resume')!)).toBe(true);
    expect(fork.argv).toContain('--fork-session');
    expect(argAfter(fork.argv, '--session-id')).toBe(seg1!.claudeSessionId);
    expect(argAfter(fork.argv, '--model')).toBe('claude-opus-5-5');
    expect(argAfter(fork.argv, '--permission-mode')).toBe('default');
    expect(alive(log[0]!.pid)).toBe(false);                            // the source process was stopped

    const divider = await H.waitFor(() => ofKind(H.items(id), 'account_switch').find((d) => d.cacheCreationTokens !== undefined), 'the switch cost');
    expect(divider).toMatchObject({ fromAccountId: H.work.id, toAccountId: H.personal.id, handoffMode: 'full_history', cacheCreationTokens: 9485, segmentIndex: 1 });
    await H.waitFor(() => H.store.getConversation(id)!.segments[1]!.firstTurnCacheCreationTokens === 9485, 'firstTurnCacheCreationTokens');
    expect(H.state(id)).toMatchObject({ accountId: H.personal.id, limit: undefined });

    // never written into the source profile
    expect(H.sha(source.transcriptPath)).toBe(shaBefore);
    expect(listTranscripts(H.workProfile.dir).map((t) => t.sessionId)).toEqual([source.claudeSessionId]);
    expect(H.activity.list().find((e) => e.kind === 'account_switched')).toMatchObject({ text: 'Switched harbor to claude', accountId: H.personal.id });

    await H.restart();
    const opened = await H.sm.open(id);
    const users = texts(opened.items, 'user');
    expect(users.filter((t) => t === 'Remember the codeword PAPAYA-42')).toHaveLength(1);    // fork duplicates dropped
    expect(new Set(opened.items.map((i) => i.id)).size).toBe(opened.items.length);
    const at = opened.items.findIndex((i) => i.kind === 'account_switch');
    expect(opened.items[at]).toMatchObject({ handoffMode: 'full_history', cacheCreationTokens: 9485 });
    expect(opened.items.slice(0, at).every((i) => i.segmentIndex === 0)).toBe(true);
    expect(opened.items.slice(at + 1).every((i) => i.segmentIndex === 1)).toBe(true);
    expect(texts(opened.items.slice(at + 1), 'assistant_text')).toContain('The codeword is PAPAYA-42.');
    expect(ofKind(opened.items, 'limit')).toHaveLength(1);
  });

  it('summary: a new session on the target whose first frame is the rendered summary; reopen stitches both segments', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    const preview = await H.sm.handoffPreview(conv.id, H.personal.id);
    expect(preview).toMatchObject({ fromAccountId: H.work.id, toAccountId: H.personal.id, crossesOrgBoundary: true, blockedByProjectPolicy: false,
      modelAvailable: true, mcpBefore: ['github'], mcpAfter: ['linear'], recommendedMode: 'full_history' });
    expect(preview.contextTokens).toBeGreaterThan(0);
    expect(preview.package.items).toHaveLength(6);
    expect(preview.warnings).toContain("This conversation's history is sent to claude (personal account)");
    const pkg = { ...preview.package, sections: { ...preview.package.sections, next: 'Keep the header work going.' } };

    await H.sm.continueOn(conv.id, H.personal.id, { mode: 'summary', acknowledgeCrossOrg: true, package: pkg, message: 'Carry on with the header.' });
    await H.waitFor(() => H.state(conv.id)?.phase === 'idle' && ofKind(H.items(conv.id), 'turn_result').length === 2, 'the summary turn');

    const fresh = H.log()[1]!;
    expect(fresh.argv).not.toContain('--resume');
    expect(fresh.argv).not.toContain('--fork-session');
    const seg1 = H.store.getConversation(conv.id)!.segments[1]!;
    expect(argAfter(fresh.argv, '--session-id')).toBe(seg1.claudeSessionId);
    expect(seg1.handoffMode).toBe('summary');
    expect(seg1.forkedFromSegmentId).toBeUndefined();

    const summaryItem = ofKind(H.items(conv.id), 'user').find((u) => u.handoffSummary)!;
    expect(summaryItem.segmentIndex).toBe(1);
    expect(summaryItem.text.startsWith('Continuing a session from another account. Handoff summary:\n\nPROJECT\nharbor — Branch main')).toBe(true);
    for (const head of ['\n\nOBJECTIVE\n', '\n\nDECISIONS\n', '\n\nNEXT\nKeep the header work going.']) expect(summaryItem.text).toContain(head);
    expect(summaryItem.text.endsWith('\n\nCarry on with the header.')).toBe(true);
    const firstUser = readJsonl(seg1.transcriptPath).find((r) => r.type === 'user');
    expect(firstUser.message.content).toBe(summaryItem.text);
    expect(H.activity.list().map((e) => e.kind)).toEqual(expect.arrayContaining(['account_switched', 'handoff_summarised']));

    await H.restart();
    const opened = await H.sm.open(conv.id);
    expect(new Set(opened.items.map((i) => i.id)).size).toBe(opened.items.length);
    expect(texts(opened.items, 'user').filter((t) => t === 'Remember the codeword PAPAYA-42')).toHaveLength(1);
    const at = opened.items.findIndex((i) => i.kind === 'account_switch');
    expect(opened.items[at]).toMatchObject({ fromAccountId: H.work.id, toAccountId: H.personal.id, handoffMode: 'summary' });
    const after = opened.items.slice(at + 1);
    expect(after[0]).toMatchObject({ kind: 'user', handoffSummary: true, segmentIndex: 1 });
    expect(ofKind(after, 'user').filter((u) => u.handoffSummary)).toHaveLength(1);
  });

  it('clean: a new session on the target that starts empty, and stays empty until the owner types', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    await H.sm.continueOn(conv.id, H.personal.id, { mode: 'clean', acknowledgeCrossOrg: true });
    await H.waitFor(() => H.state(conv.id)?.phase === 'idle', 'the target to settle');
    const line = H.log()[1]!;
    expect(line.argv).not.toContain('--resume');
    expect(argAfter(line.argv, '--session-id')).toBe(H.store.getConversation(conv.id)!.segments[1]!.claudeSessionId);
    expect(line.CLAUDE_CONFIG_DIR).toBeNull();
    const seg1 = H.store.getConversation(conv.id)!.segments[1]!;
    expect(seg1.handoffMode).toBe('clean');
    // The whole point of the mode: the new account is handed nothing, not even a prompt MuxCode wrote to prove it works.
    expect(H.items(conv.id).filter((i) => i.segmentIndex === 1 && i.kind === 'user')).toEqual([]);
    expect(fs.existsSync(seg1.transcriptPath)).toBe(false);

    // ...and the empty session works. The owner's first message is the only thing in it, and it names the session (§9.4).
    await H.sendAndWait(conv.id, 'Fix the header overlap');
    const segItems = H.items(conv.id).filter((i) => i.segmentIndex === 1);
    expect(texts(segItems, 'user')).toEqual(['Fix the header overlap']);
    expect(ofKind(segItems, 'user')[0]!.handoffSummary).toBeUndefined();
    expect(readJsonl(seg1.transcriptPath).filter((r) => r.type === 'user').map((r) => r.message.content)).toEqual(['Fix the header overlap']);
    expect(JSON.stringify(readJsonl(seg1.transcriptPath))).not.toContain('PAPAYA-42');
  });

  it('respects the project allowedAccountIds policy', async () => {
    H.store.updateProject(H.project.id, { allowedAccountIds: [H.work.id] });
    await expect(H.sm.create(H.project.id, { accountId: H.personal.id })).rejects.toThrow(/claude is not allowed in harbor/);
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Hello');
    const preview = await H.sm.previewSwitch(conv.id, H.personal.id);
    expect(preview).toMatchObject({ blockedByProjectPolicy: true, crossesOrgBoundary: true });
    // Every warning carries its kind (same order), so the handoff screen can skip what its banners and org notice already say.
    expect(preview.warningKinds).toHaveLength(preview.warnings.length);
    expect(preview.warningKinds).toEqual(expect.arrayContaining(['project_policy', 'cross_org']));
    expect(preview.warnings[preview.warningKinds!.indexOf('cross_org')]).toBe("This conversation's history is sent to claude (personal account)");
    for (const mode of ['full_history', 'summary', 'clean'] as const) {
      await expect(H.sm.continueOn(conv.id, H.personal.id, { mode, acknowledgeCrossOrg: true })).rejects.toThrow(/claude is not allowed in harbor/);
    }
    expect(H.state(conv.id)!.phase).toBe('idle');
    expect(H.log()).toHaveLength(1);
    expect(H.store.getConversation(conv.id)!.segments).toHaveLength(1);
  });
});

describe('single writer', () => {
  it('refuses to spawn while another process (any profile) or a terminal holds the session id', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.stop(conv.id);
    const sid = H.store.latestSegment(conv.id)!.claudeSessionId;

    const file = writeLiveSession(H.defaultProfile.dir, { sessionId: sid, cwd: H.repo });   // a live pid: this test process
    await expect(H.sm.send(conv.id, 'Again')).rejects.toThrow(`This session is open in another Claude Code process (pid ${process.pid})`);
    const other = writeLiveSession(H.workProfile.dir, { sessionId: sid, cwd: H.repo, pid: process.ppid });
    fs.rmSync(file);
    await expect(H.sm.send(conv.id, 'Again')).rejects.toThrow(`(pid ${process.ppid})`);      // the registry of every profile is checked
    fs.rmSync(other);
    expect(H.log()).toHaveLength(1);

    expect(H.sm.lock.acquire(sid, 'terminal:t1')).toBe(true);
    await expect(H.sm.send(conv.id, 'Again')).rejects.toThrow(/open in a terminal/);
    H.sm.lock.release(sid, 'terminal:t1');

    await H.sendAndWait(conv.id, 'Again');
    expect(H.log()).toHaveLength(2);
    expect(H.sm.lock.holder(sid)).toBe(`chat:${conv.id}`);
    await H.sm.releaseForTerminal(conv.id);
    expect(H.sm.lock.holder(sid)).toBeUndefined();
    expect(H.state(conv.id)!.phase).toBe('closed');
  });
});

describe('git status in summaries', () => {
  it('a git.status answer replaces the cached one: summaries.changed goes out when the counts change, not when they are the same', async () => {
    const c = await H.sm.create(H.project.id, { accountId: H.personal.id });
    const changes = (summaries: { conversation: { id: string }; changes?: unknown }[]) => summaries.find((s) => s.conversation.id === c.id)?.changes;
    expect(changes(await H.sm.summaries())).toEqual({ files: 0, additions: 0, deletions: 0 });
    fs.writeFileSync(path.join(H.repo, 'berths.md'), 'A1\nA2\n');
    expect(changes(await H.sm.summaries())).toEqual({ files: 0, additions: 0, deletions: 0 });   // cached, and nothing watches the folder
    await new Promise((r) => setTimeout(r, SUMMARIES_DEBOUNCE_MS + 150));   // the create's own summaries.changed
    H.events.length = 0;

    H.sm.noteGitStatus(H.repo, await H.git.status(H.repo));
    const e = await H.waitFor(() => H.events.find((x) => x.type === 'summaries.changed'), 'summaries.changed');
    expect(e.type === 'summaries.changed' && changes(e.summaries)).toEqual({ files: 1, additions: 2, deletions: 0 });
    expect(changes(await H.sm.summaries())).toEqual({ files: 1, additions: 2, deletions: 0 });

    H.events.length = 0;
    H.sm.noteGitStatus(H.repo, await H.git.status(H.repo));   // same counts: nothing to send
    H.sm.noteGitStatus(path.join(H.repo, 'no-session-here'), { ...(await H.git.status(H.repo)), files: [] });   // no session in that folder
    await new Promise((r) => setTimeout(r, SUMMARIES_DEBOUNCE_MS + 200));
    expect(H.events.filter((x) => x.type === 'summaries.changed')).toHaveLength(0);
  });

  it('emits the first change in a quiet window at once, and never emits the same array twice', async () => {
    const c = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.waitFor(() => H.events.find((x) => x.type === 'summaries.changed'), "the create's own summaries.changed");
    await new Promise((r) => setTimeout(r, SUMMARIES_DEBOUNCE_MS + 150));   // let the throttle window go quiet
    H.events.length = 0;

    // The leading edge: a lone change on a quiet manager does not wait out SUMMARIES_DEBOUNCE_MS. This is the half second a phone
    // parked on the Sessions list used to pay for every status change, because there the lone change IS the case that matters.
    const startedAt = Date.now();
    await H.sm.rename(c.id, 'Berth availability');
    const e = await H.waitFor(() => H.events.find((x) => x.type === 'summaries.changed'), 'summaries.changed');
    expect(Date.now() - startedAt).toBeLessThan(SUMMARIES_DEBOUNCE_MS);
    expect(e.type === 'summaries.changed' && e.summaries.some((s) => s.conversation.title === 'Berth availability')).toBe(true);

    // ...and a trigger that leaves every summary byte-identical costs a phone no frame at all. Opening a project on the Mac is one:
    // it fires the store's 'projects' event, which reschedules summaries, but no SessionSummary carries anything about a project.
    // (A rename would NOT be suppressed — `updatedAt` is in the payload and really did move.)
    await new Promise((r) => setTimeout(r, SUMMARIES_DEBOUNCE_MS + 150));
    H.events.length = 0;
    H.store.updateProject(H.project.id, { lastOpenedAt: Date.now() });
    await new Promise((r) => setTimeout(r, SUMMARIES_DEBOUNCE_MS + 200));
    expect(H.events.filter((x) => x.type === 'summaries.changed')).toHaveLength(0);
  });
});

describe('worktrees and summaries', () => {
  it('creates a worktree session and reports running / awaiting / review / idle', async () => {
    H.extraEnv.FAKE_CLAUDE_SLOW_MS = '8000';

    const wt = await H.sm.create(H.project.id, { accountId: H.personal.id, title: 'Availability sync fix', worktree: { branch: 'session/availability-sync' } });
    expect(wt.worktree).toMatchObject({ branch: 'session/availability-sync', baseBranch: 'main', createdByApp: true });
    expect(wt.cwd).toBe(wt.worktree!.path);
    expect(wt.cwd.startsWith(`${H.settings.worktreesRoot}/`)).toBe(true);
    expect(fs.existsSync(path.join(wt.cwd, 'README.md'))).toBe(true);
    expect(wt.titleSource).toBe('user');

    // The review session edits src/app.ts (an uncommitted change in the shared project folder); a second session in the same folder
    // only talks: it sees the same git status but did not make the change, so it stays idle.
    setScenario(H.defaultProfile.dir, 'edit');
    const review = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(review.id, 'Change the app constant');
    expect(fs.readFileSync(path.join(H.repo, 'src', 'app.ts'), 'utf8')).toBe('export const app = 1; // edited\n');
    // The harness stubs the git watcher out (`watch: () => () => {}`), so nothing here drops summaries()' 15 s git-status cache the way
    // a real `git.changed` does (onGitChanged). The edit above happened after the cache was warmed, so the manager has to be told what
    // the renderer's watcher would have told it — otherwise this asserts on whether a timer happened to fire before or after the edit.
    H.sm.noteGitStatus(H.repo, await H.git.status(H.repo));

    setScenario(H.defaultProfile.dir, 'ok');
    const bystander = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(bystander.id, 'What does this project do?');

    setScenario(H.workProfile.dir, 'permission');
    const awaiting = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sm.send(awaiting.id, 'Write the output file');
    await H.waitFor(() => H.state(awaiting.id)?.pendingPermissions.length === 1, 'the permission request');

    setScenario(H.defaultProfile.dir, 'slow');
    const running = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(running.id, 'Take your time');
    await H.waitFor(() => H.state(running.id)?.phase === 'running', 'the slow turn');

    const summaries = await H.sm.summaries();
    const byId = new Map(summaries.map((s) => [s.conversation.id, s]));
    expect(byId.get(running.id)!.status).toBe('running');
    expect(byId.get(awaiting.id)).toMatchObject({ status: 'awaiting', accountId: H.work.id, activity: { kind: 'question', text: 'Claude wants to create fake-output.txt' } });
    expect(byId.get(review.id)).toMatchObject({ status: 'review', branch: 'main', activity: { kind: 'finished' } });
    expect(byId.get(review.id)!.changes).toMatchObject({ files: 1, additions: 1, deletions: 1 });
    expect(byId.get(bystander.id)).toMatchObject({ status: 'idle', activity: { kind: 'finished' }, changes: { files: 1 } });
    expect(byId.get(wt.id)).toMatchObject({ status: 'idle', branch: 'session/availability-sync', accountId: H.personal.id, changes: { files: 0 } });
    expect(summaries[0]!.conversation.updatedAt).toBeGreaterThanOrEqual(summaries[summaries.length - 1]!.conversation.updatedAt);
    await H.waitFor(() => H.events.some((e) => e.type === 'summaries.changed' && e.summaries.length === 5), 'summaries.changed');

    expect(H.activity.list().filter((e) => e.kind === 'session_created')).toHaveLength(5);
    expect(H.sm.terminalCommand(review.id)).toBe(`cd ${H.repo} && claude --resume ${H.store.latestSegment(review.id)!.claudeSessionId}`);
    expect(H.sm.terminalCommand(awaiting.id)).toBe(`cd ${H.repo} && CLAUDE_CONFIG_DIR=${H.work.configDir} claude --resume ${H.store.latestSegment(awaiting.id)!.claudeSessionId}`);
    expect(H.sm.terminalCommand(wt.id)).toBe(`cd ${wt.cwd} && claude`);

    await H.sm.stop(running.id);
    expect(H.state(running.id)!.phase).toBe('closed');
    await H.sm.removeWorktree(wt.id);
    expect(fs.existsSync(wt.cwd)).toBe(false);
    expect(H.store.getConversation(wt.id)!.cwd).toBe(H.repo);
    expect(H.store.getConversation(wt.id)!.worktree).toBeUndefined();
  });
});

describe('settings the CLI skipped (TF 5.6, 8.1)', () => {
  const warnings = (items: ChatItem[]) => ofKind(items, 'system_note').filter((n) => n.level === 'warn').map((n) => n.text);
  const NOTE = "Claude Code didn't load ~/.claude/settings.json: its `cleanupPeriodDays` setting isn't valid for this version of Claude Code, so none of that file's settings apply to this session.";

  it("a settings file get_settings reports as skipped is one warning in the transcript, once per file and key while MuxCode runs", async () => {
    fs.writeFileSync(path.join(H.defaultProfile.dir, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 'soon', model: 'haiku' }));
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => warnings(H.items(conv.id)).length > 0, 'the warning');
    expect(warnings(H.items(conv.id))).toEqual([NOTE]);
    // The skipped file's `model` did not apply either: the plan default runs.
    expect(H.state(conv.id)!.model).toBe('claude-opus-5-5');

    await H.sm.setEffort(conv.id, 'low');               // another get_settings on the same process
    await H.sm.stop(conv.id);
    await H.sendAndWait(conv.id, 'Again');              // a new process reads get_settings again
    expect(warnings(H.items(conv.id))).toEqual([NOTE]);
  });

  it('a settings file that loads adds nothing', async () => {
    fs.writeFileSync(path.join(H.defaultProfile.dir, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 30 }));
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.setEffort(conv.id, 'low');
    expect(warnings(H.items(conv.id))).toEqual([]);
  });
});

describe('start-up failures the CLI names (TF 5.15)', () => {
  it("the kill switch is said in plain words, not as the stderr's `claude update`, and nothing reaches the transcript", async () => {
    H.extraEnv.FAKE_CLAUDE_STARTUP_FAILURE = 'cli_version_too_old';
    H.binary.source = 'bundled';
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    const message = "MuxCode's built-in Claude Code (2.1.322) is too old: Anthropic now requires version 2.1.300 or newer. Update MuxCode to start sessions again.";
    await expect(H.sm.send(conv.id, 'Hello')).rejects.toThrow(message);
    expect(H.state(conv.id)).toMatchObject({ phase: 'error', lastError: message });
    expect(H.items(conv.id).filter((i) => i.kind !== 'user')).toEqual([]);   // the result is no turn: no note, no turn_result
    expect(H.store.getConversation(conv.id)!.segments).toEqual([]);
    // buildChildEnv asked for it; without the result the error would be the stderr's last lines ("… claude update …").
    expect(H.log()[0]!.leakedKeys).toEqual([]);
  });

  it("the kill switch on the system claude says to update that one, not MuxCode: updating MuxCode would leave it refused", async () => {
    H.extraEnv.FAKE_CLAUDE_STARTUP_FAILURE = 'cli_version_too_old';
    H.binary.source = 'system';
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    const message = `The Claude Code at ${H.binary.path} (2.1.322) is too old: Anthropic now requires version 2.1.300 or newer. Update it (\`claude update\` for a native install), or choose Bundled under Settings › Claude Code › Binary.`;
    await expect(H.sm.send(conv.id, 'Hello')).rejects.toThrow(message);
    expect(H.state(conv.id)).toMatchObject({ phase: 'error', lastError: message });
  });

  it('a bad proxy names its variable and never its value, which can hold a password', async () => {
    H.extraEnv.FAKE_CLAUDE_STARTUP_FAILURE = 'proxy_invalid';
    H.extraEnv.HTTPS_PROXY = 'http://alex:fakeProxyPass1@bad host:8080';
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await expect(H.sm.send(conv.id, 'Hello')).rejects.toThrow("Claude Code can't start: the proxy in HTTPS_PROXY isn't a valid URL.");
    expect(H.state(conv.id)!.lastError).not.toContain('fakeProxyPass1');
    expect(JSON.stringify(H.events)).not.toContain('fakeProxyPass1');
  });
});

describe('failures and dispose', () => {
  it('an unexpected exit is phase error with the stderr tail; a startup failure rejects send; dispose leaves no process or timer', async () => {
    const crashed = await H.sm.create(H.project.id, { accountId: H.personal.id });
    const s = await H.sendAndWait(crashed.id, 'Hello');
    process.kill(s.pid!, 'SIGKILL');
    const err = await H.waitFor(() => (H.state(crashed.id)?.phase === 'error' ? H.state(crashed.id) : undefined), 'phase error');
    expect(err.lastError).toMatch(/^Claude Code exited unexpectedly \(SIGKILL\)/);
    expect(err.pid).toBeUndefined();
    expect(H.sm.lock.holder(H.store.latestSegment(crashed.id)!.claudeSessionId)).toBeUndefined();
    await H.sendAndWait(crashed.id, 'Are you back?');                   // a send restarts it
    expect(H.state(crashed.id)!.lastError).toBeUndefined();

    H.extraEnv.FAKE_CLAUDE_EXIT_ON_START = '2';
    H.extraEnv.FAKE_CLAUDE_EXIT_MESSAGE = 'fake-claude: simulated startup failure';
    const broken = await H.sm.create(H.project.id, { accountId: H.work.id });
    await expect(H.sm.send(broken.id, 'Hello')).rejects.toThrow('fake-claude: simulated startup failure');
    expect(H.state(broken.id)).toMatchObject({ phase: 'error', lastError: 'fake-claude: simulated startup failure' });
    expect(H.store.getConversation(broken.id)!.segments).toEqual([]);
    delete H.extraEnv.FAKE_CLAUDE_EXIT_ON_START;
    delete H.extraEnv.FAKE_CLAUDE_EXIT_MESSAGE;

    setScenario(H.defaultProfile.dir, 'permission');
    const pending = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(pending.id, 'Write it');
    await H.waitFor(() => H.state(pending.id)?.pendingPermissions.length === 1, 'a pending permission');
    setScenario(H.defaultProfile.dir, 'slow');
    H.extraEnv.FAKE_CLAUDE_SLOW_MS = '20000';
    const slow = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(slow.id, 'Take your time');
    await H.waitFor(() => H.state(slow.id)?.phase === 'running', 'a running turn');
    const limited = await limitedFor(H);
    H.sm.scheduleResumeAtReset(limited);
    expect(H.state(limited)!.scheduledResumeAt).toBe(H.state(limited)!.limit!.resetsAt);

    const started = Date.now();
    await H.sm.dispose();
    expect(Date.now() - started).toBeLessThan(8000);
    const pids = H.log().map((l) => l.pid);
    expect(pids.length).toBeGreaterThanOrEqual(5);
    expect(pids.filter(alive)).toEqual([]);
    expect(H.sm.activeTimerCount()).toBe(0);
    for (const id of [crashed.id, pending.id, slow.id]) expect(H.state(id)!.phase).toBe('closed');
    expect(H.state(limited)!.phase).toBe('limited');
    await expect(H.sm.send(slow.id, 'After dispose')).rejects.toThrow(/shutting down/);
  });
});

describe('auth failure and scheduled resume', () => {
  it('authentication_failed: phase error, needs sign-in, segment ended with auth, auth-failed event; a later send reopens it', async () => {
    const failed: unknown[] = [];
    H.sm.on('auth-failed', (e) => failed.push(e));
    setScenario(H.workProfile.dir, 'auth_failed');
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    const state = await H.sendAndWait(conv.id, 'Hello', (s) => s.phase === 'error');
    expect(state.lastError).toBe('claude-work needs to sign in again');
    expect(H.store.latestSegment(conv.id)).toMatchObject({ endReason: 'auth' });
    expect(failed).toEqual([{ accountId: H.work.id, conversationId: conv.id, reason: 'revoked' }]);
    expect(H.events.some((e) => e.type === 'notice' && e.level === 'warn' && e.message.startsWith('claude-work needs to sign in again') && e.conversationId === conv.id)).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(H.state(conv.id)!.phase).toBe('error');                      // the idle frame after the result does not hide it

    setScenario(H.workProfile.dir, null);                               // signed in again
    const ok = await H.sendAndWait(conv.id, 'Hello again');
    expect(ok.phase).toBe('idle');
    expect(ok.lastError).toBeUndefined();
    const seg = H.store.latestSegment(conv.id)!;
    expect(seg.endReason).toBeUndefined();
    expect(seg.endedAt).toBeUndefined();
    expect(H.log()).toHaveLength(1);
  });

  it("auth-failed takes its reason from the CLI's text: revoked, expired, a plain failure, and a profile that is signed out", async () => {
    const failed: { reason: string }[] = [];
    H.sm.on('auth-failed', (e) => failed.push(e));
    setScenario(H.workProfile.dir, 'auth_failed');
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    for (const kind of ['expired', 'failed', 'revoked'] as const) {
      setAuthFailure(H.workProfile.dir, kind);
      await H.sendAndWait(conv.id, `Hello (${kind})`, (s) => s.phase === 'error');
      expect(failed.at(-1)).toMatchObject({ accountId: H.work.id, conversationId: conv.id, reason: kind });
    }
    // 2.1.318: the login's refresh chain ended ("this login reached its time limit…", TF 1.6) is an expired sign-in too.
    setAuthFailure(H.workProfile.dir, 'time_limit');
    await H.sendAndWait(conv.id, 'Hello (time limit)', (s) => s.phase === 'error');
    expect(failed.at(-1)).toMatchObject({ accountId: H.work.id, conversationId: conv.id, reason: 'expired' });
    setScenario(H.workProfile.dir, null);
    setAuthFailure(H.workProfile.dir, null);
    setLoggedOut(H.workProfile.dir, true);                              // "Not logged in · Please run /login"
    await H.sendAndWait(conv.id, 'Hello (signed out)', (s) => s.phase === 'error');
    expect(failed.map((e) => e.reason)).toEqual(['expired', 'failed', 'revoked', 'expired', 'failed']);
  });

  it("the time-limit note keeps the CLI's words but not its setup-token advice; the notice sends the owner to Accounts (TF 1.6)", async () => {
    const ends: unknown[] = [];
    H.sm.on('sign-in-ends', (e) => ends.push(e));
    setAuthFailure(H.workProfile.dir, 'time_limit');                    // the login 2.1.318 ended: every turn fails, no scenario needed
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Hello', (s) => s.phase === 'error');
    const notes = H.items(conv.id).filter((i): i is Extract<ChatItem, { kind: 'system_note' }> => i.kind === 'system_note' && i.level === 'error');
    expect(notes.map((n) => n.text)).toEqual(['Failed to authenticate: this login reached its time limit and cannot be renewed.']);
    expect(H.events.some((e) => e.type === 'notice' && e.message === 'claude-work needs to sign in again. Reconnect it in Accounts, or continue this session with another account.')).toBe(true);
    expect(H.events.some((e) => e.type === 'notice' && /setup-token|CLAUDE_CODE_OAUTH_TOKEN/.test(e.message))).toBe(false);
    // The CLI blanked the ended login, so the failed result carries no credential_expires_at: the account keeps the date it had.
    expect(ends).toEqual([]);
  });

  it("every result that dates the sign-in emits sign-in-ends for the session's account; one without a date says nothing (TF 1.6)", async () => {
    const ends: { accountId: string; conversationId: string; endsAt: number }[] = [];
    H.sm.on('sign-in-ends', (e) => ends.push(e));
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Hello');
    expect(ends).toEqual([{ accountId: H.work.id, conversationId: conv.id, endsAt: Date.parse('2099-06-15T12:00:00.000Z') }]);
    setLoginExpiresAt(H.workProfile.dir, '2027-01-05T08:00:00.000Z');
    await H.sendAndWait(conv.id, 'Hello again');
    expect(ends.at(-1)).toEqual({ accountId: H.work.id, conversationId: conv.id, endsAt: Date.UTC(2027, 0, 5, 8) });
    setLoginExpiresAt(H.workProfile.dir, 'none');                         // a login the CLI cannot date: no credential_expires_at
    await H.sendAndWait(conv.id, 'And again');
    expect(ends).toHaveLength(2);
    setLoginExpiresAt(H.workProfile.dir, null);
  });

  it("a lost sign-in: a new session says why it cannot start; the next turn the API answers on the account emits auth-ok, a local command's does not", async () => {
    const ok: unknown[] = [];
    H.sm.on('auth-ok', (e) => ok.push(e));
    H.sm.on('auth-failed', ({ accountId, reason }) => {
      // What AccountService then reads (§5.6): needs_signin with the reason, until a sign-in or an answered turn.
      const a = H.accounts.find((x) => x.id === accountId)!;
      a.status = 'needs_signin';
      a.signInLost = { reason, at: Date.now() };
    });
    setScenario(H.workProfile.dir, 'auth_failed');
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Hello', (s) => s.phase === 'error');
    expect(H.work.signInLost?.reason).toBe('revoked');

    const fresh = await H.sm.create(H.project.id, { accountId: H.work.id });
    await expect(H.sm.send(fresh.id, 'Start')).rejects.toThrow('claude-work needs to be connected again: its sign-in was revoked');
    expect((await H.sm.previewSwitch(conv.id, H.work.id)).warnings).toContain('claude-work needs to be connected again: its sign-in was revoked');

    // The failed session's process is still live: a local command runs without the API and proves nothing.
    setScenario(H.workProfile.dir, null);
    await H.sendAndWait(conv.id, '/context');
    expect(ok).toEqual([]);
    // The sign-in works again (re-signed in elsewhere, or the CLI recovered): the API answers, and the result says so once.
    await H.sendAndWait(conv.id, 'Hello again');
    expect(ok).toEqual([{ accountId: H.work.id, conversationId: conv.id }]);
    H.work.status = 'ready';
    delete H.work.signInLost;
    await H.sendAndWait(conv.id, 'And again');
    expect(ok).toHaveLength(1);                                         // nothing marked, nothing to clear
  });

  it('a reply that came before another session lost the sign-in does not clear the mark', async () => {
    const ok: unknown[] = [];
    H.sm.on('auth-ok', (e) => ok.push(e));
    H.sm.on('auth-failed', ({ accountId, reason }) => {
      H.accounts.find((x) => x.id === accountId)!.signInLost = { reason, at: Date.now() };
    });
    const turnResults = (id: string) => H.items(id).filter((i) => i.kind === 'turn_result').length;
    // On a marked account, a turn the API answered (its Write ask), then stopped, says the sign-in works.
    H.work.signInLost = { reason: 'expired', at: Date.now() };
    setScenario(H.workProfile.dir, 'permission');
    const b = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sm.send(b.id, 'Write the berth list');
    await H.waitFor(() => H.state(b.id)?.phase === 'requires_action', 'the Write ask');
    await H.sm.interrupt(b.id);
    await H.waitFor(() => ok.length === 1, 'auth-ok');
    expect(ok).toEqual([{ accountId: H.work.id, conversationId: b.id }]);

    // The same, but another session's turn fails in between: the reply came before the failure, so B's result proves nothing.
    await H.sm.send(b.id, 'Write it again');
    await H.waitFor(() => H.state(b.id)?.phase === 'requires_action', 'the second Write ask');
    setScenario(H.workProfile.dir, 'auth_failed');
    const a = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(a.id, 'Hello', (s) => s.phase === 'error');
    expect(H.work.signInLost?.reason).toBe('revoked');
    await H.sm.interrupt(b.id);
    await H.waitFor(() => turnResults(b.id) === 2 && H.state(b.id)?.phase === 'idle', 'the second stopped turn');
    expect(ok).toHaveLength(1);
  });

  it('a reply still streaming when another session lost the sign-in does not clear the mark; a request accepted after it does', async () => {
    const ok: unknown[] = [];
    H.sm.on('auth-ok', (e) => ok.push(e));
    H.sm.on('auth-failed', ({ accountId, reason }) => {
      H.accounts.find((x) => x.id === accountId)!.signInLost = { reason, at: Date.now() };
    });
    H.extraEnv.FAKE_CLAUDE_SLOW_MS = '5000';
    H.extraEnv.FAKE_CLAUDE_SLOW_TICK_MS = '100';
    setScenario(H.workProfile.dir, 'slow');
    const a = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sm.send(a.id, 'Write a long answer');
    // A's request was accepted before B's turn fails; its reply finishes streaming (its committed frame) after the failure.
    await H.waitFor(() => ofKind(H.items(a.id), 'assistant_text').some((t) => t.streaming), "A's streaming reply");
    setScenario(H.workProfile.dir, 'auth_failed');
    const b = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(b.id, 'Hello', (s) => s.phase === 'error');
    expect(H.work.signInLost?.reason).toBe('revoked');
    expect(H.state(a.id)?.phase).toBe('running');
    await H.waitFor(() => H.state(a.id)?.phase === 'idle', "A's reply to end", 15_000);
    expect(ok).toEqual([]);

    // A request accepted after the failure proves the sign-in again.
    setScenario(H.workProfile.dir, null);
    await H.sendAndWait(a.id, 'Hello again');
    expect(ok).toEqual([{ accountId: H.work.id, conversationId: a.id }]);
  });

  it("a limit that hit the turn's first request does not clear the mark (its only reply is <synthetic>)", async () => {
    const ok: unknown[] = [];
    H.sm.on('auth-ok', (e) => ok.push(e));
    H.work.signInLost = { reason: 'expired', at: Date.now() };
    setScenario(H.workProfile.dir, 'limit_on_first_turn');
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Hello', (s) => s.phase === 'limited');
    expect(ok).toEqual([]);
  });

  it('resumes a limited session on the same account after the reset', async () => {
    const id = await limitedFor(H);
    const limit = H.state(id)!.limit!;
    await H.sm.stop(id);
    expect(H.state(id)!.phase).toBe('limited');                         // stopping keeps the limit visible
    await expect(H.sm.send(id, 'Too early')).rejects.toThrow(/isn't available/);
    setScenario(H.workProfile.dir, null);

    H.sm.scheduleResumeAtReset(id);
    expect(H.state(id)!.scheduledResumeAt).toBe(limit.resetsAt);
    H.sm.cancelScheduledResume(id);
    expect(H.state(id)!.scheduledResumeAt).toBeUndefined();

    H.clock.offsetMs = limit.resetsAt! - Date.now() + 61_000;            // the reset has passed
    H.sm.scheduleResumeAtReset(id);
    await H.waitFor(() => texts(H.items(id), 'assistant_text').includes('Echo: Continue from where you left off.') && H.state(id)?.phase === 'idle', 'the resumed turn');
    const s = H.state(id)!;
    expect(s.limit).toBeUndefined();
    expect(s.scheduledResumeAt).toBeUndefined();
    const seg = H.store.latestSegment(id)!;
    expect(seg.endReason).toBeUndefined();
    expect(H.store.getConversation(id)!.segments).toHaveLength(1);
    expect(H.log()[1]!.argv[H.log()[1]!.argv.indexOf('--resume') + 1]).toBe(seg.claudeSessionId);
    expect(H.sm.activeTimerCount()).toBeLessThanOrEqual(1);              // at most the debounced summaries
  });

  it('an early reset a fresh reading saw ends the limit now: a scheduled resume runs at once (TF 4.5)', async () => {
    const id = await limitedFor(H);
    const limit = H.state(id)!.limit!;
    expect(limit.resetsAt).toBeGreaterThan(H.clock.offsetMs + Date.now());
    await H.sm.stop(id);
    setScenario(H.workProfile.dir, null);
    H.sm.scheduleResumeAtReset(id);
    H.sm.usageChanged(H.usage.getAll());                                 // the monitor still holds the block: nothing happens
    expect(H.state(id)).toMatchObject({ phase: 'limited', scheduledResumeAt: limit.resetsAt });

    // The owner spent a reset: a probe (here run elsewhere and handed in) reads every window well below 100 %. It is the usage endpoint's
    // reply (its `limits` rows), and it starts USAGE_SNAPSHOT_MAX_AGE_MS after the limit: a reading may be the CLI's saved copy of one about that old (TF 4.3).
    const win = { utilization: 2, resets_at: new Date(Date.now() + 7 * 86_400_000).toISOString() };
    H.clock.offsetMs += USAGE_SNAPSHOT_MAX_AGE_MS;
    H.usage.ingestProbeResult(H.work.id, { ok: true, durationMs: 1, usage: { subscription_type: 'team', rate_limits_available: true,
      rate_limits: { five_hour: win, seven_day: win, seven_day_overage_included: win, limits: [] } } });
    expect(H.usage.getAll().find((s) => s.accountId === H.work.id)!.block).toBeUndefined();
    H.sm.usageChanged(H.usage.getAll());
    await H.waitFor(() => texts(H.items(id), 'assistant_text').includes('Echo: Continue from where you left off.') && H.state(id)?.phase === 'idle', 'the resumed turn');
    expect(H.state(id)!.limit).toBeUndefined();
    expect(H.state(id)!.scheduledResumeAt).toBeUndefined();
  });

  it('an early reset clears a limited session without a scheduled resume, and leaves one the monitor still blocks', async () => {
    const id = await limitedFor(H);
    await H.sm.stop(id);
    const spawns = H.log().length;
    H.sm.usageChanged(H.usage.getAll());                                 // the monitor holds the block
    expect(H.state(id)!.phase).toBe('limited');
    const win = { utilization: 2, resets_at: new Date(Date.now() + 7 * 86_400_000).toISOString() };
    H.clock.offsetMs += USAGE_SNAPSHOT_MAX_AGE_MS;                       // the endpoint's reply, that long after the limit (TF 4.3)
    H.usage.ingestProbeResult(H.work.id, { ok: true, durationMs: 1, usage: { subscription_type: 'team', rate_limits_available: true,
      rate_limits: { five_hour: win, seven_day: win, limits: [] } } });
    H.sm.usageChanged(H.usage.getAll());
    expect(H.state(id)!.limit).toBeUndefined();
    expect(H.state(id)!.phase).toBe('closed');
    expect(H.log()).toHaveLength(spawns);                                 // nothing was started or sent
  });

  it('a Fable limit stays, scheduled resume and all, while an Opus block on the same account is the one the monitor exposes', async () => {
    H.extraEnv.FAKE_CLAUDE_LIMIT_TYPE = 'seven_day_overage_included';
    setScenario(H.workProfile.dir, 'limit_on_first_turn');
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id, model: 'fable' });
    expect((await H.sendAndWait(conv.id, 'Hit the Fable limit')).phase).toBe('limited');
    const id = conv.id;
    await H.sm.stop(id);
    const now = H.clock.offsetMs + Date.now();
    // The Fable block, with a known reset, and an Opus block with a later one: getAll exposes the Opus block only.
    H.usage.ingestBlock({ accountId: H.work.id, kind: 'seven_day_overage_included', scope: 'model', resetsAt: now + 2 * 86_400_000, observedAt: now });
    H.usage.ingestBlock({ accountId: H.work.id, kind: 'seven_day_opus', scope: 'model', resetsAt: now + 3 * 86_400_000, observedAt: now });
    expect(H.usage.getAll().find((s) => s.accountId === H.work.id)!.block).toMatchObject({ kind: 'seven_day_opus' });
    H.sm.scheduleResumeAtReset(id);
    const scheduled = H.state(id)!.scheduledResumeAt;
    expect(scheduled).toBeGreaterThan(now);
    const spawns = H.log().length;
    H.sm.usageChanged(H.usage.getAll());
    H.sm.usageChanged(H.usage.getAll());
    expect(H.state(id)).toMatchObject({ phase: 'limited', scheduledResumeAt: scheduled });
    expect(H.state(id)!.limit).toBeDefined();
    expect(H.log()).toHaveLength(spawns);                                 // no 'Continue from where you left off.' into a rejection
  });
});

/** A conversation limited on the work profile (for a scheduled resume timer). */
async function limitedFor(h: Harness): Promise<string> {
  setScenario(h.workProfile.dir, 'limit_on_first_turn');
  const conv = await h.sm.create(h.project.id, { accountId: h.work.id });
  const s = await h.sendAndWait(conv.id, 'Hit the limit');
  expect(s.phase).toBe('limited');
  return conv.id;
}
