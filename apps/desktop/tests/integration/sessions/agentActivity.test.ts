// The live per-agent activity watcher (src/main/sessions/agentActivity.ts) against real files: sub-agent transcripts written into a
// temp session dir (TF 5.8 layout: <sid>/subagents/agent-<id>.jsonl and <sid>/subagents/workflows/<runId>/agent-<id>.jsonl), then
// the same watcher on the fake CLI's `agents` scenario through the SessionManager harness. Nothing touches a real profile; placeholder
// data only (/Users/alex/Projects/harbor).
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MuxEvent } from '@shared/ipc';
import { AGENT_IDLE_MS, type AgentActivity, type AgentToolPreview, type PageSnapshotRef } from '@shared/transcript/agentActivity';
import type { Segment } from '@shared/models';
import { AgentActivityWatcher, agentOfFile, agentTranscriptOf, isAgentLine, type PageSnapshotSource } from '../../../src/main/sessions/agentActivity';
import { PageSnapshots, type PageCapturer } from '../../../src/main/agents/PageSnapshots';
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

// ---------------------------------------------------------------------------------------------------------------------
// §5.8f monitor enrichments: page pictures (a fake source) and Read windows (the real readWindow on a temp project)

/** A PageSnapshotSource whose answers the test sets. */
class FakeSnapshots extends EventEmitter implements PageSnapshotSource {
  refs = new Map<string, PageSnapshotRef>();
  requests: string[] = [];
  peek(url: string): PageSnapshotRef | undefined {
    return this.refs.get(url);
  }
  request(url: string): PageSnapshotRef {
    this.requests.push(url);
    const ref: PageSnapshotRef = { state: 'loading', id: 'a'.repeat(32) };
    this.refs.set(url, ref);
    return ref;
  }
  settle(url: string, ref: PageSnapshotRef): void {
    this.refs.set(url, ref);
    this.emit('changed');
  }
}

const previewIn = <K extends AgentToolPreview['kind']>(e: ActivityEvent | AgentActivity[] | undefined, id: string, kind: K) => {
  const agents = Array.isArray(e) ? e : e?.agents;
  const p = agents?.find((a) => a.agentId === id)?.current?.preview;
  return p?.kind === kind ? (p as Extract<AgentToolPreview, { kind: K }>) : undefined;
};

