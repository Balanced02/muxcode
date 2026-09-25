// The live per-agent activity watcher (src/main/sessions/agentActivity.ts) against real files: sub-agent transcripts written into a
// temp session dir (TF 5.8 layout: <sid>/subagents/agent-<id>.jsonl and <sid>/subagents/workflows/<runId>/agent-<id>.jsonl), then
// the same watcher on the fake CLI's `agents` scenario through the SessionManager harness. Nothing touches a real profile; placeholder
// data only (/Users/alex/Projects/harbor).
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MuxEvent } from '@shared/ipc';
import type { AgentActivity } from '@shared/transcript/agentActivity';
import { AgentActivityWatcher, agentOfFile, isAgentLine } from '../../../src/main/sessions/agentActivity';
import { makeTempDir, setScenario } from '../../fixtures/home.mjs';
import { assistantRecord, text, toolUse, u, userRecord } from '../../unit/shared/transcript/frames';
import { makeHarness, type Harness } from './harness';

type ActivityEvent = Extract<MuxEvent, { type: 'session.agentActivity' }>;

const CONV = 'conv-harbor-agents';
const SID = '00000000-0000-4000-8000-00000000a0a1';
const RUN = 'wf_0a1b2c3d-4e5';
const A = 'a1111111111111111';     // a standalone sub-agent, running a command
const W = 'a2222222222222222';     // a workflow agent
const OLD = 'a3333333333333333';   // finished an hour ago
const NEW = 'a4444444444444444';   // spawned while the view watches
const CWD = '/Users/alex/Projects/harbor';

let root: string;
let projectDir: string;
let transcript: string;
let sessionDir: string;
let watcher: AgentActivityWatcher | undefined;
let events: ActivityEvent[];

const now = () => new Date().toISOString();
const side = (agentId: string) => ({ isSidechain: true, agentId, cwd: CWD });
const promptRec = (agentId: string, body = 'Work through your part and report back.') => userRecord(body, { timestamp: now(), extra: side(agentId) });
const callRec = (agentId: string, id: string, name: string, input: unknown) =>
  assistantRecord(`msg_${id}`, [toolUse(id, name, input)], { timestamp: now(), extra: side(agentId) });
const resultRec = (agentId: string, id: string, content: string, isError = false) =>
  userRecord([{ tool_use_id: id, type: 'tool_result', content, ...(isError ? { is_error: true } : {}) }], { timestamp: now(), extra: side(agentId) });
const endRec = (agentId: string) => {
  const r = assistantRecord(`msg_end_${u()}`, [text('Done.')], { timestamp: now(), extra: side(agentId) });
  (r.message as Record<string, unknown>).stop_reason = 'end_turn';
  return r;
};

function append(file: string, ...records: unknown[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, records.map((r) => `${JSON.stringify(r)}\n`).join(''));
}
const agentFile = (agentId: string, runId?: string, dir = sessionDir) =>
  runId ? path.join(dir, 'subagents', 'workflows', runId, `agent-${agentId}.jsonl`) : path.join(dir, 'subagents', `agent-${agentId}.jsonl`);

