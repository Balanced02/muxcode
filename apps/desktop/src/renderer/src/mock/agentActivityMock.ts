// Mock: live per-agent activity (conversations.watchAgents / unwatchAgents, the session.agentActivity event) for the Agents views.
// Placeholder data only (Harbor paths under /Users/alex, no real labels or ids). Browser-only: no node/electron imports.
//
// It does not invent AgentActivity objects: each running agent plays a short scripted transcript — the same assistant `tool_use` /
// user `tool_result` records a real sub-agent writes (TF 5.8) — through the shared reducer main uses, so dev mode shows exactly the
// states, previews and test summaries the real watcher would. Like main, it runs only while something watches, and emits at most
// once per tick (well under main's 4 a second).

import {
  agentActivityView, applyAgentRecord, createAgentActivityFold, type AgentActivity, type AgentActivityFold,
} from '@shared/transcript/agentActivity';
import type { MockContext } from './context';

/** How often the mock advances the running agents (one record each, staggered) and emits. */
const TICK_MS = 900;

/** `stalled`: one Read four minutes ago, then nothing — past the 180 s watchdog, so the fold reads `idle` (a quiet agent). */
export type MockAgentScript = 'explore' | 'tests' | 'implement' | 'verify' | 'stalled';

/** How long ago a stalled agent's only call happened. */
const STALLED_AGO_MS = 4 * 60_000;

/** An agent the background mock has on screen: its id as the Agents tab knows it, and whether it is running now. */
export interface MockActivityAgent {
  agentId: string;
  runId?: string;
  running: boolean;
  script: MockAgentScript;
}

export interface AgentActivityMock {
  watch(conversationId: string): Promise<AgentActivity[]>;
  unwatch(conversationId: string): Promise<void>;
  dispose(): void;
}

type Step =
  | { think: string }
  | { tool: string; input: Record<string, unknown>; result: string; isError?: boolean };

interface AgentRun {
  fold: AgentActivityFold;
  script: MockAgentScript;
  step: number;
  /** The tool_use id of the call this agent has open (its result lands on the next advance). */
  open?: string;
  finished: boolean;
}

