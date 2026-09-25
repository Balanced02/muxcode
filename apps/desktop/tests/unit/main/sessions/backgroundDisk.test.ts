// backgroundDisk: disk-source sub-agents + workflows for one session, read from the CLI's journals, metas and run snapshots
// (AGENTS_SPEC §B; research-agents §2). All fixtures below are SYNTHETIC placeholder data (public repo). No fake CLI here — the
// files are written directly so the parser's edge cases (partial lines, started-without-result, script meta, parent liveness) are exercised.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BackgroundTask, BgStatus } from '@shared/transcript/background';
import { MAX_AGENTS, MAX_WORKFLOWS, backgroundDisk, mergeBackgroundTasks, sortBackgroundTasks } from '../../../../src/main/sessions/backgroundDisk';

let dir: string;

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'muxcode-bgdisk-')));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const NOW = 1_700_000_000_000;

// ---- fixture writers (synthetic) --------------------------------------------------------------------------------

function writeLines(file: string, lines: (string | object)[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n')}\n`);
}

/** A live/unfinished workflow: subagents/workflows/<runId>/journal.jsonl (no run snapshot). */
function writeJournal(runId: string, lines: (string | object)[]): void {
  writeLines(path.join(dir, 'subagents', 'workflows', runId, 'journal.jsonl'), lines);
}

/** The persisted workflow script carrying the `export const meta = { name, phases }` literal. */
function writeScript(runId: string, name: string, phaseTitles: string[]): void {
  const phases = phaseTitles.map((t) => `    { title: '${t}' },`).join('\n');
  const src = `export const meta = {\n  name: '${name}',\n  description: 'placeholder',\n  phases: [\n${phases}\n  ],\n};\nexport default async function run() {}\n`;
  const file = path.join(dir, 'workflows', 'scripts', `${name}-${runId}.js`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, src);
}

/** A finished workflow's run snapshot: workflows/<runId>.json. */
function writeSnapshot(runId: string, obj: object): void {
  const file = path.join(dir, 'workflows', `${runId}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(obj, null, 2)}\n`);
}

/** A standalone Agent-tool sub-agent: subagents/agent-<id>.jsonl (+ .meta.json), with a controllable mtime. */
function writeAgent(agentId: string, o: { meta?: object; records?: object[]; mtimeMs?: number }): void {
  const subagents = path.join(dir, 'subagents');
  fs.mkdirSync(subagents, { recursive: true });
  const jsonl = path.join(subagents, `agent-${agentId}.jsonl`);
  const recs = o.records ?? [{ type: 'user', uuid: 'u1', isSidechain: true, agentId, message: { role: 'user', content: 'placeholder' } }];
  fs.writeFileSync(jsonl, `${recs.map((r) => JSON.stringify(r)).join('\n')}\n`);
  if (o.meta) fs.writeFileSync(path.join(subagents, `agent-${agentId}.meta.json`), `${JSON.stringify(o.meta, null, 2)}\n`);
  if (o.mtimeMs != null) fs.utimesSync(jsonl, new Date(o.mtimeMs), new Date(o.mtimeMs));
}

const run = (o: Partial<Parameters<typeof backgroundDisk>[0]> = {}) =>
  backgroundDisk({ dirs: [dir], parentAlive: true, now: NOW, ...o });

// ---- workflows --------------------------------------------------------------------------------------------------

describe('backgroundDisk workflows', () => {
  it('reads a live/unfinished workflow from its journal: started-without-result is running, phases come from the script meta', async () => {
    writeScript('wf_aaaa1111-abc', 'Verify', ['Plan', 'Build']);
    writeJournal('wf_aaaa1111-abc', [
      { type: 'launched', runId: 'wf_aaaa1111-abc' },
      { type: 'started', key: '0', agentId: 'a0', label: 'Draft the plan', phase: 'Plan' },
      { type: 'result', key: '0', agentId: 'a0', result: 'ok' },
      { type: 'started', key: '1', agentId: 'a1', label: 'Build it', phase: 'Build' },
      '{ this is a torn / partial line', // tolerated
      { type: 'weird_future_event', foo: 1 }, // unknown type ignored
    ]);

    const [wf] = await run({ parentAlive: true });
    expect(wf).toBeTruthy();
    expect(wf!.kind).toBe('workflow');
    expect(wf!.source).toBe('disk');
    expect(wf!.status).toBe('running'); // a live parent + an unfinished agent
    expect(wf!.name).toBe('Verify');
    expect(wf!.title).toBe('Verify');
    expect(wf!.workflow?.phases.map((p) => p.title)).toEqual(['Plan', 'Build']);
    expect(wf!.workflow?.agents.map((a) => [a.label, a.state])).toEqual([
      ['Draft the plan', 'done'],
      ['Build it', 'running'],
    ]);
  });

  it('marks an unfinished workflow `ended` when its parent process is gone', async () => {
    writeJournal('wf_bbbb2222-abc', [{ type: 'started', key: '0', agentId: 'a0', label: 'Working', phase: 'Go' }]);
    const [live] = await run({ parentAlive: true });
    expect(live!.status).toBe('running');
    const [dead] = await run({ parentAlive: false });
    expect(dead!.status).toBe('ended'); // never a live status once the parent has exited
    expect(dead!.endedAt).toBeDefined();
  });

  it('treats a present-but-unparseable run snapshot as finished (not running), even with a live parent', async () => {
    // The snapshot is written only when a run ENDS (§2.5); its PRESENCE means finished. A corrupt/truncated/oversized snapshot that
    // cannot be parsed must NOT fall back to `running` — one bad file would otherwise peg the whole session `running` via the mission rule.
    writeJournal('wf_cccc3333-abc', [{ type: 'started', key: '0', agentId: 'a0', label: 'Working', phase: 'Go' }]);
    const snap = path.join(dir, 'workflows', 'wf_cccc3333-abc.json');
    fs.mkdirSync(path.dirname(snap), { recursive: true });
    fs.writeFileSync(snap, '{ "runId": "wf_cccc3333-abc", "status": "comple'); // truncated JSON
    const [wf] = await run({ parentAlive: true });
    expect(wf!.status).toBe('ended'); // finished (outcome unknown), NOT running
    expect(wf!.endedAt).toBeDefined();
  });

  it('a finished (stopped) workflow shows no still-running agent dots — leftover progress/queued agents become error', async () => {
    writeSnapshot('wf_dddd4444-abc', {
      runId: 'wf_dddd4444-abc', workflowName: 'Verify', status: 'killed', startTime: NOW - 60_000, timestamp: NOW,
      workflowProgress: [
        { type: 'workflow_agent', index: 0, label: 'done one', state: 'done', agentId: 'a0' },
        { type: 'workflow_agent', index: 1, label: 'left running', state: 'progress', agentId: 'a1' },
        { type: 'workflow_agent', index: 2, label: 'never started', state: 'start', agentId: 'a2' },
      ],
    });
    const [wf] = await run({ parentAlive: false });
    expect(wf!.status).toBe('stopped'); // killed -> stopped
    expect(wf!.workflow?.agents.map((a) => a.state)).toEqual(['done', 'error', 'error']);
  });

  it('keeps every CLI-written per-agent fact from a run snapshot (duration, last tool, last progress, attempt, agentType)', async () => {
    writeSnapshot('wf_ffff6666-abc', {
      runId: 'wf_ffff6666-abc', workflowName: 'Verify', status: 'completed', startTime: NOW - 60_000, timestamp: NOW,
      workflowProgress: [
        { type: 'workflow_agent', index: 0, label: 'reviewer', state: 'done', agentId: 'a0', agentType: 'workflow-subagent', startedAt: NOW - 50_000,
          lastProgressAt: NOW - 2_000, durationMs: 48_000, lastToolName: 'Edit', lastToolSummary: 'Edited src/app.ts', attempt: 2, tokens: 900, toolCalls: 7 },
      ],
    });
    const [wf] = await run({ parentAlive: false });
    expect(wf!.workflow?.agents[0]).toMatchObject({
      agentType: 'workflow-subagent', lastProgressAt: NOW - 2_000, durationMs: 48_000, lastToolName: 'Edit', lastToolSummary: 'Edited src/app.ts',
      attempt: 2, tokens: 900, toolCalls: 7,
    });
  });

  it('keys snapshot agents by slot index like the CLI: one slot seen before and after its agentId is one agent', async () => {
    writeSnapshot('wf_abab7777-abc', {
      runId: 'wf_abab7777-abc', workflowName: 'Verify', status: 'completed', startTime: NOW - 60_000, timestamp: NOW,
      workflowProgress: [
        { type: 'workflow_agent', index: 0, label: 'tester', state: 'start', queuedAt: NOW - 55_000 },
        { type: 'workflow_agent', index: 0, label: 'tester', state: 'done', agentId: 'a0', durationMs: 20_000 },
      ],
    });
    const [wf] = await run({ parentAlive: false });
    expect(wf!.workflow?.agents).toHaveLength(1);
    expect(wf!.workflow?.agents[0]).toMatchObject({ index: 0, agentId: 'a0', state: 'done', queuedAt: NOW - 55_000 });
  });

  it('reads a finished workflow from its run snapshot (status, name, phases, usage); killed⇒stopped, failed⇒failed', async () => {
    writeSnapshot('wf_cccc3333-abc', {
      runId: 'wf_cccc3333-abc', workflowName: 'Deploy', summary: 'Deploy the app', status: 'completed',
      startTime: NOW - 10_000, timestamp: new Date(NOW).toISOString(),
      phases: [{ title: 'Package' }, { title: 'Ship' }], agentCount: 2, totalTokens: 500, totalToolCalls: 4, durationMs: 9_000,
    });
    const [wf] = await run({ parentAlive: false }); // a snapshot is authoritative regardless of parent liveness
    expect(wf!.status).toBe('completed');
    expect(wf!.name).toBe('Deploy');
    expect(wf!.title).toBe('Deploy the app');
    expect(wf!.workflow?.phases.map((p) => p.title)).toEqual(['Package', 'Ship']);
    expect(wf!.workflow?.agentCount).toBe(2);
    expect(wf!.usage).toEqual({ tokens: 500, toolUses: 4, durationMs: 9_000 });
    expect(wf!.startedAt).toBe(NOW - 10_000);
    expect(wf!.endedAt).toBe(NOW);

    writeSnapshot('wf_dddd4444-abc', { runId: 'wf_dddd4444-abc', workflowName: 'A', status: 'killed', phases: [] });
    writeSnapshot('wf_eeee5555-abc', { runId: 'wf_eeee5555-abc', workflowName: 'B', status: 'failed', phases: [] });
    const byName = new Map((await run()).map((t) => [t.name, t.status]));
    expect(byName.get('A')).toBe('stopped');
    expect(byName.get('B')).toBe('failed');
  });

  it('never surfaces a workflow script as content, and caps to the newest N run dirs', async () => {
    for (let i = 0; i < 5; i++) writeJournal(`wf_run${i}00000-abc`, [{ type: 'started', key: '0', agentId: `a${i}`, label: `L${i}` }]);
    const capped = await run({ maxWorkflows: 2 });
    expect(capped.filter((t) => t.kind === 'workflow')).toHaveLength(2);
    expect(MAX_WORKFLOWS).toBe(20);
    // The script text is never retained on the task.
    writeScript('wf_zzzz9999-abc', 'Secret', ['One']);
    writeJournal('wf_zzzz9999-abc', [{ type: 'started', key: '0', agentId: 'a0', label: 'x' }]);
    const all = await run();
    expect(JSON.stringify(all)).not.toContain('async function run');
  });
});

// ---- standalone agents ------------------------------------------------------------------------------------------

describe('backgroundDisk standalone agents', () => {
  it('shows a stopped-by-user agent (from its meta) whatever the parent liveness', async () => {
    writeAgent('a1111111111111111', { meta: { agentType: 'reviewer', description: 'Review the diff', stoppedByUser: true, model: 'm', toolUseId: 'toolu_x', spawnDepth: 1 }, mtimeMs: NOW - 10 * 60_000 });
    const [a] = await run({ parentAlive: false });
    expect(a).toBeTruthy();
    expect(a!.kind).toBe('agent');
    expect(a!.status).toBe('stopped');
    expect(a!.agentType).toBe('reviewer');
    expect(a!.title).toBe('Review the diff');
    expect(a!.endedAt).toBeDefined();
  });

  it('shows a running agent only while a live parent is writing to it now (fresh transcript mtime)', async () => {
    writeAgent('a2222222222222222', { meta: { agentType: 'reviewer', description: 'Fresh', requestShape: 'background' }, mtimeMs: NOW - 5_000 });
    const [running] = await run({ parentAlive: true });
    expect(running?.status).toBe('running');

    // A stale transcript (older than the stall window) whose completion lives in the parent transcript is omitted, not shown as `ended`.
    writeAgent('a3333333333333333', { meta: { agentType: 'reviewer', description: 'Stale' }, mtimeMs: NOW - 10 * 60_000 });
    const stale = await run({ parentAlive: true });
    expect(stale.map((t) => t.title)).not.toContain('Stale');
    // With no live parent, a not-stopped agent is undecidable from disk and is omitted.
    const dead = await run({ parentAlive: false });
    expect(dead.some((t) => t.title === 'Fresh')).toBe(false);
    expect(MAX_AGENTS).toBe(20);
  });

  it('surfaces the agent worktree, model and background flag from its meta', async () => {
    writeAgent('a4444444444444444', {
      meta: { agentType: 'builder', description: 'Build in isolation', model: 'claude-sonnet-4-6', requestShape: 'foreground', worktreePath: '/tmp/.claude/worktrees/agent-a4', worktreeBranch: 'worktree-agent-a4', stoppedByUser: true },
    });
    const [a] = await run({ parentAlive: true });
    expect(a!.model).toBe('claude-sonnet-4-6');
    expect(a!.background).toBe(false); // requestShape foreground
    expect(a!.worktree).toEqual({ path: '/tmp/.claude/worktrees/agent-a4', branch: 'worktree-agent-a4' });
  });
});

// ---- merge + sort -----------------------------------------------------------------------------------------------

const bg = (o: Partial<BackgroundTask> & { id: string; kind: BackgroundTask['kind']; status: BgStatus }): BackgroundTask => ({
  background: true, title: o.title ?? o.id, source: o.source ?? 'disk', ...o,
});

describe('mergeBackgroundTasks', () => {
  it('lets a live-frame task win over a disk task with the same id', async () => {
    const live = [bg({ id: 'a1', kind: 'agent', status: 'completed', source: 'live', summary: 'live wins' })];
    const disk = [bg({ id: 'a1', kind: 'agent', status: 'running', source: 'disk', summary: 'disk loses' })];
    const merged = mergeBackgroundTasks(live, disk);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.source).toBe('live');
    expect(merged[0]!.status).toBe('completed');
  });

  it('drops a running disk workflow that matches a live running workflow by name (their ids differ: w<8> vs runId)', async () => {
    const live = [bg({ id: 'wLIVE1234', kind: 'workflow', status: 'running', source: 'live', name: 'Verify' })];
    const disk = [bg({ id: 'wf_disk1234-abc', kind: 'workflow', status: 'running', source: 'disk', name: 'Verify' })];
    const merged = mergeBackgroundTasks(live, disk);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.id).toBe('wLIVE1234');
  });

  it('drops a FINISHED disk workflow that matches a live workflow by name (same run: no duplicate, no inflated total)', async () => {
    // A live chat workflow keeps its live id (w<8>) even after it finishes; its on-disk snapshot has the different runId. Deduping
    // only while both are running would double-count the run once it finishes — the panel's Finished group and backgroundCounts.total.
    const live = [bg({ id: 'wLIVE1234', kind: 'workflow', status: 'completed', source: 'live', name: 'Verify' })];
    const disk = [bg({ id: 'wf_disk1234-abc', kind: 'workflow', status: 'completed', source: 'disk', name: 'Verify' })];
    const merged = mergeBackgroundTasks(live, disk);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.id).toBe('wLIVE1234'); // live wins
    // a distinct disk workflow (different name) is still kept
    const disk2 = [...disk, bg({ id: 'wf_other9999-xyz', kind: 'workflow', status: 'completed', source: 'disk', name: 'Review' })];
    expect(mergeBackgroundTasks(live, disk2)).toHaveLength(2);
  });

  it('drops the disk twin of a live workflow by runId even when the disk row has no name (its script meta was unreadable)', () => {
    const live = [bg({ id: 'wLIVE5678', kind: 'workflow', status: 'running', source: 'live', name: 'Verify', workflow: { runId: 'wf_disk5678-abc', phases: [], agents: [] } })];
    const disk = [bg({ id: 'wf_disk5678-abc', kind: 'workflow', status: 'running', source: 'disk', title: 'wf_disk5678-abc', workflow: { runId: 'wf_disk5678-abc', phases: [], agents: [] } })];
    const merged = mergeBackgroundTasks(live, disk);
    expect(merged.map((t) => t.id)).toEqual(['wLIVE5678']);
  });

  it('keeps an earlier same-named run once the live run is known by runId (a name match is then a different run)', () => {
    // After a respawn the reducer starts empty, so a run from the previous process is on disk only. The live run's runId (from its
    // Workflow tool result) identifies its own disk twin exactly; the other run of the same workflow must not be hidden behind it.
    const live = [bg({ id: 'wLIVE9012', kind: 'workflow', status: 'running', source: 'live', name: 'Verify', workflow: { runId: 'wf_live9012-abc', phases: [], agents: [] } })];
    const disk = [
      bg({ id: 'wf_live9012-abc', kind: 'workflow', status: 'running', source: 'disk', name: 'Verify', workflow: { runId: 'wf_live9012-abc', phases: [], agents: [] } }),
      bg({ id: 'wf_prev9012-abc', kind: 'workflow', status: 'completed', source: 'disk', name: 'Verify', endedAt: 50, workflow: { runId: 'wf_prev9012-abc', phases: [], agents: [] } }),
    ];
    expect(mergeBackgroundTasks(live, disk).map((t) => t.id)).toEqual(['wLIVE9012', 'wf_prev9012-abc']);
  });

  it('lets a live agent win whole: its disk meta reaches it through the reducer (applyDiskAgentMeta), not the merge', () => {
    const live = [bg({ id: 'a5555555555555555', kind: 'agent', status: 'completed', source: 'live', title: 'Review the diff', endedAt: 900 })];
    const disk = [bg({ id: 'a5555555555555555', kind: 'agent', status: 'running', source: 'disk', title: 'Stale title', startedAt: 100, model: 'claude-sonnet-4-6' })];
    const merged = mergeBackgroundTasks(live, disk);
    expect(merged).toEqual(live);
  });
});

describe('sortBackgroundTasks', () => {
  it('orders live tasks before finished ones, newest activity first', () => {
    const sorted = sortBackgroundTasks([
      bg({ id: 'done-old', kind: 'agent', status: 'completed', endedAt: 100 }),
      bg({ id: 'run-new', kind: 'agent', status: 'running', startedAt: 200 }),
      bg({ id: 'done-new', kind: 'agent', status: 'completed', endedAt: 300 }),
      bg({ id: 'run-old', kind: 'agent', status: 'running', startedAt: 50 }),
    ]);
    expect(sorted.map((t) => t.id)).toEqual(['run-new', 'run-old', 'done-new', 'done-old']);
  });
});