describe('AgentActivityWatcher monitor enrichments (§5.8f)', () => {
  const R = 'a6666666666666666';     // the researcher
  const URL1 = 'https://example.com/berths';
  let project: string;
  const rec = {
    prompt: () => userRecord('Find what a 12 m berth costs per night.', { timestamp: now(), extra: { isSidechain: true, agentId: R, cwd: project } }),
    call: (id: string, name: string, input: unknown) =>
      assistantRecord(`msg_${id}`, [toolUse(id, name, input)], { timestamp: now(), extra: { isSidechain: true, agentId: R, cwd: project } }),
    result: (id: string, content: string, isError = false) =>
      userRecord([{ tool_use_id: id, type: 'tool_result', content, ...(isError ? { is_error: true } : {}) }], { timestamp: now(), extra: { isSidechain: true, agentId: R, cwd: project } }),
    end: () => {
      const r = assistantRecord(`msg_end_${u()}`, [text('Done.')], { timestamp: now(), extra: { isSidechain: true, agentId: R, cwd: project } });
      (r.message as Record<string, unknown>).stop_reason = 'end_turn';
      return r;
    },
  };

  beforeEach(() => {
    project = path.join(root, 'harbor');
    fs.mkdirSync(path.join(project, 'src'), { recursive: true });
    fs.writeFileSync(path.join(project, 'src', 'berths.ts'), `${Array.from({ length: 20 }, (_, i) => (i === 5 ? 'export function freeBerths() {}' : `// line ${i + 1}`)).join('\n')}\n`);
    fs.writeFileSync(path.join(project, '.env'), 'HARBOR_MODE=placeholder\n');
    fs.writeFileSync(path.join(root, 'elsewhere.ts'), 'outside\n');
  });

  it('a running WebFetch waits while an approval may be pending: blocked, nothing requested', async () => {
    const snaps = new FakeSnapshots();
    let pending: boolean | undefined = true;
    append(agentFile(R), rec.prompt(), rec.call('toolu_wf', 'WebFetch', { url: URL1, prompt: 'Price?' }));
    const w = makeWatcher({ snapshots: snaps, approvalPending: (cid, tid) => (cid === CONV && tid === 'toolu_wf' ? pending : false), throttleMs: 10 });
    const seed = await w.watch(CONV);
    expect(previewIn(seed, R, 'web')?.snapshot).toEqual({ state: 'blocked', reason: 'approval' });
    expect(w.awaitingApproval(CONV)).toBe(true);
    pending = undefined;   // a terminal session: MuxCode cannot know
    const before = events.length;
    w.refresh(CONV);
    const e = await waitFor(() => events.length > before && events.at(-1), 'the refreshed emit');
    expect(previewIn(e, R, 'web')?.snapshot).toEqual({ state: 'blocked', reason: 'approval' });
    expect(snaps.requests).toEqual([]);
  });

  it('with no prompt open, the page loads after the grace; a settled picture is emitted', async () => {
    const snaps = new FakeSnapshots();
    append(agentFile(R), rec.prompt(), rec.call('toolu_wf', 'WebFetch', { url: URL1, prompt: 'Price?' }));
    const w = makeWatcher({ snapshots: snaps, approvalPending: () => false, prefetchGraceMs: 300, throttleMs: 10 });
    const seed = await w.watch(CONV);
    expect(previewIn(seed, R, 'web')?.snapshot).toEqual({ state: 'loading' });
    expect(snaps.requests).toEqual([]);
    expect(w.awaitingApproval(CONV)).toBe(false);
    await waitFor(() => snaps.requests.length > 0, 'the request after the grace');
    expect(snaps.requests).toEqual([URL1]);
    const loading = await waitFor(() => events.find((x) => previewIn(x, R, 'web')?.snapshot?.id), 'the loading picture');
    expect(previewIn(loading, R, 'web')?.snapshot).toEqual({ state: 'loading', id: 'a'.repeat(32) });
    const ready: PageSnapshotRef = { state: 'ready', id: 'a'.repeat(32), src: `muxcode-image://snapshot/${'a'.repeat(32)}.jpg`, width: 1024, height: 640 };
    snaps.settle(URL1, ready);
    const e = await waitFor(() => events.find((x) => previewIn(x, R, 'web')?.snapshot?.state === 'ready'), 'the ready picture');
    expect(previewIn(e, R, 'web')?.snapshot).toEqual(ready);
    expect(snaps.requests).toEqual([URL1]);
  });

  it('a finished WebFetch loads whatever the approval (the CLI fetched it); a denied one, a done or an idle agent never', async () => {
    const snaps = new FakeSnapshots();
    append(agentFile(R), rec.prompt(), rec.call('toolu_wf', 'WebFetch', { url: URL1, prompt: 'Price?' }), rec.result('toolu_wf', 'A **12 m berth** costs 42.'));
    const w = makeWatcher({ snapshots: snaps, throttleMs: 10 });
    const seed = await w.watch(CONV);   // a seed whose agent is thinking after the result
    expect(seed.find((a) => a.agentId === R)?.state).toBe('thinking');
    expect(previewIn(seed, R, 'web')).toMatchObject({ result: 'A 12 m berth costs 42.', snapshot: { state: 'loading' } });
    expect(snaps.requests).toEqual([URL1]);

    const denied = new FakeSnapshots();
    const D = 'a7777777777777777';
    const side2 = { isSidechain: true, agentId: D, cwd: CWD };
    append(agentFile(D), userRecord('Go', { timestamp: now(), extra: side2 }),
      assistantRecord('msg_d', [toolUse('toolu_d', 'WebFetch', { url: 'https://example.org/private' })], { timestamp: now(), extra: side2 }),
      userRecord([{ tool_use_id: 'toolu_d', type: 'tool_result', content: "The user doesn't want to proceed with this tool use.", is_error: true }], { timestamp: now(), extra: side2 }));
    w.dispose();
    events = [];
    const w2 = makeWatcher({ snapshots: denied, approvalPending: () => false, throttleMs: 10 });
    const s2 = await w2.watch(CONV);
    expect(previewIn(s2, D, 'web')).toBeDefined();
    expect(previewIn(s2, D, 'web')).not.toHaveProperty('snapshot');
    expect(denied.requests).not.toContain('https://example.org/private');
    w2.dispose();

    // Done: the page is not loaded (nothing is on screen any more that needs it).
    append(agentFile(R), rec.end());
    const doneSnaps = new FakeSnapshots();
    const w3 = makeWatcher({ snapshots: doneSnaps, throttleMs: 10 });
    const s3 = await w3.watch(CONV);
    expect(s3.find((a) => a.agentId === R)?.state).toBe('done');
    expect(previewIn(s3, R, 'web')).not.toHaveProperty('snapshot');
    expect(doneSnaps.requests).toEqual([]);
    // …but what is already kept is shown.
    doneSnaps.refs.set(URL1, { state: 'failed', reason: 'timeout' });
    w3.dispose();
    const w4 = makeWatcher({ snapshots: doneSnaps, throttleMs: 10 });
    expect(previewIn(await w4.watch(CONV), R, 'web')?.snapshot).toEqual({ state: 'failed', reason: 'timeout' });
    w4.dispose();

    // Idle: likewise nothing requested.
    const idleSnaps = new FakeSnapshots();
    const I = 'a8888888888888888';
    const side3 = { isSidechain: true, agentId: I, cwd: CWD };
    append(agentFile(I), userRecord('Go', { timestamp: now(), extra: side3 }),
      assistantRecord('msg_i', [toolUse('toolu_i', 'WebFetch', { url: 'https://example.net/idle' })], { timestamp: now(), extra: side3 }),
      userRecord([{ tool_use_id: 'toolu_i', type: 'tool_result', content: 'ok' }], { timestamp: now(), extra: side3 }));
    const w5 = makeWatcher({ snapshots: idleSnaps, now: () => Date.now() + AGENT_IDLE_MS + 5_000, throttleMs: 10 });
    const s5 = await w5.watch(CONV);
    expect(s5.find((a) => a.agentId === I)?.state).toBe('idle');
    expect(idleSnaps.requests).not.toContain('https://example.net/idle');
  });

  it('a Read gets the file\'s lines from the project in a later emit; a secret or outside file says why', async () => {
    append(agentFile(R), rec.prompt(), rec.call('toolu_r', 'Read', { file_path: path.join(project, 'src', 'berths.ts'), offset: 6, limit: 3 }));
    const w = makeWatcher({ cwdFor: () => project, throttleMs: 10 });
    const seed = await w.watch(CONV);
    expect(previewIn(seed, R, 'read')).toEqual({ kind: 'read', path: 'src/berths.ts', startLine: 6, endLine: 8 });
    const e = await waitFor(() => events.find((x) => previewIn(x, R, 'read')?.content), 'the read window');
    const content = previewIn(e, R, 'read')!.content!;
    // A 20-line file fits the 40-line window: all of it, the asked range (6–8) inside.
    expect(content).toMatchObject({ state: 'lines', firstLine: 1, totalLines: 20 });
    expect(content.state === 'lines' && content.lines[5]).toBe('export function freeBerths() {}');

    append(agentFile(R), rec.result('toolu_r', '     6\texport function freeBerths() {}'),
      rec.call('toolu_env', 'Read', { file_path: path.join(project, '.env') }));
    const env = await waitFor(() => events.find((x) => previewIn(x, R, 'read')?.content?.state === 'hidden'), 'the hidden .env');
    expect(previewIn(env, R, 'read')?.content).toEqual({ state: 'hidden', reason: 'secret' });
    expect(JSON.stringify(events)).not.toContain('HARBOR_MODE');

    append(agentFile(R), rec.result('toolu_env', '     1\tHARBOR_MODE=placeholder'), rec.call('toolu_out', 'Read', { file_path: path.join(root, 'elsewhere.ts') }));
    const out = await waitFor(() => events.find((x) => previewIn(x, R, 'read')?.content?.state === 'hidden' && (previewIn(x, R, 'read')!.content as { reason: string }).reason === 'outside'), 'the outside file');
    expect(previewIn(out, R, 'read')?.path).toBe(path.join(root, 'elsewhere.ts'));
  });

  it('decorates copies: the fold keeps neither the picture nor the lines, and two snapshots never share an answer', async () => {
    const snaps = new FakeSnapshots();
    append(agentFile(R), rec.prompt(), rec.call('toolu_wf', 'WebFetch', { url: URL1 }), rec.result('toolu_wf', 'ok'));
    const w = makeWatcher({ snapshots: snaps, throttleMs: 10 });
    await w.watch(CONV);
    snaps.refs.set(URL1, { state: 'failed', reason: 'blank' });
    const first = w.snapshot(CONV);
    snaps.refs.set(URL1, { state: 'blocked', reason: 'off' });
    const second = w.snapshot(CONV);
    expect(previewIn(first, R, 'web')?.snapshot).toEqual({ state: 'failed', reason: 'blank' });
    expect(previewIn(second, R, 'web')?.snapshot).toEqual({ state: 'blocked', reason: 'off' });
    // The agent ends and nothing is kept for its page: the fold's own preview never had a picture written into it.
    append(agentFile(R), rec.end());
    await waitFor(() => events.find((x) => x.agents.find((a) => a.agentId === R)?.state === 'done'), 'the done agent');
    snaps.refs.clear();
    expect(previewIn(w.snapshot(CONV), R, 'web')).not.toHaveProperty('snapshot');
    expect(snaps.requests.every((u) => u === URL1)).toBe(true);
  });

  it('refresh() emits the watched conversation again; an unwatched one is a no-op', async () => {
    const w = makeWatcher({ throttleMs: 10 });
    await w.watch(CONV);
    await waitFor(() => events.length > 0, 'the first emit');
    await sleep(40);
    const before = events.length;
    w.refresh('not-watched');
    w.refresh(CONV);
    await waitFor(() => events.length === before + 1, 'one more emit');
    w.refresh();
    await waitFor(() => events.length === before + 2, 'and one more');
    await sleep(40);
    expect(events).toHaveLength(before + 2);
  });
});

describe('AgentActivityWatcher on the fake CLI (monitors scenario)', () => {
  let H: Harness;
  beforeEach(async () => {
    H = await makeHarness();
  });
  afterEach(async () => {
    await H.cleanup();
  });

  it('the researcher\'s steps: a search page, a page picture once no approval is pending, lines from disk, a hidden .env, a search panel', async () => {
    fs.writeFileSync(path.join(H.repo, 'src', 'berths.ts'),
      ['// Harbor berths', '', 'type Berth = { taken: boolean };', '', '/** Free berths. */', 'export function freeBerths(b: Berth[]) {',
        '  return b.filter((x) => !x.taken).length;', '}', ''].join('\n'));
    fs.writeFileSync(path.join(H.repo, '.env'), 'HARBOR_MODE=placeholder\n');
    const gate = path.join(H.home, 'gate');
    fs.mkdirSync(gate);
    H.extraEnv.FAKE_CLAUDE_MONITOR_GATE = gate;
    H.extraEnv.FAKE_CLAUDE_MONITOR_URL = 'https://example.com/berths';
    setScenario(H.defaultProfile.dir, 'monitors');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Research berth pricing');
    // The real policy, queue and cache over a capturer that answers at once with a tiny picture.
    const captured: string[] = [];
    const capturer: PageCapturer = {
      capture: async (url) => {
        captured.push(url);
        return { ok: true, jpeg: Buffer.alloc(64, 1), width: 1024, height: 640 };
      },
      owns: () => false,
      dispose: () => undefined,
    };
    const snaps = new PageSnapshots({ capturer, enabled: () => true });
    const w = makeWatcher({
      transcriptFor: (id) => H.store.getConversation(id)?.segments.at(-1)?.transcriptPath,
      cwdFor: (id) => H.store.getConversation(id)?.cwd,
      approvalPending: (cid, tid) => H.sm.permissionPending(cid, tid),
      snapshots: snaps, prefetchGraceMs: 50, throttleMs: 20,
    });
    await w.watch(conv.id);
    const step = async (n: number) => {
      fs.writeFileSync(path.join(gate, `go-${n}`), '');
      await waitFor(() => fs.existsSync(path.join(gate, `done-${n}`)), `step ${n}`);
    };
    const latest = <K extends AgentToolPreview['kind']>(kind: K, ok: (p: Extract<AgentToolPreview, { kind: K }>) => boolean, what: string) =>
      waitFor(() => {
        for (const e of [...events].reverse()) {
          for (const a of e.agents) {
            const p = a.current?.preview;
            if (p?.kind === kind && ok(p as Extract<AgentToolPreview, { kind: K }>)) return p as Extract<AgentToolPreview, { kind: K }>;
          }
        }
        return undefined;
      }, what);

    await step(1);
    await latest('websearch', (p) => p.query === 'harbor berth pricing', 'the search');
    await step(2);
    const search = await latest('websearch', (p) => p.count === 3, 'the search results');
    expect(search.results!.map((r) => r.domain)).toEqual(['docs.example.com', 'example.org', 'example.net']);

    await step(3);
    expect(H.sm.permissionPending(conv.id, 'toolu_mon_3')).toBe(false);   // a live chat process with no prompt for it
    await waitFor(() => captured.includes('https://example.com/berths'), 'the page capture');
    await latest('web', (p) => p.snapshot?.state === 'ready', 'the page picture');
    await step(4);
    const page = await latest('web', (p) => !!p.result, 'the fetch result');
    expect(page.result).toContain('A 12 m berth costs 42 per night in high season.');
    expect(page.snapshot).toMatchObject({ state: 'ready', width: 1024, height: 640 });
    expect(page.snapshot?.src).toMatch(/^muxcode-image:\/\/snapshot\/[0-9a-f]{32}\.jpg$/);

    await step(5);
    const read = await latest('read', (p) => p.content?.state === 'lines', 'the read lines');
    expect(read).toMatchObject({ path: 'src/berths.ts', startLine: 6, endLine: 8, content: { firstLine: 1, totalLines: 8 } });
    await step(6);
    await latest('read', (p) => p.content?.state === 'hidden', 'the hidden .env');
    await step(7);
    const grep = await latest('search', (p) => p.tool === 'Grep' && !!p.lines, 'the grep result');
    expect(grep).toMatchObject({ pattern: 'freeBerths', mode: 'content', path: 'src' });
    expect(grep.lines![0]).toBe('src/berths.ts:6:export function freeBerths(b: Berth[]) {');
    await step(8);
    const glob = await latest('search', (p) => p.tool === 'Glob' && !!p.lines, 'the glob result');
    expect(glob.lines).toEqual(['src/app.ts', 'src/berths.ts']);
    for (const n of [9, 10, 11]) await step(n);
    const router = await latest('web', (p) => p.url === 'http://192.168.1.1/admin', 'the router page');
    expect(router.snapshot).toEqual({ state: 'blocked', reason: 'local' });
    for (const n of [12, 13]) await step(n);
    await waitFor(() => events.some((e) => e.agents.some((a) => a.state === 'done')), 'the researcher done');
    expect(captured).toEqual(['https://example.com/berths', 'https://example.org/fees']);
    expect(JSON.stringify(events)).not.toContain('HARBOR_MODE');
    w.unwatch(conv.id);
    snaps.dispose();
  });
});

describe('agentTranscriptOf (services.ts transcriptFor)', () => {
  const seg = (index: number, over: Partial<Segment> = {}): Segment => ({
    id: `seg-${index}`, index, accountId: 'acc-claude', configDir: null, claudeSessionId: SID, startedAt: 1_792_000_000_000 + index,
    transcriptPath: `/Users/alex/.claude/projects/-Users-alex-Projects-harbor/${SID}.jsonl`, ...over,
  });
  const grokPath = `/Users/alex/.grok/sessions/${encodeURIComponent(CWD)}/00000000-0000-7000-8000-000000000001/updates.jsonl`;

  it('is the latest segment\'s Claude transcript, and nothing for a Grok one (its updates.jsonl is ACP, grok design §5)', () => {
    const claude = seg(0);
    const grok = seg(1, { provider: 'grok', accountId: 'acc-grok', transcriptPath: grokPath, grokCwd: CWD, handoffMode: 'summary' });
    expect(agentTranscriptOf([claude])).toBe(claude.transcriptPath);
    expect(agentTranscriptOf([grok, claude])).toBeUndefined();   // by index, not by position
    expect(agentTranscriptOf([claude, grok])).toBeUndefined();
    const back = seg(2, { transcriptPath: `/Users/alex/.claude-work/projects/-Users-alex-Projects-harbor/${SID}.jsonl` });
    expect(agentTranscriptOf([claude, grok, back])).toBe(back.transcriptPath);
    expect(agentTranscriptOf([seg(0, { transcriptPath: '' })])).toBeUndefined();
    expect(agentTranscriptOf([])).toBeUndefined();
    expect(agentTranscriptOf(undefined)).toBeUndefined();
  });
});