export function createAgentActivityMock(
  ctx: MockContext,
  o: { conversationId: string; present: boolean; agents: () => MockActivityAgent[] },
): AgentActivityMock {
  const cwd = `${ctx.home}/Projects/harbor`;
  const scripts = mockScripts(cwd);
  const runs = new Map<string, AgentRun>();
  let refs = 0;
  let ticks = 0;
  let seq = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  const base = (agentId: string, type: string, at = ctx.now()) => ({
    parentUuid: null, isSidechain: true, userType: 'external', cwd, sessionId: 'mock-session', version: '2.1.280',
    gitBranch: 'main', entrypoint: 'sdk-ts', type, agentId, uuid: ctx.uuid(), timestamp: new Date(at).toISOString(),
  });
  const assistant = (agentId: string, content: unknown[], stopReason: string | null, at?: number) => ({
    ...base(agentId, 'assistant', at),
    message: { id: `msg_mock_${agentId}_${seq}`, type: 'message', role: 'assistant', model: 'claude-sonnet-4-6', content, stop_reason: stopReason },
  });
  const user = (agentId: string, content: unknown, at?: number) => ({ ...base(agentId, 'user', at), message: { role: 'user', content } });

  const apply = (run: AgentRun, record: unknown) => void applyAgentRecord(run.fold, record);

  const advance = (agentId: string, run: AgentRun) => {
    const script = scripts[run.script];
    const step = script[run.step % script.length]!;
    if ('think' in step) {
      apply(run, assistant(agentId, [{ type: 'thinking', thinking: step.think, signature: 'sig' }], null));
      run.step++;
    } else if (!run.open) {
      run.open = `toolu_mock_${++seq}`;
      apply(run, assistant(agentId, [{ type: 'tool_use', id: run.open, name: step.tool, input: step.input }], 'tool_use'));
    } else {
      apply(run, user(agentId, [{ tool_use_id: run.open, type: 'tool_result', content: step.result, ...(step.isError ? { is_error: true } : {}) }]));
      run.open = undefined;
      run.step++;
    }
  };

  /** An agent that is not running (finished, or finished before the watch began) ends its turn once, after its last call. */
  const finish = (agentId: string, run: AgentRun) => {
    if (run.finished) return;
    if (run.step === 0 && !run.open) {
      advance(agentId, run);   // one call, so a finished card still has something to show
      advance(agentId, run);
    }
    if (run.open) advance(agentId, run);
    apply(run, assistant(agentId, [{ type: 'text', text: 'Done. Summary sent back to the lead.' }], 'end_turn'));
    run.finished = true;
  };

  /** A stalled agent: its one call, four minutes ago, and nothing since (it is never advanced). */
  const stall = (agentId: string, run: AgentRun) => {
    const at = ctx.now() - STALLED_AGO_MS;
    const id = `toolu_mock_${++seq}`;
    apply(run, user(agentId, 'Work through your part of the task and report back.', at - 2_000));
    apply(run, assistant(agentId, [{ type: 'tool_use', id, name: 'Read', input: { file_path: `${cwd}/src/reports/dues.ts`, offset: 1, limit: 80 } }], 'tool_use', at - 1_000));
    apply(run, user(agentId, [{ tool_use_id: id, type: 'tool_result', content: '     1\texport function duesFor(berth: Berth) {' }], at));
    run.finished = true;
  };

  const tick = () => {
    ticks++;
    o.agents().forEach((a, i) => {
      let run = runs.get(a.agentId);
      if (!run) {
        run = { fold: createAgentActivityFold(a.agentId, a.runId), script: a.script, step: 0, finished: false };
        runs.set(a.agentId, run);
        if (a.script === 'stalled') {
          stall(a.agentId, run);
          return;
        }
        apply(run, user(a.agentId, 'Work through your part of the task and report back.'));
      }
      if (run.script === 'stalled') return;
      if (!a.running) finish(a.agentId, run);
      else if ((ticks + i) % 2 === 0) advance(a.agentId, run);   // staggered, so the monitors do not all change at once
    });
  };

  const snapshot = (): AgentActivity[] => {
    const now = ctx.now();
    return [...runs.values()].map((r) => agentActivityView(r.fold, now)).sort((a, b) => b.updatedAt - a.updatedAt);
  };

  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  return {
    watch(conversationId) {
      ctx.findConversation(conversationId);
      if (conversationId !== o.conversationId || !o.present) return ctx.reply([]);
      refs++;
      if (refs === 1) {
        tick();
        if (typeof setInterval !== 'undefined') {
          timer = setInterval(() => {
            tick();
            ctx.emit({ type: 'session.agentActivity', conversationId: o.conversationId, agents: snapshot() });
          }, TICK_MS);
        }
      }
      return ctx.reply(snapshot());
    },
    unwatch(conversationId) {
      if (conversationId === o.conversationId && refs > 0 && --refs === 0) {
        stop();
        runs.clear();   // as main does: nothing is kept for a session nobody watches
      }
      return ctx.reply(undefined);
    },
    dispose: stop,
  };
}

