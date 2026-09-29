// Adversarial SessionManager tests (review of ARCHITECTURE §0 rules 5–7, §5.8, §5.16; TF 3.2–3.5, 4.2, 4.5, 5.4–5.6).
// Real frames come from the fake CLI; exact sequences the fake cannot produce come from scripted-claude.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { projectSlug, readJsonl, setScenario, writeLiveSession } from '../../fixtures/home.mjs';
import { alive, makeHarness, type Harness } from './harness';

const SCRIPTED_BIN = path.join(__dirname, 'scripted-claude.mjs');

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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- scripted frames ----
type Step = { frame: object } | { stderr: string } | { waitMs: number } | { exit: number };
const MODEL = 'claude-opus-4-5';
const stateFrame = (state: string): Step => ({ frame: { type: 'system', subtype: 'session_state_changed', state, session_id: '$SID' } });
const initFrame = (o: object = {}): Step => ({ frame: { type: 'system', subtype: 'init', session_id: '$SID', model: MODEL, permissionMode: 'default', mcp_servers: [], ...o } });
const textFrame = (text: string): Step => ({ frame: { type: 'assistant', message: { id: '$UUID', role: 'assistant', model: MODEL, content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: '$SID', uuid: '$UUID' } });
const errorFrame = (text: string, error = 'rate_limit'): Step => ({ frame: { type: 'assistant', error, message: { id: '$UUID', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: '$SID', uuid: '$UUID' } });
const resultFrame = (o: object = {}): Step => ({ frame: { type: 'result', subtype: 'success', is_error: false, result: 'Done.', session_id: '$SID', usage: { input_tokens: 3, output_tokens: 2 }, ...o } });
const rateLimit = (info: object): Step => ({ frame: { type: 'rate_limit_event', rate_limit_info: info, uuid: '$UUID', session_id: '$SID' } });
const okTurn = (text = 'Done.'): Step[] => [stateFrame('running'), initFrame(), textFrame(text), resultFrame({ result: text }), stateFrame('idle')];

function script(turns: Step[][]): void {
  const file = H.h.path('scripted-turns.json');
  fs.writeFileSync(file, JSON.stringify(turns));
  H.extraEnv.SCRIPT_TURNS = file;
  H.binary.path = SCRIPTED_BIN;
}

async function settled(id: string, results: number): Promise<void> {
  await H.waitFor(() => {
    const s = H.state(id);
    return ofKind(H.items(id), 'turn_result').length >= results && s && ['idle', 'limited', 'error', 'closed'].includes(s.phase);
  }, `${results} turn result(s)`);
}

describe('limit classification in a live session (TF 4.2, 4.5)', () => {
  it("an 'API Error:' 429 is not a usage limit", async () => {
    const text = 'API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited';
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    script([
      [stateFrame('running'), initFrame(), rateLimit({ status: 'allowed', rateLimitType: 'five_hour', resetsAt, isUsingOverage: false }), errorFrame(text),
        resultFrame({ is_error: true, api_error_status: 429, result: text }), stateFrame('idle')],
      okTurn('Back again.'),
    ]);
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sm.send(conv.id, 'Hello');
    await settled(conv.id, 1);
    expect(H.state(conv.id)!.phase).toBe('idle');
    expect(H.state(conv.id)!.limit).toBeUndefined();
    expect(ofKind(H.items(conv.id), 'limit')).toEqual([]);
    expect(H.store.latestSegment(conv.id)!.endReason).toBeUndefined();
    expect(H.activity.list().some((e) => e.kind === 'limit_hit')).toBe(false);
    expect(H.notifications.filter((n) => n.kind === 'alert')).toEqual([]);   // not a limit: nothing to alert about (§5.8b)
    await H.sm.send(conv.id, 'Try again');
    await settled(conv.id, 2);
    expect(texts(H.items(conv.id), 'assistant_text')).toContain('Back again.');
    expect(H.log()).toHaveLength(1);
  });

  it('a rejected event while extra usage serves requests (isUsingOverage) is not a limit', async () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    script([[stateFrame('running'), initFrame(),
      rateLimit({ status: 'rejected', rateLimitType: 'five_hour', resetsAt, overageStatus: 'allowed', isUsingOverage: true }),
      textFrame('Served from extra usage.'), resultFrame(), stateFrame('idle')]]);
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sm.send(conv.id, 'Hello');
    await settled(conv.id, 1);
    expect(H.state(conv.id)!.phase).toBe('idle');
    expect(H.state(conv.id)!.limit).toBeUndefined();
    expect(ofKind(H.items(conv.id), 'limit')).toEqual([]);
    expect(H.store.latestSegment(conv.id)!.endReason).toBeUndefined();
    expect(H.usage.getAll().find((s) => s.accountId === H.work.id)?.block).toBeUndefined();
    await H.sm.send(conv.id, 'Again');
    await settled(conv.id, 2);
  });

  it('a model-scoped limit blocks only sessions on that model (TF 4.5 scope)', async () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 3 * 86400;
    const text = "You've hit your Opus limit · resets Sep 18 at 9pm (UTC)";
    script([
      [stateFrame('running'), initFrame(), rateLimit({ status: 'rejected', rateLimitType: 'seven_day_opus', resetsAt, isUsingOverage: false }),
        errorFrame(text), resultFrame({ is_error: true, api_error_status: 429, result: text }), stateFrame('idle')],
      okTurn('Sonnet here.'),
    ]);
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sm.send(conv.id, 'Hello');
    await settled(conv.id, 1);
    expect(H.state(conv.id)).toMatchObject({ phase: 'limited', limit: { kind: 'seven_day_opus', scope: 'model' } });
    expect(H.store.latestSegment(conv.id)!.endReason).toBe('limit_model');
    await expect(H.sm.send(conv.id, 'Still opus')).rejects.toThrow(/isn't available/);
    await H.sm.setModel(conv.id, 'sonnet');
    await H.sm.send(conv.id, 'On sonnet now');
    await settled(conv.id, 2);
    expect(texts(H.items(conv.id), 'assistant_text')).toContain('Sonnet here.');
    expect(H.store.latestSegment(conv.id)!.endReason).toBeUndefined();
  });

  it('dedupes a repeated limit (kind + resetsAt) within a segment: one item, one activity entry, one notification', async () => {
    setScenario(H.workProfile.dir, 'limit_on_first_turn');
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    const first = await H.sendAndWait(conv.id, 'Hit the limit');
    expect(first.phase).toBe('limited');
    H.clock.offsetMs = first.limit!.resetsAt! - Date.now() + 61_000;     // the reset passed: sending is allowed again
    const second = await H.sendAndWait(conv.id, 'Hit it again', (s) => s.phase === 'limited');
    expect(second.limit).toMatchObject({ kind: 'five_hour', resetsAt: first.limit!.resetsAt });
    expect(ofKind(H.items(conv.id), 'limit')).toHaveLength(1);
    expect(H.activity.list().filter((e) => e.kind === 'limit_hit')).toHaveLength(1);
    expect(H.notifications).toHaveLength(1);
    expect(H.store.latestSegment(conv.id)!.endReason).toBe('limit_5h');
  });
});

describe('retracted output (TF 5.3 refusal fallback)', () => {
  it('evicts the refused leg from the items and the renderer (removedIds) before the fallback answer arrives', async () => {
    const R = { text: '00000000-0000-4000-8000-0000000000a1', tool: '00000000-0000-4000-8000-0000000000a2', result: '00000000-0000-4000-8000-0000000000a3' };
    const assistantBlock = (id: string, uuid: string, block: object, extra: object = {}): Step =>
      ({ frame: { type: 'assistant', message: { id, role: 'assistant', model: MODEL, content: [block] }, parent_tool_use_id: null, session_id: '$SID', uuid, ...extra } });
    script([[
      stateFrame('running'), initFrame(),
      assistantBlock('msg_refused', R.text, { type: 'text', text: 'Let me start on that.' }),
      assistantBlock('msg_refused', R.tool, { type: 'tool_use', id: 'toolu_refused', name: 'Bash', input: { command: 'ls' } }),
      { frame: { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_refused', content: 'cancelled', is_error: true }] }, parent_tool_use_id: null, session_id: '$SID', uuid: R.result } },
      { frame: { type: 'system', subtype: 'model_refusal_fallback', trigger: 'refusal', direction: 'retry', scope: 'session', original_model: MODEL,
        fallback_model: 'claude-sonnet-4-5', request_id: null, retracted_message_uuids: [R.text, R.tool, R.result], content: 'Retrying with Sonnet.', uuid: '$UUID', session_id: '$SID' } },
      assistantBlock('msg_retry', '$UUID', { type: 'text', text: 'Here is the summary instead.' }, { supersedes: [R.text] }),
      resultFrame(), stateFrame('idle'),
    ]]);
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Help me with this');
    await settled(conv.id, 1);

    const shown = H.items(conv.id);
    expect(shown.map((i) => i.kind)).toEqual(['user', 'system_note', 'assistant_text', 'turn_result']);
    expect(texts(shown, 'assistant_text')).toEqual(['Here is the summary instead.']);
    expect(ofKind(shown, 'system_note')[0]).toMatchObject({ level: 'info', text: 'Retrying with Sonnet.' });
    const removals = H.events.flatMap((e) => (e.type === 'session.items' && e.conversationId === conv.id ? e.removedIds ?? [] : []));
    expect(removals.sort()).toEqual(['msg_refused:0', 'msg_refused:1']);
    // the manager's own items agree (a reopen while the process runs returns them as they are)
    const opened = await H.sm.open(conv.id);
    expect(opened.items.map((i) => i.id)).toEqual(shown.map((i) => i.id));
  });
});

describe('control protocol edges (TF 5.5, 5.6)', () => {
  it('control_cancel_request withdraws a pending permission request', async () => {
    const ask = { frame: { type: 'control_request', request_id: 'perm-1', request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: '/tmp/x' }, tool_use_id: 'toolu_1' } } };
    script([[stateFrame('running'), initFrame(), stateFrame('requires_action'), ask, { waitMs: 400 },
      { frame: { type: 'control_cancel_request', request_id: 'perm-1' } }, stateFrame('running'), { waitMs: 100 }, textFrame('Never mind.'), resultFrame(), stateFrame('idle')]]);
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Write it');
    await H.waitFor(() => H.state(conv.id)?.pendingPermissions.length === 1, 'the permission request');
    expect(H.state(conv.id)!.phase).toBe('requires_action');
    await H.waitFor(() => H.state(conv.id)?.pendingPermissions.length === 0, 'the cancel');
    expect(H.state(conv.id)!.phase).toBe('running');
    await settled(conv.id, 1);
    await expect(H.sm.respondPermission(conv.id, 'perm-1', { behavior: 'allow' })).rejects.toThrow(/No pending permission/);
  });

  it('the previous turn\'s trailing idle, crossing the next prompt in the pipes, does not end the new turn or ring "finished" early (TF 5.4)', async () => {
    // Turn 1's idle comes 300 ms after its result: MuxCode writes the next prompt at the result (a queued message, a quick owner), so
    // that idle reaches it while turn 2 already runs. Turn 2's text comes after that idle in the stream, and its result 1.5 s later.
    script([
      [stateFrame('running'), initFrame(), textFrame('First.'), resultFrame({ result: 'First.' }), { waitMs: 300 }, stateFrame('idle')],
      [stateFrame('running'), textFrame('Second.'), { waitMs: 1_500 }, resultFrame({ result: 'Second.' }), stateFrame('idle')],
    ]);
    const turnPings = () => H.notifications.filter((n) => n.kind === 'turn');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'One');
    await H.waitFor(() => ofKind(H.items(conv.id), 'turn_result').length === 1, 'the first result');
    expect(turnPings()).toHaveLength(1);
    await H.sm.send(conv.id, 'Two');
    await H.waitFor(() => texts(H.items(conv.id), 'assistant_text').includes('Second.'), 'the second turn\'s text (after the stale idle)');
    expect(H.state(conv.id)!.phase).toBe('running');
    expect(turnPings()).toHaveLength(1);                               // not yet: turn 2 is still running
    await settled(conv.id, 2);
    expect(turnPings()).toHaveLength(2);                               // and it rings when turn 2 really ends
  });

  it('a re-sent can_use_tool (same request id) keeps the stamp of its first arrival (Mission Control\'s "waiting", oldest first)', async () => {
    const ask = (command: string) => ({ frame: { type: 'control_request', request_id: 'perm-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command }, tool_use_id: 'toolu_1' } } });
    script([[stateFrame('running'), initFrame(), ask('ls'), { waitMs: 400 }, ask('ls -la'), { waitMs: 400 },
      { frame: { type: 'control_cancel_request', request_id: 'perm-1' } }, stateFrame('running'), textFrame('Never mind.'), resultFrame(), stateFrame('idle')]]);
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    const before = Date.now() + H.clock.offsetMs;
    await H.sm.send(conv.id, 'List files');
    const first = await H.waitFor(() => H.state(conv.id)?.pendingPermissions.find((p) => (p.input as { command?: string }).command === 'ls'), 'the request');
    expect(first.createdAt!).toBeGreaterThanOrEqual(before);
    const again = await H.waitFor(() => H.state(conv.id)?.pendingPermissions.find((p) => (p.input as { command?: string }).command === 'ls -la'), 'the re-sent request');
    expect(H.state(conv.id)!.pendingPermissions).toHaveLength(1);
    expect(again.createdAt).toBe(first.createdAt);
    await settled(conv.id, 1);
  });

  it('an unexpected exit clears pending permissions, releases the lock and markActive, and redacts secrets in the stderr tail', async () => {
    const secretEnv = 'ghp_fakeSecretValue0123456789';
    H.extraEnv.GITHUB_TOKEN = secretEnv;
    const ask = { frame: { type: 'control_request', request_id: 'perm-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'toolu_1' } } };
    script([[stateFrame('running'), initFrame(), ask, { waitMs: 300 },
      { stderr: `fatal: request failed with token sk-ant-oat01-FakeTokenValue_0123456789abcdef\nAuthorization: Bearer fake.bearer.value\nenv GITHUB_TOKEN=${secretEnv}\ncrashed\n` },
      { waitMs: 200 }, { exit: 1 }]]);
    const active = vi.spyOn(H.usage, 'markActive');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'List files');
    await H.waitFor(() => H.state(conv.id)?.pendingPermissions.length === 1, 'the permission request');
    const s = await H.waitFor(() => (H.state(conv.id)?.phase === 'error' ? H.state(conv.id) : undefined), 'phase error');
    expect(s.pendingPermissions).toEqual([]);
    expect(s.pid).toBeUndefined();
    expect(s.lastError).toMatch(/^Claude Code exited unexpectedly \(code 1\)/);
    expect(s.lastError).toContain('crashed');
    for (const secret of ['sk-ant-oat01-FakeTokenValue_0123456789abcdef', 'fake.bearer.value', secretEnv]) expect(s.lastError).not.toContain(secret);
    expect(H.sm.lock.holder(H.store.latestSegment(conv.id)!.claudeSessionId)).toBeUndefined();
    expect(active.mock.calls).toEqual([[H.personal.id, true], [H.personal.id, false]]);
  });

  it('follows a system/init session id that differs from the requested one (TF 3.5 step 5)', async () => {
    script([[stateFrame('running'), initFrame({ session_id: '00000000-0000-4000-8000-00000000abcd' }), textFrame('Hi.'), resultFrame(), stateFrame('idle')]]);
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Hello');
    await settled(conv.id, 1);
    const seg = H.store.latestSegment(conv.id)!;
    expect(seg.claudeSessionId).toBe('00000000-0000-4000-8000-00000000abcd');
    expect(path.basename(seg.transcriptPath)).toBe('00000000-0000-4000-8000-00000000abcd.jsonl');
    expect(H.sm.lock.holder(seg.claudeSessionId)).toBe(`chat:${conv.id}`);
    expect(H.sm.lock.holder(argAfter(H.log()[0]!.argv, '--session-id')!)).toBeUndefined();
    expect(H.events.some((e) => e.type === 'notice' && e.level === 'warn' && /started session/.test(e.message) && e.conversationId === conv.id)).toBe(true);
  });

  it('a mode the CLI declines at launch (bypass, auto) is followed, and the notice names the session it is about (§5.10)', async () => {
    H.settings.allowBypassPermissions = true;
    const declined = [stateFrame('running'), initFrame({ permissionMode: 'default' }), textFrame('Hi.'), resultFrame(), stateFrame('idle')];
    script([declined]);
    const bypass = await H.sm.create(H.project.id, { accountId: H.personal.id, permissionMode: 'bypassPermissions' });
    await H.sm.send(bypass.id, 'Hello');
    await settled(bypass.id, 1);
    expect(H.store.getConversation(bypass.id)!.permissionMode).toBe('default');
    expect(H.events.some((e) => e.type === 'notice' && /declined at launch/.test(e.message) && e.conversationId === bypass.id)).toBe(true);

    const auto = await H.sm.create(H.project.id, { accountId: H.personal.id, permissionMode: 'auto' });
    await H.sm.send(auto.id, 'Hello');
    await settled(auto.id, 1);
    expect(H.store.getConversation(auto.id)!.permissionMode).toBe('default');
    expect(H.events.some((e) => e.type === 'notice' && /Auto mode isn't available/.test(e.message) && e.conversationId === auto.id)).toBe(true);
  });
});

describe('transcript paths (TF 3.1, 3.2)', () => {
  it('a symlinked cwd writes and resumes under slug(realpath cwd)', async () => {
    const link = H.h.path('harbor-link');
    fs.symlinkSync(H.repo, link);
    const conv = H.store.createConversation({ projectId: H.project.id, cwd: link, permissionMode: 'default', origin: 'app', initialAccountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    const seg = H.store.latestSegment(conv.id)!;
    expect(seg.transcriptPath).toBe(path.join(H.home, '.claude', 'projects', projectSlug(fs.realpathSync(link)), `${seg.claudeSessionId}.jsonl`));
    expect(fs.existsSync(seg.transcriptPath)).toBe(true);
    await H.sm.stop(conv.id);
    await H.sendAndWait(conv.id, 'What was the codeword?');
    expect(argAfter(H.log()[1]!.argv, '--resume')).toBe(seg.claudeSessionId);   // found by id: same slug the CLI used
    expect(texts(H.items(conv.id), 'assistant_text')).toContain('The codeword is PAPAYA-42.');
  });

  it('memory_paths.auto (git-root slug) never moves the transcript path of a session started in a subfolder; a crash keeps it forkable', async () => {
    const sub = path.join(H.repo, 'src');
    H.extraEnv.SCRIPT_MEMORY_ROOT = H.repo;
    script([[stateFrame('running'), initFrame({ memory_paths: { auto: '$ROOT_SLUG_MEMORY' } }), { waitMs: 200 }, { exit: 1 }]]);
    const conv = H.store.createConversation({ projectId: H.project.id, cwd: sub, permissionMode: 'default', origin: 'app', initialAccountId: H.personal.id });
    await H.sm.send(conv.id, 'Hello from src');
    await H.waitFor(() => H.state(conv.id)?.phase === 'error', 'the crash');
    const seg = H.store.latestSegment(conv.id)!;
    const expected = path.join(H.home, '.claude', 'projects', projectSlug(sub), `${seg.claudeSessionId}.jsonl`);
    expect(fs.existsSync(expected)).toBe(true);
    expect(seg.transcriptPath).toBe(expected);

    script([okTurn('Forked.')]);                                        // a new process starts at turn 0 again
    await H.sm.continueOn(conv.id, H.work.id, { mode: 'full_history', acknowledgeCrossOrg: true, message: 'Carry on' });
    const fork = H.log()[1]!;
    expect(argAfter(fork.argv, '--resume')).toBe(expected);
    expect(fork.argv).toContain('--fork-session');
    expect(H.store.latestSegment(conv.id)!.handoffMode).toBe('full_history');
    await settled(conv.id, 1);
  });

  it('full_history finds a source transcript that is not at its recorded path instead of silently starting clean', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    await H.sm.stop(conv.id);
    const seg = H.store.latestSegment(conv.id)!;
    const moved = path.join(H.workProfile.dir, 'projects', '-elsewhere', path.basename(seg.transcriptPath));
    fs.mkdirSync(path.dirname(moved), { recursive: true });
    fs.renameSync(seg.transcriptPath, moved);
    await H.restart();
    await H.sm.continueOn(conv.id, H.personal.id, { mode: 'full_history', acknowledgeCrossOrg: true, message: 'What was the codeword?' });
    await H.waitFor(() => texts(H.items(conv.id), 'assistant_text').includes('The codeword is PAPAYA-42.'), 'the recalled codeword');
    expect(argAfter(H.log()[1]!.argv, '--resume')).toBe(moved);
    expect(H.store.latestSegment(conv.id)!.handoffMode).toBe('full_history');
  });
});

describe('continueOn hard rules', () => {
  it('personal -> Team runs in the Team profile env; a later resume of the summary segment stays there (--resume, no --session-id)', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    const source = H.store.latestSegment(conv.id)!;
    const sha = H.sha(source.transcriptPath);
    await expect(H.sm.continueOn(conv.id, H.work.id, { mode: 'summary' })).rejects.toThrow(/Acme Ltd/);
    expect(H.log()).toHaveLength(1);

    await H.sm.continueOn(conv.id, H.work.id, { mode: 'summary', acknowledgeCrossOrg: true });
    await settled(conv.id, 2);
    const line = H.log()[1]!;
    const seg = H.store.latestSegment(conv.id)!;
    expect(line.CLAUDE_CONFIG_DIR).toBe(H.work.configDir);
    expect(line.leakedKeys).toEqual([]);
    expect(line.argv).not.toContain('--resume');
    expect(line.argv).not.toContain('--fork-session');
    expect(argAfter(line.argv, '--session-id')).toBe(seg.claudeSessionId);
    expect(argAfter(line.argv, '--permission-mode')).toBe('default');
    expect(seg.transcriptPath.startsWith(path.join(H.workProfile.dir, 'projects') + path.sep)).toBe(true);
    expect(fs.existsSync(seg.transcriptPath)).toBe(true);
    expect(H.sha(source.transcriptPath)).toBe(sha);

    await H.sm.stop(conv.id);
    await H.sendAndWait(conv.id, 'Next step');
    const resumed = H.log()[2]!;
    expect(resumed.CLAUDE_CONFIG_DIR).toBe(H.work.configDir);
    expect(argAfter(resumed.argv, '--resume')).toBe(seg.claudeSessionId);
    expect(resumed.argv).not.toContain('--session-id');
    expect(resumed.argv).not.toContain('--fork-session');
    expect(argAfter(resumed.argv, '--model')).toBe('claude-sonnet-4-6');
  });

  it('live holders of the source session block every mode after the source stopped (TF 3.5 step 3.4)', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Hello');
    const sid = H.store.latestSegment(conv.id)!.claudeSessionId;
    const file = writeLiveSession(H.workProfile.dir, { sessionId: sid, cwd: H.repo, pid: process.pid });
    await expect(H.sm.continueOn(conv.id, H.personal.id, { mode: 'clean', acknowledgeCrossOrg: true }))
      .rejects.toThrow(`This session is open in another Claude Code process (pid ${process.pid})`);
    fs.rmSync(file);
    expect(H.log()).toHaveLength(1);
    expect(H.store.getConversation(conv.id)!.segments).toHaveLength(1);
    expect(H.state(conv.id)).toMatchObject({ phase: 'closed', lastError: expect.stringContaining('open in another Claude Code process') });

    expect(H.sm.lock.acquire(sid, 'terminal:t1')).toBe(true);
    await expect(H.sm.continueOn(conv.id, H.personal.id, { mode: 'full_history', acknowledgeCrossOrg: true })).rejects.toThrow(/open in a terminal/);
    H.sm.lock.release(sid, 'terminal:t1');
    expect(H.log()).toHaveLength(1);

    await H.sm.continueOn(conv.id, H.personal.id, { mode: 'full_history', acknowledgeCrossOrg: true });
    await settled(conv.id, 2);
    expect(H.store.getConversation(conv.id)!.segments).toHaveLength(2);
  });

  it('malformed renderer input (package items, message type) never throws after the source was stopped', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Hello');
    const pkg = { sections: { project: 'Harbor app', objective: 'Ship it', decisions: '- keep tabs', next: 'Write tests' }, items: [null, 5], wordCount: 1 };
    await H.sm.continueOn(conv.id, H.personal.id, { mode: 'summary', acknowledgeCrossOrg: true, package: pkg as never, message: 42 as never });
    await settled(conv.id, 2);
    const first = ofKind(H.items(conv.id), 'user').find((u) => u.handoffSummary)!;
    expect(first.text).toContain('PROJECT\nHarbor app\n\nOBJECTIVE\nShip it\n\nDECISIONS\n- keep tabs\n\nNEXT\nWrite tests');
    expect(first.text).not.toContain('42');
  });

  it('a scheduled resume is cancelled by continueOn (no stray "Continue" on the new account) and by stop', async () => {
    setScenario(H.workProfile.dir, 'limit_on_first_turn');
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    const limit = H.state(conv.id)!.limit!;
    setScenario(H.workProfile.dir, null);

    H.sm.scheduleResumeAtReset(conv.id);
    expect(H.state(conv.id)!.scheduledResumeAt).toBe(limit.resetsAt);
    await H.sm.stop(conv.id);
    expect(H.state(conv.id)!.scheduledResumeAt).toBeUndefined();

    H.clock.offsetMs = limit.resetsAt! + 60_000 - Date.now() - 1500;   // the resume timer would fire 1.5 s from now
    H.sm.scheduleResumeAtReset(conv.id);
    await H.sm.continueOn(conv.id, H.personal.id, { mode: 'full_history', acknowledgeCrossOrg: true, message: 'What was the codeword?' });
    expect(H.state(conv.id)!.scheduledResumeAt).toBeUndefined();
    await sleep(2500);
    await settled(conv.id, 2);
    expect(texts(H.items(conv.id).filter((i) => i.segmentIndex === 1), 'user')).toEqual(['What was the codeword?']);
    expect(H.events.some((e) => e.type === 'notice' && /resume/i.test(e.message))).toBe(false);
    expect(H.log()).toHaveLength(2);
  });

  it('interrupts a running source turn and waits for it before closing the source (TF 3.5 step 3.1)', async () => {
    H.extraEnv.FAKE_CLAUDE_SLOW_MS = '20000';
    setScenario(H.workProfile.dir, 'slow');
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sm.send(conv.id, 'Take your time');
    await H.waitFor(() => H.state(conv.id)?.phase === 'running', 'the slow turn');
    const source = H.store.latestSegment(conv.id)!;
    const interrupts = vi.spyOn((await import('../../../src/main/claude/ClaudeProcess')).ClaudeProcess.prototype, 'request');
    const started = Date.now();
    await H.sm.continueOn(conv.id, H.personal.id, { mode: 'clean', acknowledgeCrossOrg: true, message: 'Start over here' });
    expect(Date.now() - started).toBeLessThan(4000);                      // no SIGTERM after the 5 s stop wait
    expect(interrupts.mock.calls.some((c) => c[0] === 'interrupt')).toBe(true);
    expect(ofKind(H.items(conv.id), 'turn_result').filter((t) => t.segmentIndex === 0 && t.isError)).toHaveLength(1);
    expect(readJsonl(source.transcriptPath).some((r) => JSON.stringify(r.message?.content ?? '').includes('[Request interrupted by user]'))).toBe(true);
    await settled(conv.id, 2);
  });

  it('a target that fails to start leaves the conversation on its source segment (a limited session stays limited)', async () => {
    setScenario(H.workProfile.dir, 'limit_on_first_turn');
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Hit the limit');
    setScenario(H.workProfile.dir, null);
    H.extraEnv.FAKE_CLAUDE_EXIT_ON_START = '1';
    H.extraEnv.FAKE_CLAUDE_EXIT_MESSAGE = 'fake-claude: target refused to start';
    await expect(H.sm.continueOn(conv.id, H.personal.id, { mode: 'full_history', acknowledgeCrossOrg: true })).rejects.toThrow('fake-claude: target refused to start');
    expect(H.state(conv.id)).toMatchObject({ phase: 'limited', lastError: 'fake-claude: target refused to start' });
    expect(H.store.getConversation(conv.id)!.segments.map((s) => s.endReason)).toEqual(['limit_5h']);
    expect(H.log()).toHaveLength(2);
    expect(H.sm.lock.holder(argAfter(H.log()[1]!.argv, '--session-id')!)).toBeUndefined();
    expect(ofKind(H.items(conv.id), 'account_switch')).toEqual([]);
    expect(H.activity.list().some((e) => e.kind === 'account_switched')).toBe(false);

    delete H.extraEnv.FAKE_CLAUDE_EXIT_ON_START;
    delete H.extraEnv.FAKE_CLAUDE_EXIT_MESSAGE;
    await H.sm.continueOn(conv.id, H.personal.id, { mode: 'full_history', acknowledgeCrossOrg: true });
    await settled(conv.id, 2);
    expect(H.store.getConversation(conv.id)!.segments).toHaveLength(2);
  });

  it('releaseForTerminal refuses while a switch is in flight; stop cancels the switch cleanly', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Hello');
    H.extraEnv.FAKE_CLAUDE_HANG = 'initialize';
    const switching = H.sm.continueOn(conv.id, H.personal.id, { mode: 'clean', acknowledgeCrossOrg: true });
    switching.catch(() => undefined);
    await H.waitFor(() => H.log().length === 2 && H.state(conv.id)?.phase === 'switching', 'the target spawn');
    await expect(H.sm.releaseForTerminal(conv.id)).rejects.toThrow(/switching/);
    expect(() => H.sm.scheduleResumeAtReset(conv.id)).toThrow(/switching/);
    await H.sm.stop(conv.id);
    await expect(switching).rejects.toThrow();
    expect(H.state(conv.id)!.phase).toBe('closed');
    expect(H.store.getConversation(conv.id)!.segments).toHaveLength(1);
    for (const sid of [H.store.latestSegment(conv.id)!.claudeSessionId, argAfter(H.log()[1]!.argv, '--session-id')!]) {
      expect(H.sm.lock.holder(sid)).toBeUndefined();
    }
  });

  it('send racing continueOn never orphans a process or a lock', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.stop(conv.id);
    for (let k = 0; k < 5; k++) {
      const current = H.store.currentAccountId(conv.id);
      const to = current === H.work.id ? H.personal.id : H.work.id;
      const send = H.sm.send(conv.id, `race ${k}`);
      for (let i = 0; i < k; i++) await Promise.resolve();
      const move = H.sm.continueOn(conv.id, to, { mode: 'clean', acknowledgeCrossOrg: true, message: `moved ${k}` });
      await Promise.allSettled([send, move]);
      await H.waitFor(() => !['starting', 'switching', 'running', 'requires_action'].includes(H.state(conv.id)?.phase ?? ''), 'a settled phase');
      await H.sm.stop(conv.id);
      const pids = H.log().map((l) => l.pid);
      await H.waitFor(() => pids.every((p) => !alive(p)), `every process of round ${k} to exit`);
      for (const seg of H.store.getConversation(conv.id)!.segments) expect(H.sm.lock.holder(seg.claudeSessionId)).toBeUndefined();
      for (const l of H.log()) {
        const sid = argAfter(l.argv, '--session-id') ?? argAfter(l.argv, '--resume');
        if (sid) expect(H.sm.lock.holder(sid)).toBeUndefined();
      }
    }
  });
});

describe('remove (conversations.remove)', () => {
  it('stops the live process, releases the lock and removes the app record; the transcript stays on disk', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    const seg = H.store.latestSegment(conv.id)!;
    const pid = H.log()[0]!.pid;
    expect(alive(pid)).toBe(true);
    await H.sm.remove(conv.id);
    expect(alive(pid)).toBe(false);
    expect(H.sm.lock.holder(seg.claudeSessionId)).toBeUndefined();
    expect(H.store.getConversation(conv.id)).toBeUndefined();
    expect(fs.existsSync(seg.transcriptPath)).toBe(true);
    await H.waitFor(async () => !(await H.sm.summaries()).some((s) => s.conversation.id === conv.id), 'the summary to go');
    await expect(H.sm.remove(conv.id)).rejects.toThrow(/Unknown conversation/);
  });
});

describe('regenerateHandoffSummary', () => {
  it('enforces project policy before any call, runs one non-persisted turn on the target, falls back to the local package', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    H.store.updateProject(H.project.id, { allowedAccountIds: [H.work.id] });
    await expect(H.sm.regenerateHandoffSummary(conv.id, H.personal.id, { acknowledgeCrossOrg: true })).rejects.toThrow(/claude is not allowed in harbor/);
    expect(H.log()).toHaveLength(1);
    H.store.updateProject(H.project.id, { allowedAccountIds: undefined });
    // Team -> personal crosses an organization: the excerpt is not sent without the confirmation (§0 rule 7)
    await expect(H.sm.regenerateHandoffSummary(conv.id, H.personal.id)).rejects.toThrow(/Confirm the organization change first/);
    expect(H.log()).toHaveLength(1);

    setScenario(H.defaultProfile.dir, 'auth_failed');                   // the target's one-shot turn fails
    const pkg = await H.sm.regenerateHandoffSummary(conv.id, H.personal.id, { acknowledgeCrossOrg: true });
    expect(pkg.generatedBy).toBe('local');
    expect(H.events.some((e) => e.type === 'notice' && e.level === 'warn' && /regenerate the summary on claude/.test(e.message) && e.conversationId === conv.id)).toBe(true);
    expect(H.activity.list().some((e) => e.kind === 'handoff_summarised')).toBe(false);
    const line = H.log()[1]!;
    expect(line.CLAUDE_CONFIG_DIR).toBeNull();
    expect(line.leakedKeys).toEqual([]);
    expect(line.argv).toEqual(expect.arrayContaining(['--no-session-persistence', '--max-turns', '--tools']));
    expect(argAfter(line.argv, '--permission-mode')).toBe('plan');
    expect(line.argv.some((a) => /system-prompt/.test(a))).toBe(false);
    await H.waitFor(() => !alive(line.pid), 'the one-shot process to exit');
    // --no-session-persistence: the one-shot turn leaves no transcript in the target profile (the fake honours the flag)
    const targetProjects = path.join(H.defaultProfile.dir, 'projects');
    const jsonl = (dir: string): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.jsonl')) : []);
    expect(jsonl(targetProjects)).toEqual([]);
    expect(H.store.getConversation(conv.id)!.segments).toHaveLength(1);
  });
});