async function waitFor<T>(fn: () => T | undefined | null | false, what: string, timeoutMs = 8_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const agentIn = (e: ActivityEvent | undefined, id: string) => e?.agents.find((a) => a.agentId === id);
const lastEvent = () => events.at(-1);

function makeWatcher(o: Partial<ConstructorParameters<typeof AgentActivityWatcher>[0]> = {}): AgentActivityWatcher {
  const w = new AgentActivityWatcher({ transcriptFor: () => transcript, pollMs: 25, ...o });
  w.on('event', (e: MuxEvent) => {
    if (e.type === 'session.agentActivity') events.push(e);
  });
  watcher = w;
  return w;
}

beforeEach(() => {
  root = makeTempDir('muxcode-agent-activity-');
  projectDir = path.join(root, 'projects', '-Users-alex-Projects-harbor');
  transcript = path.join(projectDir, `${SID}.jsonl`);
  sessionDir = path.join(projectDir, SID);
  events = [];
  // The session's own transcript: the tail follows it too, and none of its records may become an agent.
  append(transcript, userRecord('Run the checks in the background', { timestamp: now() }));
  // A running standalone agent (mid-command), a workflow agent between calls, and one that finished an hour ago.
  append(agentFile(A), promptRec(A), callRec(A, 'toolu_a1', 'Bash', { command: 'npm test -- sync', description: 'Run the sync tests' }));
  append(agentFile(W, RUN), promptRec(W),
    callRec(W, 'toolu_w1', 'Edit', { file_path: `${CWD}/src/lib/repeat.ts`, old_string: '  return day;', new_string: '  return addDays(day, 7);' }),
    resultRec(W, 'toolu_w1', `The file ${CWD}/src/lib/repeat.ts has been updated successfully.`));
  append(path.join(sessionDir, 'subagents', 'workflows', RUN, 'journal.jsonl'), { type: 'started', key: '0', agentId: W });
  append(agentFile(OLD), promptRec(OLD), endRec(OLD));
  const hourAgo = new Date(Date.now() - 60 * 60_000);
  fs.utimesSync(agentFile(OLD), hourAgo, hourAgo);
});

afterEach(() => {
  watcher?.dispose();
  watcher = undefined;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('AgentActivityWatcher on a session dir', () => {
  it('knows which lines and files are agents', () => {
    expect(agentOfFile(sessionDir, agentFile(A))).toEqual({ agentId: A });
    expect(agentOfFile(sessionDir, agentFile(W, RUN))).toEqual({ agentId: W, runId: RUN });
    expect(agentOfFile(sessionDir, transcript)).toBeUndefined();
    expect(agentOfFile(sessionDir, path.join(sessionDir, 'subagents', 'workflows', RUN, 'journal.jsonl'))).toBeUndefined();
    expect(agentOfFile(sessionDir, path.join(root, 'elsewhere', 'agent-a5555555555555555.jsonl'))).toBeUndefined();
    const line = (r: unknown) => Buffer.from(JSON.stringify(r));
    expect(isAgentLine(line(promptRec(A)))).toBe(true);
    expect(isAgentLine(line(userRecord('main thread')))).toBe(false);
    expect(isAgentLine(line({ type: 'attachment', isSidechain: true, attachment: { type: 'total_tokens_reminder' } }))).toBe(false);
    expect(isAgentLine(line({ type: 'attachment', isSidechain: true, attachment: { type: 'structured_output' } }))).toBe(true);
  });

  it('seeds from the recently touched transcripts, with the workflow run of each agent', async () => {
    const w = makeWatcher();
    const seed = await w.watch(CONV);
    expect(seed.map((a) => a.agentId).sort()).toEqual([A, W].sort());   // the hour-old one is not read
    const a = seed.find((x) => x.agentId === A)!;
    expect(a).toMatchObject({ state: 'tool', current: { tool: 'Bash', status: 'running', preview: { kind: 'bash', command: 'npm test -- sync' } } });
    expect(a.runId).toBeUndefined();
    const wf = seed.find((x) => x.agentId === W)!;
    expect(wf).toMatchObject({ runId: RUN, state: 'thinking', current: { tool: 'Edit', status: 'ok', target: 'src/lib/repeat.ts' } });
    // The injected Myers diff: one line out, one line in (not the whole block replaced).
    expect(wf.current?.preview).toMatchObject({ kind: 'edit', additions: 1, deletions: 1 });
    expect(w.refs(CONV)).toBe(1);
  });

  it('emits as agents write — a result with a test run, a new agent — and never from the session transcript', async () => {
    const w = makeWatcher();
    await w.watch(CONV);
    const out = ' Test Files  1 failed | 1 passed (2)\n      Tests  1 failed | 9 passed (10)\n   Duration  412ms';
    append(agentFile(A), resultRec(A, 'toolu_a1', `Exit code 1\n${out}`, true));
    const e = await waitFor(() => events.find((x) => agentIn(x, A)?.testSummary), 'the test run');
    expect(agentIn(e, A)).toMatchObject({
      state: 'thinking', testSummary: { framework: 'vitest', passed: 9, failed: 1 },
      current: { status: 'error', preview: { kind: 'bash', test: { framework: 'vitest', passed: 9, failed: 1 } } },
    });

    append(transcript, userRecord('A main-thread message', { timestamp: now() }), assistantRecord('msg_main', [text('Main reply')], { timestamp: now() }));
    append(agentFile(NEW), promptRec(NEW), callRec(NEW, 'toolu_n1', 'Grep', { pattern: 'nextRepeat', path: `${CWD}/src` }));
    const withNew = await waitFor(() => events.find((x) => agentIn(x, NEW)), 'the new agent');
    expect(agentIn(withNew, NEW)).toMatchObject({ state: 'tool', current: { tool: 'Grep', preview: { kind: 'search', pattern: 'nextRepeat', path: 'src' } } });
    expect(w.snapshot(CONV).map((x) => x.agentId).sort()).toEqual([A, NEW, W].sort());
  });

  it('seeds only the last AGENT_SEED_BYTES of history before the watch began', async () => {
    append(agentFile(NEW), promptRec(NEW),
      callRec(NEW, 'toolu_early', 'Read', { file_path: `${CWD}/src/sync/fixtures.ts` }),
      resultRec(NEW, 'toolu_early', `     1\t${'x'.repeat(100 * 1024)}`),
      callRec(NEW, 'toolu_recent', 'Glob', { pattern: 'src/sync/*.ts' }),
      resultRec(NEW, 'toolu_recent', `${CWD}/src/sync/queue.ts`));
    const seed = await makeWatcher().watch(CONV);
    // The window starts inside the 100 KB result: the call before it is history the seed never reads.
    expect(seed.find((a) => a.agentId === NEW)?.recent.map((c) => c.toolUseId)).toEqual(['toolu_recent']);
  });

  it('keeps an agent\'s records in file order when its transcript grows past the seed window while the seed is read', async () => {
    append(agentFile(NEW), promptRec(NEW));   // present when the watch starts
    const w = makeWatcher();
    // watch() has started the tail (it holds each file's end) and not read anything yet: what is appended now lies between the
    // tail's start and the seed's read — here more than AGENT_SEED_BYTES of it, as one large Read result is.
    const seeded = w.watch(CONV);
    append(agentFile(NEW),
      callRec(NEW, 'toolu_big', 'Read', { file_path: `${CWD}/src/sync/fixtures.ts` }),
      resultRec(NEW, 'toolu_big', `     1\t${'x'.repeat(100 * 1024)}`),
      callRec(NEW, 'toolu_last', 'Bash', { command: 'npm test -- sync' }),
      resultRec(NEW, 'toolu_last', 'ok'),
      endRec(NEW));
    await seeded;
    await sleep(200);   // the tail's own pass over the same bytes has come and gone
    const a = w.snapshot(CONV).find((x) => x.agentId === NEW);
    expect(a).toMatchObject({ state: 'done', current: { toolUseId: 'toolu_last', status: 'ok' } });
    expect(a?.recent.map((c) => c.toolUseId)).toEqual(['toolu_big', 'toolu_last']);
  });

  it('emits at most once per throttle window however fast the agents write', async () => {
    const w = makeWatcher({ throttleMs: 250 });
    await w.watch(CONV);
    await sleep(300);
    events = [];
    const start = Date.now();
    for (let i = 0; i < 40; i++) {
      append(agentFile(A), callRec(A, `toolu_burst_${i}`, 'Read', { file_path: `${CWD}/src/f${i}.ts` }), resultRec(A, `toolu_burst_${i}`, '     1\tx'));
      await sleep(25);
    }
    await waitFor(() => agentIn(lastEvent(), A)?.recent.some((c) => c.toolUseId === 'toolu_burst_39'), 'the last burst record');
    const elapsed = Date.now() - start;
    expect(events.length).toBeGreaterThanOrEqual(2);
    expect(events.length).toBeLessThanOrEqual(Math.ceil(elapsed / 250) + 1);
    for (let i = 1; i < events.length; i++) expect(events[i]!.agents).not.toBe(events[i - 1]!.agents);
  });

  it('runs only while watched: ref-counted, and the last unwatch stops following the files', async () => {
    const w = makeWatcher({ throttleMs: 20 });
    await w.watch(CONV);
    await w.watch(CONV);
    expect(w.refs(CONV)).toBe(2);
    w.unwatch(CONV);
    expect(w.refs(CONV)).toBe(1);
    append(agentFile(A), resultRec(A, 'toolu_a1', 'ok'));
    await waitFor(() => agentIn(lastEvent(), A)?.state === 'thinking', 'an event while one watch is left');

    w.unwatch(CONV);
    expect(w.refs(CONV)).toBe(0);
    expect(w.snapshot(CONV)).toEqual([]);
    const count = events.length;
    append(agentFile(A), callRec(A, 'toolu_after', 'Bash', { command: 'ls' }));
    append(agentFile(NEW), promptRec(NEW));
    await sleep(300);
    expect(events.length).toBe(count);
    w.unwatch(CONV);   // one too many: a no-op
    expect(w.refs(CONV)).toBe(0);
  });

  it('marks an agent idle when nothing comes in for AGENT_IDLE_MS, on its slow clock', async () => {
    let clock = Date.now();
    const w = makeWatcher({ now: () => clock, tickMs: 30, throttleMs: 10 });
    append(agentFile(A), resultRec(A, 'toolu_a1', 'ok'));
    const seed = await w.watch(CONV);
    expect(seed.find((a) => a.agentId === A)?.state).toBe('thinking');
    clock += 181_000;
    const e = await waitFor(() => events.find((x) => agentIn(x, A)?.state === 'idle'), 'the idle state');
    expect(agentIn(e, W)?.state).toBe('idle');
  });

  it('follows the conversation onto a new transcript (a handoff), forgetting the old one\'s agents', async () => {
    const w = makeWatcher({ tickMs: 30, throttleMs: 10 });
    await w.watch(CONV);
    const nextSid = '00000000-0000-4000-8000-00000000a0a2';
    const nextTranscript = path.join(projectDir, `${nextSid}.jsonl`);
    const nextDir = path.join(projectDir, nextSid);
    append(nextTranscript, userRecord('Continue on the other account', { timestamp: now() }));
    append(agentFile(NEW, undefined, nextDir), promptRec(NEW), callRec(NEW, 'toolu_n', 'Read', { file_path: `${CWD}/README.md` }));
    transcript = nextTranscript;
    const e = await waitFor(() => events.find((x) => agentIn(x, NEW)), 'the new segment\'s agent');
    expect(e.agents.map((a) => a.agentId)).toEqual([NEW]);
    expect(agentIn(e, NEW)).toMatchObject({ state: 'tool', current: { preview: { kind: 'read', path: 'README.md' } } });
  });

  it('watches nothing for a conversation without a transcript yet, and picks it up once there is one', async () => {
    const real = transcript;
    let current: string | undefined;
    const w = makeWatcher({ transcriptFor: () => current, tickMs: 30, throttleMs: 10 });
    expect(await w.watch(CONV)).toEqual([]);
    current = real;
    await waitFor(() => events.find((x) => agentIn(x, A)), 'the agents once the transcript exists');
  });
});

describe('AgentActivityWatcher on the fake CLI (agents scenario)', () => {
  let H: Harness;
  beforeEach(async () => {
    H = await makeHarness();
  });
  afterEach(async () => {
    await H.cleanup();
  });

  it('shows the scenario\'s sub-agent and workflow agent, then what the sub-agent does next', async () => {
    setScenario(H.defaultProfile.dir, 'agents');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'run the checks');
    const tasks = await H.waitFor(async () => {
      const t = await H.sm.backgroundTasks(conv.id);
      return t.some((x) => x.kind === 'agent') && t.some((x) => x.kind === 'workflow') ? t : undefined;
    }, 'the background tasks');
    const agentId = tasks.find((t) => t.kind === 'agent')!.id;
    const wfAgent = tasks.find((t) => t.kind === 'workflow')!.workflow!.agents.find((a) => a.state === 'running')!;

    const w = makeWatcher({
      transcriptFor: (id) => H.store.getConversation(id)?.segments.at(-1)?.transcriptPath,
      throttleMs: 20,
    });
    const seed = await w.watch(conv.id);
    const byId = new Map(seed.map((a): [string, AgentActivity] => [a.agentId, a]));
    // The fixture's transcripts are a prompt and a final reply: both agents have ended their turn on disk.
    expect(byId.get(agentId)).toMatchObject({ state: 'done', recent: [] });
    expect(byId.get(wfAgent.agentId!)).toMatchObject({ state: 'done' });
    expect(byId.get(wfAgent.agentId!)?.runId).toMatch(/^wf_[0-9a-f]{8}-[0-9a-f]{3}$/);

    const transcriptPath = H.store.getConversation(conv.id)!.segments.at(-1)!.transcriptPath;
    const file = path.join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents', `agent-${agentId}.jsonl`);
    append(file, promptRec(agentId, 'Also check the migration'), callRec(agentId, 'toolu_more', 'Bash', { command: 'npm test -- migration' }));
    const e = await waitFor(() => events.find((x) => agentIn(x, agentId)?.state === 'tool'), 'the sub-agent\'s next call');
    expect(agentIn(e, agentId)?.current).toMatchObject({ tool: 'Bash', target: 'npm test -- migration', status: 'running' });
    w.unwatch(conv.id);
  });
});