/** Short, plausible transcripts per kind of agent, looped while the agent runs. Harbor placeholder paths only. */
function mockScripts(cwd: string): Record<MockAgentScript, Step[]> {
  const numbered = (start: number, lines: string[]) => lines.map((l, i) => `${String(start + i).padStart(6)}\t${l}`).join('\n');
  const vitest = (files: string, tests: string, rows = ' ✓ src/sync/queue.test.ts (6 tests) 14ms\n ✓ src/sync/migration.test.ts (4 tests) 9ms') =>
    ` RUN  v3.2.4 ${cwd}\n\n${rows}\n\n Test Files  ${files}\n      Tests  ${tests}\n   Start at  10:12:01\n   Duration  412ms`;
  return {
    explore: [
      { think: 'Looking for where availability is synced before reading anything.' },
      { tool: 'Grep', input: { pattern: 'syncAvailability', path: `${cwd}/src`, output_mode: 'files_with_matches' },
        result: `Found 3 files\n${cwd}/src/sync/availability.ts\n${cwd}/src/sync/queue.ts\n${cwd}/src/screens/CarerHome.tsx` },
      { tool: 'Read', input: { file_path: `${cwd}/src/sync/availability.ts`, offset: 1, limit: 60 },
        result: numbered(1, [
          "import { queue } from './queue';", "import type { Slot } from '../model';", '',
          'export async function syncAvailability(slots: Slot[]) {', '  const pending = slots.filter((s) => s.dirty);',
          '  if (pending.length === 0) return;', '  await queue.push(pending);', '}',
        ]) },
      { tool: 'Glob', input: { pattern: 'src/sync/**/*.test.ts' }, result: `${cwd}/src/sync/availability.test.ts\n${cwd}/src/sync/queue.test.ts` },
      { think: 'The queue owns retries; the module itself is thin.' },
      { tool: 'Read', input: { file_path: `${cwd}/src/sync/queue.ts`, offset: 40, limit: 30 },
        result: numbered(40, ['export const queue = {', '  async push(slots: Slot[]) {', '    for (const s of slots) await send(s);', '  },', '};']) },
    ],
    tests: [
      { tool: 'Write', input: { file_path: `${cwd}/src/sync/migration.test.ts`, content: [
        "import { describe, expect, it } from 'vitest';", "import { migrate } from './migration';", '',
        "describe('migrate', () => {", "  it('migrates a v1 slot', () => {", '    expect(migrate({ version: 1 }).version).toBe(2);', '  });', '});', '',
      ].join('\n') }, result: `File created successfully at: ${cwd}/src/sync/migration.test.ts` },
      { tool: 'Bash', input: { command: 'npm test -- sync', description: 'Run the sync tests' }, isError: true,
        result: `Exit code 1\n${vitest('1 failed | 1 passed (2)', '1 failed | 9 passed (10)',
          ' ✓ src/sync/queue.test.ts (6 tests) 14ms\n ❯ src/sync/migration.test.ts (4 tests | 1 failed) 9ms\n   × migrates a v1 slot')}` },
      { think: 'The migration returns the slot unchanged; it has to bump the version.' },
      { tool: 'Edit', input: { file_path: `${cwd}/src/sync/migration.ts`, old_string: '  return slot;', new_string: '  return { ...slot, version: 2 };' },
        result: `The file ${cwd}/src/sync/migration.ts has been updated successfully.` },
      { tool: 'Bash', input: { command: 'npm test -- sync', description: 'Run the sync tests again' }, result: vitest('2 passed (2)', '10 passed (10)') },
    ],
    implement: [
      { tool: 'Read', input: { file_path: `${cwd}/src/lib/repeat.ts` },
        result: numbered(1, ["import { addDays, type Day } from './days';", '', 'export function nextRepeat(day: Day) {', '  return day;', '}']) },
      { think: 'nextRepeat ignores the interval; weekly is the default.' },
      { tool: 'Edit', input: { file_path: `${cwd}/src/lib/repeat.ts`,
        old_string: 'export function nextRepeat(day: Day) {\n  return day;\n}',
        new_string: 'export function nextRepeat(day: Day, every = 7) {\n  return addDays(day, every);\n}' },
        result: `The file ${cwd}/src/lib/repeat.ts has been updated successfully.` },
      { tool: 'Bash', input: { command: 'npx tsc --noEmit -p .', description: 'Typecheck' }, result: '' },
    ],
    verify: [
      { tool: 'Bash', input: { command: 'npx vitest run src/lib/repeat.test.ts', description: 'Run the repeat tests' },
        result: vitest('1 passed (1)', '3 passed (3)', ' ✓ src/lib/repeat.test.ts (3 tests) 6ms') },
      { tool: 'Bash', input: { command: 'npx tsc --noEmit -p .', description: 'Typecheck the package' }, result: '' },
    ],
    stalled: [],
  };
}