describe('usage.markActive', () => {
  it('is reference counted per account and follows a continuation to the target account', async () => {
    const calls = vi.spyOn(H.usage, 'markActive');
    const a = await H.sm.create(H.project.id, { accountId: H.work.id });
    const b = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(a.id, 'One');
    await H.sendAndWait(b.id, 'Two');
    expect(calls.mock.calls).toEqual([[H.work.id, true]]);
    await H.sm.stop(a.id);
    expect(calls.mock.calls).toEqual([[H.work.id, true]]);
    await H.sm.continueOn(b.id, H.personal.id, { mode: 'clean', acknowledgeCrossOrg: true });
    // A clean continuation sends nothing, so there is no second turn to wait for: the target is active from the spawn.
    await H.waitFor(() => H.state(b.id)?.phase === 'idle', 'the target to settle');
    expect(calls.mock.calls).toEqual([[H.work.id, true], [H.work.id, false], [H.personal.id, true]]);
    await H.sm.stop(b.id);
    expect(calls.mock.calls.at(-1)).toEqual([H.personal.id, false]);
  });
});

describe('titles', () => {
  it('a handoff never auto-titles an unnamed session: the summary does not, and a clean start has nothing to title with', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sm.continueOn(conv.id, H.personal.id, { mode: 'clean', acknowledgeCrossOrg: true });
    await H.waitFor(() => H.state(conv.id)?.phase === 'idle', 'the target to settle');
    expect(H.store.getConversation(conv.id)!.title).toBe('New session');
    // Nothing was written at all, so the CLI never created the transcript.
    expect(fs.existsSync(H.store.latestSegment(conv.id)!.transcriptPath)).toBe(false);
  });
});
